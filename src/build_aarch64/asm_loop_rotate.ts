import { is_conditional_branch, line_ends_straight_line, line_op } from "./asm_classify.ts";

/**
 * Loop rotation for top-tested loops.
 *
 * Structured lowering puts a loop's test at the top:
 *
 *   L.while_7:
 *     cmp x23, x28            // header H
 *     b.ge L.end_while_7      // exit test
 *     …body…
 *     b L.while_7             // back-edge
 *   L.end_while_7:
 *
 * so every iteration runs the test plus an unconditional `b`. Rotation
 * copies the header to the bottom and turns the back-edge into the
 * inverted test:
 *
 *     cmp x23, x28            // entry copy (falls in from above)
 *     b.ge L.end_while_7
 *   L.while_7_rot:
 *     …body…
 *   L.while_7:                // the label moves to the bottom copy
 *     cmp x23, x28
 *     b.lt L.while_7_rot
 *   L.end_while_7:
 *
 * Soundness:
 * - The header H is a short straight-line run (no labels, branches, calls
 *   or raw/directive lines) ending in a `b.cond` / `cbz` / `cbnz` to an
 *   exit label that appears in the label run right after the back-edge —
 *   so the bottom copy's fall-through IS the exit.
 * - Every path that reached the old `Lh:` — the fall-in from above, the
 *   back-edge, a `continue` or any other jump to Lh — runs one copy of H
 *   followed by the same test with the same outcome: the entry copy for
 *   the fall-in, the bottom copy (which now owns the label) for every jump.
 *   H itself is unchanged text, so it reads and writes exactly what it did.
 * - The body may hold anything (labels, calls, nested loops); nothing in it
 *   can jump to the new `<Lh>_rot` label, which is fresh.
 * - Range: the inverted branch targets the loop top, so the body must sit
 *   within MAX_BODY_LINES (`b.cond`/`cb*` reach ±1 MiB). `tbz`/`tbnz`
 *   (±32 KiB) never rotate.
 *
 * Kill switch: `set_loop_rotate_enabled(false)` returns the text unchanged.
 */

let loop_rotate_on = true;

export function loop_rotate_enabled(): boolean {
	return loop_rotate_on;
}

export function set_loop_rotate_enabled(enabled: boolean): void {
	loop_rotate_on = enabled;
}

const MAX_HEADER = 6;
const MAX_BODY_LINES = 20000;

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

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const B_RE = /^b ([A-Za-z_.$][\w.$]*)$/;
const COND_B_RE = /^b\.(\w+) (\S+)$/;
const CB_RE = /^(cbz|cbnz) ([wx]\d+), (\S+)$/;
/** Header lines must be plain instructions: no control flow, calls, labels
 *  or directives. */
const HEADER_BAD_RE = /^\.|:$|^#|^\/\//;

const skip = (t: string): boolean => t === "" || t.startsWith("//");

export function rotate_loops_lines(input: string[]): string[] {
	if (!loop_rotate_on) return input;
	const label_line = new Map<string, number>();
	for (let i = 0; i < input.length; i++) {
		const m = LABEL_RE.exec(input[i].trim());
		if (m) label_line.set(m[1], i);
	}
	let out: string[] | null = null;
	for (let j = 0; j < input.length; j++) {
		const bm = B_RE.exec(input[j].trim());
		if (!bm) continue;
		const lh = bm[1];
		const h = label_line.get(lh);
		if (h === undefined || h >= j || j - h > MAX_BODY_LINES) continue;
		// A header label already moved by an earlier rotation is no longer
		// at the top.
		if (out && out[h] !== input[h]) continue;
		// Header: up to MAX_HEADER plain lines, then the exit test.
		const header: string[] = [];
		let k = h + 1;
		let test = -1;
		for (; k < j; k++) {
			const t = input[k].trim();
			if (skip(t)) continue;
			if (COND_B_RE.test(t) || CB_RE.test(t)) {
				test = k;
				break;
			}
			if (HEADER_BAD_RE.test(t) || header.length >= MAX_HEADER) break;
			// A conditional branch out of the header (`cmp x24, #0` / `beq
			// .end_while_N` ahead of the bound test) copies soundly: the copy
			// jumps to the same label. Any other transfer of control, or a
			// branch back to the head itself, ends the header.
			if (line_ends_straight_line(t)) {
				const op = line_op(t)!;
				if (!is_conditional_branch(op) || t.endsWith(` ${lh}`)) break;
			}
			header.push(t);
		}
		if (test < 0) continue;
		const tt = input[test].trim();
		let exit: string;
		let inverted: (target: string) => string;
		const cm = COND_B_RE.exec(tt);
		if (cm) {
			const inv = INVERSE[cm[1]];
			if (!inv) continue;
			exit = cm[2];
			inverted = (target) => `b.${inv} ${target}`;
		} else {
			const cb = CB_RE.exec(tt)!;
			exit = cb[3];
			const op = cb[1] === "cbz" ? "cbnz" : "cbz";
			inverted = (target) => `${op} ${cb[2]}, ${target}`;
		}
		if (exit === lh) continue;
		// The exit label must be in the label run right after the back-edge.
		let found = false;
		for (let q = j + 1; q < input.length; q++) {
			const u = input[q].trim();
			if (skip(u)) continue;
			const lm = LABEL_RE.exec(u);
			if (!lm) break;
			if (lm[1] === exit) {
				found = true;
				break;
			}
		}
		if (!found) continue;
		// The lines between the label and the test must be untouched (a
		// nested rotation never edits a header it does not own, but be safe).
		if (out) {
			let touched = false;
			for (let q = h; q <= test; q++) if (out[q] !== input[q]) touched = true;
			if (out[j] !== input[j]) touched = true;
			if (touched) continue;
		}
		out ??= input.slice();
		const rot = `${lh}_rot`;
		if (label_line.has(rot)) continue;
		out[h] = "";
		out[test] = `${tt}\n${rot}:`;
		out[j] = [`${lh}:`, ...header, inverted(rot)].join("\n");
	}
	return out ?? input;
}
