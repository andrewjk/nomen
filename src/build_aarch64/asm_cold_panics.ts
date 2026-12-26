import { flat_lines } from "../build_common/asm_lines.ts";
import { function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { expand_far_adr_addresses_lines } from "./asm_expand_adr.ts";
import { code } from "./asm_loop_carry.ts";

/**
 * Panics move out of the way of the code they guard.
 *
 * A checked read jumps over its panic every time it succeeds:
 *
 *     cmp x1, #257                    cmp x1, #257
 *     b.lo Lok                        b.hs Lok_panic
 *     mov x0, #2                      ldr x0, [x9, x1, lsl #3]
 *     …                          →    …
 *     svc #0x80                       ret
 *   Lok:                            Lok_panic:
 *     ldr x0, [x9, x1, lsl #3]        mov x0, #2
 *                                     …
 *                                     svc #0x80
 *
 * A taken branch ends the group of instructions the core fetches in one
 * cycle, and the panic's ten instructions push the rest of a loop apart.
 *
 * A panic (build_panic_node: a write, then an exit) never returns, so it
 * needs no jump back and can sit anywhere in its function that nothing falls
 * into: at the function's end.
 *
 * Kill-switch: `set_cold_panics_enabled(false)`.
 */

let cold_panics_on = true;

export function set_cold_panics_enabled(enabled: boolean): void {
	cold_panics_on = enabled;
}

const INVERSE: Record<string, string> = {
	eq: "ne",
	ne: "eq",
	lt: "ge",
	ge: "lt",
	gt: "le",
	le: "gt",
	lo: "hs",
	hs: "lo",
	hi: "ls",
	ls: "hi",
};
const PANIC_MAX = 12;

/** The line after the panic starting at `i`, or -1 when none does. */
function panic_end(t: string[], i: number): number {
	if (t[i] !== "mov x0, #2") return -1;
	let calls = 0;
	let exits = false;
	for (let k = i, seen = 0; k < t.length && seen < PANIC_MAX; k++) {
		if (t[k] === "") continue;
		seen++;
		if (t[k] === "mov x16, #1") exits = true;
		if (t[k] === "svc #0x80") {
			calls++;
			if (calls === 2) return exits ? k + 1 : -1;
		} else if (!/^(?:mov x(?:0|2|16), #\d+|adrp? x1, .+|add x1, x1, .+)$/.test(t[k])) {
			return -1;
		}
	}
	return -1;
}

/** Takes the panics out before the other passes run, so they see code that
 *  only branches away: each becomes a branch to a stub at the function's end,
 *  one stub for each message. `restore` puts the panics back in the stubs. */
export function cold_panics(): {
	park: (input: string[]) => string[];
	restore: (input: string[]) => string[];
} {
	const parked = new Map<string, string[]>();
	return {
		park: function park_panics_lines(input: string[]): string[] {
			return cold_panics_on ? park(input, parked) : input;
		},
		restore: function restore_panics_lines(input: string[]): string[] {
			if (!parked.size) return input;
			return input.flatMap((l) => {
				const b = /^b ([\w.$]+)$/.exec(code(l));
				return (b && parked.get(b[1])) || [l];
			});
		},
	};
}

function park(input: string[], parked: Map<string, string[]>): string[] {
	const out: string[] = [];
	for (const [start, end] of function_chunk_bounds(input)) {
		const t = input.slice(start, end).map(code);
		const next = (i: number): number => {
			while (i < t.length && t[i] === "") i++;
			return i;
		};
		// Where nothing falls through: after the chunk's last such line.
		let last = t.length - 1;
		while (last >= 0 && !/^(?:ret|b [\w.$]+|br x\d+)$/.test(t[last])) last--;
		const stubs = new Map<string, string>();
		const stub = (from: number, to: number): string => {
			const body = input.slice(start + from, start + to).filter((l) => code(l) !== "");
			const key = body.map(code).join("\n");
			let label = stubs.get(key);
			if (!label) {
				label = `.Lpanic_${parked.size}`;
				stubs.set(key, label);
				// expand_far_adr_addresses won't see it.
				parked.set(label, flat_lines(expand_far_adr_addresses_lines(body)));
			}
			return label;
		};
		for (let i = 0; i < t.length; i++) {
			out.push(input[start + i]);
			if (i < last) {
				const branch = /^b\.(\w+) ([\w.$]+)$/.exec(t[i]);
				const at = next(i + 1);
				if (branch && INVERSE[branch[1]]) {
					// `b.lo Lok; <panic>; Lok:`
					const after = panic_end(t, at);
					if (after > 0 && after <= last && t[next(after)] === `${branch[2]}:`) {
						out[out.length - 1] = `b.${INVERSE[branch[1]]} ${stub(at, after)}`;
						i = after - 1;
					}
				}
			}
			if (i === last) for (const label of stubs.values()) out.push(`${label}:`, `b ${label}`);
		}
	}
	return parked.size ? out : input;
}
