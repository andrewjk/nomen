/**
 * Constant rematerialization (ASM_PLAN_7 tranche 4): memory-materialized
 * constants inside loops become register immediates. The spectral-norm
 * receipt — `adr x3, _float_op_4; ldr d18, [x3]` EVERY iteration for the
 * literal `1.0`, where clang materializes `fmov d0, #1.0` once — three
 * independent rewrites:
 *
 * 1. Float pair collapse: `adr xR, LABEL` + `ldr dX, [xR]` whose LABEL is
 *    a `.double` literal pool entry holding an FP modified-immediate value
 *    becomes `fmov dX, #imm` in place (2 instructions + an L1 access →
 *    1 instruction, no memory).
 * 2. Loop hoist: an `fmov dX, #imm` inside a validated cycle whose
 *    destination has no other definition in the cycle and appears nowhere
 *    else in the function moves to the preheader under a fresh d-register
 *    (d16–d31, unused in ANY form in the whole function), with every
 *    in-cycle read renamed — clang's once-per-loop materialization.
 * 3. Int literal pool loads: `ldr xN, =K` with K in movz/movn range
 *    becomes `mov xN, #K` — no literal-pool word, no memory access.
 *
 * Soundness model:
 *
 * - Pair collapse deletes the `adr xR`, so every path that read the
 *   address before a redefinition would now read a stale register. The
 *   verdict is EXACT CFG liveness over the rewritten text (the same
 *   block/edge/fixpoint machinery the dead-cycle-mv pass uses): the
 *   pair is deleted only when xR is dead immediately before the inserted
 *   `fmov` — no path from that point reads xR (either register view)
 *   before a new definition, so no reader can observe the deleted def.
 *   Candidates sharing a staging register settle one round at a time
 *   (each verdict prices the OTHER pairs' ldr reads — a shared-register
 *   sibling still holding its pair keeps this one refused).
 * - The FP immediate set is the hardware's: ±m/16 × 2^e for m in [16,31],
 *   e in [-3,4]. Anything else (3.14, exponents, −0.0) keeps the pool load.
 * - The hoist reuses the if-conversion cycle validator (header provenance
 *   from inside, no calls, single entry): the preheader fmov runs exactly
 *   once per loop entry and dominates every in-cycle read. The destination
 *   has no other in-cycle definition and no occurrence outside the cycle,
 *   so the rename cannot cross a def or a stray reader. The fresh register
 *   is textually absent from the whole function in every form (d/s/q/v) —
 *   a v-register alias can never hide in the expression-tree pool — and
 *   the pool is caller-saved (d16–d31), so no prologue save is owed.
 * - Int remat defines exactly what the load defined; the movz/movn range
 *   gate keeps the assembler-encodability.
 *
 * Runs AFTER coalesce_copies/if-conversion and BEFORE
 * eliminate_dead_cycle_moves — deleting the in-loop constant kill lets
 * that pass price the staging moves the pool load used to shield.
 * Kill-switch: `set_const_remat_enabled(false)` returns the text
 * unchanged (byte-identical off arm).
 */

import { flat_lines, join_lines, split_lines } from "../build_common/asm_lines.ts";
import { is_directive, is_panic_stub } from "./asm_classify.ts";
import {
	analyze_function_at_lines,
	function_chunk_start,
	type Analysis,
} from "./asm_cycle_dead_moves.ts";
import { build_validated_cycles, containing_cycle_from } from "./asm_if_convert.ts";
import { is_alias_line, type AsmInstruction } from "./asm_ir.ts";
import {
	compute_live_in,
	exact_defs,
	live_before,
	mask_from_names,
	type RegMask,
	xw_live,
} from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

let remat_on = true;

export function const_remat_enabled(): boolean {
	return remat_on;
}

export function set_const_remat_enabled(enabled: boolean): void {
	remat_on = enabled;
}

const LABEL_LINE_RE = /^([A-Za-z_.$][\w.$]*|\d+):$/;
const NUM_TARGET_RE = /^(\d+)([fb])$/;

/** `.double` constant-pool entries: label → numeric value. ONLY the
 *  compiler's literal pools qualify — a top-level `var float f` also
 *  emits a `.double` data line named after the VARIABLE, and its
 *  `adr+ldr` accesses are mutable loads, not constants. */
const POOL_LABEL_RE = /^_(?:float_op|float_const|float_lit)_\d+$/;

export function collect_double_labels(lines: string[]): Map<string, number> {
	const out = new Map<string, number>();
	for (const line of lines) {
		const t = line.trim();
		const m = /^([A-Za-z_.$][\w.$]*):\s*\.double\s+(\S+)\s*$/.exec(t);
		if (m && POOL_LABEL_RE.test(m[1])) out.set(m[1], Number(m[2]));
	}
	return out;
}

/** The FP modified-immediate set: ±m/16 × 2^e, m ∈ [16,31], e ∈ [-3,4],
 *  plus ±0 (its own encoding). Every member is exactly representable, so
 *  the comparison is exact. Negative zero keeps the pool load — the
 *  immediate form would print sign-less and flip `1/x`-style results. */
export function fmov_encodable(value: number): boolean {
	if (!Number.isFinite(value)) return false;
	if (value === 0) return !Object.is(value, -0);
	for (let e = -3; e <= 4; e++) {
		for (let m = 16; m <= 31; m++) {
			const pos = (m / 16) * 2 ** e;
			if (Object.is(value, pos) || Object.is(value, -pos)) return true;
		}
	}
	return false;
}

/** Canonical immediate text — an explicit decimal point keeps the FP
 *  immediate form (an integer-looking token could parse as a movz). */
function fmt_double(value: number): string {
	return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

function escape_re(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One float-pool collapse candidate. */
interface PairCandidate {
	adr_idx: number;
	xR: string;
	dX: string;
	value: number;
}

/** The `adr xR, LABEL` + `ldr dX, [xR]` shape with an encodable pool
 *  value — at most one per staging register per round. */
function find_pair_candidates(lines: string[], doubles: Map<string, number>): PairCandidate[] {
	const parsed: (AsmInstruction | null)[] = lines.map((l, i) =>
		parse_asm_instruction_shared(l, i + 1),
	);
	const out: PairCandidate[] = [];
	const seen_xr = new Set<string>();
	for (let i = 0; i < parsed.length - 1; i++) {
		const adr = parsed[i];
		const ldr = parsed[i + 1];
		if (!adr || !ldr || adr.op !== "adr" || ldr.op !== "ldr") continue;
		if (
			adr.operands.length !== 2 ||
			adr.operands[0].kind !== "reg" ||
			adr.operands[1].kind !== "label"
		) {
			continue;
		}
		const xR = adr.operands[0].name;
		if (!/^x\d+$/.test(xR) || xR === "xzr" || seen_xr.has(xR)) continue;
		if (
			ldr.operands.length !== 2 ||
			ldr.operands[0].kind !== "reg" ||
			ldr.operands[1].kind !== "mem"
		) {
			continue;
		}
		const dX = ldr.operands[0].name;
		const mem = ldr.operands[1];
		if (!/^d\d+$/.test(dX)) continue;
		if (
			mem.base !== xR ||
			mem.offset ||
			mem.scale ||
			mem.writeback ||
			mem.postOffset !== undefined
		) {
			continue;
		}
		const value = doubles.get(adr.operands[1].name);
		if (value === undefined || !fmov_encodable(value)) continue;
		out.push({ adr_idx: i, xR, dX, value });
		seen_xr.add(xR);
	}
	return out;
}

/** Rebuild `lines` with the given candidates collapsed (adr+ldr → fmov).
 *  `fmov_at[ordinal]` receives each inserted fmov's output line index. */
function apply_pairs(lines: string[], cands: PairCandidate[], fmov_at?: number[]): string[] {
	const by_adr = new Map(cands.map((c) => [c.adr_idx, c]));
	const out: string[] = [];
	let skip_next = false;
	for (let i = 0; i < lines.length; i++) {
		if (skip_next) {
			skip_next = false;
			continue;
		}
		const c = by_adr.get(i);
		if (c) {
			fmov_at?.push(out.length);
			out.push(`fmov ${c.dX}, #${fmt_double(c.value)}`);
			skip_next = true; // the pair's ldr line dies with it
			continue;
		}
		out.push(lines[i]);
	}
	return out;
}

/**
 * Exact liveness with one refinement over the shared analysis: a call's
 * ABI argument reads (the x0–x8 slots the call model adds) do NOT observe
 * the candidates' staging registers. Every argument a callee actually
 * reads is written at the call site (emitter contract), so an unwritten
 * arg slot carries garbage the callee never touches — the deleted pool
 * address cannot leak through it. Without this, every loop feeding a
 * call would refuse (all eight arg slots read = live).
 */
function live_before_fmov(a: Analysis, f: number, exclude_arg_reads: string[]): RegMask {
	const exclude_args = mask_from_names(exclude_arg_reads);
	const live_in = compute_live_in(a, exclude_args);
	return live_before(a, live_in, f, exclude_args);
}

/**
 * Phase 1 — collapse `adr xR, LABEL` + `ldr dX, [xR]` pairs into
 * `fmov dX, #imm` when xR is provably dead after the pair (exact liveness
 * over the rewritten text, call-arg slots excluded — see
 * live_before_fmov). One settle-round per staging register.
 */
function remat_float_pairs(input: string[]): string[] {
	const doubles = collect_double_labels(input);
	if (doubles.size === 0) return input;
	let current = input;
	for (let round = 0; round < 8; round++) {
		const lines = current.slice();
		const cands = find_pair_candidates(lines, doubles);
		if (cands.length === 0) break;
		// Trial: every candidate collapsed; the liveness verdict for each
		// is computed at its inserted fmov, analyzing ONLY the candidate's
		// function chunk (control flow cannot cross a ret, so the per-
		// function result is exact — and a fraction of the whole-text cost).
		const fmov_line: number[] = [];
		const trial = apply_pairs(lines, cands, fmov_line);
		const exclude = cands.map((c) => c.xR);
		const chunk_memo = new Map<number, { a: Analysis; offset: number } | null>();
		const winners: PairCandidate[] = [];
		for (let ci = 0; ci < cands.length; ci++) {
			const f = fmov_line[ci];
			if (f === undefined) continue;
			const chunk = function_chunk_start(trial, f);
			let entry = chunk_memo.get(chunk);
			if (entry === undefined) {
				entry = analyze_function_at_lines(trial, f);
				chunk_memo.set(chunk, entry);
			}
			if (!entry) continue;
			const live = live_before_fmov(entry.a, f - entry.offset, exclude);
			// Dead in BOTH register views → no reader observes the deleted
			// address def on any path → collapse is invisible.
			const c = cands[ci];
			if (!xw_live(live, c.xR)) winners.push(c);
		}
		if (winners.length === 0) break;
		current = flat_lines(apply_pairs(lines, winners));
	}
	return current;
}

/** Label/jump tables for the cycle validator — the same parse discipline
 *  the if-conversion pass uses (one label position map, resolved jumps).
 *  Shared with the sibling asm-level passes (pointer walk). Accepts either
 *  whole text or pre-split lines: several callers hold the split array and
 *  used to join it into one string just so this could re-split it. */
export function build_tables(code_or_lines: string | string[]): {
	parsed: (AsmInstruction | null)[];
	labels: Map<string, number[]>;
	jumps: { from: number; token: string; target: number | null; cond: boolean }[];
} {
	const lines = Array.isArray(code_or_lines) ? code_or_lines : split_lines(code_or_lines);
	const parsed: (AsmInstruction | null)[] = Array.from({ length: lines.length }, () => null);
	const labels = new Map<string, number[]>();
	const jumps: { from: number; token: string; target: number | null; cond: boolean }[] = [];
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		const lm = LABEL_LINE_RE.exec(t);
		if (lm) {
			const ps = labels.get(lm[1]);
			if (ps) ps.push(i);
			else labels.set(lm[1], [i]);
			continue;
		}
		if (!t || t.startsWith("//") || t.startsWith(".") || is_alias_line(t)) {
			continue;
		}
		const instr = parse_asm_instruction_shared(lines[i], i + 1);
		if (!instr) continue;
		parsed[i] = instr;
		const is_branch =
			instr.op === "b" || instr.op.startsWith("b.") || instr.op === "cbz" || instr.op === "cbnz";
		if (is_branch) {
			const target = instr.operands.find((o) => o.kind === "label");
			if (!target || target.kind !== "label") continue;
			jumps.push({ from: i, token: target.name, target: null, cond: instr.op !== "b" });
		}
	}
	const resolve_target = (token: string, from: number): number | null => {
		const num = NUM_TARGET_RE.exec(token);
		if (num) {
			const ps = labels.get(num[1]);
			if (!ps) return null;
			if (num[2] === "f") {
				for (const p of ps) if (p > from) return p;
				return null;
			}
			for (let k = ps.length - 1; k >= 0; k--) if (ps[k] < from) return ps[k];
			return null;
		}
		const ps = labels.get(token);
		return ps && ps.length > 0 ? ps[0] : null;
	};
	for (const j of jumps) j.target = resolve_target(j.token, j.from);
	return { parsed, labels, jumps };
}

/** Whether line `t` is one of the compiler's labels that nothing in the cycle
 *  [h, e] names (`.while_update_0:`). Only the cycle itself can jump into it,
 *  so such a label is only reached from the line above. */
function only_fallen_into(lines: string[], h: number, e: number, t: string): boolean {
	if (!/^\.[\w.$]+:$/.test(t)) return false;
	const name = t.slice(0, -1);
	for (let k = h; k <= e; k++) {
		if (lines[k].includes(name) && lines[k].trim() !== t) return false;
	}
	return true;
}

/**
 * Phase 2 — hoist one in-cycle `fmov dX, #imm` to the preheader under a
 * fresh register, renaming the in-cycle reads the fmov reaches. One per
 * round keeps the indexes valid; the caller iterates.
 *
 * The rename scope ends at the next instruction that DEFINES dX (the
 * three-operand consume-and-redefine shape — `fdiv d17, d17, d0` reading
 * the constant and writing the result into the same register — is the
 * common case, so "no other defs in the cycle" would never fire). A label
 * between the fmov and the scope end refuses: a jump into that region
 * could reach a renamed read without the fmov having run, and there dX
 * held a different value (dM always holds the constant — wrong for it).
 */
function hoist_one_fmov(input: string[]): string[] | null {
	const lines = input.slice();
	const { parsed, labels, jumps } = build_tables(lines);
	// Query-independent cycle validation, computed once for the round: every
	// candidate below asks "innermost validated cycle containing me", which
	// used to re-walk labels × jumps per fmov candidate.
	const cycles = build_validated_cycles(labels, jumps, parsed);

	// Function-chunk boundaries (the same rule function_chunk_start uses),
	// computed once per round: register presence and stray-reader scans are
	// per-function facts (registers never collide across functions), so they
	// walk only the candidate's chunk instead of the whole program text.
	const chunk_starts: number[] = [0];
	{
		let prev = "";
		for (let i = 0; i < lines.length; i++) {
			const t = lines[i].trim();
			if (!t) continue;
			if (
				i > 0 &&
				((prev === "ret" && !is_panic_stub(t)) ||
					prev.startsWith(".data") ||
					prev.startsWith(".p2align") ||
					prev.startsWith(".text"))
			) {
				chunk_starts.push(i);
			}
			prev = t;
		}
	}
	const chunk_of = (idx: number): number => {
		let lo = 0;
		let hi = chunk_starts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (chunk_starts[mid] <= idx) lo = mid;
			else hi = mid - 1;
		}
		return lo;
	};

	// Registers textually present in ANY form (d/s/q/v share the physical
	// file — a v18.2d use makes d18 unsafe as a hoist destination). Scoped
	// to the candidate's function chunk: a register used in another function
	// is a different physical file. Text-based: vector spellings (`v0.2d`,
	// `v0.d[0]`) parse as names distinct from `d0`, but alias the same
	// storage — the raw text sees every family form.
	const family_re = (m: number) => new RegExp(`\\b[dsqv]${m}\\b`);
	const present_in_chunk = (start: number, end: number, m: number): boolean => {
		const needle = family_re(m);
		for (let k = start; k < end; k++) {
			if (needle.test(lines[k])) return true;
		}
		return false;
	};

	for (let i = 0; i < parsed.length; i++) {
		const instr = parsed[i];
		if (!instr || instr.op !== "fmov" || instr.operands.length !== 2) continue;
		const [dst, imm] = instr.operands;
		if (dst.kind !== "reg" || !/^d\d+$/.test(dst.name)) continue;
		if (imm.kind !== "imm" || !imm.raw.includes(".")) continue; // FP immediate form only
		const dX = dst.name;

		const header = containing_cycle_from(cycles, i, i);
		if (!header) continue;
		const { h, e } = header;

		const chunk_idx = chunk_of(i);
		const chunk_start = chunk_starts[chunk_idx];
		const chunk_end =
			chunk_idx + 1 < chunk_starts.length ? chunk_starts[chunk_idx + 1] : lines.length;

		// Rename scope: (i, J] where J is the next dX definition — or the
		// cycle end. A label (or any other unparseable line) in between
		// refuses. So does ANY reference to dX's register number in another
		// float-family spelling (v0.2d / v0.d[0] / s0 / q0 alias d0's
		// storage but parse as distinct register names): a vector read in
		// the scope would survive the dX→dM rename and read the wrong
		// value, and a vector def would hide a definition from the J scan.
		// The alias check runs BEFORE the def check: an instruction that
		// DEFINES dX while reading an alias of dX (`faddp d0, v0.2d`) must
		// refuse, not become the scope end. Bare `dX` spellings are exempt
		// on the J line (that def IS the expected scope end).
		const dX_num = Number(dX.slice(1));
		const fam = family_re(dX_num);
		const fam_alias = new RegExp(`\\b[svq]${dX_num}\\b`);
		let J = -1;
		let scope_unsafe = false;
		for (let k = i + 1; k < e; k++) {
			const c = parsed[k];
			if (!c) {
				const t = lines[k].trim();
				if (!t || t.startsWith("//") || is_directive(t) || only_fallen_into(lines, h, e, t))
					continue;
				scope_unsafe = true; // a label: another path may skip the fmov
				break;
			}
			if (fam_alias.test(lines[k])) {
				scope_unsafe = true; // a family-alias read/def before the next dX def
				break;
			}
			if (exact_defs(c).includes(dX)) {
				J = k;
				break;
			}
		}
		if (scope_unsafe) continue;
		const scope_end = J === -1 ? e : J + 1;

		// dX appears NOWHERE in the function outside the cycle (no stray
		// reader keeps a stale register after the deletion) — same family
		// aliasing rule, over the raw text (comments included are fine:
		// a false "outside" only refuses).
		let outside = false;
		for (let k = chunk_start; k < chunk_end && !outside; k++) {
			if (k >= h + 1 && k < e) continue;
			if (fam.test(lines[k])) outside = true;
		}
		if (outside) continue;

		// Fresh caller-saved d-register, textually absent in every form.
		let dM: string | null = null;
		for (let m = 16; m <= 31; m++) {
			if (present_in_chunk(chunk_start, chunk_end, m)) continue;
			dM = `d${m}`;
			break;
		}
		if (!dM) continue;

		// Rename the in-scope READS of dX (def positions keep dX), delete
		// the in-loop materialization, insert once before the header.
		for (let k = i + 1; k < scope_end; k++) {
			const c = parsed[k];
			if (!c) continue;
			lines[k] = rename_reads(lines[k], c, dX, dM);
		}
		lines.splice(i, 1);
		const indent = lines[h].match(/^\s*/)?.[0] ?? "";
		lines.splice(h, 0, `${indent}fmov ${dM}, ${imm.raw}`);
		return flat_lines(lines);
	}
	return null;
}

/** Kill switch for hoisting in-loop integer constants (phase 4). */
let int_hoist_on = true;
export function set_int_const_hoist_enabled(enabled: boolean): void {
	int_hoist_on = enabled;
}

/**
 * The multi-instruction integer constant materialized at line `i` into an
 * x-register, with the lines it spans: a literal-pool `ldr xN, =K`, or a
 * `movz` followed by its `movk`s. A single `mov xN, #K` is left in place:
 * hoisting saves one cheap instruction and hides the immediate from the
 * folds that run later (`lsr` + `and #255` → `ubfx`).
 */
function int_constant_at(
	parsed: (AsmInstruction | null)[],
	i: number,
): { reg: string; end: number } | null {
	const instr = parsed[i];
	if (!instr || instr.operands.length < 2) return null;
	const dst = instr.operands[0];
	if (dst.kind !== "reg" || dst.cls !== "gpr" || !/^x\d+$/.test(dst.name)) return null;
	const src = instr.operands[1];
	if (
		instr.op === "ldr" &&
		instr.operands.length === 2 &&
		src.kind === "imm" &&
		src.raw.startsWith("=")
	) {
		return { reg: dst.name, end: i + 1 };
	}
	if (instr.op === "movz") {
		let end = i + 1;
		while (end < parsed.length) {
			const next = parsed[end];
			const nd = next?.operands[0];
			if (!next || next.op !== "movk" || nd?.kind !== "reg" || nd.name !== dst.name) break;
			end++;
		}
		return end > i + 1 ? { reg: dst.name, end } : null;
	}
	return null;
}

/**
 * Phase 4 — hoist one in-cycle integer constant (`ldr xN, =K`, a
 * `movz`/`movk` run) to the preheader under a fresh caller-saved
 * register, renaming the reads it reaches: the int analog of
 * hoist_one_fmov, with the same soundness rules. A divide by a literal
 * reloads its reciprocal every iteration otherwise (`x = x / 10`).
 *
 * The fresh register comes from x9–x15 and is textually absent from the
 * whole function in either view: the validated cycle has no calls, and the
 * register holds nothing else anywhere, so nothing can clobber it between
 * the preheader and a read. The rename scope ends at the next definition of
 * xN; a label inside it, a `wN` view of the register, or any mention of xN
 * outside the cycle refuses.
 */
function hoist_one_int_const(input: string[]): string[] | null {
	const lines = input.slice();
	const { parsed, labels, jumps } = build_tables(lines);
	const cycles = build_validated_cycles(labels, jumps, parsed);
	for (let i = 0; i < parsed.length; i++) {
		const constant = int_constant_at(parsed, i);
		if (!constant) continue;
		const header = containing_cycle_from(cycles, i, i);
		if (!header) continue;
		const { h, e } = header;
		if (constant.end > e) continue;
		const xN = constant.reg;
		const num = xN.slice(1);
		const w_view = new RegExp(`\\bw${num}\\b`);
		const any_view = new RegExp(`\\b[xw]${num}\\b`);

		let J = -1;
		let scope_unsafe = false;
		for (let k = constant.end; k < e; k++) {
			const c = parsed[k];
			if (!c) {
				const t = lines[k].trim();
				if (!t || t.startsWith("//") || is_directive(t) || only_fallen_into(lines, h, e, t))
					continue;
				scope_unsafe = true;
				break;
			}
			if (w_view.test(lines[k])) {
				scope_unsafe = true;
				break;
			}
			if (exact_defs(c).includes(xN)) {
				J = k;
				break;
			}
		}
		if (scope_unsafe) continue;
		const scope_end = J === -1 ? e : J + 1;

		// The whole function, early `ret`s included (a forward jump past one
		// can reach code that reads a register the hoist would clobber):
		// bounded by the section directives that separate functions.
		const is_function_boundary = (t: string): boolean =>
			t.startsWith(".p2align") || t.startsWith(".data") || t.startsWith(".text");
		let chunk_start = 0;
		for (let k = i - 1; k >= 0; k--) {
			if (is_function_boundary(lines[k].trim())) {
				chunk_start = k + 1;
				break;
			}
		}
		let chunk_end = lines.length;
		for (let k = i + 1; k < lines.length; k++) {
			if (is_function_boundary(lines[k].trim())) {
				chunk_end = k;
				break;
			}
		}
		let outside = false;
		for (let k = chunk_start; k < chunk_end && !outside; k++) {
			if (k >= h + 1 && k < e) continue;
			if (any_view.test(lines[k])) outside = true;
		}
		if (outside) continue;

		let xM: string | null = null;
		for (let m = 9; m <= 15 && !xM; m++) {
			const re = new RegExp(`\\b[xw]${m}\\b`);
			let present = false;
			for (let k = chunk_start; k < chunk_end && !present; k++) {
				if (re.test(lines[k])) present = true;
			}
			if (!present) xM = `x${m}`;
		}
		if (!xM) continue;

		for (let k = constant.end; k < scope_end; k++) {
			const c = parsed[k];
			if (!c) continue;
			lines[k] = rename_reads(lines[k], c, xN, xM);
		}
		const moved = lines
			.splice(i, constant.end - i)
			.map((line) => line.replace(new RegExp(`\\b${xN}\\b`), xM!));
		const indent = lines[h].match(/^\s*/)?.[0] ?? "";
		lines.splice(h, 0, ...moved.map((line) => indent + line.trim()));
		return flat_lines(lines);
	}
	return null;
}

/** Rewrite `line` so every READ occurrence of `from` becomes `to`. The
 *  textual occurrences of a register token map one-to-one onto its reg
 *  operands in order, so the q-th match is the q-th dX operand — rename
 *  it iff that operand sits in a read position. Shared with the sibling
 *  asm-level passes (staging elision). */
export function rename_reads(
	line: string,
	instr: AsmInstruction,
	from: string,
	to: string,
): string {
	const defs = new Set(exact_defs(instr));
	const dx_ops: boolean[] = [];
	for (let p = 0; p < instr.operands.length; p++) {
		const o = instr.operands[p];
		if (o.kind === "reg" && o.name === from) dx_ops.push(p > 0 || !defs.has(from));
	}
	if (!dx_ops.some(Boolean)) return line;
	const re = new RegExp(`\\b${escape_re(from)}\\b`, "g");
	let q = 0;
	return line.replace(re, () => (dx_ops[q++] ? to : from));
}

/**
 * Phase 3 — literal-pool loads in movz/movn range become mov immediates:
 * `ldr xN, =K` → `mov xN, #K`. Defines exactly what the load defined; the
 * range gate is the assembler's encodability.
 */
function remat_int_literals(input: string[]): string[] {
	const lines = input.slice();
	let changed = false;
	for (let i = 0; i < lines.length; i++) {
		const instr = parse_asm_instruction_shared(lines[i], i + 1);
		if (!instr || instr.op !== "ldr" || instr.operands.length !== 2) continue;
		const [dst, src] = instr.operands;
		if (dst.kind !== "reg" || dst.cls !== "gpr" || dst.name === "sp" || dst.name === "xzr")
			continue;
		if (src.kind !== "imm" || !src.raw.startsWith("=")) continue;
		const k = src.value;
		if (k < -65536n || k > 65535n) continue;
		const indent = lines[i].match(/^\s*/)?.[0] ?? "";
		lines[i] = `${indent}mov ${dst.name}, #${k}`;
		changed = true;
	}
	return changed ? lines : input;
}

/** The tranche entry point: all three rewrites, kill-switchable. */
export function rematerialize_constants(code: string): string {
	return join_lines(rematerialize_constants_lines(split_lines(code)));
}

/** rematerialize_constants over lines: returns `input` itself when nothing
 *  changed. The stages hand off flattened lines, as the text form split
 *  them. */
export function rematerialize_constants_lines(input: string[]): string[] {
	if (!remat_on) return input;
	let out = remat_float_pairs(input);
	for (let round = 0; round < 8; round++) {
		const next = hoist_one_fmov(out);
		if (next === null) break;
		out = next;
	}
	out = flat_lines(remat_int_literals(out));
	if (int_hoist_on) {
		for (let round = 0; round < 8; round++) {
			const next = hoist_one_int_const(out);
			if (next === null) break;
			out = next;
		}
	}
	return out;
}
