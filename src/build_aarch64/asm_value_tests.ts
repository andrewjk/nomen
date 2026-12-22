import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { xw_live } from "./asm_liveness.ts";

/**
 * Two control-flow folds:
 *
 * 1. merge_value_tests_lines: a chain of equality tests whose arms each set
 *    one register to the tested value (or to a base plus it) becomes one
 *    unsigned range test — LLVM's switch-to-linear-map. The base-case idiom
 *    `if n == 0 { return 0 }` / `if n == 1 { return 1 }` is the common
 *    source; the arms may write any x register, not only the return value.
 *
 *        cbnz x23, L1                  cmp x23, #2
 *        add x0, x24, #0               b.hs L2
 *        b R                     →     add x0, x24, x23
 *      L1:                             b R
 *        cmp x23, #1                 L2:
 *        b.ne L2
 *        add x0, x24, #1
 *        b R
 *      L2:
 *
 *    Arm k produces `xA + k` (or `k`) in xD exactly when n == k, so the
 *    merged arm produces `xA + n` (or `n`) for every n in [0, m]:
 *    `(uint64)n < m + 1`. Every arm must write the same xD.
 *
 * 2. duplicate_loop_headers_lines: tail duplication for loops whose header
 *    test jumps INTO the body and falls through into an exit stub (the
 *    shape `rotate_loops_lines` can't rotate). The back-edge `b Lh` becomes
 *    a copy of the header chain, so each iteration runs one test instead of
 *    a test plus an unconditional branch.
 *
 *      Lh:                             Lh:
 *        cmp x23, #2                     cmp x23, #2
 *        b.hs Lb                         b.hs Lb
 *        add x0, x24, x23                add x0, x24, x23
 *        b R                             b R
 *      Lb:                     →       Lb:
 *        …body…                          …body…
 *        b Lh                            cmp x23, #2
 *                                        b.hs Lb
 *                                        add x0, x24, x23
 *                                        b R
 *
 *    The copied chain ends in an unconditional branch, so nothing falls out
 *    of the copy into the code after the old back-edge; labels inside the
 *    chain are renamed in the copy (only the copy jumps to them).
 *
 * Kill-switches: `set_value_tests_merge_enabled(false)`,
 * `set_loop_header_dup_enabled(false)`.
 */

let value_tests_merge_on = true;
let loop_header_dup_on = true;

export function set_value_tests_merge_enabled(enabled: boolean): void {
	value_tests_merge_on = enabled;
}

export function set_loop_header_dup_enabled(enabled: boolean): void {
	loop_header_dup_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const B_RE = /^b ([A-Za-z_.$][\w.$]*)$/;
const COND_B_RE = /^b\.(\w+) ([A-Za-z_.$][\w.$]*)$/;
const CB_RE = /^(cbz|cbnz) ([wx]\d+), ([A-Za-z_.$][\w.$]*)$/;
// Instructions that read the condition flags: neither fold may change the
// flags a join reads.
const FLAG_READ_RE =
	/^(b\.|csel|csinc|csinv|csneg|cset|csetm|cinc|cinv|cneg|adc|sbc|ccmp|ccmn|fcsel)/;

const text = (lines: string[], i: number): string => {
	const t = lines[i].trim();
	const c = t.indexOf("//");
	return c < 0 ? t : t.slice(0, c).trim();
};

/** Next non-blank line index at or after `i`. */
function next_line(lines: string[], i: number, end = lines.length): number {
	while (i < end && text(lines, i) === "") i++;
	return i;
}

/** How many times each label is named as an operand (not defined). */
function label_uses(lines: string[]): Map<string, number> {
	const uses = new Map<string, number>();
	for (let i = 0; i < lines.length; i++) {
		const t = text(lines, i);
		if (t === "" || LABEL_RE.test(t)) continue;
		for (const m of t.matchAll(/([A-Za-z_.$][\w.$]*)/g)) {
			uses.set(m[1], (uses.get(m[1]) ?? 0) + 1);
		}
	}
	return uses;
}

function label_lines(lines: string[]): Map<string, number> {
	const at = new Map<string, number>();
	for (let i = 0; i < lines.length; i++) {
		const m = LABEL_RE.exec(text(lines, i));
		if (m) at.set(m[1], i);
	}
	return at;
}

/** Whether the code at label `l` reads the flags before setting them. */
function label_reads_flags(lines: string[], at: Map<string, number>, l: string): boolean {
	const i = at.get(l);
	if (i === undefined) return true;
	let j = i + 1;
	for (; j < lines.length; j++) {
		const t = text(lines, j);
		if (t === "" || LABEL_RE.test(t)) continue;
		return FLAG_READ_RE.test(t);
	}
	return false;
}

/** Whether any of `regs` may be read from line `i` on. */
function live_at(lines: string[], i: number | undefined, regs: string[]): boolean {
	if (i === undefined) return true;
	const [start, end] = function_chunk_bounds(lines).find(([s, e]) => s <= i && i < e)!;
	const chunk = lines.slice(start, end);
	// A chain merged above holds several instructions in one entry.
	if (chunk.some((l) => l.includes("\n"))) return true;
	const a = analyze_cfg(chunk.join("\n"));
	const live = a?.live_in[a.line_block[i - start]];
	return !live || regs.some((r) => xw_live(live, r));
}

const MOV_RR_RE = /^mov (x\d+), (x\d+)$/;

interface Arm {
	/** The register the arm writes. */
	dest: string;
	/** The arm's value: `xA + k` (base set) or `k`. */
	base: string | null;
}

/** `add xD, xA, #k` / `mov xD, xA` (k = 0) / `mov xD, #k`. */
function arm_value(t: string, k: number): Arm | null {
	let m = /^add (x\d+), (x\d+), #(\d+)$/.exec(t);
	if (m && Number(m[3]) === k && m[2] !== m[1]) return { dest: m[1], base: m[2] };
	m = /^mov (x\d+), (x\d+)$/.exec(t);
	if (m && k === 0 && m[2] !== m[1]) return { dest: m[1], base: m[2] };
	m = /^mov (x\d+), #(\d+)$/.exec(t);
	if (m && Number(m[2]) === k) return { dest: m[1], base: null };
	return null;
}

export function merge_value_tests_lines(input: string[]): string[] {
	if (!value_tests_merge_on) return input;
	let out: string[] | null = null;
	let uses: Map<string, number> | null = null;
	let at: Map<string, number> | null = null;
	for (let i = 0; i < input.length; i++) {
		const lines = out ?? input;
		const t0 = text(lines, i);
		// Test 0: `cbnz xN, L1`, or `cmp xN, #0` + `b.ne L1`.
		let n: string;
		let next_label: string;
		let p: number;
		const cb = CB_RE.exec(t0);
		if (cb && cb[1] === "cbnz" && cb[2].startsWith("x")) {
			n = cb[2];
			next_label = cb[3];
			p = i + 1;
		} else {
			const cm = /^cmp (x\d+), #0$/.exec(t0);
			if (!cm) continue;
			const q = next_line(lines, i + 1);
			const bm = q < lines.length ? COND_B_RE.exec(text(lines, q)) : null;
			if (!bm || bm[1] !== "ne") continue;
			n = cm[1];
			next_label = bm[2];
			p = q + 1;
		}
		// The movs right before test 0: later arms may repeat them (dead
		// staging copies of xN) and drop them, since nothing between
		// changes either register.
		const pre_movs = new Set<string>();
		for (let q = i - 1; q >= 0; q--) {
			const t = text(lines, q);
			if (t === "") continue;
			const mm = MOV_RR_RE.exec(t);
			if (!mm || mm[2] !== n || mm[1] === "x0" || mm[1] === n) break;
			pre_movs.add(t);
		}
		// A copy only a later test has moves above test 0.
		const raised = new Set<string>();
		// Each arm's body and exit, from arm 0 on.
		let base: string | null | undefined;
		let dest: string | undefined;
		let exit: string | null = null;
		let k = 0;
		let cursor = p;
		let ok = true;
		for (;;) {
			const b0 = next_line(lines, cursor);
			const b1 = next_line(lines, b0 + 1);
			if (b1 >= lines.length) {
				ok = false;
				break;
			}
			const arm = arm_value(text(lines, b0), k);
			const bm = B_RE.exec(text(lines, b1));
			if (!arm || !bm) {
				ok = false;
				break;
			}
			if (base === undefined) base = arm.base;
			if (dest === undefined) dest = arm.dest;
			if (arm.base !== base || arm.base === n || arm.dest !== dest) {
				ok = false;
				break;
			}
			if (exit === null) exit = bm[1];
			if (bm[1] !== exit) {
				ok = false;
				break;
			}
			// Is there another arm? `L(k+1):` [movs] `cmp xN, #k+1` `b.ne L`.
			const l = next_line(lines, b1 + 1);
			const lm = l < lines.length ? LABEL_RE.exec(text(lines, l)) : null;
			if (!lm || lm[1] !== next_label) {
				ok = false;
				break;
			}
			let q = next_line(lines, l + 1);
			for (; q < lines.length; q = next_line(lines, q + 1)) {
				const t = text(lines, q);
				if (pre_movs.has(t)) continue;
				const mm = MOV_RR_RE.exec(t);
				if (!mm || mm[2] !== n || mm[1] === n) break;
				raised.add(t);
			}
			const cm = q < lines.length ? /^cmp (x\d+), #(\d+)$/.exec(text(lines, q)) : null;
			const q2 = next_line(lines, q + 1);
			const bn = cm && q2 < lines.length ? COND_B_RE.exec(text(lines, q2)) : null;
			if (!cm || cm[1] !== n || Number(cm[2]) !== k + 1 || !bn || bn[1] !== "ne") {
				// No further arm: the chain ends at `next_label`.
				break;
			}
			uses ??= label_uses(lines);
			if (uses.get(next_label) !== 1) {
				ok = false;
				break;
			}
			k++;
			next_label = bn[2];
			cursor = q2 + 1;
		}
		if (!ok || k < 1 || exit === null || base === undefined || dest === undefined) continue;
		at ??= label_lines(lines);
		const tail = at.get(next_label);
		if (tail === undefined || tail <= i) continue;
		if (label_reads_flags(lines, at, next_label) || label_reads_flags(lines, at, exit)) {
			continue;
		}
		const moved = [...raised].map((t) => MOV_RR_RE.exec(t)![1]);
		if (moved.length && (moved.includes(base ?? "") || live_at(lines, at.get(exit), moved))) {
			continue;
		}
		out ??= input.slice();
		for (let q = i; q < tail; q++) out[q] = "";
		out[i] = [
			...raised,
			`cmp ${n}, #${k + 1}`,
			`b.hs ${next_label}`,
			base === null ? `mov ${dest}, ${n}` : `add ${dest}, ${base}, ${n}`,
			`b ${exit}`,
		].join("\n");
		// Line numbers stay put (blanked in place); labels are unchanged
		// except the dropped ones, which nothing else names.
		uses = null;
	}
	return out ?? input;
}

const MAX_DUP_INSTRUCTIONS = 10;
const DUP_BAD_RE = /^(?:bl|blr|br|svc|tbz|tbnz|eret|brk|hlt)\b|^\.|^#/;
let dup_counter = 0;

export function duplicate_loop_headers_lines(input: string[]): string[] {
	if (!loop_header_dup_on) return input;
	let out: string[] | null = null;
	const at = label_lines(input);
	for (let j = 0; j < input.length; j++) {
		const bm = B_RE.exec(text(input, j));
		if (!bm) continue;
		const lh = bm[1];
		const h = at.get(lh);
		if (h === undefined || h >= j) continue;
		// The header chain: from the label to the body label Lb — the first
		// label after an unconditional exit that a test in the chain targets.
		const chain: number[] = [];
		const cond_targets = new Set<string>();
		let body = -1;
		let prev_uncond = false;
		let count = 0;
		let ok = true;
		for (let q = h + 1; q < j; q++) {
			const t = text(input, q);
			if (t === "") continue;
			const lm = LABEL_RE.exec(t);
			if (lm) {
				if (prev_uncond && cond_targets.has(lm[1])) {
					body = q;
					break;
				}
				chain.push(q);
				continue;
			}
			if (DUP_BAD_RE.test(t) || ++count > MAX_DUP_INSTRUCTIONS) {
				ok = false;
				break;
			}
			const cm = COND_B_RE.exec(t);
			const cb = CB_RE.exec(t);
			if (cm) cond_targets.add(cm[2]);
			if (cb) cond_targets.add(cb[3]);
			prev_uncond = B_RE.test(t) || t === "ret";
			chain.push(q);
		}
		if (!ok || body < 0 || chain.length === 0) continue;
		// Labels defined in the chain: renamed in the copy.
		const rename = new Map<string, string>();
		for (const q of chain) {
			const lm = LABEL_RE.exec(text(input, q));
			if (lm) rename.set(lm[1], `${lm[1]}_hd${dup_counter++}`);
		}
		const copy = chain.map((q) => {
			let t = text(input, q);
			for (const [from, to] of rename) {
				t = t.replace(new RegExp(`(^|[\\s,])${from.replace(/[.$]/g, "\\$&")}(?=:?$)`), `$1${to}`);
			}
			return t;
		});
		out ??= input.slice();
		if (out[j] !== input[j]) continue;
		out[j] = copy.join("\n");
	}
	return out ?? input;
}
