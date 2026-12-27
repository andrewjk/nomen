import { flat_lines } from "../build_common/asm_lines.ts";
import { analyze_cfg, closed_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { drop_unread_lines } from "./asm_late_dce.ts";
import { exact_defs } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";
import { dead_from, flags_probe, LABEL_RE } from "./asm_zero_branch.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Loads and range checks a block repeats from the code that leads to it.
 *
 * Source that tests an element and then uses it works it out twice, and a
 * checked read tests its index twice too:
 *
 *     if s.at(i) > s.at(i - 1) { total += s.at(i) - s.at(i - 1) }
 *
 *     ldrb w1, [x12, x6]                 ldrb w1, [x12, x6]
 *     ldrb w0, [x16, x6]                 ldrb w0, [x16, x6]
 *     cmp x1, x0                         cmp x1, x0
 *     b.le Lnext                   →     b.le Lnext
 *     ldrb w1, [x12, x6]                 sub x0, x1, x0
 *     ldrb w0, [x16, x6]
 *     sub x0, x1, x0
 *
 * Values are numbered along each path: a block starts from what every way in
 * agrees on (nothing at a loop's top, which its own end leads to). Two
 * instructions that do the same to the same numbers make the same value.
 *
 * - A load or arithmetic whose value a register still holds goes, or becomes
 *   a copy of that register. Any store, call or unknown instruction forgets every load.
 * - Either goes too when a register held the value on the way into the block
 *   and lost it since, if its own register is free until then: the copy moves
 *   to the block's start. (`if t.at(i) + 1 < v { v = t.at(i) + 1 }` works the
 *   sum out again in the register that held it.)
 * - `cmp i, n; b.hs L` goes when the path already passed the same test, and so
 *   do the signed tests of `i < 0 || i >= n`. A register known to hold a small
 *   constant is compared as that constant.
 *
 * Kill-switch: `set_value_reuse_enabled(false)`.
 */

let value_reuse_on = true;

export function set_value_reuse_enabled(enabled: boolean): void {
	value_reuse_on = enabled;
}

const PURE_RE =
	/^(add|sub|and|orr|eor|lsl|lsr|asr|mul|madd|msub|neg|mvn|smulh|umulh|sdiv|udiv|ubfx|sbfx|sxtw) ([xw])(\d+), ([^[\]=@!]+)$/;
const LOAD_RE = /^(ldr|ldur|ldrb|ldrh|ldrsb|ldrsh|ldrsw) ([xw])(\d+), \[([^\]=@]+)\]$/;
const LOAD_PAIR_RE = /^ldp x(\d+), x(\d+), \[(x\d+|sp)(?:, #(-?\d+))?\]$/;
const MOVE_RE = /^mov x(\d+), (x\d+|sp|xzr|#-?\d+)$/;
const COMPARE_RE = /^cmp (x\d+), (x\d+|#\d+)$/;
const RANGE_BRANCH_RE = /^b\.(hs|lo|hi|ls|lt|ge|gt|le) ([\w.$]+)$/;
/** For `cmp a, b; b.<cond>`: the comparison (u: unsigned, s: signed), whether its
 *  sides are swapped (b < a), and whether the branch is taken when it holds. */
const RANGE_CONDITIONS: Record<string, [kind: "u" | "s", swapped: boolean, taken: boolean]> = {
	lo: ["u", false, true],
	hs: ["u", false, false],
	hi: ["u", true, true],
	ls: ["u", true, false],
	lt: ["s", false, true],
	ge: ["s", false, false],
	gt: ["s", true, true],
	le: ["s", true, false],
};
/** Leaves memory and every general register it doesn't name first alone. */
const NO_STORE_RE =
	/^(?:cmp|cmn|tst|ccmp|ccmn|fcmpe?|csel|cset|cinc|c?negs?|csinc|csinv|csneg|b|cbn?z|tbn?z|movk?|movz|movn|adrp?|adds|subs|ands|bic|orn|clz|rbit|rev|sxt[bh]|uxt[bhw]|ubfiz|sbfiz|f\w+|scvtf|ucvtf|ldr\w*|ldur|ldp)(?:\.\w+)?(?: |$)/;
const MAX_IMMEDIATE = 4095;
const MAX_ROUNDS = 4;
/** Values carried past a join: enough for the code around it, and a bound on the
 *  work a very long function makes. */
const MAX_JOINED = 400;

interface Known {
	/** Register → value number. */
	regs: Map<string, string>;
	/** Expression over value numbers → value number. */
	values: Map<string, string>;
	/** `u a|b`: a < b unsigned; `s a|b`: a < b signed; with a `!`, not so. */
	facts: Set<string>;
	memory: number;
}

let counter = 0;
const fresh = (): string => `v${++counter}`;

function number_of(k: Known, reg: string): string {
	if (reg === "xzr") return "#0";
	let v = k.regs.get(reg);
	if (!v) k.regs.set(reg, (v = fresh()));
	return v;
}

/** Operand text with each register replaced by its value's number. */
function numbered(k: Known, text: string): string {
	return text.replace(/\b([xw])(\d+|zr)\b|\bsp\b/g, (all, w, n) =>
		all === "sp" ? number_of(k, "sp") : `${w === "w" ? "w:" : ""}${number_of(k, `x${n}`)}`,
	);
}

function holder(k: Known, value: string, not: string): string | undefined {
	for (const [reg, v] of k.regs) {
		if (v === value && reg !== not && /^x(?:[0-9]|1\d|2[0-8])$/.test(reg)) return reg;
	}
	return undefined;
}

function load_key(k: Known, op: string, view: string, address: string): string {
	const a = address.replace(/, #0$/, "").replace(/\s+/g, " ");
	return `${k.memory}:${op === "ldur" ? "ldr" : op} ${view} [${numbered(k, a)}]`;
}

/** Forget what `instr` may have changed. */
function forget(k: Known, t: string, instr: AsmInstruction | null): void {
	if (!instr || /^(?:bl|blr|svc|br|mrs|msr)\b/.test(t)) {
		k.regs.clear();
		k.memory = ++counter;
		return;
	}
	for (const d of exact_defs(instr)) {
		const m = /^[xw](\d+)$/.exec(d);
		if (m) k.regs.set(`x${m[1]}`, fresh());
		else if (d === "sp") k.regs.set("sp", fresh());
	}
	for (const o of instr.operands) {
		if (o.kind === "mem" && (o.writeback !== undefined || o.postOffset !== undefined)) {
			k.regs.set(o.base, fresh());
		}
	}
	if (/^(?:add|sub|mov) sp\b/.test(t)) k.regs.set("sp", fresh());
	if (!NO_STORE_RE.test(t) && !PURE_RE.test(t)) k.memory = ++counter;
}

/** Whether `a < b` (`kind`: unsigned or signed) is known to hold, known not to, or
 *  neither. */
function known_order(k: Known, kind: "u" | "s", a: string, b: string): boolean | undefined {
	if (k.facts.has(`${kind} ${a}|${b}`)) return true;
	if (k.facts.has(`!${kind} ${a}|${b}`)) return false;
	// From 0 up to a signed bound is below it unsigned too.
	if (kind === "u" && k.facts.has(`!s ${a}|#0`) && k.facts.has(`s ${a}|${b}`)) return true;
	return undefined;
}

/** What every one of `ways` knows. */
function common(ways: Known[]): Known {
	const [first, ...rest] = ways;
	const same = rest.every((w) => w.memory === first.memory);
	const k: Known = {
		regs: new Map(),
		values: new Map(),
		facts: new Set(),
		memory: same ? first.memory : ++counter,
	};
	for (const [reg, v] of first.regs) {
		if (rest.every((w) => w.regs.get(reg) === v)) k.regs.set(reg, v);
	}
	if (first.values.size <= MAX_JOINED) {
		for (const [key, v] of first.values) {
			if (rest.every((w) => w.values.get(key) === v)) k.values.set(key, v);
		}
	}
	for (const fact of first.facts) if (rest.every((w) => w.facts.has(fact))) k.facts.add(fact);
	return k;
}

/** value_reuse over lines: returns `input` itself when nothing changed. */
export function value_reuse_lines(input: string[]): string[] {
	if (!value_reuse_on) return input;
	let out = input;
	// A check that goes joins the blocks around it: look again.
	for (let round = 0; round < MAX_ROUNDS; round++) {
		const lines = out.slice();
		let changed = false;
		for (const [start, end, closed] of closed_chunk_bounds(out)) {
			if (closed && reuse(lines, start, end)) changed = true;
		}
		if (!changed) break;
		out = drop_unread_lines(flat_lines(lines));
	}
	return out;
}

function reuse(lines: string[], start: number, end: number): boolean {
	const chunk = lines.slice(start, end);
	if (!chunk.some((l) => LOAD_RE.test(code(l)))) return false;
	const a = analyze_cfg(chunk.join("\n"));
	if (!a) return false;
	const t = chunk.map(code);
	const labels = new Map<string, number>();
	t.forEach((l, i) => {
		const m = LABEL_RE.exec(l);
		if (m) labels.set(m[1], i);
	});
	const preds: number[][] = a.blocks.map(() => []);
	a.blocks.forEach((b, i) => b.succ.forEach((s) => preds[s].push(i)));
	const outs: (Known | undefined)[] = a.blocks.map(() => undefined);
	/** What a block's own branch proves on each way out. */
	const proves: ({ to: number; fact: string; otherwise: string } | undefined)[] = a.blocks.map(
		() => undefined,
	);
	let changed = false;
	const set = (i: number, text: string): void => {
		lines[start + i] = text;
		t[i] = text;
		changed = true;
	};
	for (let bi = 0; bi < a.blocks.length; bi++) {
		const block = a.blocks[bi];
		const ways: Known[] = [];
		for (const p of bi > 0 ? preds[bi] : []) {
			const out = outs[p];
			// A way in from further down (a loop) knows nothing yet, and both ways
			// out of one branch prove nothing.
			if (p >= bi || !out) {
				ways.length = 0;
				break;
			}
			const once = preds[bi].indexOf(p) === preds[bi].lastIndexOf(p);
			const facts = new Set(out.facts);
			if (once && proves[p]?.to === bi) facts.add(proves[p].fact);
			else if (once && proves[p]?.otherwise) facts.add(proves[p].otherwise);
			ways.push({ ...out, facts });
		}
		const before = ways.length > 0;
		const k: Known = !before
			? { regs: new Map(), values: new Map(), facts: new Set(), memory: ++counter }
			: ways.length > 1
				? common(ways)
				: { ...ways[0], regs: new Map(ways[0].regs), values: new Map(ways[0].values) };
		const on_entry = new Map(k.regs);
		const copies: string[] = [];
		let compare: { at: number; left: string; right: string } | undefined;
		for (let i = block.start; i <= block.end; i++) {
			if (a.kind[i] !== "instr" || t[i] === "") continue;
			const text = t[i];
			const move = MOVE_RE.exec(text);
			if (move) {
				const to = move[2];
				k.regs.set(`x${move[1]}`, to.startsWith("#") ? to : number_of(k, to));
				continue;
			}
			const load = LOAD_RE.exec(text);
			const pure = load ? null : PURE_RE.exec(text);
			const m = load ?? pure;
			if (m) {
				const reg = `x${m[3]}`;
				const key = load ? load_key(k, m[1], m[2], m[4]) : `${m[1]} ${m[2]} ${numbered(k, m[4])}`;
				const value = k.values.get(key);
				if (value !== undefined && k.regs.get(reg) === value) {
					set(i, "");
					continue;
				}
				const held = value !== undefined ? holder(k, value, reg) : undefined;
				if (held) {
					set(i, `mov ${reg}, ${held}`);
				} else if (value !== undefined && before && !holder(k, value, reg)) {
					const early = holder({ ...k, regs: on_entry }, value, reg);
					const named = new RegExp(`\\b[xw]${m[3]}\\b`);
					const taken = copies.some((c) => c.startsWith(`mov ${early},`));
					if (early && !taken && !t.slice(block.start, i).some((l) => named.test(l))) {
						set(i, "");
						copies.push(`mov ${reg}, ${early}`);
					}
				}
				const v = value ?? fresh();
				k.values.set(key, v);
				k.regs.set(reg, v);
				continue;
			}
			const pair = LOAD_PAIR_RE.exec(text);
			if (pair) {
				const at = Number(pair[4] ?? 0);
				const keys = [at, at + 8].map((o) => load_key(k, "ldr", "x", `${pair[3]}, #${o}`));
				const held = keys.map((key) => k.values.get(key));
				const regs = [`x${pair[1]}`, `x${pair[2]}`];
				if (regs.every((r, n) => held[n] !== undefined && k.regs.get(r) === held[n])) {
					set(i, "");
					continue;
				}
				regs.forEach((r, n) => {
					const v = held[n] ?? fresh();
					k.values.set(keys[n], v);
					k.regs.set(r, v);
				});
				continue;
			}
			const cmp = COMPARE_RE.exec(text);
			if (cmp) {
				const left = number_of(k, cmp[1]);
				let right = cmp[2];
				if (!right.startsWith("#")) {
					right = number_of(k, right);
					const n = right.startsWith("#") ? Number(right.slice(1)) : -1;
					if (n >= 0 && n <= MAX_IMMEDIATE) set(i, `cmp ${cmp[1]}, ${right}`);
				}
				compare = { at: i, left, right };
				continue;
			}
			const branch = RANGE_BRANCH_RE.exec(text);
			if (branch && compare && i === block.end) {
				const at = labels.get(branch[2]);
				const [kind, swapped, taken] = RANGE_CONDITIONS[branch[1]];
				const sides = [compare.left, compare.right];
				if (swapped) sides.reverse();
				const known = known_order(k, kind, sides[0], sides[1]);
				const only = t.slice(compare.at + 1, i).every((l) => l === "");
				if (known === !taken && only && dead_from(chunk, labels, i + 1, flags_probe)) {
					set(compare.at, "");
					set(i, "");
				} else if (at !== undefined && a.line_block[at] >= 0) {
					const fact = `${kind} ${sides[0]}|${sides[1]}`;
					const [on, off] = taken ? [fact, `!${fact}`] : [`!${fact}`, fact];
					proves[bi] = { to: a.line_block[at], fact: on, otherwise: off };
				}
				continue;
			}
			// These read a register, or none.
			if (/^(?:cbn?z|tbn?z|b|b\.\w+) /.test(text)) continue;
			if (/^(?:adds|subs|ands|bics|negs|cmp|cmn|tst|ccmp|ccmn|fcmpe?)\b/.test(text)) {
				compare = undefined;
			}
			forget(k, text, a.parsed[i] ?? parse_asm_instruction_shared(text, i + 1));
			if (/^(?:bl|blr|svc)\b/.test(text)) compare = undefined;
		}
		if (copies.length) {
			let first = block.start;
			while (a.kind[first] !== "instr") first++;
			lines[start + first] = [...copies, lines[start + first]].join("\n");
		}
		outs[bi] = k;
	}
	return changed;
}
