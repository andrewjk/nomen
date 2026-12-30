import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { closed_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { type FpModel, fp_model, fp_units_after } from "./asm_fp_dce.ts";
import {
	code,
	FRAME_WORD_RE,
	in_region,
	loop_ranges,
	mem_of,
	whole_loop,
} from "./asm_fp_values.ts";
import { words_read_only_within } from "./asm_unread_stores.ts";
import { chunk_memo, new_chunk_memo } from "./memo.ts";

/**
 * Matching scalar float work in a loop body, two lanes at a time.
 *
 * Code over points and vectors does the same thing to x and to y. When the
 * two sit side by side in a struct, slp_pair.ts pairs them from the source.
 * This pass works on the finished loop, following values instead of names, so
 * it also pairs elements of separate arrays and plain locals:
 *
 *     fsub d11, d16, d18              fsub v3.2d, v16.2d, v18.2d
 *     fsub d12, d17, d19              fmul v4.2d, v3.2d, v3.2d
 *     fmul d21, d11, d11       →      faddp d5, v4.2d
 *     fmul d22, d12, d12              …
 *     fadd d21, d21, d22              fmul v4.2d, v3.2d, v6.d[0]
 *     …                               fsub v20.2d, v20.2d, v4.2d
 *     fmul d1, d11, d6
 *     fsub d23, d23, d1
 *     fmul d1, d12, d6
 *     fsub d24, d24, d1
 *
 * The body of a one-block loop is read as a graph of values. A sum of two like
 * operations (`dx*dx + dy*dy`) starts a pair, which spreads to the values the
 * two sides read, the ones that read them, and the frame words they come from
 * and end up in. What the loop keeps in the frame then stays in registers for
 * the whole loop, two words to a register where they are paired: loaded ahead
 * of it, and stored after it.
 *
 * Soundness:
 * - Every float operation is still done, once, on the same operands, so each
 *   result has the same bits (which NaN comes out of two may differ: a
 *   product by a lane swaps its operands). Nothing is reassociated or fused.
 * - Only a loop that asm_fp_values.ts's whole_loop accepts: one block, entered
 *   by falling into its label, left by falling out of its closing branch.
 * - The body may touch memory only through `[x29, #k]` words, each read and
 *   written whole, and may not call. So nothing can see a word between two
 *   iterations, and storing it once, after the loop, is enough. The loop runs
 *   at least once when it is entered, so that store writes what the body did.
 *   A word that nothing else in the function can read (asm_unread_stores.ts),
 *   and that no iteration reads before writing it, isn't stored at all.
 * - Two values are paired only when neither needs the other, and the paired
 *   graph is put in order again; a pair that makes that impossible is undone.
 * - A register live after the loop is given its value there. One the body
 *   doesn't name is left alone. Callee-saved registers are used only where the
 *   body already writes them, so the prologue saves them.
 * - There is no spilling: when the values don't fit in the registers, or the
 *   loop doesn't get clearly shorter, it stays as it was.
 *
 * Kill-switch: `set_fp_pairs_enabled(false)`.
 */

let fp_pairs_on = true;

export function fp_pairs_enabled(): boolean {
	return fp_pairs_on;
}

export function set_fp_pairs_enabled(enabled: boolean): void {
	fp_pairs_on = enabled;
}

/** A value of one iteration: an operation, or what the loop came in with. */
interface Value {
	id: number;
	/** The mnemonic; "slot" or "reg" for a value from before the iteration. */
	op: string;
	args: Value[];
	/** The instruction, with `$` for each register: result, then operands. */
	text: string;
	/** Its place in the original body. */
	at: number;
	/** For "slot" and "reg": which one. */
	home: number;
	/** The values it needs, itself included. */
	needs: Set<Value>;
	users: { by: Value; index: number }[];
	pair?: Pair;
}

interface Pair {
	lanes: [Value, Value];
}

interface Body {
	values: Value[];
	/** Each frame word's value on entry, where the body reads it first. */
	slots_in: Map<number, Value>;
	regs_in: Map<number, Value>;
	/** Each stored word's, and each written register's, at the end. */
	slots_out: Map<number, Value>;
	regs_out: Map<number, Value>;
	/** Instructions on general registers only. */
	general: string[];
	/** Instructions in the original body. */
	size: number;
}

const SCALAR = new Set(
	(
		"fadd fsub fmul fdiv fsqrt fneg fabs fmadd fmsub fnmadd fnmsub fnmul fmax fmin fmaxnm " +
		"fminnm fabd"
	).split(" "),
);
/** Those with a two-lane form that rounds the same way. */
const PAIRED = new Set(
	"fadd fsub fmul fdiv fsqrt fneg fabs fmax fmin fmaxnm fminnm fabd".split(" "),
);
const FP_RE = /\b[vqdshb]\d+\b/;
const CALLER_SAVED = [
	16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 7, 6, 5, 4, 3, 2, 1, 0,
];
/** Bigger bodies cost more to order than they are likely to give back. */
const MAX_BODY = 1500;
/** The new body must be at most this percentage of the old one. */
const WORTH = 85;

/** The body as values, or null when it does something this pass can't follow.
 */
function read_body(m: FpModel, start: number, end: number): Body | null {
	const body: Body = {
		values: [],
		slots_in: new Map(),
		regs_in: new Map(),
		slots_out: new Map(),
		regs_out: new Map(),
		general: [],
		size: 0,
	};
	const make = (op: string, args: Value[], text: string, at: number, home = -1): Value => {
		const v: Value = {
			id: body.values.length,
			op,
			args,
			text,
			at,
			home,
			needs: new Set(),
			users: [],
		};
		v.needs.add(v);
		for (const a of args) for (const n of a.needs) v.needs.add(n);
		args.forEach((a, index) => a.users.push({ by: v, index }));
		body.values.push(v);
		return v;
	};
	const slot_in = (off: number): Value => {
		let v = body.slots_in.get(off);
		if (!v) body.slots_in.set(off, (v = make("slot", [], "", -1, off)));
		return v;
	};
	const read = (r: number): Value => {
		const known = body.regs_out.get(r) ?? body.regs_in.get(r);
		if (known) return known;
		const v = make("reg", [], "", -1, r);
		body.regs_in.set(r, v);
		return v;
	};
	for (let i = start; i <= end; i++) {
		if (m.kind[i] === "skip") continue;
		const p = m.parsed[i];
		if (m.kind[i] !== "instr" || !p) return null;
		body.size++;
		const t = code(m.lines[i]);
		const word = FRAME_WORD_RE.exec(t);
		if (word) {
			if (word[2] !== "d") return null;
			const [r, off] = [Number(word[3]), Number(word[4] ?? 0)];
			if (word[1].startsWith("st")) body.slots_out.set(off, read(r));
			else body.regs_out.set(r, body.slots_out.get(off) ?? slot_in(off));
			continue;
		}
		if (mem_of(p)) return null;
		if (!FP_RE.test(t)) {
			body.general.push(t);
			continue;
		}
		const copy = /^fmov d(\d+), d(\d+)$/.exec(t);
		if (copy) {
			body.regs_out.set(Number(copy[1]), read(Number(copy[2])));
			continue;
		}
		const parts = /^(\w+) d(\d+), (.+)$/.exec(t);
		if (!parts) return null;
		const [, op, dest, rest] = parts;
		if (op === "fmov" ? !/^#[-\d.e+]+$/.test(rest) : !SCALAR.has(op)) return null;
		const args = op === "fmov" ? [] : rest.split(", ").map((a) => /^d(\d+)$/.exec(a));
		if (args.includes(null)) return null;
		const values = args.map((a) => read(Number(a![1])));
		const text = op === "fmov" ? `fmov $, ${rest}` : `${op} $${", $".repeat(args.length)}`;
		body.regs_out.set(Number(dest), make(op, values, text, i));
	}
	// Words must be disjoint.
	const words = [...new Set([...body.slots_in.keys(), ...body.slots_out.keys()])];
	words.sort((a, b) => a - b);
	if (words.some((w, k) => k > 0 && w < words[k - 1] + 8)) return null;
	return body;
}

/** What a value from before the iteration is when the next one starts. */
function next_of(body: Body, v: Value): Value {
	return (v.op === "slot" ? body.slots_out : body.regs_out).get(v.home) ?? v;
}

/** Pairs values, starting from sums of two like operations. */
function find_pairs(body: Body): Pair[] {
	const pairs: Pair[] = [];
	const paired = (p: Value, q: Value): boolean => p.pair !== undefined && p.pair === q.pair;
	const in_order = (p: Value, q: Value): boolean => paired(p, q) && p.pair!.lanes[0] === p;
	const can_pair = (p: Value, q: Value): boolean =>
		p !== q &&
		p.op === q.op &&
		!p.pair &&
		!q.pair &&
		(PAIRED.has(p.op) || p.op === "slot") &&
		!p.needs.has(q) &&
		!q.needs.has(p);

	/** Pairs p with q and everything that follows from it. */
	const spread = (p: Value, q: Value): void => {
		const queue: [Value, Value][] = [[p, q]];
		const from = pairs.length;
		const drain = (): void => {
			for (let next = queue.pop(); next; next = queue.pop()) {
				const [a, b] = next;
				if (!can_pair(a, b)) continue;
				const pair: Pair = { lanes: [a, b] };
				a.pair = b.pair = pair;
				pairs.push(pair);
				a.args.forEach((x, k) => queue.push([x, b.args[k]]));
				if (a.op === "slot") queue.push([next_of(body, a), next_of(body, b)]);
			}
		};
		drain();
		// Then outwards, to what reads them. Among several candidates only one
		// whose other operands already match will do.
		for (let again = true; again;) {
			again = false;
			for (let k = from; k < pairs.length; k++) {
				const [a, b] = pairs[k].lanes;
				for (const u of a.users) {
					const matches = b.users.filter((w) => w.index === u.index && can_pair(u.by, w.by));
					const sure = matches.filter((w) =>
						u.by.args.every((x, j) => x === w.by.args[j] || in_order(x, w.by.args[j])),
					);
					if (sure.length === 0 && matches.length !== 1) continue;
					const w = sure[0] ?? matches[0];
					queue.push([u.by, w.by]);
					drain();
					again = true;
				}
			}
		}
		for (const [x, y] of state_pairs(body)) {
			if (in_order(next_of(body, x), next_of(body, y))) {
				queue.push([x, y]);
				drain();
			}
		}
	};

	let cost = count(body);
	for (const v of body.values) {
		if (v.op !== "fadd" || v.pair) continue;
		const [p, q] = v.args;
		if (!PAIRED.has(p.op) || !can_pair(p, q)) continue;
		const from = pairs.length;
		spread(p, q);
		const now = order(body) ? count(body) : Infinity;
		if (now < cost) cost = now;
		else {
			for (const pair of pairs.splice(from)) for (const x of pair.lanes) x.pair = undefined;
		}
	}
	return pairs;
}

/** Unpaired frame words whose next values are paired, in lane order. */
function state_pairs(body: Body): [Value, Value][] {
	const pairs: [Value, Value][] = [];
	const by_next = new Map<Value, Value>();
	for (const v of body.slots_in.values()) {
		const next = next_of(body, v);
		if (next !== v && !v.pair) by_next.set(next, v);
	}
	for (const [next, v] of by_next) {
		if (!next.pair || next.pair.lanes[0] !== next) continue;
		const other = by_next.get(next.pair.lanes[1]);
		if (other) pairs.push([v, other]);
	}
	return pairs;
}

/** Whether an operand pair is ready-made: one pair in lane order, or one value. */
function direct(a: Value, b: Value): boolean {
	return a === b || (a.pair !== undefined && a.pair === b.pair && a.pair.lanes[0] === a);
}

/** Roughly the instructions an iteration takes with the pairs made so far. */
function count(body: Body): number {
	let n = 0;
	const extracted = new Set<Value>();
	const gathered = new Set<string>();
	const pull = (v: Value): void => {
		if (v.pair && v.pair.lanes[1] === v) extracted.add(v);
	};
	for (const v of body.values) {
		if (v.op === "slot" || v.op === "reg") {
			const other = v.pair?.lanes[1];
			if (!v.pair) pull(next_of(body, v));
			else if (other !== v) {
				const [x, y] = [next_of(body, v), next_of(body, other!)];
				if (!direct(x, y)) n++;
			}
			continue;
		}
		if (v.pair && v.pair.lanes[1] === v) continue;
		n++;
		if (!v.pair) {
			if (!is_sum(v)) v.args.forEach(pull);
			continue;
		}
		v.args.forEach((a, k) => {
			const b = v.pair!.lanes[1].args[k];
			if (a === b ? v.op !== "fmul" : !direct(a, b)) gathered.add(`${a.id} ${b.id}`);
		});
	}
	return n + extracted.size + gathered.size;
}

/** `fadd` of a pair's two lanes: one `faddp`. */
function is_sum(v: Value): boolean {
	return v.op === "fadd" && !v.pair && v.args[0] !== v.args[1] && direct(v.args[0], v.args[1]);
}

/** The iteration's operations, first lanes standing for their pairs, in an
 *  order that respects every operand; null when the pairs leave none. */
function order(body: Body): Value[] | null {
	const lead = (v: Value): Value => v.pair?.lanes[0] ?? v;
	const place = (v: Value): number => (v.pair ? Math.max(...v.pair.lanes.map((x) => x.at)) : v.at);
	const ops = body.values.filter((v) => v.args.length > 0 || v.op === "fmov");
	const nodes = ops.filter((v) => lead(v) === v);
	const waiting = new Map<Value, number>();
	const readers = new Map<Value, Value[]>();
	for (const v of nodes) {
		const needs = new Set((v.pair?.lanes ?? [v]).flatMap((x) => x.args.map(lead)));
		let n = 0;
		for (const a of needs) {
			if (a.op === "slot" || a.op === "reg") continue;
			n++;
			const list = readers.get(a);
			if (list) list.push(v);
			else readers.set(a, [v]);
		}
		waiting.set(v, n);
	}
	const ready = nodes.filter((v) => waiting.get(v) === 0);
	const out: Value[] = [];
	while (ready.length > 0) {
		let k = 0;
		for (let j = 1; j < ready.length; j++) if (place(ready[j]) < place(ready[k])) k = j;
		const [v] = ready.splice(k, 1);
		out.push(v);
		for (const r of readers.get(v) ?? []) {
			const n = waiting.get(r)! - 1;
			waiting.set(r, n);
			if (n === 0) ready.push(r);
		}
	}
	return out.length === nodes.length ? out : null;
}

/** A register's worth of something: a scalar, or both lanes of a pair. */
interface Held {
	/** The instruction that ends its last use; Infinity to the loop's end. */
	until: number;
	reg: number;
}

/** One new instruction: `$` is a register number, the result's first. */
interface Step {
	text: string;
	result: Held | null;
	uses: Held[];
}

/** A register that carries something from one iteration to the next. */
interface State {
	entry: Held;
	last: Held;
	lanes: Value[];
}

/** Where a value can be read: a register, and which half of it. */
interface Place {
	held: Held;
	lane: number;
}

/** How words the loop only reads are held: for the whole loop, from their
 *  first use in each iteration, or loaded again for every use. */
type Constants = "loop" | "iteration" | "use";

interface Plan {
	steps: Step[];
	states: State[];
	/** Where each stored word and written register is after the last step. */
	slots: Map<number, Place>;
	regs: Map<number, Place>;
}

function plan_body(body: Body, sequence: Value[], live: Set<number>, constants: Constants): Plan {
	const steps: Step[] = [];
	const states: State[] = [];
	const places = new Map<Value, Place>();
	const extracts = new Map<Value, Held>();
	const joins = new Map<string, Held>();
	const emit = (text: string, uses: Held[]): Held => {
		const result: Held = { until: steps.length, reg: -1 };
		for (const u of uses) u.until = steps.length;
		steps.push({ text, result, uses });
		return result;
	};

	const place_of = (v: Value): Place => {
		const known = places.get(v);
		if (known) return known;
		// Only a constant word that isn't held for the loop gets here.
		const place = { held: emit(`ldr d$, [x29, #${v.home}]`, []), lane: 0 };
		if (constants === "iteration") places.set(v, place);
		return place;
	};
	/** v in the low half of a register. */
	const scalar = (v: Value): Held => {
		const { held, lane } = place_of(v);
		if (lane === 0) return held;
		let out = extracts.get(v);
		if (!out) extracts.set(v, (out = emit("mov d$, v$.d[1]", [held])));
		return out;
	};
	/** a and b as the two halves of a register. */
	const both = (a: Value, b: Value): Held => {
		if (direct(a, b) && a !== b) return place_of(a).held;
		const key = `${a.id} ${b.id}`;
		let out = joins.get(key);
		if (out) return out;
		const [x, y] = [place_of(a), place_of(b)];
		if (a === b) out = emit(`dup v$.2d, v$.d[${x.lane}]`, [x.held]);
		else if (x.lane === 1 && y.lane === 1) out = emit("zip2 v$.2d, v$.2d, v$.2d", [x.held, y.held]);
		else if (x.lane === 1) out = emit("ext v$.16b, v$.16b, v$.16b, #8", [x.held, y.held]);
		else out = emit("zip1 v$.2d, v$.2d, v$.2d", [x.held, scalar(b)]);
		joins.set(key, out);
		return out;
	};

	for (const v of [...body.slots_in.values(), ...body.regs_in.values()]) {
		if (places.has(v)) continue;
		const lanes = v.pair?.lanes ?? [v];
		if (v.op === "slot" && !v.pair && next_of(body, v) === v && constants !== "loop") continue;
		const entry: Held = { until: -1, reg: v.op === "reg" ? v.home : -1 };
		lanes.forEach((x, lane) => places.set(x, { held: entry, lane }));
		states.push({ entry, last: entry, lanes });
	}
	for (const v of sequence) {
		let result: Held;
		if (v.pair) {
			const [a, b] = v.pair.lanes;
			const same = v.op === "fmul" ? a.args.findIndex((x, k) => x === b.args[k]) : -1;
			if (same >= 0) {
				// The shared factor is read from its half of its register.
				const other = both(a.args[1 - same], b.args[1 - same]);
				const { held, lane } = place_of(a.args[same]);
				result = emit(`fmul v$.2d, v$.2d, v$.d[${lane}]`, [other, held]);
			} else {
				const args = a.args.map((x, k) => both(x, b.args[k]));
				result = emit(`${v.op} v$.2d${", v$.2d".repeat(args.length)}`, args);
			}
			v.pair.lanes.forEach((x, lane) => places.set(x, { held: result, lane }));
			continue;
		}
		if (is_sum(v)) result = emit("faddp d$, v$.2d", [place_of(v.args[0]).held]);
		else {
			const args = v.args.map(scalar);
			result = emit(v.text.replaceAll("$", "d$"), args);
		}
		places.set(v, { held: result, lane: 0 });
	}
	for (const s of states) {
		const next = s.lanes.map((v) => next_of(body, v));
		s.last = next.length === 1 ? scalar(next[0]) : both(next[0], next[1]);
		s.last.until = Infinity;
	}
	const keep = (v: Value): Place => {
		const place = place_of(v);
		place.held.until = Infinity;
		return place;
	};
	const slots = new Map([...body.slots_out].map(([off, v]) => [off, keep(v)]));
	const regs = new Map(
		[...body.regs_out].filter(([r]) => live.has(r)).map(([r, v]) => [r, keep(v)]),
	);
	return { steps, states, slots, regs };
}

/** Lines that do every `[to, from]` move at once, using `spare` for a cycle;
 *  null when there is a cycle and no spare. `from` is a register and a lane. */
function parallel_moves(
	moves: [number, number, number][],
	spare: number | undefined,
	whole: boolean,
): string[] | null {
	const out: string[] = [];
	let left = moves.filter(([to, from, lane]) => to !== from || lane !== 0);
	const copy = (to: number, from: number, lane: number): void => {
		if (lane === 1) out.push(`mov d${to}, v${from}.d[1]`);
		else out.push(whole ? `mov v${to}.16b, v${from}.16b` : `fmov d${to}, d${from}`);
	};
	while (left.length > 0) {
		const free = left.find(([to]) => !left.some((x) => x[1] === to && x[0] !== to));
		if (free) {
			copy(free[0], free[1], free[2]);
			left = left.filter((x) => x !== free);
			continue;
		}
		if (spare === undefined || left.some((x) => x[1] === spare)) return null;
		const from = left[0][1];
		out.push(`mov v${spare}.16b, v${from}.16b`);
		left = left.map(([a, b, lane]) => [a, b === from ? spare : b, lane]);
	}
	return out;
}

interface Rewrite {
	before: string[];
	body: string[];
	after: string[];
}

/** Gives the plan registers; null when it needs more than there are. */
function assign(body: Body, plan: Plan, live: Set<number>): Rewrite | null {
	const named = new Set([...body.regs_in.keys(), ...body.regs_out.keys()]);
	const usable = [...CALLER_SAVED, ...[...body.regs_out.keys()].filter((r) => r >= 8 && r < 16)];
	const holder = new Map<number, Held>();
	const outsider: Held = { until: Infinity, reg: -1 };
	for (const r of live) if (!named.has(r)) holder.set(r, outsider);
	// What comes in by register starts, and stays, where it is.
	const entry_regs = new Set<number>();
	const hold = (h: Held, r: number): void => {
		h.reg = r;
		holder.set(r, h);
	};
	for (const s of plan.states) if (s.entry.reg >= 0) hold(s.entry, s.entry.reg);
	for (const s of plan.states) {
		if (s.entry.reg < 0) {
			const r = usable.find((x) => !holder.has(x));
			if (r === undefined) return null;
			hold(s.entry, r);
		}
		entry_regs.add(s.entry.reg);
	}
	const spare_in = usable.find((r) => !holder.has(r));
	const target = new Map(plan.states.map((s) => [s.last, s.entry.reg]));

	const lines = [...body.general];
	const release = (at: number): void => {
		for (const [r, h] of holder) if (h.until <= at) holder.delete(r);
	};
	release(-1);
	for (let k = 0; k < plan.steps.length; k++) {
		const { text, result, uses } = plan.steps[k];
		const names = uses.map((u) => u.reg);
		release(k);
		if (result) {
			const wanted = target.get(result);
			const r =
				wanted !== undefined && !holder.has(wanted)
					? wanted
					: (usable.find((x) => !holder.has(x) && !entry_regs.has(x)) ??
						usable.find((x) => !holder.has(x)));
			if (r === undefined) return null;
			result.reg = r;
			if (result.until > k) holder.set(r, result);
			names.unshift(r);
		}
		let n = 0;
		lines.push(text.replace(/\$/g, () => String(names[n++])));
	}

	// Each state goes back to the register the next iteration reads it from,
	// and whatever else is still wanted after the loop moves out of the way.
	const moved = new Map<Held, number>();
	for (const s of plan.states) if (!moved.has(s.last)) moved.set(s.last, s.entry.reg);
	const taken = new Set(entry_regs);
	for (const [r, h] of holder) if (h === outsider) taken.add(r);
	const kept = [...plan.slots.values(), ...plan.regs.values()].map((p) => p.held);
	const displaced = [...new Set(kept)].filter((h) => !moved.has(h));
	for (const h of displaced) {
		if (taken.has(h.reg)) continue;
		moved.set(h, h.reg);
		taken.add(h.reg);
	}
	for (const h of displaced) {
		if (moved.has(h)) continue;
		const r = usable.find((x) => !taken.has(x));
		if (r === undefined) return null;
		moved.set(h, r);
		taken.add(r);
	}
	const turn = parallel_moves(
		[
			...plan.states.map((s): [number, number, number] => [s.entry.reg, s.last.reg, 0]),
			...displaced.map((h): [number, number, number] => [moved.get(h)!, h.reg, 0]),
		],
		usable.find((r) => !holder.has(r) && !taken.has(r)),
		true,
	);
	if (!turn) return null;
	lines.push(...turn);
	/** The register a value kept to the end is in after those moves. */
	const settled = (h: Held): number => moved.get(h)!;

	const before: string[] = [];
	for (const s of plan.states) {
		if (s.lanes[0].op !== "slot") continue;
		const [a, b] = s.lanes.map((v) => v.home);
		before.push(`ldr d${s.entry.reg}, [x29, #${a}]`);
		if (b === undefined) continue;
		if (spare_in === undefined) return null;
		before.push(`ldr d${spare_in}, [x29, #${b}]`);
		before.push(`zip1 v${s.entry.reg}.2d, v${s.entry.reg}.2d, v${spare_in}.2d`);
	}

	const exit_regs = new Set<number>();
	for (const { held } of plan.regs.values()) exit_regs.add(settled(held));
	const busy = new Set([...entry_regs, ...plan.regs.keys(), ...exit_regs]);
	for (const [r, h] of holder) if (h === outsider) busy.add(r);
	for (const { held } of plan.slots.values()) busy.add(settled(held));
	const spare = usable.find((r) => !busy.has(r));
	const after: string[] = [];
	// First halves first: then a register can give its second half in place.
	const second = new Map<number, number[]>();
	for (const [off, { held, lane }] of plan.slots) {
		const r = settled(held);
		if (lane === 0) after.push(`str d${r}, [x29, #${off}]`);
		else second.set(r, [...(second.get(r) ?? []), off]);
	}
	for (const [r, offsets] of second) {
		const to = exit_regs.has(r) ? spare : r;
		if (to === undefined) return null;
		after.push(`mov d${to}, v${r}.d[1]`);
		for (const off of offsets) after.push(`str d${to}, [x29, #${off}]`);
	}
	const exits: [number, number, number][] = [];
	for (const [r, { held, lane }] of plan.regs) {
		const from = settled(held);
		exits.push([r, from, lane]);
	}
	const last = parallel_moves(exits, spare, false);
	if (!last) return null;
	after.push(...last);
	return { before, body: lines, after };
}

/** The loop's new lines, or null when pairing doesn't help it. */
function rewrite_loop(
	m: FpModel,
	label: number,
	start: number,
	end: number,
	live: Set<number>,
): Rewrite | null {
	const body = read_body(m, start, end);
	if (!body) return null;
	// A word that only passes a value along within an iteration needs no store.
	const passing = words_read_only_within(m.lines, start, end);
	for (const off of body.slots_out.keys()) {
		if (!body.slots_in.has(off) && passing?.(off)) body.slots_out.delete(off);
	}
	if (find_pairs(body).length === 0) return null;
	const sequence = order(body);
	if (!sequence) return null;
	for (const constants of ["loop", "iteration", "use"] as const) {
		const plan = plan_body(body, sequence, live, constants);
		const r = assign(body, plan, live);
		if (r && r.body.length * 100 <= WORTH * body.size) return r;
	}
	return null;
}

function rewrite_chunk(chunk: string): string | null {
	const m = fp_model(chunk);
	if (!m) return null;
	const loops = loop_ranges(m);
	let live_after: ((i: number) => Set<number> | null) | null = null;
	const inserted = new Map<number, string[]>();
	const dropped = new Set<number>();
	for (const [label, branch] of loops) {
		let start = label + 1;
		while (m.kind[start] === "skip") start++;
		// The body ends with its last float instruction.
		let end = branch - 1;
		while (end > start && (m.kind[end] !== "instr" || !/\bd\d+\b/.test(code(m.lines[end])))) end--;
		let size = 0;
		let plain = true;
		for (let i = start; i <= end && plain; i++) {
			if (m.kind[i] === "skip") continue;
			size++;
			plain = m.kind[i] === "instr" && in_region(m.parsed[i], code(m.lines[i]));
		}
		if (!plain || size < 6 || size > MAX_BODY) continue;
		if (whole_loop(m, loops, start, end) !== label) continue;
		live_after ??= fp_units_after(m);
		const live = live_after(end);
		const r = live && rewrite_loop(m, label, start, end, live);
		if (!r) continue;
		for (let i = start; i <= end; i++) dropped.add(i);
		inserted.set(label, r.before);
		inserted.set(start, r.body);
		inserted.set(branch + 1, r.after);
	}
	if (inserted.size === 0) return null;
	const out: string[] = [];
	for (let i = 0; i <= m.lines.length; i++) {
		for (const l of inserted.get(i) ?? []) out.push(l);
		if (i < m.lines.length && !dropped.has(i)) out.push(m.lines[i]);
	}
	return out.join("\n");
}

const memo = new_chunk_memo();

/** fp_pairs over lines: returns `input` itself when nothing changed. */
export function fp_pairs_lines(input: string[]): string[] {
	if (!fp_pairs_on) return input;
	const cache = chunk_memo(memo);
	const out: string[] = [];
	let changed = false;
	for (const [start, end, closed] of closed_chunk_bounds(input)) {
		const lines = input.slice(start, end);
		if (closed && lines.some((l) => /^\s*fadd d/.test(l))) {
			const key = join_lines(lines);
			let text = cache.get(key);
			if (text === undefined) {
				text = rewrite_chunk(key);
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
