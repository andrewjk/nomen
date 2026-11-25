import path from "node:path";

import type Type from "../nodes/Type.ts";
import is_compiler_temp_name from "./is_compiler_temp_name.ts";

/**
 * Source-level debug info (docs/DEBUGGING.md).
 *
 * The compiler parses ONE joined source: the entry file, its module siblings
 * and the System library files it pulls in, each preceded by a
 * `// file://<abs path>` marker (src/join.ts, src/lib.ts). Node `start`
 * offsets index into that joined text. `DebugLineMap` maps an offset back to
 * the `.nm` file and 1-based line it came from, which the native backends
 * turn into `#line` directives (C) and `.file`/`.loc` directives (AArch64).
 */

export interface SourcePosition {
	file: string;
	line: number;
	column: number;
}

interface FileMarker {
	/** 0-based joined-source line index the marker sits on. */
	line_index: number;
	file: string;
}

const MARKER = "// file://";

export class DebugLineMap {
	private line_starts: number[] = [0];
	private markers: FileMarker[] = [];
	private source_length: number;
	readonly entry_file: string;

	constructor(source: string, entry_file?: string) {
		this.source_length = source.length;
		this.entry_file = entry_file ? path.resolve(entry_file) : "main.nm";
		for (let i = 0; i < source.length; i++) {
			if (source.charCodeAt(i) === 10) this.line_starts.push(i + 1);
		}
		for (let l = 0; l < this.line_starts.length; l++) {
			const start = this.line_starts[l];
			if (source.startsWith(MARKER, start)) {
				const end = l + 1 < this.line_starts.length ? this.line_starts[l + 1] - 1 : source.length;
				const file = source.slice(start + MARKER.length, end).trim();
				if (file) this.markers.push({ line_index: l, file: path.resolve(file) });
			}
		}
	}

	/** The `.nm` position of a joined-source offset, or undefined for
	 *  synthetic nodes (offset <= 0, out of range, or on a marker line). */
	lookup(offset: number | undefined): SourcePosition | undefined {
		if (offset === undefined || offset <= 0 || offset >= this.source_length) return undefined;
		const line_index = upper_bound(this.line_starts, offset) - 1;
		const column = offset - this.line_starts[line_index] + 1;
		let lo = 0;
		let hi = this.markers.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (this.markers[mid].line_index <= line_index) lo = mid + 1;
			else hi = mid;
		}
		const marker = lo > 0 ? this.markers[lo - 1] : undefined;
		if (!marker) return { file: this.entry_file, line: line_index + 1, column };
		if (marker.line_index === line_index) return undefined;
		return { file: marker.file, line: line_index - marker.line_index, column };
	}
}

function upper_bound(values: number[], target: number): number {
	let lo = 0;
	let hi = values.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (values[mid] <= target) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/** Per-build debug state, hung off BuildStatus when `debug` is on. */
export interface DebugState {
	map: DebugLineMap;
	/** AArch64: `.file` numbers by absolute path (1-based, DWARF 4). */
	files: Map<string, number>;
	/** AArch64: per-function DWARF records keyed by the entry label. */
	functions: Map<string, AsmFunctionDebug>;
	/** AArch64: the function whose body is being emitted. */
	current_function?: AsmFunctionDebug;
	/** AArch64: statement ids handed out so far. */
	statement_count: number;
}

export function create_debug_state(source: string, entry_file?: string): DebugState {
	return {
		map: new DebugLineMap(source, entry_file),
		files: new Map(),
		functions: new Map(),
		statement_count: 0,
	};
}

// ---------------------------------------------------------------------------
// C backend
// ---------------------------------------------------------------------------

/** Marker the C emitter writes after a function body: the generated code
 *  that follows has no `.nm` line and maps back to the generated file. */
export const C_LINE_RESET = "#line __NOMEN_GENERATED__";

function c_string(value: string): string {
	return '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

/** The `#line` directive for `offset`, or "" when it has no source line. */
export function c_line_directive(
	state: DebugState | undefined,
	offset: number | undefined,
): string {
	if (!state) return "";
	const pos = state.map.lookup(offset);
	if (!pos) return "";
	return `\n#line ${pos.line} ${c_string(pos.file)}\n`;
}

/** The reset marker (see C_LINE_RESET), or "" when debug is off. */
export function c_line_reset(state: DebugState | undefined): string {
	return state ? `\n${C_LINE_RESET}\n` : "";
}

/**
 * Finalize the C debug lines: after a `#line N "f.nm"` every following
 * physical line would count up (N+1, N+2…) and land on unrelated `.nm`
 * lines, so each further code line under a directive gets the same
 * directive repeated. Reset markers become a `#line` back to the generated
 * file's own physical line, so runtime helpers map to the `.c`/`.m` file.
 */
export function finalize_c_lines(code: string, generated_file: string): string {
	const lines = code.split("\n");
	const out: string[] = [];
	let current: string | undefined;
	let in_comment = false;
	const generated = c_string(generated_file);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const t = line.trim();
		if (t === C_LINE_RESET) {
			// Skip a reset that would immediately follow another one.
			if (current === undefined && out.length && out[out.length - 1].startsWith("#line ")) {
				out[out.length - 1] = `#line ${out.length + 1} ${generated}`;
				continue;
			}
			current = undefined;
			out.push(`#line ${out.length + 2} ${generated}`);
			continue;
		}
		if (t.startsWith("#line ")) {
			// Consecutive directives: only the last one counts.
			if (out.length && out[out.length - 1].startsWith("#line ")) out.pop();
			current = t;
			out.push(t);
			continue;
		}
		if (!t) {
			out.push(line);
			continue;
		}
		const prev = out.length ? out[out.length - 1] : "";
		const continued = prev.endsWith("\\");
		if (current && !in_comment && !continued && !prev.startsWith("#line ")) {
			out.push(current);
		}
		out.push(line);
		// Track multi-line block comments: a directive inside one is inert
		// but would still be counted, so keep out of them.
		const open = line.lastIndexOf("/*");
		const close = line.lastIndexOf("*/");
		if (open !== -1 && open > close) in_comment = true;
		else if (close !== -1) in_comment = false;
	}
	return out.join("\n");
}

// ---------------------------------------------------------------------------
// AArch64 backend
// ---------------------------------------------------------------------------

/** Where a variable lives at a statement boundary. */
export type AsmVarLocation = { reg: string } | { slot: number };

/** Per-function variable samples for the DWARF post-pass. */
export interface AsmFunctionDebug {
	name: string;
	file: number;
	line: number;
	/** One sample per statement, in emission order: statement id → where
	 *  each user variable lives when that statement starts. */
	samples: { id: number; locs: Map<string, AsmVarLocation> }[];
	types: Map<string, Type>;
	/** Parameter names and declared types (the emitter's variable_types map
	 *  only covers locals). */
	params: Map<string, Type>;
}

/** The slice of BuildStatus the statement sampler reads. */
export interface AsmFrameView {
	stack_offsets?: Map<string, number>;
	register_allocations?: Map<string, string>;
	variable_types?: Map<string, Type>;
}

/**
 * The `.loc` directive for a statement at `offset`, tagged with a statement
 * id (`// nm_s<id>`) the post-pass turns into an address label. Also samples
 * where every user variable of the current function lives at this point
 * (register allocation wins over the frame slot), which becomes the
 * variable's DWARF location list.
 */
export function asm_statement_loc(
	state: DebugState | undefined,
	offset: number | undefined,
	frame: AsmFrameView,
): string {
	if (!state) return "";
	const pos = state.map.lookup(offset);
	if (!pos) return "";
	const file = asm_file_number(state, pos.file);
	const id = state.statement_count++;
	const fn = state.current_function;
	if (fn) {
		const locs = new Map<string, AsmVarLocation>();
		const consider = (name: string) => {
			if (!name || name.startsWith("_") || name.includes("@") || name === "self") return;
			if (is_compiler_temp_name(name)) return;
			const type = frame.variable_types?.get(name) ?? fn.params.get(name);
			if (!type) return;
			const reg = frame.register_allocations?.get(name);
			if (reg) locs.set(name, { reg });
			else {
				const slot = frame.stack_offsets?.get(name);
				if (slot === undefined) return;
				locs.set(name, { slot });
			}
			if (!fn.types.has(name)) fn.types.set(name, type);
		};
		for (const name of frame.stack_offsets?.keys() ?? []) consider(name);
		for (const name of frame.register_allocations?.keys() ?? []) consider(name);
		fn.samples.push({ id, locs });
	}
	return `.loc ${file} ${pos.line} ${pos.column} // nm_s${id}\n`;
}

export function asm_file_number(state: DebugState, file: string): number {
	let n = state.files.get(file);
	if (n === undefined) {
		n = state.files.size + 1;
		state.files.set(file, n);
	}
	return n;
}

/**
 * Enter a function: record its entry label (so the DWARF post-pass can name
 * it and point its subprogram at the `.nm` declaration line) and make it
 * the target of statement samples. Returns the enclosing function, which
 * `leave_asm_function` restores once this one's body is built (nested
 * functions build mid-body).
 */
export function enter_asm_function(
	state: DebugState | undefined,
	label: string,
	name: string,
	offset: number | undefined,
	params: { name: string; type: Type }[],
): AsmFunctionDebug | undefined {
	if (!state) return undefined;
	const outer = state.current_function;
	const pos = state.map.lookup(offset);
	if (!pos) {
		state.current_function = undefined;
		return outer;
	}
	const fn: AsmFunctionDebug = {
		name,
		file: asm_file_number(state, pos.file),
		line: pos.line,
		samples: [],
		types: new Map(),
		params: new Map(params.filter((p) => p.type).map((p) => [p.name, p.type])),
	};
	state.functions.set(label, fn);
	state.current_function = fn;
	return outer;
}

export function leave_asm_function(
	state: DebugState | undefined,
	outer: AsmFunctionDebug | undefined,
): void {
	if (state) state.current_function = outer;
}
