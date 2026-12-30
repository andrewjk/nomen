import path from "node:path";

import type BuildStatus from "../build_c/BuildStatus.ts";
import type { AsmVarLocation, DebugState } from "../build_common/debug_info.ts";
import { resolve_mono_type } from "../build_common/mono_name.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { get_built_in_type } from "../built_in_types.ts";
import { source_name } from "../check/utils/shadowed_names.ts";
import { tuple_struct_name } from "../check/utils/tuple_struct.ts";
import type Type from "../nodes/Type.ts";
import {
	get_enum_size,
	get_field_offset,
	get_struct_size,
	get_type_size,
	layout_fields,
} from "./utils/struct_layout.ts";

/**
 * AArch64 debug-info post-pass (docs/DEBUGGING.md). Runs on the FINAL
 * assembly text, after every optimization pass and validator, so nothing
 * downstream has to understand the directives it adds:
 *
 * - `.file N "<abs path>.nm"` for every source file the emitter's `.loc`
 *   directives reference (prepended; `.loc` lines come from the emitter).
 * - `.cfi_startproc` / `.cfi_endproc` around every function, with CFA rules
 *   from a simulation of its frame along the instruction stream
 *   (`function_cfi`), so lldb can unwind (`bt`) at every instruction.
 * - A DWARF 4 compile unit (`.debug_abbrev` / `.debug_info`): without one
 *   the line table the assembler builds from `.loc` is unreachable. One
 *   `DW_TAG_subprogram` per function names it and records its `.nm`
 *   declaration line.
 * - Variables: the emitter tags each statement's `.loc` with an id
 *   (`// nm_s<id>`) and samples where every user variable lives at that
 *   point (a register allocation, else its `[x29, #off]` frame slot). The
 *   ids become address labels here, and each variable gets a DWARF
 *   location list over the statement ranges — so `frame variable` reads the
 *   right place even while the register allocator holds a value in a
 *   register. Scalars, strings, structs, arrays, views, nullables, enums,
 *   tuples, generic containers and class/trait handles are typed
 *   (`TypeTable`); a heap array is described like a C VLA, its count read
 *   from the length word.
 * - Lexical blocks: the emitter records the statement range of every loop
 *   and `if` body and which variables each declares, so shadowed and
 *   sibling-scoped names are separate variables, in scope only there.
 */

interface FunctionRange {
	label: string;
	/** Index of the label line. */
	start: number;
	/** Index of the last line belonging to the function. */
	end: number;
}

const SECTION_SWITCH_RE =
	/^\.(data|text|bss|const|cstring|literal\d+|section|const_data|zerofill|rodata)\b/;
const DATA_LABEL_RE =
	/^([A-Za-z_$][\w.$]*):\s*\.(asciz|ascii|quad|double|byte|word|long|short|space|zero|float|int)\b/;

/** Symbol-attribute directives (`.globl f`, `.private_extern f`, …): they
 *  name a real symbol, never a temporary. */
const SYMBOL_DIRECTIVE_RE =
	/^\.(?:globl|global|private_extern|weak_definition|weak_reference|weak|hidden|protected|alt_entry|no_dead_strip)\s+([^\s,]+)/;

/** Whether a section switch enters executable code. */
function is_text_section(t: string): boolean {
	return t === ".text" || /^\.section\s+__TEXT,__text\b/.test(t) || /^\.section\s+\.text\b/.test(t);
}

function strip(line: string): string {
	const i = line.indexOf("//");
	return (i === -1 ? line : line.slice(0, i)).trim();
}

function find_functions(lines: string[], local: string): FunctionRange[] {
	const stripped = lines.map(strip);
	const bl_targets = new Set<string>();
	for (const t of stripped) {
		// Called, or taken as a code pointer (a vtable, a thunk, a callback).
		const m =
			/^bl\s+([A-Za-z_$][\w.$]*)$/.exec(t) ??
			/^adrp?\s+\w+,\s*([A-Za-z_$][\w.$]*?)(?:@PAGE)?$/.exec(t) ??
			/^\.(?:quad|xword)\s+([A-Za-z_$][\w.$]*)$/.exec(t);
		if (m) bl_targets.add(m[1]);
	}
	const starts: { label: string; start: number }[] = [];
	let in_text = true;
	for (let i = 0; i < stripped.length; i++) {
		if (SECTION_SWITCH_RE.test(stripped[i])) in_text = is_text_section(stripped[i]);
		const m = /^([A-Za-z_$][\w.$]*):$/.exec(stripped[i]);
		if (!m || !in_text) continue;
		const name = m[1];
		if (name.startsWith(".") || name.startsWith(local) || name.startsWith("l_")) continue;
		// A call's return address (library_call_places.ts), not a function.
		if (name.startsWith("Lnomen_")) continue;
		// Walk back over the label's symbol directives (`.globl f`,
		// `.private_extern f`, `.weak_definition f`) to its alignment.
		let marker = false;
		for (let j = i - 1; j >= 0; j--) {
			const t = stripped[j];
			if (!t) continue;
			const sym = SYMBOL_DIRECTIVE_RE.exec(t);
			if (sym) {
				if (sym[1] === name) marker = true;
				continue;
			}
			if (t.startsWith(".p2align") || t === ".text") marker = true;
			break;
		}
		if (marker || bl_targets.has(name)) starts.push({ label: name, start: i });
	}
	const ranges: FunctionRange[] = [];
	for (let k = 0; k < starts.length; k++) {
		const limit = k + 1 < starts.length ? starts[k + 1].start : stripped.length;
		let end = starts[k].start;
		for (let i = starts[k].start + 1; i < limit; i++) {
			const t = stripped[i];
			if (SECTION_SWITCH_RE.test(t)) break;
			const dm = DATA_LABEL_RE.exec(t);
			if (dm && !dm[1].startsWith(local)) break;
			if (!t || t.startsWith(".p2align") || SYMBOL_DIRECTIVE_RE.test(t) || t.startsWith(".loc")) {
				continue;
			}
			end = i;
		}
		ranges.push({ label: starts[k].label, start: starts[k].start, end });
	}
	return ranges;
}

const SAVE_REG_RE = /^(x(?:19|2[0-8]|29|30)|fp|lr|d(?:[89]|1[0-5]))$/;

/** The CFI name of a callee-saved register, or undefined for a scratch one. */
function cfi_reg(r: string): string | undefined {
	if (r === "fp") r = "x29";
	if (r === "lr") r = "x30";
	if (!SAVE_REG_RE.test(r)) return undefined;
	return r.startsWith("d") ? "b" + r.slice(1) : "w" + r.slice(1);
}

/** An `#imm` operand, with an optional `lsl #12` shift. */
function imm(value: string, shift?: string): number {
	return Number(value) * (shift ? 4096 : 1);
}

interface FunctionCfi {
	/** Directives that follow the line at the index. */
	after: Map<number, string[]>;
	/** Directives that precede the line at the index. */
	before: Map<number, string[]>;
}

/** The unwind state at one point of a function: where the CFA is and
 *  where each saved callee-saved register's caller value lives. */
interface FrameState {
	/** The CFA register (`sp` or `w29`) and its offset. */
	reg: "sp" | "w29";
	offset: number;
	/** sp's distance below the CFA, while it is known. */
	sp: number | undefined;
	/** CFI register name → its save slot's offset from the CFA. */
	saved: Map<string, number>;
}

function clone_state(s: FrameState): FrameState {
	return { ...s, saved: new Map(s.saved) };
}

function same_state(a: FrameState, b: FrameState): boolean {
	if (a.reg !== b.reg || a.offset !== b.offset || a.saved.size !== b.saved.size) return false;
	for (const [r, at] of a.saved) if (b.saved.get(r) !== at) return false;
	return true;
}

/** The directives that move the CFI rules from `from` to `to`. */
function state_directives(from: FrameState, to: FrameState): string[] {
	const out: string[] = [];
	if (from.reg !== to.reg) out.push(`.cfi_def_cfa ${to.reg}, ${to.offset}`);
	else if (from.offset !== to.offset) out.push(`.cfi_def_cfa_offset ${to.offset}`);
	for (const [r, at] of to.saved) if (from.saved.get(r) !== at) out.push(`.cfi_offset ${r}, ${at}`);
	for (const r of from.saved.keys()) if (!to.saved.has(r)) out.push(`.cfi_restore ${r}`);
	return out;
}

/** A conditional or unconditional branch's label operand. */
const BRANCH_RE = /^(?:b(?:\.\w+)?|cbn?z \w+,|tbn?z \w+, #\d+,) ([\w.$]+)$/;

/**
 * CFI for one function, by simulating its frame along the instruction
 * stream: pushes and pops (`stp`/`str`/`ldp`/`ldr` with sp writeback),
 * `sub sp`/`add sp`, saves into and reloads from the frame, and the frame
 * pointer (`mov x29, sp` / `add x29, sp, #M` moves the CFA onto x29;
 * reloading x29 or `mov sp, x29` moves it back to sp). A branch carries its
 * state to its label, so a fast path taken before the frame exists, the
 * epilogue after a `ret`, and every teardown get their own rules. Directives
 * go wherever the state changes, so stepping through a prologue, an
 * epilogue or a shrink-wrapped frame all unwind. An sp change it can't
 * follow (`sub sp, sp, x9`) leaves the last rules in place.
 */
function function_cfi(lines: string[], range: FunctionRange): FunctionCfi {
	const after = new Map<number, string[]>();
	const before = new Map<number, string[]>();
	const text = (i: number) => strip(lines[i]).replace(/\s+/g, " ");
	const is_skippable = (t: string) =>
		!t || (t.startsWith(".") && !t.endsWith(":")) || /^[\w.$]+ = [\w.$]+$/.test(t);

	// Label positions, for branch targets (`1f`/`1b` numeric labels too).
	const label_at = new Map<string, number[]>();
	for (let i = range.start + 1; i <= range.end; i++) {
		const m = /^([\w.$]+):$/.exec(text(i));
		if (m) label_at.set(m[1], [...(label_at.get(m[1]) ?? []), i]);
	}
	const target = (name: string, from: number): number | undefined => {
		const numeric = /^(\d+)([fb])$/.exec(name);
		if (numeric) {
			const at = label_at.get(numeric[1]) ?? [];
			return numeric[2] === "f" ? at.find((i) => i > from) : at.filter((i) => i < from).pop();
		}
		return label_at.get(name)?.[0];
	};

	const entry: FrameState = { reg: "sp", offset: 0, sp: 0, saved: new Map() };
	let emitted = entry;
	let state: FrameState | undefined = clone_state(entry);
	/** The body's state, for code only reached by a backward branch. */
	let body: FrameState | undefined;
	const at_label = new Map<number, FrameState>();

	const push = (st: FrameState, n: number) => {
		if (st.sp === undefined) return;
		st.sp += n;
		if (st.reg === "sp") st.offset = st.sp;
	};
	const pop = (st: FrameState, n: number) => push(st, -n);
	const save = (st: FrameState, reg: string, sp_offset: number) => {
		const r = cfi_reg(reg);
		if (!r || st.saved.has(r) || st.sp === undefined) return;
		st.saved.set(r, -(st.sp - sp_offset));
	};
	const restore = (st: FrameState, reg: string, sp_offset?: number) => {
		const r = cfi_reg(reg);
		if (!r || st.sp === undefined) return;
		// Only a reload from the register's own save slot restores it.
		if (sp_offset !== undefined && st.saved.get(r) !== -(st.sp - sp_offset)) return;
		st.saved.delete(r);
	};
	const x29_written = (st: FrameState) => {
		// x29 no longer holds the frame base: the CFA goes back to sp.
		if (st.reg === "w29" && st.sp !== undefined) {
			st.reg = "sp";
			st.offset = st.sp;
		}
	};

	for (let i = range.start + 1; i <= range.end; i++) {
		const t = text(i);
		if (is_skippable(t)) continue;
		if (t.endsWith(":")) {
			const incoming = at_label.get(i);
			if (!state) state = clone_state(incoming ?? body ?? emitted);
			continue;
		}
		if (!state) state = clone_state(body ?? emitted);
		if (!same_state(emitted, state)) {
			const list = before.get(i) ?? [];
			list.push(...state_directives(emitted, state));
			before.set(i, list);
			emitted = clone_state(state);
		}
		const st = state;
		let m: RegExpExecArray | null;
		if ((m = /^stp (\w+), (\w+), \[sp, #-(\d+)\]!$/.exec(t))) {
			push(st, Number(m[3]));
			save(st, m[1], 0);
			save(st, m[2], 8);
		} else if ((m = /^str (\w+), \[sp, #-(\d+)\]!$/.exec(t))) {
			push(st, Number(m[2]));
			save(st, m[1], 0);
		} else if ((m = /^stp (\w+), (\w+), \[sp(?:, #(\d+))?\]$/.exec(t))) {
			save(st, m[1], Number(m[3] ?? 0));
			save(st, m[2], Number(m[3] ?? 0) + 8);
		} else if ((m = /^str (\w+), \[sp(?:, #(\d+))?\]$/.exec(t))) {
			save(st, m[1], Number(m[2] ?? 0));
		} else if ((m = /^ldp (\w+), (\w+), \[sp\], #(\d+)$/.exec(t))) {
			restore(st, m[1], 0);
			restore(st, m[2], 8);
			if (/^(x29|fp)$/.test(m[1]) || /^(x29|fp)$/.test(m[2])) x29_written(st);
			pop(st, Number(m[3]));
		} else if ((m = /^ldr (\w+), \[sp\], #(\d+)$/.exec(t))) {
			restore(st, m[1], 0);
			if (/^(x29|fp)$/.test(m[1])) x29_written(st);
			pop(st, Number(m[2]));
		} else if ((m = /^ldp (\w+), (\w+), \[sp(?:, #(\d+))?\]$/.exec(t))) {
			restore(st, m[1], Number(m[3] ?? 0));
			restore(st, m[2], Number(m[3] ?? 0) + 8);
			if (/^(x29|fp)$/.test(m[1]) || /^(x29|fp)$/.test(m[2])) x29_written(st);
		} else if ((m = /^ldr (\w+), \[sp(?:, #(\d+))?\]$/.exec(t))) {
			restore(st, m[1], Number(m[2] ?? 0));
			if (/^(x29|fp)$/.test(m[1])) x29_written(st);
		} else if ((m = /^sub sp, sp, #(\d+)(, lsl #12)?$/.exec(t))) {
			push(st, imm(m[1], m[2]));
		} else if ((m = /^add sp, sp, #(\d+)(, lsl #12)?$/.exec(t))) {
			pop(st, imm(m[1], m[2]));
		} else if (/^mov (x29|fp), sp$/.test(t)) {
			if (st.sp !== undefined) Object.assign(st, { reg: "w29", offset: st.sp });
		} else if ((m = /^add (?:x29|fp), sp, #(\d+)$/.exec(t))) {
			if (st.sp !== undefined) Object.assign(st, { reg: "w29", offset: st.sp - Number(m[1]) });
		} else if (/^mov sp, (x29|fp)$/.test(t)) {
			if (st.reg === "w29") st.sp = st.offset;
		} else if ((m = /^sub sp, (?:x29|fp), #(\d+)$/.exec(t))) {
			if (st.reg === "w29") st.sp = st.offset + Number(m[1]);
		} else if (/^\w+ sp,|\[sp, #-?\d+\]!|\[sp\], #/.test(t)) {
			// An sp change this can't follow.
			st.sp = undefined;
		} else if (/^\w+ (x29|fp),/.test(t) && !/^(str|stp|cmp|cbn?z|tbn?z)\b/.test(t)) {
			x29_written(st);
		}
		if (!body && st.reg === "w29" && /^(bl|blr|b|b\.\w+|cbn?z|tbn?z|ret)\b/.test(t)) {
			body = clone_state(st);
		}
		// Control flow: a branch hands its state to its target; `ret`, `b`
		// and `br` end the fall-through.
		const branch = BRANCH_RE.exec(t);
		if (branch) {
			const to = target(branch[1], i);
			if (to !== undefined && to > i && !at_label.has(to)) at_label.set(to, clone_state(st));
		}
		if (/^(ret|br)\b/.test(t) || /^b [\w.$]+$/.test(t)) state = undefined;
	}
	return { after, before };
}

/**
 * Mach-O folds a label difference (`.long A-B`, the DWARF ranges) to a
 * constant only when no non-temporary symbol lies between A and B. The
 * emitter's `.`-prefixed local labels (`.for_0`, `.return_1`) and raw
 * library asm's internal labels (`end_0`) are ordinary symbols there, so
 * rename every label that no symbol directive names (`.globl`,
 * `.private_extern`, `.weak_definition`, …) and that is not a function
 * entry to an assembler temporary (`L` prefix) — definitions and references
 * alike. Behavior is unchanged; the labels simply leave the symbol table.
 */
function make_labels_temporary(lines: string[], entries: Set<string>): void {
	const defined = new Set<string>();
	const exported = new Set<string>();
	for (const line of lines) {
		const m = /^\s*([A-Za-z_.$][\w.$]*):/.exec(line);
		if (m) defined.add(m[1]);
		// Symbol-attribute directives need a real (non-temporary) symbol.
		const g = SYMBOL_DIRECTIVE_RE.exec(line.trim());
		if (g) exported.add(g[1]);
	}
	for (const name of defined) {
		if (exported.has(name) || entries.has(name) || /^(L|l_)/.test(name)) defined.delete(name);
	}
	if (!defined.size) return;
	const token = /(^|[^\w.$])([A-Za-z_.$][\w.$]*)/g;
	for (let i = 0; i < lines.length; i++) {
		// Quoted strings (`.asciz "end_0"`) keep their text.
		lines[i] = lines[i]
			.split(/("[^"\\]*(?:\\.[^"\\]*)*")/)
			.map((part, j) =>
				j % 2
					? part
					: part.replace(token, (whole, pre: string, name: string) =>
							defined.has(name) ? `${pre}Lnm${name.startsWith(".") ? "" : "_"}${name}` : whole,
						),
			)
			.join("");
	}
}

function uleb(value: number): number[] {
	const bytes: number[] = [];
	do {
		let byte = value & 0x7f;
		value >>>= 7;
		if (value !== 0) byte |= 0x80;
		bytes.push(byte);
	} while (value !== 0);
	return bytes;
}

function sleb(value: number): number[] {
	const bytes: number[] = [];
	for (;;) {
		const byte = value & 0x7f;
		value >>= 7;
		const done = (value === 0 && (byte & 0x40) === 0) || (value === -1 && (byte & 0x40) !== 0);
		bytes.push(done ? byte : byte | 0x80);
		if (done) return bytes;
	}
}

const bytes = (list: number[]): string[] => list.map((b) => `.byte ${b}`);

function asciz(s: string): string {
	return `.asciz "${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const DW_OP_deref = 0x06;
const DW_OP_piece = 0x93;

function register_number(reg: string): { kind: "x" | "d"; n: number } | undefined {
	const m = /^([xwd])(\d+)$/.exec(reg);
	if (!m) return undefined;
	return { kind: m[1] === "d" ? "d" : "x", n: Number(m[2]) };
}

/** DW_OP_reg<n> / DW_OP_regx: the value is the register itself. */
function register_expr(reg: string): number[] | undefined {
	const r = register_number(reg);
	if (!r) return undefined;
	if (r.kind === "d") return [0x90, ...uleb(64 + r.n)]; // DW_OP_regx v<n>
	return r.n <= 31 ? [0x50 + r.n] : undefined;
}

/**
 * A heap array's length word (`offset` 0) or elements (`offset` 8): the
 * reg/slot holds a pointer to the header, or to the elements (8 bytes past
 * it).
 */
function heap_array_expr(loc: AsmVarLocation, offset: number): number[] | undefined {
	const shift = offset - (loc.array === "elements" ? 8 : 0);
	const reg = loc.reg ?? loc.param_reg;
	let expr: number[];
	if (reg !== undefined) {
		const r = register_number(reg);
		if (!r || r.kind !== "x" || r.n > 31) return undefined;
		expr = [0x70 + r.n, ...sleb(0)]; // DW_OP_breg<n> 0: the pointer
	} else {
		expr = [0x91, ...sleb(loc.slot!), DW_OP_deref]; // DW_OP_fbreg, DW_OP_deref
	}
	if (loc.deref) expr.push(DW_OP_deref);
	// DW_OP_plus_uconst k, or DW_OP_constu k, DW_OP_minus
	if (shift > 0) expr.push(0x23, ...uleb(shift));
	if (shift < 0) expr.push(0x10, ...uleb(-shift), 0x1c);
	return expr;
}

/** DW_OP_breg<n> <offset>: the value is in memory at the address in the
 *  register (plus the offset). */
function register_address_expr(reg: string, offset = 0): number[] | undefined {
	const r = register_number(reg);
	if (!r || r.kind !== "x" || r.n > 31) return undefined;
	return [0x70 + r.n, ...sleb(offset)];
}

/**
 * DWARF location expression for a sampled variable location. `is_pointer`
 * says the described type is a pointer (a class or trait handle): a
 * parameter register then holds the pointer itself rather than the address
 * of the value. `elements` marks a stack array, whose slot (or address)
 * is its first element: the described struct starts at the length word
 * 8 bytes before it.
 */
function base_location_expr(
	loc: AsmVarLocation,
	is_pointer: boolean,
	elements = false,
): number[] | undefined {
	const back = elements ? -8 : 0;
	if (loc.param_reg !== undefined) {
		return is_pointer ? register_expr(loc.param_reg) : register_address_expr(loc.param_reg, back);
	}
	if (loc.deref || (elements && loc.reg !== undefined)) {
		// The reg/slot holds the value's address (a `ref` binding, or an
		// array's elements).
		if (loc.reg !== undefined) return register_address_expr(loc.reg, back);
		const expr = [0x91, ...sleb(loc.slot!), DW_OP_deref]; // DW_OP_fbreg, DW_OP_deref
		// DW_OP_constu 8, DW_OP_minus
		return elements ? [...expr, 0x10, 8, 0x1c] : expr;
	}
	if (loc.reg !== undefined) return register_expr(loc.reg);
	return [0x91, ...sleb(loc.slot! + back)]; // DW_OP_fbreg
}

type DwarfType =
	| { kind: "base"; name: string; encoding: number; size: number }
	| { kind: "struct"; name: string; size: number; members: DwarfMember[] }
	| { kind: "pointer"; to: string }
	| { kind: "array"; of: string; count?: number }
	| { kind: "enum"; name: string; size: number; values: { name: string; value: number }[] };

interface DwarfMember {
	name: string;
	offset: number;
	type: string;
}

/**
 * The type table: Nomen types described for the debugger, keyed by a stable
 * name. Built lazily as variables reference them.
 */
class TypeTable {
	types = new Map<string, DwarfType>();

	constructor(private status: BuildStatus) {}

	/** Key of the described type, or undefined when it can't be described.
	 *  A `ref` describes its target (the location carries the deref). */
	describe(type: Type): string | undefined {
		if (type.elem || type.func_params) return undefined;
		if (type.tuple_types?.length && !type.is_array) {
			// A tuple is a generated struct with fields `_0`, `_1`, …
			const key = this.named(tuple_struct_name(type.tuple_types));
			const desc = key ? this.types.get(key) : undefined;
			if (desc?.kind === "struct" && desc.name.startsWith("_Tuple_")) {
				const elements = desc.members.map((m) => this.display_name(m.type));
				desc.name = `[${elements.join(", ")}]`;
			}
			return key;
		}
		if (type.is_view) {
			const elem = this.describe(plain(type));
			if (!elem) return undefined;
			// `view string` borrows one string's chars: same (ptr, len) shape.
			if (elem === "string") return elem;
			return this.view_type(elem);
		}
		if (type.storage_kind === "stack_array" || type.storage_kind === "heap_array") {
			const elem = this.describe(plain(type));
			if (!elem) return undefined;
			if (type.storage_kind === "heap_array") return this.pointer_to(this.array_struct(elem));
			const count = Number((type.length as unknown as { value?: string } | undefined)?.value);
			return this.array_struct(elem, Number.isInteger(count) && count >= 0 ? count : undefined);
		}
		if (type.type_args?.length) {
			const mono = resolve_mono_type(type, this.status);
			if (mono === type) return undefined;
			return this.named(mono.name);
		}
		return this.named(type.name);
	}

	/** The nullable form of a described type: the value with its `_has`
	 *  flag right after it (the location stitches the two together). */
	nullable(key: string): string {
		const nkey = `${key}?`;
		if (!this.types.has(nkey)) {
			const size = this.size_of(key);
			this.types.set(nkey, {
				kind: "struct",
				name: `${this.display_name(key)}?`,
				size: size + 1,
				members: [
					{ name: "value", offset: 0, type: key },
					{ name: "has", offset: size, type: this.bool_type() },
				],
			});
		}
		return nkey;
	}

	is_pointer(key: string): boolean {
		return this.types.get(key)?.kind === "pointer";
	}

	size_of(key: string): number {
		const t = this.types.get(key);
		if (!t) return 8;
		switch (t.kind) {
			case "base":
			case "struct":
			case "enum":
				return t.size;
			case "pointer":
				return 8;
			case "array":
				return (t.count ?? 0) * this.size_of(t.of);
		}
	}

	private display_name(key: string): string {
		const t = this.types.get(key);
		if (t && "name" in t) return t.name;
		if (t?.kind === "pointer") return `${this.display_name(t.to)}*`;
		return key;
	}

	private named(name: string): string | undefined {
		if (this.types.has(name)) return name;
		const builtin = get_built_in_type(name);
		if (builtin) {
			if (builtin.kind === "string") return this.string_type();
			if (builtin.kind === "func" || !builtin.bytes) return undefined;
			const encoding =
				builtin.kind === "float"
					? 0x04 // DW_ATE_float
					: builtin.kind === "bool"
						? 0x02 // DW_ATE_boolean
						: builtin.kind === "char"
							? 0x08 // DW_ATE_unsigned_char
							: builtin.signed
								? 0x05 // DW_ATE_signed
								: 0x07; // DW_ATE_unsigned
			this.types.set(name, { kind: "base", name, encoding, size: builtin.bytes });
			return name;
		}
		const enum_node = this.status.enums.find((e) => e.name === name);
		if (enum_node) return this.enum_type(enum_node);
		if (this.status.traits.some((t) => t.name === name)) {
			// A trait handle points at the concrete struct (vtable first):
			// shown as an opaque pointer.
			const opaque = `%trait:${name}`;
			this.types.set(opaque, { kind: "struct", name, size: 0, members: [] });
			return this.pointer_to(opaque);
		}
		const struct = structs_named(this.status.structs, name).at(0);
		if (!struct || struct.is_generic || struct.is_simple_type) return undefined;
		const desc: DwarfType = {
			kind: "struct",
			name,
			size: get_struct_size(name, this.status),
			members: [],
		};
		// Registered before the members so self-referencing fields resolve.
		this.types.set(name, desc);
		for (const field of layout_fields(struct, this.status)) {
			if (!field.type) continue;
			let member_type = this.describe(field.type);
			if (!member_type) continue;
			// A nullable field's `_has` flag word follows its value.
			if (field.type.is_nullable && !this.is_pointer(member_type)) {
				member_type = this.nullable(member_type);
			}
			desc.members.push({
				name: field.name,
				offset: get_field_offset(name, field.name, this.status),
				type: member_type,
			});
		}
		if (!struct.is_class) return name;
		return this.pointer_to(name);
	}

	/**
	 * A plain enum is an 8-byte tag: an enumeration type names its cases.
	 * An enum with associated data is the tag word followed by the active
	 * case's payload: a struct with the tag and one member per case, every
	 * case's payload at offset 8 (only the active one is meaningful).
	 */
	private enum_type(enum_node: BuildStatus["enums"][number]): string | undefined {
		const name = enum_node.name;
		const tag_key = enum_node.has_associated_data ? `%tag:${name}` : name;
		if (!this.types.has(tag_key)) {
			this.types.set(tag_key, {
				kind: "enum",
				name: enum_node.has_associated_data ? `${name}.tag` : name,
				size: 8,
				values: enum_node.cases.map((c, i) => ({ name: c.name, value: c.tag_index ?? i })),
			});
		}
		if (!enum_node.has_associated_data) return name;
		if (this.types.has(name)) return name;
		const desc: DwarfType = {
			kind: "struct",
			name,
			size: get_enum_size(name, this.status),
			members: [{ name: "tag", offset: 0, type: tag_key }],
		};
		this.types.set(name, desc);
		for (const c of enum_node.cases) {
			if (!c.params.length) continue;
			const case_key = `%case:${name}.${c.name}`;
			const members: DwarfMember[] = [];
			let offset = 0;
			let size = 0;
			for (const p of c.params) {
				const member_type = p.type ? this.describe(p.type) : undefined;
				if (member_type) members.push({ name: p.name, offset, type: member_type });
				offset += p.type ? get_type_size(p.type, this.status) : 8;
				size = offset;
			}
			this.types.set(case_key, { kind: "struct", name: `${name}.${c.name}`, size, members });
			desc.members.push({ name: c.name, offset: 8, type: case_key });
		}
		return name;
	}

	private pointer_to(key: string): string {
		const ptr = `${key}*`;
		if (!this.types.has(ptr)) this.types.set(ptr, { kind: "pointer", to: key });
		return ptr;
	}

	/** An array's storage: the length word, then the elements. */
	private array_struct(elem: string, count?: number): string {
		const key = `${elem}[${count ?? ""}]`;
		if (this.types.has(key)) return key;
		const items = `%items:${key}`;
		this.types.set(items, { kind: "array", of: elem, count });
		this.types.set(key, {
			kind: "struct",
			name: `${this.display_name(elem)}[${count ?? ""}]`,
			size: 8 + (count ?? 0) * this.size_of(elem),
			members: [
				{ name: "length", offset: 0, type: this.long_type() },
				{ name: "items", offset: 8, type: items },
			],
		});
		return key;
	}

	private view_type(elem: string): string {
		const key = `%view:${elem}`;
		if (!this.types.has(key)) {
			this.types.set(key, {
				kind: "struct",
				name: `view ${this.display_name(elem)}`,
				size: 16,
				members: [
					{ name: "ptr", offset: 0, type: this.pointer_to(elem) },
					{ name: "len", offset: 8, type: this.long_type() },
				],
			});
		}
		return key;
	}

	long_key(): string {
		return this.long_type();
	}

	private long_type(): string {
		if (!this.types.has("%len")) {
			this.types.set("%len", { kind: "base", name: "long", encoding: 0x05, size: 8 });
		}
		return "%len";
	}

	private bool_type(): string {
		return this.named("bool") ?? this.long_type();
	}

	private string_type(): string {
		if (!this.types.has("string")) {
			this.types.set("%char", { kind: "base", name: "char", encoding: 0x06, size: 1 });
			this.types.set("string", {
				kind: "struct",
				name: "string",
				size: 16,
				members: [
					{ name: "ptr", offset: 0, type: this.pointer_to("%char") },
					{ name: "len", offset: 8, type: this.long_type() },
				],
			});
		}
		return "string";
	}
}

/** `type` without its array/view/ref/nullable modifiers: the element (or
 *  referenced) type. */
function plain(type: Type): Type {
	const copy = Object.assign(Object.create(Object.getPrototypeOf(type)), type) as Type;
	copy.storage_kind = undefined;
	copy.length = undefined;
	copy.is_ref = false;
	copy.is_nullable = false;
	return copy;
}

interface DwarfVariable {
	name: string;
	is_param: boolean;
	type: string;
	loclist: string;
	/** A heap array, described like a C variable-length array: an
	 *  artificial `__len_<name>` variable reads the length word, and the
	 *  variable's array type takes its element count from it. */
	dynamic?: { id: number; elem: string; count_loclist: string };
}

interface DwarfBlock {
	begin: string;
	end: string;
	vars: DwarfVariable[];
	blocks: DwarfBlock[];
}

interface Subprogram {
	id: number;
	name: string;
	file?: number;
	line?: number;
	vars: DwarfVariable[];
	blocks: DwarfBlock[];
}

export function add_aarch64_debug_info(
	code: string,
	state: DebugState,
	generated_file: string,
	status: BuildStatus,
): string {
	const platform = status.platform;
	const mach_o = !platform || platform === "macos" || platform === "ios";
	const local = mach_o ? "L" : ".L";
	const lines = code.split("\n");
	if (mach_o) {
		const entries = new Set(find_functions(lines, local).map((f) => f.label));
		make_labels_temporary(lines, entries);
	}
	const functions = find_functions(lines, local);
	if (!functions.length) return code;

	// Every function opens with an explicit `.loc`: a recorded Nomen
	// function at its declaration line, anything else (runtime helpers, raw
	// library routines) at line 0 ("no source") so it never inherits the
	// previous function's last statement line.
	// The generated file names that "no source" code (lldb shows
	// `main.s:0` rather than an unrelated `.nm` file).
	const generated = path.resolve(generated_file);
	if (!state.files.has(generated)) state.files.set(generated, state.files.size + 1);
	const entry_file = state.files.get(generated)!;

	// Statement ids → the first line carrying them (unrolling may duplicate
	// a statement; later copies stay unlabelled).
	const statement_lines = new Map<number, number>();
	for (let i = 0; i < lines.length; i++) {
		const m = /^\s*\.loc\b.*\/\/ nm_s(\d+)\s*$/.exec(lines[i]);
		if (m && !statement_lines.has(Number(m[1]))) statement_lines.set(Number(m[1]), i);
	}

	const after = new Map<number, string[]>();
	const before = new Map<number, string[]>();
	const push = (map: Map<number, string[]>, i: number, items: string[]) => {
		const list = map.get(i) ?? [];
		list.push(...items);
		map.set(i, list);
	};
	for (const [id, i] of statement_lines) push(before, i, [`${local}nm_s${id}:`]);

	const types = new TypeTable(status);
	const loc_lists: string[] = [];
	let dynamic_count = 0;
	const subprograms: Subprogram[] = [];
	functions.forEach((range, id) => {
		const record = state.functions.get(range.label);
		const begin = `${local}nm_fbeg${id}`;
		const end = `${local}nm_fend${id}`;
		const loc = record ? `.loc ${record.file} ${record.line} 0` : `.loc ${entry_file} 0 0`;
		push(after, range.start, [begin + ":", ".cfi_startproc", loc]);
		const cfi = function_cfi(lines, range);
		for (const [i, items] of cfi.after) push(after, i, items);
		for (const [i, items] of cfi.before) push(before, i, items);
		push(after, range.end, [end + ":", ".cfi_endproc"]);
		const sp: Subprogram = {
			id,
			name: record?.name ?? range.label.replace(/^_/, ""),
			file: record?.file,
			line: record?.line,
			vars: [],
			blocks: [],
		};
		subprograms.push(sp);
		if (!record) return;

		const in_function = (line: number | undefined): line is number =>
			line !== undefined && line > range.start && line <= range.end;
		// The function's statements in physical order (passes may have
		// dropped some), each covering the code up to the next one.
		const samples = record.samples
			.map((s) => ({ ...s, line: statement_lines.get(s.id) }))
			.filter((s) => in_function(s.line))
			.sort((a, b) => a.line! - b.line!);

		const scope_vars = new Map<number, DwarfVariable[]>();
		for (const [key, variable] of record.variables) {
			const value_key = types.describe(variable.type);
			if (!value_key) continue;
			const is_pointer = types.is_pointer(value_key);
			const elements = variable.type.storage_kind === "stack_array";
			let type_key = value_key;
			const entries: string[] = [];
			const count_entries: string[] = [];
			const elem_key = variable.type.is_array ? types.describe(plain(variable.type)) : undefined;
			const dynamic = !!elem_key && samples.some((s) => s.locs.get(key)?.array !== undefined);
			// The length variable's type must be in the table before its labels are assigned.
			if (dynamic) types.long_key();
			for (let k = 0; k < samples.length; k++) {
				const where = samples[k].locs.get(key);
				if (!where) continue;
				const from = `${local}nm_s${samples[k].id}`;
				const to = k + 1 < samples.length ? `${local}nm_s${samples[k + 1].id}` : end;
				if (dynamic) {
					if (!where.array) continue;
					const items = heap_array_expr(where, 8);
					const count = heap_array_expr(where, 0);
					if (!items || !count) continue;
					entries.push(`.quad ${from}-${begin}`, `.quad ${to}-${begin}`);
					entries.push(`.short ${items.length}`, ...bytes(items));
					count_entries.push(`.quad ${from}-${begin}`, `.quad ${to}-${begin}`);
					count_entries.push(`.short ${count.length}`, ...bytes(count));
					continue;
				}
				let expr = base_location_expr(where, is_pointer, elements);
				if (!expr) continue;
				if (where.has && !is_pointer) {
					// A nullable's value and `_has` flag live apart: one
					// composite location pieces them into the `T?` struct.
					const has = base_location_expr(where.has, false);
					if (!has) continue;
					expr = [...expr, DW_OP_piece, ...uleb(types.size_of(value_key)), ...has, DW_OP_piece, 1];
					type_key = types.nullable(value_key);
				}
				entries.push(`.quad ${from}-${begin}`, `.quad ${to}-${begin}`);
				entries.push(`.short ${expr.length}`, ...bytes(expr));
			}
			if (!entries.length) continue;
			// A base-address selection entry makes the ranges function-relative:
			// a difference against the CU's first function would cross other
			// functions' symbols, which Mach-O cannot fold to a constant.
			const add_list = (list_entries: string[]): string => {
				const label = `${local}nm_loc${loc_lists.length}`;
				loc_lists.push(
					label + ":",
					".quad -1",
					`.quad ${begin}`,
					...list_entries,
					".quad 0",
					".quad 0",
				);
				return label;
			};
			const label = add_list(entries);
			const list = scope_vars.get(variable.scope) ?? [];
			list.push({
				name: source_name(variable.name),
				is_param: variable.is_param,
				type: type_key,
				loclist: label,
				dynamic: dynamic
					? { id: dynamic_count++, elem: elem_key!, count_loclist: add_list(count_entries) }
					: undefined,
			});
			scope_vars.set(variable.scope, list);
		}

		// Lexical blocks: a scope covers its statements, from the first one
		// to the statement that follows the block. A scope with no labelled
		// statement (or no variables anywhere inside) merges into its parent.
		const sample_ids = samples.map((s) => s.id);
		const block_of = (scope: number): DwarfBlock | undefined => {
			const s = record.scopes[scope];
			const first = sample_ids.find((n) => n >= s.first_stmt && n < s.end_stmt);
			if (first === undefined) return undefined;
			const first_line = statement_lines.get(first)!;
			const next = sample_ids.find((n) => n >= s.end_stmt && statement_lines.get(n)! > first_line);
			return {
				begin: `${local}nm_s${first}`,
				end: next !== undefined ? `${local}nm_s${next}` : end,
				vars: [],
				blocks: [],
			};
		};
		const fill = (scope: number, target: { vars: DwarfVariable[]; blocks: DwarfBlock[] }) => {
			target.vars.push(...(scope_vars.get(scope) ?? []));
			record.scopes.forEach((child, index) => {
				if (index === 0 || child.parent !== scope) return;
				const block = block_of(index);
				if (!block) {
					fill(index, target);
					return;
				}
				fill(index, block);
				if (block.vars.length || block.blocks.length) target.blocks.push(block);
			});
		};
		fill(0, sp);
	});

	const out: string[] = [];
	for (const [file, n] of [...state.files].sort((a, b) => a[1] - b[1])) {
		out.push(`.file ${n} "${file.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
	}
	for (let i = 0; i < lines.length; i++) {
		const b = before.get(i);
		if (b) out.push(...b);
		out.push(lines[i]);
		const a = after.get(i);
		if (a) out.push(...a);
	}

	out.push(...debug_sections(state, subprograms, types, loc_lists, generated_file, mach_o, local));
	return out.join("\n") + "\n";
}

function debug_sections(
	state: DebugState,
	subprograms: Subprogram[],
	types: TypeTable,
	loc_lists: string[],
	generated_file: string,
	mach_o: boolean,
	local: string,
): string[] {
	const section = (name: string) =>
		mach_o ? `.section __DWARF,__${name},regular,debug` : `.section .${name},"",@progbits`;
	const DW_FORM_addr = 0x01;
	const DW_FORM_data1 = 0x0b;
	const DW_FORM_data2 = 0x05;
	const DW_FORM_data4 = 0x06;
	const DW_FORM_string = 0x08;
	const DW_FORM_sdata = 0x0d;
	const DW_FORM_udata = 0x0f;
	const DW_FORM_ref4 = 0x13;
	const DW_FORM_sec_offset = 0x17;
	const DW_FORM_exprloc = 0x18;
	const DW_FORM_flag_present = 0x19;
	const abbrev = (code: number, tag: number, children: boolean, attrs: [number, number][]) => {
		const out = [code, tag, children ? 1 : 0];
		for (const [a, f] of attrs) out.push(a, f);
		out.push(0, 0);
		return bytes(out);
	};
	const variable_attrs: [number, number][] = [
		[0x03, DW_FORM_string], // name
		[0x49, DW_FORM_ref4], // type
		[0x02, DW_FORM_sec_offset], // location (loclist)
	];
	const a: string[] = [section("debug_abbrev"), `${local}nm_abbrev:`];
	a.push(
		...abbrev(1, 0x11, true, [
			[0x25, DW_FORM_string], // producer
			[0x13, DW_FORM_data2], // language
			[0x03, DW_FORM_string], // name
			[0x1b, DW_FORM_string], // comp_dir
			[0x10, DW_FORM_sec_offset], // stmt_list
			[0x11, DW_FORM_addr], // low_pc
			[0x55, DW_FORM_sec_offset], // ranges
		]),
		...abbrev(2, 0x2e, true, [
			[0x11, DW_FORM_addr],
			[0x12, DW_FORM_data4],
			[0x40, DW_FORM_exprloc], // frame_base
			[0x03, DW_FORM_string],
			[0x3a, DW_FORM_udata], // decl_file
			[0x3b, DW_FORM_udata], // decl_line
			[0x3f, DW_FORM_flag_present], // external
		]),
		...abbrev(3, 0x2e, false, [
			[0x11, DW_FORM_addr],
			[0x12, DW_FORM_data4],
			[0x40, DW_FORM_exprloc],
			[0x03, DW_FORM_string],
			[0x3f, DW_FORM_flag_present],
		]),
		...abbrev(4, 0x34, false, variable_attrs), // DW_TAG_variable
		...abbrev(5, 0x05, false, variable_attrs), // DW_TAG_formal_parameter
		...abbrev(6, 0x24, false, [
			[0x03, DW_FORM_string],
			[0x3e, DW_FORM_data1], // encoding
			[0x0b, DW_FORM_data1], // byte_size
		]),
		...abbrev(7, 0x13, true, [
			[0x03, DW_FORM_string],
			[0x0b, DW_FORM_udata], // byte_size
		]),
		...abbrev(8, 0x0d, false, [
			[0x03, DW_FORM_string],
			[0x49, DW_FORM_ref4],
			[0x38, DW_FORM_udata], // data_member_location
		]),
		...abbrev(9, 0x0f, false, [
			[0x49, DW_FORM_ref4],
			[0x0b, DW_FORM_data1],
		]),
		...abbrev(10, 0x01, true, [[0x49, DW_FORM_ref4]]), // DW_TAG_array_type
		...abbrev(11, 0x21, false, [[0x37, DW_FORM_udata]]), // DW_TAG_subrange_type, count
		...abbrev(12, 0x21, false, []), // DW_TAG_subrange_type, unknown count
		...abbrev(13, 0x04, true, [
			[0x03, DW_FORM_string],
			[0x0b, DW_FORM_data1],
		]), // DW_TAG_enumeration_type
		...abbrev(14, 0x28, false, [
			[0x03, DW_FORM_string],
			[0x1c, DW_FORM_sdata], // const_value
		]), // DW_TAG_enumerator
		...abbrev(15, 0x0b, true, [
			[0x11, DW_FORM_addr],
			[0x12, DW_FORM_data4],
		]), // DW_TAG_lexical_block
		...abbrev(16, 0x34, false, [...variable_attrs, [0x34, DW_FORM_flag_present]]), // artificial variable
		...abbrev(17, 0x21, false, [[0x37, DW_FORM_ref4]]), // DW_TAG_subrange_type, count variable
		".byte 0",
	);

	const entry = state.map.entry_file || generated_file;
	const slash = entry.lastIndexOf("/");
	const comp_dir = slash > 0 ? entry.slice(0, slash) : ".";
	const info_base = `${local}nm_info`;
	const type_label = new Map<string, string>();
	[...types.types.keys()].forEach((key, i) => type_label.set(key, `${local}nm_ty${i}`));
	const ref = (key: string) => `.long ${type_label.get(key)}-${info_base}`;
	const info: string[] = [section("debug_info"), `${info_base}:`];
	info.push(
		`.long ${local}nm_info_end-${local}nm_info_start`,
		`${local}nm_info_start:`,
		".short 4",
		mach_o ? ".long 0" : `.long ${local}nm_abbrev`,
		".byte 8",
		".byte 1",
		asciz("nomen"),
		// DW_LANG_C99: lldb's expression evaluator treats the frames as C.
		".short 0x000c",
		asciz(entry),
		asciz(comp_dir),
		mach_o ? ".long 0" : `.long ${local}nm_line_start`,
		// low_pc 0 plus a range list of the subprograms: a CU-wide
		// high_pc span would cross function symbols, which Mach-O cannot
		// fold into a constant, while absolute range entries just relocate.
		".quad 0",
		mach_o ? ".long 0" : `.long ${local}nm_ranges`,
	);
	const loc_base = `${local}nm_debug_loc`;
	const dynamic_arrays: string[] = [];
	const loclist_ref = (label: string) => (mach_o ? `.long ${label}-${loc_base}` : `.long ${label}`);
	const emit_vars = (vars: DwarfVariable[]) => {
		for (const v of vars) {
			let type = ref(v.type);
			if (v.dynamic) {
				const count = `${local}nm_dcnt${v.dynamic.id}`;
				const array = `${local}nm_darr${v.dynamic.id}`;
				info.push(`${count}:`, ".byte 16", asciz(`__len_${v.name}`), ref(types.long_key()));
				info.push(loclist_ref(v.dynamic.count_loclist));
				// The array type sits at CU level, as clang places a VLA's.
				dynamic_arrays.push(`${array}:`, ".byte 10", ref(v.dynamic.elem));
				dynamic_arrays.push(".byte 17", `.long ${count}-${info_base}`, ".byte 0");
				type = `.long ${array}-${info_base}`;
			}
			// A heap-array parameter is declared as a variable: lldb resolves a
			// parameter's dynamic count only the first time it shows the type,
			// and lists `{}` once another frame's array was printed.
			info.push(v.is_param && !v.dynamic ? ".byte 5" : ".byte 4", asciz(v.name), type);
			info.push(loclist_ref(v.loclist));
		}
	};
	const emit_blocks = (blocks: DwarfBlock[]) => {
		for (const b of blocks) {
			info.push(".byte 15", `.quad ${b.begin}`, `.long ${b.end}-${b.begin}`);
			emit_vars(b.vars);
			emit_blocks(b.blocks);
			info.push(".byte 0");
		}
	};
	for (const sp of subprograms) {
		info.push(sp.line !== undefined ? ".byte 2" : ".byte 3");
		info.push(`.quad ${local}nm_fbeg${sp.id}`);
		info.push(`.long ${local}nm_fend${sp.id}-${local}nm_fbeg${sp.id}`);
		// DW_OP_reg29: the frame base is x29 (sp after the prologue).
		info.push(".byte 1", ".byte 0x6d");
		info.push(asciz(sp.name));
		if (sp.line === undefined) continue;
		info.push(...bytes(uleb(sp.file ?? 1)), ...bytes(uleb(sp.line)));
		emit_vars(sp.vars);
		emit_blocks(sp.blocks);
		info.push(".byte 0");
	}
	for (const [key, t] of types.types) {
		info.push(`${type_label.get(key)}:`);
		switch (t.kind) {
			case "base":
				info.push(".byte 6", asciz(t.name), `.byte ${t.encoding}`, `.byte ${t.size}`);
				break;
			case "pointer":
				info.push(".byte 9", ref(t.to), ".byte 8");
				break;
			case "array":
				info.push(".byte 10", ref(t.of));
				info.push(
					...(t.count !== undefined ? [".byte 11", ...bytes(uleb(t.count))] : [".byte 12"]),
				);
				info.push(".byte 0");
				break;
			case "enum":
				info.push(".byte 13", asciz(t.name), `.byte ${t.size}`);
				for (const v of t.values) info.push(".byte 14", asciz(v.name), ...bytes(sleb(v.value)));
				info.push(".byte 0");
				break;
			case "struct":
				info.push(".byte 7", asciz(t.name), ...bytes(uleb(t.size)));
				for (const m of t.members) {
					info.push(".byte 8", asciz(m.name), ref(m.type), ...bytes(uleb(m.offset)));
				}
				info.push(".byte 0");
				break;
		}
	}
	info.push(...dynamic_arrays);
	info.push(".byte 0", `${local}nm_info_end:`);
	const loc = [section("debug_loc"), `${loc_base}:`, ...loc_lists];
	const ranges = [section("debug_ranges"), `${local}nm_ranges:`];
	for (const sp of subprograms) {
		ranges.push(`.quad ${local}nm_fbeg${sp.id}`, `.quad ${local}nm_fend${sp.id}`);
	}
	ranges.push(".quad 0", ".quad 0");
	const line = [section("debug_line"), `${local}nm_line_start:`];
	return ["", ...a, ...info, ...loc, ...ranges, ...line];
}
