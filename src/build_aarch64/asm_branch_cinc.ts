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

/** A line this pass rewrote holds several instructions: a walk that meets one
 *  stops there, since a probe reads only the first. */
function one_line(probe: Probe): Probe {
	return (t, op) => (t.includes("\n") ? "live" : probe(t, op));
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
	const last_code = (from: number): string => {
		let j = from;
		while (j >= 0 && code(lines[j]) === "") j--;
		return j < 0 ? "" : code(lines[j]);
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
			if (setup && !dead_from(lines, labels, after, one_line(flags_probe), 0)) continue;
			const select = select_sides(body, code(lines[other]), d, cond, (avoid) =>
				SCRATCH.find(
					(x) =>
						x !== d &&
						!new RegExp(`\\b[xw]${x.slice(1)}\\b`).test(avoid) &&
						dead_from(lines, labels, after, one_line(reg_probe(x)), 0),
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
		const sum = b && REG_CMP_RE.test(last_code(i - 1)) ? sum_at(j, target) : undefined;
		if (sum) {
			const { d, side, end } = sum;
			const dead = (r: string): boolean =>
				dead_from(lines, labels, end + 1, one_line(reg_probe(r)), 0);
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
		if (setup && !dead_from(lines, labels, at + 1, one_line(flags_probe), 0)) continue;
		const indent = lines[i].match(/^\s*/)?.[0] ?? "";
		lines[i] = setup ? `${indent}${setup}` : "";
		lines[j] = `${indent}${select}`;
		changed = true;
	}
	return changed ? flat_lines(lines.filter((l, k) => l !== "" || input[k] === "")) : input;
}
