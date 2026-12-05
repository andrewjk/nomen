import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// ==================== subquadratic BigInt paths ====================
// Sized to cross the measured gate in core/System/BigInt.nm:
//   TOOM3_MIN_LIMBS = 600 (both operands)
// Operands are built by salted squaring (limb count doubles per round), so
// construction stays fast. Every check is a structural identity (cmp against
// a recomputation), so correctness is pinned by the identities themselves on
// both backends.

// x: salt-grown base, then squared until past the target limb count.
const grow_to = (target: number, tag: string) => `
var BigInt ${tag} = BigInt(1000000000)
var BigInt salt_${tag} = BigInt()
salt_${tag}.set_u64(18446744073709551615)
var BigInt tmp_${tag} = BigInt()
var BigInt scratch_${tag} = BigInt()
var int i_${tag} = 0
while i_${tag} < 3; i_${tag} += 1 {
	tmp_${tag}.mul_to(${tag}, salt_${tag}, ref scratch_${tag})
	${tag}.copy_from(tmp_${tag})
}
while ${tag}.len < ${target}; i_${tag} += 1 {
	tmp_${tag}.mul_to(${tag}, ${tag}, ref scratch_${tag})
	${tag}.copy_from(tmp_${tag})
}
`;

describe("BigInt Toom-3 multiplication", () => {
	test("gate crossing: ~700-limb squaring identity (a+a)^2 == 4(a*a)", async () => {
		const input = `
${grow_to(600, "x")}
var BigInt scratch = BigInt()
var BigInt x2 = BigInt()
x2.add_to(x, x)
var BigInt sq1 = BigInt()
sq1.mul_to(x2, x2, ref scratch)
var BigInt sq2 = BigInt()
sq2.mul_to(x, x, ref scratch)
sq2.add_to(sq2, sq2)
sq2.add_to(sq2, sq2)
var int eq = 0
if sq1.cmp(sq2) == 0 {
	eq = 1
}
var int big = 0
if x.len >= 600 {
	big = 1
}
Console.write("big=")
Console.write(big.to_string())
Console.write(" eq=")
Console.write(eq.to_string())
Console.write("\\n")
`;
		await build_and_check_output(input, "bigint_toom_double", "big=1 eq=1\n");
	});

	test("identity: (a+b)*c == a*c + b*c at Toom-3 sizes", async () => {
		const input = `
${grow_to(600, "x")}
${grow_to(600, "y")}
var BigInt scratch = BigInt()
var BigInt ab = BigInt()
ab.add_to(x, y)
var BigInt left = BigInt()
left.mul_to(ab, y, ref scratch)
var BigInt ax = BigInt()
ax.mul_to(x, y, ref scratch)
var BigInt by = BigInt()
by.mul_to(y, y, ref scratch)
var BigInt right = BigInt()
right.add_to(ax, by)
var int eq = 0
if left.cmp(right) == 0 {
	eq = 1
}
Console.write("eq=")
Console.write(eq.to_string())
Console.write("\\n")
`;
		await build_and_check_output(input, "bigint_toom_distrib", "eq=1\n");
	});

	test("identity: a*(b+b) == a*b + a*b (cross-size shapes)", async () => {
		const input = `
${grow_to(900, "x")}
${grow_to(600, "y")}
var BigInt scratch = BigInt()
var BigInt y2 = BigInt()
y2.add_to(y, y)
var BigInt left = BigInt()
left.mul_to(x, y2, ref scratch)
var BigInt once = BigInt()
once.mul_to(x, y, ref scratch)
var BigInt right = BigInt()
right.add_to(once, once)
var int eq = 0
if left.cmp(right) == 0 {
	eq = 1
}
Console.write("eq=")
Console.write(eq.to_string())
Console.write("\\n")
`;
		await build_and_check_output(input, "bigint_toom_unbal", "eq=1\n");
	});

	test("below the Toom-3 gate: Karatsuba path still exact", async () => {
		const input = `
${grow_to(300, "x")}
var BigInt scratch = BigInt()
var BigInt x2 = BigInt()
x2.add_to(x, x)
var BigInt sq1 = BigInt()
sq1.mul_to(x2, x2, ref scratch)
var BigInt sq2 = BigInt()
sq2.mul_to(x, x, ref scratch)
sq2.add_to(sq2, sq2)
sq2.add_to(sq2, sq2)
var int eq = 0
if sq1.cmp(sq2) == 0 {
	eq = 1
}
Console.write("eq=")
Console.write(eq.to_string())
Console.write("\\n")
`;
		await build_and_check_output(input, "bigint_karatsuba_gate", "eq=1\n");
	});
});

// Division identity: q*b + r == a, 0 <= |r| < |b|, r takes a's sign and q
// the sign of a*b. Pins div_to's Burnikel–Ziegler path (DIV_BZ_MIN_LIMBS
// = 120 for divisor and quotient) through the identity alone.
const div_check = (a: string, b: string, tag: string) => `
var BigInt q_${tag} = BigInt()
var BigInt r_${tag} = BigInt()
q_${tag}.div_to(${a}, ${b}, ref r_${tag})
var BigInt qb_${tag} = BigInt()
var BigInt s_${tag} = BigInt()
qb_${tag}.mul_to(q_${tag}, ${b}, ref s_${tag})
var BigInt back_${tag} = BigInt()
back_${tag}.add_to(qb_${tag}, r_${tag})
var BigInt ra_${tag} = BigInt()
ra_${tag}.copy_from(r_${tag})
ra_${tag}.sign = 1
var BigInt ba_${tag} = BigInt()
ba_${tag}.copy_from(${b})
ba_${tag}.sign = 1
var int ok_${tag} = 1
if back_${tag}.cmp(${a}) != 0 {
	ok_${tag} = 0
}
if r_${tag}.len > 1 && ra_${tag}.cmp(ba_${tag}) >= 0 {
	ok_${tag} = 0
}
if r_${tag}.sign != 0 && r_${tag}.sign != ${a}.sign {
	ok_${tag} = 0
}
if q_${tag}.len < 2 {
	ok_${tag} = 0
}
Console.write(ok_${tag}.to_string())
`;

describe("BigInt Burnikel–Ziegler division", () => {
	test("identity across even, odd and saturated divisor shapes", async () => {
		const input = `
${grow_to(1200, "x")}
${grow_to(150, "y")}
var BigInt scratch = BigInt()
var BigInt ones = BigInt()
ones.set_u64(18446744073709551615)
// y has a power-of-two limb count from squaring; y*ones adds one limb (odd n).
var BigInt yo = BigInt()
yo.mul_to(y, ones, ref scratch)
// Square of the divisor minus one: the quotient's top estimate saturates.
var BigInt sq = BigInt()
sq.mul_to(yo, yo, ref scratch)
var BigInt one = BigInt(1)
var BigInt sqm = BigInt()
sqm.sub_to(sq, one)
var BigInt big = BigInt()
big.mul_to(sqm, sqm, ref scratch)
var BigInt nx = BigInt()
nx.sub_to(one, x)
${div_check("x", "y", "a")}
${div_check("x", "yo", "b")}
${div_check("sqm", "yo", "c")}
${div_check("big", "sqm", "d")}
${div_check("nx", "yo", "e")}
${div_check("x", "sqm", "f")}
Console.write("\\n")
`;
		await build_and_check_output(input, "bigint_bz_div", "111111\n");
	});
});

describe("BigInt multiply carry chains", () => {
	// x = 2^(64k) - 1 is all-ones limbs, the worst case for every carry and
	// borrow: x*x must equal (x+1)^2 - 2(x+1) + 1, whose operands are a single
	// set limb. Every k up to 140 crosses the paired-row schoolbook (odd and
	// even row counts) and the Karatsuba recombination (add_n / sub_n); the
	// sizes past 600 cross Toom-3.
	test("all-ones squares match for every limb count", async () => {
		const input = `
var BigInt one = BigInt()
one.set_u64(1)
var BigInt base = BigInt()
base.set_u64(18446744073709551615)
base.add_to(base, one)
var BigInt x = BigInt()
x.set_u64(18446744073709551615)
var BigInt p = BigInt()
var BigInt sq1 = BigInt()
var BigInt sq2 = BigInt()
var BigInt scratch = BigInt()
var int bad = 0
var int checked = 0
var int k = 1
while k <= 700; k += 1 {
	if k <= 140 || k == 333 || k == 650 || k == 700 {
		sq1.mul_to(x, x, ref scratch)
		p.add_to(x, one)
		sq2.mul_to(p, p, ref scratch)
		sq2.sub_to(sq2, p)
		sq2.sub_to(sq2, p)
		sq2.add_to(sq2, one)
		if sq1.cmp(sq2) != 0 {
			bad += 1
		}
		checked += 1
	}
	p.add_to(x, one)
	x.mul_to(p, base, ref scratch)
	x.sub_to(x, one)
}
Console.write("checked=\\{checked} bad=\\{bad}\\n")
`;
		await build_and_check_output(input, "bigint_all_ones_squares", "checked=143 bad=0\n");
	});
});
