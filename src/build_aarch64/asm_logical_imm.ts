/**
 * Logical-immediate fold: `mov xK, #imm` (or `ldr xK, =imm`) immediately followed by
 * `and|orr|eor xD, xN, xK` (either source position) becomes
 * `and|orr|eor xD, xN, #imm` when `imm` is encodable as an AArch64 64-bit
 * bitmask immediate (a rotated run of ones, replicated across 2..64-bit
 * elements). The emitter stages every literal through a register, and a
 * wide mask like 0x80000000 then also costs a movz/movk pair once the
 * large-immediate expansion runs — three instructions for one.
 *
 * The rewritten op is exact on its own (xK still holds imm at that point);
 * the mov goes only when exact liveness proves xK dead after the op (or
 * the op redefines it). x registers only.
 *
 * Runs before expand_large_mov_immediates. Kill-switch:
 * `set_logical_imm_enabled(false)` returns the text unchanged.
 */

import { join_lines, lines_include, split_lines } from "../build_common/asm_lines.ts";
import {
	analyze_function_at_lines,
	function_chunk_start,
	type Analysis,
} from "./asm_cycle_dead_moves.ts";
import { live_before, xw_live } from "./asm_liveness.ts";

let logical_imm_on = true;

export function logical_imm_enabled(): boolean {
	return logical_imm_on;
}

export function set_logical_imm_enabled(enabled: boolean): void {
	logical_imm_on = enabled;
}

const MASK64 = (1n << 64n) - 1n;

/** Whether `value` (any bigint; taken mod 2^64) is a valid 64-bit bitmask
 *  immediate for and/orr/eor. */
export function is_logical_imm64(value: bigint): boolean {
	const v = ((value % (1n << 64n)) + (1n << 64n)) & MASK64;
	if (v === 0n || v === MASK64) return false;
	// The smallest element size the value replicates at.
	let e = 64;
	for (const size of [2, 4, 8, 16, 32]) {
		const m = (1n << BigInt(size)) - 1n;
		const p = v & m;
		let rep = 0n;
		for (let k = 0; k < 64; k += size) rep |= p << BigInt(k);
		if (rep === v) {
			e = size;
			break;
		}
	}
	const em = (1n << BigInt(e)) - 1n;
	const p = v & em;
	if (p === 0n || p === em) return false;
	// A rotated run of ones has exactly two bit transitions around the
	// element's circle.
	const rot = ((p >> 1n) | ((p & 1n) << BigInt(e - 1))) & em;
	let t = p ^ rot;
	let count = 0;
	while (t !== 0n) {
		count += Number(t & 1n);
		t >>= 1n;
	}
	return count === 2;
}

// `mov xK, #N` (small literals) or the literal-pool load `ldr xK, =N` the
// emitter uses for anything wider than 16 bits.
const MOV_RE = /^(\s*)(?:mov\s+(x\d+),\s*#|ldr\s+(x\d+),\s*=)(-?(?:0x[0-9a-fA-F]+|\d+))\s*$/;
const LOGIC_RE = /^(\s*)(and|orr|eor)\s+(x\d+),\s*(x\d+),\s*(x\d+)\s*$/;
const ARITH_RE = /^(\s*)(add|sub)\s+(x\d+),\s*(x\d+),\s*(x\d+)\s*$/;
const CMP_RE = /^(\s*)cmp\s+(x\d+),\s*(x\d+)\s*$/;

/** The rewrite of `op` with xK = imm folded in, or undefined. add/sub take
 *  a 12-bit unsigned immediate (a negative one flips the op); `cmp` folds
 *  only a non-negative one (its flags are then bit-identical). */
function fold_one(line: string, xK: string, imm: bigint): string | undefined {
	const l = LOGIC_RE.exec(line);
	if (l) {
		if (!is_logical_imm64(imm)) return undefined;
		const [, indent, op, xD, s1, s2] = l;
		let xN: string | undefined;
		if (s2 === xK && s1 !== xK) xN = s1;
		if (s1 === xK && s2 !== xK) xN = s2;
		if (xN === undefined || xN === "sp" || xD === "sp") return undefined;
		const u = ((imm % (1n << 64n)) + (1n << 64n)) & MASK64;
		return `${indent}${op} ${xD}, ${xN}, #${u.toString()}`;
	}
	const a = ARITH_RE.exec(line);
	if (a) {
		const [, indent, op, xD, s1, s2] = a;
		let xN: string | undefined;
		if (s2 === xK && s1 !== xK) xN = s1;
		if (op === "add" && s1 === xK && s2 !== xK) xN = s2;
		if (xN === undefined || xN === "sp" || xD === "sp") return undefined;
		const mag = imm < 0n ? -imm : imm;
		if (mag > 4095n) return undefined;
		const flip = imm < 0n;
		const out_op = flip ? (op === "add" ? "sub" : "add") : op;
		return `${indent}${out_op} ${xD}, ${xN}, #${mag.toString()}`;
	}
	const c = CMP_RE.exec(line);
	if (c) {
		const [, indent, xN, s2] = c;
		if (s2 !== xK || xN === xK || xN === "sp") return undefined;
		if (imm < 0n || imm > 4095n) return undefined;
		return `${indent}cmp ${xN}, #${imm.toString()}`;
	}
	return undefined;
}

export function fold_logical_immediates(code: string): string {
	return join_lines(fold_logical_immediates_lines(split_lines(code)));
}

/** fold_logical_immediates over lines: returns `input` itself when nothing changed. */
export function fold_logical_immediates_lines(input: string[]): string[] {
	if (!logical_imm_on) return input;
	if (
		!lines_include(input, "orr x") &&
		!lines_include(input, "and x") &&
		!lines_include(input, "eor x") &&
		!lines_include(input, "add x") &&
		!lines_include(input, "sub x") &&
		!lines_include(input, "cmp x")
	) {
		return input;
	}
	const lines = input.slice();
	const drop = new Set<number>();
	const replace = new Map<number, string>();
	const chunk_memo = new Map<number, { a: Analysis; offset: number } | null>();
	for (let i = 0; i < lines.length; i++) {
		const m = MOV_RE.exec(lines[i]);
		if (!m) continue;
		const xK = m[2] ?? m[3];
		const imm = BigInt(m[4]);
		let k = i + 1;
		while (k < lines.length) {
			const t = lines[k].trim();
			if (t !== "" && !t.startsWith("//")) break;
			k++;
		}
		if (k >= lines.length) continue;
		const folded = fold_one(lines[k], xK, imm);
		if (folded === undefined) continue;
		replace.set(k, folded);
		const xD = /^\s*(?:cmp\s|\w+\s+(x\d+),)/.exec(lines[k])?.[1];
		if (xD === xK) {
			drop.add(i);
			continue;
		}
		const chunk = function_chunk_start(lines, k);
		let entry = chunk_memo.get(chunk);
		if (entry === undefined) {
			entry = analyze_function_at_lines(input, k);
			chunk_memo.set(chunk, entry);
		}
		if (!entry) continue;
		const f = k - entry.offset;
		if (entry.a.line_block[f] < 0) continue;
		if (!xw_live(live_before(entry.a, entry.a.live_in, f), xK)) drop.add(i);
	}
	if (replace.size === 0) return input;
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (drop.has(i)) continue;
		out.push(replace.get(i) ?? lines[i]);
	}
	return out;
}
