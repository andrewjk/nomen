import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// BigInt.pow_to (left-to-right binary exponentiation) and BigInt.to_string
// (divide-and-conquer radix conversion over a shared 10^(18 * 2^h) ladder).
// Edge cases: exponent 0 / negative, zero and one-limb bases, signs, an
// aliased base, 18-digit chunk boundaries, interior zero chunks, and values
// deep enough to split many times — each long result is checked against a
// digit sum taken through plain single-limb divisions. Expected values come
// from Python's arbitrary-precision integers.
const PROGRAM = `
// Digit sum of a non-negative value through the plain chain of divisions
// by 10^18 — independent of to_string's divide-and-conquer splits.
func digit_sum_slow = (BigInt v, out int) {
	var x = BigInt()
	x.copy_from(v)
	var q18 = BigInt()
	q18.set_u64(1000000000000000000)
	var q = BigInt()
	var r = BigInt()
	var sum = 0
	while x.len > 1 || x.to_digit() != 0 {
		q.div_to(x, q18, ref r)
		var chunk = r.to_digit()
		while chunk > 0 {
			sum += chunk % 10
			chunk = chunk / 10
		}
		x.copy_from(q)
	}
	return sum
}

func digit_sum = (string s, out int) {
	var sum = 0
	var i = 0
	while i < s.length; i += 1 {
		const c = s.at_or(i, '0')
		if c != '-' {
			sum += (c as int) - 48
		}
	}
	return sum
}

func show = (BigInt v) {
	const s = v.to_string()
	if s.length <= 60 {
		Console.write_line(s)
	} else {
		Console.write_line("\\{s.length} digits, sum \\{digit_sum(s)}, slow \\{digit_sum_slow(v)}")
	}
}

var scratch = BigInt()
var r = BigInt()

// pow_to: small and multi-limb bases, signs, exponent edge cases.
r.pow_to(BigInt(2), 100, ref scratch)
show(r)
r.pow_to(BigInt(-3), 5, ref scratch)
show(r)
r.pow_to(BigInt(-3), 4, ref scratch)
show(r)
r.pow_to(BigInt(7), 1, ref scratch)
show(r)
r.pow_to(BigInt(7), 0, ref scratch)
show(r)
r.pow_to(BigInt(7), -2, ref scratch)
show(r)
r.pow_to(BigInt(0), 9, ref scratch)
show(r)
r.pow_to(BigInt(1), 1000000, ref scratch)
show(r)
var two64 = BigInt()
two64.pow_to(BigInt(2), 64, ref scratch)
show(two64)
var big_base = BigInt()
big_base.pow_to(two64, 3, ref scratch)
show(big_base)

// Aliased: the base is the destination itself.
var a = BigInt(12)
a.pow_to(a, 5, ref scratch)
show(a)

// Chunk boundaries: 10^18 - 1, 10^18, 10^18 + 1, 2^64 - 1.
var e18 = BigInt()
e18.pow_to(BigInt(10), 18, ref scratch)
var t = BigInt()
t.sub_to(e18, BigInt(1))
show(t)
show(e18)
t.add_to(e18, BigInt(1))
show(t)
t.sub_to(two64, BigInt(1))
show(t)

// Zero, the empty value and negatives; interpolation calls to_string.
show(BigInt(0))
show(BigInt())
show(BigInt(-1))
t.sub_to(BigInt(0), e18)
show(t)
Console.write_line("interp \\{a} \\{BigInt(-77)}")

// Interior zero chunks: 10^200 + 1 keeps every zero digit between.
var e200 = BigInt()
e200.pow_to(BigInt(10), 200, ref scratch)
t.add_to(e200, BigInt(1))
const s200 = t.to_string()
Console.write_line("\\{s200.length} \\{s200.at_or(0, '?')} \\{s200.at_or(100, '?')} \\{s200.at_or(200, '?')}")

// Large values: deep recursion (Karatsuba-sized powers and splits).
var big = BigInt()
big.pow_to(BigInt(3), 20000, ref scratch)
show(big)
var nines = BigInt()
nines.pow_to(BigInt(10), 5000, ref scratch)
t.sub_to(nines, BigInt(1))
show(t)
var neg_big = BigInt()
neg_big.sub_to(BigInt(0), big)
const sn = neg_big.to_string()
Console.write_line("\\{sn.length} \\{sn.at_or(0, '?')} \\{digit_sum(sn)}")
`;

test("BigInt pow_to and to_string (both backends)", async () => {
	await build_and_check_output(
		PROGRAM,
		"bigint_pow_to_string",
		"1267650600228229401496703205376\n-243\n81\n7\n1\n1\n0\n1\n18446744073709551616\n6277101735386680763835789423207666416102355444464034512896\n248832\n999999999999999999\n1000000000000000000\n1000000000000000001\n18446744073709551615\n0\n0\n-1\n-1000000000000000000\ninterp 248832 -77\n201 1 0 1\n9543 digits, sum 42426, slow 42426\n5000 digits, sum 45000, slow 45000\n9544 - 42426\n",
	);
});
