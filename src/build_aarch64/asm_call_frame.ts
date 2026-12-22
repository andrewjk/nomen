/**
 * A frame only around the call that needs it.
 *
 * A function whose calls all sit in one straight run of code, off the usual
 * path, still pushed its frame record on every entry. String equality calls
 * memcmp only for long strings:
 *
 *     string_eq:                          string_eq:
 *     stp x29, x30, [sp, #-16]!           cmp x1, x3
 *     mov x29, sp                         b.ne no
 *     cmp x1, x3                          cmp x1, #64
 *     b.ne no                             b.hi long
 *     cmp x1, #64                    →    …
 *     b.hi long                           long:
 *     …                                   stp x29, x30, [sp, #-16]!
 *     long:                               mov x29, sp
 *     bl _memcmp                          bl _memcmp
 *     cmp w0, #0                          ldp x29, x30, [sp], #16
 *     cset x0, eq                         cmp w0, #0
 *     done:                               cset x0, eq
 *     ldp x29, x30, [sp], #16             done:
 *     ret                                 ret
 *
 * Soundness:
 * - The prologue is exactly the push and `mov x29, sp`, and the only
 *   epilogue is `ldp x29, x30, [sp], #16` then `ret`. No other line names sp,
 *   x29 or x30, so none can tell whether the frame is there, and at the first
 *   call both registers still hold what the entry pushed.
 * - From the first call to the last there is no label and no branch: the push
 *   and the pop around them run together or not at all.
 * - Neither instruction touches the flags.
 * - No branch leads back over the calls, so the frame is set up at most once
 *   per entry, and some branch passes them by, so it is not always.
 *
 * Runs after shrink-wrapping (asm_shrink_wrap.ts), which moves early returns
 * above a prologue; this moves the prologue into the one place that calls.
 * Kill-switch: `set_call_frame_enabled(false)`.
 */

import { function_entries, function_end, function_names } from "./asm_function_extent.ts";

let call_frame_on = true;

export function call_frame_enabled(): boolean {
	return call_frame_on;
}

export function set_call_frame_enabled(enabled: boolean): void {
	call_frame_on = enabled;
}

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
const LDP_FRAME = "ldp x29, x30, [sp], #16";
const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const BRANCH_RE =
	/^(b|b\.\w+|b(?:eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le)|cbn?z \w+,|tbn?z \w+, #\d+,) ([A-Za-z_.$][\w.$]*)$/;
const CALL_RE = /^(?:bl [\w.$]+|blr x\d+)$/;

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

interface CallFramePlan {
	push: number;
	fp: number;
	first_call: number;
	last_call: number;
	pop: number;
	/** `b L` lines that only reach the bare `ret`. */
	exits: number[];
}

/** The plan for the function whose frame-record push is line `p`, or null
 *  when its frame has to stay where it is. */
function call_frame_plan(lines: string[], p: number, names: Set<string>): CallFramePlan | null {
	const end = function_end(lines, p, names);
	const labels = new Map<string, number>();
	const branches: { at: number; to: string }[] = [];
	const calls: number[] = [];
	let fp = -1;
	let pop = -1;
	let ret = -1;
	for (let i = p + 1; i < end; i++) {
		if (lines[i].includes("\n")) return null;
		const t = code(lines[i]);
		if (t === "") continue;
		if (fp < 0) {
			if (t !== "mov x29, sp") return null;
			fp = i;
			continue;
		}
		const label = LABEL_RE.exec(t);
		if (label) {
			if (labels.has(label[1])) return null;
			labels.set(label[1], i);
			continue;
		}
		// Past the epilogue only labels and data may follow.
		if (ret >= 0) {
			if (t.startsWith(".")) continue;
			return null;
		}
		if (pop >= 0) {
			if (t !== "ret") return null;
			ret = i;
			continue;
		}
		if (t === LDP_FRAME) {
			pop = i;
			continue;
		}
		if (t.startsWith(".") || t === "ret" || /\b(?:sp|[xw]29|[xw]30)\b/.test(t)) return null;
		if (CALL_RE.test(t)) {
			calls.push(i);
			continue;
		}
		const branch = BRANCH_RE.exec(t);
		if (branch) branches.push({ at: i, to: branch[2] });
		else if (/^(?:b(?!ic|f|sl|it|if)|cb|tb|svc|ret)/.test(t)) return null;
	}
	if (ret < 0 || calls.length === 0) return null;
	const first_call = calls[0];
	const last_call = calls[calls.length - 1];
	// Straight-line from the first call to the last.
	if (branches.some((b) => b.at > first_call && b.at < last_call)) return null;
	for (const at of labels.values()) if (at > first_call && at < last_call) return null;
	// A push right after a label would read as a function's entry.
	let before = first_call - 1;
	while (code(lines[before]) === "") before--;
	if (before <= fp || LABEL_RE.test(code(lines[before]))) return null;
	let passes = false;
	const exits: number[] = [];
	for (const b of branches) {
		const to = labels.get(b.to);
		if (to === undefined) return null;
		if (b.at > last_call && to < first_call) return null;
		if (b.at < first_call && to > last_call) passes = true;
		if (!code(lines[b.at]).startsWith("b ")) continue;
		let next = to;
		while (next < pop && (code(lines[next]) === "" || LABEL_RE.test(code(lines[next])))) next++;
		if (next === pop) exits.push(b.at);
	}
	return passes ? { push: p, fp, first_call, last_call, pop, exits } : null;
}

/** Set the frame up around a function's calls, when most paths make none. */
export function call_frame_lines(input: string[]): string[] {
	if (!call_frame_on) return input;
	const names = function_names(input);
	let out: string[] | null = null;
	const drop = new Set<number>();
	for (const p of function_entries(input)) {
		const plan = call_frame_plan(input, p, names);
		if (!plan) continue;
		out ??= input.slice();
		for (const i of [plan.push, plan.fp, plan.pop]) drop.add(i);
		for (const i of plan.exits) out[i] = "ret";
		out[plan.first_call] = `${STP_FRAME}\nmov x29, sp\n${out[plan.first_call]}`;
		out[plan.last_call] = `${out[plan.last_call]}\n${LDP_FRAME}`;
	}
	if (!out) return input;
	return out.filter((_, i) => !drop.has(i)).flatMap((l) => l.split("\n"));
}
