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
 * Soundness:
 * - Only the fall-through path changes: it now runs the `cinc` instead of
 *   the branch and the add, which together computed the same value. Other
 *   jumps to L are untouched, so L stays.
 * - `b.cc` already read the flags and `cinc` doesn't write them. The
 *   `cb*`/`tb*` forms add a `cmp`/`tst`, so the flags must be dead after L
 *   (the same forward walk as asm_zero_branch.ts).
 *
 * Kill-switch: `set_branch_cinc_enabled(false)`.
 */

import { dead_from, flags_probe, LABEL_RE } from "./asm_zero_branch.ts";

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
		const inc = INC_RE.exec(body);
		const mov = inc ? undefined : MOV_RE.exec(body);
		let select: string;
		if (inc && inc[1] === inc[2]) {
			select = `cinc ${inc[1]}, ${inc[1]}, ${cond}`;
		} else if (mov) {
			const [, d, src] = mov;
			if (src === "#1") select = `csinc ${d}, ${d}, xzr, ${INVERSE[cond]}`;
			else select = `csel ${d}, ${src === "#0" ? "xzr" : src}, ${d}, ${cond}`;
		} else {
			continue;
		}
		const at = lands_at(j + 1, target);
		if (at === undefined) continue;
		if (setup && !dead_from(lines, labels, at + 1, flags_probe, 0)) continue;
		const indent = lines[i].match(/^\s*/)?.[0] ?? "";
		lines[i] = setup ? `${indent}${setup}` : "";
		lines[j] = `${indent}${select}`;
		changed = true;
	}
	return changed ? lines.filter((l, k) => l !== "" || input[k] === "") : input;
}
