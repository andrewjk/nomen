import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { call_free_loops, type Range, spare_registers, unnamed_fp } from "./asm_field_licm.ts";
import { with_call_reads } from "./asm_leaf_param_regs.ts";
import { code } from "./asm_loop_carry.ts";

/**
 * Loops that add something up over bytes, sixteen at a time.
 *
 * asm_vectorize.ts takes loops over 8-byte elements, which fill a register
 * two at a time and never change width. A string's bytes go sixteen to a
 * register, but what is worked out from them needs more room:
 *
 *     L.top:                          ldr q0, [x12, x5]
 *       ldrb w1, [x12, x5]            ldr q1, [x16, x5]
 *       ldrb w0, [x12, x13]           uabd v0.16b, v0.16b, v1.16b
 *       sub x4, x1, x0           →    uaddlp v0.8h, v0.16b
 *       …                             uaddlp v0.4s, v0.8h
 *       csel x3, x15, x3, lt          uadalp v2.2d, v0.4s
 *
 * The body, one straight line once asm_branch_cinc.ts is done with it, is run
 * symbolically. Each value has a range, from the 0–255 of a byte up, which
 * picks the narrowest lanes that hold it: bytes (unsigned), 16 or 32 bits
 * (signed). The new loop goes above the scalar one, which stays as it was and
 * does the rest.
 *
 * Soundness:
 * - The loop stores nothing and leaves only by its last branch, so every
 *   iteration up to the last runs, and reads what the wide loads read.
 * - A value's range is worked out from its operands', so no lane overflows;
 *   one that could need more than 32 bits refuses the loop. Totals are kept
 *   in 64 bits and wrap as the register does.
 * - A register carried round the loop is the index or a total: each iteration
 *   adds to it, and nothing else reads it.
 * - At least one iteration is left for the scalar loop, so every other
 *   register it writes leaves it with the value it always had.
 * - The registers used are free: caller-saved ones holding nothing at the
 *   loop's entry, and FP ones the function never names.
 *
 * Kill-switch: `set_vectorize_bytes_enabled(false)`.
 */

let vectorize_bytes_on = true;

export function vectorize_bytes_enabled(): boolean {
	return vectorize_bytes_on;
}

export function set_vectorize_bytes_enabled(enabled: boolean): void {
	vectorize_bytes_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const X_RE = /^x(?:\d+|zr)$/;
/** Longer bodies than this aren't tried. */
const MAX_BODY = 60;

/** 8: unsigned bytes; 16 and 32: signed. */
type Width = 8 | 16 | 32;

interface Node {
	id: number;
	op: string;
	args: Node[];
	/** A buffer, an immediate or a shift. */
	of: string;
	low: number;
	high: number;
	/** The narrowest lanes it can be worked out in: they hold it and
	 *  everything it is made from. */
	width: Width;
}

/** What a register holds. */
type Value =
	/** `total` as it was at the top of the iteration (if any), plus `node`. */
	| { is: "lane"; total: string | null; node: Node }
	/** The index at the top of the iteration, plus `by`. */
	| { is: "index"; by: number }
	/** A register the loop leaves alone, plus `off`; plus the index. */
	| { is: "base"; reg: string; off: number }
	| { is: "element"; reg: string; off: number };

class Refused extends Error {}

function refuse(): never {
	throw new Refused();
}

function width_of(low: number, high: number): Width {
	if (low >= 0 && high <= 255) return 8;
	if (low >= -32768 && high <= 32767) return 16;
	if (low >= -2147483648 && high <= 2147483647) return 32;
	return refuse();
}

const ARRANGED = new Map<number, string>([
	[8, "16b"],
	[16, "8h"],
	[32, "4s"],
]);

/** The comparison `cond` makes: [op, whether its answer is turned round]. */
const CONDITIONS: Record<string, [string, boolean]> = {
	eq: ["eq", false],
	ne: ["eq", true],
	gt: ["gt", false],
	le: ["gt", true],
	ge: ["ge", false],
	lt: ["ge", true],
	hi: ["gt", false],
	ls: ["gt", true],
	hs: ["ge", false],
	lo: ["ge", true],
};

/** The body of one loop, run symbolically. */
class ByteBody {
	nodes = new Map<string, Node>();
	regs = new Map<string, Value>();
	totals = new Set<string>();
	flags: [Value, Value] | null = null;

	constructor(
		readonly written: Set<string>,
		readonly index: string,
	) {
		this.regs.set(this.index, { is: "index", by: 0 });
	}

	node(op: string, args: Node[], of: string, low: number, high: number, width?: Width): Node {
		const key = `${op}|${of}|${args.map((a) => a.id).join(",")}`;
		let n = this.nodes.get(key);
		if (!n) {
			const lanes = Math.max(width ?? width_of(low, high), ...args.map((a) => a.width)) as Width;
			n = { id: this.nodes.size, op, args, of, low, high, width: lanes };
			this.nodes.set(key, n);
		}
		return n;
	}

	constant(v: number): Node {
		return this.node("const", [], String(v), v, v);
	}

	add(a: Node, b: Node): Node {
		if (a.op === "const" && b.op === "const") return this.constant(a.low + b.low);
		if (is_zero(a)) return b;
		if (is_zero(b)) return a;
		return this.node("add", [a, b], "", a.low + b.low, a.high + b.high);
	}

	sub(a: Node, b: Node): Node {
		if (a === b) return this.constant(0);
		if (a.op === "const" && b.op === "const") return this.constant(a.low - b.low);
		if (is_zero(b)) return a;
		if (is_zero(a)) return this.node("neg", [b], "", -b.high, -b.low);
		return this.node("sub", [a, b], "", a.low - b.high, a.high - b.low);
	}

	mul(a: Node, b: Node): Node {
		const ends = [a.low * b.low, a.low * b.high, a.high * b.low, a.high * b.high];
		return this.node("mul", [a, b], "", Math.min(...ends), Math.max(...ends));
	}

	/** `a` where the last comparison was `cond`, `b` elsewhere. */
	select(cond: string, a: Value, b: Value): Value {
		if (a.is !== "lane" || b.is !== "lane" || a.total !== b.total) return refuse();
		return { is: "lane", total: a.total, node: this.choose(cond, a.node, b.node) };
	}

	choose(cond: string, a: Node, b: Node): Node {
		if (a === b) return a;
		const [l, r] = (this.flags ?? refuse()).map((v) => this.lane(v));
		const [op, turned] = CONDITIONS[cond] ?? refuse();
		// The unsigned conditions agree with the signed ones above zero.
		if (/^(?:hi|ls|hs|lo)$/.test(cond) && (l.low < 0 || r.low < 0)) return refuse();
		const [yes, no] = turned ? [b, a] : [a, b];
		if (op !== "eq") {
			// `l > r ? l - r : …`, also written as `d = l - r; d > 0 ? d : …`.
			const d = is_zero(r) ? l : this.nodes.get(`sub||${l.id},${r.id}`);
			if (d && yes === d) {
				const bytes = d.op === "sub" && d.args.every((x) => x.low >= 0 && x.high <= 255);
				if (is_zero(no) && bytes) return this.node("uqsub", d.args, "", 0, Math.max(0, d.high));
				const back = d.op === "sub" && no.op === "sub" && no.args[0] === d.args[1];
				if ((no.op === "neg" && no.args[0] === d) || (back && no.args[1] === d.args[0])) {
					const high = Math.max(Math.abs(d.low), Math.abs(d.high));
					if (bytes) return this.node("uabd", d.args, "", 0, high);
					return d.low >= 0 ? d : this.node("abs", [d], "", 0, high);
				}
			}
		}
		const mask = this.node(`cm${op}`, [l, r], "", -1, 0, 8);
		if (is_zero(no))
			return this.node("and", [yes, mask], "", Math.min(0, yes.low), Math.max(0, yes.high));
		if (is_zero(yes))
			return this.node("bic", [no, mask], "", Math.min(0, no.low), Math.max(0, no.high));
		return this.node(
			"sel",
			[mask, yes, no],
			"",
			Math.min(yes.low, no.low),
			Math.max(yes.high, no.high),
		);
	}

	read(r: string): Value {
		if (r === "xzr") return { is: "lane", total: null, node: this.constant(0) };
		if (!X_RE.test(r)) return refuse();
		const held = this.regs.get(r);
		if (held) return held;
		if (!this.written.has(r)) return { is: "base", reg: r, off: 0 };
		this.totals.add(r);
		return { is: "lane", total: r, node: this.constant(0) };
	}

	operand(o: string): Value {
		if (!o.startsWith("#")) return this.read(o);
		const v = Number(o.slice(1));
		if (!Number.isInteger(v) || Math.abs(v) > 65535) return refuse();
		return { is: "lane", total: null, node: this.constant(v) };
	}

	/** A value no total is part of. */
	lane(v: Value): Node {
		return v.is === "lane" && v.total === null ? v.node : refuse();
	}

	number(r: string): Node {
		return this.lane(this.operand(r));
	}

	sum(a: Value, b: Value, sign: 1 | -1): Value {
		if (a.is === "lane" && b.is === "lane") {
			if (b.total !== null && (a.total !== null || sign < 0)) return refuse();
			const node = sign > 0 ? this.add(a.node, b.node) : this.sub(a.node, b.node);
			return { is: "lane", total: a.total ?? b.total, node };
		}
		if (a.is === "lane" && sign > 0) return this.sum(b, a, 1);
		if (a.is === "lane") return refuse();
		if (b.is === "lane") {
			const by = sign * (this.lane(b).op === "const" ? b.node.low : refuse());
			return a.is === "index" ? { is: "index", by: a.by + by } : { ...a, off: a.off + by };
		}
		if (sign < 0) return refuse();
		if (a.is === "base" && b.is === "index")
			return { is: "element", reg: a.reg, off: a.off + b.by };
		if (b.is === "base" && a.is === "index")
			return { is: "element", reg: b.reg, off: b.off + a.by };
		return refuse();
	}

	run(line: string): void {
		const load = /^ldrb w(\d+), \[(x\d+)(?:, (x\d+|#-?\d+))?\]$/.exec(line);
		if (load) {
			const base = this.read(load[2]);
			const by = load[3] === undefined ? null : this.operand(load[3]);
			let of: string;
			let op = "load";
			if (by?.is === "base" && base.is === "base") {
				// The same byte every time.
				if (base.off !== 0 || by.off !== 0) refuse();
				of = `[${base.reg}, ${by.reg}]`;
				op = "splat";
			} else {
				const at = by ? this.sum(base, by, 1) : base;
				if (at.is === "element") of = `${at.reg},${at.off}`;
				else if (at.is === "base" && at.off >= 0 && at.off < 4096) {
					of = `[${at.reg}, #${at.off}]`;
					op = "splat";
				} else refuse();
			}
			const node = this.node(op, [], of, 0, 255);
			this.regs.set(`x${load[1]}`, { is: "lane", total: null, node });
			return;
		}
		const sp = line.indexOf(" ");
		const op = line.slice(0, sp);
		const o = line.slice(sp + 1).split(", ");
		if (op === "cmp" && o.length === 2) {
			this.flags = [this.operand(o[0]), this.operand(o[1])];
			return;
		}
		if (!/^x\d+$/.test(o[0])) refuse();
		this.regs.set(o[0], this.result(op, o));
	}

	result(op: string, o: string[]): Value {
		const plain = (node: Node): Value => ({ is: "lane", total: null, node });
		const one = plain(this.constant(1));
		const zero = plain(this.constant(0));
		const shape = `${op}/${o.length}`;
		if (shape === "mov/2") return this.operand(o[1]);
		if (shape === "neg/2")
			return plain(this.sub(zero.is === "lane" ? zero.node : refuse(), this.number(o[1])));
		if (shape === "add/3" || shape === "sub/3") {
			return this.sum(this.read(o[1]), this.operand(o[2]), op === "add" ? 1 : -1);
		}
		if (shape === "add/4" || shape === "sub/4") {
			const by = Number(/^lsl #(\d)$/.exec(o[3])?.[1] ?? refuse());
			const b = this.mul(this.number(o[2]), this.constant(1 << by));
			return this.sum(this.read(o[1]), plain(b), op === "add" ? 1 : -1);
		}
		if (shape === "mul/3") return plain(this.mul(this.number(o[1]), this.number(o[2])));
		if (shape === "madd/4" || shape === "msub/4") {
			const product = plain(this.mul(this.number(o[1]), this.number(o[2])));
			return this.sum(this.read(o[3]), product, op === "madd" ? 1 : -1);
		}
		if (shape === "lsl/3") {
			const by = Number(/^#(\d+)$/.exec(o[2])?.[1] ?? refuse());
			const n = this.number(o[1]);
			if (by > 14) refuse();
			return plain(this.node("shl", [n], String(by), n.low * 2 ** by, n.high * 2 ** by));
		}
		if (shape === "lsr/3" || shape === "asr/3") {
			const by = Number(/^#(\d+)$/.exec(o[2])?.[1] ?? refuse());
			const n = this.number(o[1]);
			if (by < 1 || by >= n.width || (op === "lsr" && n.low < 0)) refuse();
			return plain(this.node("shr", [n], String(by), n.low >> by, n.high >> by, n.width));
		}
		if (shape === "and/3") {
			const [a, b] = [this.number(o[1]), this.number(o[2])];
			if (a.low < 0 && b.low < 0) refuse();
			const high = Math.min(a.low < 0 ? Infinity : a.high, b.low < 0 ? Infinity : b.high);
			return plain(this.node("and", [a, b], "", 0, high));
		}
		if (shape === "csel/4") return this.select(o[3], this.read(o[1]), this.read(o[2]));
		if (shape === "cset/2") return this.select(o[1], one, zero);
		if (shape === "cinc/3") {
			const a = this.read(o[1]);
			return this.select(o[2], this.sum(a, one, 1), a);
		}
		if (shape === "csinc/4") {
			return this.select(o[3], this.read(o[1]), this.sum(this.read(o[2]), one, 1));
		}
		if (shape === "cneg/3") {
			const n = this.number(o[1]);
			return plain(this.choose(o[2], this.sub(this.constant(0), n), n));
		}
		return refuse();
	}
}

const is_zero = (n: Node): boolean => n.op === "const" && n.low === 0;

/** The loop's sums as vector code. */
class ByteEmitter {
	before: string[] = [];
	out: string[] = [];
	/** The registers a value is in, in order, by its lanes' width. */
	at = new Map<string, number[]>();

	/** Names handed out so far: `place` gives them registers. */
	names = 0;

	constructor(
		readonly temp: string,
		readonly address: (of: string) => string,
	) {}

	take(count: number): number[] {
		return Array.from({ length: count }, () => FIRST_NAME + this.names++);
	}

	/** `n` in lanes of `width`: sixteen of them, in one register or more. */
	value(n: Node, width: Width): number[] {
		const key = `${n.id},${width}`;
		let regs = this.at.get(key);
		if (!regs) this.at.set(key, (regs = this.make(n, width)));
		return regs;
	}

	make(n: Node, width: Width): number[] {
		const count = width / 8;
		const kind = ARRANGED.get(width)!;
		if (n.op === "const" || n.op === "splat") {
			const [r] = this.take(1);
			const w = `w${this.temp.slice(1)}`;
			if (is_zero(n)) this.before.push(`movi v${r}.2d, #0`);
			else {
				const get = n.op === "const" ? `mov ${w}, #${n.low}` : `ldrb ${w}, ${n.of}`;
				this.before.push(get, `dup v${r}.${kind}, ${w}`);
			}
			return Array.from({ length: count }, () => r);
		}
		if (n.width < width) {
			const half = (width / 2) as Width;
			const from = this.value(n, half);
			const long = half === 8 && !n.op.startsWith("cm") ? "ushll" : "sshll";
			const low = half === 8 ? "8b" : "4h";
			const regs = this.take(count);
			regs.forEach((r, i) => {
				const [name, part] = i % 2 ? [`${long}2`, ARRANGED.get(half)!] : [long, low];
				this.out.push(`${name} v${r}.${kind}, v${from[i >> 1]}.${part}, #0`);
			});
			return regs;
		}
		if (n.op === "load") {
			const [r] = this.take(1);
			this.out.push(`ldr q${r}, ${this.address(n.of)}`);
			return [r];
		}
		if (n.op === "mul" && width === 32 && n.args.every((a) => a.width <= 16)) {
			const [a, b] = n.args.map((x) => this.value(x, 16));
			const regs = this.take(4);
			regs.forEach((r, i) => {
				const [name, part] = i % 2 ? ["smull2", "8h"] : ["smull", "4h"];
				this.out.push(`${name} v${r}.4s, v${a[i >> 1]}.${part}, v${b[i >> 1]}.${part}`);
			});
			return regs;
		}
		const args = n.args.map((a) => this.value(a, width));
		const regs = this.take(count);
		const bits = /^(?:and|bic)$/.test(n.op) ? "16b" : kind;
		const op =
			n.op === "shr" || n.op === "cmgt" || n.op === "cmge"
				? { shr: ["ushr", "sshr"], cmgt: ["cmhi", "cmgt"], cmge: ["cmhs", "cmge"] }[n.op][
						width === 8 ? 0 : 1
					]
				: n.op;
		regs.forEach((r, i) => {
			const list = args.map((a) => a[i]);
			if (op === "sel") {
				const [m, a, b] = list;
				this.out.push(`mov v${r}.16b, v${m}.16b`, `bsl v${r}.16b, v${a}.16b, v${b}.16b`);
				return;
			}
			const names = [r, ...list].map((v) => `v${v}.${bits}`).join(", ");
			this.out.push(`${op} ${names}${n.of ? `, #${n.of}` : ""}`);
		});
		return regs;
	}
}

/** Numbers above the real registers'. */
const FIRST_NAME = 100;
const NAME_RE = /\b([vqd])(\d{3,})\b/g;

/** Give the names in `body` registers out of `free`: one that only the body
 *  uses gives its register up after its last line there. */
function place(
	before: string[],
	body: string[],
	after: string[],
	free: number[],
): [string[], string[], string[]] {
	const at = new Map<string, number>();
	const last = new Map<string, number>();
	const names = (l: string): string[] => [...l.matchAll(NAME_RE)].map((m) => m[2]);
	body.forEach((l, i) => names(l).forEach((n) => last.set(n, i)));
	const give = (l: string): string =>
		l.replace(NAME_RE, (_, kind, n) => {
			if (!at.has(n)) at.set(n, free.shift() ?? refuse());
			return `${kind}${at.get(n)}`;
		});
	const first = before.map(give);
	const kept = new Set([...before, ...after].flatMap(names));
	const middle = body.map((l, i) => {
		const line = give(l);
		for (const n of new Set(names(l))) {
			if (last.get(n) === i && !kept.has(n)) free.unshift(at.get(n)!);
		}
		return line;
	});
	return [first, middle, after.map(give)];
}

/** The names a straight-line body writes, or null when it isn't one. */
function writes_of(t: string[], loop: Range): Set<string> | null {
	const head = LABEL_RE.exec(t[loop.head])?.[1];
	if (!head || t[loop.back] !== `b.lt ${head}`) return null;
	const written = new Set<string>();
	let count = 0;
	let loads = false;
	for (let i = loop.head + 1; i < loop.back; i++) {
		if (t[i] === "" || LABEL_RE.test(t[i])) continue;
		if (++count > MAX_BODY || /^(?:b|b\.\w+|cbn?z|tbn?z|st\w+|ret|bl|blr|br) /.test(t[i]))
			return null;
		loads ||= t[i].startsWith("ldrb ");
		const m = /^(\S+) [xw](\d+)\b/.exec(t[i]);
		if (!m) return null;
		if (m[1] !== "cmp") written.add(`x${m[2]}`);
	}
	return loads ? written : null;
}

function rewrite_loop(lines: string[], loop: Range, id: number): string[] | null {
	const t = lines.map(code);
	const written = writes_of(t, loop);
	if (!written) return null;
	const body_lines = t.slice(loop.head + 1, loop.back).filter((l) => l !== "" && !LABEL_RE.test(l));
	for (const l of body_lines) {
		const step = /^add x\d+, (x\d+), #1$/.exec(l);
		if (!step || !written.has(step[1])) continue;
		try {
			const body = new ByteBody(written, step[1]);
			for (const line of body_lines) body.run(line);
			const made = emit(lines, t, loop, body, id, body_lines.length);
			return made;
		} catch (e) {
			if (e instanceof Refused) continue;
			throw e;
		}
	}
	return null;
}

function emit(
	lines: string[],
	t: string[],
	loop: Range,
	body: ByteBody,
	id: number,
	length: number,
): string[] {
	const next = body.regs.get(body.index)!;
	const [at, bound] = body.flags ?? refuse();
	if (next.is !== "index" || next.by !== 1 || at.is !== "index") return refuse();
	if (bound.is !== "base" || bound.off !== 0 || body.totals.size === 0) return refuse();
	const terms = [...body.totals].map((reg) => {
		const end = body.regs.get(reg);
		// Read but never written before the end is a total nothing changes.
		if (end?.is !== "lane" || end.total !== reg || end.node.op === "const") return refuse();
		return { reg, node: end.node };
	});

	const a = analyze_cfg(lines.join("\n")) ?? refuse();
	const spare = spare_registers(a, t, loop);
	if (spare.length < 2) refuse();
	const [end, temp] = spare.splice(0, 2);
	const setup: string[] = [];
	const bases = new Map<string, string>();
	const e = new ByteEmitter(temp, (of) => {
		let base = bases.get(of);
		if (!base) {
			const [reg, off] = [of.split(",")[0], Number(of.split(",")[1])];
			base = off === 0 ? reg : (spare.shift() ?? refuse());
			if (Math.abs(off) > 4095) refuse();
			if (off !== 0) setup.push(`${off < 0 ? "sub" : "add"} ${base}, ${reg}, #${Math.abs(off)}`);
			bases.set(of, base);
		}
		return `[${base}, ${body.index}]`;
	});
	const after: string[] = [];
	const clear: string[] = [];
	for (const { reg, node } of terms) {
		// Adding what is taken away needs no negation of its own.
		const less = node.op === "neg";
		const n = less ? node.args[0] : node;
		const width = n.width;
		let parts = e.value(n, width);
		let signed = width === 8 ? "u" : "s";
		let wide = width as number;
		const shapes = new Map(ARRANGED).set(64, "2d");
		while (wide < 32) {
			const to = e.take(parts.length);
			parts.forEach((p, i) =>
				e.out.push(`${signed}addlp v${to[i]}.${shapes.get(wide * 2)!}, v${p}.${shapes.get(wide)!}`),
			);
			parts = to;
			wide *= 2;
		}
		const sums = e.take(parts.length);
		sums.forEach((s, i) => {
			clear.push(`movi v${s}.2d, #0`);
			e.out.push(`${signed}adalp v${s}.2d, v${parts[i]}.4s`);
		});
		for (let step = 1; step < sums.length; step *= 2) {
			for (let k = 0; k + step < sums.length; k += step * 2) {
				after.push(`add v${sums[k]}.2d, v${sums[k]}.2d, v${sums[k + step]}.2d`);
			}
		}
		after.push(`addp d${sums[0]}, v${sums[0]}.2d`, `fmov ${temp}, d${sums[0]}`);
		after.push(`${less ? "sub" : "add"} ${reg}, ${reg}, ${temp}`);
	}
	// Sixteen lanes have to beat the scalar loop well.
	if (e.out.length + 3 > length * 8) refuse();

	const [first, middle, rest] = place([...e.before, ...clear], e.out, after, unnamed_fp(t));
	const top = `Lbytes_${id}`;
	const skip = `Lbytes_rest_${id}`;
	const out = lines.slice();
	out.splice(
		loop.head,
		0,
		// Another sixteen, and one more after them.
		`sub ${end}, ${bound.reg}, #${15 + at.by}`,
		`cmp ${body.index}, ${end}`,
		`b.ge ${skip}`,
		...setup,
		...first,
		`${top}:`,
		...middle,
		`add ${body.index}, ${body.index}, #16`,
		`cmp ${body.index}, ${end}`,
		`b.lt ${top}`,
		...rest,
		`${skip}:`,
	);
	return out;
}

/** vectorize_bytes over lines: returns `input` itself when nothing changed. */
export function vectorize_bytes_lines(input: string[]): string[] {
	if (!vectorize_bytes_on) return input;
	const work = new Set<number>();
	for (const [start, end] of function_chunk_bounds(input)) {
		const t = input.slice(start, end).map(code);
		if (!t.some((l) => l.startsWith("ldrb "))) continue;
		if (call_free_loops(t).some((l) => writes_of(t, l))) work.add(start);
	}
	if (work.size === 0) return input;
	let ids = 0;
	return with_call_reads(input, () => {
		const out: string[] = [];
		let changed = false;
		for (const [start, end] of function_chunk_bounds(input)) {
			let chunk = input.slice(start, end);
			const tried = new Set<string>();
			while (work.has(start)) {
				const t = chunk.map(code);
				const next = call_free_loops(t).find(
					(l) => !tried.has(t[l.head]) && !t[l.head].startsWith("Lbytes_") && writes_of(t, l),
				);
				if (!next) break;
				tried.add(t[next.head]);
				const moved = rewrite_loop(chunk, next, ids++);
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
