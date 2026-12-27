import { flat_lines } from "../build_common/asm_lines.ts";
import { exact_defs } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";
import { dead_from, LABEL_RE, reg_probe } from "./asm_zero_branch.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * A `memcpy` or zeroing `memset` of a small known size is written out.
 *
 * A struct of more than a few words is copied and cleared by calls, though
 * its size is a constant (`clang` writes these out too):
 *
 *     mov x0, x20                   mov x0, x20
 *     mov x1, x21                   mov x1, x21
 *     mov x2, x22    // 88     →    ldp q16, q17, [x1]
 *     bl _memcpy                    stp q16, q17, [x0]
 *                                   …
 *                                   ldr x16, [x1, #80]
 *                                   str x16, [x0, #80]
 *
 * The call clobbers every register the copy uses (v16, v17, x16), so none of
 * them holds anything, and x0 still holds the destination, as the call would
 * return it. The size (and the byte `memset` writes) comes from:
 *
 * - a `mov` of a constant earlier in the same block, through register copies;
 * - or a callee-saved register written once in the function, in its entry
 *   block (its own restore aside).
 *
 * Runs after the passes that follow memory, which know calls better than they
 * know a 32-byte store, and before the ones that drop unneeded saves and
 * frames: a function whose only calls were these no longer needs either.
 *
 * Kill-switch: `set_inline_copies_enabled(false)`.
 */

let inline_copies_on = true;

export function set_inline_copies_enabled(enabled: boolean): void {
	inline_copies_on = enabled;
}

/** The most bytes written out: four `ldp`/`stp` pairs, as `clang` does. */
const MAX_BYTES = 128;
const CALL_RE = /^bl _(memcpy|memset)$/;
const CONST_RE = /^mov [xw]\d+, #(\d+)$/;
const ZERO_RE = /^mov (?:x\d+, xzr|w\d+, wzr)$/;
const COPY_RE = /^mov x\d+, (x\d+)$/;
const RESTORE_RE = /^(?:ldr x\d+|ldp x\d+, x\d+), \[sp\], #\d+$/;

/** inline_copies over lines: returns `input` itself when nothing changed. */
export function inline_copies_lines(input: string[]): string[] {
	if (!inline_copies_on) return input;
	const t = input.map(code);
	const calls: number[] = [];
	t.forEach((l, i) => {
		if (CALL_RE.test(l)) calls.push(i);
	});
	if (calls.length === 0) return input;
	const labels = new Map<string, number>();
	const twice = new Set<string>();
	t.forEach((l, i) => {
		const m = LABEL_RE.exec(l);
		if (!m) return;
		if (labels.has(m[1])) twice.add(m[1]);
		labels.set(m[1], i);
	});
	for (const name of twice) labels.delete(name);
	const out = input.slice();
	let changed = false;
	for (const i of calls) {
		const size = constant_at(t, i, "x2");
		if (size === null || size === 0 || size > MAX_BYTES) continue;
		const copy = t[i] === "bl _memcpy";
		if (!copy && constant_at(t, i, "x1") !== 0) continue;
		out[i] = (copy ? copy_code(size) : zero_code(size)).join("\n");
		t[i] = "";
		changed = true;
		// The arguments the call took and the copy doesn't.
		for (const reg of copy ? ["x2"] : ["x2", "x1"]) {
			const set = argument_line(t, i, reg);
			if (set < 0 || !dead_from(t, labels, i + 1, reg_probe(reg))) continue;
			t[set] = "";
			out[set] = "";
		}
	}
	return changed ? flat_lines(out) : input;
}

/** The registers a line writes; null when it isn't an instruction we can read. */
function defs_of(line: string): string[] | null {
	const instr = parse_asm_instruction_shared(line, 0);
	return instr ? exact_defs(instr).map((r) => r.replace(/^w/, "x")) : null;
}

/** The constant `reg` holds just before line `at`, if that is known. */
function constant_at(t: string[], at: number, reg: string): number | null {
	for (let k = at - 1; k >= 0; k--) {
		const l = t[k];
		if (!l) continue;
		if (LABEL_RE.test(l)) return entry_constant(t, at, reg);
		if (/^(?:b|br|ret)\b(?!\.)/.test(l)) return null;
		if (/^blr? /.test(l)) {
			if (!is_saved(reg)) return null;
			continue;
		}
		const defs = defs_of(l);
		if (!defs) return null;
		if (!defs.includes(reg)) continue;
		const value = CONST_RE.exec(l);
		if (value) return Number(value[1]);
		if (ZERO_RE.test(l)) return 0;
		const from = COPY_RE.exec(l);
		if (!from) return null;
		reg = from[1];
	}
	return null;
}

function is_saved(reg: string): boolean {
	const n = Number(reg.slice(1));
	return n >= 19 && n <= 28;
}

/** The constant a callee-saved register is given in the entry block of the
 *  function around `at`, when nothing else in the function writes it. */
function entry_constant(t: string[], at: number, reg: string): number | null {
	if (!is_saved(reg)) return null;
	const local = (l: string): boolean => /^[.L\d]/.test(l);
	let start = at;
	while (start >= 0 && !(LABEL_RE.test(t[start]) && !local(t[start]))) start--;
	if (start < 0) return null;
	let value: number | null = null;
	let entry = true;
	let framed = false;
	for (let k = start + 1; k < t.length; k++) {
		const l = t[k];
		if (!l) continue;
		if (LABEL_RE.test(l)) {
			if (!local(l)) break;
			entry = false;
			continue;
		}
		if (l.startsWith("stp x29, x30, [sp, #-")) framed = true;
		if (l.startsWith(".") || RESTORE_RE.test(l)) continue;
		const defs = defs_of(l);
		if (!defs) return null;
		if (!defs.includes(reg)) continue;
		const set = CONST_RE.exec(l);
		if (!set || !entry || !framed || value !== null || k > at) return null;
		value = Number(set[1]);
	}
	return value;
}

/** The line in the call's block that sets argument `reg`, if nothing between
 *  it and the call reads it. */
function argument_line(t: string[], at: number, reg: string): number {
	const named = new RegExp(`\\b[xw]${reg.slice(1)}\\b`);
	for (let k = at - 1; k >= 0; k--) {
		if (!t[k]) continue;
		if (LABEL_RE.test(t[k]) || /^(?:b|bl|blr|br|ret|cbn?z|tbn?z)\b/.test(t[k])) return -1;
		if (!named.test(t[k])) continue;
		return new RegExp(`^mov [xw]${reg.slice(1)}, `).test(t[k]) ? k : -1;
	}
	return -1;
}

function at(base: string, offset: number): string {
	return offset ? `[${base}, #${offset}]` : `[${base}]`;
}

/** Copy `size` bytes from x1 to x0. */
function copy_code(size: number): string[] {
	const out: string[] = [];
	let o = 0;
	for (; size - o >= 32; o += 32) {
		out.push(`ldp q16, q17, ${at("x1", o)}`, `stp q16, q17, ${at("x0", o)}`);
	}
	if (size - o >= 16) {
		out.push(`ldr q16, ${at("x1", o)}`, `str q16, ${at("x0", o)}`);
		o += 16;
	}
	for (const [bytes, suffix, reg] of TAIL) {
		if (size - o < bytes) continue;
		out.push(`ldr${suffix} ${reg}16, ${at("x1", o)}`, `str${suffix} ${reg}16, ${at("x0", o)}`);
		o += bytes;
	}
	return out;
}

const TAIL: [number, string, string][] = [
	[8, "", "x"],
	[4, "", "w"],
	[2, "h", "w"],
	[1, "b", "w"],
];

/** Clear `size` bytes at x0. */
function zero_code(size: number): string[] {
	const out: string[] = [];
	let o = 0;
	if (size >= 32) out.push("movi v16.2d, #0");
	for (; size - o >= 32; o += 32) out.push(`stp q16, q16, ${at("x0", o)}`);
	if (size - o >= 16) {
		out.push(`stp xzr, xzr, ${at("x0", o)}`);
		o += 16;
	}
	for (const [bytes, suffix, reg] of TAIL) {
		if (size - o < bytes) continue;
		out.push(`str${suffix} ${reg}zr, ${at("x0", o)}`);
		o += bytes;
	}
	return out;
}
