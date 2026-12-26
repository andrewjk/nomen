import { flat_lines } from "../build_common/asm_lines.ts";
import { is_panic_branch } from "./asm_classify.ts";
import { type Analysis, analyze_cfg, closed_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { live_before, xw_live } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";

/**
 * Values pushed across an inlined loop stay in a register.
 *
 * `total * 31 + ones(x)` holds the product on the stack while the inlined body
 * of `ones` runs, as it would around a call:
 *
 *     str x1, [sp, #-16]!                mov x9, x1
 *     …a loop…                     →     …a loop…
 *     ldr x1, [sp], #16                  mov x1, x9
 *
 * asm_push_pop.ts and asm_push_scratch.ts do this along a straight line; this
 * pass follows branches.
 *
 * Soundness:
 * - every path from the push is followed until it pops. Along the way nothing
 *   names sp and nothing calls (a path may leave for a panic, which reads
 *   neither), so each pop reads what the push wrote;
 * - every way to a line of the region comes from the region, so its pops
 *   belong to this push alone;
 * - the scratch register isn't named in the region and is dead at the push:
 *   nobody else's value is in it.
 *
 * Kill-switch: `set_push_loops_enabled(false)`.
 */

let push_loops_on = true;

export function set_push_loops_enabled(enabled: boolean): void {
	push_loops_on = enabled;
}

const SCRATCH = ["x9", "x10", "x11", "x12", "x13", "x14", "x15", "x8", "x7", "x6", "x5", "x4"];
const PUSH_RE = /^str (x(?:\d|1[0-7])), \[sp, #-16\]!$/;
const POP_RE = /^ldr (x(?:\d|1[0-7])), \[sp\], #16$/;
const LEAVES_RE = /\b(?:sp|wsp|svc|bl|blr|br|ret)\b/;

/** push_loops over lines: returns `input` itself when nothing changed. */
export function push_loops_lines(input: string[]): string[] {
	if (!push_loops_on) return input;
	const lines = input.slice();
	let changed = false;
	for (const [start, end, closed] of closed_chunk_bounds(input)) {
		if (!closed) continue;
		// A rewritten pair frees the one around it, whose region then names no sp.
		for (;;) {
			let any = false;
			for (let i = start; i < end && !any; i++) any = PUSH_RE.test(code(lines[i]));
			if (!any || !rewrite(lines, start, end)) break;
			changed = true;
		}
	}
	return changed ? flat_lines(lines) : input;
}

function rewrite(lines: string[], start: number, end: number): boolean {
	const t = lines.slice(start, end).map(code);
	const a = analyze_cfg(t.join("\n"));
	if (!a || a.lines.length !== t.length) return false;
	const preds: number[][] = a.blocks.map(() => []);
	a.blocks.forEach((b, i) => b.succ.forEach((s) => preds[s].push(i)));
	let changed = false;
	const taken = new Set<number>();
	for (let i = 0; i < t.length; i++) {
		const push = PUSH_RE.exec(t[i]);
		if (!push || a.line_block[i] < 0) continue;
		const region = follow(a, t, preds, i);
		// Both rewrites use what was live before either.
		if (!region || [...region.lines].some((l) => taken.has(l))) continue;
		const live = live_before(a, a.live_in, i, undefined, a.unread);
		const spare = SCRATCH.find((s) => s !== push[1] && !region.named.has(s) && !xw_live(live, s));
		if (!spare) continue;
		lines[start + i] = `mov ${spare}, ${push[1]}`;
		for (const p of region.pops) {
			lines[start + p] = `mov ${POP_RE.exec(t[p])![1]}, ${spare}`;
		}
		for (const l of region.lines) taken.add(l);
		taken.add(i);
		changed = true;
	}
	return changed;
}

/** What runs between the push at line `push` and its pops. */
function follow(
	a: Analysis,
	t: string[],
	preds: number[][],
	push: number,
): { pops: number[]; lines: Set<number>; named: Set<string> } | undefined {
	const pops: number[] = [];
	const seen = new Set<number>();
	const named = new Set<string>();
	const home = a.line_block[push];
	const entered = new Set<number>();
	const panics = (b: number): boolean =>
		t.slice(a.blocks[b].start, a.blocks[b].end + 1).some((l) => l.startsWith("b .Lpanic_"));
	const work: [number, number][] = [[home, push + 1]];
	while (work.length) {
		const [bi, from] = work.pop()!;
		let popped = false;
		for (let i = from; i <= a.blocks[bi].end; i++) {
			if (a.kind[i] !== "instr" || t[i] === "") continue;
			seen.add(i);
			for (const r of t[i].matchAll(/\b[xw](\d+)\b/g)) named.add(`x${r[1]}`);
			if (POP_RE.test(t[i])) {
				pops.push(i);
				popped = true;
				break;
			}
			if (is_panic_branch(t[i])) continue;
			if (!a.parsed[i] || LEAVES_RE.test(t[i])) return undefined;
		}
		if (popped) continue;
		if (a.blocks[bi].succ.length === 0) return undefined;
		for (const s of a.blocks[bi].succ) {
			// Back to the push: it would push again.
			if (s === home) return undefined;
			if (entered.has(s) || panics(s)) continue;
			entered.add(s);
			work.push([s, a.blocks[s].start]);
		}
	}
	for (const b of entered) {
		if (preds[b].some((p) => p !== home && !entered.has(p))) return undefined;
	}
	// A block that pops leaves the region there: nothing may come back in from it.
	const pop_blocks = new Set(pops.map((p) => a.line_block[p]));
	for (const b of entered) {
		if (preds[b].some((p) => pop_blocks.has(p))) return undefined;
	}
	return pops.length ? { pops, lines: seen, named } : undefined;
}
