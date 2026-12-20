import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { line_ends_straight_line } from "./asm_classify.ts";
import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { compute_live_in, live_before, type RegMask, xw_live } from "./asm_liveness.ts";
import { chunk_memo, new_chunk_memo } from "./memo.ts";

/**
 * Float values staged through general registers and the stack.
 *
 * 1. Direct loads. A container element read yields its bits in x0, so a
 *    float one crosses register files on every read:
 *
 *        ldr x0, [x0, x23, lsl #3]      →      ldr d0, [x0, x23, lsl #3]
 *        fmov d0, x0
 *
 *    The same 8 bytes land in dN either way; sound when x0 is dead after
 *    the `fmov` (the load may still read it as its base).
 *
 * 2. Push/pop forwarding. A float operation with two compound operands
 *    parks the left one on the stack while the right one is built:
 *
 *        str d0, [sp, #-16]!            →      fmov d2, d0
 *        ... (redefines d0)                    ...
 *        ldr d0, [sp], #16              →      fmov d0, d2
 *
 *    The parking register is a caller-saved one the function never named,
 *    so nothing on the line can clobber it: sound when nothing between the
 *    two names sp and control stays on the straight line (no label, branch,
 *    call or directive), as in asm_push_pop.ts. The staging folds of
 *    asm_fp_dce.ts then merge the moves into their neighbours.
 *
 * Kill-switch: `set_float_staging_enabled(false)`.
 */

let float_staging_on = true;

export function set_float_staging_enabled(enabled: boolean): void {
	float_staging_on = enabled;
}

const LOAD_RE = /^ldr (x\d+), (\[[^\]]*\])$/;
const BITS_RE = /^fmov (d\d+), (x\d+)$/;
const PUSH_RE = /^str (d\d+), \[sp, #-16\]!$/;
const POP_RE = /^ldr (d\d+), \[sp\], #16$/;
const LABEL_RE = /^(?:[A-Za-z_.$][\w.$]*|\d+):/;
const SP_RE = /\bw?sp\b/;
const FP_UNIT_RE = /\b[vqdshb](\d+)\b/g;
/** Lines scanned past a push before giving up. */
const WINDOW = 40;
/** Caller-saved FP registers, the ones emission names least first. */
const PARKING = [31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 7, 6, 5, 4, 3, 2];

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

function indent_of(line: string): string {
	return line.match(/^\s*/)?.[0] ?? "";
}

const memo = new_chunk_memo();

/** float_staging over lines: returns `input` itself when nothing changed. */
export function float_staging_lines(input: string[]): string[] {
	if (!float_staging_on) return input;
	const cache = chunk_memo(memo);
	const out: string[] = [];
	let changed = false;
	for (const [start, end] of function_chunk_bounds(input)) {
		const lines = input.slice(start, end);
		if (!lines.some((l) => l.includes("fmov d") || l.includes("str d"))) {
			for (const l of lines) out.push(l);
			continue;
		}
		const key = join_lines(lines);
		let text = cache.get(key);
		if (text === undefined) {
			const next = direct_loads(forward_pushes(lines));
			text = next === lines ? null : join_lines(next);
			cache.set(key, text);
		}
		if (text !== null) changed = true;
		for (const l of text === null ? lines : split_lines(text)) out.push(l);
	}
	return changed ? out : input;
}

function direct_loads(lines: string[]): string[] {
	const pairs: { load: number; move: number; x: string; d: string; mem: string }[] = [];
	for (let i = 0; i < lines.length; i++) {
		const load = LOAD_RE.exec(code(lines[i]));
		if (!load) continue;
		let j = i + 1;
		while (j < lines.length && code(lines[j]) === "") j++;
		const move = j < lines.length ? BITS_RE.exec(code(lines[j])) : null;
		if (!move || move[2] !== load[1]) continue;
		pairs.push({ load: i, move: j, x: load[1], d: move[1], mem: load[2] });
	}
	if (pairs.length === 0) return lines;
	const a = analyze_cfg(join_lines(lines));
	if (!a) return lines;
	const live_in: RegMask[] = compute_live_in(a);
	let out: string[] | null = null;
	for (const p of pairs) {
		if (!a.line_block || a.line_block[p.move] < 0) continue;
		// `live_before(f)` is the state after line f.
		if (xw_live(live_before(a, live_in, p.move), p.x)) continue;
		out ??= lines.slice();
		out[p.load] = `${indent_of(lines[p.load])}ldr ${p.d}, ${p.mem}`;
		out[p.move] = "";
	}
	return out ? out.filter((l, k) => l !== "" || lines[k] === "") : lines;
}

function fp_units(lines: string[], from: number, to: number): Set<number> {
	const units = new Set<number>();
	for (let i = from; i < to; i++) {
		for (const m of code(lines[i]).matchAll(FP_UNIT_RE)) units.add(Number(m[1]));
	}
	return units;
}

function forward_pushes(input: string[]): string[] {
	if (!input.some((l) => PUSH_RE.test(code(l)))) return input;
	const named = fp_units(input, 0, input.length);
	const free = PARKING.filter((r) => !named.has(r));
	let lines = input;
	// Inner pairs go first: an outer push sees the inner pair's sp traffic
	// and stops, so it is picked up on the next round.
	for (let round = 0; round < 6; round++) {
		const next = forward_round(lines, free);
		if (next === lines) break;
		lines = next;
	}
	return lines;
}

function forward_round(input: string[], free: number[]): string[] {
	let out: string[] | null = null;
	for (let i = 0; i < input.length; i++) {
		const push = PUSH_RE.exec(code(input[i]));
		if (!push) continue;
		let seen = 0;
		for (let j = i + 1; j < input.length && seen < WINDOW; j++) {
			const t = code(input[j]);
			if (t === "") continue;
			seen++;
			const pop = POP_RE.exec(t);
			if (pop) {
				// A register an inner pair took is busy only on that pair's line.
				const busy = fp_units(input, i + 1, j);
				const r = free.find((f) => !busy.has(f));
				if (r === undefined) break;
				out ??= input.slice();
				out[i] = `${indent_of(input[i])}fmov d${r}, ${push[1]}`;
				out[j] = `${indent_of(input[j])}fmov ${pop[1]}, d${r}`;
				i = j;
				break;
			}
			if (LABEL_RE.test(t) || t.startsWith(".") || line_ends_straight_line(t) || SP_RE.test(t))
				break;
		}
	}
	return out ?? input;
}
