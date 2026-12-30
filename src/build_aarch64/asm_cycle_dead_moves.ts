/**
 * Dead staging-mv elimination inside validated loop cycles
 * (ASM_PLAN_6 tranche 4: the D4-multiply staging movs).
 *
 * The per-statement emission model stages operands into fixed protocol
 * registers (`mov x2, x23` before a compare, `mov x1, x27` before a
 * multiply) even when the consumer instruction reads the SOURCE register
 * directly. The copy coalescer substitutes read operands and flags the
 * moves it rewrote, but a mv whose consumer never read the destination
 * in the first place is never flagged — and the function-wide dead-mv
 * pass ships default-OFF (measured −1.3…−1.5% on nbody: global layout
 * perturbation). Inside a hot loop the leftovers execute every iteration:
 * the D4-multiply cycle alone carried five (`mov x2, x23`, `mov x1, x27`,
 * `mov x0, x19`, `mov x2, x12`, `mov x11, x9`).
 *
 * This pass deletes a reg-reg `mov xD, xS` whose destination is provably
 * dead — but ONLY inside validated cycles (the promote_loop_slots model:
 * [label … `b label`] with no inner label of either spelling, no
 * bl/blr/br/svc/ret), bounding the blast radius to the loops that pay
 * iteration rent. Liveness is EXACT here, not the two-set taint
 * approximation: a function-level CFG (blocks, resolved-branch +
 * fall-through edges, ret exits) with a backward fixpoint, so a value
 * that escapes through a loop exit (the si2 base read just after
 * .end_while_22) keeps its defining mv while a guard's compare staging
 * dies.
 *
 * Soundness model:
 * - Blocks break at labels and at b/b.cond/cbz/cbnz/tbz/tbnz/ret; edges
 *   are fall-through plus resolved targets (the numeric `1f`/`1b` forms
 *   raw `#arch` blocks use included). `br` (indirect) or an unresolvable
 *   target aborts the pass — the text is returned unchanged.
 * - `bl`/`blr` read the argument registers (x0–x8, d0–d7) and define the
 *   caller-saved set (x0–x17, x30, d0–d7); `svc` reads x0–x17; `ret`
 *   ends flow, reading the return pair (x0/x1, d0/d1).
 * - defs/reads are the positional dest-first models the coalescer uses
 *   (str/stp/cmp define nothing; memory base/index are reads; a
 *   def-and-source operand counts as a read of the OLD value). A w-def
 *   killing only its own name is conservative: an x-sibling read keeps
 *   the earlier x-def alive (missed deletion, never a wrong one).
 * - Cycles: header provenance from inside, exits are conditional branches
 *   (allowed — the exact CFG prices them), deletions strictly between
 *   the header and the back-edge.
 * - Deletion iterates to a fixpoint (a deleted mv's source read can
 *   kill a chained mv in the next round).
 *
 * Runs AFTER coalesce_copies (the final consumer shapes are what get
 * priced). Kill-switch: `set_cycle_dead_moves_enabled(false)` returns the
 * text unchanged.
 */

import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { is_panic_stub } from "./asm_classify.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { is_alias_line } from "./asm_ir.ts";
import {
	ALL_MASK,
	compute_live_in,
	exact_defs,
	is_tail_jump,
	MASK_WORDS,
	mask_or,
	type RegMask,
	transfer_mask,
	xw_live,
} from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";
import { chunk_memo, new_chunk_memo } from "./memo.ts";
import { unread_at_return } from "./param_fields.ts";

let cycle_dead_moves_on = true;
// Dead reg-reg moves outside validated cycles too (same exact liveness).
let function_dead_moves_on = true;

export function set_function_dead_moves_enabled(enabled: boolean): void {
	function_dead_moves_on = enabled;
}

export function cycle_dead_moves_enabled(): boolean {
	return cycle_dead_moves_on;
}

export function set_cycle_dead_moves_enabled(enabled: boolean): void {
	cycle_dead_moves_on = enabled;
}

const LABEL_LINE_RE = /^([A-Za-z_.$][\w.$]*|\d+):$/;
const B_ALIAS_RE = /^(eq|ne|lt|le|gt|ge|hs|lo|ls|hi|mi|pl)$/;
const NUM_TARGET_RE = /^(\d+)([fb])$/;

function is_branch_op(op: string): boolean {
	if (op === "b" || op === "cbz" || op === "cbnz" || op === "tbz" || op === "tbnz") return true;
	if (op === "bl" || op === "blr" || op === "br" || op === "ret") return false;
	if (op.startsWith("b.")) return true;
	return op[0] === "b" && op.length > 1 && B_ALIAS_RE.test(op.slice(1));
}

/** The pruning candidate: a pure x-family def with no other effect —
 *  `mov xD, xS`, `mov xD, #imm`, or `add xD, xS, #imm|xM` (the address
 *  staging `add x0, x29, #8` that a folded load no longer reads). fp/lr/sp
 *  are excluded as destinations. */
const PURE_DEF_OPS = new Set([
	"sub",
	"and",
	"orr",
	"eor",
	"bic",
	"lsl",
	"lsr",
	"asr",
	"ror",
	"mul",
	"madd",
	"msub",
	"smulh",
	"umulh",
	"neg",
	"mvn",
	"movz",
	"movn",
	"sxtb",
	"sxth",
	"sxtw",
	"cset",
	"csel",
	"csinc",
	"cinc",
	"adr",
	"adrp",
	"ldr",
	"ldur",
	"ldrb",
	"ldrh",
	"ldrsb",
	"ldrsh",
	"ldrsw",
]);

/** Function-wide candidates beyond the moves: any flag-neutral ALU op or
 *  plain load (no write-back) into a general register. A dead load that
 *  would have faulted simply doesn't run. */
function pure_def_dest(instr: AsmInstruction): string | null {
	// `fmov xN, dM`: a float's bits copied into a general register (the
	// staging of a float result through x0) — dead when xN is.
	if (instr.op === "fmov" && instr.operands.length === 2) {
		const [d, s] = instr.operands;
		if (d.kind !== "reg" || s.kind !== "reg") return null;
		if (!/^x\d+$/.test(d.name) || d.name === "x29" || d.name === "x30") return null;
		return /^d\d+$/.test(s.name) ? d.name : null;
	}
	if (!PURE_DEF_OPS.has(instr.op)) return null;
	const d = instr.operands[0];
	if (!d || d.kind !== "reg" || !/^[xw]\d+$/.test(d.name)) return null;
	const n = d.name.slice(1);
	if (n === "29" || n === "30") return null;
	for (let k = 1; k < instr.operands.length; k++) {
		const o = instr.operands[k];
		if (o.kind === "mem" && o.writeback) return null;
		// A general register only: `ldr d0`/`fmov` shapes never reach here,
		// but an operand outside x/w/sp would be outside the model.
		if (o.kind === "reg" && !/^([xw]\d+|sp|xzr|wzr)$/.test(o.name)) return null;
	}
	return `x${n}`;
}

function mov_dest(instr: AsmInstruction): string | null {
	if (instr.op === "add" && instr.operands.length === 3) {
		const d = instr.operands[0];
		const s = instr.operands[1];
		const k = instr.operands[2];
		if (d.kind !== "reg" || s.kind !== "reg") return null;
		if (k.kind !== "imm" && !(k.kind === "reg" && /^x\d+$/.test(k.name))) return null;
		if (!/^x\d+$/.test(d.name) || d.name === "x29" || d.name === "x30") return null;
		if (!/^(x\d+|sp)$/.test(s.name)) return null;
		return d.name;
	}
	if (instr.op !== "mov" || instr.operands.length !== 2) return null;
	const d = instr.operands[0];
	const s = instr.operands[1];
	if (d.kind !== "reg") return null;
	if (!/^x\d+$/.test(d.name) || d.name === "x29" || d.name === "x30") return null;
	if (s.kind === "imm") return d.name;
	if (s.kind !== "reg" || !/^x\d+$/.test(s.name)) return null;
	if (d.name === s.name) return null;
	return d.name;
}

const MOV_IMM_RE = /^mov (x\d+), #(\d+)$/;
const CMP_REG_RE = /^cmp (x\d+), (x\d+)$/;
const FRAME_ADD_RE = /^add (x\d+), x29, #(\d+)$/;
const LDR_BASE_RE = /^ldr (x\d+), \[(x\d+)(?:, #(\d+))?\]$/;
const ALU_RE = /^(add|sub|lsl|lsr|asr|and|orr|eor|mul) (x\d+), (x\d+|xzr), (x\d+|#\d+)$/;
const STAGING_REGS = new Set(["x0", "x1", "x2", "x9", "x10", "x11"]);
// A plain load (no writeback): `ldr xT, [base, …]`.
const LDR_PLAIN_RE = /^ldr (x\d+), (\[[^\]!]*\])$/;
const ADD_RR_RE = /^add (x\d+), (x\d+), (x\d+)$/;
const MEM_BASE_RE = /^(ldrb|strb|ldrh|strh|ldr|str) ([wx]\d+), \[(x\d+)\]$/;
const ADDSUB_RRR_RE = /^(add|sub) (x\d+), (x\d+), (x\d+)$/;
const MOV_REG_RE = /^mov (x\d+), (x\d+)$/;

/** Does `instr` write `reg` (either view)? Its exact defs, plus a memory
 *  operand's write-back base (`ldr x0, [x9], #8`). */
function writes_reg(instr: AsmInstruction, reg: string): boolean {
	const n = reg.slice(1);
	for (const d of exact_defs(instr)) if (d === `x${n}` || d === `w${n}`) return true;
	for (const o of instr.operands) {
		if (o.kind === "mem" && o.writeback !== undefined && o.base === reg) return true;
	}
	return false;
}

/** Registers live just after each instruction line (exact CFG liveness),
 *  for the folds that need to know a staging register dies. */
export function live_after_lines(a: Analysis): (RegMask | null)[] {
	const after: (RegMask | null)[] = Array.from({ length: a.lines.length }, () => null);
	const live: RegMask = new Uint32Array(MASK_WORDS);
	for (const blk of a.blocks) {
		live.fill(0);
		for (const s of blk.succ) mask_or(live, a.live_in[s]);
		for (let i = blk.end; i >= blk.start; i--) {
			if (a.kind[i] !== "instr") continue;
			after[i] = live.slice();
			const instr = a.parsed[i];
			if (!instr) {
				mask_or(live, ALL_MASK);
				continue;
			}
			transfer_mask(instr, live, undefined, a.unread);
		}
	}
	return after;
}

/** Sound-by-construction rewrites on in-cycle lines, each leaving a def the
 *  liveness round then prices (the next round deletes it when dead):
 *  - `mov xT, #k` + `cmp xA, xT` → `cmp xA, #k` (k ≤ 4095): the literal
 *    compare the emitter stages through a register.
 *  - `add xT, x29, #a` + `ldr xD, [xT, #b]` → `ldr xD, [x29, #a+b]`: a
 *    frame-resident struct's field read through a staged address. Only
 *    blank lines and `mov xK, #imm` (K ≠ T) may sit between.
 *  - `op xT, …` + `mov xC, xT` → `op xC, …` + `mov xT, xC`: the result
 *    lands in its home register directly; the copy back is dead whenever
 *    xT is.
 *  - `add xT, xA, xB` + `ldrb|strb|… r, [xT]` → `… r, [xA, xB]`.
 *  Returns the number of lines changed. */
function fold_cycle_lines(
	out: string[],
	in_cycle: boolean[],
	live_after: (RegMask | null)[],
): number {
	let changed = 0;
	const next_instr = (from: number, skip_mov_imm_not: string | null): number => {
		let j = from + 1;
		while (j < out.length && in_cycle[j]) {
			const t = out[j].trim();
			if (t === "") {
				j++;
				continue;
			}
			if (skip_mov_imm_not !== null) {
				const m = MOV_IMM_RE.exec(t);
				if (m && m[1] !== skip_mov_imm_not) {
					j++;
					continue;
				}
			}
			return j;
		}
		return -1;
	};
	for (let i = 0; i < out.length; i++) {
		if (!in_cycle[i]) continue;
		const t = out[i].trim();
		let m = MOV_IMM_RE.exec(t);
		if (m) {
			const k = Number(m[2]);
			const j = next_instr(i, null);
			if (j < 0 || k > 4095) continue;
			const nt = out[j].trim();
			const c = CMP_REG_RE.exec(nt);
			if (c && c[2] === m[1] && c[1] !== m[1]) {
				out[j] = `cmp ${c[1]}, #${k}`;
				changed++;
				continue;
			}
			const a = ADDSUB_RRR_RE.exec(nt);
			if (a && a[4] === m[1] && a[3] !== m[1]) {
				out[j] = `${a[1]} ${a[2]}, ${a[3]}, #${k}`;
				changed++;
			}
			continue;
		}
		m = FRAME_ADD_RE.exec(t);
		if (m) {
			// The same frame address recomputed while xT still holds it
			// (`add x9, x29, #328` before every access to a frame array):
			// drop the repeats. A label (a join), a call or any other write of
			// xT ends the run; conditional branches fall through with it.
			for (let j = i + 1; j < out.length && in_cycle[j]; j++) {
				const u = out[j].trim();
				if (u === "" || u.startsWith("//")) continue;
				if (u === t) {
					out[j] = "";
					changed++;
					continue;
				}
				if (LABEL_LINE_RE.test(u)) break;
				const ins = parse_asm_instruction_shared(out[j], j + 1);
				if (!ins || writes_reg(ins, m[1])) break;
				const op = ins.op;
				if (
					op === "bl" ||
					op === "blr" ||
					op === "b" ||
					op === "br" ||
					op === "ret" ||
					op === "svc"
				) {
					break;
				}
			}
			const j = next_instr(i, m[1]);
			if (j < 0) continue;
			const l = LDR_BASE_RE.exec(out[j].trim());
			if (!l || l[2] !== m[1]) continue;
			const off = Number(m[2]) + Number(l[3] ?? "0");
			if (off % 8 !== 0 || off > 32760) continue;
			out[j] = `ldr ${l[1]}, [x29, #${off}]`;
			changed++;
			continue;
		}
		m = ADD_RR_RE.exec(t);
		if (m && m[3] !== m[1]) {
			// `add xT, xA, xB` + `strb w2, [xT]` → `strb w2, [xA, xB]`
			// (register-offset addressing; xT's def is priced next round).
			const j = next_instr(i, null);
			if (j === i + 1 || (j > i && out.slice(i + 1, j).every((l) => l.trim() === ""))) {
				const mm = MEM_BASE_RE.exec(out[j].trim());
				const rx = mm ? `x${mm[2].slice(1)}` : "";
				if (mm && mm[3] === m[1]) {
					const mem = `${mm[1]} ${mm[2]}, [${m[2]}, ${m[3]}]`;
					if (m[2] !== m[1]) {
						out[j] = mem;
						changed++;
						continue;
					}
					// xT is its own base (`add x0, x0, x24`): the access takes
					// the old xT, then the add re-runs after it so xT still ends
					// with the sum — unless a load overwrote xT, which ends it.
					const is_load = mm[1].startsWith("ldr");
					if (is_load && rx === m[1]) {
						out[i] = mem;
						out[j] = "";
						changed++;
						continue;
					}
					// A store of xT itself would store the old value; a load
					// into xB would feed the re-run add the loaded value.
					if (rx !== m[1] && (!is_load || rx !== m[3])) {
						out[i] = mem;
						out[j] = t;
						changed++;
						continue;
					}
				}
			}
		}
		m = LDR_PLAIN_RE.exec(t);
		if (m) {
			// `ldr xT, [mem]` + `mov xC, xT` → `ldr xC, [mem]` + `mov xT, xC`:
			// the same retarget as the ALU form below (the swap keeps both
			// registers holding the loaded value; the copy back is dead
			// whenever xT is). The address is read before the load writes.
			const j = next_instr(i, null);
			if (j < 0) continue;
			const mv = MOV_REG_RE.exec(out[j].trim());
			if (!mv || mv[2] !== m[1] || !STAGING_REGS.has(m[1]) || STAGING_REGS.has(mv[1])) continue;
			if (mv[1] === "x29" || mv[1] === "x30") continue;
			// Only when xT dies at the copy: otherwise the swap keeps both
			// registers live and just moves the copy.
			const la = live_after[j];
			if (!la || xw_live(la, m[1])) continue;
			out[i] = `ldr ${mv[1]}, ${m[2]}`;
			out[j] = `mov ${m[1]}, ${mv[1]}`;
			changed++;
			continue;
		}
		m = ALU_RE.exec(t);
		if (m) {
			const j = next_instr(i, null);
			if (j < 0) continue;
			const mv = MOV_REG_RE.exec(out[j].trim());
			// Only a staging temp into a home register: the swap keeps both
			// holding the result, and the direction guard stops the rewritten
			// pair from matching again the other way round.
			if (!mv || mv[2] !== m[2] || !STAGING_REGS.has(m[2]) || STAGING_REGS.has(mv[1])) continue;
			if (mv[1] === "x29" || mv[1] === "x30") continue;
			out[i] = `${m[1]} ${mv[1]}, ${m[3]}, ${m[4]}`;
			out[j] = `mov ${m[2]}, ${mv[1]}`;
			changed++;
		}
	}
	return changed;
}

export interface Analysis {
	lines: string[];
	parsed: (AsmInstruction | null)[];
	kind: ("label" | "instr" | "skip")[];
	blocks: Block[];
	line_block: number[];
	/** Backward liveness fixpoint over the register-universe masks
	 *  (asm_liveness.ts) — the string-Set model's exact replacement. */
	live_in: RegMask[];
	/** Registers the caller ignores at `ret` (param_fields.ts), already left
	 *  out of `live_in`: transfer_mask's exclude_reads. */
	unread?: RegMask;
	cycles: { head: number; end: number }[];
}

export interface Block {
	start: number;
	end: number;
	succ: number[];
}

/** The full CFG analysis shared with the sibling asm-level passes (remat):
 *  blocks, resolved edges, and exact backward liveness. Null = the text
 *  contains something the model does not handle. */
export function analyze_cfg(code: string): Analysis | null {
	return analyze(code);
}

/** The start line of the function chunk containing `idx` — the same
 *  boundary heuristic the lift uses (a non-blank preceding `ret`, `.data`,
 *  `.p2align`, or `.text` line opens a new chunk). Liveness cannot flow
 *  across a `ret`, so per-chunk analysis is exact. */
export function function_chunk_start(lines: string[], idx: number): number {
	// Backward form of the forward rule: the start is the LAST non-blank
	// line before idx whose previous non-blank line is a boundary marker.
	// Walking down from idx touches only the chunk instead of the whole
	// prefix (callers query per candidate, so the forward scan was
	// quadratic on large programs).
	let later = -1;
	for (let j = idx - 1; j >= 0; j--) {
		const t = lines[j].trim();
		if (!t) continue;
		if (
			later >= 0 &&
			((t === "ret" && !is_panic_stub(lines[later].trim())) ||
				t.startsWith(".data") ||
				t.startsWith(".p2align") ||
				t.startsWith(".text"))
		) {
			return later;
		}
		later = j;
	}
	return 0;
}

/** Every function chunk's [start, end) line range, covering all lines —
 *  the function_chunk_start boundary rule applied in one forward scan. */
export function function_chunk_bounds(lines: string[]): [number, number][] {
	const out: [number, number][] = [];
	let start = 0;
	let prev = "";
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (!t) continue;
		if (
			i > start &&
			((prev === "ret" && !is_panic_stub(t)) ||
				prev.startsWith(".data") ||
				prev.startsWith(".p2align") ||
				prev.startsWith(".text"))
		) {
			out.push([start, i]);
			start = i;
		}
		prev = t;
	}
	out.push([start, lines.length]);
	return out;
}

const JUMP_RE = /^(?:b|b\.\w+|cbn?z|tbn?z)\s(?:.*,)?\s*([A-Za-z_.$][\w.$]*)$/;

/** function_chunk_bounds, with whether each chunk is only entered at its top.
 *  A function with several `ret`s is several chunks, and one may jump into the
 *  middle of another: following values forwards would miss that way in. */
export function closed_chunk_bounds(lines: string[]): [number, number, boolean][] {
	const bounds = function_chunk_bounds(lines);
	const home = new Map<string, number>();
	bounds.forEach(([start, end], c) => {
		for (let i = start; i < end; i++) {
			const label = /^([A-Za-z_.$][\w.$]*):/.exec(lines[i].trim());
			if (label) home.set(label[1], c);
		}
	});
	const open = new Set<number>();
	bounds.forEach(([start, end], c) => {
		for (let i = start; i < end; i++) {
			const target = JUMP_RE.exec(lines[i].replace(/\/\/.*/, "").trim());
			const at = target ? home.get(target[1]) : undefined;
			if (at !== undefined && at !== c) open.add(at);
		}
	});
	return bounds.map(([start, end], c) => [start, end, !open.has(c)]);
}

/** Analyze ONLY the function chunk containing `line_idx` — the same
 *  blocks/edges/liveness as a whole-text analysis restricted to that
 *  function (control flow cannot cross a `ret`), at a fraction of the
 *  cost on multi-function program text. `offset` maps chunk-relative
 *  line indexes back to whole-text indexes. */
/** The last text analyze_function_at split: passes query it per candidate
 *  on the same (unchanged) program text, which re-split it every call. */
let split_cache_code: string | null = null;
let split_cache_lines: string[] = [];

export function analyze_function_at(
	code: string,
	line_idx: number,
): { a: Analysis; offset: number } | null {
	if (code !== split_cache_code) {
		split_cache_code = code;
		split_cache_lines = split_lines(code);
	}
	return analyze_function_at_lines(split_cache_lines, line_idx);
}

/** analyze_function_at over already-split program lines (read only). */
export function analyze_function_at_lines(
	lines: string[],
	line_idx: number,
): { a: Analysis; offset: number } | null {
	const start = function_chunk_start(lines, line_idx);
	let end = lines.length;
	let prev = "";
	for (let i = start; i < lines.length; i++) {
		const t = lines[i].trim();
		if (!t) continue;
		if (
			i > start &&
			((prev === "ret" && !is_panic_stub(t)) ||
				prev.startsWith(".data") ||
				prev.startsWith(".p2align") ||
				prev.startsWith(".text"))
		) {
			end = i;
			break;
		}
		prev = t;
	}
	const a = analyze(lines.slice(start, end).join("\n"));
	if (!a) return null;
	return { a, offset: start };
}

/** One full analysis pass over the text; null = abort (the text contains
 *  something the CFG does not model — the caller returns it unchanged). */
function analyze(code: string): Analysis | null {
	const lines = split_lines(code);
	const n = lines.length;
	const parsed: (AsmInstruction | null)[] = Array.from({ length: n }, () => null);
	const kind: ("label" | "instr" | "skip")[] = Array.from({ length: n }, () => "skip" as const);
	const labels = new Map<string, number[]>();
	const unknown = new Set<number>();
	const raw_jumps: { from: number; token: string; cond: boolean }[] = [];

	for (let i = 0; i < n; i++) {
		const t = lines[i].trim();
		const lm = LABEL_LINE_RE.exec(t);
		if (lm) {
			kind[i] = "label";
			const ps = labels.get(lm[1]);
			if (ps) ps.push(i);
			else labels.set(lm[1], [i]);
			continue;
		}
		if (!t || t.startsWith("//") || t.startsWith(".") || is_alias_line(t)) {
			kind[i] = "skip";
			continue;
		}
		const instr = parse_asm_instruction_shared(lines[i], i + 1);
		if (!instr) {
			kind[i] = "instr";
			unknown.add(i);
			continue;
		}
		kind[i] = "instr";
		parsed[i] = instr;
		if (instr.op === "br") return null;
		if (is_branch_op(instr.op)) {
			const target = instr.operands.find((o) => o.kind === "label");
			if (!target || target.kind !== "label") return null;
			if (is_tail_jump(instr)) continue;
			raw_jumps.push({ from: i, token: (target as { name: string }).name, cond: instr.op !== "b" });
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

	const jumps: { from: number; target: number; cond: boolean }[] = [];
	for (const rj of raw_jumps) {
		const pos = resolve_target(rj.token, rj.from);
		if (pos === null) return null;
		jumps.push({ from: rj.from, target: pos, cond: rj.cond });
	}

	// Blocks: start at labels (or the first instruction after control
	// flow), end at branch/ret.
	const blocks: Block[] = [];
	const line_block: number[] = Array.from({ length: n }, () => -1);
	const label_block = new Map<number, number>();
	let cur: Block | null = null;
	let pending_labels: number[] = [];
	for (let i = 0; i < n; i++) {
		if (kind[i] === "label") {
			pending_labels.push(i);
			cur = null;
			continue;
		}
		if (kind[i] !== "instr") continue;
		const instr = parsed[i];
		const term = instr !== null && (is_branch_op(instr.op) || instr.op === "ret");
		if (!cur) {
			const start = pending_labels.length > 0 ? pending_labels[0] : i;
			// Fall-through edge: the previous block ended at a
			// non-terminator (this block opened on a label boundary).
			if (blocks.length > 0) {
				const prev = blocks[blocks.length - 1];
				const pe = parsed[prev.end];
				const prev_term = pe ? is_branch_op(pe.op) || pe.op === "ret" : false;
				if (!prev_term) prev.succ.push(blocks.length);
			}
			cur = { start, end: i, succ: [] };
			blocks.push(cur);
			for (const pl of pending_labels) {
				label_block.set(pl, blocks.length - 1);
				line_block[pl] = blocks.length - 1;
			}
			pending_labels = [];
		}
		cur.end = i;
		line_block[i] = blocks.length - 1;
		if (term) cur = null;
	}

	for (const blk of blocks) {
		const end_instr = parsed[blk.end];
		if (!end_instr) continue;
		if (end_instr.op === "ret") continue;
		if (!is_branch_op(end_instr.op)) continue;
		if (is_tail_jump(end_instr)) {
			// A tail call leaves the function; a conditional one falls through.
			if (end_instr.op !== "b") {
				if (line_block[blk.end] + 1 >= blocks.length) return null;
				blk.succ.push(line_block[blk.end] + 1);
			}
			continue;
		}
		if (end_instr.op === "b") {
			const target = end_instr.operands.find((o) => o.kind === "label");
			const pos = resolve_target((target as { name: string }).name, blk.end);
			const tb = pos === null ? undefined : label_block.get(pos);
			if (tb === undefined) return null;
			blk.succ.push(tb);
		} else {
			const target = end_instr.operands.find((o) => o.kind === "label");
			const pos = resolve_target((target as { name: string }).name, blk.end);
			const tb = pos === null ? undefined : label_block.get(pos);
			if (tb === undefined) return null;
			blk.succ.push(tb);
			if (line_block[blk.end] + 1 >= blocks.length) return null;
			blk.succ.push(line_block[blk.end] + 1);
		}
	}

	// Validated cycles: [head label … unconditional back-edge], no inner
	// label of either spelling, no bl/blr/br/svc/ret, header provenance
	// from inside.
	const cycles: { head: number; end: number }[] = [];
	// Jumps by target line (the same lists, in the same order, the scans
	// over every jump visited).
	const into = new Map<number, { from: number; target: number; cond: boolean }[]>();
	for (const j of jumps) {
		const list = into.get(j.target);
		if (list) list.push(j);
		else into.set(j.target, [j]);
	}
	for (const [, ps] of labels) {
		for (const head of ps) {
			for (const j of into.get(head) ?? []) {
				if (j.cond || j.from <= head) continue;
				const end = j.from;
				let ok = true;
				for (let k = head + 1; k < end && ok; k++) {
					if (kind[k] === "label") {
						// Fall-through markers (`.while_update_N:`) ride inside
						// the cycle. A label that jumps TARGET stays inside only
						// when every such jump comes from the cycle itself (the
						// join of a guarded `if` or an inner loop): the region is
						// then a natural loop, and the exact CFG liveness prices
						// its branches. A jump in from outside breaks it.
						if ((into.get(k) ?? []).some((j3) => !(j3.from > head && j3.from <= end))) {
							ok = false;
						}
					} else if (parsed[k]) {
						const op = parsed[k]!.op;
						if (op === "bl" || op === "blr" || op === "br" || op === "svc" || op === "ret") {
							ok = false;
						}
					} else if (unknown.has(k)) {
						ok = false;
					}
				}
				if (ok) {
					for (const j2 of into.get(head) ?? []) {
						if (!(j2.from > head && j2.from <= end)) {
							ok = false;
							break;
						}
					}
				}
				if (ok) cycles.push({ head, end });
			}
		}
	}

	// Backward liveness fixpoint (mask-based — asm_liveness.ts).
	const unread = unread_at_return(lines);
	const live_in = compute_live_in({ blocks, parsed, kind }, undefined, unread);

	return { lines, parsed, kind, blocks, line_block, live_in, unread, cycles };
}

/** Loop-invariant frame addresses: in a validated cycle (no calls, header
 *  entered only by fall-through or its own back-edges), a register whose
 *  every in-cycle write is the same `add xR, x29, #K` and which is not live
 *  into the header holds that address on every path through the body. One
 *  copy moves to the preheader (just above the header label) and the
 *  in-cycle copies go — fannkuch's flip loop recomputed its stack array's
 *  base before each access. Returns the number of cycles changed. */
function hoist_cycle_frame_addresses(a: Analysis, out: string[]): number {
	let changed = 0;
	for (const { head, end } of a.cycles) {
		const head_live = a.live_in[a.line_block[head]];
		const defs = new Map<string, { text: string; lines: number[]; ok: boolean }>();
		for (let i = head + 1; i <= end; i++) {
			const instr = a.parsed[i];
			if (!instr) continue;
			const t = out[i].trim();
			const fm = FRAME_ADD_RE.exec(t);
			if (fm) {
				const d = defs.get(fm[1]);
				if (!d) defs.set(fm[1], { text: t, lines: [i], ok: true });
				else if (d.text !== t) d.ok = false;
				else d.lines.push(i);
				continue;
			}
			for (const [reg, d] of defs) {
				if (writes_reg(instr, reg)) d.ok = false;
			}
			// A write before the first frame add of a register also counts.
			for (const r of exact_defs(instr)) {
				const x = `x${r.slice(1)}`;
				if (!defs.has(x)) defs.set(x, { text: "", lines: [], ok: false });
			}
		}
		const hoisted: string[] = [];
		for (const [reg, d] of defs) {
			if (!d.ok || d.lines.length === 0 || reg === "x29" || reg === "x30") continue;
			if (xw_live(head_live, reg)) continue;
			for (const i of d.lines) out[i] = "";
			hoisted.push(d.text);
		}
		if (hoisted.length > 0) {
			out[head] = `${join_lines(hoisted)}\n${out[head]}`;
			changed++;
		}
	}
	return changed;
}

export function eliminate_dead_cycle_moves(code: string): string {
	return join_lines(eliminate_dead_cycle_moves_lines(split_lines(code)));
}

/** eliminate_dead_cycle_moves over lines: returns `input` itself when nothing changed. */
const cycle_memo = new_chunk_memo();

export function eliminate_dead_cycle_moves_lines(input: string[]): string[] {
	if (!cycle_dead_moves_on) return input;
	// Function chunks, split ONCE. Control flow cannot cross a `ret`, so
	// each chunk is analyzed and iterated to its own fixpoint independently
	// — the old driver re-analyzed the ENTIRE program per round (whole-text
	// split + parse + CFG + liveness × up to 4 rounds) even when only one
	// function still had candidates.
	const lines = input.slice();
	const starts: number[] = [0];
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
				starts.push(i);
			}
			prev = t;
		}
	}
	let any_change = false;
	const chunks: string[] = [];
	const memo = chunk_memo(cycle_memo);
	for (let c = 0; c < starts.length; c++) {
		const start = starts[c];
		const end = c + 1 < starts.length ? starts[c + 1] : lines.length;
		let chunk_text = lines.slice(start, end).join("\n");
		// The pass runs several times per build; a function no pass touched
		// since its last run gets the same answer (memo.ts).
		const key = (function_dead_moves_on ? "1" : "0") + chunk_text;
		if (memo.has(key)) {
			const hit = memo.get(key) ?? null;
			if (hit === null) {
				if (start === end) chunks.push("");
				else for (let k = start; k < end; k++) chunks.push(lines[k]);
			} else {
				for (const l of hit.split("\n")) chunks.push(l);
				any_change = true;
			}
			continue;
		}
		let chunk_changed = false;
		/** Whether the last round found nothing to do (not the round cap). */
		let converged = false;
		for (let round = 0; round < 8; round++) {
			const a = analyze(chunk_text);
			if (!a) {
				converged = true;
				break;
			}
			const in_cycle: boolean[] = Array.from({ length: a.lines.length }, () => false);
			for (const { head, end: cyc_end } of a.cycles) {
				for (let i = head + 1; i < cyc_end; i++) in_cycle[i] = true;
			}
			const out = a.lines.slice();
			// Folds first; when any fired, re-analyze before pricing
			// deletions (the liveness above predates the rewrites).
			if (
				fold_cycle_lines(out, in_cycle, live_after_lines(a)) > 0 ||
				hoist_cycle_frame_addresses(a, out) > 0
			) {
				chunk_text = join_lines(out);
				chunk_changed = true;
				continue;
			}
			let deleted = 0;
			const live: RegMask = new Uint32Array(MASK_WORDS);
			for (let bi = 0; bi < a.blocks.length; bi++) {
				const blk = a.blocks[bi];
				live[0] = 0;
				live[1] = 0;
				live[2] = 0;
				for (const s of blk.succ) {
					const li = a.live_in[s];
					live[0] |= li[0];
					live[1] |= li[1];
					live[2] |= li[2];
				}
				for (let i = blk.end; i >= blk.start; i--) {
					if (a.kind[i] !== "instr") continue;
					const instr = a.parsed[i];
					if (!instr) {
						mask_or(live, ALL_MASK);
						continue;
					}
					if (in_cycle[i] || function_dead_moves_on) {
						const dst = mov_dest(instr) ?? (function_dead_moves_on ? pure_def_dest(instr) : null);
						// The w-sibling shares the def's fate: a `str w2` below
						// consumes the x2 def's low half, so the mov is only
						// dead when NEITHER view is read (the buffer_uint32
						// receipt).
						if (dst !== null && !xw_live(live, dst)) {
							out[i] = "";
							deleted++;
							continue;
						}
					}
					transfer_mask(instr, live, undefined, a.unread);
				}
			}
			if (deleted === 0) {
				converged = true;
				break;
			}
			chunk_text = join_lines(out);
			chunk_changed = true;
		}
		// The hoist inserts lines, so chunks are reassembled by text.
		// (Flat: each chunk's own lines, as the old join + re-split produced.)
		memo.set(key, chunk_changed ? chunk_text : null);
		// Its last round found nothing in the result: a later run that meets
		// the result unchanged leaves it alone.
		if (chunk_changed && converged) {
			memo.set((function_dead_moves_on ? "1" : "0") + chunk_text, null);
		}
		if (chunk_changed) for (const l of chunk_text.split("\n")) chunks.push(l);
		else if (start === end) chunks.push("");
		else for (let k = start; k < end; k++) chunks.push(lines[k]);
		if (chunk_changed) any_change = true;
	}
	return any_change ? chunks : input;
}
