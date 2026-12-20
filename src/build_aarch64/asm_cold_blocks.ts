import { function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { code } from "./asm_loop_carry.ts";

/**
 * Rare updates move out of the loop's way.
 *
 * A loop that keeps the smallest (or largest) value so far updates it ever
 * less often, yet every other iteration has to branch around the update:
 *
 *     L.top:                          L.top:
 *       ldr x0, [x16, x26, lsl #3]      ldr x0, [x16, x26, lsl #3]
 *       cmp x0, x27                     cmp x0, x27
 *       b.ge Lend                       b.lt Lend_cold
 *       mov x27, x0                   Lend:
 *       str x0, [x16, x23, lsl #3]      …
 *     Lend:                    →        b.lo L.top
 *       …                               …
 *       b.lo L.top                      ret
 *       …                             Lend_cold:
 *       ret                             mov x27, x0
 *                                       str x0, [x16, x23, lsl #3]
 *                                       b Lend
 *
 * A taken branch ends the group of instructions the core fetches in one
 * cycle, so a short loop with two of them runs at half the rate.
 *
 * The update is recognised by what it does: the block under an ordered
 * compare sets one compared register to the other. (Updates that only do
 * that are already selects.)
 *
 * The block is straight-line code entered only from the branch above it
 * and leaves to the label below it, so where it sits changes nothing. It
 * goes after the next instruction that never falls through.
 *
 * Kill-switch: `set_cold_blocks_enabled(false)`.
 */

let cold_blocks_on = true;

export function cold_blocks_enabled(): boolean {
	return cold_blocks_on;
}

export function set_cold_blocks_enabled(enabled: boolean): void {
	cold_blocks_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const JUMP_RE = /^(?:b|b\.\w+|cbn?z|tbn?z)\b.*?([A-Za-z_.$][\w.$]*)$/;
const LEAVES_RE = /^(?:b|b\.\w+|b[a-z]{2}|cbn?z|tbn?z|br|ret|svc)\b/;
const COMPARE_RE = /^f?cmp ([xwd]\d+), ([xwd]\d+)$/;
/** No pc-relative literals or data among what moves. */
const MOVABLE_RE = /^[a-z][a-z0-9.]* [^A-Z_]*$/;
const MAX_BLOCK = 8;
const INVERSE: Record<string, string> = {
	lt: "ge",
	ge: "lt",
	gt: "le",
	le: "gt",
	lo: "hs",
	hs: "lo",
	hi: "ls",
	ls: "hi",
	mi: "pl",
	pl: "mi",
};

/** cold_blocks over lines: returns `input` itself when nothing changed. */
export function cold_blocks_lines(input: string[]): string[] {
	if (!cold_blocks_on) return input;
	const out: string[] = [];
	let changed = false;
	// Blocks waiting for the end of the code they came from.
	let waiting: string[] = [];
	for (const [start, end] of function_chunk_bounds(input)) {
		const t = input.slice(start, end).map(code);
		const at = new Map<string, number>();
		for (let i = 0; i < t.length; i++) {
			const l = LABEL_RE.exec(t[i]);
			if (l) at.set(l[1], i);
		}
		// Lines inside some loop.
		const loops: [number, number][] = [];
		for (let i = 0; i < t.length; i++) {
			const j = JUMP_RE.exec(t[i]);
			const head = j ? at.get(j[1]) : undefined;
			if (head !== undefined && head < i) loops.push([head, i]);
		}
		for (let i = 0; i < t.length; i++) {
			const line = input[start + i];
			// The function ended without a place for them (in a call that never
			// returns): leave the program as it was.
			if (waiting.length && /^\.(?:p2align|globl|data)\b/.test(t[i])) return input;
			out.push(line);
			if (waiting.length && /^(?:ret|b [\w.$]+|br x\d+)$/.test(t[i])) {
				for (const l of waiting) out.push(l);
				waiting = [];
				continue;
			}
			const branch = /^b\.(\w+) ([\w.$]+)$/.exec(t[i]);
			const below = branch ? at.get(branch[2]) : undefined;
			if (!branch || !INVERSE[branch[1]] || below === undefined || below <= i) continue;
			if (!loops.some(([head, back]) => head < i && below < back)) continue;
			let above = i - 1;
			while (above >= 0 && t[above] === "") above--;
			const compare = COMPARE_RE.exec(t[above] ?? "");
			if (!compare) continue;
			const block = t.slice(i + 1, below).filter((l) => l !== "");
			const [, a, b] = compare;
			const updates = block.some((l) =>
				[`mov ${a}, ${b}`, `mov ${b}, ${a}`, `fmov ${a}, ${b}`, `fmov ${b}, ${a}`].includes(l),
			);
			if (!updates || block.length > MAX_BLOCK) continue;
			if (block.some((l) => !MOVABLE_RE.test(l) || LEAVES_RE.test(l))) continue;
			const label = `${branch[2]}_cold`;
			if (at.has(label) || waiting.includes(`${label}:`)) continue;
			out[out.length - 1] = `b.${INVERSE[branch[1]]} ${label}`;
			waiting.push(`${label}:`, ...block, `b ${branch[2]}`);
			changed = true;
			i = below - 1;
		}
	}
	return changed && waiting.length === 0 ? out : input;
}
