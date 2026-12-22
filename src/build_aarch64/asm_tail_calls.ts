import { function_end, function_names } from "./asm_function_extent.ts";
import { bump_liveness_epoch, set_tail_targets, tail_targets } from "./asm_liveness.ts";

/**
 * Tail calls.
 *
 * A call whose result (or nothing) is all that remains to return —
 *
 *     bl Map_int_int_add_insert
 *   L.return_Map_int_int_add:
 *     add sp, sp, #64
 *     ldr x19, [sp], #16
 *     ldp x29, x30, [sp], #16
 *     ret
 *
 * — becomes the epilogue followed by a jump, `… ldp x29, x30, [sp], #16;
 * b Map_int_int_add_insert`: the callee returns straight to our caller.
 * The function is then call-free, so the leaf passes (asm_leaf_param_regs.ts
 * and its neighbours) may keep its parameters in caller-saved registers
 * instead of frame slots, and the hit path of a function whose only call is
 * its slow path (Map.add) runs without reloads.
 *
 * Soundness:
 * - only the epilogue (the local-area pop, callee-saved restores, the
 *   frame-record pop) runs between the call and `ret`, possibly through unconditional
 *   jumps to the function's own labels — x0/x1/d0 pass through unchanged;
 * - the callee is defined in the module text, so it is ordinary Nomen code;
 * - nothing the callee receives can point into our frame: the function never
 *   copies x29 or sp into a register (`add xN, x29, #k`, `mov xN, sp`) and
 *   passes nothing on the stack (no store to `[sp, #k]` other than a
 *   pre-indexed push) — the frame is gone by the time the callee runs.
 *
 * The jump targets are registered (asm_liveness.ts `tail_targets`) so the
 * CFG analysis treats `b F` as an exit and liveness as reading F's
 * arguments, as a `bl` does.
 */

// Epilogue lines: the local-area pop and restores of callee-saved registers
// (x19–x28, d8–d15) or the frame record. A pop into any other register is
// the body's own (a value parked across the call), not the epilogue.
const CS = "(?:x19|x2[0-8]|d(?:[89]|1[0-5]))";
const EPILOGUE_RE = new RegExp(
	`^(add sp, sp, #\\d+|ldr ${CS}, \\[sp\\], #\\d+|ldp ${CS}, ${CS}, \\[sp\\], #\\d+|ldp x29, x30, \\[sp\\], #16)$`,
);
const LOCAL_B_RE = /^b ([\w.$]+)$/;
const LABEL_RE = /^([\w.$]+):$/;

function code(line: string): string {
	const t = line.trim();
	const c = t.indexOf("//");
	return c < 0 ? t : t.slice(0, c).trim();
}

export function tail_calls_lines(input: string[]): string[] {
	// Functions: a `name:` label whose previous non-blank line is `.p2align`
	// or a `.globl`/alias header, up to the function's end.
	const defined = new Set<string>();
	for (const l of input) {
		const m = /^\s*\.globl\s+(\S+)/.exec(l);
		if (m) defined.add(m[1]);
	}
	for (let i = 0; i < input.length; i++) {
		const m = LABEL_RE.exec(code(input[i]));
		if (!m) continue;
		let q = i - 1;
		while (q >= 0 && code(input[q]) === "") q--;
		if (q >= 0 && code(input[q]).startsWith(".p2align")) defined.add(m[1]);
	}
	let out: string[] | null = null;
	let start = 0;
	const names = function_names(input);
	while (start < input.length) {
		// The function runs past a mid-body `.p2align` (asm_function_extent.ts):
		// a frame escape or stack argument there must block the rewrite too.
		const end = function_end(input, start, names);
		const res = rewrite_function(input, start, end, defined);
		if (res) {
			out ??= input.slice();
			for (const [k, text] of res) out[k] = text;
		}
		start = end;
	}
	return out ?? input;
}

function rewrite_function(
	lines: string[],
	start: number,
	end: number,
	defined: Set<string>,
): Map<number, string> | null {
	const labels = new Map<string, number>();
	const calls: number[] = [];
	let framed = false;
	for (let i = start; i < end; i++) {
		const t = code(lines[i]);
		if (!t) continue;
		const lm = LABEL_RE.exec(t);
		if (lm) {
			labels.set(lm[1], i);
			continue;
		}
		if (t === "stp x29, x30, [sp, #-16]!") framed = true;
		if (t === "mov x29, sp") continue;
		// The frame must not escape into a register or onto the stack.
		if (/^(add|sub|mov|adds|subs)\s+[xw]\d+, (x29|sp|fp)\b/.test(t)) return null;
		if (/^st\w*\s.*\[sp(, #-?\d+)?\]$/.test(t)) return null;
		if (/^st\w*\s.*\[sp, #-?\d+\]!$/.test(t) && !/\[sp, #-\d+\]!$/.test(t)) return null;
		if (/^(blr|br|svc)\b/.test(t)) return null;
		const bm = /^bl ([\w.$]+)$/.exec(t);
		if (bm && defined.has(bm[1])) calls.push(i);
	}
	if (!framed || calls.length === 0) return null;
	const edits = new Map<number, string>();
	for (const c of calls) {
		const target = /^bl ([\w.$]+)$/.exec(code(lines[c]))![1];
		const epi = epilogue_after(lines, c + 1, end, labels);
		if (!epi) continue;
		edits.set(c, [...epi, `b ${target}`].join("\n"));
		tail_targets().add(target);
		bump_liveness_epoch();
	}
	return edits.size > 0 ? edits : null;
}

/** The epilogue lines from line `i` to the function's `ret`, when they are all
 *  that runs on the way there (labels and jumps to local ones aside). */
function epilogue_after(
	lines: string[],
	i: number,
	end: number,
	labels: Map<string, number>,
): string[] | null {
	const epi: string[] = [];
	for (let steps = 0; steps < 64 && i < end; steps++, i++) {
		const t = code(lines[i]);
		if (!t || LABEL_RE.test(t)) continue;
		if (t === "ret") return epi.includes("ldp x29, x30, [sp], #16") ? epi : null;
		if (EPILOGUE_RE.test(t)) {
			epi.push(t);
			continue;
		}
		const b = LOCAL_B_RE.exec(t);
		if (!b || !labels.has(b[1])) return null;
		i = labels.get(b[1])!;
	}
	return null;
}

const FREE_RE = /^\s*bl (_free|_nomen_free|_nomen_free_wrap)\b/;

/**
 * A `free` that ends a function is a jump, by the same rewrite. Every
 * destructor of a struct whose last field owns heap memory ends with one: a
 * tree's saves a return per node (about 1% of binarytrees and merkletrees).
 *
 * None of the frame checks above apply: the argument is a heap pointer, and
 * nothing goes on the stack. Runs after the audit rewrite has settled which
 * `free` each call names, so no pass has to know `b _free` ends a function.
 */
export function tail_frees_lines(input: string[]): string[] {
	let out: string[] | null = null;
	let names: Set<string> | null = null;
	let end = 0;
	let labels = new Map<string, number>();
	for (let i = 0; i < input.length; i++) {
		const m = FREE_RE.exec(input[i]);
		if (!m) continue;
		if (i >= end) {
			names ??= function_names(input);
			let start = end;
			while ((end = function_end(input, start, names)) <= i) start = end;
			labels = new Map();
			for (let k = start; k < end; k++) {
				const l = LABEL_RE.exec(code(input[k]));
				if (l) labels.set(l[1], k);
			}
		}
		const epi = epilogue_after(input, i + 1, end, labels);
		if (epi) (out ??= input.slice())[i] = [...epi, `b ${m[1]}`].join("\n");
	}
	return out ? out.flatMap((l) => (l.includes("\n") ? l.split("\n") : [l])) : input;
}

export { set_tail_targets };
