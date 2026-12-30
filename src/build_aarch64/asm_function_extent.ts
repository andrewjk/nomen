import { tail_targets } from "./asm_liveness.ts";
import { is_fact_line } from "./param_fields.ts";

/**
 * Function extents over emitted assembly.
 *
 * A `.p2align` usually opens the next function, but a function's own body
 * can hold one too: a loop header aligned mid-body, or an inline literal
 * (`b Lend; Lfmt: .asciz "%s"; .p2align 2; Lend:` — Console_write has the
 * shape). A pass that cuts the function at its first `.p2align` misses the
 * code past it, an epilogue included.
 *
 * The segment after a `.p2align` belongs to the function when control can
 * reach it with the function still running:
 *
 * - the code before it falls through into it (its last instruction is not
 *   an exit; data after an exit does not fall through);
 * - the function's code so far names one of its labels (a branch, an
 *   `adr`), other than as a tail jump `b X` right after the frame-record
 *   pop; a known function's name (`.globl`, `bl` target, `.quad` word,
 *   alias, registered tail target) never counts — a call or tail jump to
 *   it enters another function;
 * - the function makes a computed `br` (its targets are not textual).
 *
 * A segment that opens with the frame-record push is the next function's
 * entry whatever comes before it, as are section switches.
 *
 * Ending too late is the conservative direction for every caller (the
 * extra lines only make a pass refuse or treat more registers as named);
 * ending too early drops code the pass must see.
 */

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
const FRAME_POP = "ldp x29, x30, [sp], #16";
const NAME_RE = /[A-Za-z_.$][\w.$]*/g;

/** The frame-record pushes that open a function: straight after its label,
 *  alias or directive, fact lines aside. A raw block's own push is not one. */
export function function_entries(lines: string[]): number[] {
	const entries: number[] = [];
	let prev = "";
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t === "" || is_fact_line(t)) continue;
		if (
			t === STP_FRAME &&
			(prev.endsWith(":") || /^[\w.$]+ = [\w.$]+$/.test(prev) || prev.startsWith(".globl"))
		) {
			entries.push(i);
		}
		prev = t;
	}
	return entries;
}

function code_of(line: string): string {
	const t = line.trim();
	const c = t.indexOf("//");
	return c < 0 ? t : t.slice(0, c).trim();
}

/** The last instruction of a line (lines may hold several, `\n`-joined). */
function last_of(line: string): string {
	if (!line.includes("\n")) return code_of(line);
	const parts = line.split("\n");
	for (let k = parts.length - 1; k >= 0; k--) {
		const t = code_of(parts[k]);
		if (t !== "") return t;
	}
	return "";
}

function first_of(line: string): string {
	if (!line.includes("\n")) return code_of(line);
	for (const p of line.split("\n")) {
		const t = code_of(p);
		if (t !== "") return t;
	}
	return "";
}

/** The first `.p2align` / `.data` / `.text` / `.section` line in
 *  [from, hard_end), or hard_end. */
export function next_boundary(lines: string[], from: number, hard_end: number): number {
	for (let k = from; k < hard_end; k++) {
		const t = first_of(lines[k]);
		if (
			t.startsWith(".p2align") ||
			t.startsWith(".data") ||
			t.startsWith(".text") ||
			t.startsWith(".section")
		)
			return k;
	}
	return hard_end;
}

/** Names that are function entries: `.globl` symbols, `bl` targets,
 *  `.quad` words (trait tables), alias sides and registered tail targets.
 *  A `b` to one of them leaves the function. */
export function function_names(lines: string[]): Set<string> {
	const out = new Set<string>(tail_targets());
	for (const line of lines) {
		if (!line.includes("\n")) add_names_of(code_of(line), out);
		else for (const part of line.split("\n")) add_names_of(code_of(part), out);
	}
	return out;
}

/** function_names' work for one instruction. Each pattern is tried only
 *  on text that can match it (most lines match none). */
function add_names_of(t: string, out: Set<string>): void {
	let m: RegExpExecArray | null;
	if (t.startsWith(".globl")) {
		m = /^\.globl\s+([\w.$]+)/.exec(t);
		if (m) out.add(m[1]);
	}
	if (t.startsWith("bl")) {
		m = /^bl\s+([\w.$]+)$/.exec(t);
		if (m) out.add(m[1]);
	}
	if (t.includes(".quad")) {
		m = /^(?:[\w.$]+:\s*)?\.quad\s+([A-Za-z_.$][\w.$]*)$/.exec(t);
		if (m) out.add(m[1]);
	}
	if (t.includes(" = ")) {
		const a = /^([\w.$]+) = ([\w.$]+)$/.exec(t);
		if (a) out.add(a[1]).add(a[2]);
	}
}

/** Does the segment opened by the `.p2align` at `at` start with the
 *  frame-record push (past header labels, `.globl` lines and aliases)? */
function opens_framed_entry(lines: string[], at: number, seg_end: number): boolean {
	for (let i = at + 1; i < seg_end; i++) {
		for (const part of lines[i].split("\n")) {
			const t = code_of(part);
			if (t === "" || t.startsWith(".globl") || /^[\w.$]+ = [\w.$]+$/.test(t)) continue;
			if (/^[\w.$]+:$/.test(t)) continue;
			return t === STP_FRAME;
		}
	}
	return false;
}

/** Can the code in [start, at) run into line `at`? The last instruction
 *  decides: data and labels after it (`b Lend; Lfmt: .asciz "%s"`) do not
 *  count, and no instruction at all is no fall-through. */
function falls_into(lines: string[], start: number, at: number): boolean {
	for (let p = at - 1; p >= start; p--) {
		const parts = lines[p].split("\n");
		for (let k = parts.length - 1; k >= 0; k--) {
			const t = code_of(parts[k]);
			if (t === "" || t.startsWith(".") || /^[\w.$]+:(\s*\..*)?$/.test(t)) continue;
			return !/^(ret|b|br)\b(?!\.)/.test(t);
		}
	}
	return false;
}

/**
 * Where the function whose code begins at line `start` ends (exclusive):
 * the first boundary past `start` that the rules above say opens another
 * function, capped at `hard_end`. `names` is function_names(lines).
 */
export function function_end(
	lines: string[],
	start: number,
	names: Set<string>,
	hard_end: number = lines.length,
): number {
	let end = next_boundary(lines, start + 1, hard_end);
	const named = new Set<string>();
	let scanned = start;
	let prev = "";
	let computed = false;
	while (end < hard_end && first_of(lines[end]).startsWith(".p2align")) {
		// A frame-record push opens the next function: no need to read the
		// code so far (the common case, so checked first).
		const next_end = next_boundary(lines, end + 1, hard_end);
		if (opens_framed_entry(lines, end, next_end)) break;
		// The names the function's code so far mentions, tail jumps aside.
		for (let i = scanned; i < end; i++) {
			for (const part of lines[i].split("\n")) {
				const t = code_of(part);
				if (t === "") continue;
				if (!(prev === FRAME_POP && /^b [\w.$]+$/.test(t))) {
					if (/^br\b/.test(t)) computed = true;
					const body = t.replace(/^[\w.$]+:/, "");
					for (const m of body.matchAll(NAME_RE)) if (!names.has(m[0])) named.add(m[0]);
				}
				prev = t;
			}
		}
		scanned = end;
		let entered = computed || falls_into(lines, start, end);
		for (let i = end + 1; i < next_end && !entered; i++) {
			for (const part of lines[i].split("\n")) {
				const m = /^([\w.$]+):/.exec(code_of(part));
				if (m && named.has(m[1])) entered = true;
			}
		}
		if (!entered) break;
		end = next_end;
	}
	return end;
}

/** Is line `i` a function-entry label: a label whose previous non-blank
 *  line, past `.globl` lines and aliases, is a `.p2align`? */
export function is_entry_label(lines: string[], i: number): boolean {
	if (!/^[\w.$]+:$/.test(code_of(lines[i]))) return false;
	let q = i - 1;
	while (q >= 0) {
		const t = last_of(lines[q]);
		if (t === "" || t.startsWith(".globl") || /^[\w.$]+ = [\w.$]+$/.test(t)) {
			q--;
			continue;
		}
		break;
	}
	return q >= 0 && last_of(lines[q]).startsWith(".p2align");
}

/**
 * The entry label line of the function containing line `at`, or -1: the
 * earliest entry label above `at` whose extent still covers it, stopping at
 * a framed entry (a mid-body `.p2align` label is part of the function
 * above it when that function's extent runs past `at`).
 */
export function function_start(lines: string[], at: number, names: Set<string>): number {
	let best = -1;
	for (let q = at; q >= 0; q--) {
		if (!is_entry_label(lines, q)) continue;
		if (function_end(lines, q, names) <= at) break;
		best = q;
		let n = q + 1;
		while (n < lines.length && first_of(lines[n]) === "") n++;
		if (n < lines.length && first_of(lines[n]) === STP_FRAME) break;
	}
	return best;
}

/**
 * function_start / function_end, memoized over one text: for a pass that
 * asks many times (once per candidate region) and rewrites lines only in
 * place — no line inserted or removed, and no label, branch, `.p2align` or
 * frame-record push changed — so every extent stays what it was. Each
 * function's end is then found once, and a start lookup is a binary search
 * over the entry labels instead of a backward scan plus a forward one.
 */
export class FunctionExtents {
	private readonly entries: number[] = [];
	private readonly ends = new Map<number, number>();

	constructor(
		private readonly lines: string[],
		private readonly names: Set<string>,
	) {
		for (let i = 0; i < this.lines.length; i++)
			if (is_entry_label(this.lines, i)) this.entries.push(i);
	}

	/** function_end(lines, start, names). */
	end(start: number): number {
		let e = this.ends.get(start);
		if (e === undefined) {
			e = function_end(this.lines, start, this.names);
			this.ends.set(start, e);
		}
		return e;
	}

	/** function_start(lines, at, names). */
	start(at: number): number {
		let lo = 0;
		let hi = this.entries.length - 1;
		let k = -1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (this.entries[mid] <= at) {
				k = mid;
				lo = mid + 1;
			} else {
				hi = mid - 1;
			}
		}
		let best = -1;
		for (; k >= 0; k--) {
			const q = this.entries[k];
			if (this.end(q) <= at) break;
			best = q;
			let n = q + 1;
			while (n < this.lines.length && first_of(this.lines[n]) === "") n++;
			if (n < this.lines.length && first_of(this.lines[n]) === STP_FRAME) break;
		}
		return best;
	}
}
