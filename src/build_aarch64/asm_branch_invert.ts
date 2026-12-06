/**
 * Branch-over-branch inversion.
 *
 * Statement-at-a-time emission produces guard exits shaped
 *
 *     b.lt Lend_46          // skip the exit when the guard fails
 *     b    L.end_while_14   // the exit
 *   Lend_46:
 *
 * which runs two branches on the exit path and a taken branch on the
 * common path. Inverting the condition sends the conditional branch
 * straight to the exit and lets the common path fall through:
 *
 *     b.ge L.end_while_14
 *   Lend_46:
 *
 * The rule fires when a conditional branch (`b.cond`, `cbz`, `cbnz`) is
 * followed — blank and comment lines aside — by an unconditional `b L2`
 * and then a run of labels that contains the conditional's own target.
 * The label stays (other branches may name it).
 *
 * Range: `b.cond` / `cbz` / `cbnz` reach ±1 MiB where `b` reaches
 * ±128 MiB, so L2 must be defined within MAX_LINE_DISTANCE lines of the
 * branch (a few hundred KiB of code at most) — a far target or one not
 * defined in this text keeps the original pair. `tbz` / `tbnz` reach only
 * ±32 KiB, so they invert when L2 is within MAX_BIT_TEST_DISTANCE lines.
 */

let branch_invert_on = true;

export function branch_invert_enabled(): boolean {
	return branch_invert_on;
}

export function set_branch_invert_enabled(enabled: boolean): void {
	branch_invert_on = enabled;
}

const MAX_LINE_DISTANCE = 20000;
// `tbz` / `tbnz` reach ±32 KiB: a few KiB of lines at most.
const MAX_BIT_TEST_DISTANCE = 1500;

const INVERSE: Record<string, string> = {
	eq: "ne",
	ne: "eq",
	lt: "ge",
	ge: "lt",
	gt: "le",
	le: "gt",
	hi: "ls",
	ls: "hi",
	hs: "lo",
	lo: "hs",
	cs: "cc",
	cc: "cs",
	mi: "pl",
	pl: "mi",
	vs: "vc",
	vc: "vs",
};

const COND_B_RE = /^b\.(\w+) (\S+)$/;
const CB_RE = /^(cbz|cbnz) ([wx]\d+), (\S+)$/;
const TB_RE = /^(tbz|tbnz) ([wx]\d+, #\d+), (\S+)$/;
const B_RE = /^b (\S+)$/;
const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;

const skip = (t: string): boolean => t === "" || t.startsWith("//");

export function invert_branch_over_branch_lines(input: string[]): string[] {
	if (!branch_invert_on) return input;
	// Label definition lines (only plain `name:` lines count — a target must
	// be a real local definition to be proven near).
	const label_line = new Map<string, number>();
	let candidates = false;
	for (let i = 0; i < input.length; i++) {
		const t = input[i].trim();
		const m = LABEL_RE.exec(t);
		if (m) label_line.set(m[1], i);
		else if (!candidates && (t.startsWith("b.") || t.startsWith("cb") || t.startsWith("tb"))) {
			candidates = true;
		}
	}
	if (!candidates) return input;
	let out: string[] | null = null;
	for (let i = 0; i < input.length; i++) {
		const t = input[i].trim();
		let inverted: ((target: string) => string) | null = null;
		let reach = MAX_LINE_DISTANCE;
		let own_target: string;
		const cm = COND_B_RE.exec(t);
		if (cm) {
			const inv = INVERSE[cm[1]];
			if (!inv) continue;
			own_target = cm[2];
			inverted = (target) => `b.${inv} ${target}`;
		} else {
			const cb = CB_RE.exec(t);
			const tb = cb ? null : TB_RE.exec(t);
			if (cb) {
				own_target = cb[3];
				const op = cb[1] === "cbz" ? "cbnz" : "cbz";
				inverted = (target) => `${op} ${cb[2]}, ${target}`;
			} else if (tb) {
				own_target = tb[3];
				const op = tb[1] === "tbz" ? "tbnz" : "tbz";
				inverted = (target) => `${op} ${tb[2]}, ${target}`;
				reach = MAX_BIT_TEST_DISTANCE;
			} else continue;
		}
		let j = i + 1;
		while (j < input.length && skip(input[j].trim())) j++;
		if (j >= input.length) continue;
		const bm = B_RE.exec(input[j].trim());
		if (!bm) continue;
		const far = bm[1];
		let k = j + 1;
		let found = false;
		while (k < input.length) {
			const u = input[k].trim();
			if (skip(u)) {
				k++;
				continue;
			}
			const lm = LABEL_RE.exec(u);
			if (!lm) break;
			if (lm[1] === own_target) found = true;
			k++;
		}
		if (!found) continue;
		const def = label_line.get(far);
		if (def === undefined || Math.abs(def - i) > reach) continue;
		out ??= input.slice();
		out[i] = inverted(far);
		out[j] = "";
		i = j;
	}
	return out ?? input;
}
