import { is_panic_branch, line_ends_straight_line } from "./asm_classify.ts";
import { exact_defs } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Push/pop forwarding: a value pushed and popped again on a straight line
 * becomes a register move.
 *
 *     str x0, [sp, #-16]!                 mov x2, x24
 *     mov x2, x24                  →      mov x1, x0
 *     ldr x1, [sp], #16
 *
 * The range loop's test stages its induction through the stack this way,
 * and loop rotation copies the test to the bottom of the loop, so every
 * iteration paid a store and a load for a compare.
 *
 * A pair (`stp x0, x1` … `ldp x2, x3`) becomes two moves the same way.
 *
 * A float is pushed through a general register, which the lines before the
 * pop may reuse. Its own register still holds it, so the pop reads that:
 *
 *     fmov x1, d8
 *     str x1, [sp, #-16]!                 fmov x1, d8
 *     add x1, x13, x12             →      add x1, x13, x12
 *     ldr x1, [sp], #16                   fmov x1, d8
 *
 * Soundness — the popped word is the pushed register's value when, between
 * the push and the pop:
 * - nothing names sp (no other push, pop, frame-relative access or sp
 *   arithmetic), so the pop reads the slot the push wrote;
 * - no pushed register (x or w view) is redefined, so each still holds the
 *   pushed bits at the pop; or, for a register copied from dN by the line
 *   before the push, nothing names FP register N in any view;
 * - control stays on the straight line: labels, directives, branches,
 *   calls, returns and unparsed lines end the scan.
 * Dropping both halves leaves sp where it was. The word below sp that the
 * push wrote is dead once the pop has run.
 *
 * Kill-switch: `set_push_pop_forward_enabled(false)`.
 */

let push_pop_on = true;

export function push_pop_forward_enabled(): boolean {
	return push_pop_on;
}

export function set_push_pop_forward_enabled(enabled: boolean): void {
	push_pop_on = enabled;
}

const PUSH_RE = /^str (x\d+), \[sp, #-16\]!$/;
const POP_RE = /^ldr (x\d+), \[sp\], #16$/;
const PUSH_PAIR_RE = /^stp (x\d+), (x\d+), \[sp, #-16\]!$/;
const POP_PAIR_RE = /^ldp (x\d+), (x\d+), \[sp\], #16$/;
const FLOAT_COPY_RE = /^fmov (x\d+), d(\d+)$/;
const LABEL_RE = /^(?:[A-Za-z_.$][\w.$]*|\d+):/;
const SP_RE = /\bsp\b|\bwsp\b/;
/** Lines scanned past a push before giving up. */
const WINDOW = 16;

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

/** push_pop_forward over lines: returns `input` itself when nothing changed. */
export function push_pop_forward_lines(input: string[]): string[] {
	if (!push_pop_on) return input;
	let lines = input;
	// Inner pairs go first: an outer push sees the inner pair's sp traffic
	// and stops, so it is picked up on the next round.
	for (let round = 0; round < 4; round++) {
		const next = forward_round(lines);
		if (next === lines) break;
		lines = next;
	}
	return lines;
}

/** The moves that load the popped registers from the pushed ones, in an order
 *  where neither overwrites the other's source; null for a swap. */
function pop_moves(popped: string[], pushed: string[]): [string, string][] | null {
	const moves = popped
		.map((to, k): [string, string] => [to, pushed[k]])
		.filter(([to, from]) => to !== from);
	if (moves.length === 2 && moves[0][0] === moves[1][1]) {
		if (moves[1][0] === moves[0][1]) return null;
		moves.reverse();
	}
	return moves;
}

function forward_round(input: string[]): string[] {
	let out: string[] | null = null;
	for (let i = 0; i < input.length; i++) {
		const text = code(input[i]);
		const push = PUSH_RE.exec(text) ?? PUSH_PAIR_RE.exec(text);
		if (!push) continue;
		const pushed = push.slice(1);
		const kept = new Set(pushed.flatMap((x) => [x, `w${x.slice(1)}`]));
		// The FP register the pushed bits were copied from, while it holds them.
		const copy = FLOAT_COPY_RE.exec(i > 0 ? code(input[i - 1]) : "");
		let float = copy && pushed.length === 1 && copy[1] === pushed[0] ? copy[2] : null;
		const names_float = new RegExp(`\\b[bhsdqv]${float}\\b`);
		let redefined = false;
		let seen = 0;
		for (let j = i + 1; j < input.length && seen < WINDOW; j++) {
			const t = code(input[j]);
			if (t === "") continue;
			seen++;
			const pop = pushed.length === 1 ? POP_RE.exec(t) : POP_PAIR_RE.exec(t);
			if (pop) {
				const moves = pop_moves(pop.slice(1), pushed);
				if (!moves) break;
				const indent = input[j].match(/^\s*/)?.[0] ?? "";
				out ??= input.slice();
				out[i] = "";
				if (redefined) out[j] = `${indent}fmov ${pop[1]}, d${float}`;
				else out[j] = moves.map(([to, from]) => `${indent}mov ${to}, ${from}`).join("\n");
				i = j;
				break;
			}
			// A panic never comes back to pop.
			if (is_panic_branch(t)) continue;
			if (LABEL_RE.test(t) || t.startsWith(".") || line_ends_straight_line(t) || SP_RE.test(t))
				break;
			const instr = parse_asm_instruction_shared(input[j], j + 1);
			if (!instr) break;
			const defs = exact_defs(instr);
			if (float !== null && names_float.test(t)) float = null;
			if (defs.some((d) => kept.has(d))) redefined = true;
			if (redefined && float === null) break;
		}
	}
	if (!out) return input;
	return out.flatMap((l, k) => (l === "" && input[k] !== "" ? [] : l.split("\n")));
}
