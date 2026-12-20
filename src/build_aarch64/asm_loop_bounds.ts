import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { call_free_loops, type Range, spare_registers } from "./asm_field_licm.ts";
import { exact_defs } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * One compare for a chain of bounds checks in a loop.
 *
 * Safe indexing spells every bound out, so a loop over several lists tests
 * the index against each length, and a checked index tests both ends:
 *
 *     while i < xs.length && i < ys.length { … }
 *     if t >= 0 && t < labels.length { … }
 *
 * Once the lengths sit in registers the loop doesn't write
 * (asm_field_licm.ts), one bound computed before the loop stands for all:
 *
 *     L.top:                               mov x4, x13
 *       cmp x6, x13                        cmp x4, x12
 *       b.ge L.end                         csel x4, x4, x12, lt
 *       cmp x6, x12                        cmp x6, x4
 *       b.ge L.end              →          b.ge L.end
 *       …                                  cmp x4, x10
 *       cmp x6, x10                        csel x4, x4, x10, lt
 *       b.lt L.top                       L.top:
 *     L.end:                               …
 *                                          cmp x6, x4
 *                                          b.lt L.top
 *                                        L.end:
 *
 * When the bottom test is `i >= 0`, the bound
 * is also raised to at least 0 and the compare is unsigned: `i <u n` is
 * `0 <= i < n` for any n >= 0. A `t >= 0 && t < n` pair inside the loop
 * becomes `t <u max(n, 0)` the same way.
 *
 * Soundness:
 * - The chain's tests read only the index and registers the loop never
 *   writes, sit directly under the header, and leave to the label the
 *   bottom test falls into. The header is reached only from the bottom test
 *   and from above, and both still run the whole chain first; the way in
 *   never ran the bottom test, and still doesn't.
 * - The new bound's register is caller-saved, not named in the loop and not
 *   live into it; the loop makes no call.
 * - The flags the removed compares set have no other reader: the next
 *   instruction on both ways out is checked not to read them.
 *
 * Kill-switch: `set_loop_bounds_enabled(false)`.
 */

let loop_bounds_on = true;

export function loop_bounds_enabled(): boolean {
	return loop_bounds_on;
}

export function set_loop_bounds_enabled(enabled: boolean): void {
	loop_bounds_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const CMP_RE = /^cmp (x\d+), (x\d+|#0)$/;
const COND_RE = /^b\.(\w+) ([\w.$]+)$/;
const MOV_RE = /^mov (x\d+), (x\d+)$/;
const READS_FLAGS_RE =
	/^(?:b\.\w+|b[a-z]{2}|cset|csetm|csel|cs?inc|cs?inv|cs?neg|fcsel|f?ccm[pn]|adcs?|sbcs?|ngcs?) /;

/** The next line with code on it, from `i` on. */
function next_code(t: string[], i: number): number {
	while (i < t.length && t[i] === "") i++;
	return i;
}

/** Whether the first instruction from `i` on (past labels) reads flags. */
function reads_flags(t: string[], i: number): boolean {
	let k = next_code(t, i);
	while (k < t.length && LABEL_RE.test(t[k])) k = next_code(t, k + 1);
	return k >= t.length || READS_FLAGS_RE.test(t[k]);
}

/** Registers (x names) written anywhere in the loop, or null when a line
 *  can't be read. */
function written_in(t: string[], loop: Range): Set<string> | null {
	const out = new Set<string>();
	for (let i = loop.head + 1; i <= loop.back; i++) {
		if (t[i] === "" || LABEL_RE.test(t[i])) continue;
		const instr = parse_asm_instruction_shared(t[i], 0);
		if (!instr) return null;
		for (const d of exact_defs(instr)) out.add(d.replace(/^w/, "x"));
	}
	return out;
}

/** A `cmp` + `b.<cond>` pair at line `i`. */
function test_at(
	t: string[],
	i: number,
): { reg: string; bound: string; cond: string; to: string; branch: number } | null {
	const cmp = CMP_RE.exec(t[i] ?? "");
	if (!cmp) return null;
	const branch = next_code(t, i + 1);
	const b = COND_RE.exec(t[branch] ?? "");
	return b ? { reg: cmp[1], bound: cmp[2], cond: b[1], to: b[2], branch } : null;
}

function rewrite_loop(lines: string[], loop: Range): string[] | null {
	const t = lines.map(code);
	// Nothing to merge without a test that leaves on `>=`: most loops stop
	// here, before the analysis.
	if (!t.slice(loop.head, loop.back).some((l) => l.startsWith("b.ge "))) return null;
	const written = written_in(t, loop);
	if (!written) return null;
	const out: string[] = lines.slice();
	const before: string[] = [];
	const a = analyze_cfg(lines.join("\n"));
	if (!a) return null;
	const spare = spare_registers(a, t, loop);
	const fixed = (r: string): boolean => r.startsWith("x") && !written.has(r);

	// The chain under the header.
	const header = LABEL_RE.exec(t[loop.head])![1];
	let cmp_line = loop.back - 1;
	while (cmp_line > loop.head && t[cmp_line] === "") cmp_line--;
	const bottom = test_at(t, cmp_line);
	const tests: { at: number; branch: number; bound: string; to: string }[] = [];
	const single = t.filter((l) =>
		new RegExp(`(?:^|[^\\w.$])${header.replace(/[.$]/g, "\\$&")}$`).test(l),
	);
	if (bottom && bottom.branch === loop.back && bottom.to === header && single.length === 1) {
		const signed = bottom.cond === "lt" && fixed(bottom.bound);
		const from_zero = bottom.cond === "ge" && bottom.bound === "#0";
		const ends = new Set<string>();
		for (let i = next_code(t, loop.back + 1); i < t.length; i = next_code(t, i + 1)) {
			const l = LABEL_RE.exec(t[i]);
			if (!l) break;
			ends.add(l[1]);
		}
		let i = next_code(t, loop.head + 1);
		if (signed || from_zero) {
			for (;;) {
				const c = test_at(t, i);
				if (!c || c.reg !== bottom.reg || c.cond !== "ge" || !ends.has(c.to)) break;
				if (!fixed(c.bound)) break;
				tests.push({ at: i, branch: c.branch, bound: c.bound, to: c.to });
				i = next_code(t, c.branch + 1);
			}
		}
		if (tests.length && spare.length && !reads_flags(t, i) && !reads_flags(t, loop.back + 1)) {
			const m = spare.shift()!;
			const bounds = [...new Set(tests.map((c) => c.bound))];
			before.push(`mov ${m}, ${bounds[0]}`);
			for (const b of bounds.slice(1)) {
				before.push(`cmp ${m}, ${b}`, `csel ${m}, ${m}, ${b}, lt`);
			}
			// The way in runs the chain but not the bottom test: that one
			// joins the bound after the entry check.
			before.push(`cmp ${bottom.reg}, ${m}`, `b.ge ${tests[0].to}`);
			if (from_zero) before.push(`cmp ${m}, #0`, `csel ${m}, ${m}, xzr, gt`);
			else if (!bounds.includes(bottom.bound)) {
				before.push(`cmp ${m}, ${bottom.bound}`, `csel ${m}, ${m}, ${bottom.bound}, lt`);
			}
			for (const c of tests) out[c.at] = out[c.branch] = "";
			out[cmp_line] = `cmp ${bottom.reg}, ${m}`;
			out[loop.back] = `b.${from_zero ? "lo" : "lt"} ${header}`;
		} else tests.length = 0;
	}

	// `t >= 0 && t < n` inside the loop.
	const raised = new Map<string, string>();
	for (let i = loop.head + 1; i < cmp_line; i++) {
		if (out[i] === "") continue;
		const low = test_at(t, i);
		if (!low || low.bound !== "#0" || low.cond !== "lt" || low.branch >= cmp_line) continue;
		const at = next_code(t, low.branch + 1);
		const high = test_at(t, at);
		if (!high || high.cond !== "ge" || high.to !== low.to || !fixed(high.bound)) continue;
		if (out[at] === "") continue;
		if (high.reg !== low.reg) {
			// The same value under two names: a copy right above.
			let p = i - 1;
			while (p > loop.head && t[p] === "") p--;
			const mov = MOV_RE.exec(t[p]);
			if (!mov || !(mov.includes(low.reg, 1) && mov.includes(high.reg, 1))) continue;
		}
		const target = t.indexOf(`${high.to}:`);
		if (target < 0 || reads_flags(t, target) || reads_flags(t, high.branch + 1)) continue;
		let n = raised.get(high.bound);
		if (!n) {
			n = spare.shift();
			if (!n) break;
			raised.set(high.bound, n);
			before.push(`cmp ${high.bound}, #0`, `csel ${n}, ${high.bound}, xzr, gt`);
		}
		out[i] = out[low.branch] = "";
		out[at] = `cmp ${high.reg}, ${n}`;
		out[high.branch] = `b.hs ${high.to}`;
	}
	if (before.length === 0) return null;
	// The new compares clobber flags set above the loop.
	if (reads_flags(t, loop.head + 1)) return null;
	out.splice(loop.head, 0, ...before);
	return out.filter((l, i) => l !== "" || i < loop.head);
}

/** loop_bounds over lines: returns `input` itself when nothing changed. */
export function loop_bounds_lines(input: string[]): string[] {
	if (!loop_bounds_on) return input;
	const out: string[] = [];
	let changed = false;
	for (const [start, end] of function_chunk_bounds(input)) {
		let chunk = input.slice(start, end);
		const tried = new Set<string>();
		for (;;) {
			const t = chunk.map(code);
			// Inner loops first: their chains are the ones that run most.
			const next = call_free_loops(t)
				.reverse()
				.find((l) => !tried.has(t[l.head]));
			if (!next) break;
			tried.add(t[next.head]);
			const moved = rewrite_loop(chunk, next);
			if (moved) {
				chunk = moved;
				changed = true;
			}
		}
		for (const l of chunk) out.push(l);
	}
	return changed ? out : input;
}
