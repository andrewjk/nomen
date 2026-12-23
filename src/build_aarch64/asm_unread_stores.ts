import { access_bytes, unreachable_slots } from "./asm_call_slot_regs.ts";
import { function_end, function_entries, function_names } from "./asm_function_extent.ts";

/**
 * Stores to frame slots the function never reads.
 *
 * Each statement keeps its values in frame slots of their own, and the passes
 * before this one answer the reads from registers. What is left is a store
 * per value — in a loop over a string's bytes, one for every byte:
 *
 *     ldrb w0, [x28, x23]                 ldrb w0, [x28, x23]
 *     strb w0, [x29, #224]          →     cmp w0, #97
 *     cmp w0, #97
 *
 * asm_fp_dce.ts drops a dead store by exact liveness, but only below the
 * lowest address the function takes, and a function with one struct in its
 * frame takes that struct's address. This asks less (no read anywhere in the
 * function) and so can look further: at every slot that no address taken can
 * reach (unreachable_slots, from the frame's own list of its objects).
 *
 * A variadic C function reads its arguments from the stack, where the bottom of
 * the frame is when nothing has been pushed: a function that calls one is
 * left alone.
 *
 * Kill-switch: `set_unread_stores_enabled(false)`.
 */

let unread_stores_on = true;

export function unread_stores_enabled(): boolean {
	return unread_stores_on;
}

export function set_unread_stores_enabled(enabled: boolean): void {
	unread_stores_on = enabled;
}

const ACCESS_RE = /^(\w+) ([xwdsqbh])(?:\d+|zr)\b.*\[x29(?:, #(\d+))?\]$/;
const VARIADIC_RE =
	/^bl _(?:\w*printf|\w*scanf|open|openat|fcntl|ioctl|syslog|execlp?|execle|v?err\w*|v?warn\w*)\b/;
const STORE_OPS = new Set(["str", "strb", "strh", "stp"]);

function rewrite_function(lines: string[], start: number, end: number): boolean {
	let body = -1;
	// main copies its arguments before it sets up the frame.
	for (let i = start + 1; i < end; i++) {
		if (lines[i].trim() === "mov x29, sp") {
			body = i + 1;
			break;
		}
	}
	if (body < 0) return false;
	const stores: { line: number; words: number[] }[] = [];
	const read = new Set<number>();
	for (let i = body; i < end; i++) {
		const at = lines[i].indexOf("//");
		const t = (at < 0 ? lines[i] : lines[i].slice(0, at)).trim();
		if (VARIADIC_RE.test(t)) return false;
		if (!t.includes("[x29")) continue;
		const m = ACCESS_RE.exec(t);
		if (!m) return false;
		const off = Number(m[3] ?? 0);
		const words: number[] = [];
		for (let w = off - (off % 8); w < off + access_bytes(m[1], m[2]); w += 8) words.push(w);
		if (STORE_OPS.has(m[1])) stores.push({ line: i, words });
		else for (const w of words) read.add(w);
	}
	const unread = stores.filter((s) => s.words.every((w) => !read.has(w)));
	if (unread.length === 0) return false;
	const unreachable = unreachable_slots(lines, start, body, end);
	if (!unreachable) return false;
	let any = false;
	for (const s of unread) {
		if (!s.words.every(unreachable)) continue;
		lines[s.line] = "";
		any = true;
	}
	return any;
}

/** unread_stores over lines: returns `input` itself when nothing changed. */
export function unread_stores_lines(input: string[]): string[] {
	if (!unread_stores_on) return input;
	const lines = input.slice();
	const entries = function_entries(lines);
	const names = entries.length > 0 ? function_names(lines) : new Set<string>();
	let any = false;
	for (let c = 0; c < entries.length; c++) {
		const hard_end = c + 1 < entries.length ? entries[c + 1] : lines.length;
		const end = function_end(lines, entries[c], names, hard_end);
		if (rewrite_function(lines, entries[c], end)) any = true;
	}
	return any ? lines : input;
}
