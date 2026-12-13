import { analyze_function_at_lines } from "./asm_cycle_dead_moves.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { exact_defs, live_before, reads_of, xw_live } from "./asm_liveness.ts";
import { find_loops, type Loop } from "./asm_loop_carry.ts";
import { dead_from, flags_probe, LABEL_RE } from "./asm_zero_branch.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Min/max reassociation: in a loop, a chain of integer minimum (or
 * maximum) updates applies its loop-carried candidate last.
 *
 * The edit-distance cell
 *
 *     var best = prev.at(i) + 1
 *     const insertion = curr.at(i - 1) + 1     // last iteration's best
 *     if insertion < best { best = insertion }
 *     const substitution = prev.at(i - 1) + cost
 *     if substitution < best { best = substitution }
 *
 * becomes two selects on `best`, and `insertion` comes from the previous
 * iteration's result. Applied first, both selects sit on the loop-carried
 * chain (add, cmp, csel, cmp, csel per cell). min is associative and
 * commutative, so the substitution update can run first and the carried
 * one last, leaving add, cmp, csel on the chain:
 *
 *     add x0, x16, #1                 sub x0, x15, #1
 *     cmp x0, x23                     add x9, x14, #8
 *     csel x23, x0, x23, lt           ldr x0, [x9, x0, lsl #3]
 *     sub x0, x15, #1           →     add x0, x0, x26
 *     add x9, x14, #8                 cmp x0, x23
 *     ldr x0, [x9, x0, lsl #3]        csel x23, x0, x23, lt
 *     add x0, x0, x26                 add x0, x16, #1
 *     cmp x0, x23                     cmp x0, x23
 *     csel x23, x0, x23, lt           csel x23, x0, x23, lt
 *
 * Shape: two updates of one register M, each `cmp` + `csel` on x
 * registers that reads as the same operation — signed or unsigned, min or
 * max (`cmp xV, xM; csel xM, xV, xM, lt|le` is a signed minimum; the
 * operand order, the select's arm order and the condition normalize to
 * one of the four). The first update closes block P (from just after the
 * last earlier instruction naming M), the second closes block Q (every
 * instruction after the first select). The pass swaps them: Q, then P.
 *
 * Soundness (the swap computes the same state):
 * - P and Q contain only allowlisted pure register arithmetic, loads
 *   without writeback, and the two cmp/csel pairs: no store, call, branch,
 *   directive, label anything jumps to, or other flag reader or setter
 *   (an unreferenced label moves along harmlessly). Loads read the same
 *   memory in either order because nothing in between writes it.
 * - M is named only by the two cmp/csel pairs, so P's candidate and Q's
 *   candidate are computed from the same values in either order, and
 *   min(min(m, a), b) == min(min(m, b), a) for integers (exact, with no
 *   overflow involved; lt vs le picks the same value).
 * - No register Q reads before writing is written by P, and no register P
 *   reads before writing is written by Q (x/w views count as one), so each
 *   block sees the inputs it saw before.
 * - A register both blocks write ends with P's value instead of Q's, so it
 *   must be dead after the second select (exact CFG liveness), and the
 *   flags must be dead there too (the zero-branch forward walk).
 * - Floating point is never touched (only x-register csel): NaN and -0.0
 *   make float min order-dependent.
 *
 * Profitability: only inside a rotated straight-line loop (asm_loop_carry's
 * finder), and only when P's candidate depends on a register the loop
 * carries from M's result (taint from the second select forward to the
 * back-edge, then from the header to the blocks) while Q's does not.
 * Chains of three or more updates bubble the carried one to the end.
 *
 * Kill-switch: `set_minmax_reassoc_enabled(false)`.
 */

let minmax_reassoc_on = true;

export function minmax_reassoc_enabled(): boolean {
	return minmax_reassoc_on;
}

export function set_minmax_reassoc_enabled(enabled: boolean): void {
	minmax_reassoc_on = enabled;
}

/** Instructions P and Q may hold besides the two cmp/csel pairs. */
const PURE_OPS = new Set([
	"add",
	"sub",
	"mov",
	"movz",
	"movn",
	"movk",
	"orr",
	"and",
	"eor",
	"lsl",
	"lsr",
	"asr",
	"mul",
	"madd",
	"msub",
	"umulh",
	"smulh",
	"udiv",
	"sdiv",
	"neg",
	"mvn",
	"sxtw",
	"uxtw",
	"sxtb",
	"uxtb",
	"sxth",
	"uxth",
	"ubfx",
	"sbfx",
	"adr",
	"adrp",
	"ldr",
	"ldrb",
	"ldrh",
	"ldrsw",
	"ldrsb",
	"ldrsh",
	"ldur",
	"ldurb",
	"ldurh",
]);

const GPR_RE = /^(?:[xw](?:\d+|zr)|sp)$/;
const LABEL_LINE_RE = /^([A-Za-z_.$][\w.$]*|\d+):$/;

const INVERSE: Record<string, string> = {
	hs: "lo",
	lo: "hs",
	cs: "cc",
	cc: "cs",
	hi: "ls",
	ls: "hi",
	ge: "lt",
	lt: "ge",
	gt: "le",
	le: "gt",
};

/** The operation `cmp X, Y` + `cond` selects V for, read as `V cond' M`. */
const KIND_OF_V_FIRST: Record<string, string> = {
	lt: "smin",
	le: "smin",
	gt: "smax",
	ge: "smax",
	lo: "umin",
	cc: "umin",
	ls: "umin",
	hi: "umax",
	hs: "umax",
	cs: "umax",
};
const KIND_OF_M_FIRST: Record<string, string> = {
	gt: "smin",
	ge: "smin",
	lt: "smax",
	le: "smax",
	hi: "umin",
	hs: "umin",
	cs: "umin",
	lo: "umax",
	cc: "umax",
	ls: "umax",
};

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

function xname(r: string): string {
	return r === "sp" || r.endsWith("zr") ? r : `x${r.slice(1)}`;
}

interface Update {
	/** Body positions of the cmp and the csel (adjacent). */
	cmp: number;
	csel: number;
	m: string;
	v: string;
	kind: string;
}

/** The min/max update a `cmp` + `csel` pair performs, or null. */
export function read_update(
	cmp: AsmInstruction,
	csel: AsmInstruction,
): Omit<Update, "cmp" | "csel"> | null {
	if (cmp.op !== "cmp" || csel.op !== "csel") return null;
	const [x, y] = cmp.operands;
	const [d, t, f, c] = csel.operands;
	if (cmp.operands.length !== 2 || csel.operands.length !== 4) return null;
	if (x?.kind !== "reg" || y?.kind !== "reg" || d?.kind !== "reg") return null;
	if (t?.kind !== "reg" || f?.kind !== "reg" || c?.kind !== "cond") return null;
	const m = d.name;
	if (!/^x\d+$/.test(m)) return null;
	let v: string;
	let cond: string | undefined = c.code;
	if (f.name === m && t.name !== m) v = t.name;
	else if (t.name === m && f.name !== m) {
		v = f.name;
		cond = INVERSE[cond];
	} else return null;
	if (!cond || !/^x\d+$/.test(v)) return null;
	let kind: string | undefined;
	if (x.name === v && y.name === m) kind = KIND_OF_V_FIRST[cond];
	else if (x.name === m && y.name === v) kind = KIND_OF_M_FIRST[cond];
	if (!kind) return null;
	return { m, v, kind };
}

interface Ins {
	line: number;
	instr: AsmInstruction;
	defs: string[];
	reads: string[];
}

/** Body instructions, or null when one does not parse. */
function body_of(lines: string[], loop: Loop): Ins[] | null {
	const out: Ins[] = [];
	for (const k of loop.body) {
		const instr = parse_asm_instruction_shared(lines[k], k + 1);
		if (!instr) return null;
		out.push({
			line: k,
			instr,
			defs: exact_defs(instr).map(xname),
			reads: reads_of(instr).map(xname),
		});
	}
	return out;
}

/** Whether P and Q's other instructions are ones the swap understands. */
function plain(ins: Ins): boolean {
	const i = ins.instr;
	if (!PURE_OPS.has(i.op) || i.setsFlags || i.readsFlags) return false;
	if (ins.defs.includes("sp")) return false;
	for (const o of i.operands) {
		if (o.kind === "reg" && !GPR_RE.test(o.name)) return false;
		if (o.kind === "mem") {
			if (o.writeback || !GPR_RE.test(o.base)) return false;
			if (o.offset?.kind === "reg" && !GPR_RE.test(o.offset.name)) return false;
		}
		if (o.kind === "cond") return false;
	}
	return true;
}

/** Registers a block reads before writing them, and every register it
 *  writes (x names). */
function block_effects(
	body: Ins[],
	from: number,
	to: number,
): { up: Set<string>; defs: Set<string> } {
	const up = new Set<string>();
	const defs = new Set<string>();
	for (let k = from; k <= to; k++) {
		for (const r of body[k].reads) if (!defs.has(r)) up.add(r);
		for (const d of body[k].defs) defs.add(d);
	}
	return { up, defs };
}

/** Propagate taint through body[from..to] (inclusive). */
function propagate(body: Ins[], from: number, to: number, tainted: Set<string>): void {
	for (let k = from; k <= to; k++) {
		const hot = body[k].reads.some((r) => tainted.has(r));
		for (const d of body[k].defs) {
			if (hot) tainted.add(d);
			else tainted.delete(d);
		}
	}
}

interface Labels {
	/** Every name a non-label line mentions (a label not in it is never
	 *  jumped to). */
	refs: Set<string>;
	/** Label name → its line, for names defined once. */
	labels: Map<string, number>;
}

function labels_of(lines: string[]): Labels {
	const refs = new Set<string>();
	const labels = new Map<string, number>();
	const twice = new Set<string>();
	for (let i = 0; i < lines.length; i++) {
		const t = code(lines[i]);
		if (t === "") continue;
		const lm = LABEL_RE.exec(t);
		if (lm) {
			if (labels.has(lm[1])) twice.add(lm[1]);
			labels.set(lm[1], i);
			continue;
		}
		if (LABEL_LINE_RE.test(t)) continue;
		for (const m of t.matchAll(/[A-Za-z_.$][\w.$]*/g)) refs.add(m[0]);
	}
	for (const name of twice) labels.delete(name);
	return { refs, labels };
}

interface Swap {
	/** First line of P, P's csel line, Q's csel line. */
	start: number;
	mid: number;
	end: number;
}

/** The first profitable, sound swap in the loop's body, or null. */
function plan_swap(lines: string[], loop: Loop, ctx: Labels): Swap | null {
	const body = body_of(lines, loop);
	if (!body) return null;
	// Every update in the body, then pairs of consecutive updates of one M.
	const updates: Update[] = [];
	for (let k = 0; k + 1 < body.length; k++) {
		const u = read_update(body[k].instr, body[k + 1].instr);
		if (u) updates.push({ ...u, cmp: k, csel: k + 1 });
	}
	for (let ui = 0; ui + 1 < updates.length; ui++) {
		const a = updates[ui];
		const b = updates[ui + 1];
		if (a.m !== b.m || a.kind !== b.kind || a.csel >= b.cmp) continue;
		const m = a.m;
		// Q: after a's csel through b's csel. Only b's pair names M or flags.
		let ok = true;
		for (let k = a.csel + 1; k < b.cmp; k++) {
			const ins = body[k];
			if (!plain(ins) || ins.reads.includes(m) || ins.defs.includes(m)) ok = false;
		}
		if (!ok) continue;
		// No directive or jumped-to label among the moved lines (a label
		// nothing names, like branch_cinc's join labels, may move along).
		const span_ok = (from: number, to: number): boolean => {
			for (let l = body[from].line; l <= body[to].line; l++) {
				const t = code(lines[l]);
				const lm = LABEL_LINE_RE.exec(t);
				if (lm ? ctx.refs.has(lm[1]) : t.startsWith(".")) return false;
			}
			return true;
		};
		if (!span_ok(a.csel, b.csel)) continue;
		// P: from just after the last earlier instruction naming M, smallest
		// first; every candidate start must hold plain instructions.
		let floor = 0;
		for (let k = a.cmp - 1; k >= 0; k--) {
			if (body[k].reads.includes(m) || body[k].defs.includes(m)) {
				floor = k + 1;
				break;
			}
		}
		const q = block_effects(body, a.csel + 1, b.csel);
		q.up.delete(m);
		q.defs.delete(m);
		for (let s = a.cmp; s >= floor; s--) {
			if (s < a.cmp && !plain(body[s])) break;
			if (!span_ok(s, a.csel)) break;
			const p = block_effects(body, s, a.csel);
			p.up.delete(m);
			p.defs.delete(m);
			if ([...q.up].some((r) => p.defs.has(r))) continue;
			if ([...p.up].some((r) => q.defs.has(r))) continue;
			const both = [...p.defs].filter((r) => q.defs.has(r));
			if (!profitable(body, s, a, b)) break;
			if (!dead_from(lines, ctx.labels, body[b.csel].line + 1, flags_probe, 0)) break;
			if (both.length > 0) {
				const fa = analyze_function_at_lines(lines, body[b.csel].line);
				if (!fa) break;
				const f = body[b.csel].line - fa.offset;
				if (fa.a.line_block[f] === undefined || fa.a.line_block[f] < 0) break;
				const live = live_before(fa.a, fa.a.live_in, f);
				if (both.some((r) => r === "sp" || r.endsWith("zr") || xw_live(live, r))) continue;
			}
			return { start: body[s].line, mid: body[a.csel].line, end: body[b.csel].line };
		}
	}
	return null;
}

/** Whether a's candidate depends on M's loop-carried result and b's not. */
function profitable(body: Ins[], s: number, a: Update, b: Update): boolean {
	// Registers holding M's final value (or something computed from it) at
	// the back-edge.
	const carried = new Set<string>([a.m]);
	propagate(body, b.csel + 1, body.length - 1, carried);
	const at_p = new Set(carried);
	propagate(body, 0, s - 1, at_p);
	const ta = new Set(at_p);
	propagate(body, s, a.cmp - 1, ta);
	if (!ta.has(a.v)) return false;
	const tb = new Set(at_p);
	propagate(body, a.csel + 1, b.cmp - 1, tb);
	return !tb.has(b.v);
}

/** minmax_reassoc over lines: returns `input` itself when nothing changed. */
export function minmax_reassoc_lines(input: string[]): string[] {
	if (!minmax_reassoc_on) return input;
	let count = 0;
	for (const line of input) {
		if (line.includes("csel x") && ++count >= 2) break;
	}
	if (count < 2) return input;
	let lines = input;
	for (let round = 0; round < 16; round++) {
		let swap: Swap | null = null;
		const ctx = labels_of(lines);
		for (const loop of find_loops(lines)) {
			swap = plan_swap(lines, loop, ctx);
			if (swap) break;
		}
		if (!swap) break;
		const { start, mid, end } = swap;
		lines = [
			...lines.slice(0, start),
			...lines.slice(mid + 1, end + 1),
			...lines.slice(start, mid + 1),
			...lines.slice(end + 1),
		];
	}
	return lines;
}
