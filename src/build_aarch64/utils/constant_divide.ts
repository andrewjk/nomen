import type BuildStatus from "../../build_c/BuildStatus.ts";
import { emit_asm } from "./code_buffer.ts";

const TWO_64 = 1n << 64n;
const MASK_64 = TWO_64 - 1n;
const TWO_63 = 1n << 63n;

/** Kill switch for dividing by a literal with a reciprocal multiply. */
let constant_divide_enabled = true;
export function set_constant_divide_enabled(enabled: boolean): void {
	constant_divide_enabled = enabled;
}

export interface DivideMagic {
	/** The multiplier, as an unsigned 64-bit value. */
	multiplier: bigint;
	/** The right shift after the high multiply. */
	shift: number;
	/** Signed only: the multiplier is negative as a signed value, so the
	 *  dividend is added back after the high multiply. */
	add_dividend: boolean;
}

/**
 * The reciprocal for an unsigned 64-bit `n / d`: q = umulh(n, M) >> s, exact
 * for every n < 2^64 when M = ceil(2^(64+s) / d) fits in 64 bits and its
 * rounding error M*d - 2^(64+s) is at most 2^s. Undefined when no shift
 * qualifies (d = 7 needs a 65-bit multiplier): the caller keeps `udiv`.
 */
export function unsigned_divide_magic(d: bigint): DivideMagic | undefined {
	if (d < 2n || d > MASK_64 || (d & (d - 1n)) === 0n) return undefined;
	for (let s = 0; s < 64; s++) {
		const p = 1n << BigInt(64 + s);
		const m = (p + d - 1n) / d;
		if (m > MASK_64) return undefined;
		if (m * d - p <= 1n << BigInt(s)) return { multiplier: m, shift: s, add_dividend: false };
	}
	return undefined;
}

/**
 * The reciprocal for a signed 64-bit `n / d` with d >= 2 (Hacker's Delight,
 * figure 10-1): q = smulh(n, M) (+ n when M is negative) >> s, then + 1 when
 * the result is negative, which rounds toward zero.
 */
export function signed_divide_magic(d: bigint): DivideMagic | undefined {
	if (d < 2n || d >= TWO_63 || (d & (d - 1n)) === 0n) return undefined;
	const anc = TWO_63 - 1n - (TWO_63 % d);
	let p = 63;
	let q1 = TWO_63 / anc;
	let r1 = TWO_63 - q1 * anc;
	let q2 = TWO_63 / d;
	let r2 = TWO_63 - q2 * d;
	let delta: bigint;
	do {
		p += 1;
		q1 = (2n * q1) & MASK_64;
		r1 = (2n * r1) & MASK_64;
		if (r1 >= anc) {
			q1 = (q1 + 1n) & MASK_64;
			r1 = (r1 - anc) & MASK_64;
		}
		q2 = (2n * q2) & MASK_64;
		r2 = (2n * r2) & MASK_64;
		if (r2 >= d) {
			q2 = (q2 + 1n) & MASK_64;
			r2 = (r2 - d) & MASK_64;
		}
		delta = d - r2;
	} while (q1 < delta || (q1 === delta && r1 === 0n));
	const multiplier = (q2 + 1n) & MASK_64;
	return { multiplier, shift: p - 64, add_dividend: multiplier >= TWO_63 };
}

/**
 * Emit `dest = n / d` for a literal divisor as a high multiply by d's
 * reciprocal instead of `udiv`/`sdiv` (about 2 cycles against 7-12, and
 * what clang emits). `t` is a scratch register other than `n`; `dest` may
 * be `t` or `n`, since `n` is read before `dest` is written. Returns false,
 * emitting nothing, when d has no reciprocal form here (d < 2, a power of
 * two, or an unsigned d needing a 65-bit multiplier).
 */
export function emit_constant_divide(
	dest: string,
	n: string,
	t: string,
	d: bigint,
	unsigned: boolean,
	status: BuildStatus,
): boolean {
	if (!constant_divide_enabled || t === n) return false;
	const magic = unsigned ? unsigned_divide_magic(d) : signed_divide_magic(d);
	if (!magic) return false;
	emit_asm(status, `ldr ${t}, =${magic.multiplier}\n`);
	if (unsigned) {
		emit_asm(status, `umulh ${t}, ${n}, ${t}\n`);
		if (magic.shift) emit_asm(status, `lsr ${dest}, ${t}, #${magic.shift}\n`);
		else if (dest !== t) emit_asm(status, `mov ${dest}, ${t}\n`);
		return true;
	}
	emit_asm(status, `smulh ${t}, ${n}, ${t}\n`);
	if (magic.add_dividend) emit_asm(status, `add ${t}, ${t}, ${n}\n`);
	if (magic.shift) emit_asm(status, `asr ${t}, ${t}, #${magic.shift}\n`);
	// A negative quotient rounds toward zero: add its sign bit.
	emit_asm(status, `cmp ${t}, #0\n`);
	emit_asm(status, `cinc ${dest}, ${t}, lt\n`);
	return true;
}

/**
 * Emit `dest = n / d` or `dest = n % d` for a literal power of two
 * d = 2^k as shifts and masks instead of `sdiv`/`udiv` (what clang emits).
 * Unsigned: `lsr #k` and `and #(d - 1)`. Signed division truncates toward
 * zero, so a negative n is first biased by d - 1 (its sign mask shifted
 * right logically), which is what makes `-7 / 4` -1 and `-7 % 4` -3:
 *
 *     asr t, n, #63               // 0 or -1
 *     add t, n, t, lsr #(64 - k)  // n, or n + d - 1 when n < 0
 *     asr dest, t, #k             // the quotient, or for `%`:
 *     and t, t, #-d               // quotient * d
 *     sub dest, n, t
 *
 * `t` is a scratch register other than `n`; `dest` may be any register.
 * Returns false, emitting nothing, for any other divisor.
 */
export function emit_power_of_two_divide(
	remainder: boolean,
	dest: string,
	n: string,
	t: string,
	d: bigint,
	unsigned: boolean,
	status: BuildStatus,
): boolean {
	if (!constant_divide_enabled || t === n || d < 2n || (d & (d - 1n)) !== 0n) return false;
	if (d > (unsigned ? TWO_63 : TWO_63 >> 1n)) return false;
	const k = d.toString(2).length - 1;
	if (unsigned) {
		emit_asm(
			status,
			remainder ? `and ${dest}, ${n}, #0x${(d - 1n).toString(16)}\n` : `lsr ${dest}, ${n}, #${k}\n`,
		);
		return true;
	}
	emit_asm(status, `asr ${t}, ${n}, #63\n`);
	emit_asm(status, `add ${t}, ${n}, ${t}, lsr #${64 - k}\n`);
	if (!remainder) {
		emit_asm(status, `asr ${dest}, ${t}, #${k}\n`);
		return true;
	}
	emit_asm(status, `and ${t}, ${t}, #0x${(MASK_64 - (d - 1n)).toString(16)}\n`);
	emit_asm(status, `sub ${dest}, ${n}, ${t}\n`);
	return true;
}
