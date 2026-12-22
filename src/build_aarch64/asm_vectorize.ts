import {
	type Analysis,
	analyze_cfg,
	function_chunk_bounds,
	live_after_lines,
} from "./asm_cycle_dead_moves.ts";
import { call_free_loops, type Range, spare_registers, unnamed_fp } from "./asm_field_licm.ts";
import { with_call_reads } from "./asm_leaf_param_regs.ts";
import { xw_live } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";

/**
 * Loops over 8-byte elements, two at a time.
 *
 * neon_plan.ts vectorises loops it recognises in the source: straight-line
 * bodies over arrays and buffers. This pass works on the finished scalar
 * loop, where a list's field, an array and a buffer all read the same way
 * (`[base, index, lsl #3]`), several bounds have become one, and an `if` is
 * a forward branch:
 *
 *     L.top:                               ldr q0, [x16, x1]
 *       ldr d0, [x16, x6, lsl #3]          fmul v0.2d, v0.2d, v30.2d
 *       fmul d0, d0, d30                   fcmgt v1.2d, v0.2d, v17.2d
 *       fcmp d0, d17               →       bif v0.16b, v17.16b, …
 *       b.le L.skip                        str q0, [x16, x1]
 *       …                                  add x1, x1, #16
 *
 * The body is run symbolically once, giving each element it stores as an
 * expression. Where paths meet, values that differ are selected by the mask
 * of the path taken. The two-lane loop goes above the scalar one, which
 * stays as it was and does the rest.
 *
 * Soundness:
 * - Every element access is at the induction variable plus a constant, so an
 *   iteration touches one element of each buffer. Which buffers are the same
 *   isn't assumed: for each one stored to, the distance to every other is
 *   tested before the loop, and closer than two elements (or equal) leaves
 *   it all to the scalar loop. At two or more elements apart, two lanes
 *   touch nothing of each other's, and pairs run in order.
 * - Lane arithmetic is the scalar operation done twice: the same rounding,
 *   NaNs and wrapping. A comparison that is also true of NaNs (`b.lt` after
 *   `fcmp`) is the complement of the one that isn't.
 * - Work under an `if` is done for both lanes and dropped where the path
 *   wasn't taken: arithmetic can't trap. Divides and square roots there are
 *   refused as too slow, not as wrong. Every path must read or write every
 *   buffer, so the lanes reach no element the scalar loop wouldn't.
 * - Nothing is carried from one iteration to the next: a register the loop
 *   writes but reads first refuses it. The exceptions are the index, a
 *   pointer that steps with it (`[x16], #8`, once on every iteration): its
 *   buffer starts where the pointer less the index is, and it is moved on
 *   with the index after the two-lane loop. And integer totals.
 * - An integer total (a sum, count, `or`, `xor`, maximum or minimum) may be
 *   carried when each iteration only folds a value into it and nothing else
 *   reads it: these give the same bits in any order. The lanes keep totals
 *   of their own, folded into the register before the scalar loop goes on.
 *   A loop that stores nothing runs several pairs at a time, each with its
 *   own totals, so no pair waits for the one before.
 * - At least one iteration is left for the scalar loop, so every register it
 *   writes on every path leaves it with the value it always had. One it
 *   writes on some paths only must be dead after it.
 * - The registers used are free: caller-saved ones that hold nothing at the
 *   loop's entry, FP ones the function never names, and FP ones every
 *   iteration writes before reading. A float the loop reads is spread to both
 *   lanes in its own register, which leaves its low half as it was.
 *
 * Kill-switch: `set_vectorize_enabled(false)`.
 */

let vectorize_on = true;

export function vectorize_enabled(): boolean {
	return vectorize_on;
}

export function set_vectorize_enabled(enabled: boolean): void {
	vectorize_on = enabled;
}

/** A shorter run than this goes to the scalar loop alone. */
const MIN_TRIP = 8;
/** The same for a loop that runs several pairs at a time. */
const MIN_PAIRS_TRIP = 16;
/** Integer totals one loop may keep. */
const MAX_TOTALS = 4;
/** Conditions a body may branch on (masks are truth tables over them). */
const MAX_CONDITIONS = 5;
const MAX_BUFFERS = 8;

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;

interface Node {
	id: number;
	op: string;
	args: Node[];
	/** What the op is about: a register, buffer, literal or immediate. */
	of: string;
}

/** A path's condition: a truth table over the body's comparisons, and the
 *  mask that computes it (null: always). */
interface Mask {
	table: bigint;
	node: Node | null;
	/** The parts of an `and`, to shorten `a | (!a & b)`. */
	parts: Mask[];
}

/** Where a buffer starts: a register the loop leaves alone, plus bytes. */
interface Buffer {
	reg: string;
	off: number;
	key: string;
	/** `reg` steps through it (`[reg], #8`) rather than staying put. */
	walks?: boolean;
}

type Value =
	| { is: "lane"; node: Node }
	/** The induction variable plus `by`, shifted left by `shift`. */
	| { is: "index"; by: number; shift: number }
	| { is: "base"; reg: string; off: number }
	| { is: "element"; reg: string; off: number }
	/** A literal's address, as the lines that build it. */
	| { is: "address"; lines: string[] }
	/** Written, but nothing the lanes can hold. */
	| { is: "opaque" };

interface State {
	regs: Map<string, Value>;
	memory: Map<string, Node>;
	flags: { float: boolean; a: Node; b: Node } | null;
}

class Refused extends Error {}

function refuse(): never {
	throw new Refused();
}

const BINARY_FP: Record<string, string> = {
	fadd: "fadd",
	fsub: "fsub",
	fmul: "fmul",
	fdiv: "fdiv",
	fmax: "fmax",
	fmin: "fmin",
	fmaxnm: "fmaxnm",
	fminnm: "fminnm",
	fabd: "fabd",
};
const UNARY_FP = new Set([
	"fneg",
	"fabs",
	"fsqrt",
	"frintm",
	"frintp",
	"frintz",
	"frintn",
	"frinta",
]);
const BINARY_INT: Record<string, string> = {
	add: "add",
	sub: "sub",
	and: "and",
	orr: "orr",
	eor: "eor",
};
/** Bitwise ops name their registers by bytes. */
const BYTES = new Set(["and", "orr", "eor", "bic", "orn", "not"]);
const SLOW = new Set(["fdiv", "fsqrt"]);

/** The comparison `cond` makes: [op, swapped operands, complemented]. */
const FLOAT_CONDITIONS: Record<string, [string, boolean, boolean]> = {
	eq: ["fcmeq", false, false],
	ne: ["fcmeq", false, true],
	gt: ["fcmgt", false, false],
	le: ["fcmgt", false, true],
	ge: ["fcmge", false, false],
	lt: ["fcmge", false, true],
	mi: ["fcmgt", true, false],
	pl: ["fcmgt", true, true],
	ls: ["fcmge", true, false],
	hi: ["fcmge", true, true],
};
const INT_CONDITIONS: Record<string, [string, boolean, boolean]> = {
	eq: ["cmeq", false, false],
	ne: ["cmeq", false, true],
	gt: ["cmgt", false, false],
	le: ["cmgt", false, true],
	ge: ["cmge", false, false],
	lt: ["cmge", false, true],
	hi: ["cmhi", false, false],
	ls: ["cmhi", false, true],
	hs: ["cmhs", false, false],
	lo: ["cmhs", false, true],
};

const REG = /^[xd](?:\d+|zr)$/;

/** Whether each lane of `n` is all ones or all zeros: a comparison, or a
 *  combination of them. */
function is_compare_mask(n: Node): boolean {
	if (/^f?cm/.test(n.op)) return true;
	return /^(?:and|orr|bic|not)$/.test(n.op) && n.args.every(is_compare_mask);
}

const is_zero = (n: Node): boolean => n.op === "const" && n.of === "0";

/** The body of one loop, run symbolically. */
class Body {
	nodes = new Map<string, Node>();
	conditions: Node[] = [];
	buffers = new Map<string, Buffer>();
	/** The paths that touch each buffer, as a truth table. */
	reached = new Map<string, bigint>();
	/** Registers the loop reads as they were on entry. */
	invariants = new Set<string>();
	/** Registers that step through a buffer. */
	walks = new Set<string>();
	masks = new Map<bigint, Mask>();
	state: State = { regs: new Map(), memory: new Map(), flags: null };
	/** The current path; null where nothing reaches. */
	path: Mask | null;
	/** Lines the shortest way through runs. */
	shortest = 0;
	/** A register the loop read before writing it. */
	carry: string | null = null;

	constructor(
		readonly written: Set<string>,
		readonly index: string,
		/** Registers to follow from one iteration to the next. */
		readonly carried: string[],
	) {
		for (const c of carried) this.set(c, this.node("carry", [], c));
		this.path = this.mask((1n << BigInt(1 << MAX_CONDITIONS)) - 1n, null);
	}

	node(op: string, args: Node[] = [], of = ""): Node {
		const key = `${op}|${of}|${args.map((a) => a.id).join(",")}`;
		let n = this.nodes.get(key);
		if (!n) this.nodes.set(key, (n = { id: this.nodes.size, op, args, of }));
		return n;
	}

	get always(): bigint {
		return (1n << BigInt(1 << MAX_CONDITIONS)) - 1n;
	}

	mask(table: bigint, node: Node | null, parts: Mask[] = []): Mask {
		let m = this.masks.get(table);
		if (!m) this.masks.set(table, (m = { table, node, parts }));
		return m;
	}

	invert(m: Mask): Mask {
		return this.mask(this.always & ~m.table, m.node && this.node("not", [m.node]));
	}

	both(a: Mask, b: Mask): Mask {
		const table = a.table & b.table;
		if (table === a.table) return a;
		if (table === b.table) return b;
		const known = this.masks.get(table);
		if (known) return known;
		// `a & !c` in one step.
		for (const [p, q] of [
			[a, b],
			[b, a],
		]) {
			if (q.node?.op === "not") {
				return this.mask(table, this.node("bic", [p.node!, q.node.args[0]]), [a, b]);
			}
		}
		return this.mask(table, this.node("and", [a.node!, b.node!]), [a, b]);
	}

	either(a: Mask, b: Mask): Mask {
		const table = a.table | b.table;
		if (table === a.table) return a;
		if (table === b.table) return b;
		const known = this.masks.get(table);
		if (known) return known;
		if (table === this.always) return this.mask(table, null);
		for (const [p, q] of [
			[a, b],
			[b, a],
		]) {
			for (const part of q.parts) {
				if ((p.table | part.table) === table) {
					return this.mask(table, this.node("orr", [p.node!, part.node!]));
				}
			}
		}
		return this.mask(table, this.node("orr", [a.node!, b.node!]));
	}

	/** The mask of comparing `a` with `b`. */
	compare(cond: string): Mask {
		const f = this.state.flags ?? refuse();
		const how = (f.float ? FLOAT_CONDITIONS : INT_CONDITIONS)[cond] ?? refuse();
		const [op, swap, not] = how;
		const n = this.node(op, swap ? [f.b, f.a] : [f.a, f.b]);
		let k = this.conditions.indexOf(n);
		if (k < 0) {
			k = this.conditions.length;
			if (k >= MAX_CONDITIONS) refuse();
			this.conditions.push(n);
		}
		let table = 0n;
		for (let i = 0; i < 1 << MAX_CONDITIONS; i++) if ((i >> k) & 1) table |= 1n << BigInt(i);
		const m = this.mask(table, n);
		return not ? this.invert(m) : m;
	}

	select(m: Mask, a: Node, b: Node): Node {
		if (a === b) return a;
		if (!m.node) return a;
		if (m.node.op === "not") {
			if (is_zero(a)) return this.node("and", [b, m.node.args[0]]);
			if (is_zero(b)) return this.node("bic", [a, m.node.args[0]]);
			return this.node("sel", [m.node.args[0], b, a]);
		}
		if (is_zero(b)) return this.node("and", [a, m.node]);
		if (is_zero(a)) return this.node("bic", [b, m.node]);
		return this.node("sel", [m.node, a, b]);
	}

	/** What register `r` holds. */
	read(r: string): Value {
		if (this.walks.has(r)) refuse();
		if (r.endsWith("zr")) return { is: "lane", node: this.node("const", [], "0") };
		const held = this.state.regs.get(r);
		if (held) return held;
		if (r === this.index) return { is: "index", by: 0, shift: 0 };
		if (this.written.has(r)) {
			this.carry = r;
			refuse();
		}
		return r[0] === "x"
			? { is: "base", reg: r, off: 0 }
			: { is: "lane", node: this.node("reg", [], r) };
	}

	/** Register `r` as a value both lanes can hold. */
	lane(r: string): Node {
		if (!REG.test(r)) refuse();
		const v = this.read(r);
		if (v.is === "lane") return v.node;
		// A whole register the loop leaves alone.
		if (v.is === "base" && v.off === 0) return this.node("reg", [], v.reg);
		return refuse();
	}

	operand(o: string): Node {
		if (o.startsWith("#")) return this.node("const", [], String(Number(o.slice(1))));
		return this.lane(o);
	}

	set(r: string, v: Value | Node): void {
		if (!REG.test(r) || r === this.index) refuse();
		if (r.endsWith("zr")) return;
		this.state.regs.set(r, "is" in v ? v : { is: "lane", node: v });
	}

	compute(op: string, args: Node[], of = ""): Node {
		if (SLOW.has(op) && this.path!.node) refuse();
		return this.node(op, args, of);
	}

	buffer(reg: string, off: number): string {
		const key = `${reg},${off}`;
		if (!this.buffers.has(key)) {
			if (this.buffers.size >= MAX_BUFFERS) refuse();
			this.buffers.set(key, { reg, off, key });
		}
		this.reached.set(key, (this.reached.get(key) ?? 0n) | this.path!.table);
		return key;
	}

	/** The buffer `[base, index, lsl #shift]` or `[base]` is an element of. */
	element(base: string, index: string | undefined, shift: number): string {
		const b = this.read(base);
		if (index === undefined) {
			if (b.is !== "element") refuse();
			return this.buffer(b.reg, b.off);
		}
		const i = this.read(index);
		if (b.is !== "base" || i.is !== "index" || i.shift + shift !== 3) refuse();
		return this.buffer(b.reg, b.off + i.by * 8);
	}

	load(key: string): Node {
		return this.state.memory.get(key) ?? this.node("load", [], key);
	}

	/** One line; false when it isn't a plain instruction (a branch). */
	run(line: string): void {
		const sp = line.indexOf(" ");
		const op = sp < 0 ? line : line.slice(0, sp);
		const args = sp < 0 ? "" : line.slice(sp + 1);
		const o = args.split(/, (?![^[]*\])/);
		let m: RegExpExecArray | null;
		if (op === "ldr" || op === "str") {
			if (!REG.test(o[0])) refuse();
			const walk = o.length === 3 && o[2] === "#8" ? /^\[(x\d+)\]$/.exec(o[1]) : null;
			if (walk) {
				// Once an iteration, on every one.
				if (!this.walks.has(walk[1]) || this.path!.node) refuse();
				const key = this.buffer(walk[1], 0);
				this.buffers.get(key)!.walks = true;
				if (op === "ldr") this.set(o[0], this.load(key));
				else this.state.memory.set(key, this.lane(o[0]));
				return;
			}
			m = /^\[(x\d+)(?:, (x\d+)(?:, lsl #(\d))?)?\]$/.exec(o[1]);
			if (!m || o.length !== 2) refuse();
			if (op === "ldr" && m[2] === undefined) {
				const at = this.read(m[1]);
				if (at.is === "address") {
					this.set(o[0], this.node("literal", [], at.lines.join("\n")));
					return;
				}
			}
			const key = this.element(m[1], m[2], Number(m[3] ?? 0));
			if (op === "ldr") this.set(o[0], this.load(key));
			else this.state.memory.set(key, this.lane(o[0]));
			return;
		}
		if (op === "mov" && o[0].startsWith("x") && REG.test(o[1])) {
			this.set(o[0], this.read(o[1]));
			return;
		}
		if (op === "mov" && o[0].startsWith("x") && /^#-?\d+$/.test(o[1])) {
			this.set(o[0], this.operand(o[1]));
			return;
		}
		if (op === "fmov") {
			if (o[1].startsWith("#")) this.set(o[0], this.node("fconst", [], o[1]));
			else this.set(o[0], this.lane(o[1]));
			return;
		}
		if (op === "adr" || op === "adrp") {
			this.set(o[0], { is: "address", lines: [`${op} #, ${o[1]}`] });
			return;
		}
		if (o.length === 3 && BINARY_FP[op]) {
			this.set(o[0], this.compute(BINARY_FP[op], [this.lane(o[1]), this.lane(o[2])]));
			return;
		}
		if (o.length === 2 && UNARY_FP.has(op)) {
			this.set(o[0], this.compute(op, [this.lane(o[1])]));
			return;
		}
		if (op === "fmadd" || op === "fmsub") {
			const [n, k, a] = [o[1], o[2], o[3]].map((r) => this.lane(r));
			this.set(o[0], this.compute(op === "fmadd" ? "fmla" : "fmls", [a, n, k]));
			return;
		}
		if ((op === "scvtf" && o[1].startsWith("x")) || (op === "fcvtzs" && o[0].startsWith("x"))) {
			this.set(o[0], this.compute(op, [this.lane(o[1])]));
			return;
		}
		if (op === "fcmp") {
			const b = o[1] === "#0.0" ? this.node("const", [], "0") : this.lane(o[1]);
			this.state.flags = { float: true, a: this.lane(o[0]), b };
			return;
		}
		if (op === "cmp" && o.length === 2) {
			this.state.flags = { float: false, a: this.lane(o[0]), b: this.operand(o[1]) };
			return;
		}
		if (op === "fcsel" || op === "csel") {
			const c = this.compare(o[3]);
			this.set(o[0], this.select(c, this.lane(o[1]), this.lane(o[2])));
			return;
		}
		if (op === "cset" || op === "cinc" || op === "csinc") {
			const c = this.compare(o[o.length - 1]);
			const zero = this.node("const", [], "0");
			const one = this.node("const", [], "1");
			if (op === "cset") this.set(o[0], this.select(c, one, zero));
			else if (op === "cinc") {
				const a = this.lane(o[1]);
				this.set(o[0], this.select(c, this.node("add", [a, one]), a));
			} else {
				const b = this.lane(o[2]);
				this.set(
					o[0],
					this.select(c, this.lane(o[1]), is_zero(b) ? one : this.node("add", [b, one])),
				);
			}
			return;
		}
		if (op === "neg" && o.length === 2) {
			this.set(o[0], this.node("neg", [this.lane(o[1])]));
			return;
		}
		if ((op === "lsl" || op === "lsr" || op === "asr") && /^#\d+$/.test(o[2])) {
			const v = this.read(o[1]);
			const by = Number(o[2].slice(1));
			if (v.is === "index") {
				if (op !== "lsl" || v.by !== 0) refuse();
				this.set(o[0], { is: "index", by: 0, shift: v.shift + by });
				return;
			}
			if (by === 0 || by > 63) refuse();
			const name = op === "lsl" ? "shl" : op === "lsr" ? "ushr" : "sshr";
			this.set(o[0], this.node(name, [this.lane(o[1])], String(by)));
			return;
		}
		if (BINARY_INT[op] && (o.length === 3 || o.length === 4)) {
			const a = this.read(o[1]);
			if (op === "add" && a.is === "address" && o.length === 3) {
				const lines = [...a.lines, `add #, #, ${o[2]}`];
				this.set(o[0], { is: "address", lines });
				return;
			}
			const imm = /^#(\d+)$/.exec(o[2]);
			if ((op === "add" || op === "sub") && imm && o.length === 3) {
				const by = op === "add" ? Number(imm[1]) : -Number(imm[1]);
				if (a.is === "index" && a.shift === 0) {
					this.set(o[0], { is: "index", by: a.by + by, shift: 0 });
					return;
				}
				if (a.is === "base") {
					// An address or a number: only its use tells.
					this.set(o[0], { is: "base", reg: a.reg, off: a.off + by });
					return;
				}
			}
			if (op === "add" && a.is === "base" && !imm) {
				const i = this.read(o[2]);
				const lsl = o[3] === undefined ? 0 : Number(/^lsl #(\d+)$/.exec(o[3])?.[1] ?? refuse());
				if (i.is === "index") {
					if (i.shift + lsl !== 3 || (i.shift > 0 && i.by !== 0)) refuse();
					this.set(o[0], { is: "element", reg: a.reg, off: a.off + i.by * 8 });
					return;
				}
			}
			if (o.length === 4) refuse();
			this.set(o[0], this.node(BINARY_INT[op], [this.lane(o[1]), this.operand(o[2])]));
			return;
		}
		refuse();
	}

	fork(): State {
		return {
			regs: new Map(this.state.regs),
			memory: new Map(this.state.memory),
			flags: this.state.flags,
		};
	}

	/** Join the paths in `edges` into the current one. */
	join(edges: { path: Mask; state: State }[]): void {
		const all = this.path ? [{ path: this.path, state: this.state }, ...edges] : edges;
		if (all.length === 1) {
			this.path = all[0].path;
			this.state = all[0].state;
			return;
		}
		const merged: State = { regs: new Map(), memory: new Map(), flags: all[0].state.flags };
		for (const e of all) {
			const f = e.state.flags;
			const g = merged.flags;
			if (f?.a !== g?.a || f?.b !== g?.b || f?.float !== g?.float) merged.flags = null;
		}
		const pick = (values: Node[]): Node => {
			const last = values[values.length - 1];
			let out = last;
			const seen = new Set<Node>([last]);
			for (let k = values.length - 2; k >= 0; k--) {
				const v = values[k];
				if (seen.has(v)) continue;
				seen.add(v);
				let m = all[k].path;
				for (let j = 0; j < k; j++) if (values[j] === v) m = this.either(m, all[j].path);
				out = this.select(m, v, out);
			}
			return out;
		};
		for (const r of all[0].state.regs.keys()) {
			const values = all.map((e) => e.state.regs.get(r));
			// Not written on some path: whatever it held is not the lanes'.
			if (values.some((v) => v === undefined)) continue;
			if (values.every((v) => v!.is === "lane")) {
				merged.regs.set(r, {
					is: "lane",
					node: pick(values.map((v) => (v as { node: Node }).node)),
				});
			} else {
				const same = values.every((v) => JSON.stringify(v) === JSON.stringify(values[0]));
				merged.regs.set(r, same ? values[0]! : { is: "opaque" });
			}
		}
		const keys = new Set(all.flatMap((e) => [...e.state.memory.keys()]));
		for (const k of keys) {
			const values = all.map((e) => e.state.memory.get(k) ?? this.node("load", [], k));
			merged.memory.set(k, pick(values));
		}
		this.path = all.map((e) => e.path).reduce((a, b) => this.either(a, b));
		this.state = merged;
	}
}

interface Shape {
	/** Lines of the body, the step left out. */
	from: number;
	to: number;
	index: string;
	bound: string;
}

/** `index += 1; if index < bound goto head` at the loop's end. */
function shape_of(t: string[], loop: Range): Shape | null {
	const tail: number[] = [];
	for (let i = loop.back; i > loop.head && tail.length < 3; i--) {
		if (t[i] !== "" && !LABEL_RE.test(t[i])) tail.push(i);
	}
	if (tail.length < 3) return null;
	const head = LABEL_RE.exec(t[loop.head])?.[1];
	const back = /^b\.(?:lt|lo) ([\w.$]+)$/.exec(t[tail[0]]);
	const cmp = /^cmp (x\d+), (x\d+)$/.exec(t[tail[1]]);
	const step = /^add (x\d+), (x\d+), #1$/.exec(t[tail[2]]);
	if (!back || back[1] !== head || !cmp || !step) return null;
	if (step[1] !== step[2] || step[1] !== cmp[1] || cmp[1] === cmp[2]) return null;
	return { from: loop.head + 1, to: tail[2], index: cmp[1], bound: cmp[2] };
}

const WRITES_NOTHING = /^(?:str|cmp|fcmp|b|b\.\w+|cbn?z|tbn?z)$/;

/** Run the loop's body, or null when it isn't one the lanes can do. */
function run_body(t: string[], shape: Shape): Body | null {
	const carried: string[] = [];
	for (;;) {
		const body = try_body(t, shape, carried);
		if (!body || body.carry === null) return body;
		// Start again, following the register it stopped at.
		if (body.carry[0] !== "x" || carried.length === MAX_TOTALS) return null;
		carried.push(body.carry);
	}
}

/** One go at it, following the registers in `carried`: null, or a body that
 *  stopped at another one (`carry`), or the finished one. */
function try_body(t: string[], shape: Shape, carried: string[]): Body | null {
	const written = new Set<string>();
	const walks = new Set<string>();
	for (let i = shape.from; i < shape.to; i++) {
		if (t[i] === "" || LABEL_RE.test(t[i])) continue;
		const walk = /\[(x\d+)\], #8$/.exec(t[i]);
		if (walk) {
			if (walks.has(walk[1])) return null;
			walks.add(walk[1]);
		}
		const m = /^(\S+) ([a-z]+\d+|[xw]zr)\b/.exec(t[i]);
		if (!m) {
			if (/^b(?:\.\w+)? /.test(t[i])) continue;
			return null;
		}
		if (WRITES_NOTHING.test(m[1])) continue;
		if (!REG.test(m[2])) return null;
		written.add(m[2]);
	}
	if (written.has(shape.index) || written.has(shape.bound)) return null;
	for (const r of walks) if (written.has(r) || r === shape.index || r === shape.bound) return null;
	const body = new Body(written, shape.index, carried);
	body.walks = walks;
	let length = 0;
	const reach = new Map<string, number>();
	const pending = new Map<string, { path: Mask; state: State }[]>();
	const jump = (to: string, path: Mask): void => {
		const list = pending.get(to) ?? [];
		list.push({ path, state: body.fork() });
		reach.set(to, Math.min(reach.get(to) ?? Infinity, length));
		pending.set(to, list);
	};
	try {
		for (let i = shape.from; i < shape.to; i++) {
			const line = t[i];
			if (line === "") continue;
			const label = LABEL_RE.exec(line);
			if (label) {
				const edges = pending.get(label[1]);
				if (edges) {
					pending.delete(label[1]);
					length = Math.min(body.path ? length : Infinity, reach.get(label[1])!);
					body.join(edges);
				}
				continue;
			}
			if (!body.path) return null;
			length++;
			const to = /^b ([\w.$]+)$/.exec(line);
			if (to) {
				jump(to[1], body.path);
				body.path = null;
				continue;
			}
			let taken: Mask | null = null;
			let target = "";
			const branch = /^b\.(\w+) ([\w.$]+)$/.exec(line);
			const zero = /^cb(n?)z (x\d+), ([\w.$]+)$/.exec(line);
			const sign = /^tb(n?)z (x\d+), #63, ([\w.$]+)$/.exec(line);
			if (branch) {
				taken = body.compare(branch[1]);
				target = branch[2];
			} else if (zero || sign) {
				const m = (zero ?? sign)!;
				const flags = body.state.flags;
				body.state.flags = {
					float: false,
					a: body.lane(m[2]),
					b: body.node("const", [], "0"),
				};
				taken = body.compare(zero ? (m[1] ? "ne" : "eq") : m[1] ? "lt" : "ge");
				body.state.flags = flags;
				target = m[3];
			}
			if (taken) {
				const path = body.path;
				const skip = body.both(path, taken);
				if (skip.table !== 0n) jump(target, skip);
				const rest = body.both(path, body.invert(taken));
				body.path = rest.table === 0n ? null : rest;
				continue;
			}
			body.run(line);
		}
	} catch (e) {
		if (e instanceof Refused) return body.carry === null ? null : body;
		throw e;
	}
	// Every path reached the step, and nothing jumps past it.
	if (pending.size > 0 || !body.path || body.path.node) return null;
	body.shortest = length;
	return body;
}

/** What each iteration does to a carried register. */
interface Total {
	reg: string;
	/** `cm…` for the larger (or `least`, the smaller) of the two. */
	op: string;
	least: boolean;
	term: Node;
}

/** What every iteration folds into the carried `reg`, or a refusal. */
function total_of(body: Body, reg: string): Total {
	const carry = body.node("carry", [], reg);
	const known = new Map<Node, boolean>();
	const has = (n: Node): boolean => {
		let h = known.get(n);
		if (h === undefined) known.set(n, (h = n === carry || n.args.some(has)));
		return h;
	};
	const end = body.state.regs.get(reg);
	if (end?.is !== "lane") return refuse();
	const n = end.node;
	if (n.op === "sel" && /^cm(?:g|h)/.test(n.args[0].op)) {
		const [m, a, b] = n.args;
		const [p, q] = m.args;
		if ((a === p && b === q) || (a === q && b === p)) {
			const term = a === carry ? b : a;
			if ((a === carry || b === carry) && !has(term)) {
				return { reg, op: m.op, least: a === q, term };
			}
		}
	}
	let op = "";
	const uses = (o: string): void => {
		if (op !== "" && op !== o) refuse();
		op = o;
	};
	const split = (n: Node): Node | null => {
		if (n === carry) return null;
		if (n.op === "add" || n.op === "sub" || n.op === "orr" || n.op === "eor") {
			const [a, b] = n.args;
			uses(n.op === "sub" ? "add" : n.op);
			if (has(a) && !has(b)) {
				const s = split(a);
				if (s) return body.node(n.op, [s, b]);
				return n.op === "sub" ? body.node("neg", [b]) : b;
			}
			if (has(b) && !has(a) && n.op !== "sub") {
				const s = split(b);
				return s ? body.node(n.op, [s, a]) : a;
			}
		}
		if (n.op === "sel" && !has(n.args[0])) {
			const [m, a, b] = [n.args[0], split(n.args[1]), split(n.args[2])];
			if (a && b) return body.node("sel", [m, a, b]);
			if (a) return body.node("and", [a, m]);
			if (b) return body.node("bic", [b, m]);
			return null;
		}
		return refuse();
	};
	const term = split(n) ?? refuse();
	return { reg, op, least: false, term };
}

/** Whether `n` reads a carried register. */
function reads_carry(n: Node, seen = new Set<Node>()): boolean {
	if (seen.has(n)) return false;
	seen.add(n);
	return n.op === "carry" || n.args.some((a) => reads_carry(a, seen));
}

/** The two-lane form of what the body stores, or null when it doesn't fit. */
class Emitter {
	out: string[] = [];
	before: string[] = [];
	uses = new Map<Node, number>();
	at = new Map<Node, number>();
	/** Registers of values that last the loop. */
	pinned = new Set<number>();
	count = 0;

	constructor(
		readonly body: Body,
		readonly free: number[],
		readonly temp: string,
		/** Where the pair at `offset`, or at `[base, #by]` without one, is. */
		readonly bases: Map<string, string>,
		readonly offset: string | null,
		/** Whether a float register can be spread over its own upper half. */
		readonly spreads: (n: number) => boolean,
	) {}

	by = 0;

	address(key: string): string {
		return `[${this.bases.get(key)}, ${this.offset ?? `#${this.by}`}]`;
	}

	/** Fold `from` into the total `into`. */
	fold(t: Total, into: number, from: number): void {
		if (t.op.startsWith("cm")) {
			const m = this.take();
			const [p, q] = t.least ? [into, from] : [from, into];
			this.out.push(`${t.op} v${m}.2d, v${p}.2d, v${q}.2d`);
			this.out.push(`bit v${into}.16b, v${from}.16b, v${m}.16b`);
			this.free.unshift(m);
			return;
		}
		const kind = BYTES.has(t.op) ? "16b" : "2d";
		this.out.push(`${t.op} v${into}.${kind}, v${into}.${kind}, v${from}.${kind}`);
	}

	/** Fold this pair's term into the total `into`. */
	total(t: Total, into: number): void {
		// Take away the mask rather than add 1 under it.
		const count =
			t.op === "add" &&
			t.term.op === "and" &&
			t.term.args[0].op === "const" &&
			t.term.args[0].of === "1" &&
			is_compare_mask(t.term.args[1]);
		const n = count ? t.term.args[1] : t.term;
		const r = this.value(n);
		this.fold(count ? { ...t, op: "sub" } : t, into, r);
		if (this.done(n)) this.release(n);
	}

	take(): number {
		return this.free.shift() ?? refuse();
	}

	want(n: Node): void {
		const seen = this.uses.get(n);
		this.uses.set(n, (seen ?? 0) + 1);
		if (seen === undefined) for (const a of n.args) this.want(a);
	}

	/** One use of `n` is done; whether that was the last. */
	done(n: Node): boolean {
		const left = this.uses.get(n)! - 1;
		this.uses.set(n, left);
		return left === 0 && !this.pinned.has(this.at.get(n)!);
	}

	release(n: Node): void {
		this.free.unshift(this.at.get(n)!);
	}

	/** Values that don't change, in registers before the loop. */
	pin(): void {
		for (const n of this.uses.keys()) {
			let r: number;
			if (n.op === "reg" && n.of[0] === "d") {
				const own = Number(n.of.slice(1));
				r = this.spreads(own) ? own : this.take();
				this.before.push(`dup v${r}.2d, v${own}.d[0]`);
			} else if (n.op === "reg") {
				r = this.take();
				this.before.push(`dup v${r}.2d, ${n.of}`);
			} else if (n.op === "const" && n.of === "0") {
				r = this.take();
				this.before.push(`movi v${r}.2d, #0`);
			} else if (n.op === "const") {
				const v = Number(n.of);
				if (v < -65535 || v > 65535) refuse();
				r = this.take();
				this.before.push(`mov ${this.temp}, #${v}`, `dup v${r}.2d, ${this.temp}`);
			} else if (n.op === "fconst") {
				r = this.take();
				this.before.push(
					/^#0(?:\.0*)?$/.test(n.of) ? `movi v${r}.2d, #0` : `fmov v${r}.2d, ${n.of}`,
				);
			} else if (n.op === "literal") {
				r = this.take();
				for (const l of n.of.split("\n")) this.before.push(l.replaceAll("#,", `${this.temp},`));
				this.before.push(`ldr d${r}, [${this.temp}]`, `dup v${r}.2d, v${r}.d[0]`);
			} else continue;
			this.at.set(n, r);
			this.pinned.add(r);
		}
	}

	value(n: Node): number {
		const held = this.at.get(n);
		if (held !== undefined) return held;
		for (const a of n.args) this.value(a);
		const args = n.args.map((a) => this.at.get(a)!);
		const last = new Set<Node>();
		for (const a of n.args) if (this.done(a)) last.add(a);
		let r: number;
		const reuse = (k: number): number | null => {
			const a = n.args[k];
			if (!last.has(a)) return null;
			last.delete(a);
			return this.at.get(a)!;
		};
		if (n.op === "load") {
			r = this.take();
			this.out.push(`ldr q${r}, ${this.address(n.of)}`);
		} else if (n.op === "sel") {
			// mask, taken, otherwise: over whichever is no longer needed.
			const [m, a, b] = args;
			const over_b = n.args[2] !== n.args[0] ? reuse(2) : null;
			const over_a = over_b === null && n.args[1] !== n.args[0] ? reuse(1) : null;
			const over_m = over_b === null && over_a === null ? reuse(0) : null;
			if (over_b !== null) {
				r = over_b;
				this.out.push(`bit v${r}.16b, v${a}.16b, v${m}.16b`);
			} else if (over_a !== null) {
				r = over_a;
				this.out.push(`bif v${r}.16b, v${b}.16b, v${m}.16b`);
			} else if (over_m !== null) {
				r = over_m;
				this.out.push(`bsl v${r}.16b, v${a}.16b, v${b}.16b`);
			} else {
				r = this.take();
				this.out.push(`mov v${r}.16b, v${b}.16b`, `bit v${r}.16b, v${a}.16b, v${m}.16b`);
			}
		} else if (n.op === "fmla" || n.op === "fmls") {
			const [a, x, y] = args;
			const over = n.args[0] !== n.args[1] && n.args[0] !== n.args[2] ? reuse(0) : null;
			if (over === null) {
				r = this.take();
				this.out.push(`mov v${r}.16b, v${a}.16b`);
			} else r = over;
			this.out.push(`${n.op} v${r}.2d, v${x}.2d, v${y}.2d`);
		} else {
			// Read before written: any argument's register will do.
			const k = n.args.findIndex((a) => last.has(a));
			r = k < 0 ? this.take() : reuse(k)!;
			const kind = BYTES.has(n.op) ? "16b" : "2d";
			const list = [r, ...args].map((v) => `v${v}.${kind}`).join(", ");
			this.out.push(`${n.op} ${list}${n.of ? `, #${n.of}` : ""}`);
		}
		for (const a of last) this.release(a);
		this.at.set(n, r);
		return r;
	}
}

function rewrite_loop(lines: string[], loop: Range, next_id: () => number): string[] | null {
	const t = lines.map(code);
	const shape = shape_of(t, loop);
	if (!shape) return null;
	const body = run_body(t, shape);
	if (!body) return null;
	const stores = [...body.state.memory].filter(([k, n]) => n !== body.node("load", [], k));
	if (stores.length === 0 && body.carried.length === 0) return null;
	let totals: Total[];
	try {
		totals = body.carried.map((r) => total_of(body, r));
	} catch (e) {
		if (e instanceof Refused) return null;
		throw e;
	}
	if (stores.some(([, n]) => reads_carry(n)) || totals.some((x) => reads_carry(x.term))) {
		return null;
	}
	// An element only some paths reach may not be there on the others.
	for (const k of body.buffers.keys()) if (body.reached.get(k) !== body.always) return null;

	const a = analyze_cfg(lines.join("\n"));
	if (!a) return null;
	// Written on some paths only: dead after the loop, or its value there
	// could be one a pair of lanes made.
	const after = live_after_lines(a)[loop.back];
	if (!after) return null;
	for (const r of body.written) {
		if (body.state.regs.has(r)) continue;
		if (r[0] === "x" ? xw_live(after, r) : named_outside(t, loop, r)) return null;
	}

	const id = next_id();
	// Pairs that store have to go one at a time.
	for (const pairs of stores.length > 0 ? [1] : [4, 2, 1]) {
		const out = try_pairs(lines, t, loop, shape, body, stores, totals, pairs, a, id);
		if (out) return out;
	}
	return null;
}

/** The loop with a vector one above it that does `pairs` pairs at a time. */
function try_pairs(
	lines: string[],
	t: string[],
	loop: Range,
	shape: Shape,
	body: Body,
	stores: [string, Node][],
	totals: Total[],
	pairs: number,
	a: Analysis,
	id: number,
): string[] | null {
	const spare = spare_registers(a, t, loop);
	if (spare.length < 3) return null;
	const [offset, last, temp] = spare.splice(0, 3);
	const before: string[] = [];
	const bases = new Map<string, string>();
	const setup: string[] = [];
	for (const b of body.buffers.values()) {
		if (b.off === 0 && !b.walks) {
			bases.set(b.key, b.reg);
			continue;
		}
		const r = spare.shift();
		if (!r || Math.abs(b.off) > 4095) return null;
		setup.push(
			b.walks
				? `sub ${r}, ${b.reg}, ${shape.index}, lsl #3`
				: `${b.off < 0 ? "sub" : "add"} ${r}, ${b.reg}, #${Math.abs(b.off)}`,
		);
		bases.set(b.key, r);
	}
	const skip = `Lscalar_${id}`;
	const top = `Lpairs_${id}`;
	before.push(`sub ${last}, ${shape.bound}, ${shape.index}`);
	before.push(`cmp ${last}, #${pairs > 1 ? MIN_PAIRS_TRIP : MIN_TRIP}`, `b.lo ${skip}`, ...setup);
	const keys = [...body.buffers.keys()];
	const stored = new Set(stores.map(([k]) => k));
	for (let i = 0; i < keys.length; i++) {
		for (let j = i + 1; j < keys.length; j++) {
			if (!stored.has(keys[i]) && !stored.has(keys[j])) continue;
			const [p, q] = [body.buffers.get(keys[i])!, body.buffers.get(keys[j])!];
			if (p.reg === q.reg) {
				if (Math.abs(p.off - q.off) < 16) return null;
				continue;
			}
			before.push(`sub ${temp}, ${bases.get(keys[i])}, ${bases.get(keys[j])}`);
			before.push(`add ${temp}, ${temp}, #15`, `cmp ${temp}, #30`, `b.ls ${skip}`);
		}
	}
	// Several pairs a time: a pointer steps through each buffer.
	const pointers = new Map<string, string>();
	if (pairs > 1) {
		for (const k of keys) {
			const own = bases.get(k)!;
			const r = own === body.buffers.get(k)!.reg ? spare.shift() : own;
			if (!r) return null;
			pointers.set(k, r);
		}
	}

	// Registers nothing needs across the loop's entry.
	const chunk = t.join("\n");
	const vector_named = new Set([...chunk.matchAll(/\b[vq](\d+)\b/g)].map((m) => Number(m[1])));
	const free = unnamed_fp(t);
	for (const r of body.written) {
		if (r[0] === "d" && body.state.regs.has(r)) free.push(Number(r.slice(1)));
	}
	const e = new Emitter(
		body,
		free,
		temp,
		pairs > 1 ? pointers : bases,
		pairs > 1 ? null : offset,
		(n) => !vector_named.has(n),
	);
	const kept: number[][] = [];
	const after: string[] = [];
	try {
		for (const [, n] of stores) e.want(n);
		for (const x of totals) e.want(x.term);
		e.pin();
		for (const x of totals) {
			const regs = Array.from({ length: pairs }, () => e.take());
			kept.push(regs);
			for (const v of regs) {
				e.before.push(x.op.startsWith("cm") ? `dup v${v}.2d, ${x.reg}` : `movi v${v}.2d, #0`);
			}
		}
		const uses = new Map(e.uses);
		const at = new Map(e.at);
		for (let pair = 0; pair < pairs; pair++) {
			e.uses = new Map(uses);
			e.at = new Map(at);
			e.by = pair * 16;
			for (const [k, n] of stores) {
				const r = e.value(n);
				// The element as it was, for whatever still wants it.
				const old = body.node("load", [], k);
				if ((e.uses.get(old) ?? 0) > 0) e.value(old);
				e.out.push(`str q${r}, ${e.address(k)}`);
				if (e.done(n)) e.release(n);
			}
			totals.forEach((x, i) => e.total(x, kept[i][pair]));
		}
		// Two lanes have to beat two trips along the shortest way through.
		if (e.out.length > body.shortest * 2 * pairs) return null;
		const loop_lines = e.out;
		e.out = after;
		totals.forEach((x, i) => {
			const regs = kept[i];
			for (let step = 1; step < pairs; step *= 2) {
				for (let k = 0; k + step < pairs; k += step * 2) e.fold(x, regs[k], regs[k + step]);
			}
			const high = e.take();
			e.free.unshift(high);
			const into = (from: number): void => {
				after.push(`fmov ${temp}, d${from}`);
				if (!x.op.startsWith("cm")) after.push(`${x.op} ${x.reg}, ${x.reg}, ${temp}`);
				else {
					const signed = x.op.startsWith("cmg");
					const cond = x.least ? (signed ? "lt" : "lo") : signed ? "gt" : "hi";
					after.push(`cmp ${temp}, ${x.reg}`, `csel ${x.reg}, ${temp}, ${x.reg}, ${cond}`);
				}
			};
			if (x.op === "add") {
				after.push(`addp d${high}, v${regs[0]}.2d`);
				into(high);
			} else {
				after.push(`mov d${high}, v${regs[0]}.d[1]`);
				into(regs[0]);
				into(high);
			}
		});
		e.out = loop_lines;
	} catch (err) {
		if (err instanceof Refused) return null;
		throw err;
	}

	const shift = Math.log2(pairs) + 1;
	before.push(
		...e.before,
		`sub ${last}, ${last}, #1`,
		`lsr ${last}, ${last}, #${shift}`,
		`lsl ${offset}, ${shape.index}, #3`,
		...[...pointers].map(([k, r]) => `add ${r}, ${bases.get(k)}, ${offset}`),
		`add ${last}, ${offset}, ${last}, lsl #${shift + 3}`,
		`${top}:`,
		...e.out,
		...[...pointers.values()].map((r) => `add ${r}, ${r}, #${pairs * 16}`),
		`add ${offset}, ${offset}, #${pairs * 16}`,
		`cmp ${offset}, ${last}`,
		`b.ne ${top}`,
		`asr ${shape.index}, ${offset}, #3`,
		...[...body.buffers.values()]
			.filter((b) => b.walks)
			.map((b) =>
				pairs > 1
					? `mov ${b.reg}, ${pointers.get(b.key)}`
					: `add ${b.reg}, ${bases.get(b.key)}, ${offset}`,
			),
		...after,
		`${skip}:`,
	);
	const out = lines.slice();
	out.splice(loop.head, 0, ...before);
	return out;
}

/** Whether FP register `r` is named anywhere but in the loop. */
function named_outside(t: string[], loop: Range, r: string): boolean {
	const name = new RegExp(`\\b[bhsdqv]${r.slice(1)}\\b`);
	return t.some((l, i) => (i <= loop.head || i > loop.back) && name.test(l));
}

/** How far above a loop its source-level vector loop's end may be. */
const TAIL_LINES = 40;

/** A loop neon_emit.ts left as the tail of its own. */
function is_tail(t: string[], loop: Range): boolean {
	for (let i = loop.head; i >= 0 && i > loop.head - TAIL_LINES; i--) {
		if (/^[.\w]*neon_\w*:$/.test(t[i])) return true;
	}
	return false;
}

/** Whether the loop stores an element, or reads some and keeps a total. */
function has_work(t: string[], loop: Range): boolean {
	let store = false;
	let load = false;
	let total = false;
	for (let i = loop.head + 1; i < loop.back; i++) {
		if (/^(?:ldr|str) [bhswq]\d|^(?:ld|st)[rp]\w* .*\[(?:x29|sp)\b/.test(t[i])) return false;
		store ||= /^str [xd]/.test(t[i]);
		load ||= /^ldr [xd]\d+, \[x\d+(?:, x\d+, lsl #3\]|\], #8)/.test(t[i]);
		total ||=
			/^(?:add|sub|orr|eor|cinc|csinc|csel) (x\d+), .*\b\1\b/.test(t[i]) && i < loop.back - 2;
	}
	return store || (load && total);
}

/** vectorize over lines: returns `input` itself when nothing changed. */
export function vectorize_lines(input: string[]): string[] {
	if (!vectorize_on) return input;
	const work = new Set<number>();
	for (const [start, end] of function_chunk_bounds(input)) {
		const t = input.slice(start, end).map(code);
		if (call_free_loops(t).some((l) => has_work(t, l) && shape_of(t, l) && !is_tail(t, l))) {
			work.add(start);
		}
	}
	if (work.size === 0) return input;
	let ids = 0;
	const next_id = (): number => ids++;
	return with_call_reads(input, () => {
		const out: string[] = [];
		let changed = false;
		for (const [start, end] of function_chunk_bounds(input)) {
			let chunk = input.slice(start, end);
			const tried = new Set<string>();
			while (work.has(start)) {
				const t = chunk.map(code);
				const next = call_free_loops(t).find(
					(l) =>
						!tried.has(t[l.head]) &&
						!t[l.head].startsWith("Lpairs_") &&
						has_work(t, l) &&
						shape_of(t, l) &&
						!is_tail(t, l),
				);
				if (!next) break;
				tried.add(t[next.head]);
				const moved = rewrite_loop(chunk, next, next_id);
				if (moved) {
					chunk = moved;
					changed = true;
				}
			}
			for (const l of chunk) out.push(l);
		}
		return changed ? out : input;
	});
}
