import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { type FpModel, fp_model, fp_units_after } from "./asm_fp_dce.ts";
import type { AsmInstruction, Operand } from "./asm_ir.ts";
import { exact_defs, reads_of } from "./asm_liveness.ts";
import { chunk_memo, new_chunk_memo } from "./memo.ts";

/**
 * Float values in straight-line loop bodies stay in registers.
 *
 * Statement-at-a-time emission keeps every float in a frame slot or a
 * pinned register and works on copies in d0 and d1, so a loop that updates
 * a small local array pays a store and a reload for each update, and a
 * running total pays two copies:
 *
 *     ldr d31, [x29, #200]            fsub d31, d31, d1
 *     fsub d0, d31, d1                str d31, [x29, #200]
 *     str d0, [x29, #200]             …
 *     …                          →    fsub d31, d31, d2
 *     ldr d31, [x29, #200]            str d31, [x29, #200]
 *     fsub d0, d31, d2
 *     str d0, [x29, #200]
 *
 * All of it sits on the chain that carries one iteration into the next.
 *
 * A region is a run of scalar-double and general-register instructions
 * inside one basic block of a loop. Every FP definition in it becomes a
 * value; a copy, a round trip through a general register, or a reload of a
 * frame word whose value is known stands for the value itself and goes. The
 * values are then given registers again over the whole region. The arithmetic
 * is untouched: the same operations, on the same operands, in the same order.
 *
 * When a region is the whole body of a loop, a frame word it stores can also
 * stay in its register from the end of one iteration to the first read in the
 * next, with one load ahead of the loop for the first:
 *
 *     loop:                           ldr d16, [x29, #56]
 *       ldr d16, [x29, #56]         loop:
 *       fsub d11, d16, d18      →     fsub d11, d16, d18
 *       …                             …
 *       fadd d29, d16, d1             fadd d16, d16, d1
 *       str d29, [x29, #56]           str d16, [x29, #56]
 *       b.lt loop                     b.lt loop
 *
 * Soundness:
 * - A region ends at a label, branch, call, line the parser doesn't know, any
 *   vector or single-precision operand, any op not listed here, and any write
 *   of x29.
 * - Only `[x29, #k]` words are remembered. A store to overlapping bytes, or
 *   through any other pointer (it may alias a slot whose address was taken),
 *   forgets them. Pushes sit below the frame and touch none.
 * - A frame store goes only when a later store in the region covers the same
 *   word and nothing in between may read it, so memory is right wherever the
 *   region ends.
 * - A copy or reload into a general register goes when the region overwrites
 *   that register before reading it.
 * - A register live after the region (asm_fp_dce.ts's liveness) holds the same
 *   value there as before: assigned to it, or moved at the end. One the region
 *   doesn't name is left alone. Callee-saved registers are used only where the
 *   region already writes them, so the prologue saves them.
 * - When the registers run out, a reload stays a load, and the region is tried
 *   again.
 * - A word is carried round the loop only when the region knows its value at
 *   the end, so every write to it was seen. The store stays, so memory is
 *   right at the loop's exit. The load ahead of the loop is reached only by
 *   falling into it: the closing branch is the only one to its label.
 *
 * Kill-switch: `set_fp_values_enabled(false)`.
 */

let fp_values_on = true;

export function fp_values_enabled(): boolean {
	return fp_values_on;
}

export function set_fp_values_enabled(enabled: boolean): void {
	fp_values_on = enabled;
}

/** One FP result. Times are 2i for line i's reads and 2i + 1 for its writes. */
interface Value {
	def: number;
	end: number;
	/** The register it is in on entry, or the one its definition named. */
	home: number;
	live_in: boolean;
	reg: number;
}

interface Item {
	text: string;
	dsts: Value[];
	srcs: Value[];
	dropped: boolean;
}

/** A read answered from a register instead of memory. */
interface Forward {
	line: number;
	value: Value;
}

const FP_OPS = new Set(
	(
		"fadd fsub fmul fdiv fsqrt fneg fabs fmadd fmsub fnmadd fnmsub fnmul fmax fmin fmaxnm " +
		"fminnm fabd fmov scvtf ucvtf fcsel frintm frintp frintz frintn frinta frintx frinti " +
		"fcvtzs fcvtzu fcmp fcmpe ldr ldur ldp str stur stp"
	).split(" "),
);
const COMPARES = new Set(["fcmp", "fcmpe"]);
const STORES = new Set(["str", "stur", "strb", "strh", "sturb", "sturh", "stp"]);
const LOADS = new Set(
	"ldr ldur ldrb ldrh ldrsb ldrsh ldrsw ldurb ldurh ldursb ldursh ldursw ldp ldpsw".split(" "),
);
const MEMORY_OP_RE = /^(?:st|ld|swp|cas|prfm|dc|dmb|dsb|isb)/;
const CONTROL_RE = /^(?:b|bl|blr|br|b\..*|cbn?z|tbn?z|ret|svc|brk)$/;
const FP_TOKEN_RE = /\b[vqdshb](\d+)\b/;
const D_TOKEN_RE = /\bd(\d+)\b/g;
const OTHER_FP_RE = /\b[vqshb]\d+\b/;
export const FRAME_WORD_RE = /^(ldr|ldur|str|stur) ([dx])(\d+), \[x29(?:, #(\d+))?\]$/;
/** A copy or reload into a general register: gone if nothing reads it. */
const IDLE_RE = /^(?:fmov x\d+, d\d+|ldr x\d+, \[x29(?:, #\d+)?\])$/;
const CALLER_SAVED = [
	16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 7, 6, 5, 4, 3, 2, 1, 0,
];
const FOREVER = Infinity;
/** Attempts per region, each with one more reload left in memory. */
const MAX_TRIES = 256;

export function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

/** Bytes a load or store touches, by its op and first register. */
function access_size(op: string, reg: Operand): number {
	const pair = op === "stp" || op === "ldp" || op === "ldpsw" ? 2 : 1;
	if (/rs?b$/.test(op)) return 1;
	if (/rs?h$/.test(op)) return 2;
	if (op.endsWith("sw")) return 4 * pair;
	const name = reg.kind === "reg" ? reg.name : "";
	return (/^[ws]/.test(name) && name !== "sp" ? 4 : 8) * pair;
}

export function mem_of(p: AsmInstruction): Extract<Operand, { kind: "mem" }> | undefined {
	for (const o of p.operands) if (o.kind === "mem") return o;
	return undefined;
}

export function in_region(p: AsmInstruction | null, t: string): boolean {
	if (!p || CONTROL_RE.test(p.op)) return false;
	if (MEMORY_OP_RE.test(p.op) && !STORES.has(p.op) && !LOADS.has(p.op)) return false;
	if (exact_defs(p).some((d) => d === "x29" || d === "w29")) return false;
	if (mem_of(p)?.base === "x29" && mem_of(p)?.writeback !== undefined) return false;
	if (!FP_TOKEN_RE.test(t)) return true;
	return FP_OPS.has(p.op) && !OTHER_FP_RE.test(t);
}

/** A frame word held in a register from one iteration to the next. */
interface Carried {
	off: number;
	/** Its value on entry, and the one it leaves with. */
	first: Value;
	last: Value;
}

/** A region's new lines, and the loads its loop needs ahead of it. */
interface Rewrite {
	lines: string[];
	before: string[];
}

/**
 * Lines [start, end] of the model rewritten, or null when nothing improves.
 * The words in `carry` are added one at a time, each kept only if it fits
 * beside what is already in registers, so none costs a load elsewhere.
 */
function rewrite_region(
	m: FpModel,
	start: number,
	end: number,
	live: Set<number>,
	carry: number[],
	early: boolean,
): Rewrite | null {
	const kept_loads = new Set<number>();
	let best: Rewrite | null = null;
	for (let tries = 0; tries < MAX_TRIES && !best; tries++) {
		const r = attempt(m, start, end, live, kept_loads, [], early);
		// With nothing to drop yet, there may still be words to carry.
		if (r === null) break;
		if ("lines" in r) best = r;
		else kept_loads.add(r.line);
	}
	if (!best && kept_loads.size > 0) return null;
	const kept: number[] = [];
	for (const off of carry) {
		const r = attempt(m, start, end, live, kept_loads, [...kept, off], early);
		if (r === null || !("lines" in r)) continue;
		best = r;
		kept.push(off);
	}
	return best;
}

/** The frame words a region loads as floats before it stores them, in order. */
function carry_candidates(m: FpModel, start: number, end: number): number[] {
	const loaded = new Set<number>();
	const stored = new Set<number>();
	for (let i = start; i <= end; i++) {
		const word = m.kind[i] === "instr" ? FRAME_WORD_RE.exec(code(m.lines[i])) : null;
		if (!word) continue;
		const off = Number(word[4] ?? 0);
		if (!word[1].startsWith("ld")) stored.add(off);
		else if (!stored.has(off)) loaded.add(off);
	}
	return [...loaded].filter((off) => stored.has(off));
}

function attempt(
	m: FpModel,
	start: number,
	end: number,
	live: Set<number>,
	kept_loads: Set<number>,
	carry: number[],
	early: boolean,
): Rewrite | Forward | null {
	const items: Item[] = [];
	const values: Value[] = [];
	const cur = new Map<number, Value>();
	const written = new Set<number>();
	const slots = new Map<number, Value>();
	/** General register → the value whose bits it holds. */
	const bits = new Map<string, Value>();
	/** Frame word → the item that stored it, while nothing has read it. */
	const unread = new Map<number, Item>();
	/** General register → the copy or reload that set it, while unread. */
	const idle = new Map<string, Item>();
	const forwards: Forward[] = [];
	const entry = new Map<number, Value>();
	for (const off of carry) {
		const v: Value = { def: -1, end: -1, home: -1, live_in: true, reg: -1 };
		entry.set(off, v);
		slots.set(off, v);
	}

	const get = (r: number): Value => {
		let v = cur.get(r);
		if (!v) {
			v = { def: -1, end: -1, home: r, live_in: true, reg: r };
			values.push(v);
			cur.set(r, v);
		}
		return v;
	};
	const set = (r: number, v: Value): void => {
		written.add(r);
		cur.set(r, v);
	};
	const overlapping = <T>(words: Map<number, T>, off: number, size: number): void => {
		for (const k of words.keys()) if (k < off + size && off < k + 8) words.delete(k);
	};

	for (let i = start; i <= end; i++) {
		if (m.kind[i] !== "instr") {
			items.push({ text: m.lines[i], dsts: [], srcs: [], dropped: false });
			continue;
		}
		const p = m.parsed[i]!;
		const t = code(m.lines[i]);
		const item: Item = { text: m.lines[i], dsts: [], srcs: [], dropped: false };
		const at = items.length;
		items.push(item);
		// A read answered from an FP register leaves its general one unread.
		const moved = /^(?:fmov d\d+, |str )(x\d+)\b/.exec(t)?.[1];
		const source = moved === undefined ? undefined : idle.get(moved);
		const still_idle = (): void => {
			if (moved !== undefined && source) idle.set(moved, source);
		};
		for (const r of reads_of(p)) if (/^[xw]\d/.test(r)) idle.delete(`x${r.slice(1)}`);
		for (const d of exact_defs(p)) {
			if (!/^[xw]\d/.test(d)) continue;
			const before = idle.get(`x${d.slice(1)}`);
			if (before) before.dropped = true;
			idle.delete(`x${d.slice(1)}`);
		}
		if (IDLE_RE.test(t)) idle.set(t.slice(t.indexOf(" ") + 1, t.indexOf(",")), item);
		const define = (r: number): Value => {
			const v: Value = { def: 2 * at + 1, end: 2 * at + 1, home: r, live_in: false, reg: -1 };
			values.push(v);
			set(r, v);
			item.dsts.push(v);
			return v;
		};

		const copy = /^fmov d(\d+), ([dx])(\d+)$/.exec(t);
		if (copy) {
			const from = copy[2] === "d" ? get(Number(copy[3])) : bits.get(`x${copy[3]}`);
			if (from && !kept_loads.has(i)) {
				if (copy[2] === "x") {
					forwards.push({ line: i, value: from });
					still_idle();
				}
				set(Number(copy[1]), from);
				item.dropped = true;
				continue;
			}
		}

		const word = FRAME_WORD_RE.exec(t);
		if (word) {
			const off = Number(word[4] ?? 0);
			const known = slots.get(off);
			if (word[1].startsWith("ld")) {
				if (word[2] === "d") {
					const r = Number(word[3]);
					if (known && !kept_loads.has(i)) {
						forwards.push({ line: i, value: known });
						set(r, known);
						item.dropped = true;
						continue;
					}
					slots.set(off, define(r));
				} else if (known) bits.set(`x${word[3]}`, known);
				else bits.delete(`x${word[3]}`);
				overlapping(unread, off, 8);
				continue;
			}
			let v = word[2] === "d" ? get(Number(word[3])) : bits.get(`x${word[3]}`);
			if (word[2] === "x" && v) {
				if (kept_loads.has(i)) v = undefined;
				else {
					forwards.push({ line: i, value: v });
					still_idle();
					item.text = item.text.replace(/\bx\d+\b/, "d0");
				}
			}
			const earlier = unread.get(off);
			if (earlier) earlier.dropped = true;
			overlapping(slots, off, 8);
			unread.set(off, item);
			if (v) {
				item.srcs.push(v);
				slots.set(off, v);
			}
			continue;
		}

		const mem = mem_of(p);
		if (mem) {
			const push_or_pop = mem.base === "sp" && mem.writeback !== undefined;
			const frame =
				mem.base === "x29" && (mem.offset === undefined || mem.offset.kind === "imm")
					? Number(mem.offset?.kind === "imm" ? mem.offset.value : 0)
					: null;
			const size = access_size(p.op, p.operands[0]);
			if (STORES.has(p.op)) {
				if (frame !== null) overlapping(slots, frame, size);
				else if (!push_or_pop) slots.clear();
			} else if (frame !== null) overlapping(unread, frame, size);
			else if (!push_or_pop) unread.clear();
		}
		const names = [...t.matchAll(D_TOKEN_RE)].map((x) => Number(x[1]));
		const first = p.operands[0];
		const writes_d = first?.kind === "reg" && /^d\d+$/.test(first.name);
		const count = STORES.has(p.op) || COMPARES.has(p.op) || !writes_d ? 0 : p.op === "ldp" ? 2 : 1;
		for (const r of names.slice(count)) item.srcs.push(get(r));
		for (const r of names.slice(0, count)) define(r);
		for (const d of exact_defs(p)) if (/^[xw]/.test(d)) bits.delete(`x${d.slice(1)}`);
		const out = /^fmov (x\d+), d(\d+)$/.exec(t);
		if (out) bits.set(out[1], item.srcs[0]);
	}

	const dropped = items.filter((x) => x.dropped).length;
	if (dropped === 0) return null;

	for (let k = 0; k < items.length; k++) {
		if (items[k].dropped) continue;
		for (const v of items[k].srcs) v.end = Math.max(v.end, 2 * k);
	}
	const carried: Carried[] = [];
	for (const [off, first] of entry) {
		const last = slots.get(off);
		if (!last || last.live_in || first.end < 0 || carried.some((c) => c.last === last)) {
			return null;
		}
		carried.push({ off, first, last });
	}
	const busy: Value[][] = Array.from({ length: 32 }, () => []);
	const fits = (v: Value, r: number): boolean =>
		busy[r].every((o) => o.def > v.end || v.def > o.end);
	const place = (v: Value, r: number): void => {
		v.reg = r;
		busy[r].push(v);
	};
	for (const r of live) {
		const v = cur.get(r);
		if (!v) {
			busy[r].push({ def: -1, end: FOREVER, home: r, live_in: true, reg: r });
			continue;
		}
		// Writing the entry value back also cleared the register's upper half.
		if (v.live_in && v.home === r && written.has(r)) return null;
		v.end = FOREVER;
	}
	for (const v of values) if (v.live_in) busy[v.home].push(v);
	for (const r of live) {
		const v = cur.get(r);
		if (v && v.reg < 0 && fits(v, r)) place(v, r);
	}
	/** Whether a reload's value was itself loaded, not computed here. */
	const settled = (f: Forward): boolean =>
		f.value.def < 0 || code(items[(f.value.def - 1) / 2].text).startsWith("ld");
	const usable = [
		...CALLER_SAVED.filter((r) => !early || r >= 16 || written.has(r)),
		...[...written].filter((r) => r >= 8 && r < 16),
	];
	// A carried word's two values share a register, one no other value has to
	// be moved into at the end.
	for (const { first, last } of carried) {
		if (first.end >= last.def) return null;
		last.end = FOREVER;
		const r = (last.reg >= 0 ? [last.reg] : [last.home, ...usable]).find(
			(x) =>
				usable.includes(x) &&
				(!live.has(x) || cur.get(x) === last) &&
				fits(first, x) &&
				(last.reg === x || fits(last, x)),
		);
		if (r === undefined) return null;
		place(first, r);
		if (last.reg < 0) place(last, r);
	}
	for (const v of values) {
		if (v.reg >= 0) continue;
		const r = [v.home, ...usable].find((x) => usable.includes(x) && fits(v, x));
		if (r !== undefined) {
			place(v, r);
			continue;
		}
		// Out of registers here: give back the reload whose value is wanted
		// again last, of those held across this definition. One that came from
		// memory goes before one just computed: its load can start early, where
		// a reload of the other would wait for the store.
		let last: Forward | null = null;
		for (const f of forwards) {
			const time = 2 * (f.line - start);
			if (f.value.def > v.def || time <= v.def) continue;
			if (last && (settled(last) !== settled(f) ? settled(last) : last.line >= f.line)) continue;
			let waiting = true;
			for (let k = (v.def + 1) >> 1; k < f.line - start && waiting; k++) {
				waiting = items[k].dropped || !items[k].srcs.includes(f.value);
			}
			for (const g of forwards) {
				if (g.value === f.value && g.line < f.line && 2 * (g.line - start) > v.def) waiting = false;
			}
			if (waiting) last = f;
		}
		return last;
	}

	const moves: [number, number][] = [];
	for (const r of live) {
		const v = cur.get(r);
		if (v && v.reg !== r) moves.push([r, v.reg]);
	}
	if (moves.length >= dropped) return null;
	const out: string[] = [];
	for (const item of items) {
		if (item.dropped) continue;
		const regs = [...item.dsts, ...item.srcs];
		let n = 0;
		out.push(
			regs.length === 0
				? item.text
				: code(item.text).replace(D_TOKEN_RE, () => `d${regs[n++].reg}`),
		);
	}
	// Each move waits until no other one still reads its destination.
	while (moves.length > 0) {
		const k = moves.findIndex(([to]) => !moves.some(([, from]) => from === to));
		if (k < 0) return null;
		out.push(`fmov d${moves[k][0]}, d${moves[k][1]}`);
		moves.splice(k, 1);
	}
	const before = carried.map((c) => `ldr d${c.first.reg}, [x29, #${c.off}]`);
	return { lines: out, before };
}

/** The [start, end] line ranges a backward branch closes. */
export function loop_ranges(m: FpModel): [number, number][] {
	const labels = new Map<string, number>();
	const out: [number, number][] = [];
	for (let i = 0; i < m.lines.length; i++) {
		const t = code(m.lines[i]);
		if (m.kind[i] === "label") labels.set(t.slice(0, -1), i);
		else if (m.kind[i] === "instr" && /^(?:b|cb|tb)/.test(t)) {
			const at = labels.get(t.slice(Math.max(t.lastIndexOf(" "), t.lastIndexOf(",")) + 1).trim());
			if (at !== undefined) out.push([at, i]);
		}
	}
	return out;
}

/**
 * The label of the loop whose body is lines [start, end], when nothing but
 * the branch that closes it jumps there; or null. Unused labels and the
 * counter's arithmetic (no memory, no FP register) may sit before the branch.
 */
export function whole_loop(
	m: FpModel,
	loops: [number, number][],
	start: number,
	end: number,
): number | null {
	const mentions = (label: number): number => {
		const name = code(m.lines[label]).slice(0, -1);
		return m.lines.filter((l) =>
			code(l)
				.split(/[\s,:]+/)
				.includes(name),
		).length;
	};
	let label = start - 1;
	while (m.kind[label] === "skip") label--;
	const loop = loops.find(([a, b]) => a === label && b > end);
	if (!loop || mentions(label) !== 2) return null;
	for (let i = end + 1; i < loop[1]; i++) {
		if (m.kind[i] === "skip" || (m.kind[i] === "label" && mentions(i) === 1)) continue;
		const p = m.parsed[i];
		const t = code(m.lines[i]);
		if (m.kind[i] !== "instr" || !p || !in_region(p, t)) return null;
		if (mem_of(p) || FP_TOKEN_RE.test(t)) return null;
	}
	return label;
}

function rewrite_chunk(chunk: string, early: boolean): string | null {
	const m = fp_model(chunk);
	if (!m) return null;
	const loops = loop_ranges(m);
	if (loops.length === 0) return null;
	let live_after: ((i: number) => Set<number> | null) | null = null;
	const replaced = new Map<number, { end: number; lines: string[] }>();
	const inserted = new Map<number, string[]>();
	for (const blk of m.blocks) {
		if (!loops.some(([a, b]) => a <= blk.start && blk.end <= b)) continue;
		let start = -1;
		let last = -1;
		const close = (): void => {
			if (start >= 0 && last > start) {
				live_after ??= fp_units_after(m);
				const live = live_after(last);
				if (live) {
					const loop = early ? null : whole_loop(m, loops, start, last);
					const carry = loop === null ? [] : carry_candidates(m, start, last);
					const r = rewrite_region(m, start, last, live, carry, early);
					if (r) {
						replaced.set(start, { end: last, lines: r.lines });
						if (loop !== null && r.before.length > 0) inserted.set(loop, r.before);
					}
				}
			}
			start = -1;
		};
		for (let i = blk.start; i <= blk.end; i++) {
			if (m.kind[i] === "skip") continue;
			if (m.kind[i] === "instr" && in_region(m.parsed[i], code(m.lines[i]))) {
				if (start < 0) start = i;
				last = i;
			} else close();
		}
		close();
	}
	if (replaced.size === 0) return null;
	const out: string[] = [];
	for (let i = 0; i < m.lines.length; i++) {
		for (const l of inserted.get(i) ?? []) out.push(l);
		const r = replaced.get(i);
		if (r) {
			for (const l of r.lines) out.push(l);
			i = r.end;
		} else out.push(m.lines[i]);
	}
	return out.join("\n");
}

const memo = new_chunk_memo();
const early_memo = new_chunk_memo();

/** The first of two runs: clears the copies and round trips for
 *  asm_fp_pairs.ts, but carries nothing between iterations and takes no
 *  argument register the loop doesn't already use. A call after the loop
 *  would seem to read it. */
export function fp_values_early_lines(input: string[]): string[] {
	return run(input, true);
}

/** fp_values over lines: returns `input` itself when nothing changed. */
export function fp_values_lines(input: string[]): string[] {
	return run(input, false);
}

function run(input: string[], early: boolean): string[] {
	if (!fp_values_on) return input;
	const cache = chunk_memo(early ? early_memo : memo);
	const out: string[] = [];
	let changed = false;
	for (const [start, end] of function_chunk_bounds(input)) {
		const lines = input.slice(start, end);
		if (lines.some((l) => /\bd\d+\b/.test(l))) {
			const key = join_lines(lines);
			let text = cache.get(key);
			if (text === undefined) {
				text = rewrite_chunk(key, early);
				cache.set(key, text);
			}
			if (text !== null) {
				changed = true;
				for (const l of split_lines(text)) out.push(l);
				continue;
			}
		}
		for (const l of lines) out.push(l);
	}
	return changed ? out : input;
}
