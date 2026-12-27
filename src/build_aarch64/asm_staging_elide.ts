/**
 * Stack-staging elision (ASM_PLAN_7 tranche 5). The spectral-norm
 * receipt (cause 7): around every computed index, the emitter staged the
 * receiver through a stack round-trip even though the value already sat
 * in a register —
 *
 *     mov x1, x25              ; stage the register-resident value
 *     str x1, [sp, #-16]!      ; push (keep it alive across the index)
 *     add x0, x13, x24         ; compute the index into x0
 *     ldr x1, [sp], #16        ; pop
 *     add x0, x1, x0           ; consume
 *
 * — three instructions of pure staging per iteration, ×2 paths. When the
 * shape is exact, it elides to `add x0, x25, x0`:
 *
 * - The staging mov makes the preserved value equal xV's value, and xV
 *   is redefined NOWHERE between the mov and the consuming instruction
 *   (linear block: no labels, no branches, no calls, nothing touching
 *   sp or xS, nothing defining xV), so the popped value always equals
 *   the live xV. Renaming the consumer's read of xS to xV is then
 *   exact, and the mov/push/pop triple deletes.
 * - xS's own value AFTER the consumer changes (pre: the staged value;
 *   post: whatever xS held before the mov). Exact liveness over the
 *   rewritten text proves xS dead after the consumer — in both register
 *   views, with the shared call-arg exception (an unwritten ABI arg slot
 *   observes nothing) — so the change is unobservable. Live refuses.
 * - Only the mov-form elides: a bare push/pop whose pushed value came
 *   from elsewhere has no register to rename to, and stays.
 *
 * Runs AFTER constant rematerialization and BEFORE
 * eliminate_dead_cycle_moves. Kill-switch:
 * `set_staging_elide_enabled(false)` returns the text unchanged
 * (byte-identical off arm).
 */

import { flat_lines, join_lines, split_lines } from "../build_common/asm_lines.ts";
import { is_directive } from "./asm_classify.ts";
import {
	analyze_function_at_lines,
	function_chunk_start,
	type Analysis,
} from "./asm_cycle_dead_moves.ts";
import { instr_regs } from "./asm_if_convert.ts";
import { is_alias_line, type AsmInstruction } from "./asm_ir.ts";
import {
	compute_live_in,
	exact_defs,
	live_before,
	mask_from_names,
	xw_live,
} from "./asm_liveness.ts";
import { rename_reads } from "./asm_remat.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

let elide_on = true;

export function staging_elide_enabled(): boolean {
	return elide_on;
}

export function set_staging_elide_enabled(enabled: boolean): void {
	elide_on = enabled;
}

const FORBIDDEN_REGS = new Set(["sp", "xzr", "x29", "x30", "fp", "lr", "wzr"]);
const MAX_MIDDLE = 16;

function is_x_reg(name: string): boolean {
	return /^x\d+$/.test(name) && !FORBIDDEN_REGS.has(name);
}

function is_control_transfer(op: string): boolean {
	return (
		op === "b" ||
		op.startsWith("b.") ||
		op === "bl" ||
		op === "blr" ||
		op === "br" ||
		op === "ret" ||
		op === "cbz" ||
		op === "cbnz" ||
		op === "tbz" ||
		op === "tbnz" ||
		op === "svc"
	);
}

/** The push: `str xS, [sp, #-16]!`. `xS` "*" accepts any x-register. */
function is_push(instr: AsmInstruction, xS: string): boolean {
	if (instr.op !== "str" || instr.operands.length !== 2) return false;
	const [dst, mem] = instr.operands;
	if (dst.kind !== "reg" || (xS !== "*" && dst.name !== xS)) return false;
	if (!is_x_reg(dst.name)) return false;
	if (mem.kind !== "mem" || mem.base !== "sp" || mem.writeback !== "pre") return false;
	return (
		mem.offset?.kind === "imm" &&
		mem.offset.value === -16n &&
		!mem.scale &&
		mem.postOffset === undefined
	);
}

/** The pop: `ldr xS, [sp], #16`. */
function is_pop(instr: AsmInstruction, xS: string): boolean {
	if (instr.op !== "ldr" || instr.operands.length !== 2) return false;
	const [dst, mem] = instr.operands;
	if (dst.kind !== "reg" || dst.name !== xS) return false;
	if (mem.kind !== "mem" || mem.base !== "sp" || mem.writeback !== "post") return false;
	return mem.postOffset === 16n && !mem.offset && !mem.scale;
}

/** One elision candidate: line indexes of the mov, push, pop, consumer. */
interface ElideCandidate {
	mov_idx: number;
	push_idx: number;
	pop_idx: number;
	use_idx: number;
	xS: string;
	xV: string;
	/** Region form: the staging mov stays (the body may read xS). */
	keep_mov: boolean;
}

/** One plain pair candidate (no staging mov — the value may come from a
 *  slot load): the pair is a pure identity, deleted unconditionally. */
interface PairCandidate {
	push_idx: number;
	pop_idx: number;
	xS: string;
}

/** The w/x sibling shares the physical register: a w write rewrites the
 *  x view's low half (the if-conversion pass's discipline). */
function sibling_reg(name: string): string {
	return /^x\d+$/.test(name) ? `w${name.slice(1)}` : `x${name.slice(1)}`;
}

/** The linear middle scan between a push and its pop. Blank/comment/
 *  directive lines ride along. Returns the stop index with `clean` set
 *  when the scan stopped ON the expected pop without touching xS (either
 *  register view), hitting a boundary, or a control transfer —
 *  `clean: false` rejects. */
function scan_middle(
	lines: string[],
	parsed: (AsmInstruction | null)[],
	from: number,
	xS: string,
): { stop: number; clean: boolean } {
	const xS_w = sibling_reg(xS);
	let k = from;
	let middle = 0;
	while (k < parsed.length && middle < MAX_MIDDLE) {
		const t = lines[k].trim();
		const mid = parsed[k];
		if (!mid) {
			if (!t || t.startsWith("//") || is_directive(t) || is_alias_line(t)) {
				k++;
				continue;
			}
			return { stop: k, clean: false }; // a label: control-flow boundary
		}
		if (mid.op === "ldr" && is_pop(mid, xS)) return { stop: k, clean: true };
		if (is_control_transfer(mid.op)) return { stop: k, clean: false };
		const regs = instr_regs(mid);
		if (regs.includes("sp") || regs.includes(xS) || regs.includes(xS_w)) {
			return { stop: k, clean: false };
		}
		middle++;
		k++;
	}
	return { stop: k, clean: false };
}

/** Form-B pairs: `str xS, [sp,#-16]!` … clean middle … `ldr xS, [sp],#16`.
 *  The pop restores exactly the pushed value (the middle cannot touch it),
 *  so deleting BOTH lines is a semantic identity — no verdict needed. */
export function find_pairs(lines: string[]): PairCandidate[] {
	const parsed: (AsmInstruction | null)[] = lines.map((l, i) =>
		parse_asm_instruction_shared(l, i + 1),
	);
	const out: PairCandidate[] = [];
	for (let i = 0; i < parsed.length - 2; i++) {
		const push = parsed[i];
		if (!push || !is_push(push, "*")) continue;
		const xS = (push.operands[0] as { kind: "reg"; name: string }).name;
		const { stop, clean } = scan_middle(lines, parsed, i + 1, xS);
		if (!clean) continue;
		out.push({ push_idx: i, pop_idx: stop, xS });
	}
	return out;
}

/** One recompute candidate: the pushed value is `add xS, xB, #K` (a field
 *  or frame address) and xB survives to the pop. */
interface RecomputeCandidate {
	push_idx: number;
	pop_idx: number;
	add_text: string;
}

const LABEL_LINE_RE = /^([A-Za-z_.$][\w.$]*):\s*$/;

/** Form-C pairs: `add xS, xB, #K` (or `mov xS, xB`) + `str xS, [sp,
 *  #-16]!` … `ldr xS, [sp], #16`, where the middle may reuse xS but never touches sp or
 *  redefines xB, and is straight-line (no control transfer; a label is
 *  allowed only when nothing in `lines` references it, so the push is the
 *  only way in). The pop then equals a fresh `add xS, xB, #K`: the push is
 *  deleted and the pop recomputes the address. That takes the stack round
 *  trip off the address path of whatever store follows (the Map `add`
 *  receipt: `values[i] += n` re-loaded its receiver from the stack, so the
 *  store's address resolved late and the next call's load of the same slot
 *  ran ahead of it — a memory-order replay per call). */
export function find_recompute_pairs(lines: string[]): RecomputeCandidate[] {
	const parsed: (AsmInstruction | null)[] = lines.map((l, i) =>
		parse_asm_instruction_shared(l, i + 1),
	);
	let referenced: Set<string> | null = null;
	const is_referenced = (name: string): boolean => {
		if (!referenced) {
			referenced = new Set();
			for (const instr of parsed) {
				if (!instr) continue;
				for (const o of instr.operands) if (o.kind === "label") referenced.add(o.name);
			}
			for (const l of lines) {
				for (const m of l.matchAll(
					/(?:=|adrp?\s+x\d+,\s*|\.(?:quad|word|xword)\s+)([A-Za-z_.$][\w.$]*)/g,
				)) {
					referenced.add(m[1]);
				}
			}
		}
		return referenced.has(name);
	};
	const out: RecomputeCandidate[] = [];
	for (let i = 1; i < parsed.length - 1; i++) {
		const push = parsed[i];
		if (!push || !is_push(push, "*")) continue;
		const xS = (push.operands[0] as { kind: "reg"; name: string }).name;
		let a = i - 1;
		while (a >= 0 && !parsed[a] && (!lines[a].trim() || lines[a].trim().startsWith("//"))) a--;
		const add = a >= 0 ? parsed[a] : null;
		// `mov xS, xB` is the K = 0 address (a headerless Box wrapper's
		// `__value`): it recomputes as itself.
		const is_copy = !!add && add.op === "mov" && add.operands.length === 2;
		if (!add || (!is_copy && (add.op !== "add" || add.operands.length !== 3))) continue;
		const [d, b, k] = add.operands;
		if (d.kind !== "reg" || d.name !== xS || b.kind !== "reg") continue;
		let k_text = "";
		if (!is_copy) {
			if (k.kind !== "imm") continue;
			k_text = k.raw;
		}
		const xB = b.name;
		if (xB === xS || !/^x(\d+)$/.test(xB) || Number(xB.slice(1)) > 29) continue;
		const xB_w = sibling_reg(xB);
		let stop = -1;
		for (let m = i + 1, middle = 0; m < parsed.length && middle < MAX_MIDDLE * 2; m++) {
			const t = lines[m].trim();
			const mid = parsed[m];
			if (!mid) {
				if (!t || t.startsWith("//") || is_alias_line(t)) continue;
				const lm = LABEL_LINE_RE.exec(t);
				if (lm && !is_referenced(lm[1])) continue;
				if (!lm && t.startsWith(".")) continue;
				break;
			}
			if (is_pop(mid, xS)) {
				stop = m;
				break;
			}
			if (is_control_transfer(mid.op)) break;
			if (instr_regs(mid).includes("sp")) break;
			const defs = exact_defs(mid);
			if (defs.includes(xB) || defs.includes(xB_w)) break;
			middle++;
		}
		if (stop < 0) continue;
		out.push({
			push_idx: i,
			pop_idx: stop,
			add_text: is_copy ? `mov ${xS}, ${xB}` : `add ${xS}, ${xB}, ${k_text}`,
		});
	}
	return out;
}

/** The region form of a staging candidate: the push and pop bracket a
 *  whole spliced body (labels, branches, nested push/pop pairs, calls)
 *  rather than a straight-line run. The pair still deletes and the
 *  consumer still reads xV, but the staging mov STAYS (the body may read
 *  xS before writing it; a dead mov goes to the later dead-move passes).
 *  Exact when:
 *
 * - every sp mention inside is a `[sp, #-16]!` push or `[sp], #16` pop
 *   (offsets into the stack would shift once this pair goes), balanced so
 *   the depth-0 pop is `ldr xS, [sp], #16`;
 * - the region is single-entry/single-exit: no branch from outside to a
 *   label inside, every branch inside lands on a label inside, no
 *   `ret`/`br`;
 * - nothing inside defines xV (either view), and if anything inside calls,
 *   xV is callee-saved (x19–x28), so the call preserves it. */
const MAX_REGION = 600;

function find_region_pop(
	lines: string[],
	parsed: (AsmInstruction | null)[],
	from: number,
	xS: string,
	xV: string,
	jumps_to: () => Map<string, number[]>,
): number {
	const xV_w = sibling_reg(xV);
	const callee_saved = /^x(19|2[0-8])$/.test(xV);
	const inside = new Set<string>();
	const targets: string[] = [];
	let depth = 0;
	let stop = -1;
	for (let k = from; k < parsed.length && k < from + MAX_REGION; k++) {
		const t = lines[k].trim();
		const mid = parsed[k];
		if (!mid) {
			const lm = LABEL_LINE_RE.exec(t);
			if (lm) inside.add(lm[1]);
			continue;
		}
		if (is_push(mid, "*")) {
			depth++;
			continue;
		}
		if (mid.op === "ldr" && mid.operands.length === 2) {
			const mem = mid.operands[1];
			if (mem.kind === "mem" && mem.base === "sp" && mem.writeback === "post") {
				if (depth === 0) {
					if (is_pop(mid, xS)) stop = k;
					break;
				}
				const dst = mid.operands[0];
				if (dst.kind === "reg" && (dst.name === xV || dst.name === xV_w)) return -1;
				if (mem.postOffset !== 16n || mem.offset || mem.scale) return -1;
				depth--;
				continue;
			}
		}
		if (mid.op === "ret" || mid.op === "br" || mid.op === "svc") return -1;
		if ((mid.op === "bl" || mid.op === "blr") && !callee_saved) return -1;
		if (instr_regs(mid).includes("sp")) return -1;
		const defs = exact_defs(mid);
		if (defs.includes(xV) || defs.includes(xV_w)) return -1;
		if (is_control_transfer(mid.op) && mid.op !== "bl" && mid.op !== "blr") {
			for (const o of mid.operands) if (o.kind === "label") targets.push(o.name);
		}
	}
	if (stop < 0) return -1;
	for (const t of targets) if (!inside.has(t)) return -1;
	const jt = jumps_to();
	for (const l of inside) {
		for (const f of jt.get(l) ?? []) if (f < from || f > stop) return -1;
	}
	return stop;
}

/** Every line that names each label (branch, adr, data word): a label
 *  inside a region with a reference from outside is a second entry. */
function label_refs(lines: string[], parsed: (AsmInstruction | null)[]): Map<string, number[]> {
	const out = new Map<string, number[]>();
	const add = (name: string, i: number) => {
		const l = out.get(name);
		if (l) l.push(i);
		else out.set(name, [i]);
	};
	for (let i = 0; i < lines.length; i++) {
		const instr = parsed[i];
		if (instr) {
			for (const o of instr.operands) if (o.kind === "label") add(o.name, i);
			continue;
		}
		for (const m of lines[i].matchAll(/(?:=|\.(?:quad|word|xword)\s+)([A-Za-z_.$][\w.$]*)/g)) {
			add(m[1], -1);
		}
	}
	return out;
}

export function find_candidates(lines: string[]): ElideCandidate[] {
	const parsed: (AsmInstruction | null)[] = lines.map((l, i) =>
		parse_asm_instruction_shared(l, i + 1),
	);
	const out: ElideCandidate[] = [];
	let refs: Map<string, number[]> | undefined;
	for (let i = 0; i < parsed.length - 4; i++) {
		const mov = parsed[i];
		if (!mov || mov.op !== "mov" || mov.operands.length !== 2) continue;
		const [dst, src] = mov.operands;
		if (dst.kind !== "reg" || src.kind !== "reg") continue;
		if (!is_x_reg(dst.name) || !is_x_reg(src.name) || dst.name === src.name) continue;
		const xS = dst.name;
		const xV = src.name;
		if (!parsed[i + 1] || !is_push(parsed[i + 1]!, xS)) continue;
		// Middle: clean linear region between the push and the pop, and no
		// xV definition inside it (w-siblings share the register).
		let { stop, clean } = scan_middle(lines, parsed, i + 2, xS);
		let keep_mov = false;
		if (!clean || stop <= i + 2) {
			stop = find_region_pop(lines, parsed, i + 2, xS, xV, () => {
				refs ??= label_refs(lines, parsed);
				return refs;
			});
			if (stop < 0) continue;
			keep_mov = true;
		}
		const xV_w = sibling_reg(xV);
		let defines_xv = false;
		for (let m = i + 2; m < stop && !defines_xv; m++) {
			const mid = parsed[m];
			if (!mid) continue;
			const defs = exact_defs(mid);
			if (defs.includes(xV) || defs.includes(xV_w)) defines_xv = true;
		}
		if (defines_xv) continue;
		const pop = parsed[stop];
		if (!pop || !is_pop(pop, xS)) continue;
		const use = parsed[stop + 1];
		if (!use || is_control_transfer(use.op)) continue;
		// The consumer must READ xS (the staged value) — def positions stay.
		const defs = new Set(exact_defs(use));
		let reads_xs = false;
		for (let p = 0; p < use.operands.length; p++) {
			const o = use.operands[p];
			if (o.kind === "reg" && o.name === xS && (p > 0 || !defs.has(xS))) reads_xs = true;
		}
		if (!reads_xs) continue;
		// xV must survive to the consumer: nothing between the mov and the
		// use may define it (the middle was checked above; the pop defines
		// only xS; reading the old xV in the consumer is fine since xV was
		// never redefined — but redefining it there would strand the read).
		const use_defs = exact_defs(use);
		if (use_defs.includes(xV) || use_defs.includes(xV_w)) continue;
		out.push({
			mov_idx: i,
			push_idx: i + 1,
			pop_idx: stop,
			use_idx: stop + 1,
			xS,
			xV,
			keep_mov,
		});
	}
	return out;
}

/** Exact liveness (backward fixpoint, call-arg slots for the tracked
 *  register excluded) — is `reg` dead after instruction index `f`? */
function reg_dead_after(a: Analysis, f: number, reg: string): boolean {
	const blk = a.line_block[f];
	if (blk < 0) return false;
	// The exclusion rides BOTH refinement slots: the staging register is
	// invisible to the call model's arg adds AND to the ret/svc reads —
	// the return pair x0/x1/d0/d1 is read only when the function actually
	// returns in it, and an unwritten half (exactly what the staged slot
	// was) is garbage the caller cannot observe.
	const exclude = mask_from_names([reg]);
	const live_in = compute_live_in(a, exclude, exclude);
	const live = live_before(a, live_in, f, exclude, exclude);
	return !xw_live(live, reg);
}

/** Rebuild `lines` with the winners elided in ONE pass (the indexes are
 *  original-text line numbers). Winners whose consumer line another
 *  winner deletes are skipped by the caller's one-per-xS + disjointness
 *  filter. */
function apply_winners(
	lines: string[],
	parsed: (AsmInstruction | null)[],
	winners: ElideCandidate[],
): string[] {
	const drop = new Set<number>();
	const rename_at = new Map<number, { instr: AsmInstruction; xS: string; xV: string }>();
	for (const c of winners) {
		if (!c.keep_mov) drop.add(c.mov_idx);
		drop.add(c.push_idx);
		drop.add(c.pop_idx);
		rename_at.set(c.use_idx, { instr: parsed[c.use_idx]!, xS: c.xS, xV: c.xV });
	}
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (drop.has(i)) continue;
		const r = rename_at.get(i);
		out.push(r ? rename_reads(lines[i], r.instr, r.xS, r.xV) : lines[i]);
	}
	return out;
}

/**
 * Phase entry — elide every provable staging round-trip. Form A (with the
 * staging mov: triple delete + consumer rename) is verdict-gated; form B
 * (bare pair around a clean middle) is a semantic identity and deletes
 * unconditionally. One settle-round per staging register.
 */
export function elide_stack_staging(code: string): string {
	return join_lines(elide_stack_staging_lines(split_lines(code)));
}

/** elide_stack_staging over lines: returns `input` itself when nothing changed. */
export function elide_stack_staging_lines(input: string[]): string[] {
	if (!elide_on) return input;
	let current = input;
	// Form A: mov + pair + consumer, verdict-gated.
	for (let round = 0; round < 16; round++) {
		const lines = current.slice();
		// Shared parse: this array is only read (rename_reads consults the
		// parsed consumer's operand positions; the rewrite edits line text).
		const parsed = lines.map((l, i) => parse_asm_instruction_shared(l, i + 1));
		const cands = find_candidates(lines);
		if (cands.length === 0) break;
		// Select the round's set first: one candidate per staging register,
		// disjoint spans. Spans are inherently disjoint (a nested pair
		// breaks the enclosing middle scan at its push); two candidates on
		// one xS never share a round — their verdicts would otherwise see
		// each other's transforms (a same-register pop def / consumer read
		// vanishing only in the trial).
		// The one-per-register rule is per FUNCTION: verdicts analyze only
		// their own chunk, so candidates in different functions cannot see
		// each other's transforms and share a round (one round instead of
		// one per same-register candidate program-wide).
		const selected: ElideCandidate[] = [];
		const seen_xs = new Set<string>();
		for (const c of cands) {
			const key = `${function_chunk_start(lines, c.mov_idx)}:${c.xS}`;
			if (seen_xs.has(key)) continue;
			// A region candidate spans whole bodies: never share a round
			// with a candidate inside (or around) it — the verdicts would
			// each miss the other's deletions.
			if (selected.some((d) => d.mov_idx <= c.use_idx && c.mov_idx <= d.use_idx)) continue;
			selected.push(c);
			seen_xs.add(key);
		}
		// ONE combined trial; each verdict analyzes ONLY its own function
		// chunk (control flow cannot cross a ret, so the per-function
		// result is exact). A sibling candidate's rename can only ADD reads
		// of this one's xV — a conservative direction (refused here,
		// retried next round after the sibling lands).
		const combined = apply_winners(lines, parsed, selected);
		const chunk_memo = new Map<number, { a: Analysis; offset: number } | null>();
		const winners: ElideCandidate[] = [];
		for (const c of selected) {
			// The trial deleted this candidate's own mov/push/pop (all above
			// its consumer) plus every other selected candidate's lines
			// below it.
			let f = c.use_idx - (c.keep_mov ? 2 : 3);
			for (const d of selected) {
				if (d === c) continue;
				if (!d.keep_mov && d.mov_idx < c.use_idx) f--;
				if (d.push_idx < c.use_idx) f--;
				if (d.pop_idx < c.use_idx) f--;
			}
			const chunk = function_chunk_start(combined, f);
			let entry = chunk_memo.get(chunk);
			if (entry === undefined) {
				entry = analyze_function_at_lines(combined, f);
				chunk_memo.set(chunk, entry);
			}
			if (!entry) continue;
			if (reg_dead_after(entry.a, f - entry.offset, c.xS)) winners.push(c);
		}
		if (winners.length === 0) break;
		current = flat_lines(apply_winners(lines, parsed, winners));
	}
	// Form B: bare pairs — a pure identity, delete to fixpoint.
	for (let round = 0; round < 16; round++) {
		const lines = current.slice();
		const pairs = find_pairs(lines);
		if (pairs.length === 0) break;
		const drop = new Set<number>();
		for (const p of pairs) {
			drop.add(p.push_idx);
			drop.add(p.pop_idx);
		}
		current = flat_lines(lines.filter((_, i) => !drop.has(i)));
	}
	// Form C: an address push recomputed at the pop — exact, no verdict.
	for (let round = 0; round < 16; round++) {
		const lines = current.slice();
		const pairs = find_recompute_pairs(lines);
		if (pairs.length === 0) break;
		const drop = new Set<number>();
		const replace = new Map<number, string>();
		for (const p of pairs) {
			if (drop.has(p.push_idx) || replace.has(p.push_idx)) continue;
			drop.add(p.push_idx);
			replace.set(p.pop_idx, p.add_text);
		}
		const out: string[] = [];
		for (let i = 0; i < lines.length; i++) {
			if (drop.has(i)) continue;
			out.push(replace.get(i) ?? lines[i]);
		}
		current = flat_lines(out);
	}
	return current;
}
