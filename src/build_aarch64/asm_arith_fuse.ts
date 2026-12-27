/**
 * Arithmetic fusion: two-instruction shapes aarch64 does in one.
 *
 * Bitfield extract — a shift then a low mask:
 *
 *     asr x0, x0, #8               ubfx x0, x0, #8, #8
 *     and x0, x0, #255      →
 *
 *   (`lsr` too). The mask keeps `w` bits with `s + w <= 64`, so the bits a
 *   right shift fills in from the top are all masked off and the sign fill
 *   of `asr` never shows.
 *
 * Multiply-add / multiply-subtract — a product consumed by one add or sub:
 *
 *     mul x0, x1, x0               madd x5, x1, x0, x5
 *     add x5, x5, x0        →
 *
 *     mul x0, x1, x2               msub x3, x1, x2, x4
 *     sub x3, x4, x0        →
 *
 *   A constant added from the register that held the multiplier takes a
 *   register that is free there instead:
 *
 *     mul x0, x0, x2               mov x9, #12345
 *     mov x2, #12345        →      madd x0, x0, x2, x9
 *     add x0, x0, x2
 *
 * Multiply by a constant one off a power of two (`h * 33`):
 *
 *     mov x0, #33                  add x1, x13, x13, lsl #5
 *     mul x1, x13, x0       →
 *
 *   (`2^k` is a shift, `2^k - 1` a shift and a subtract). The mov stays
 *   unless its register is dead after the multiply.
 *
 * Soundness: the two instructions must be adjacent (blank lines and
 * comments aside, and for the multiply-add, up to four constant loads into
 * other registers between them), and the intermediate register must be dead after the
 * second one unless the second one overwrites it (the forward walk of
 * asm_zero_branch.ts). The fused form reads the first instruction's
 * sources at the second one's position, which is the same point when they
 * are adjacent. `msub` computes `xa - xn * xm`, so only `sub xE, xC, xD`
 * (the product subtracted) fuses.
 *
 * Kill-switch: `set_arith_fuse_enabled(false)`.
 */

import { dead_from, LABEL_RE, reg_probe } from "./asm_zero_branch.ts";

let arith_fuse_on = true;

export function arith_fuse_enabled(): boolean {
	return arith_fuse_on;
}

export function set_arith_fuse_enabled(enabled: boolean): void {
	arith_fuse_on = enabled;
}

const SHIFT_RE = /^(asr|lsr) (x\d+), (x\d+), #(\d+)$/;
const AND_RE = /^and (x\d+), (x\d+), #(0x[0-9a-fA-F]+|\d+)$/;
const MUL_RE = /^mul (x\d+), (x\d+), (x\d+)$/;
const MOV_IMM_RE = /^mov (x\d+), #(\d+)$/;
const ADD_SUB_RE = /^(add|sub) (x\d+), (x\d+), (x\d+)$/;
const FREE_REGS = ["x9", "x10", "x11", "x12", "x13", "x14", "x15", "x7", "x6", "x5", "x4", "x3"];
/** A constant load: touches only its own register (movk keeps its other bits). */
const CONST_LOAD_RE = /^(?:mov|movz|movn|movk) (x\d+), #/;

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

/**
 * `dest = src * c` without a multiply, for `c` one off a power of two:
 * `2^k` is a shift, `2^k + 1` an add of the shifted value, and `2^k - 1` a
 * shift then a subtract (which needs `dest != src`, since the shift
 * overwrites dest before src is read again).
 */
function constant_multiply(c: bigint, dest: string, src: string): string[] | undefined {
	const log2 = (v: bigint): number | undefined =>
		v > 0n && (v & (v - 1n)) === 0n ? v.toString(2).length - 1 : undefined;
	let k = log2(c);
	if (k !== undefined && k >= 1 && k <= 63) return [`lsl ${dest}, ${src}, #${k}`];
	k = log2(c - 1n);
	if (k !== undefined && k >= 1 && k <= 63) return [`add ${dest}, ${src}, ${src}, lsl #${k}`];
	k = log2(c + 1n);
	if (k !== undefined && k >= 2 && k <= 63 && dest !== src) {
		return [`lsl ${dest}, ${src}, #${k}`, `sub ${dest}, ${dest}, ${src}`];
	}
	return undefined;
}

/** The width of a low mask `2^w - 1` (w >= 1), or undefined. */
function low_mask_width(text: string): number | undefined {
	const v = BigInt(text);
	if (v <= 0n || (v & (v + 1n)) !== 0n) return undefined;
	return v.toString(2).length;
}

/** arith_fuse over lines: returns `input` itself when nothing changed. */
export function arith_fuse_lines(input: string[]): string[] {
	if (!arith_fuse_on) return input;
	let any = false;
	for (const line of input) {
		if (line.includes("mul ") || line.includes("asr ") || line.includes("lsr ")) {
			any = true;
			break;
		}
	}
	if (!any) return input;
	const lines = input.slice();
	const labels = new Map<string, number>();
	const twice = new Set<string>();
	for (let i = 0; i < lines.length; i++) {
		const m = LABEL_RE.exec(code(lines[i]));
		if (!m) continue;
		if (labels.has(m[1])) twice.add(m[1]);
		labels.set(m[1], i);
	}
	for (const name of twice) labels.delete(name);
	const next_code = (from: number): number => {
		let j = from;
		while (j < lines.length && code(lines[j]) === "") j++;
		return j;
	};
	// The intermediate `reg` is not read after line `j` (or `j` rewrites it).
	const dead_after = (j: number, reg: string, dest: string): boolean =>
		dest === reg || dead_from(lines, labels, j + 1, reg_probe(reg));
	let changed = false;
	for (let i = 0; i < lines.length; i++) {
		const t = code(lines[i]);
		const sh = SHIFT_RE.exec(t);
		if (sh) {
			const j = next_code(i + 1);
			if (j >= lines.length) break;
			const and = AND_RE.exec(code(lines[j]));
			if (!and || and[2] !== sh[2]) continue;
			const s = Number(sh[4]);
			const w = low_mask_width(and[3]);
			if (w === undefined || s < 1 || s + w > 64) continue;
			if (!dead_after(j, sh[2], and[1])) continue;
			const indent = lines[i].match(/^\s*/)?.[0] ?? "";
			lines[i] = "";
			lines[j] = `${indent}ubfx ${and[1]}, ${sh[3]}, #${s}, #${w}`;
			changed = true;
			continue;
		}
		const mov = MOV_IMM_RE.exec(t);
		if (mov) {
			const j = next_code(i + 1);
			if (j >= lines.length) break;
			const m = MUL_RE.exec(code(lines[j]));
			if (!m) continue;
			const k_reg = mov[1];
			let src: string | undefined;
			if (m[3] === k_reg && m[2] !== k_reg) src = m[2];
			else if (m[2] === k_reg && m[3] !== k_reg) src = m[3];
			if (!src) continue;
			const shape = constant_multiply(BigInt(mov[2]), m[1], src);
			if (!shape) continue;
			const indent = lines[i].match(/^\s*/)?.[0] ?? "";
			if (dead_after(j, k_reg, m[1])) lines[i] = "";
			lines[j] = shape.map((s) => `${indent}${s}`).join("\n");
			changed = true;
			continue;
		}
		const mul = MUL_RE.exec(t);
		if (mul) {
			const load = next_code(i + 1);
			const addend = MOV_IMM_RE.exec(code(lines[load] ?? ""));
			const reused = addend?.[1];
			if (reused && reused !== mul[1] && (reused === mul[2] || reused === mul[3])) {
				const at = next_code(load + 1);
				const sum = ADD_SUB_RE.exec(code(lines[at] ?? ""));
				const pair = [sum?.[3], sum?.[4]];
				const fits = sum?.[1] === "add" && pair.includes(mul[1]) && pair.includes(reused);
				if (sum && fits && dead_after(at, mul[1], sum[2]) && dead_after(at, reused, sum[2])) {
					const free = FREE_REGS.find(
						(r) => !mul.includes(r) && dead_from(lines, labels, at + 1, reg_probe(r)),
					);
					if (free) {
						lines[i] = "";
						lines[load] = `mov ${free}, #${addend[2]}`;
						lines[at] = `madd ${sum[2]}, ${mul[2]}, ${mul[3]}, ${free}`;
						changed = true;
						continue;
					}
				}
			}
			// Constant loads into other registers may sit between the two
			// (the addend's `mov x2, #12345` of an LCG step): they write
			// neither the product nor the multiply's sources, so the fused
			// instruction, placed at the add, reads the same values.
			let j = next_code(i + 1);
			for (let skips = 0; j < lines.length && skips < 4; skips++) {
				const k = CONST_LOAD_RE.exec(code(lines[j]));
				if (!k || k[1] === mul[1] || k[1] === mul[2] || k[1] === mul[3]) break;
				j = next_code(j + 1);
			}
			if (j >= lines.length) break;
			const as = ADD_SUB_RE.exec(code(lines[j]));
			if (!as) continue;
			const [, op, dest, l, r] = as;
			const prod = mul[1];
			let other: string | undefined;
			if (op === "add") {
				if (l === prod && r !== prod) other = r;
				else if (r === prod && l !== prod) other = l;
			} else if (r === prod && l !== prod) {
				other = l;
			}
			if (!other) continue;
			if (!dead_after(j, prod, dest)) continue;
			const indent = lines[i].match(/^\s*/)?.[0] ?? "";
			lines[i] = "";
			lines[j] =
				`${indent}${op === "add" ? "madd" : "msub"} ${dest}, ${mul[2]}, ${mul[3]}, ${other}`;
			changed = true;
		}
	}
	if (!changed) return input;
	// Drop the emptied lines; a two-instruction constant multiply spans one
	// slot and is split back into lines.
	return lines.flatMap((l, k) => (l === "" && input[k] !== "" ? [] : l.split("\n")));
}
