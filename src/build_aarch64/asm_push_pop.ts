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
 * Soundness — the popped word is the pushed register's value when, between
 * the push and the pop:
 * - nothing names sp (no other push, pop, frame-relative access or sp
 *   arithmetic), so the pop reads the slot the push wrote;
 * - the pushed register (x or w view) is not redefined, so it still holds
 *   the pushed bits at the pop;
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
const LABEL_RE = /^(?:[A-Za-z_.$][\w.$]*|\d+):/;
const FLOW_RE = /^(?:b|bl|blr|br|ret|svc|cbz|cbnz|tbz|tbnz|brk|hlt)\b|^b\./;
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

function forward_round(input: string[]): string[] {
	let out: string[] | null = null;
	for (let i = 0; i < input.length; i++) {
		const push = PUSH_RE.exec(code(input[i]));
		if (!push) continue;
		const xa = push[1];
		const wa = `w${xa.slice(1)}`;
		let seen = 0;
		for (let j = i + 1; j < input.length && seen < WINDOW; j++) {
			const t = code(input[j]);
			if (t === "") continue;
			seen++;
			const pop = POP_RE.exec(t);
			if (pop) {
				const indent = input[j].match(/^\s*/)?.[0] ?? "";
				out ??= input.slice();
				out[i] = "";
				out[j] = pop[1] === xa ? "" : `${indent}mov ${pop[1]}, ${xa}`;
				i = j;
				break;
			}
			if (LABEL_RE.test(t) || t.startsWith(".") || FLOW_RE.test(t) || SP_RE.test(t)) break;
			const instr = parse_asm_instruction_shared(input[j], j + 1);
			if (!instr) break;
			const defs = exact_defs(instr);
			if (defs.includes(xa) || defs.includes(wa)) break;
		}
	}
	if (!out) return input;
	return out.filter((l, k) => l !== "" || input[k] === "");
}
