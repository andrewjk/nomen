import { flat_lines } from "../build_common/asm_lines.ts";
import { analyze_cfg, closed_chunk_bounds, type Analysis } from "./asm_cycle_dead_moves.ts";
import { exact_defs } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";
import { dead_from, flags_probe, LABEL_RE, reg_probe } from "./asm_zero_branch.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Cheaper divides and remainders by a power of two.
 *
 * `n / 2^k` rounds toward zero, so a negative `n` needs a correction first
 * (constant_divide.ts), which a value that can't be negative doesn't:
 *
 *     asr x2, x5, #63
 *     add x2, x5, x2, lsr #60
 *     asr x0, x2, #4             →   lsr x0, x5, #4
 *
 *     asr x2, x5, #63
 *     add x2, x5, x2, lsr #60
 *     and x2, x2, #-16
 *     sub x0, x5, x2             →   and x0, x5, #15
 *
 * A remainder only compared with zero needs no correction for any `n`: the low
 * bits are zero or they aren't.
 *
 * Any other `n % 2` is the low bit, negated when `n` is negative:
 *
 *     and x0, x5, #1
 *     cmp x5, #0
 *     cneg x0, x0, lt
 *
 * Any other remainder takes the low bits of `n` or of `-n`, whichever isn't
 * negative. That is as many instructions, but each waits on fewer before it, which
 * tells where one remainder feeds the next (a random number generator's seed).
 * The last run does it, once nothing more can be learned of `n`:
 *
 *     negs x2, x5
 *     and x0, x5, #15
 *     and x2, x2, #15
 *     csneg x0, x0, x2, mi
 *
 * Which registers can't be negative is followed forwards through each
 * function: a register is known at a label when it is known on every way in.
 * Known even (`while n % 2 == 0`) is enough to halve without a correction.
 * It comes from what an instruction gives (a byte load, a mask, a logical
 * shift) and from the test a branch has passed (`while n > 0`). A counter that
 * was below something signed can take one more without wrapping.
 *
 * Kill-switch: `set_sign_fixups_enabled(false)`.
 */

let sign_fixups_on = true;

export function set_sign_fixups_enabled(enabled: boolean): void {
	sign_fixups_on = enabled;
}

const ASR_SIGN_RE = /^asr (x\d+), (x\d+), #63$/;
const ADD_BIAS_RE = /^add (x\d+), (x\d+), (x\d+), lsr #(\d+)$/;
const ASR_RE = /^asr (x\d+), (x\d+), #(\d+)$/;
const AND_RE = /^and (x\d+), (x\d+), #(-?\w+)$/;
const SUB_RE = /^sub (x\d+), (x\d+), (x\d+)$/;
const CMP_RE = /^cmp (x\d+), (x\d+|#-?\w+)$/;
const BRANCH_RE = /^(b\.\w+|b\w\w) ([\w.$]+)$/;
const BIT_BRANCH_RE = /^(tbn?z) (x\d+), #(0|63), ([\w.$]+)$/;
const ZERO_BRANCH_RE = /^cbn?z (x\d+), ([\w.$]+)$/;
const OP_RE = /^(\w+) ([xw])(\d+), (.*)$/;
const ALL = (1n << 64n) - 1n;

interface Facts {
	/** Registers whose signed value is at least 0. */
	positive: Set<string>;
	/** Registers whose signed value is below the largest one. */
	below: Set<string>;
	/** Registers with a clear low bit. */
	even: Set<string>;
}

const KEYS = ["positive", "below", "even"] as const;

function immediate(text: string): bigint | undefined {
	if (!/^#-?(?:0x[0-9a-fA-F]+|\d+)$/.test(text)) return undefined;
	return text[1] === "-" ? -BigInt(text.slice(2)) : BigInt(text.slice(1));
}

function is_positive(f: Facts, operand: string): boolean {
	const n = immediate(operand);
	if (n !== undefined) return n >= 0n && n < 1n << 63n;
	return operand === "xzr" || f.positive.has(operand);
}

/** Whether `op rest` can't give a negative 64-bit value. */
function gives_positive(f: Facts, op: string, rest: string): boolean {
	const args = rest.split(", ");
	switch (op) {
		case "mov":
			return args.length === 1 && is_positive(f, args[0]);
		case "and":
			return args.length === 2 && (is_positive(f, args[0]) || is_positive(f, args[1]));
		case "orr":
		case "eor":
		case "sdiv":
			return args.length === 2 && is_positive(f, args[0]) && is_positive(f, args[1]);
		case "udiv":
		case "asr":
			return args.length === 2 && is_positive(f, args[0]);
		case "lsr":
			return args.length === 2 && ((immediate(args[1]) ?? 0n) > 0n || is_positive(f, args[0]));
		case "csel":
			return args.length === 3 && is_positive(f, args[0]) && is_positive(f, args[1]);
		case "cset":
		case "clz":
			return true;
		case "ubfx":
			return args.length === 3 && (immediate(args[2]) ?? 64n) < 64n;
		case "add":
			return (
				args.length === 2 && args[1] === "#1" && f.positive.has(args[0]) && f.below.has(args[0])
			);
	}
	return false;
}

/** Follow one instruction. */
function step(f: Facts, t: string, i: number): void {
	const m = OP_RE.exec(t);
	const positive = !!m && (m[2] === "w" || gives_positive(f, m[1], m[4]));
	const below = m?.[1] === "mov" && (immediate(m[4]) !== undefined || f.below.has(m[4]));
	const instr = parse_asm_instruction_shared(t, i + 1);
	if (!instr || /^(?:bl|blr|svc|br|mrs|msr)\b/.test(t)) {
		for (const key of KEYS) f[key].clear();
		return;
	}
	const written: string[] = [];
	for (const d of exact_defs(instr)) written.push(d.replace(/^w/, "x"));
	for (const o of instr.operands) {
		if (o.kind === "mem" && (o.writeback !== undefined || o.postOffset !== undefined)) {
			written.push(o.base);
		}
	}
	for (const r of written) for (const key of KEYS) f[key].delete(r);
	if (written.length !== 1 || !m || written[0] !== `x${m[3]}`) return;
	// A narrow store or compare names a `w` register it doesn't write; only a
	// written one gets here.
	if (positive) f.positive.add(written[0]);
	if (below && immediate(m[4]) !== (1n << 63n) - 1n) f.below.add(written[0]);
}

const INVERSE: Record<string, string> = {
	eq: "ne",
	ne: "eq",
	lt: "ge",
	ge: "lt",
	gt: "le",
	le: "gt",
	lo: "hs",
	hs: "lo",
	cc: "hs",
	cs: "lo",
	hi: "ls",
	ls: "hi",
};

/** What `cmp left, right` proves where `cond` holds. */
function learn(f: Facts, left: string, right: string, cond: string): void {
	const n = immediate(right);
	const signed_above = cond === "gt" || cond === "ge" || cond === "eq";
	if (is_positive(f, right) && (signed_above || cond === "lo" || cond === "ls" || cond === "cc")) {
		f.positive.add(left);
	}
	if (n === -1n && cond === "gt") f.positive.add(left);
	if (n === undefined && f.positive.has(left) && (cond === "lt" || cond === "le")) {
		f.positive.add(right);
	}
	if (cond === "lt" || (n !== undefined && n < 1n << 62n && (cond === "le" || cond === "eq"))) {
		f.below.add(left);
	}
	if (n === undefined && cond === "gt") f.below.add(right);
}

const copy = (f: Facts): Facts => ({
	positive: new Set(f.positive),
	below: new Set(f.below),
	even: new Set(f.even),
});

function meet(into: Facts, other: Facts): boolean {
	let changed = false;
	for (const key of KEYS) {
		for (const r of into[key]) {
			if (!other[key].has(r)) {
				into[key].delete(r);
				changed = true;
			}
		}
	}
	return changed;
}

/** What is known at the top of each block; undefined for one never reached. */
function facts_at_blocks(a: Analysis, t: string[]): (Facts | undefined)[] {
	const labels = new Map<string, number>();
	t.forEach((l, i) => {
		const m = LABEL_RE.exec(l);
		if (m) labels.set(m[1], i);
	});
	const at: (Facts | undefined)[] = a.blocks.map(() => undefined);
	if (a.blocks.length === 0) return at;
	at[0] = { positive: new Set(), below: new Set(), even: new Set() };
	const work = [0];
	while (work.length) {
		const bi = work.pop()!;
		const f = copy(at[bi]!);
		let compare: [string, string] | undefined;
		let same: [string, string][] = [];
		let last = "";
		for (let i = a.blocks[bi].start; i <= a.blocks[bi].end; i++) {
			if (a.kind[i] !== "instr" || t[i] === "") continue;
			last = t[i];
			const cmp = CMP_RE.exec(last);
			if (cmp) {
				compare = [cmp[1], cmp[2]];
				continue;
			}
			if (BRANCH_RE.test(last)) continue;
			// Only a compare right before the branch counts.
			compare = undefined;
			if (/^(?:b|cbn?z|tbn?z) /.test(last)) continue;
			step(f, last, i);
			// `mov a, b`: what a branch proves of one holds for the other.
			const moved = /^mov (x\d+), (x\d+)$/.exec(last);
			const wrote = OP_RE.exec(last);
			if (moved) {
				same = same.filter((p) => !p.includes(moved[1]));
				if (moved[1] !== moved[2]) same.push([moved[1], moved[2]]);
			}
			if (!moved && (!wrote || !/^(?:str|cmp|tst)/.test(wrote[1]))) {
				same = same.filter((p) => !p.some((r) => new RegExp(`\\b[xw]${r.slice(1)}\\b`).test(last)));
			}
		}
		const branch = BRANCH_RE.exec(last);
		const bit = BIT_BRANCH_RE.exec(last);
		const target = branch?.[2] ?? bit?.[4];
		const line = target === undefined ? undefined : labels.get(target);
		const taken = line === undefined ? -1 : a.line_block[line];
		for (const to of new Set(a.blocks[bi].succ)) {
			const out = copy(f);
			// A branch to the next line proves nothing.
			if (taken >= 0 && taken !== bi + 1) {
				if (branch && compare) {
					const cond = branch[1].replace(/^b\.?/, "");
					const holds = to === taken ? cond : INVERSE[cond];
					if (holds) learn(out, compare[0], compare[1], holds);
				} else if (bit && (bit[1] === "tbz") === (to === taken)) {
					out[bit[3] === "0" ? "even" : "positive"].add(bit[2]);
				}
				for (const [x, y] of same) {
					for (const key of KEYS) {
						if (out[key].has(x)) out[key].add(y);
						if (out[key].has(y)) out[key].add(x);
					}
				}
			}
			const known = at[to];
			if (!known) at[to] = out;
			if (!known || meet(known, out)) work.push(to);
		}
	}
	return at;
}

/** sign_fixups over lines: returns `input` itself when nothing changed. */
export function sign_fixups_lines(input: string[]): string[] {
	return sign_fixups(input, false);
}

/** The same, with the remainders of values that may be negative done too. */
export function last_sign_fixups_lines(input: string[]): string[] {
	return sign_fixups(input, true);
}

function sign_fixups(input: string[], final: boolean): string[] {
	if (!sign_fixups_on) return input;
	const lines = input.slice();
	let changed = false;
	for (const [start, end, closed] of closed_chunk_bounds(input)) {
		let found = false;
		for (let i = start; i < end && !found; i++) found = ADD_BIAS_RE.test(code(input[i]));
		if (found && fix(lines, start, end, closed, final)) changed = true;
	}
	return changed ? flat_lines(lines.filter((l, i) => l !== "" || input[i] === "")) : input;
}

function fix(
	lines: string[],
	start: number,
	end: number,
	closed: boolean,
	final: boolean,
): boolean {
	const t = lines.slice(start, end).map(code);
	const labels = new Map<string, number>();
	t.forEach((l, i) => {
		const m = LABEL_RE.exec(l);
		if (m) labels.set(m[1], i);
	});
	const a = closed ? analyze_cfg(t.join("\n")) : null;
	const at = a ? facts_at_blocks(a, t) : [];
	const known = (key: (typeof KEYS)[number], reg: string, line: number): boolean => {
		const bi = a ? a.line_block[line] : -1;
		if (!a || bi < 0 || !at[bi]) return false;
		const f = copy(at[bi]);
		for (let i = a.blocks[bi].start; i < line; i++) {
			if (a.kind[i] === "instr" && t[i] !== "" && !CMP_RE.test(t[i])) step(f, t[i], i);
		}
		return f[key].has(reg);
	};
	const next = (from: number): number => {
		let i = from + 1;
		while (i < t.length && t[i] === "") i++;
		return i;
	};
	const dead = (reg: string, from: number): boolean => dead_from(t, labels, from, reg_probe(reg));
	const edits: [number, string][] = [];
	for (let i = 0; i < t.length; i++) {
		const sign = ASR_SIGN_RE.exec(t[i]);
		const bias_at = sign ? next(i) : i;
		const bias = ADD_BIAS_RE.exec(t[bias_at] ?? "");
		if (!bias) continue;
		const n = sign ? sign[2] : bias[2];
		if (bias[2] !== n || bias[3] !== (sign ? sign[1] : n)) continue;
		const k = 64 - Number(bias[4]);
		// The sign bit itself is the whole correction only for halves.
		if (k < 1 || k > 62 || (!sign && k !== 1)) continue;
		const temps = new Set([bias[1], ...(sign ? [sign[1]] : [])]);
		if (temps.has(n)) continue;
		const third = next(bias_at);
		const half = ASR_RE.exec(t[third] ?? "");
		if (half && half[2] === bias[1] && Number(half[3]) === k) {
			temps.delete(half[1]);
			// An even value halves exactly, whatever its sign.
			const op = known("positive", n, i) ? "lsr" : k === 1 && known("even", n, i) ? "asr" : "";
			if (!op) {
				// One shifted add is the whole correction for a half.
				if (sign && k === 1 && (sign[1] === bias[1] || dead(sign[1], third + 1))) {
					edits.push([i, ""], [bias_at, `add ${bias[1]}, ${n}, ${n}, lsr #63`]);
					i = third;
				}
				continue;
			}
			if (![...temps].every((r) => dead(r, third + 1))) continue;
			edits.push([i, ""], [bias_at, ""], [third, `${op} ${half[1]}, ${n}, #${k}`]);
			i = third;
			continue;
		}
		const mask = AND_RE.exec(t[third] ?? "");
		if (!mask || mask[2] !== bias[1]) continue;
		if ((BigInt.asUintN(64, immediate(`#${mask[3]}`) ?? 0n) ^ ALL) !== (1n << BigInt(k)) - 1n) {
			continue;
		}
		const last = next(third);
		const sub = SUB_RE.exec(t[last] ?? "");
		if (!sub || sub[2] !== n || sub[3] !== mask[1] || mask[1] === n) continue;
		temps.add(mask[1]);
		temps.delete(sub[1]);
		if (![...temps].every((r) => dead(r, last + 1))) continue;
		if (!known("positive", n, i) && !only_tested(t, labels, sub[1], last)) {
			const spare = [...temps].find((r) => r !== sub[1] && r !== n);
			if (k > 1 && final && sign && spare && dead_from(t, labels, last + 1, flags_probe)) {
				const low = (1n << BigInt(k)) - 1n;
				edits.push([i, `negs ${spare}, ${n}`], [bias_at, `and ${sub[1]}, ${n}, #${low}`]);
				edits.push([third, `and ${spare}, ${spare}, #${low}`]);
				edits.push([last, `csneg ${sub[1]}, ${sub[1]}, ${spare}, mi`]);
				i = last;
				continue;
			}
			// The low bit, with the sign of `n`.
			if (k !== 1 || sub[1] === n || !dead_from(t, labels, last + 1, flags_probe)) continue;
			edits.push([i, ""], [bias_at, `and ${sub[1]}, ${n}, #1`]);
			edits.push([third, `cmp ${n}, #0`], [last, `cneg ${sub[1]}, ${sub[1]}, lt`]);
			i = last;
			continue;
		}
		edits.push([i, ""], [bias_at, ""], [third, ""]);
		edits.push([last, `and ${sub[1]}, ${n}, #${(1n << BigInt(k)) - 1n}`]);
		i = last;
	}
	for (const [i, text] of edits) lines[start + i] = text;
	return edits.length > 0;
}

/** Whether the code after line `at` only asks if `reg` is zero. */
function only_tested(t: string[], labels: Map<string, number>, reg: string, at: number): boolean {
	const code_after = (from: number): number => {
		let i = from + 1;
		while (i < t.length && t[i] === "") i++;
		return i;
	};
	const test = code_after(at);
	const gone = (from: number): boolean => dead_from(t, labels, from, reg_probe(reg));
	const zero = ZERO_BRANCH_RE.exec(t[test] ?? "");
	if (zero) {
		const to = labels.get(zero[2]);
		return zero[1] === reg && to !== undefined && gone(test + 1) && gone(to);
	}
	if (t[test] !== `cmp ${reg}, #0`) return false;
	const use = code_after(test);
	const branch = /^b\.?(?:eq|ne) ([\w.$]+)$/.exec(t[use] ?? "");
	const flags_gone = (from: number): boolean => dead_from(t, labels, from, flags_probe);
	if (branch) {
		const to = labels.get(branch[1]);
		if (to === undefined) return false;
		return gone(use + 1) && gone(to) && flags_gone(use + 1) && flags_gone(to);
	}
	// `cset`, `csel`, `cinc`…: one reader, and `reg` itself isn't among its operands.
	const pick = /^c(?:set|sel|inc|sinc|neg) (x\d+), (?:.*, )?(?:eq|ne)$/.exec(t[use] ?? "");
	if (!pick || !flags_gone(use + 1)) return false;
	const reads = t[use].slice(t[use].indexOf(",") + 1);
	return !new RegExp(`\\b${reg}\\b`).test(reads) && (pick[1] === reg || gone(use + 1));
}
