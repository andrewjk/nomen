import { line_op } from "./asm_classify.ts";

/**
 * Small loops stay clear of 4 KB boundaries.
 *
 * Apple's cores lose about a cycle each time instruction fetch crosses from
 * one 4 KB block of addresses into the next. A loop of a dozen instructions
 * that happens to lie across a boundary pays that on every iteration: the
 * inner loop of bench/components runs 20% slower there, with the same
 * instructions. Where a loop lands depends on everything in front of it, so
 * an unrelated edit could cost a program a fifth of its speed.
 *
 *       .p2align 12,,40                 // 11 instructions: 44 bytes
 *     L.while_3_rot:
 *       …
 *       b.lt L.while_3_rot
 *
 * pads to the boundary when it is at most 40 bytes away, which is when the
 * loop would cross it, and does nothing otherwise. The padding is nops, run
 * once when control falls into the loop.
 *
 * Only innermost loops of up to MAX_INSTRUCTIONS are moved: a longer one
 * hardly notices the cycle. Runs after everything else, since the passes read
 * a `.p2align` as the start of a function.
 *
 * Kill-switch: `set_page_loops_enabled(false)`.
 */

let page_loops_on = true;

export function page_loops_enabled(): boolean {
	return page_loops_on;
}

export function set_page_loops_enabled(enabled: boolean): void {
	page_loops_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):/;
const BRANCH_RE = /^(?:b(?:\.\w+)?|cbn?z|tbn?z)\b.*?([A-Za-z_.$][\w.$]*)\s*(?:\/\/.*)?$/;
const MAX_INSTRUCTIONS = 32;

/** page_loops over lines: returns `input` itself when nothing changed. */
export function page_loops_lines(input: string[]): string[] {
	if (!page_loops_on) return input;
	// Each label since the last loop closed, with the instructions before it.
	const open = new Map<string, { line: number; count: number }>();
	const pads = new Map<number, number>();
	let count = 0;
	// The loop just closed: a second branch back to its label extends it.
	let last: { label: string; line: number; count: number } | undefined;
	for (let i = 0; i < input.length; i++) {
		const t = input[i].trim();
		if (t === "" || t.startsWith("//")) continue;
		const label = LABEL_RE.exec(t);
		if (label) {
			open.set(label[1], { line: i, count });
			continue;
		}
		if (t.startsWith(".")) {
			// Data, or another function.
			open.clear();
			last = undefined;
			continue;
		}
		if (line_op(t) === null) continue;
		count++;
		const branch = BRANCH_RE.exec(t);
		if (!branch) continue;
		const target = branch[1];
		const head = open.get(target) ?? (last?.label === target ? last : undefined);
		if (!head) continue;
		const size = count - head.count;
		if (size <= MAX_INSTRUCTIONS) pads.set(head.line, size * 4 - 4);
		else pads.delete(head.line);
		last = { label: target, line: head.line, count: head.count };
		// What encloses this loop isn't innermost.
		open.clear();
	}
	if (pads.size === 0) return input;
	return input.flatMap((l, i) => {
		const bytes = pads.get(i);
		return bytes ? [`.p2align 12,,${bytes}`, l] : [l];
	});
}
