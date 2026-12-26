/**
 * Branch over an increment → conditional increment.
 *
 * A counting `if` (`if v >= 100 && v <= 600 { n += 1 }`) is emitted as a
 * branch around one add:
 *
 *     b.hi L                       cinc x16, x16, ls
 *     add x16, x16, #1      →    L:
 *   L:
 *
 * and the same with a zero or bit test:
 *
 *     cbz x0, L             →    cmp x0, #0
 *     add x16, x16, #1           cinc x16, x16, ne
 *   L:                         L:
 *
 *     tbz x0, #3, L         →    tst x0, #8
 *     add x16, x16, #1           cinc x16, x16, ne
 *   L:                         L:
 *
 * When the condition is data-dependent the branch mispredicts on about half
 * the iterations; `cinc` has no branch to mispredict (clang's form for the
 * same loop).
 *
 * A branch around one register move is a select the same way — the
 * `if x < best { best = x }` minimum, and a flag cleared on one path:
 *
 *     b.ge L                       csel x23, x0, x23, lt
 *     mov x23, x0           →    L:
 *   L:
 *
 *     b.ne L                       csel x26, xzr, x26, eq
 *     mov x26, #0           →    L:
 *   L:
 *
 * (`mov xD, #1` becomes `csinc xD, xD, xzr, <inverse>`.) x registers only:
 * a `mov wD, wS` zeroes xD's upper half, which a select that keeps the old
 * value would not.
 *
 * (`add xD, xS, #1` of another register becomes `csinc xD, xD, xS,
 * <inverse>`.)
 *
 * One or two instructions under a compare of two registers are worked out
 * either way, and only the result selected:
 *
 *     b.le L                       sub x0, x1, x0
 *     sub x0, x1, x0        →      add x9, x5, x0
 *     add x5, x5, x0               csel x5, x9, x5, gt
 *   L:                           L:
 *
 * An `if`/`else` with one instruction on each side, both computing the same
 * register, works out both and selects:
 *
 *     b.ge E                       sub x15, x3, x4
 *     sub x3, x3, x4               add x3, x3, x4
 *     b L                   →      csel x3, x15, x3, lt
 *   E:                           L:
 *     add x3, x3, x4
 *   L:
 *
 * When something else jumps to E (`if a && b { … } else { … }`), `b L` and
 * the else side stay for it.
 *
 * Soundness:
 * - Only the fall-through path changes: it now runs the `cinc` instead of
 *   the branch and the add, which together computed the same value. Other
 *   jumps to L are untouched, so L stays.
 * - `b.cc` already read the flags and `cinc` doesn't write them. The
 *   `cb*`/`tb*` forms add a `cmp`/`tst`, so the flags must be dead after L
 *   (the same forward walk as asm_zero_branch.ts).
 * - A side worked out either way (both, of an `if`/`else`) must be a plain register
 *   computation: no memory, no flags, nothing that can fault. The first
 *   side's scratch register is one the second doesn't name and that is dead
 *   after L.
 *
 * Kill-switch: `set_branch_cinc_enabled(false)`.
 */

import { flat_lines } from "../build_common/asm_lines.ts";
import { dead_from, flags_probe, LABEL_RE, type Probe, reg_probe } from "./asm_zero_branch.ts";

let branch_cinc_on = true;

export function branch_cinc_enabled(): boolean {
	return branch_cinc_on;
}

export function set_branch_cinc_enabled(enabled: boolean): void {
	branch_cinc_on = enabled;
}

const INVERSE: Record<string, string> = {
	eq: "ne",
	ne: "eq",
	hs: "lo",
	lo: "hs",
	cs: "cc",
	cc: "cs",
	mi: "pl",
	pl: "mi",
	vs: "vc",
	vc: "vs",
	hi: "ls",
	ls: "hi",
	ge: "lt",
	lt: "ge",
	gt: "le",
	le: "gt",
};

const COND_B_RE = /^b\.?(eq|ne|hs|lo|cs|cc|mi|pl|vs|vc|hi|ls|ge|lt|gt|le) (\S+)$/;
const CB_RE = /^(cbz|cbnz) (x\d+), (\S+)$/;
const TB_RE = /^(tbz|tbnz) (x\d+), #(\d+), (\S+)$/;
const INC_RE = /^add (x\d+), (x\d+), #1$/;
const MOV_RE = /^mov (x\d+), (x\d+|xzr|#0|#1)$/;

const JUMP_RE = /^b ([A-Za-z_.$][\w.$]*)$/;
// One 64-bit result from registers and immediates.
const PLAIN_RE =
	/^(add|sub|mul|and|orr|eor|lsl|lsr|asr|neg|mvn|mov) (x\d+), ((?:x\d+|xzr|#-?\w+)(?:, (?:x\d+|xzr|#-?\w+|(?:lsl|lsr|asr) #\d+))*)$/;
const SCRATCH = ["x15", "x14", "x13", "x12", "x11", "x10", "x9", "x7", "x6", "x5", "x4", "x3"];

/** How many instructions a side may work out for nothing. */
const MAX_SIDE = 2;

/** Two values from the data: which is larger is hard to predict. A test
 *  against a constant is mostly a rare case, better left to its branch. */
const REG_CMP_RE = /^cmp x\d+, x\d+$/;

/** An element read: the value it gives is data, and so is a test of it. */
const ELEMENT_RE = /^(ldrb|ldrh|ldr|ldrsb|ldrsh|ldrsw) ([xw]\d+), \[x\d+, x\d+(?:, lsl #\d)?\]$/;
const CONSTANT_CMP_RE = /^cmp x(\d+), #\d+$/;
const TEST_RE = /^(?:cmp|cmn|tst) x\d+, (?:x\d+|#-?\w+)$/;
const PICK_RE =
	/^(?:csel|csinc|csinv|csneg|cinc|cneg|cset) x\d+(?:, (?:x\d+|xzr)){0,2}, (?:eq|ne|hs|lo|cs|cc|mi|pl|vs|vc|hi|ls|ge|lt|gt|le)$/;
/** How far back the compare a branch reads may be. */
const READ_WITHIN = 4;
/** How far back the element a compare tests may have been read. */
const DATA_WITHIN = 8;
/** How many instructions the two sides of a branch may take together. */
const MAX_BOTH = 8;
const MAX_ROUNDS = 4;

/** A line this pass rewrote holds several instructions: a walk that meets one
 *  stops there, since a probe reads only the first. */
function one_line(probe: Probe): Probe {
	return (t, op) => (t.includes("\n") ? "live" : probe(t, op));
}

/** `if n > 0 { n -= 1 }`: a counter held inside a limit. */
function steps_itself(compare: string | undefined, body: string): boolean {
	const reg = compare && /^cmp (x\d+), #\d+$/.exec(compare)?.[1];
	return !!reg && new RegExp(`^(?:add|sub) ${reg}, ${reg}, #\\d+$`).test(body);
}

/** `d = cond ? yes : no`, each side a PLAIN_RE instruction computing `d`.
 *  `scratch` finds a register for the first side that `no` leaves alone. */
function select_sides(
	yes: string,
	no: string,
	d: string,
	cond: string,
	scratch: (avoid: string) => string | undefined,
): string[] | undefined {
	const yes_mov = MOV_RE.exec(yes);
	if (yes_mov && yes_mov[2] !== "#1" && yes_mov[2] !== d) {
		return [no, `csel ${d}, ${yes_mov[2] === "#0" ? "xzr" : yes_mov[2]}, ${d}, ${cond}`];
	}
	const no_mov = MOV_RE.exec(no);
	if (no_mov && no_mov[2] === "#1") return [yes, `csinc ${d}, ${d}, xzr, ${cond}`];
	if (no_mov && no_mov[2] !== d) {
		return [yes, `csel ${d}, ${d}, ${no_mov[2] === "#0" ? "xzr" : no_mov[2]}, ${cond}`];
	}
	const t = scratch(no);
	if (!t) return undefined;
	return [yes.replace(` ${d},`, ` ${t},`), no, `csel ${d}, ${t}, ${d}, ${cond}`];
}

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

/** branch_cinc over lines: returns `input` itself when nothing changed. */
export function branch_cinc_lines(input: string[]): string[] {
	if (!branch_cinc_on) return input;
	let out = input;
	// An `if` inside another's side goes first, then the outer one.
	for (let round = 0; round < MAX_ROUNDS; round++) {
		const next = select_round(out);
		if (next === out) break;
		out = next;
	}
	return out;
}

function select_round(input: string[]): string[] {
	let any = false;
	for (const line of input) {
		if ((line.includes("add ") && line.endsWith("#1")) || line.includes("mov x")) {
			any = true;
			break;
		}
	}
	if (!any) return input;
	const lines = input.slice();
	const labels = new Map<string, number>();
	const twice = new Set<string>();
	for (let i = 0; i < lines.length; i++) {
		const m = LABEL_RE.exec(code(lines[i]));
		if (!m) continue;
		if (labels.has(m[1])) twice.add(m[1]);
		labels.set(m[1], i);
	}
	for (const name of twice) labels.delete(name);
	const next_code = (from: number): number => {
		let j = from;
		while (j < lines.length && code(lines[j]) === "") j++;
		return j;
	};
	// Whether `target` is one of the labels starting at line `from` (a run
	// of labels with nothing but blank lines between).
	const lands_at = (from: number, target: string): number | undefined => {
		for (let k = from; k < lines.length; k++) {
			const t = code(lines[k]);
			if (t === "") continue;
			const m = LABEL_RE.exec(t);
			if (!m) return undefined;
			if (m[1] === target) return labels.get(target) === k ? k : undefined;
		}
		return undefined;
	};
	// The `if`/`else` whose first side is line `j` and whose second is at
	// `target`: the register both compute, the second's line and the label
	// they meet at. Nothing but `target` labels the second side.
	const if_else_at = (
		j: number,
		target: string,
	): { d: string; other: number; end: number } | undefined => {
		const yes = PLAIN_RE.exec(code(lines[j]));
		if (!yes) return undefined;
		const jump = next_code(j + 1);
		const to = jump < lines.length ? JUMP_RE.exec(code(lines[jump])) : null;
		const label = next_code(jump + 1);
		if (!to || labels.get(target) !== label) return undefined;
		const other = next_code(label + 1);
		const no = other < lines.length ? PLAIN_RE.exec(code(lines[other])) : null;
		if (!no || no[2] !== yes[2]) return undefined;
		const end = lands_at(other + 1, to[1]);
		return end === undefined ? undefined : { d: yes[2], other, end };
	};
	// The one or two plain computations from line `j` to `target`, which end in
	// a register a select can keep: what `if a > b { sum += a - b }` skips.
	const sum_at = (
		j: number,
		target: string,
	): { d: string; side: string[]; end: number } | undefined => {
		const side: string[] = [];
		let k = j;
		while (side.length < MAX_SIDE && PLAIN_RE.test(code(lines[k] ?? ""))) {
			side.push(code(lines[k]));
			k = next_code(k + 1);
		}
		const end = side.length ? lands_at(k, target) : undefined;
		if (end === undefined) return undefined;
		// These have shorter forms.
		if (side.length === 1 && (MOV_RE.test(side[0]) || INC_RE.test(side[0]))) return undefined;
		const d = PLAIN_RE.exec(side[side.length - 1])![2];
		if (side.slice(0, -1).some((l) => PLAIN_RE.exec(l)![2] === d)) return undefined;
		return { d, side, end };
	};
	/** The compare the branch at `i` reads, if nothing since changes what it
	 *  compared. */
	const compare_before = (i: number): string | undefined => {
		const since = new Set<string>();
		for (let k = i - 1, steps = 0; k >= 0 && steps <= READ_WITHIN; k--) {
			const t = code(lines[k]);
			if (t === "") continue;
			steps++;
			if (TEST_RE.test(t)) {
				return t.match(/x\d+/g)!.some((r) => since.has(r)) ? undefined : t;
			}
			const m = PLAIN_RE.exec(t) ?? ELEMENT_RE.exec(t);
			if (!m) return undefined;
			since.add(m[2].replace("w", "x"));
		}
		return undefined;
	};
	/** Whether `compare`, before line `i`, tests two registers or something
	 *  worked out from an element just read. */
	const tests_data = (i: number, compare: string | undefined): boolean => {
		if (!compare) return false;
		if (REG_CMP_RE.test(compare)) return true;
		let reg = CONSTANT_CMP_RE.exec(compare)?.[1];
		for (let k = i - 1, steps = 0; reg && k >= 0 && steps < DATA_WITHIN; k--) {
			const t = code(lines[k]);
			if (t === "") continue;
			if (LABEL_RE.test(t) || t.includes("\n") || JUMP_RE.test(t)) return false;
			steps++;
			const read = ELEMENT_RE.exec(t);
			if (read?.[2].slice(1) === reg) return true;
			const plain = PLAIN_RE.exec(t);
			if (plain?.[2].slice(1) === reg) reg = /x(\d+)/.exec(plain[3])?.[1];
			else if (!plain && !read && new RegExp(`^\\w+ [xw]${reg}, `).test(t) && !TEST_RE.test(t)) {
				return false;
			}
		}
		return false;
	};
	/** Whether the branch at `i` starts a side of one that tests data. */
	const nested_in_data = (i: number): boolean => {
		let k = i - 1;
		while (k >= 0 && code(lines[k]) === "") k--;
		return k > 0 && COND_B_RE.test(code(lines[k])) && tests_data(k, compare_before(k));
	};
	/** The computations from line `j` to the next jump or label in use. */
	const side_at = (j: number): { ops: string[]; next: number } | undefined => {
		const ops: string[] = [];
		let compared = false;
		for (let k = next_code(j); k < lines.length; k = next_code(k + 1)) {
			const t = code(lines[k]);
			const label = LABEL_RE.exec(t);
			if (label && references(label[1]) === 0) continue;
			if (label || JUMP_RE.test(t)) return { ops, next: k };
			const picks = PICK_RE.test(t);
			if (TEST_RE.test(t)) compared = true;
			else if (picks ? !compared : !PLAIN_RE.test(t)) return undefined;
			if (ops.push(t) > MAX_BOTH) return undefined;
		}
		return undefined;
	};
	/** Both sides of the branch at `i` worked out in spare registers, then a
	 *  select for each register they change. */
	const both_sides = (
		i: number,
		target: string,
		cond: string,
		compare: string,
		must_compare: boolean,
	): boolean => {
		const yes = side_at(i + 1);
		if (!yes) return false;
		let no: string[] = [];
		let end = lands_at(yes.next, target);
		const leaves = JUMP_RE.exec(code(lines[yes.next]));
		// Both ways go on to the same place: the jump stays.
		if (end === undefined && leaves?.[1] === target) end = yes.next;
		if (end === undefined) {
			const to = leaves;
			const label = to ? next_code(yes.next + 1) : -1;
			if (!to || labels.get(target) !== label || references(target) !== 1) return false;
			const side = side_at(label + 1);
			end = side && lands_at(side.next, to[1]);
			if (!side || end === undefined) return false;
			no = side.ops;
		}
		const all = [...yes.ops, ...no];
		if (yes.ops.length === 0 || all.length > MAX_BOTH) return false;
		// At a jump the walk starts with the jump itself.
		const after = leaves?.[1] === target ? end : end + 1;
		const dead = (r: string): boolean => dead_from(lines, labels, after, one_line(reg_probe(r)));
		const again = must_compare || all.some((t) => TEST_RE.test(t));
		if (again && !dead_from(lines, labels, after, one_line(flags_probe))) return false;
		const defs = (ops: string[]): string[] => [
			...new Set(ops.filter((t) => !TEST_RE.test(t)).map((t) => /x\d+/.exec(t)![0])),
		];
		const used = new Set(`${all.join(" ")} ${compare}`.match(/x\d+/g));
		const spare = SCRATCH.filter((x) => !used.has(x) && dead(x));
		const rename = (ops: string[]): { ops: string[]; to: Map<string, string> } | undefined => {
			const to = new Map<string, string>();
			const out: string[] = [];
			for (const t of ops) {
				const swap = (text: string): string => text.replace(/\bx\d+\b/g, (r) => to.get(r) ?? r);
				if (TEST_RE.test(t)) {
					out.push(swap(t));
					continue;
				}
				const [, op, d, rest] = /^(\w+) (x\d+), (.*)$/.exec(t)!;
				const reads = swap(rest);
				if (!to.has(d)) {
					const free = spare.pop();
					if (!free) return undefined;
					to.set(d, free);
				}
				out.push(`${op} ${to.get(d)}, ${reads}`);
			}
			return { ops: out, to };
		};
		const first = rename(yes.ops);
		const second = first && rename(no);
		if (!first || !second) return false;
		const outputs = [...new Set([...defs(yes.ops), ...defs(no)])].filter((r) => !dead(r));
		if (outputs.length === 0 || outputs.length > 2) return false;
		const selects = outputs.map((d) => {
			const a = first.to.get(d) ?? d;
			const b = second.to.get(d) ?? d;
			// A side that ends by adding one is the select's own increment.
			for (const [side, mine, other, holds] of [
				[second.ops, b, a, cond],
				[first.ops, a, b, INVERSE[cond]],
			] as const) {
				const last = side[side.length - 1];
				if (side.length === 1 && last === `mov ${mine}, #1`) {
					side.pop();
					return `csinc ${d}, ${other}, xzr, ${holds}`;
				}
				const inc = last ? INC_RE.exec(last) : null;
				if (inc?.[1] === mine && mine !== d) {
					side.pop();
					return `csinc ${d}, ${other}, ${inc[2]}, ${holds}`;
				}
			}
			return `csel ${d}, ${a}, ${b}, ${cond}`;
		});
		// The second select must not read what the first one wrote.
		if (selects.length === 2 && new RegExp(`, ${outputs[0]}\\b`).test(selects[1])) return false;
		const indent = lines[i].match(/^\s*/)?.[0] ?? "";
		const text = [...first.ops, ...second.ops, ...(again ? [compare] : []), ...selects];
		for (let k = i + 1; k < end; k++) {
			const label = LABEL_RE.exec(code(lines[k]));
			if (label && label[1] !== target && references(label[1]) > 0) continue;
			lines[k] = "";
		}
		if (labels.get(target) !== undefined && labels.get(target)! < end) labels.delete(target);
		lines[i] = text.map((x) => indent + x).join("\n");
		changed = true;
		return true;
	};
	let named: Map<string, number> | undefined;
	/** How many times `label` is named, besides where it is defined. */
	const references = (label: string): number => {
		if (!named) {
			named = new Map();
			for (const line of input) {
				for (const [name] of code(line).matchAll(/[A-Za-z_.$][\w.$]*/g)) {
					if (labels.has(name)) named.set(name, (named.get(name) ?? 0) + 1);
				}
			}
		}
		return (named.get(label) ?? 0) - 1;
	};
	let changed = false;
	/** What both sides of the branch at `i` start with moves above it. */
	const hoist = (i: number, target: string, tested: string | undefined): void => {
		const label = labels.get(target);
		if (label === undefined || label <= i || references(target) !== 1) return;
		let before = label - 1;
		while (before > i && code(lines[before]) === "") before--;
		// Nothing falls into the second side.
		if (!JUMP_RE.test(code(lines[before]))) return;
		const moved: string[] = [];
		for (;;) {
			const yes = next_code(i + 1);
			const no = next_code(label + 1);
			if (yes >= before || no >= lines.length) break;
			const t = code(lines[yes]);
			const m = PLAIN_RE.exec(t) ?? ELEMENT_RE.exec(t);
			if (!m || t !== code(lines[no]) || t.includes("\n")) break;
			if (tested && m[2].slice(1) === tested.slice(1)) break;
			moved.push(lines[yes]);
			lines[yes] = "";
			lines[no] = "";
		}
		if (moved.length === 0) return;
		lines[i] = [...moved, lines[i]].join("\n");
		changed = true;
	};
	for (let i = 0; i < lines.length; i++) {
		const jump = lines[i];
		const at = COND_B_RE.exec(code(jump)) ?? CB_RE.exec(code(jump)) ?? TB_RE.exec(code(jump));
		if (at) hoist(i, at[at.length - 1], at.length > 3 ? at[2] : undefined);
	}
	if (changed) {
		// The lines moved: start over from where they are now.
		return select_round(flat_lines(lines.filter((l, k) => l !== "" || input[k] === "")));
	}
	for (let i = 0; i < lines.length; i++) {
		const t = code(lines[i]);
		let target: string | undefined;
		let setup: string | undefined;
		let cond: string | undefined;
		const b = COND_B_RE.exec(t);
		const cb = b ? undefined : CB_RE.exec(t);
		const tb = b || cb ? undefined : TB_RE.exec(t);
		if (b) {
			target = b[2];
			cond = INVERSE[b[1]];
		} else if (cb) {
			target = cb[3];
			setup = `cmp ${cb[2]}, #0`;
			cond = cb[1] === "cbz" ? "ne" : "eq";
		} else if (tb) {
			const bit = Number(tb[3]);
			if (bit > 63) continue;
			target = tb[4];
			setup = `tst ${tb[2]}, #${(1n << BigInt(bit)).toString()}`;
			cond = tb[1] === "tbz" ? "ne" : "eq";
		} else {
			continue;
		}
		const j = next_code(i + 1);
		if (j >= lines.length) break;
		const body = code(lines[j]);
		const sides = if_else_at(j, target);
		if (sides) {
			const { d, other, end } = sides;
			const after = end + 1;
			if (setup && !dead_from(lines, labels, after, one_line(flags_probe))) continue;
			const select = select_sides(body, code(lines[other]), d, cond, (avoid) =>
				SCRATCH.find(
					(x) =>
						x !== d &&
						!new RegExp(`\\b[xw]${x.slice(1)}\\b`).test(avoid) &&
						dead_from(lines, labels, after, one_line(reg_probe(x))),
				),
			);
			if (!select) continue;
			const indent = lines[i].match(/^\s*/)?.[0] ?? "";
			lines[i] = setup ? `${indent}${setup}` : "";
			lines[j] = select.map((x) => `${indent}${x}`).join("\n");
			if (references(target) === 1) {
				for (let k = j + 1; k <= other; k++) lines[k] = "";
				labels.delete(target);
			}
			changed = true;
			continue;
		}
		const compare = b ? compare_before(i) : undefined;
		const data = tests_data(i, compare) || steps_itself(compare, body);
		const sum = data ? sum_at(j, target) : undefined;
		if (sum) {
			const { d, side, end } = sum;
			const dead = (r: string): boolean =>
				dead_from(lines, labels, end + 1, one_line(reg_probe(r)));
			const named = new RegExp(
				`\\b[xw](?:${side
					.join("\n")
					.match(/(?<=\bx)\d+\b/g)!
					.join("|")})\\b`,
			);
			const t = SCRATCH.find((x) => !named.test(x) && dead(x));
			const spare = side.slice(0, -1).every((l) => dead(PLAIN_RE.exec(l)![2]));
			if (!t || !spare) continue;
			const indent = lines[i].match(/^\s*/)?.[0] ?? "";
			const last = side[side.length - 1].replace(` ${d},`, ` ${t},`);
			const all = [...side.slice(0, -1), last, `csel ${d}, ${t}, ${d}, ${cond}`];
			lines[i] = "";
			for (let k = j; k < end; k++) if (!LABEL_RE.test(code(lines[k]))) lines[k] = "";
			lines[j] = all.map((x) => indent + x).join("\n");
			changed = true;
			continue;
		}
		// A branch inside another that is on its way to being a select.
		if (cb && nested_in_data(i) && both_sides(i, target, cond, setup!, true)) continue;
		const short = (INC_RE.test(body) || MOV_RE.test(body)) && lands_at(j + 1, target) !== undefined;
		if (data && !short && both_sides(i, target, cond, compare!, false)) continue;
		const inc = INC_RE.exec(body);
		const mov = inc ? undefined : MOV_RE.exec(body);
		let select: string;
		if (inc && inc[1] === inc[2]) {
			select = `cinc ${inc[1]}, ${inc[1]}, ${cond}`;
		} else if (inc) {
			select = `csinc ${inc[1]}, ${inc[1]}, ${inc[2]}, ${INVERSE[cond]}`;
		} else if (mov) {
			const [, d, src] = mov;
			if (src === "#1") select = `csinc ${d}, ${d}, xzr, ${INVERSE[cond]}`;
			else select = `csel ${d}, ${src === "#0" ? "xzr" : src}, ${d}, ${cond}`;
		} else {
			continue;
		}
		const at = lands_at(j + 1, target);
		if (at === undefined) continue;
		if (setup && !dead_from(lines, labels, at + 1, one_line(flags_probe))) continue;
		const indent = lines[i].match(/^\s*/)?.[0] ?? "";
		lines[i] = setup ? `${indent}${setup}` : "";
		lines[j] = `${indent}${select}`;
		changed = true;
	}
	return changed ? flat_lines(lines.filter((l, k) => l !== "" || input[k] === "")) : input;
}
