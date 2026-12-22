/**
 * Lifts emitted AArch64 assembly text into structured form and validates it.
 *
 * Runs over the backend's own output at build time, so a malformed emission
 * (unknown mnemonic, wrong operand shapes, a branch to a label that doesn't
 * exist, a conditional branch reading flags nothing set, an unbalanced stack)
 * fails the build immediately with the offending line — instead of surfacing
 * as an assembler error or a silent miscompile deep in a test run.
 *
 * Phase 1 scope: parse + validate + trivially faithful re-emission (every
 * line keeps its original text). Dataflow passes operate on this structure
 * in later phases. The mnemonic table in asm_ir.ts is the contract: new
 * emissions must be added there or the lift fails.
 */

import { split_lines } from "../build_common/asm_lines.ts";
import {
	is_alias_line,
	type AsmInstruction,
	type AsmLine,
	type LiftedFunction,
	type LiftError,
	type Operand,
	MNEMONICS,
	reg_class,
} from "./asm_ir.ts";

/** Per-position operand class (see asm_ir.ts MNEMONICS). */
type Pos = "r" | "f" | "i" | "c" | "l" | "m";

export interface LiftResult {
	ok: boolean;
	errors: LiftError[];
	lines: AsmLine[];
	functions: LiftedFunction[];
}

const COND_TOKEN_RE = /^(eq|ne|gt|ge|lt|le|hi|hs|lo|ls|mi|pl)$/;
const SHIFT_TOKEN_RE = /^(?:lsl|lsr|asr)\s+#(\d+)$/;

/** Parse an operand list (already comma-split at top level). Shift tokens
 *  (`lsl #3`) attach to the preceding register operand — a shifted source
 *  still just reads that register. Returns null on any unknown token. */
// Ops whose bare-word operands are code labels, never condition codes: a
// function named like one (`hi`, `eq`, `lo`) is a label there (`bl hi`).
// libc entry points the empty-string runtime (A64_EMPTY_STRING_RUNTIME in
// build.ts) tail-branches to: defined at link time, never in the file.
const LIBC_TAIL_TARGETS = new Set([
	"_free",
	"_nomen_free",
	"_nomen_free_wrap",
	"_realloc",
	"_malloc",
	"_malloc_type_malloc",
	"_nomen_string_malloc",
]);
const LABEL_OPS = new Set(["b", "bl", "cbz", "cbnz", "tbz", "tbnz", "adr", "adrp"]);

export function try_parse_operands(parts: string[], op?: string): Operand[] | null {
	const operands: Operand[] = [];
	const labels_only = op !== undefined && LABEL_OPS.has(op);
	for (let p = 0; p < parts.length; p++) {
		const tok = parts[p];
		if (tok.startsWith("[")) {
			const mem = parse_mem(parts, p);
			if (!mem) return null;
			operands.push({ kind: "mem", ...mem.mem } as Operand);
			p = mem.next - 1;
			continue;
		}
		const cond_m = labels_only ? null : COND_TOKEN_RE.exec(tok);
		if (cond_m) {
			operands.push({ kind: "cond", code: cond_m[1] });
			continue;
		}
		const parsed = parse_operand(tok);
		if (parsed === "labelish") {
			operands.push({ kind: "label", name: tok });
			continue;
		}
		if (parsed !== null) {
			operands.push(parsed);
			continue;
		}
		// Shift qualifier on the previous register or immediate operand —
		// `add x0, x1, x2, lsl #3` rides the register; `movk x0, #1, lsl #16`
		// is part of the immediate's own encoding (bit position).
		const shift_m = SHIFT_TOKEN_RE.exec(tok);
		if (shift_m && operands.length > 0) {
			const prev = operands[operands.length - 1];
			if (prev.kind === "reg" || prev.kind === "imm") continue;
		}
		return null;
	}
	return operands;
}

/**
 * Parse a single instruction line into structured form (null when the line
 * is not an instruction — label, directive, comment, blank, OR an
 * instruction outside the contract table). Shared by the validator and the
 * phase-2 optimizer so both see identical shapes.
 *
 * Memoized by raw text: the post-processing pipeline (frame slots, coalesce,
 * loop promote, if-convert, float forwarding, widen masks, …) plus the
 * validators each re-parse the SAME instruction texts — prologue/epilogue
 * lines repeat across every function, so the hit rate is very high. Every
 * call returns a PRIVATE deep copy (the passes treat parsed instructions as
 * mutable IR — coalesce renames operands in place — so sharing a parsed
 * object would corrupt the memo and cross-pass state).
 */
const parse_memo = new Map<string, AsmInstruction | null>();
const PARSE_MEMO_CAP = 200_000;

function clone_parsed(c: AsmInstruction, line: number): AsmInstruction {
	return {
		text: c.text,
		op: c.op,
		setsFlags: c.setsFlags,
		readsFlags: c.readsFlags,
		operands: c.operands.map((o): Operand => {
			const copy = { ...o };
			if (copy.kind === "mem" && copy.offset) copy.offset = { ...copy.offset };
			return copy;
		}),
		line,
	};
}

export function parse_asm_instruction(text: string, line: number): AsmInstruction | null {
	const cached = parse_memo.get(text);
	if (cached !== undefined) return cached === null ? null : clone_parsed(cached, line);
	const parsed = parse_asm_instruction_uncached(text, line);
	if (parse_memo.size >= PARSE_MEMO_CAP) parse_memo.clear();
	parse_memo.set(text, parsed ? clone_parsed(parsed, 0) : null);
	return parsed;
}

/**
 * Memoized parse returning the SHARED cached object. For READ-ONLY consumers
 * only (analysis passes that never mutate the instruction or its operands):
 * the mutating passes go through `parse_asm_instruction`, whose per-call deep
 * copy protects the memo. Read-only paths (build_tables, the CFG analyzers,
 * validate_asm) dominate instruction parses on every build, and cloning on
 * each hit allocated an instruction + operand array + operand objects per
 * line per pass per round.
 */
export function parse_asm_instruction_shared(text: string, line: number): AsmInstruction | null {
	const cached = parse_memo.get(text);
	if (cached !== undefined) return cached === null ? null : cached;
	const parsed = parse_asm_instruction_uncached(text, line);
	if (parse_memo.size >= PARSE_MEMO_CAP) parse_memo.clear();
	parse_memo.set(text, parsed ?? null);
	return parsed;
}

function parse_asm_instruction_uncached(text: string, line: number): AsmInstruction | null {
	const t = strip_comment(text).trim();
	const m = /^([a-z][a-z0-9.]*)\s*(.*)$/.exec(t);
	if (!m) return null;
	const op = m[1].toLowerCase();
	const sig = MNEMONICS[op];
	if (!sig) return null;
	const operands = try_parse_operands(split_operands(m[2].trim()), op);
	if (!operands) return null;
	return {
		text,
		line,
		op,
		operands,
		setsFlags: !!sig.setsFlags,
		readsFlags: !!sig.readsFlags,
	};
}

interface ParsedMem {
	base: string;
	offset?: { kind: "imm"; value: bigint } | { kind: "reg"; name: string };
	scale?: number;
	writeback?: "pre" | "post";
	postOffset?: bigint;
}

function strip_comment(line: string): string {
	// `//` never appears inside .asciz strings in our emitters' output; even
	// if it did, the directive is passed through verbatim (round-trip), only
	// validation skips it.
	const idx = line.indexOf("//");
	return idx === -1 ? line : line.slice(0, idx);
}

/** Split an operand list on top-level commas (brackets are not nested). */
function split_operands(s: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let cur = "";
	for (const ch of s) {
		if (ch === "[") depth++;
		if (ch === "]") depth--;
		if (ch === "," && depth === 0) {
			parts.push(cur.trim());
			cur = "";
		} else {
			cur += ch;
		}
	}
	if (cur.trim()) parts.push(cur.trim());
	return parts;
}

const IMM_RE = /^#(-?)(0x[0-9a-fA-F]+|\d+)$/;

function parse_imm(tok: string): bigint | null {
	const m = IMM_RE.exec(tok);
	if (!m) return null;
	const sign = m[1] ? -1n : 1n;
	const body = m[2].toLowerCase().startsWith("0x") ? BigInt(m[2]) : BigInt(m[2]);
	return sign * body;
}

/** `ldr x0, =N` — the emitter's 64-bit load-literal pseudo-instruction. */
function parse_pseudo_imm(tok: string): bigint | null {
	const t = tok.trim();
	if (!t.startsWith("=")) return null;
	const v = parse_imm("#" + t.slice(1));
	return v === null && /^=\d+$/.test(t) ? BigInt(t.slice(1)) : v;
}

function parse_reg(tok: string): string | null {
	const t = tok.trim().toLowerCase();
	if (reg_class(t)) return t;
	return null;
}

/** `#1.0` / `#-0.5` — the FP modified-immediate form `fmov Dd, #imm` takes.
 *  The shape check only needs the operand KIND (the structured `value` slot
 *  is integer-typed), so the bit value rides `raw` verbatim. */
const FLOAT_IMM_RE = /^#-?\d+\.\d+$/;

function parse_float_imm(tok: string): boolean {
	return FLOAT_IMM_RE.test(tok.trim());
}

/** Parse `[base, ...]` with optional trailing `!`, plus a post-index `#imm`
 *  that may follow the bracket group as its own comma part. */
function parse_mem(parts: string[], start: number): { mem: ParsedMem; next: number } | null {
	const first = parts[start];
	if (!first || !first.startsWith("[")) return null;
	const has_close = first.includes("]");
	let inner = first;
	let writeback: "pre" | "post" | undefined;
	if (first.endsWith("!")) {
		writeback = "pre";
		inner = first.slice(0, -1);
	}
	if (!has_close) {
		// Address expression split across comma parts: `[x0, x1, lsl #3]`
		let acc = inner;
		let j = start + 1;
		while (j < parts.length && !acc.includes("]")) {
			acc += "," + parts[j];
			j++;
		}
		inner = acc;
		if (!inner.includes("]")) return null;
		const close_idx = inner.indexOf("]");
		const tail = inner.slice(close_idx + 1).trim();
		inner = inner.slice(0, close_idx);
		if (tail === "!") writeback = "pre";
		else if (tail) return null;
		const parsed_inner = parse_mem_inner(inner);
		if (!parsed_inner) return null;
		return { mem: { ...parsed_inner, writeback }, next: j };
	}
	inner = inner.slice(1, -1);
	const parsed_inner = parse_mem_inner(inner);
	if (!parsed_inner) return null;
	// Post-index: the NEXT comma part is a bare immediate.
	let next = start + 1;
	let postOffset: bigint | undefined;
	if (next < parts.length && !parts[next].startsWith("[")) {
		const v = parse_imm(parts[next]);
		if (v !== null && !parsed_inner.offset && !parsed_inner.scale) {
			postOffset = v;
			next++;
		}
	}
	return {
		mem: {
			...parsed_inner,
			writeback: writeback ?? (postOffset !== undefined ? "post" : undefined),
			postOffset,
		},
		next,
	};
}

function parse_mem_inner(inner: string): Omit<ParsedMem, "writeback" | "postOffset"> | null {
	const comps = inner
		.split(",")
		.map((c) => c.trim())
		.filter(Boolean);
	if (comps.length === 0) return null;
	const base = parse_reg(comps[0]);
	if (!base) return null;
	const mem: Omit<ParsedMem, "writeback" | "postOffset"> = { base };
	for (let k = 1; k < comps.length; k++) {
		const comp = comps[k];
		const imm = parse_imm(comp);
		if (imm !== null) {
			mem.offset = { kind: "imm", value: imm };
			continue;
		}
		const shift_m = /^lsl\s+#(\d+)$/.exec(comp);
		if (shift_m && mem.offset && mem.offset.kind === "reg") {
			mem.scale = 1 << parseInt(shift_m[1], 10);
			continue;
		}
		const reg = parse_reg(comp.replace(/\s*lsl.*$/, ""));
		if (reg) {
			mem.offset = { kind: "reg", name: reg };
			const tail_shift = /lsl\s+#(\d+)$/.exec(comp);
			if (tail_shift) mem.scale = 1 << parseInt(tail_shift[1], 10);
			continue;
		}
		// A symbol offset carrying a Mach-O relocation suffix — the GOT load
		// form external data symbols need on Mach-O:
		//   adrp x0, _sym@GOTPAGE
		//   ldr  x0, [x0, _sym@GOTPAGEOFF]
		// The suffix'd name rides the reg-offset slot verbatim; it is an
		// opaque ANALYSIS token (no pass may treat it as a register — it
		// matches no register pattern, so renames/slot-tracking skip it),
		// and re-emission echoes the original line text anyway.
		if (/^[A-Za-z_.$][\w.$]*@[A-Za-z0-9_]+$/.test(comp)) {
			mem.offset = { kind: "reg", name: comp };
			continue;
		}
		return null;
	}
	return mem;
}

function parse_operand(tok: string): Operand | "labelish" | null {
	const trimmed = tok.trim();
	const reg = parse_reg(trimmed);
	if (reg) {
		const cls = reg_class(reg)!;
		const is_floating = cls === "fpr";
		// d = scalar double (64), q / vector forms (v0.2d, v0.d[0]) = 128,
		// s = scalar single (32).
		const width = !is_floating ? 64 : reg.startsWith("d") ? 64 : /^[vs]\d+$/.test(reg) ? 32 : 128;
		return { kind: "reg", name: reg, cls, width };
	}
	const imm = parse_imm(trimmed);
	if (imm !== null) return { kind: "imm", value: imm, raw: trimmed };
	if (parse_float_imm(trimmed)) return { kind: "imm", value: 0n, raw: trimmed };
	const pseudo = parse_pseudo_imm(trimmed);
	if (pseudo !== null) return { kind: "imm", value: pseudo, raw: trimmed };
	if (/^[A-Za-z_.$][\w.$]*$/.test(trimmed)) return "labelish";
	// GNU numeric local labels (`1:`) with forward/backward references
	// (`1f` / `1b`) — raw library blocks use them for short branches.
	if (/^\d+[fb]?$/.test(trimmed)) return "labelish";
	// Symbol with a Mach-O relocation suffix (`_Sym@PAGE`, `_Sym@PAGEOFF`,
	// `@GOTPAGE`, …) — the adrp/add vtable idiom. The suffix rides the label
	// operand verbatim: it references an external data symbol, so the
	// branch-target existence check does not apply.
	if (/^[A-Za-z_.$][\w.$]*@[A-Za-z0-9_]+$/.test(trimmed)) return "labelish";
	return null;
}

/**
 * Validate emitted assembly. Returns every problem found (empty array when
 * clean). Never throws — malformed input IS the input here.
 */
export interface ValidateAsmOptions {
	/** Split-build user TUs reference the precompiled system object: a branch
	 *  or tail-call to a label undefined in this TU is an external symbol
	 *  (e.g. a closure thunk's `b Console_write`), not an emission bug — the
	 *  sp-transparent tail-call form is required there (a frame would shift
	 *  the callee's incoming stack slots). Single-TU builds keep the strict
	 *  check. */
	allow_external_branch_targets?: boolean;
}

/** Everything one lift pass over the text produces, shared between the
 *  validator and the structured lift (COMPILER_PERF tranche 1 — the
 *  FOLLOWUP.md "lift_functions walks the line array twice" item):
 *  validate_asm ran a split + strip/collect pass and the lift then
 *  re-split, re-stripped, and re-collected bl targets on the same lines.
 *  Both consumers now read this one pass's arrays. */
interface LiftShared {
	lines: string[];
	/** Per-line `strip_comment(...).trim()` — every later classification
	 *  reads these instead of re-stripping. */
	stripped: string[];
	/** Per-line index of the previous non-blank stripped line (-1: none).
	 *  The entry-marker tests read it in O(1): their backward blank-line
	 *  scans, inlined into the main loop, made V8 OSR the inner loop and
	 *  deopt on every exit (~12k deopts on a 31k-line program). */
	prev_nonblank: number[];
	labels: Set<string>;
	numeric_labels: Map<string, number[]>;
	bl_targets: Set<string>;
	errors: LiftError[];
}

function lift_shared(code: string, options: ValidateAsmOptions): LiftShared {
	return lift_shared_lines(split_lines(code), options);
}

/** lift_shared over already-split program lines (read only). */
function lift_shared_lines(lines: string[], options: ValidateAsmOptions): LiftShared {
	const errors: LiftError[] = [];

	// Pass 1: collect labels + call targets so branch targets and function
	// entries are known before validation. GNU numeric local labels (`1:`)
	// are collected separately with their line indices: they may be
	// REDEFINED, and references are directional (`1f` = nearest below,
	// `1b` = nearest above), so existence depends on position.
	const labels = new Set<string>();
	const numeric_labels = new Map<string, number[]>();
	const bl_targets = new Set<string>();
	const stripped: string[] = [];
	const prev_nonblank: number[] = [];
	let last_nonblank = -1;
	for (let i = 0; i < lines.length; i++) {
		const t = strip_comment(lines[i]).trim();
		stripped.push(t);
		prev_nonblank.push(last_nonblank);
		if (t) last_nonblank = i;
		const lm = /^([A-Za-z_.$][\w.$]*):/.exec(t);
		if (lm) labels.add(lm[1]);
		const nm = /^(\d+):/.exec(t);
		if (nm) {
			const defs = numeric_labels.get(nm[1]);
			if (defs) defs.push(i);
			else numeric_labels.set(nm[1], [i]);
		}
		const bm = /^\s*bl\s+([A-Za-z_.$][\w.$]*)/.exec(t);
		if (bm) bl_targets.add(bm[1]);
	}

	// Pass 2: per-line validation with function-scoped sp/flags tracking.
	let delta = 0;
	let have_entry = false;
	let flags_known = false;
	let current_function = "<file>";
	const at_function_boundary = new Set<string>();
	// One error reporter for the whole scan (a closure per instruction line
	// was a measurable share of this hot loop).
	let err_line = 0;
	const err = (message: string) =>
		errors.push({
			message: `${message} [in ${current_function}]`,
			line: err_line + 1,
			text: lines[err_line],
		});

	// The per-line scan is its own function so the outer loop holds no inner
	// loops: inlined array builtins (find/some, the shape match) in the loop
	// body made V8 OSR an inner loop and deopt on every exit (~12k deopts,
	// ~100 ms on a 31k-line program).
	const scan_line = (i: number): void => {
		const t = stripped[i];
		if (!t) return;

		// Alias (`_sym = sym`) and directives pass through.
		if (is_alias_line(t)) return;
		if (t.startsWith(".")) {
			if (/^\.globl\s+/.test(t)) {
				at_function_boundary.add(t.replace(/^\.globl\s+/, "").trim());
			}
			return;
		}

		const lm = /^([A-Za-z_.$][\w.$]*|\d+):(.*)$/.exec(t);
		if (lm) {
			const name = lm[1];
			if (lm[2].trim()) return; // label + data directive on one line
			// Any label is a control-flow merge point — incoming flag state is
			// unknown regardless of whether it starts a new function.
			flags_known = false;
			// GNU numeric local labels are always LOCAL: never function
			// entries, never bl/globl targets — they only reset flag state.
			if (/^\d+$/.test(name)) return;
			// Function entries are non-dot labels reached as call targets,
			// declared .globl, preceded by a section/alignment marker, or
			// following the previous function's ret. Local labels (`.L…`,
			// `.while…`, `.return…`) and mid-block labels (`else_N:`, `end_N:`)
			// stay within the enclosing function so stack/flag tracking keeps
			// running across them.
			const is_entry =
				!name.startsWith(".") &&
				(bl_targets.has(name) ||
					at_function_boundary.has(name) ||
					prev_is_entry_marker(stripped, prev_nonblank, i) ||
					prev_ends_function(stripped, prev_nonblank, i));
			if (is_entry) {
				have_entry = true;
				delta = 0;
				current_function = name;
			} else if (!have_entry) {
				have_entry = true;
				current_function = name;
			}
			return;
		}

		if (!have_entry) {
			have_entry = true;
			current_function = "<file>";
		}

		err_line = i;

		const m = /^([a-z][a-z0-9.]*)\s*(.*)$/.exec(t);
		if (!m) {
			err(`unparseable instruction`);
			return;
		}
		const op = m[1].toLowerCase();
		const rest = m[2].trim();
		const sig = MNEMONICS[op];
		if (!sig) {
			err(`unknown mnemonic '${op}'`);
			return;
		}

		// Memoized parse (shared object — read-only here): the validator runs
		// over the WHOLE program on every lift, and the same instruction texts
		// were just parsed by every optimization pass. The old inline
		// try_parse_operands re-parsed each line from scratch per call.
		const instr = parse_asm_instruction_shared(t, i + 1);
		let operands: Operand[] | null;
		if (instr && instr.op === op) {
			operands = instr.operands;
		} else {
			operands = try_parse_operands(split_operands(rest), op);
		}
		if (!operands) {
			err(`malformed operand(s) for '${op}'`);
			return;
		}
		let labelish_count = 0;
		for (const o of operands) if (o.kind === "label") labelish_count++;

		// Shape check against the mnemonic's allowed signatures.
		if (!shape_matches(operands, sig.shapes)) {
			err(
				`'${op}' operand shape mismatch: got ${describe(operands)}, expected ${sig.shapes
					.map((s) => s.join("/"))
					.join(" | ")}`,
			);
			return;
		}

		// Flags discipline: conditional ops need flags established since the
		// last label/call (AArch64 calls clobber NZCV; labels merge unknown
		// paths).
		if (sig.readsFlags && !flags_known) {
			err(`conditional '${op}' with no preceding flag-setting instruction`);
		}
		if (sig.setsFlags) flags_known = true;
		if (op === "bl" || op === "blr") flags_known = false;

		// Branch targets must exist somewhere in the file. Numeric local
		// references resolve DIRECTIONALLY against the (possibly redefined)
		// numeric label definitions: `1f` needs a `1:` below, `1b` above.
		if (
			(op === "b" || op.startsWith("b.") || op === "cbz" || op === "cbnz") &&
			labelish_count > 0
		) {
			const target = (operands.find((o) => o.kind === "label") as { name: string }).name;
			const num = /^(\d+)([fb])$/.exec(target);
			const defined = num
				? (numeric_labels.get(num[1]) ?? []).some((line) => (num[2] === "f" ? line > i : line < i))
				: labels.has(target) || LIBC_TAIL_TARGETS.has(target);
			if (!defined && !options.allow_external_branch_targets) {
				err(`branch to undefined label '${target}'`);
			}
		}

		// NOTE: stack-balance validation is deliberately NOT done here. A
		// linear scan double-counts sp adjustments across diamond control
		// flow (`b .epilogue` skipping the sibling path's `add sp`), which
		// false-positives on ordinary two-path functions. Balance needs
		// per-block dataflow — phase 2, on the lifted structure.
		delta;
	};
	for (let i = 0; i < lines.length; i++) scan_line(i);

	return { lines, stripped, prev_nonblank, labels, numeric_labels, bl_targets, errors };
}

export function validate_asm(code: string, options: ValidateAsmOptions = {}): LiftError[] {
	return lift_shared(code, options).errors;
}

// --- Stack-balance validation (per-block sp dataflow) ------------------------

/**
 * The deferred phase-1 check: every function's sp must return to its entry
 * value at each `ret`. A LINEAR scan double-counts across diamond control
 * flow (`b .epilogue` skipping the sibling path's `add sp` — the classic
 * false positive on bool_to_string), so this runs a per-block dataflow over
 * the lifted function bodies:
 *
 * - Block splitting: labels and branch/terminator instructions bound blocks,
 *   exactly like the CFG the emitters produce.
 * - Per-instruction sp effects: pre-indexed `stp/str [sp, #-N]!` subtracts,
 *   post-indexed `ldp/ldr [sp], #N` adds, `sub/add sp, sp, #imm` adjusts;
 *   any other sp write (`mov sp, xN`, register-scaled adds, `ldr sp, …`)
 *   is UNKNOWN and conservatively poisons downstream deltas.
 * - Join = require equal deltas or unknown: a label reached by paths with
 *   differing deltas becomes unknown; only a KNOWN non-zero delta at a
 *   `ret` is reported. Unknown never errors — the check is conservative by
 *   construction (no false positives, only silence).
 * - `bl`/`blr` preserve sp (the callee rebalances under the ABI) and do not
 *   terminate blocks; `br xN` (tail-jump) ends propagation with no check;
 *   `svc` continues (the kernel preserves sp).
 * - Branch targets resolve within the function, including the numeric local
 *   form raw `#arch` blocks use (`1:` / `b.hs 1f` — forward/backward by
 *   suffix); an unresolvable target makes downstream deltas unknown.
 * - A non-dot label that is redefined in the body or sits under an entry
 *   marker (.p2align / .text) or its own `.globl` starts a FRESH delta-0
 *   root, the same way a new function does (its fall-through edge from the
 *   block above is cut, and its entry delta is seeded at 0). The lift keeps
 *   adjacent entries (two `_main:` labels — the parse_with_imports wrapper
 *   plus the user's own main) in one body when a `.globl` line sits between
 *   the marker and the label; without the re-rooting, the second entry
 *   inherited the stub's `stp …, [sp, #-16]!` delta and every downstream
 *   ret reported `sp offset -16`.
 */
export function validate_stack_balance(code: string): LiftError[] {
	const { result } = lift_functions(code);
	return stack_balance_errors_from_lift(result);
}

/** Stack-balance check over an ALREADY-lifted result — lets the build
 *  pipeline lift+validate once and share the structured functions between
 *  the shape/branch validation and the balance pass (lift_functions runs
 *  validate_asm internally, so re-lifting per check doubled the cost). */
export function stack_balance_errors_from_lift(result: LiftResult): LiftError[] {
	const errors: LiftError[] = [];
	if (!result.ok) return []; // structural errors already reported — don't cascade
	for (const fn of result.functions) {
		check_function_balance(fn, errors);
	}
	return errors;
}

type SpDelta = number | "unknown";

const BRANCH_OPS = new Set(["b", "cbz", "cbnz", "tbz", "tbnz"]);
// Conditional branches ride both spellings the emitters and raw blocks use:
// the dotted form (`b.hs`, the aarch64 canonical) and the ARM32-style alias
// (`bhs`). Without the dot the balance dataflow never sees the branch — the
// target block gets no predecessors, stays at bottom, and its ret is
// silently unchecked.
const BRANCH_ALIAS_RE = /^b\.?(eq|ne|lt|le|gt|ge|hs|lo|ls|hi|mi|pl)$/;
const LABEL_RE = /^([A-Za-z_.$][\w.$]*|\d+):(.*)$/;
const TARGET_RE = /^[A-Za-z_.$][\w.$]*$|^\d+[fb]$/;

function branch_target_token(op: string, rest: string): string | null {
	// The label is the only operand for b/b.cond, the LAST for cbz/cbnz/
	// tbz/tbnz. Numeric suffixes (1f/1b) ride along verbatim.
	const parts = rest
		.split(",")
		.map((p) => p.trim())
		.filter(Boolean);
	if (parts.length === 0) return null;
	const token = parts[parts.length - 1];
	return TARGET_RE.test(token) ? token : null;
}

/** sp effect of one instruction: a numeric delta, "unknown", or null when
 *  the instruction does not mv sp. Also reports branches and rets. */
interface LineEffect {
	delta: SpDelta | null;
	branch: string | null; // target token
	/** Conditional branch (cbz/cbnz/tbz/tbnz/b.cond) — falls through too. */
	cond: boolean;
	ret: boolean;
	unknown_jump: boolean;
}

function line_effect(text: string): LineEffect {
	const t = strip_comment(text).trim();
	const m = /^([a-z][a-z0-9.]*)\s*(.*)$/.exec(t);
	if (!m) return { delta: null, branch: null, cond: false, ret: false, unknown_jump: false };
	const op = m[1].toLowerCase();
	const rest = m[2].trim();
	if (op === "ret")
		return { delta: null, branch: null, cond: false, ret: true, unknown_jump: false };
	if (op === "br")
		return { delta: null, branch: null, cond: false, ret: false, unknown_jump: true };
	if (BRANCH_OPS.has(op) || BRANCH_ALIAS_RE.test(op)) {
		return {
			delta: null,
			branch: branch_target_token(op, rest),
			cond: op !== "b",
			ret: false,
			unknown_jump: false,
		};
	}
	// Structured operand parse for the sp-effect ops.
	const instr = parse_asm_instruction_shared(t, 0);
	if (!instr) return { delta: null, branch: null, cond: false, ret: false, unknown_jump: false };
	const operands = instr.operands;
	const dest = operands[0];
	if (op === "add" || op === "sub") {
		if (dest.kind === "reg" && dest.name === "sp") {
			const src = operands[1];
			const last = operands[operands.length - 1];
			if (src.kind === "reg" && src.name === "sp" && last.kind === "imm") {
				const n = Number(last.value);
				return {
					delta: op === "add" ? n : -n,
					branch: null,
					cond: false,
					ret: false,
					unknown_jump: false,
				};
			}
			return { delta: "unknown", branch: null, cond: false, ret: false, unknown_jump: false };
		}
		return { delta: null, branch: null, cond: false, ret: false, unknown_jump: false };
	}
	if (op === "stp" || op === "ldp" || op === "str" || op === "ldr") {
		const mem = operands.find((o) => o.kind === "mem");
		if (mem && mem.kind === "mem" && mem.base === "sp") {
			if (mem.writeback === "pre" && mem.offset?.kind === "imm") {
				return {
					delta: Number(mem.offset.value),
					branch: null,
					cond: false,
					ret: false,
					unknown_jump: false,
				};
			}
			if (mem.writeback === "post" && mem.postOffset !== undefined) {
				return {
					delta: Number(mem.postOffset),
					branch: null,
					cond: false,
					ret: false,
					unknown_jump: false,
				};
			}
		}
	}
	// A direct write to sp with an unknown value (`mov sp, xN`, `ldr sp, …`).
	if (dest.kind === "reg" && dest.name === "sp") {
		return { delta: "unknown", branch: null, cond: false, ret: false, unknown_jump: false };
	}
	return { delta: null, branch: null, cond: false, ret: false, unknown_jump: false };
}

interface BalanceBlock {
	/** Body line indices of the block's instructions. */
	lines: number[];
	/** Sum of numeric effects, or "unknown" if any effect poisons it. */
	delta: SpDelta;
	/** The block ends in a `ret` (checked against its entry delta). */
	ret: boolean;
	/** Conditional-branch terminator — the fallthrough successor exists too. */
	cond: boolean;
	/** Resolved successor BLOCK indices; null entries are unknown targets. */
	targets: (number | null)[];
}

/** Resolve a branch target token to a body line index, or null when the
 *  target is outside this function. Backed by the per-function label maps
 *  built once in check_function_balance — a linear rescan of the body per
 *  pending branch used to be the single hottest spot in large builds
 *  (branches × body-length re-stripping + regex). Numeric `Nf`/`Nb` forms
 *  resolve directionally against the (possibly redefined) definitions,
 *  matching the assembler's semantics; a named label resolves to its FIRST
 *  definition (the old body scan returned the first match too). */
function resolve_target(
	token: string,
	from: number,
	named_labels: Map<string, number>,
	numeric_labels: Map<string, number[]>,
): number | null {
	const numeric = /^(\d+)([fb])$/.exec(token);
	if (numeric) {
		const defs = numeric_labels.get(numeric[1]);
		if (!defs) return null;
		if (numeric[2] === "f") {
			for (let k = 0; k < defs.length; k++) {
				if (defs[k] > from) return defs[k];
			}
			return null;
		}
		for (let k = defs.length - 1; k >= 0; k--) {
			if (defs[k] < from) return defs[k];
		}
		return null;
	}
	return named_labels.get(token) ?? null;
}

function check_function_balance(fn: LiftedFunction, errors: LiftError[]): void {
	const body = fn.body;

	// Pass 1: per-line decomposition — stripped text, label prefix, sp
	// effect, code flag — computed ONCE and reused by every later pass
	// (pass 2's block sweep, and branch-target resolution via the label
	// maps below). Re-strip + re-regex per pass was a measured hotspot.
	const stripped_text: string[] = [];
	const effects: LineEffect[] = [];
	const is_code: boolean[] = [];
	// Entry-candidate labels: a non-dot, non-numeric label that is REDEFINED
	// in this body (two `_main:` labels — the parse_with_imports wrapper's
	// no-arg main plus the user's own) or that sits under an entry marker
	// (.p2align / .text) or its own `.globl`. Each starts a fresh delta-0
	// root below, the same way a new function does: the lift only cuts
	// bodies at bl-target / entry-marker labels, so a `.globl`-declared
	// label (the `.globl` line sits BETWEEN the marker and the label) can
	// share a lifted body with the function above it — and the previous
	// body's fall-through then leaks its delta into the entry (seeding ONLY
	// block 0 made a duplicated `_main:` pair report the real entry's ret
	// at the wrapper stub's `stp …, [sp, #-16]!` offset).
	const entry_roots: boolean[] = [];
	// Branch-target maps: named label → FIRST definition line; numeric
	// label → every definition line in order (Nf/Nb resolve directionally).
	const named_labels = new Map<string, number>();
	const numeric_labels = new Map<string, number[]>();
	let last_nonblank = -1;
	for (let i = 0; i < body.length; i++) {
		const t = strip_comment(body[i].text).trim();
		stripped_text.push(t);
		const prev_nb = last_nonblank;
		if (t) last_nonblank = i;
		effects.push({ delta: null, branch: null, cond: false, ret: false, unknown_jump: false });
		is_code.push(false);
		entry_roots.push(false);
		const lm = LABEL_RE.exec(t);
		if (lm) {
			if (/^\d+$/.test(lm[1])) {
				const defs = numeric_labels.get(lm[1]);
				if (defs) defs.push(i);
				else numeric_labels.set(lm[1], [i]);
			} else {
				const repeated = named_labels.has(lm[1]);
				if (!repeated) named_labels.set(lm[1], i);
				entry_roots[i] =
					!lm[1].startsWith(".") && (repeated || entry_marker_above(stripped_text, prev_nb, lm[1]));
			}
		}
		if (!t) continue;
		const rest = lm ? lm[2].trim() : t;
		if (rest.startsWith(".") || is_alias_line(rest) || !rest) continue;
		is_code[i] = true;
		effects[i] = line_effect(rest);
	}

	// Pass 2: block assignment — one sweep, so EVERY line's block is known
	// before any branch target resolves (forward branches are the norm).
	const blocks: BalanceBlock[] = [];
	const line_block = new Map<number, number>(); // body line index → block index
	const pending: { block: number; token: string; from: number }[] = [];
	const roots: number[] = []; // blocks that start a fresh delta-0 root
	let cur = -1;
	let terminated = true; // the body starts a fresh block
	for (let i = 0; i < body.length; i++) {
		const t = stripped_text[i];
		if (!t) continue;
		if (LABEL_RE.test(t)) {
			cur++;
			blocks.push({ lines: [], delta: 0, ret: false, cond: false, targets: [] });
			if (entry_roots[i]) roots.push(cur);
			line_block.set(i, cur);
			terminated = false;
			continue;
		}
		if (!is_code[i]) continue;
		if (terminated) {
			cur++;
			blocks.push({ lines: [], delta: 0, ret: false, cond: false, targets: [] });
			terminated = false;
		}
		line_block.set(i, cur);
		const blk = blocks[cur];
		blk.lines.push(i);
		const eff = effects[i];
		// null delta = the instruction does not touch sp — never poisons.
		if (eff.delta === "unknown") blk.delta = "unknown";
		else if (eff.delta !== null && typeof blk.delta === "number") blk.delta += eff.delta;
		if (eff.ret) {
			blk.ret = true;
			terminated = true;
		} else if (eff.unknown_jump) {
			terminated = true;
		} else if (eff.branch !== null) {
			pending.push({ block: cur, token: eff.branch, from: i });
			blk.cond = eff.cond;
			terminated = true;
		}
	}

	// Pass 3: resolve branch targets against the label maps (O(1) named,
	// directional over the short numeric def lists).
	for (const p of pending) {
		const line = resolve_target(p.token, p.from, named_labels, numeric_labels);
		blocks[p.block].targets.push(line === null ? null : (line_block.get(line) ?? null));
	}

	// Pass 4: successors + predecessors. Fallthrough goes to the next block,
	// EXCEPT into an entry root: a true function entry is only reached by
	// bl/b (the ABI delivers sp at the entry value), so the previous body's
	// fall-through edge never feeds it — cutting it is what keeps a
	// duplicated entry label from inheriting the stub above it.
	const is_root = new Set(roots);
	const preds: number[][] = Array.from({ length: blocks.length }, () => []);
	for (let b = 0; b < blocks.length; b++) {
		const blk = blocks[b];
		if (blk.ret) continue;
		const fallthrough = b + 1 < blocks.length && !is_root.has(b + 1) ? b + 1 : null;
		const succs =
			blk.targets.length > 0
				? blk.cond && fallthrough !== null
					? [...blk.targets, fallthrough]
					: blk.targets
				: fallthrough !== null
					? [fallthrough]
					: [];
		for (const s of succs) {
			if (s !== null && s !== undefined) preds[s].push(b);
		}
	}

	// A block's EXIT delta = its entry delta composed with its own effects.
	const combine = (entry: number | "unknown" | null, delta: SpDelta): number | "unknown" | null => {
		if (entry === null || entry === "unknown" || delta === "unknown")
			return entry === null ? null : "unknown";
		return entry + delta;
	};

	// Pass 5: dataflow fixpoint on ENTRY deltas. null = bottom (unreached),
	// number = known, "unknown" = top (conflicting joins / poisoned effects).
	// Block 0 is the body's entry; every entry-candidate label (pass 1)
	// seeds its own root at 0 — a fresh function's sp always starts at its
	// entry value, regardless of what the text above it left on sp.
	const in_delta: (number | "unknown" | null)[] = Array.from({ length: blocks.length }, () => null);
	if (blocks.length > 0) in_delta[0] = 0;
	for (const r of roots) in_delta[r] = 0;
	const join = (a: number | "unknown" | null, b: number | "unknown" | null) => {
		if (a === null) return b;
		if (b === null) return a;
		if (a === "unknown" || b === "unknown") return "unknown";
		return a === b ? a : "unknown";
	};
	let changed = true;
	let guard = blocks.length * blocks.length + 8;
	while (changed && guard-- > 0) {
		changed = false;
		for (let b = 1; b < blocks.length; b++) {
			let merged: number | "unknown" | null = null;
			for (const p of preds[b]) {
				merged = join(merged, combine(in_delta[p], blocks[p].delta));
			}
			if (merged !== null && merged !== in_delta[b]) {
				in_delta[b] = merged;
				changed = true;
			}
		}
	}

	// Pass 6: check every `ret` against the delta AT the ret (entry plus the
	// block's own effects). Unknown never errors — conservative by design.
	for (let b = 0; b < blocks.length; b++) {
		const blk = blocks[b];
		if (!blk.ret) continue;
		const at_ret = combine(in_delta[b], blk.delta);
		if (typeof at_ret === "number" && at_ret !== 0) {
			const line = body[blk.lines[blk.lines.length - 1] ?? 0];
			errors.push({
				message: `unbalanced stack: sp offset ${at_ret} at ret`,
				line: line.line,
				text: line.text,
			});
		}
	}
}

function prev_is_entry_marker(stripped: string[], prev_nonblank: number[], i: number): boolean {
	const j = prev_nonblank[i];
	if (j < 0) return false;
	const t = stripped[j];
	return t.startsWith(".p2align") || t === ".text";
}

/** True when a label starts a fresh sp-root: the first non-blank line above
 *  it is an entry marker (.p2align / .text) or the label's own `.globl`.
 *  Mirrors prev_is_entry_marker plus the `.globl` arm — a `.globl` line
 *  between the marker and the label is why the lift keeps adjacent function
 *  entries in ONE body (only bl targets and marker-preceded labels cut). */
function entry_marker_above(stripped: string[], prev_nb: number, name: string): boolean {
	if (prev_nb < 0) return false;
	const t = stripped[prev_nb];
	if (t.startsWith(".p2align") || t === ".text") return true;
	const gm = /^\.glob(?:al|l)\s+(\S+)$/.exec(t);
	return gm !== null && gm[1] === name;
}

function prev_ends_function(stripped: string[], prev_nonblank: number[], i: number): boolean {
	const j = prev_nonblank[i];
	if (j < 0) return false;
	const t = stripped[j];
	return t === "ret" || t.startsWith(".data");
}

function shape_matches(operands: Operand[], shapes: Pos[][]): boolean {
	outer: for (const shape of shapes) {
		if (shape.length !== operands.length) continue;
		for (let i = 0; i < shape.length; i++) {
			if (!operand_matches(shape[i], operands[i])) continue outer;
		}
		return true;
	}
	return false;
}

function operand_matches(pos: Pos, o: Operand): boolean {
	switch (pos) {
		case "r":
			return o.kind === "reg" && o.cls === "gpr";
		case "f":
			return o.kind === "reg" && o.cls === "fpr";
		case "i":
			return o.kind === "imm";
		case "c":
			return o.kind === "cond";
		case "l":
			return o.kind === "label";
		case "m":
			return o.kind === "mem";
		default:
			return false;
	}
}

function describe(operands: Operand[]): string {
	return operands.map((o) => o.kind).join(",") || "(none)";
}

/**
 * Structured lift for dataflow phases: same parser, returns lines grouped by
 * function entry (bl-target / globl / boundary-heuristic labels). Validation
 * errors are returned alongside — callers should check them first.
 *
 * One pass over the text: the classification reuses the validator's
 * stripped/bl_targets arrays (lift_shared) instead of re-splitting,
 * re-stripping, and re-collecting bl targets per line.
 */
export function lift_functions(
	code: string,
	options: ValidateAsmOptions = {},
): { result: LiftResult } {
	return lift_functions_lines(split_lines(code), options);
}

/** lift_functions over already-split program lines (read only). */
export function lift_functions_lines(
	program: string[],
	options: ValidateAsmOptions = {},
): { result: LiftResult } {
	const {
		lines: lines_split,
		stripped,
		prev_nonblank,
		bl_targets,
		errors,
	} = lift_shared_lines(program, options);
	const lines: AsmLine[] = [];
	const functions: LiftedFunction[] = [];
	let current: LiftedFunction | undefined;
	for (let i = 0; i < lines_split.length; i++) {
		const text = lines_split[i];
		const t = stripped[i];
		const lm = /^([A-Za-z_.$][\w.$]*):(.*)$/.exec(t);
		const is_global_label =
			lm &&
			!lm[2].trim() &&
			!lm[1].startsWith(".") &&
			(bl_targets.has(lm[1]) || prev_is_entry_marker(stripped, prev_nonblank, i));
		if (is_global_label && lm) {
			current = { name: lm[1], body: [] };
			functions.push(current);
		}
		if (!current) {
			current = { name: "<file>", body: [] };
			functions.push(current);
		}
		// Blank and comment-only lines carry no structure but MUST be kept —
		// re-emission is byte-identical only if every input line survives.
		if (!t || t.startsWith("//")) {
			lines.push({ kind: "directive", text, line: i + 1 });
			current.body.push(lines[lines.length - 1]);
			continue;
		}
		if (lm) {
			lines.push({ kind: "label", name: lm[1], text, line: i + 1 });
		} else if (t.startsWith(".") || is_alias_line(t)) {
			lines.push({ kind: "directive", text, line: i + 1 });
		} else {
			lines.push({ kind: "directive", text, line: i + 1 });
		}
		current.body.push(lines[lines.length - 1]);
	}
	return { result: { ok: errors.length === 0, errors, lines, functions } };
}
