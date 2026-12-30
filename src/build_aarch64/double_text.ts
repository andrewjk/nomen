/**
 * Everything the backend computes with a program's `float` values at compile
 * time. The values travel as text, so only this module does arithmetic on
 * them (Nomen's `float` is a JS double).
 */

/** The shortest text of a decimal literal's value (`-0` keeps its sign);
 *  null when it isn't a number. */
export function double_text(literal: string): string | null {
	const value = Number(literal);
	if (Number.isNaN(value)) return null;
	return Object.is(value, -0) ? "-0" : String(value);
}

/** The 64-bit pattern of a decimal literal, as an unsigned decimal string. */
export function double_bits(literal: string): string {
	const view = new DataView(new ArrayBuffer(8));
	view.setFloat64(0, Number(literal));
	return view.getBigUint64(0).toString();
}

/** The text of `left op right`, or null when it has no finite value to fold. */
export function fold_doubles(op: string, left: string, right: string): string | null {
	const a = Number(left);
	const b = Number(right);
	if (!isFinite(a) || !isFinite(b)) return null;
	switch (op) {
		case "+":
			return String(a + b);
		case "-":
			return String(a - b);
		case "*":
			return String(a * b);
		case "/":
			return b === 0 ? null : String(a / b);
		default:
			return null;
	}
}

/** A literal as an `fmov` immediate, or null when it doesn't fit one.
 *
 *  The FP modified-immediate set: ±m/16 × 2^e, m ∈ [16,31], e ∈ [-3,4],
 *  plus ±0 (its own encoding). Every member is exactly representable, so
 *  the comparison is exact. Negative zero keeps the pool load — the
 *  immediate form would print sign-less and flip `1/x`-style results.
 *  The text has an explicit decimal point, which keeps the FP immediate
 *  form (an integer-looking token could parse as a movz). */
export function fmov_immediate(literal: string): string | null {
	const value = Number(literal);
	if (!Number.isFinite(value) || Object.is(value, -0)) return null;
	const text = Number.isInteger(value) ? value.toFixed(1) : String(value);
	if (value === 0) return text;
	for (let e = -3; e <= 4; e++) {
		for (let m = 16; m <= 31; m++) {
			if (Math.abs(value) === (m / 16) * 2 ** e) return text;
		}
	}
	return null;
}
