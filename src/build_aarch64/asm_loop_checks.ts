import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { call_free_loops, type Range, spare_registers } from "./asm_field_licm.ts";
import { drop_unread_lines } from "./asm_late_dce.ts";
import { with_call_reads } from "./asm_leaf_param_regs.ts";
import { exact_defs } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";
import { dead_from, flags_probe } from "./asm_zero_branch.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Range checks tested once for a whole loop.
 *
 * A loop that fills a table row checks every index it works out, though the
 * loop's own bounds decide them all:
 *
 *     L.top:                              (the ends of each index in range?)
 *       cmp x4, #257                      b.hs Lchecked
 *       b.hs .Lpanic                    Lfast:
 *       ldr x28, [x9, x4, lsl #3]         ldr x28, [x9, x4, lsl #3]
 *       …                                 …
 *       sub x0, x4, #1             →      ldr x0, [x9, x0, lsl #3]
 *       cmp x0, #257                      …
 *       b.hs .Lpanic                      add x4, x4, #1
 *       ldr x0, [x9, x0, lsl #3]          cmp x4, x8
 *       …                                 b.le Lfast
 *       add x4, x4, #1                    b Ldone
 *       cmp x4, x8                      Lchecked:
 *       b.le L.top                      L.top: … as it was
 *                                       Ldone:
 *
 * An index that is the loop's own plus things the loop leaves alone takes its
 * lowest value in the first iteration and its highest in the last, so testing
 * those two before the loop answers for the rest. The loop is copied without
 * the checks and runs when every answer is good; when one isn't, the loop as
 * it was runs, and panics (or leaves) exactly where it always did. What is
 * left of the copy is often straight-line, which asm_loop_carry.ts and
 * asm_vectorize_bytes.ts need.
 *
 * Soundness:
 * - The index is written once in the loop, by the `add i, i, #1` right above
 *   the bottom test, so an iteration that starts with `i` has `first <= i`
 *   and `i <= last`: the entry test here is `0 <= first < limit`, signed, and
 *   the bottom test keeps the rest below the limit. A `<=` loop's limit is
 *   one more, and a bound with no "one more" fails the entry test.
 * - A checked value is `i` plus unchanging registers and constants, or those
 *   alone, so over the loop it takes a run of fewer than 2^63 consecutive
 *   values. With the last not below the first (unsigned) the run doesn't wrap
 *   and the last being in range puts them all in range.
 * - The value is traced back through lines nothing jumps into.
 * - The new code reads only registers that hold their value at the loop's
 *   entry, and writes only caller-saved ones holding nothing there.
 *
 * Kill-switch: `set_loop_checks_enabled(false)`.
 */

let loop_checks_on = true;

export function loop_checks_enabled(): boolean {
	return loop_checks_on;
}

export function set_loop_checks_enabled(enabled: boolean): void {
	loop_checks_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const TARGET_RE = /^(b|b\.\w+|cbn?z|tbn?z) (?:.*, )?([A-Za-z_.$][\w.$]*)$/;
const CHECK_RE = /^cmp (x\d+), (x\d+|#\d+)$/;
/** One check alone isn't worth a second copy of the loop. */
const MIN_CHECKS = 2;
const MAX_CHECKS = 6;
const MAX_BODY = 48;

/** The index `times` over (0 or 1), registers added and taken away, and a
 *  constant. */
interface Sum {
	times: number;
	regs: { reg: string; sign: 1 | -1 }[];
	by: number;
}

interface Check {
	/** The compare and its branch. */
	at: number;
	branch: number;
	value: Sum;
	bound: string;
}

interface Shape {
	index: string;
	bound: string;
	/** The bottom test lets the bound itself through. */
	equal: boolean;
	step: number;
}

function shape_of(t: string[], loop: Range): Shape | null {
	const tail: number[] = [];
	for (let i = loop.back; i > loop.head && tail.length < 3; i--) {
		if (t[i] !== "" && !LABEL_RE.test(t[i])) tail.push(i);
	}
	if (tail.length < 3) return null;
	const back = /^b\.(lt|le) ([\w.$]+)$/.exec(t[tail[0]]);
	const cmp = CHECK_RE.exec(t[tail[1]]);
	const step = /^add (x\d+), (x\d+), #1$/.exec(t[tail[2]]);
	if (!back || back[2] !== LABEL_RE.exec(t[loop.head])?.[1] || !cmp || !step) return null;
	if (step[1] !== step[2] || step[1] !== cmp[1] || cmp[2] === cmp[1]) return null;
	return { index: cmp[1], bound: cmp[2], equal: back[1] === "le", step: tail[2] };
}

/** Lines of the loop that write each register, or null for a loop this can't
 *  read. */
function writes_of(t: string[], loop: Range): Map<string, number[]> | null {
	const out = new Map<string, number[]>();
	for (let i = loop.head + 1; i < loop.back; i++) {
		if (t[i] === "" || LABEL_RE.test(t[i])) continue;
		const instr = parse_asm_instruction_shared(t[i], i + 1);
		if (!instr) return null;
		for (const d of exact_defs(instr)) {
			const reg = d.replace(/^w/, "x");
			const list = out.get(reg);
			if (list) list.push(i);
			else out.set(reg, [i]);
		}
	}
	return out;
}

function rewrite_loop(lines: string[], loop: Range, id: number): string[] | null {
	const t = lines.map(code);
	const shape = shape_of(t, loop);
	if (!shape) return null;
	const writes = writes_of(t, loop);
	if (!writes || writes.get(shape.index)?.length !== 1 || writes.has(shape.bound)) return null;
	if (writes.has("sp")) return null;

	// Labels jumped to, and no way back to the top but the last branch.
	const inside = new Set<string>();
	const jumped = new Set<string>();
	let size = 0;
	for (let i = loop.head; i <= loop.back; i++) {
		const label = LABEL_RE.exec(t[i]);
		if (label) inside.add(label[1]);
		else if (t[i] !== "") size++;
	}
	if (size > MAX_BODY) return null;
	const head = LABEL_RE.exec(t[loop.head])![1];
	for (let i = loop.head + 1; i < loop.back; i++) {
		const j = TARGET_RE.exec(t[i]);
		if (!j) continue;
		if (j[2] === head) return null;
		if (inside.has(j[2])) {
			// An inner loop.
			if (t.indexOf(`${j[2]}:`) < i) return null;
			jumped.add(j[2]);
		}
	}

	/** What `reg` holds just above line `at`. */
	const trace = (reg: string, at: number, depth: number): Sum | null => {
		if (!writes.has(reg)) return { times: 0, regs: [{ reg, sign: 1 }], by: 0 };
		if (reg === shape.index) return at <= shape.step ? { times: 1, regs: [], by: 0 } : null;
		if (depth === 0) return null;
		for (let i = at - 1; i > loop.head; i--) {
			const label = LABEL_RE.exec(t[i]);
			if (label && jumped.has(label[1])) return null;
			if (!writes.get(reg)!.includes(i)) continue;
			const mov = /^mov x\d+, (x\d+)$/.exec(t[i]);
			if (mov) return trace(mov[1], i, depth - 1);
			const sum = /^(add|sub) x\d+, (x\d+), (?:(x\d+)|#(\d+))$/.exec(t[i]);
			if (!sum) return null;
			const a = trace(sum[2], i, depth - 1);
			const sign = sum[1] === "add" ? 1 : -1;
			if (!a) return null;
			if (sum[4] !== undefined) return { ...a, by: a.by + sign * Number(sum[4]) };
			const b = trace(sum[3], i, depth - 1);
			if (!b || (b.times > 0 && (a.times > 0 || sign < 0))) return null;
			return {
				times: a.times + b.times,
				regs: [...a.regs, ...b.regs.map((r) => ({ reg: r.reg, sign: (r.sign * sign) as 1 | -1 }))],
				by: a.by + sign * b.by,
			};
		}
		return null;
	};

	const labels = new Map<string, number>();
	t.forEach((l, i) => {
		const label = LABEL_RE.exec(l);
		if (label) labels.set(label[1], i);
	});
	// The tests go between the code above and the loop.
	if (!dead_from(lines, labels, loop.head, flags_probe)) return null;
	const checks: Check[] = [];
	for (let i = loop.head + 1; i < shape.step; i++) {
		const cmp = CHECK_RE.exec(t[i]);
		if (!cmp || writes.has(cmp[2])) continue;
		let k = i + 1;
		while (t[k] === "") k++;
		const out = /^b\.hs ([\w.$]+)$/.exec(t[k]);
		if (!out || inside.has(out[1])) continue;
		const value = trace(cmp[1], i, 4);
		if (!value || Math.abs(value.by) > 4095 || value.regs.length > 2) continue;
		if (value.regs.length > 0 && value.regs[0].sign < 0) continue;
		if (!dead_from(lines, labels, k + 1, flags_probe)) continue;
		checks.push({ at: i, branch: k, value, bound: cmp[2] });
	}
	if (checks.length < MIN_CHECKS || checks.length > MAX_CHECKS) return null;

	const a = analyze_cfg(lines.join("\n"));
	const spare = a ? spare_registers(a, t, loop) : [];
	if (spare.length < 3) return null;
	const [last, low, high] = spare;
	const slow = `Lchecked_${id}`;
	const fast = `Lunchecked_${id}`;
	const done = `Ldone_${id}`;
	const work = (into: string, from: string, by: number): string[] =>
		by === 0
			? into === from
				? []
				: [`mov ${into}, ${from}`]
			: [`${by < 0 ? "sub" : "add"} ${into}, ${from}, #${Math.abs(by)}`];
	const { index, bound } = shape;
	const before: string[] = [];
	// The last value the index takes.
	if (shape.equal) {
		if (bound.startsWith("#")) before.push(`mov ${last}, ${bound}`);
		else {
			before.push(`add ${last}, ${bound}, #1`, `cmp ${index}, ${last}`, `b.ge ${slow}`);
			before.push(`sub ${last}, ${last}, #1`);
		}
	} else if (bound.startsWith("#")) before.push(`mov ${last}, #${Number(bound.slice(1)) - 1}`);
	if (bound.startsWith("#")) before.push(`cmp ${index}, ${last}`, `b.gt ${slow}`);
	else if (!shape.equal) {
		before.push(`cmp ${index}, ${bound}`, `b.ge ${slow}`, `sub ${last}, ${bound}, #1`);
	}
	before.push(`tbnz ${index}, #63, ${slow}`);
	const asked = new Set<string>();
	for (const { value, bound: n } of checks) {
		const key = JSON.stringify([value, n]);
		if (asked.has(key)) continue;
		asked.add(key);
		/** The value when the index is `i`. */
		const at = (i: string, into: string): [string, string[]] => {
			const list = value.regs.slice();
			let from = value.times ? i : list.shift()!.reg;
			const out: string[] = [];
			for (const r of list) {
				out.push(`${r.sign > 0 ? "add" : "sub"} ${into}, ${from}, ${r.reg}`);
				from = into;
			}
			if (value.by !== 0) {
				out.push(...work(into, from, value.by));
				from = into;
			}
			return [from, out];
		};
		if (value.times === 0 && value.regs.length === 0) return null;
		const [top, top_lines] = at(last, high);
		before.push(...top_lines, `cmp ${top}, ${n}`, `b.hs ${slow}`);
		// The index alone is known not to wrap.
		if (value.times === 0 || (value.regs.length === 0 && value.by >= 0)) continue;
		const [first, first_lines] = at(index, low);
		before.push(...first_lines, `cmp ${first}, ${top}`, `b.hi ${slow}`);
	}

	const gone = new Set(checks.flatMap((c) => [c.at, c.branch]));
	const copy: string[] = [];
	for (let i = loop.head; i <= loop.back; i++) {
		if (gone.has(i) || t[i] === "") continue;
		const label = LABEL_RE.exec(t[i]);
		if (label) {
			if (i === loop.head) copy.push(`${fast}:`);
			else if (jumped.has(label[1])) copy.push(`${fast}_${label[1].replace(/^[.$]+/, "")}:`);
			continue;
		}
		const j = TARGET_RE.exec(t[i]);
		if (j && inside.has(j[2])) {
			const to = j[2] === head ? fast : `${fast}_${j[2].replace(/^[.$]+/, "")}`;
			copy.push(`${t[i].slice(0, -j[2].length)}${to}`);
		} else copy.push(lines[i]);
	}
	return [
		...lines.slice(0, loop.head),
		...before,
		...copy,
		`b ${done}`,
		`${slow}:`,
		...lines.slice(loop.head, loop.back + 1),
		`${done}:`,
		...lines.slice(loop.back + 1),
	];
}

/** loop_checks over lines: returns `input` itself when nothing changed. */
export function loop_checks_lines(input: string[]): string[] {
	if (!loop_checks_on) return input;
	let ids = 0;
	let changed = false;
	const result = with_call_reads(input, () => {
		const out: string[] = [];
		for (const [start, end] of function_chunk_bounds(input)) {
			let chunk = input.slice(start, end);
			const tried = new Set<string>();
			while (chunk.some((l) => l.includes("b.hs "))) {
				const t = chunk.map(code);
				const next = call_free_loops(t).find(
					(l) => !tried.has(t[l.head]) && !/^L(?:un)?checked_/.test(t[l.head]) && shape_of(t, l),
				);
				if (!next) break;
				tried.add(t[next.head]);
				const moved = rewrite_loop(chunk, next, ids);
				if (moved) {
					ids++;
					chunk = moved;
					changed = true;
				}
			}
			for (const l of chunk) out.push(l);
		}
		return out;
	});
	// The indexes only the checks read.
	return changed ? drop_unread_lines(result) : input;
}
