import { join_lines } from "../build_common/asm_lines.ts";
import { access_bytes, unreachable_slots } from "./asm_call_slot_regs.ts";
import { fp_model, fp_units_after } from "./asm_fp_dce.ts";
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
 * A float local that a loop keeps in a register is loaded ahead of the loop and
 * stored after it, read or not:
 *
 *     ldr d11, [x29, #680]                (d11 is written before it is read)
 *     loop: …                       →     loop: …
 *     str d11, [x29, #680]
 *
 * Where that load is the slot's only read, the two keep each other alive.
 * Such slots are dropped too, loads and all: without the stores, the register
 * is dead after every load (asm_fp_dce.ts's liveness).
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
const FLOAT_LOAD_RE = /^ldr d(\d+), /;
const STORE_OPS = new Set(["str", "strb", "strh", "stp"]);

/** The words whose loads only feed stores back to the same words: with those
 *  stores gone, every register they load is dead. */
function round_trips(
	lines: string[],
	start: number,
	end: number,
	stores: Map<number, number[]>,
	loads: Map<number, { line: number; reg: number }[]>,
): Set<number> {
	const words = new Set([...loads.keys()].filter((w) => stores.has(w)));
	while (words.size > 0) {
		const chunk = lines.slice(start, end);
		for (const w of words) for (const i of stores.get(w)!) chunk[i - start] = "";
		const m = fp_model(join_lines(chunk));
		if (!m) return new Set();
		const live_after = fp_units_after(m);
		const kept = [...words].filter((w) =>
			loads.get(w)!.some(({ line, reg }) => {
				const live = live_after(line - start);
				return !live || live.has(reg);
			}),
		);
		if (kept.length === 0) break;
		for (const w of kept) words.delete(w);
	}
	return words;
}

interface Access {
	line: number;
	op: string;
	off: number;
	/** The 8-byte words it touches. */
	words: number[];
}

/** The function's frame accesses, with its first line past the frame setup;
 *  or null when one can't be followed, or the frame may hold arguments. */
function frame_accesses(
	lines: string[],
	start: number,
	end: number,
): { body: number; list: Access[] } | null {
	let body = -1;
	// main copies its arguments before it sets up the frame.
	for (let i = start; i < end; i++) {
		if (lines[i].trim() === "mov x29, sp") {
			body = i + 1;
			break;
		}
	}
	if (body < 0) return null;
	const list: Access[] = [];
	for (let i = body; i < end; i++) {
		const t = code_of(lines[i]);
		if (VARIADIC_RE.test(t)) return null;
		if (!t.includes("[x29")) continue;
		const m = ACCESS_RE.exec(t);
		if (!m) return null;
		const off = Number(m[3] ?? 0);
		const words: number[] = [];
		for (let w = off - (off % 8); w < off + access_bytes(m[1], m[2]); w += 8) words.push(w);
		list.push({ line: i, op: m[1], off, words });
	}
	return { body, list };
}

function code_of(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

/** Whether nothing outside lines [from, to] can read the word at `off`, for a
 *  whole function's lines; null when that isn't known for any word. */
export function words_read_only_within(
	lines: string[],
	from: number,
	to: number,
): ((off: number) => boolean) | null {
	const accesses = frame_accesses(lines, 0, lines.length);
	const unreachable = accesses && unreachable_slots(lines, 0, accesses.body, lines.length);
	if (!accesses || !unreachable) return null;
	const read = new Set<number>();
	for (const a of accesses.list) {
		if (STORE_OPS.has(a.op) || (a.line >= from && a.line <= to)) continue;
		for (const w of a.words) read.add(w);
	}
	return (off) => off % 8 === 0 && !read.has(off) && unreachable(off);
}

function rewrite_function(lines: string[], start: number, end: number): boolean {
	const accesses = frame_accesses(lines, start, end);
	if (!accesses) return false;
	const stores: Access[] = [];
	const read = new Set<number>();
	const float_loads = new Map<number, { line: number; reg: number }[]>();
	for (const a of accesses.list) {
		if (STORE_OPS.has(a.op)) {
			stores.push(a);
			continue;
		}
		const load = a.off % 8 === 0 ? FLOAT_LOAD_RE.exec(code_of(lines[a.line])) : null;
		if (load) {
			const list = float_loads.get(a.off) ?? [];
			list.push({ line: a.line, reg: Number(load[1]) });
			float_loads.set(a.off, list);
		} else for (const w of a.words) read.add(w);
	}
	// Words read only by float loads, each stored whole and on its own.
	const only_floats = new Map([...float_loads].filter(([w]) => !read.has(w)));
	const stored = new Map<number, number[]>();
	for (const s of stores) {
		for (const w of s.words) {
			if (s.words.length > 1) only_floats.delete(w);
			else stored.set(w, [...(stored.get(w) ?? []), s.line]);
		}
	}
	const unloaded = (w: number): boolean => !read.has(w) && !float_loads.has(w);
	const unread = stores.filter((s) => s.words.every(unloaded));
	if (unread.length === 0 && only_floats.size === 0) return false;
	const unreachable = unreachable_slots(lines, start, accesses.body, end);
	if (!unreachable) return false;
	let any = false;
	const drop = (line: number): void => {
		lines[line] = "";
		any = true;
	};
	for (const s of unread) if (s.words.every(unreachable)) drop(s.line);
	for (const w of only_floats.keys()) if (!unreachable(w)) only_floats.delete(w);
	for (const w of round_trips(lines, start, end, stored, only_floats)) {
		for (const i of stored.get(w)!) drop(i);
		for (const { line } of only_floats.get(w)!) drop(line);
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
