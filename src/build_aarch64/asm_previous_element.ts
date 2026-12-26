import { flat_lines } from "../build_common/asm_lines.ts";
import { analyze_function_at_lines } from "./asm_cycle_dead_moves.ts";
import { exact_defs, live_before, xw_live } from "./asm_liveness.ts";
import { CANDIDATES, code, writes_memory } from "./asm_loop_carry.ts";
import { LABEL_RE } from "./asm_zero_branch.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * A scan that tests the element before keeps it from the last pass.
 *
 *     while i < n; i += 1 { if s.at(i) != 32 && (i == 0 || s.at(i - 1) == 32) { words += 1 } }
 *
 *                                        mov x16, #0
 *   L.top:                             L.top:
 *     ldrb w0, [x12, x6]                 ldrb w17, [x12, x6]
 *     …                                  mov x0, x17
 *     cbnz x6, L1                        …
 *     …                                  cbnz x6, L1
 *   L1:                           →      …
 *     sub x0, x6, #1                   L1:
 *     ldrb w0, [x12, x0]                 mov x0, x16
 *     …                                  …
 *                                        mov x16, x17
 *     add x6, x6, #1                     add x6, x6, #1
 *     cmp x6, x5                         cmp x6, x5
 *     b.lt L.top                         b.lt L.top
 *
 * With no load behind it, the `if` around the second read can become a select
 * (asm_branch_cinc.ts). One that every pass does is left alone: it costs no
 * more than the copies. asm_loop_carry.ts keeps an element the loop stores.
 *
 * Soundness:
 * - the loop is one run of lines entered only from above, whose only backward
 *   branch is its last line. Nothing in it writes memory or calls;
 * - the index changes once, by one, after both reads, on a line every pass
 *   reaches (no branch skips it but one that leaves the loop). The base never
 *   changes. The first read is above every branch, so every pass does it, and
 *   from the second pass on the element before is the one it read last time;
 * - the first pass has no last time, and never gets to the second read: the
 *   loop starts at zero and the read is behind a test that the index isn't;
 * - the two registers aren't named in the loop and are dead on the way in.
 *
 * Kill-switch: `set_previous_element_enabled(false)`.
 */

let previous_element_on = true;

export function set_previous_element_enabled(enabled: boolean): void {
	previous_element_on = enabled;
}

const READ_RE = /^(ldrb|ldrh|ldrsb|ldrsh|ldrsw|ldr) ([xw])(\d+), \[(x\d+), (x\d+)(, lsl #\d)?\]$/;
const BEFORE_RE = /^sub (x\d+), (x\d+), #1$/;
const BACK_RE = /^b\.\w+ ([\w.$]+)$/;
const BRANCH_RE = /^(?:b|b\.?\w\w|cbn?z|tbn?z) (?:.*, )?([A-Za-z_.$][\w.$]*)$/;
const MAX_LINES = 80;

interface Plan {
	head: number;
	read: number;
	before: number[];
	step: number;
	named: Set<string>;
}

/** previous_element over lines: returns `input` itself when nothing changed. */
export function previous_element_lines(input: string[]): string[] {
	if (!previous_element_on) return input;
	const t = input.map(code);
	const labels = new Map<string, number>();
	const twice = new Set<string>();
	const uses = new Map<string, number[]>();
	t.forEach((l, i) => {
		const label = LABEL_RE.exec(l);
		if (label) {
			if (labels.has(label[1])) twice.add(label[1]);
			labels.set(label[1], i);
			return;
		}
		if (l === "" || l.startsWith(".")) return;
		for (const [name] of l.matchAll(/[A-Za-z_.$][\w.$]*/g)) {
			const at = uses.get(name);
			if (at) at.push(i);
			else uses.set(name, [i]);
		}
	});
	let lines: string[] | undefined;
	for (let back = 0; back < t.length; back++) {
		const label = BACK_RE.exec(t[back])?.[1];
		const head = label === undefined || twice.has(label) ? undefined : labels.get(label);
		if (head === undefined || head >= back || back - head > MAX_LINES) continue;
		if (uses.get(label!)?.length !== 1) continue;
		const plan = plan_loop(t, labels, twice, uses, head, back);
		if (!plan) continue;
		const fa = analyze_function_at_lines(input, head);
		const f = head - (fa?.offset ?? 0);
		if (!fa || !(fa.a.line_block[f] >= 0)) continue;
		const live = fa.a.live_in[fa.a.line_block[f]];
		// Dead at the loop's top is dead just above it, unless what follows the
		// loop's entry test reads it: ask there too.
		let above = f - 1;
		while (above > 0 && fa.a.kind[above] !== "instr") above--;
		if (!(fa.a.line_block[above] >= 0)) continue;
		const entry = live_before(fa.a, fa.a.live_in, above, undefined, fa.a.unread);
		const free = CANDIDATES.filter(
			(r) => !plan.named.has(r) && !xw_live(live, r) && !xw_live(entry, r),
		);
		if (free.length < 2) continue;
		lines ??= input.slice();
		rewrite(lines, t, plan, free[0], free[1]);
	}
	return lines ? flat_lines(lines) : input;
}

function plan_loop(
	t: string[],
	labels: Map<string, number>,
	twice: Set<string>,
	uses: Map<string, number[]>,
	head: number,
	back: number,
): Plan | undefined {
	let up = head - 1;
	while (up >= 0 && t[up] === "") up--;
	// Entered from the line above, not from another label's jumps.
	if (up < 0 || /^(?:b|br|ret)\b(?!\.)/.test(t[up]) || LABEL_RE.test(t[up])) return undefined;
	const defs = new Map<string, number[]>();
	const named = new Set<string>();
	const reads: number[] = [];
	let first_branch = back;
	for (let i = head + 1; i < back; i++) {
		if (t[i] === "") continue;
		const label = LABEL_RE.exec(t[i]);
		if (label) {
			if (twice.has(label[1])) return undefined;
			if (uses.get(label[1])?.some((u) => u <= head || u >= i)) return undefined;
			first_branch = Math.min(first_branch, i);
			continue;
		}
		if (t[i].startsWith(".")) return undefined;
		for (const r of t[i].matchAll(/\b[xw](\d+)\b/g)) named.add(`x${r[1]}`);
		const branch = BRANCH_RE.exec(t[i]);
		if (branch) {
			const to = labels.get(branch[1]);
			if (to === undefined || twice.has(branch[1]) || (to <= i && to >= head)) return undefined;
			first_branch = Math.min(first_branch, i);
			continue;
		}
		const instr = parse_asm_instruction_shared(t[i], i + 1);
		if (!instr || /^(?:bl|blr|br|ret|svc)\b/.test(t[i]) || writes_memory(instr)) return undefined;
		for (const o of instr.operands) {
			if (o.kind === "mem" && (o.writeback !== undefined || o.postOffset !== undefined)) {
				return undefined;
			}
		}
		for (const d of exact_defs(instr)) {
			const x = `x${d.slice(1)}`;
			const at = defs.get(x);
			if (at) at.push(i);
			else defs.set(x, [i]);
		}
		if (READ_RE.test(t[i])) reads.push(i);
	}
	for (const r of t[back].matchAll(/\bx(\d+)\b/g)) named.add(`x${r[1]}`);
	for (const read of reads) {
		if (read > first_branch) break;
		const [, op, view, , base, index, scale] = READ_RE.exec(t[read])!;
		const steps = defs.get(index);
		if (defs.has(base) || steps?.length !== 1) continue;
		const step = steps[0];
		if (t[step] !== `add ${index}, ${index}, #1` || step < read) continue;
		// Whatever stays in the loop passes the step.
		let skipped = false;
		for (let i = head + 1; i < step; i++) {
			const to = BRANCH_RE.exec(t[i]);
			const at = to && labels.get(to[1]);
			if (at && at > step && at <= back) skipped = true;
		}
		if (skipped) continue;
		const before: number[] = [];
		for (const other of reads) {
			const m = READ_RE.exec(t[other])!;
			if (other > step || m[1] !== op || m[2] !== view || m[4] !== base || m[6] !== scale) continue;
			if (!holds_before(t, other, m[5], index)) continue;
			if (behind_zero_test(t, labels, uses, other, index)) before.push(other);
		}
		if (before.length === 0 || !starts_at_zero(t, head, index)) continue;
		return { head, read, before, step, named };
	}
	return undefined;
}

/** Whether `reg` is `index - 1` at line `at`, worked out in the same block. */
function holds_before(t: string[], at: number, reg: string, index: string): boolean {
	for (let i = at - 1; i >= 0; i--) {
		if (t[i] === "") continue;
		if (LABEL_RE.test(t[i]) || BRANCH_RE.test(t[i])) return false;
		const m = BEFORE_RE.exec(t[i]);
		if (m?.[1] === reg) return m[2] === index;
		const instr = parse_asm_instruction_shared(t[i], i + 1);
		if (!instr) return false;
		if (exact_defs(instr).some((d) => `x${d.slice(1)}` === reg)) return false;
	}
	return false;
}

/** Whether the block of line `at` is only entered where `index` isn't zero. */
function behind_zero_test(
	t: string[],
	labels: Map<string, number>,
	uses: Map<string, number[]>,
	at: number,
	index: string,
): boolean {
	let top = at - 1;
	while (top > 0 && !LABEL_RE.test(t[top]) && !BRANCH_RE.test(t[top])) top--;
	const previous = (from: number): number => {
		let i = from - 1;
		while (i > 0 && t[i] === "") i--;
		return i;
	};
	const label = LABEL_RE.exec(t[top]);
	if (!label) {
		if (new RegExp(`^cbz ${index}, `).test(t[top])) return true;
		return /^b\.?(?:eq|le) /.test(t[top]) && t[previous(top)] === `cmp ${index}, #0`;
	}
	const from = uses.get(label[1]) ?? [];
	if (from.length !== 1 || labels.get(label[1]) !== top) return false;
	if (!/^b [\w.$]+$/.test(t[previous(top)])) return false;
	if (new RegExp(`^cbnz ${index}, `).test(t[from[0]])) return true;
	return /^b\.?(?:ne|gt) /.test(t[from[0]]) && t[previous(from[0])] === `cmp ${index}, #0`;
}

/** Whether `index` is zero on the way into the loop headed at `head`. */
function starts_at_zero(t: string[], head: number, index: string): boolean {
	let reg = index;
	for (let i = head - 1; i >= 0; i--) {
		if (t[i] === "") continue;
		if (LABEL_RE.test(t[i]) || t[i].startsWith(".")) return false;
		if (BRANCH_RE.test(t[i])) {
			if (t[i].startsWith("b ")) return false;
			continue;
		}
		const move = /^mov (x\d+), (x\d+|xzr|#\w+)$/.exec(t[i]);
		if (move?.[1] === reg) {
			if (move[2] === "#0" || move[2] === "xzr") return true;
			if (move[2].startsWith("#")) return false;
			reg = move[2];
			continue;
		}
		const instr = parse_asm_instruction_shared(t[i], i + 1);
		if (!instr || /^(?:bl|blr|svc)\b/.test(t[i])) return false;
		if (exact_defs(instr).some((d) => `x${d.slice(1)}` === reg)) return false;
	}
	return false;
}

function rewrite(lines: string[], t: string[], plan: Plan, last: string, now: string): void {
	const [, op, view, dest, base, index, scale = ""] = READ_RE.exec(t[plan.read])!;
	lines[plan.head] = `mov ${last}, #0
${lines[plan.head]}`;
	lines[plan.read] = [
		`${op} ${view}${now.slice(1)}, [${base}, ${index}${scale}]`,
		`mov x${dest}, ${now}`,
	].join("\n");
	for (const i of plan.before) {
		const m = READ_RE.exec(t[i])!;
		lines[i] = `mov x${m[3]}, ${last}`;
		// Its address often shares the register: that one is dead now.
		let k = i - 1;
		while (t[k] === "") k--;
		if (m[5] === `x${m[3]}` && BEFORE_RE.exec(t[k])?.[1] === m[5]) lines[k] = "";
	}
	lines[plan.step] = [`mov ${last}, ${now}`, lines[plan.step]].join("\n");
}
