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
 * A check with two sides (`if i < 0 || i >= n { panic(…) }`) also jumps to the
 * panic from its first side, so the panic has a label. That jump goes to the
 * stub instead. These move later (`park_labelled`): an inlined body's checks sit
 * between a push and its pop, and the passes that remove such pairs need to see
 * every way out of them. A function with no pair left moves its panics after the
 * first of those passes, any other after the last (`park_rest`).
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

/** A conditional branch and its target. */
const BRANCH_RE = /^(?:b\.\w+|[ct]bn?z .+,) ([\w.$]+)$/;
/** Any branch to a label. */
const JUMP_RE = /^(?:b|b\.\w+|[ct]bn?z .+,) ([\w.$]+)$/;
const LABEL_RE = /^[A-Za-z_.$][\w.$]*:$/;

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

/** The same branch taken on the opposite outcome, to `to`; undefined for a
 *  line that isn't a conditional branch to `from`. */
function inverted(line: string, from: string, to: string): string | undefined {
	const b = /^b\.(\w+) ([\w.$]+)$/.exec(line);
	if (b) return b[2] === from && INVERSE[b[1]] ? `b.${INVERSE[b[1]]} ${to}` : undefined;
	const z = /^([ct]b)(n?)z (.+), ([\w.$]+)$/.exec(line);
	return z && z[4] === from ? `${z[1]}${z[2] ? "" : "n"}z ${z[3]}, ${to}` : undefined;
}

/** Takes the panics out before the other passes run, so they see code that
 *  only branches away: each becomes a branch to a stub at the function's end,
 *  one stub for each message. `restore` puts the panics back in the stubs. */
export function cold_panics(): {
	park: (input: string[]) => string[];
	park_labelled: (input: string[]) => string[];
	park_rest: (input: string[]) => string[];
	restore: (input: string[]) => string[];
} {
	const parked = new Map<string, string[]>();
	return {
		park: function park_panics_lines(input: string[]): string[] {
			return cold_panics_on ? park(input, parked, () => false) : input;
		},
		park_labelled: function park_labelled_panics_lines(input: string[]): string[] {
			return cold_panics_on ? park(input, parked, (t) => !pushes(t)) : input;
		},
		park_rest: function park_rest_panics_lines(input: string[]): string[] {
			return cold_panics_on ? park(input, parked, () => true) : input;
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

/** Whether a function's body (after its frame is set up) pushes a register. */
function pushes(t: string[]): boolean {
	return t.slice(t.indexOf("mov x29, sp") + 1).some((l) => /^st[rp] .*\[sp, #-\d+\]!$/.test(l));
}

/** `labelled`: whether a function's labelled panics move too. */
function park(
	input: string[],
	parked: Map<string, string[]>,
	labelled: (t: string[]) => boolean,
): string[] {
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
		const with_labels = labelled(t);
		// Labels the panics had, and the stubs that took their place.
		const moved = new Map<string, string>();
		const first_line = out.length;
		for (let i = 0; i < t.length; i++) {
			out.push(input[start + i]);
			const target = i < last ? BRANCH_RE.exec(t[i])?.[1] : undefined;
			if (target) {
				// `b.lo Lok; <panic>; Lok:`, the panic perhaps labelled.
				const labels: string[] = [];
				let at = next(i + 1);
				for (; LABEL_RE.test(t[at] ?? ""); at = next(at + 1)) labels.push(t[at].slice(0, -1));
				const after = panic_end(t, at);
				if (
					after > 0 &&
					after <= last &&
					(labels.length === 0 || with_labels) &&
					t[next(after)] === `${target}:`
				) {
					const to = stub(at, after);
					const branch = inverted(t[i], target, to);
					if (branch) {
						out[out.length - 1] = branch;
						for (const l of labels) moved.set(l, to);
						i = after - 1;
					}
				}
			}
			if (i === last) for (const label of stubs.values()) out.push(`${label}:`, `b ${label}`);
		}
		if (moved.size === 0) continue;
		for (let k = first_line; k < out.length; k++) {
			const target = JUMP_RE.exec(code(out[k]))?.[1];
			const to = target && moved.get(target);
			if (to) out[k] = `${code(out[k]).slice(0, -target.length)}${to}`;
		}
	}
	return parked.size ? out : input;
}
