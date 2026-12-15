import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

describe("bigint", () => {
	const batch = output_batch("bigint");

	// ==================== new ====================

	// Zero is canonical: sign 0, not 1.
	batch.test(
		"new: zero",
		`
var BigInt a = BigInt(0)
Console.write("sign=")
Console.write(a.sign.to_string())
Console.write(" len=")
Console.write(a.len.to_string())
Console.write(" digit=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_new_zero",
		"sign=0 len=1 digit=0",
	);

	batch.test(
		"new: positive",
		`
var BigInt a = BigInt(42)
Console.write("sign=")
Console.write(a.sign.to_string())
Console.write(" len=")
Console.write(a.len.to_string())
Console.write(" digit=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_new_positive",
		"sign=1 len=1 digit=42",
	);

	batch.test(
		"new: negative",
		`
var BigInt a = BigInt(-99)
Console.write("sign=")
Console.write(a.sign.to_string())
Console.write(" len=")
Console.write(a.len.to_string())
Console.write(" digit=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_new_negative",
		"sign=-1 len=1 digit=99",
	);

	// ==================== cmp ====================

	batch.test(
		"cmp: equal",
		`
var BigInt a = BigInt(100)
var BigInt b = BigInt(100)
Console.write(a.cmp(b).to_string())
`,
		"bigint_cmp_equal",
		"0",
	);

	batch.test(
		"cmp: less than",
		`
var BigInt a = BigInt(10)
var BigInt b = BigInt(20)
Console.write(a.cmp(b).to_string())
`,
		"bigint_cmp_lt",
		"-1",
	);

	batch.test(
		"cmp: greater than",
		`
var BigInt a = BigInt(999)
var BigInt b = BigInt(1)
Console.write(a.cmp(b).to_string())
`,
		"bigint_cmp_gt",
		"1",
	);

	batch.test(
		"cmp: different limb counts",
		`
var BigInt a = BigInt(1000000000)
var BigInt b = BigInt(1000000000)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
s = BigInt(100)
Console.write("big=")
Console.write(a.cmp(s).to_string())
Console.write(" small=")
Console.write(s.cmp(a).to_string())
Console.write("\\n")
`,
		"bigint_cmp_diff_limbs",
		"big=1 small=-1",
	);

	// ==================== add_to ====================

	batch.test(
		"add_to: single limb",
		`
var BigInt a = BigInt(30)
var BigInt b = BigInt(12)
a.add_to(a, b)
Console.write((a.get(0) as int).to_string())
`,
		"bigint_add_single",
		"42",
	);

	batch.test(
		"add_to: carry produces second limb",
		`
var BigInt a = BigInt(4294967296)
var BigInt b = BigInt(4294967296)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
b = BigInt(1)
a.add_to(a, b)
Console.write("len=")
Console.write(a.len.to_string())
Console.write(" l0=")
Console.write((a.get(0) as int).to_string())
Console.write(" l1=")
Console.write((a.get(1) as int).to_string())
Console.write("\\n")
`,
		"bigint_add_carry",
		"len=2 l0=1 l1=1",
	);

	batch.test(
		"add_to: no overflow",
		`
var BigInt a = BigInt(500)
var BigInt b = BigInt(500)
a.add_to(a, b)
Console.write((a.get(0) as int).to_string())
`,
		"bigint_add_overflow",
		"1000",
	);

	// ==================== sub_to ====================

	batch.test(
		"sub_to: single limb",
		`
var BigInt a = BigInt(50)
var BigInt b = BigInt(18)
a.sub_to(a, b)
Console.write((a.get(0) as int).to_string())
`,
		"bigint_sub_single",
		"32",
	);

	batch.test(
		"sub_to: result is zero",
		`
var BigInt a = BigInt(100)
var BigInt b = BigInt(100)
a.sub_to(a, b)
Console.write((a.get(0) as int).to_string())
`,
		"bigint_sub_zero",
		"0",
	);

	batch.test(
		"sub_to: borrow across limbs",
		`
var BigInt a = BigInt(4294967296)
var BigInt b = BigInt(4294967296)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
b = BigInt(1)
a.sub_to(a, b)
Console.write("len=")
Console.write(a.len.to_string())
Console.write(" l0=")
Console.write((a.get(0) as int).to_string())
Console.write(" l1=")
Console.write((a.get(1) as int).to_string())
Console.write("\\n")
`,
		"bigint_sub_borrow",
		"len=1 l0=-1 l1=0",
	);

	// ==================== mul_to ====================

	batch.test(
		"mul_to: single limb",
		`
var BigInt a = BigInt(7)
var BigInt b = BigInt(6)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
Console.write((a.get(0) as int).to_string())
`,
		"bigint_mul_single",
		"42",
	);

	batch.test(
		"mul_to: produces 2-limb result",
		`
var BigInt a = BigInt(4294967296)
var BigInt b = BigInt(4294967296)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
Console.write("len=")
Console.write(a.len.to_string())
Console.write(" l0=")
Console.write((a.get(0) as int).to_string())
Console.write(" l1=")
Console.write((a.get(1) as int).to_string())
Console.write("\\n")
`,
		"bigint_mul_two_limb",
		"len=2 l0=0 l1=1",
	);

	batch.test(
		"mul_to: multi-limb",
		`
var BigInt a = BigInt(1000000000)
var BigInt b = BigInt(1000000000)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
b = BigInt(1000000000)
s = BigInt(1000000000)
b.mul_to(b, s, ref a)
s = BigInt(1000000000)
b.mul_to(b, s, ref a)
Console.write(b.len.to_string())
`,
		"bigint_mul_multi",
		"2",
	);

	// ==================== Karatsuba self-multiply (squaring) ====================

	batch.test(
		"mul_to: Karatsuba self-multiply (a==b) at 32 limbs",
		`
var BigInt ten = BigInt(10)
var BigInt x = BigInt(1)
var BigInt tmp = BigInt()
var BigInt scratch = BigInt()
var int i = 0
while i < 608 {
	tmp.mul_to(x, ten, ref scratch)
	x.copy_from(tmp)
	i = i + 1
}
var BigInt sq = BigInt()
sq.mul_to(x, x, ref scratch)
var BigInt y = BigInt()
y.copy_from(x)
var BigInt mu = BigInt()
mu.mul_to(x, y, ref scratch)
	Console.write("limbs=")
	Console.write(x.len.to_string())
	Console.write(" sq=")
	Console.write((sq.get(0) as int).to_string())
	Console.write(" cp=")
	Console.write((mu.get(0) as int).to_string())
	Console.write("\\n")
`,
		"bigint_karatsuba_self_mul",
		"limbs=32 sq=0 cp=0",
	);

	// ==================== div: single-limb ====================

	batch.test(
		"div: single-limb exact",
		`
var BigInt a = BigInt(100)
var BigInt b = BigInt(10)
var BigInt q = BigInt()
var BigInt rem = BigInt()
q.div_to(a, b, ref rem)
Console.write("q=")
Console.write((q.get(0) as int).to_string())
Console.write(" r=")
Console.write((rem.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_div_single",
		"q=10 r=0",
	);

	batch.test(
		"div: single-limb with remainder",
		`
var BigInt a = BigInt(100)
var BigInt b = BigInt(7)
var BigInt q = BigInt()
var BigInt rem = BigInt()
q.div_to(a, b, ref rem)
Console.write("q=")
Console.write((q.get(0) as int).to_string())
Console.write(" r=")
Console.write((rem.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_div_single_rem",
		"q=14 r=2",
	);

	batch.test(
		"div: single-limb divisor=1",
		`
var BigInt a = BigInt(123456789)
var BigInt b = BigInt(1)
var BigInt q = BigInt()
var BigInt rem = BigInt()
q.div_to(a, b, ref rem)
Console.write("q=")
Console.write((q.get(0) as int).to_string())
Console.write(" r=")
Console.write((rem.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_div_single_divisor",
		"q=123456789 r=0",
	);

	batch.test(
		"div: dividend equals divisor",
		`
var BigInt a = BigInt(42)
var BigInt b = BigInt(42)
var BigInt q = BigInt()
var BigInt rem = BigInt()
q.div_to(a, b, ref rem)
Console.write("q=")
Console.write((q.get(0) as int).to_string())
Console.write(" r=")
Console.write((rem.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_div_dividend",
		"q=1 r=0",
	);

	batch.test(
		"div: dividend less than divisor",
		`
var BigInt a = BigInt(5)
var BigInt b = BigInt(10)
var BigInt q = BigInt()
var BigInt rem = BigInt()
q.div_to(a, b, ref rem)
Console.write("q=")
Console.write((q.get(0) as int).to_string())
Console.write(" r=")
Console.write((rem.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_div_dividend_less",
		"q=0 r=5",
	);

	// ==================== div: multi-limb Knuth D ====================

	batch.test(
		"div: 2-limb / 1-limb",
		`
var BigInt a = BigInt(1000000000)
var BigInt b = BigInt(1000000000)
var BigInt s = BigInt()
var BigInt q = BigInt()
var BigInt rem = BigInt()
a.mul_to(a, b, ref s)
b = BigInt(3)
q.div_to(a, b, ref rem)
Console.write("q=")
Console.write((q.get(0) as int).to_string())
Console.write(" r=")
Console.write((rem.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_div_two_one",
		"q=333333333333333333 r=1",
	);

	batch.test(
		"div: 2-limb / 2-limb exact",
		`
var BigInt a = BigInt(1000000000)
var BigInt b = BigInt(1000000000)
var BigInt s = BigInt(1000000000)
var BigInt q = BigInt()
var BigInt rem = BigInt()
b.mul_to(b, s, ref rem)
s = BigInt(1000000000)
a.mul_to(a, s, ref rem)
s = BigInt(27)
a.mul_to(a, s, ref rem)
q.div_to(a, b, ref rem)
Console.write("q=")
Console.write((q.get(0) as int).to_string())
Console.write(" r=")
Console.write((rem.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_div_two_two_exact",
		"q=27 r=0",
	);

	batch.test(
		"div: 2-limb / 2-limb with remainder",
		`
var BigInt a = BigInt(1000000000)
var BigInt b = BigInt(1000000000)
var BigInt s = BigInt(1000000000)
var BigInt q = BigInt()
var BigInt rem = BigInt()
b.mul_to(b, s, ref rem)
s = BigInt(3)
b.mul_to(b, s, ref rem)
s = BigInt(1000000000)
a.mul_to(a, s, ref rem)
s = BigInt(10)
a.mul_to(a, s, ref rem)
q.div_to(a, b, ref rem)
Console.write("q=")
Console.write((q.get(0) as int).to_string())
Console.write(" r=")
Console.write((rem.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_div_two_two_remain",
		"q=3 r=1000000000000000000",
	);

	batch.test(
		"div: 2-limb / 2-limb carry test",
		`
var BigInt a = BigInt(-8956217137030164580)
var BigInt b = BigInt(-8006580162858909745)
var BigInt s = BigInt(4294967296)
var BigInt q = BigInt()
var BigInt rem = BigInt()
var BigInt t = BigInt(4294967296)
s.mul_to(s, t, ref rem)
t = BigInt(444)
t.mul_to(t, s, ref rem)
b.add_to(b, t)
s = BigInt(4294967296)
t = BigInt(4294967296)
s.mul_to(s, t, ref rem)
t = BigInt(12129)
t.mul_to(t, s, ref rem)
a.add_to(a, t)
q.div_to(a, b, ref rem)
Console.write("q=")
Console.write((q.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_div_two_two_carry",
		"q=27",
	);

	// ==================== to_digit ====================

	batch.test(
		"to_digit: single limb",
		`
var BigInt a = BigInt()
a = BigInt(42)
Console.write(a.to_digit().to_string())
`,
		"bigint_to_digit_single",
		"42",
	);

	batch.test(
		"to_digit: multi-limb returns -1",
		`
var BigInt a = BigInt(4294967296)
var BigInt b = BigInt(4294967296)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
Console.write(a.to_digit().to_string())
`,
		"bigint_to_multi",
		"-1",
	);

	// ==================== copy_from ====================

	batch.test(
		"copy_from: creates independent copy",
		`
var BigInt a = BigInt()
var BigInt b = BigInt()
a = BigInt(12345)
b.copy_from(a)
a = BigInt(99999)
Console.write("a=")
Console.write((a.get(0) as int).to_string())
Console.write(" b=")
Console.write((b.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_copy_independ",
		"a=99999 b=12345",
	);

	// ==================== mixed operation chains ====================

	batch.test(
		"chain: mul then div roundtrip",
		`
var BigInt a = BigInt()
var BigInt b = BigInt()
var BigInt s = BigInt()
var BigInt q = BigInt()
var BigInt rem = BigInt()
a = BigInt(12345)
b = BigInt(67890)
a.mul_to(a, b, ref s)
b = BigInt(67890)
q.div_to(a, b, ref rem)
Console.write("roundtrip=")
Console.write((q.get(0) as int).to_string())
Console.write(" rem=")
Console.write((rem.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_chain_mul_div",
		"roundtrip=12345 rem=0",
	);

	batch.test(
		"chain: add then sub roundtrip",
		`
var BigInt a = BigInt(1000)
var BigInt b = BigInt(42)
a.add_to(a, b)
b = BigInt(42)
a.sub_to(a, b)
Console.write("roundtrip=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_chain_add_sub",
		"roundtrip=1000",
	);

	batch.test(
		"chain: mul then sub",
		`
var BigInt a = BigInt(100)
var BigInt b = BigInt(100)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
b = BigInt(1)
a.sub_to(a, b)
Console.write("100*100-1=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_chain_mul_sub",
		"100*100-1=9999",
	);

	batch.test(
		"chain: repeated mul",
		`
var BigInt a = BigInt(10)
var BigInt b = BigInt(10)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
b = BigInt(10)
a.mul_to(a, b, ref s)
Console.write("10^3=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_chain_mul_mul",
		"10^3=1000",
	);

	// ==================== edge cases ====================

	batch.test(
		"edge: multiply by zero",
		`
var BigInt a = BigInt(999999)
var BigInt b = BigInt(0)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
Console.write("len=")
Console.write(a.len.to_string())
Console.write(" val=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_edge_mul_zero",
		"len=1 val=0",
	);

	batch.test(
		"edge: multiply by one",
		`
var BigInt a = BigInt(123456789)
var BigInt b = BigInt(1)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
Console.write((a.get(0) as int).to_string())
`,
		"bigint_edge_mul_one",
		"123456789",
	);

	batch.test(
		"edge: add zero",
		`
var BigInt a = BigInt(42)
var BigInt b = BigInt(0)
a.add_to(a, b)
Console.write((a.get(0) as int).to_string())
`,
		"bigint_edge_add_zero",
		"42",
	);

	batch.test(
		"edge: sub zero",
		`
var BigInt a = BigInt(42)
var BigInt b = BigInt(0)
a.sub_to(a, b)
Console.write((a.get(0) as int).to_string())
`,
		"bigint_edge_sub_zero",
		"42",
	);

	// ==================== 3-limb operations ====================

	batch.test(
		"mul: 3-limb result",
		`
var BigInt a = BigInt(1000000000)
var BigInt b = BigInt(1000000000)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
b = BigInt(1000000000)
s = BigInt(1000000000)
a.mul_to(a, b, ref s)
b = BigInt(1000000000)
s = BigInt(1000000000)
a.mul_to(a, b, ref s)
Console.write("len=")
Console.write(a.len.to_string())
Console.write("\\n")
`,
		"bigint_mul_three",
		"len=2",
	);

	batch.test(
		"div: 3-limb / 2-limb",
		`
var BigInt a = BigInt()
var BigInt b = BigInt()
var BigInt s = BigInt()
var BigInt q = BigInt()
var BigInt rem = BigInt()
b = BigInt(1000000000)
s = BigInt(1000000000)
b.mul_to(b, s, ref rem)
a = BigInt(1000000000)
s = BigInt(1000000000)
a.mul_to(a, s, ref rem)
s = BigInt(1000000000)
a.mul_to(a, s, ref rem)
s = BigInt(1000)
a.mul_to(a, s, ref rem)
q.div_to(a, b, ref rem)
Console.write("q=")
Console.write((q.get(0) as int).to_string())
Console.write(" r=")
Console.write((rem.get(0) as int).to_string())
Console.write("\\n")
`,
		"bigint_div_three_two",
		"q=1000000000000 r=0",
	);

	// ==================== pidigits-like division ====================

	batch.test(
		"div: repeated div in loop (pidigits pattern)",
		`
var BigInt a = BigInt()
var BigInt b = BigInt()
var BigInt s = BigInt()
var BigInt q = BigInt()
var BigInt rem = BigInt()
var int i = 0
while i < 5 {
b = BigInt(1000000000)
s = BigInt(1000000000)
b.mul_to(b, s, ref rem)
a = BigInt(1000000000)
s = BigInt(1000000000)
a.mul_to(a, s, ref rem)
s = BigInt(3)
a.mul_to(a, s, ref rem)
q.div_to(a, b, ref rem)
Console.write((q.get(0) as int).to_string())
Console.write(" ")
i = i + 1
}
Console.write("\\n")
`,
		"bigint_div_repeated",
		"3 3 3 3 3",
	);

	// ==================== aliasing bugs (now caught at compile time) ====================

	test("bug: mul_to scratch==a multi-limb clobbers a", async () => {
		const input = `
var BigInt a = BigInt(1000000000)
var BigInt b = BigInt(3)
a.mul_to(a, b, ref a)
Console.write("a=")
Console.write((a.get(0) as int).to_string())
Console.write(" a.len=")
Console.write(a.len.to_string())
Console.write("\\n")
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		build(parsed.root, { arch: "aarch64", audit: true });
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Aliasing");
	});

	test("bug: mul_to scratch==b multi-limb clobbers b", async () => {
		const input = `
var BigInt a = BigInt(3)
var BigInt b = BigInt(1000000000)
a.mul_to(a, b, ref b)
Console.write("a=")
Console.write((a.get(0) as int).to_string())
Console.write(" a.len=")
Console.write(a.len.to_string())
Console.write("\\n")
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		build(parsed.root, { arch: "aarch64", audit: true });
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Aliasing");
	});

	test("bug: mul_to scratch==self multi-limb zeroes result", async () => {
		const input = `
var BigInt a = BigInt(1000000000)
var BigInt b = BigInt(1000000000)
a.mul_to(a, b, ref a)
Console.write("len=")
Console.write(a.len.to_string())
Console.write(" l0=")
Console.write((a.get(0) as int).to_string())
Console.write(" l1=")
Console.write((a.get(1) as int).to_string())
Console.write("\\n")
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		build(parsed.root, { arch: "aarch64", audit: true });
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Aliasing");
	});

	test("bug: mul_to scratch==self single-limb zeroes result", async () => {
		const input = `
var BigInt a = BigInt(42)
var BigInt b = BigInt(1000000000)
a.mul_to(a, b, ref a)
Console.write("len=")
Console.write(a.len.to_string())
Console.write(" l0=")
Console.write((a.get(0) as int).to_string())
Console.write(" l1=")
Console.write((a.get(1) as int).to_string())
Console.write("\\n")
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		build(parsed.root, { arch: "aarch64", audit: true });
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Aliasing");
	});

	test("bug: mul_to scratch==b with a.len==1 clobbers b", async () => {
		const input = `
var BigInt a = BigInt(7)
var BigInt b = BigInt(1000000000)
a.mul_to(a, b, ref b)
Console.write("a=")
Console.write((a.get(0) as int).to_string())
Console.write(" a.len=")
Console.write(a.len.to_string())
Console.write("\\n")
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		build(parsed.root, { arch: "aarch64", audit: true });
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Aliasing");
	});

	test("bug: mul_to scratch==a with b.len==1 clobbers a", async () => {
		const input = `
var BigInt a = BigInt(1000000000)
var BigInt b = BigInt(7)
a.mul_to(a, b, ref a)
Console.write("a=")
Console.write((a.get(0) as int).to_string())
Console.write(" a.len=")
Console.write(a.len.to_string())
Console.write("\\n")
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		build(parsed.root, { arch: "aarch64", audit: true });
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Aliasing");
	});

	// ==================== signed arithmetic ====================
	// The sign machine (docs/STATE_MACHINES.md #8): canonical zero/positive/
	// negative maintained by every producer, consumed by cmp. Limbs hold the
	// absolute value. These tests pin the doc's motivating failure —
	// BigInt(-99).cmp(BigInt(1)) used to return 1 because arithmetic never
	// maintained sign and cmp ignored it.

	describe("BigInt signed arithmetic", () => {
		batch.test(
			"cmp: the doc's negative-comparison failure",
			`
var BigInt neg = BigInt(-99)
var BigInt pos = BigInt(1)
Console.write_line(neg.cmp(pos).to_string())
Console.write_line(pos.cmp(neg).to_string())
Console.write_line(neg.cmp(BigInt(-5)).to_string())
Console.write_line(BigInt(-5).cmp(neg).to_string())
Console.write_line(BigInt(-5).cmp(BigInt(-5)).to_string())
Console.write_line(BigInt(0).cmp(BigInt(-5)).to_string())
Console.write_line(BigInt(-5).cmp(BigInt(0)).to_string())
`,
			"bigint_signed_cmp",
			"-1\n1\n-1\n1\n0\n1\n-1\n",
		);

		batch.test(
			"add_to: same and opposite signs",
			`
var BigInt s = BigInt(0)
s.add_to(BigInt(-7), BigInt(3))
Console.write_line(s.cmp(BigInt(-4)).to_string())
Console.write_line(s.sign.to_string())
var BigInt s2 = BigInt(0)
s2.add_to(BigInt(-7), BigInt(-3))
Console.write_line(s2.cmp(BigInt(-10)).to_string())
Console.write_line(s2.sign.to_string())
var BigInt s3 = BigInt(0)
s3.add_to(BigInt(7), BigInt(-3))
Console.write_line(s3.cmp(BigInt(4)).to_string())
Console.write_line(s3.sign.to_string())
`,
			"bigint_signed_add",
			"0\n-1\n0\n-1\n0\n1\n",
		);

		batch.test(
			"sub_to: the flip path and mixed signs",
			`
var BigInt d = BigInt(0)
d.sub_to(BigInt(3), BigInt(5))
Console.write_line(d.cmp(BigInt(-2)).to_string())
Console.write_line(d.sign.to_string())
var BigInt d2 = BigInt(0)
d2.sub_to(BigInt(-3), BigInt(4))
Console.write_line(d2.cmp(BigInt(-7)).to_string())
Console.write_line(d2.sign.to_string())
var BigInt d3 = BigInt(0)
d3.sub_to(BigInt(3), BigInt(-4))
Console.write_line(d3.cmp(BigInt(7)).to_string())
Console.write_line(d3.sign.to_string())
var BigInt d4 = BigInt(0)
d4.sub_to(BigInt(0), BigInt(5))
Console.write_line(d4.cmp(BigInt(-5)).to_string())
Console.write_line(d4.sign.to_string())
`,
			"bigint_signed_sub",
			"0\n-1\n0\n-1\n0\n1\n0\n-1\n",
		);

		batch.test(
			"equal-magnitude opposite signs produce the canonical zero",
			`
var BigInt z = BigInt(0)
z.add_to(BigInt(5), BigInt(-5))
Console.write_line(z.cmp(BigInt(0)).to_string())
Console.write_line(z.sign.to_string())
var BigInt z2 = BigInt(0)
z2.sub_to(BigInt(5), BigInt(5))
Console.write_line(z2.cmp(BigInt(0)).to_string())
Console.write_line(z2.sign.to_string())
`,
			"bigint_signed_zero",
			"0\n0\n0\n0\n",
		);

		batch.test(
			"mul_to: signs multiply, zero stays canonical",
			`
var BigInt scratch = BigInt(0)
var BigInt p = BigInt(0)
p.mul_to(BigInt(-6), BigInt(7), ref scratch)
Console.write_line(p.cmp(BigInt(-42)).to_string())
Console.write_line(p.sign.to_string())
var BigInt p2 = BigInt(0)
p2.mul_to(BigInt(-6), BigInt(-7), ref scratch)
Console.write_line(p2.cmp(BigInt(42)).to_string())
Console.write_line(p2.sign.to_string())
var BigInt p3 = BigInt(0)
p3.mul_to(BigInt(0), BigInt(-7), ref scratch)
Console.write_line(p3.cmp(BigInt(0)).to_string())
Console.write_line(p3.sign.to_string())
`,
			"bigint_signed_mul",
			"0\n-1\n0\n1\n0\n0\n",
		);

		batch.test(
			"div_to: truncating signs for quotient and remainder",
			`
var BigInt rem = BigInt(0)
var BigInt q = BigInt(0)
q.div_to(BigInt(-7), BigInt(2), ref rem)
Console.write_line(q.cmp(BigInt(-3)).to_string())
Console.write_line(q.sign.to_string())
Console.write_line(rem.cmp(BigInt(-1)).to_string())
Console.write_line(rem.sign.to_string())
var BigInt q2 = BigInt(0)
var BigInt rem2 = BigInt(0)
q2.div_to(BigInt(7), BigInt(-2), ref rem2)
Console.write_line(q2.cmp(BigInt(-3)).to_string())
Console.write_line(rem2.cmp(BigInt(1)).to_string())
var BigInt q3 = BigInt(0)
var BigInt rem3 = BigInt(0)
q3.div_to(BigInt(-7), BigInt(-2), ref rem3)
Console.write_line(q3.cmp(BigInt(3)).to_string())
Console.write_line(rem3.cmp(BigInt(-1)).to_string())
`,
			"bigint_signed_div",
			"0\n-1\n0\n-1\n0\n0\n0\n0\n",
		);

		batch.test(
			"multi-limb round trip: q*b + rem == a with negatives",
			`
var BigInt big = BigInt(0)
big.set_u64(18446744073709551615)
var BigInt neg = BigInt(0)
neg.sub_to(BigInt(0), big)
Console.write_line(neg.sign.to_string())
var BigInt sum = BigInt(0)
sum.add_to(neg, big)
Console.write_line(sum.cmp(BigInt(0)).to_string())
Console.write_line(sum.sign.to_string())
var BigInt q = BigInt(0)
var BigInt rem = BigInt(0)
q.div_to(neg, BigInt(3), ref rem)
var BigInt scratch = BigInt(0)
var BigInt prod = BigInt(0)
prod.mul_to(q, BigInt(3), ref scratch)
prod.add_to(prod, rem)
Console.write_line(prod.cmp(neg).to_string())
`,
			"bigint_signed_roundtrip",
			"-1\n0\n0\n0\n",
		);
	});

	// ==================== division self-check ====================

	// Exercises the equal-length (one-limb quotient) fast path and Algorithm D:
	// operands of 1-9 limbs, a within a limb of b, exact multiples and
	// multiples minus one (the q_hat == q + 1 add-back edge).
	batch.test(
		"div_to: random multi-limb operands satisfy q * b + r == a",
		`
struct Rng {
	var seed = 88172645463325252

	func next = (ref self, out int) {
		self.seed = self.seed ^ (self.seed << 13)
		self.seed = self.seed ^ (self.seed >> 7)
		self.seed = self.seed ^ (self.seed << 17)
		var r = self.seed
		if r < 0 {
			r = 0 - r
		}
		if r < 0 {
			r = 0
		}
		return r
	}
}

// A random value of roughly parts 62-bit pieces.
func rand_big = (ref Rng rng, int parts, out BigInt) {
	var x = BigInt(rng.next())
	var base = BigInt(4611686018427387904)
	var t = BigInt(0)
	var scratch = BigInt(0)
	var i = 1
	while i < parts; i += 1 {
		t.mul_to(x, base, ref scratch)
		x.add_to(t, BigInt(rng.next()))
	}
	return x
}

var rng = Rng()
var bad = 0
var checked = 0
var zero = BigInt(0)
var q = BigInt(0)
var r = BigInt(0)
var back = BigInt(0)
var sum = BigInt(0)
var scratch = BigInt(0)
var trial = 0
while trial < 3000; trial += 1 {
	const bp = 1 + rng.next() % 9
	var ap = bp + rng.next() % 3 - 1
	if ap < 1 {
		ap = 1
	}
	const a = rand_big(ref rng, ap)
	var b = rand_big(ref rng, bp)
	if b.cmp(zero) == 0 {
		b = BigInt(7)
	}
	// Every few trials make a an exact multiple of b, or b + small,
	// to hit the q_hat == q + 1 add-back and the q == 0 / 1 edges.
	var aa = BigInt(0)
	aa.copy_from(a)
	const mode = trial % 4
	if mode == 1 {
		aa.mul_to(b, BigInt(1 + rng.next() % 9), ref scratch)
	}
	if mode == 2 {
		var t = BigInt(0)
		t.mul_to(b, BigInt(1 + rng.next() % 9), ref scratch)
		aa.sub_to(t, BigInt(1))
	}
	q.div_to(aa, b, ref r)
	back.mul_to(q, b, ref scratch)
	sum.add_to(back, r)
	checked += 1
	var ok = sum.cmp(aa) == 0 && r.cmp(zero) >= 0 && r.cmp(b) < 0
	if !ok {
		bad += 1
	}
}
Console.write_line("checked \\{checked} bad \\{bad}")
`,
		"bigint_div_self_check",
		"checked 3000 bad 0\n",
	);

	describe("bigint_invariants", () => {
		describe("bigint_divrem_invariants", () => {
			// ==================== BigInt multi-limb division invariants ====================
			// Knuth-D's q_hat machinery lives on tight invariants (normalization, the
			// two-decrement bound, the D5 add-back), and div_to's D3/D4 share one
			// materialized product — so correctness is pinned here by STRUCTURAL
			// IDENTITIES over deterministic limb patterns chosen to hit the corners:
			// a's top limb == b's top limb (div128's hi==d saturation), top limb 1
			// (maximum normalization shift), interior zero / all-FF limbs, exact
			// divisions, remainder == b-1, a < b, a == b. Every check is an identity
			// (b*q + r == a and r < b against an independent recomputation), so the
			// same program pins both backends without golden values.

			const program = `
var uint64 rng = 88172645463325252

func next_u64 = (ref uint64 state, out uint64) {
	state = state * 6364136223846793005 + 1442695040888963407
	state = state ^ (state >> 33)
	return state
}

// x := the limb sequence drawn from rng, appended low-to-high. The top
// limb is drawn in [top_min, top_max] (or forced to force_top when it is
// nonzero); interior limbs occasionally become 0 or 2^64-1 to stress
// borrow chains across extreme limbs.
func build_limbs = (
	ref BigInt x { digits },
	int n_limbs,
	uint64 top_min,
	uint64 top_max,
	uint64 force_top,
	ref uint64 state,
	ref BigInt b_base,
	ref BigInt acc,
	ref BigInt s2,
	ref BigInt s3,
) {
	x.set_u64(0)
	var i = 0
	while i < n_limbs; i += 1 {
		var uint64 l = next_u64(ref state)
		if i == n_limbs - 1 && force_top != 0 {
			l = force_top
		}
		if i == n_limbs - 1 && force_top == 0 {
			const uint64 span = top_max - top_min + 1
			if span != 0 {
				l = top_min + (l % span)
			}
		}
		if i < n_limbs - 1 {
			const int p = ((l >> 40) & 15) as int
			if p == 3 {
				l = 0
			}
			if p == 9 {
				l = 18446744073709551615
			}
		}
		acc.mul_to(x, b_base, ref s2)
		s3.set_u64(l)
		acc.add_to(acc, s3)
		x.copy_from(acc)
	}
}

// check(a, b): divmod, then verify b*q + r == a and 0 <= r < b. Returns 1
// when both identities hold, 0 otherwise.
func check_pair = (
	ref BigInt a { digits },
	ref BigInt b { digits },
	ref BigInt s1 { digits },
	ref BigInt s2 { digits },
	ref BigInt s3 { digits },
	out int,
) {
	var BigInt q = BigInt()
	var BigInt r = BigInt()
	q.div_to(a, b, ref r)
	var BigInt bq = BigInt()
	bq.mul_to(b, q, ref s1)
	var BigInt back = BigInt()
	back.add_to(bq, r)
	var int ok = 0
	if back.cmp(a) == 0 {
		if r.cmp(b) < 0 {
			ok = 1
		}
	}
	return ok
}
var BigInt b_base = BigInt()
b_base.set_u64(4294967296)
var BigInt base_s = BigInt()
b_base.mul_to(b_base, b_base, ref base_s)

var BigInt one = BigInt()
one.set_int(1)

var BigInt s1 = BigInt()
var BigInt s2 = BigInt()
var BigInt s3 = BigInt()

var int total = 0
var int passed = 0

// ---- 10 random pairs, divisor 2..5 limbs, dividend 2..9 limbs ----
var t = 0
while t < 10; t += 1 {
	rng = next_u64(ref rng)
	var int n_b = 2 + ((rng & 3) as int)
	rng = next_u64(ref rng)
	var int n_a = n_b + ((rng & 7) as int)
	var BigInt a = BigInt()
	var BigInt b = BigInt()
	build_limbs(ref b, n_b, 1, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	build_limbs(ref a, n_a, 1, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	total += 1
	var int ok = check_pair(ref a, ref b, ref s1, ref s2, ref s3)
	passed += ok
}

// ---- 4 exact divisions: a = b*q, remainder must be zero ----
t = 0
while t < 4; t += 1 {
	rng = next_u64(ref rng)
	var int n_b = 2 + ((rng & 2) as int)
	rng = next_u64(ref rng)
	var int n_q = 3 + ((rng & 7) as int)
	var BigInt b = BigInt()
	var BigInt q0 = BigInt()
	build_limbs(ref b, n_b, 1, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	build_limbs(ref q0, n_q, 1, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	var BigInt a = BigInt()
	a.mul_to(b, q0, ref s1)
	total += 1
	var BigInt q = BigInt()
	var BigInt r = BigInt()
	q.div_to(a, b, ref r)
	var int ok = 0
	if q.cmp(q0) == 0 {
		if r.len == 1 && r.get(0) == 0 {
			ok = 1
		}
	}
	passed += ok
}

// ---- 3 divisions with remainder exactly b-1 ----
t = 0
while t < 3; t += 1 {
	rng = next_u64(ref rng)
	var int n_b = 2 + ((rng & 2) as int)
	rng = next_u64(ref rng)
	var int n_q = 2 + ((rng & 5) as int)
	var BigInt b = BigInt()
	var BigInt q0 = BigInt()
	build_limbs(ref b, n_b, 1, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	build_limbs(ref q0, n_q, 1, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	var BigInt bq = BigInt()
	bq.mul_to(b, q0, ref s1)
	var BigInt b1 = BigInt()
	b1.sub_to(b, one)
	var BigInt a = BigInt()
	a.add_to(bq, b1)
	total += 1
	var BigInt q = BigInt()
	var BigInt r = BigInt()
	q.div_to(a, b, ref r)
	var int ok = 0
	if q.cmp(q0) == 0 {
		if r.cmp(b1) == 0 {
			ok = 1
		}
	}
	passed += ok
}

// ---- a < b: quotient 0, remainder a ----
var BigInt bl = BigInt()
var BigInt al = BigInt()
build_limbs(ref bl, 4, 1000000000000000000, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
build_limbs(ref al, 2, 1, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
total += 1
var BigInt ql = BigInt()
var BigInt rl = BigInt()
ql.div_to(al, bl, ref rl)
var int ok_l = 0
if ql.len == 1 && ql.get(0) == 0 {
	if rl.cmp(al) == 0 {
		ok_l = 1
	}
}
passed += ok_l

// ---- a == b: quotient 1, remainder 0 ----
var BigInt be = BigInt()
var BigInt ae = BigInt()
build_limbs(ref be, 3, 2, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
ae.copy_from(be)
total += 1
var BigInt qe = BigInt()
var BigInt re = BigInt()
qe.div_to(ae, be, ref re)
var int ok_e = 0
if qe.len == 1 && qe.get(0) == 1 {
	if re.len == 1 && re.get(0) == 0 {
		ok_e = 1
	}
}
passed += ok_e

// ---- 3 pairs with divisor's top limb 1 (maximum normalization shift) ----
t = 0
while t < 3; t += 1 {
	rng = next_u64(ref rng)
	var int n_b = 2 + ((rng & 2) as int)
	rng = next_u64(ref rng)
	var int n_a = n_b + ((rng & 5) as int)
	var BigInt a = BigInt()
	var BigInt b = BigInt()
	build_limbs(ref b, n_b, 1, 1, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	build_limbs(ref a, n_a, 1, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	total += 1
	var int ok = check_pair(ref a, ref b, ref s1, ref s2, ref s3)
	passed += ok
}

// ---- 3 pairs whose dividend's top limb EQUALS the divisor's (div128's
// hi == d saturation corner) ----
t = 0
while t < 3; t += 1 {
	rng = next_u64(ref rng)
	var int n_b = 2 + ((rng & 2) as int)
	rng = next_u64(ref rng)
	var int n_a = n_b + ((rng & 3) as int)
	var BigInt b = BigInt()
	build_limbs(ref b, n_b, 1000000000000000000, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	var uint64 b_top = b.get(b.len - 1)
	var BigInt a = BigInt()
	build_limbs(ref a, n_a, 1, 18446744073709551615, b_top, ref rng, ref b_base, ref s1, ref s2, ref s3)
	total += 1
	var int ok = check_pair(ref a, ref b, ref s1, ref s2, ref s3)
	passed += ok
}

// ---- 2 wide pairs with interior 0 / all-FF limbs (long borrow chains) ----
t = 0
while t < 2; t += 1 {
	rng = next_u64(ref rng)
	var BigInt a = BigInt()
	var BigInt b = BigInt()
	build_limbs(ref b, 40, 1000000000000000000, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	build_limbs(ref a, 80, 1, 18446744073709551615, 0, ref rng, ref b_base, ref s1, ref s2, ref s3)
	total += 1
	var int ok = check_pair(ref a, ref b, ref s1, ref s2, ref s3)
	passed += ok
}

Console.write("total=")
Console.write(total.to_string())
Console.write(" passed=")
Console.write(passed.to_string())
Console.write("\\n")
`;

			// (js coverage of the shared non-C shape exists via the aarch64 run; the
			// JS backend's BigInt_mul_to runtime mapping has a pre-existing Number vs
			// BigInt defect unrelated to division, so js: true can't ride here yet.)
			batch.test(
				"divrem invariants hold across limb-pattern corners (both backends)",
				program,
				"bigint_divrem_invariants",
				"total=27 passed=27\n",
			);
		});

		describe("bigint_single_limb", () => {
			/**
			 * Tranche E: the single-limb div_to path divides by invariant
			 * multiplication (Granlund–Montgomery reciprocal hoisted per call, umulh
			 * estimate + self-validating remainder correction). This sweep drives
			 * every divisor class (powers of two around 2^32/2^63, max limb, values
			 * needing every normalization shift) × dividend limb patterns through
			 * div_to on BOTH backends and verifies a == q*d + r inside the program —
			 * the C backend's __int128 body is the independent oracle for the new
			 * aarch64 path.
			 */

			batch.test(
				"behavioral: single-limb division sweep matches on both backends",
				`
import System

func emit_limb = (ref BigInt a, ref BigInt p64, ref BigInt scratch, uint64 hi, uint64 m1, uint64 m2, uint64 lo) {
	var limb = BigInt()
	a.set_u64(hi)
	a.mul_to(a, p64, ref scratch)
	limb.set_u64(m1)
	a.add_to(a, limb)
	a.mul_to(a, p64, ref scratch)
	limb.set_u64(m2)
	a.add_to(a, limb)
	a.mul_to(a, p64, ref scratch)
	limb.set_u64(lo)
	a.add_to(a, limb)
}

func append_limb = (ref BigInt a, ref BigInt p64, ref BigInt scratch, uint64 v) {
	var limb = BigInt()
	a.mul_to(a, p64, ref scratch)
	limb.set_u64(v)
	a.add_to(a, limb)
}

pub func main = () {
	var t = BigInt()
	var rem = BigInt()
	var prod = BigInt()
	var scratch = BigInt()
	var a = BigInt()
	var d = BigInt()
	var two = BigInt()
	var p64 = BigInt()
	var limb = BigInt()
	two.set_u64(2)
	p64.set_u64(1)
	var k = 0
	while k < 64; k += 1 {
		p64.mul_to(p64, two, ref scratch)
	}
	var uint64 max = 18446744073709551615

	var count = 0
	var bad = 0
	var di = 0
	while di < 16; di += 1 {
		if di == 0 { d.set_u64(1) }
		if di == 1 { d.set_u64(2) }
		if di == 2 { d.set_u64(3) }
		if di == 3 { d.set_u64(2147483647) }
		if di == 4 { d.set_u64(2147483648) }
		if di == 5 { d.set_u64(4294967295) }
		if di == 6 { d.set_u64(4294967296) }
		if di == 7 { d.set_u64(4294967311) }
		if di == 8 { d.set_u64(1125899906842624) }
		if di == 9 { d.set_u64(9223372036854775807) }
		if di == 10 { d.set_u64(9223372036854775808) }
		if di == 11 { d.set_u64(9223372036854775809) }
		if di == 12 { d.set_u64(13835058055282163712) }
		if di == 13 { d.set_u64(18446744073709551613) }
		if di == 14 { d.set_u64(18446744073709551614) }
		if di == 15 { d.set_u64(18446744073709551615) }

		var pi = 0
		// Patterns 11-13 extend to 8 limbs so div_to's reciprocal fast path
		// (enabled at a.len >= 8) is exercised, not just the plain path.
		while pi < 14; pi += 1 {
			if pi == 0 { emit_limb(ref a, ref p64, ref scratch, 0, 0, 0, 0) }
			if pi == 1 { emit_limb(ref a, ref p64, ref scratch, 0, 0, 0, 1) }
			if pi == 2 { emit_limb(ref a, ref p64, ref scratch, 0, 0, 0, max) }
			if pi == 3 { emit_limb(ref a, ref p64, ref scratch, 1, 0, 0, 0) }
			if pi == 4 { emit_limb(ref a, ref p64, ref scratch, max, max, max, max) }
			if pi == 5 { emit_limb(ref a, ref p64, ref scratch, 1, 2, 3, 4) }
			if pi == 6 { emit_limb(ref a, ref p64, ref scratch, max, 0, max, 0) }
			if pi == 7 { emit_limb(ref a, ref p64, ref scratch, 3, 1, 4, 1) }
			if pi == 8 { emit_limb(ref a, ref p64, ref scratch, 7, 7, 7, 7) }
			if pi == 9 { emit_limb(ref a, ref p64, ref scratch, 0, max, 0, max) }
			if pi == 10 { emit_limb(ref a, ref p64, ref scratch, 18446744073709551614, max, 0, 5) }
			if pi == 11 {
				emit_limb(ref a, ref p64, ref scratch, 1, 2, 3, 4)
				append_limb(ref a, ref p64, ref scratch, max)
				append_limb(ref a, ref p64, ref scratch, 0)
				append_limb(ref a, ref p64, ref scratch, max)
				append_limb(ref a, ref p64, ref scratch, 0)
			}
			if pi == 12 {
				emit_limb(ref a, ref p64, ref scratch, max, max, max, max)
				append_limb(ref a, ref p64, ref scratch, 1)
				append_limb(ref a, ref p64, ref scratch, 0)
				append_limb(ref a, ref p64, ref scratch, 1)
				append_limb(ref a, ref p64, ref scratch, 0)
			}
			if pi == 13 {
				emit_limb(ref a, ref p64, ref scratch, 0, 0, 0, 1)
				append_limb(ref a, ref p64, ref scratch, max)
				append_limb(ref a, ref p64, ref scratch, max)
				append_limb(ref a, ref p64, ref scratch, max)
				append_limb(ref a, ref p64, ref scratch, max)
			}

			t.div_to(a, d, ref rem)
			prod.mul_to(t, d, ref scratch)
			prod.add_to(prod, rem)
			count += 1
			if a.cmp(prod) != 0 {
				bad += 1
			}
			if rem.cmp(d) >= 0 {
				bad += 1
			}
		}
	}
	Console.write("count \\{count} bad \\{bad}\\n")
}
`,
				"bigint_single_limb_sweep",
				"count 224 bad 0",
				{ raw: true },
			);
		});
	});
});

describe("bigint_kernels", () => {
	// BigInt's unrolled limb kernels (mul_1, add_n3 / sub_n3, add_n / sub_n
	// and submul_row) carry their chains four limbs per pass with a 1x tail, so the
	// shapes that matter are n % 4 != 0, n = 0..5, extreme limbs (0 / 1 /
	// 2^64-1, which make carries ripple across a whole pass) and exact aliasing
	// (`x.mul_to(x, ten)`: dst == src). Every result is compared against an
	// independent per-limb reference computed in plain Nomen, so the programs
	// carry no golden values.

	/** The shared random-limb helpers. */
	const helpers = `
var uint64 rng = 88172645463325252

func next_u64 = (ref uint64 state, out uint64) {
	state = state * 6364136223846793005 + 1442695040888963407
	state = state ^ (state >> 33)
	return state
}

// A random limb, often an extreme one so carry and borrow chains run long.
func rand_limb = (ref uint64 state, out uint64) {
	const uint64 l = next_u64(ref state)
	const int p = ((l >> 40) & 7) as int
	if p == 0 {
		return 0
	}
	if p == 1 || p == 2 {
		return 18446744073709551615
	}
	if p == 3 {
		return 1
	}
	return l
}

// x := n random limbs with a nonzero top limb, as a positive value.
func make = (ref BigInt x { digits }, int n, ref uint64 state) {
	x.ensure(n + 1)
	var i = 0
	while i < n; i += 1 {
		x.set(i, rand_limb(ref state))
	}
	if x.get(n - 1) == 0 {
		x.set(n - 1, 1)
	}
	x.len = n
	x.sign = 1
}

// True when x holds exactly the canonical positive value whose limbs are
// r[0..n) (n counting any zero top limbs, which x must have trimmed).
func same_value = (BigInt x, BigInt r, int n, out bool) {
	var top = n
	while top > 1 && r.get(top - 1) == 0 {
		top -= 1
	}
	if x.len != top {
		return false
	}
	var i = 0
	while i < top; i += 1 {
		if x.get(i) != r.get(i) {
			return false
		}
	}
	return true
}
`;

	describe("bigint kernels", () => {
		test("raw kernels match per-limb references (n % 4, aliasing, extremes)", async () => {
			const program =
				helpers +
				`
// The limb planted one past each kernel's range: it must survive.
func sentinel = (out uint64) {
	return 16045690984503098046
}

func fill = (ref BigInt x { digits }, int n, ref uint64 state) {
	x.ensure(n + 1)
	var i = 0
	while i < n; i += 1 {
		x.set(i, rand_limb(ref state))
	}
	x.set(n, sentinel())
}

func copy_limbs = (ref BigInt dst { digits }, BigInt src, int n) {
	dst.ensure(n + 1)
	var i = 0
	while i <= n; i += 1 {
		dst.set(i, src.get(i))
	}
}

// x[0..n) == r[0..n), and x[n] (one past the end) is still the sentinel.
func same_limbs = (BigInt x, BigInt r, int n, out bool) {
	var i = 0
	while i < n; i += 1 {
		if x.get(i) != r.get(i) {
			return false
		}
	}
	return x.get(n) == sentinel()
}

// mul_1: d = s * m. alias: d is s itself.
func check_mul_1 = (int n, uint64 m, bool alias, ref uint64 state, out bool) {
	var s = BigInt()
	var d = BigInt()
	var r = BigInt()
	fill(ref s, n, ref state)
	d.ensure(n + 1)
	d.set(n, sentinel())
	r.ensure(n + 1)
	var uint64 carry = 0
	var i = 0
	while i < n; i += 1 {
		const uint64 sv = s.get(i)
		const uint64 lo = sv * m
		var uint64 hi = s.mul_wide_hi(sv, m)
		const uint64 res = lo + carry
		if res < lo {
			hi += 1
		}
		r.set(i, res)
		carry = hi
	}
	if alias {
		const uint64 got = s.mul_1(s.data_ptr(), s.data_ptr(), n, m)
		return got == carry && same_limbs(s, r, n)
	}
	const uint64 got = d.mul_1(d.data_ptr(), s.data_ptr(), n, m)
	return got == carry && same_limbs(d, r, n)
}

// add_n3 / sub_n3: d = a +/- b. mode 0: d separate; 1: d is a; 2: d is b;
// 3: d, a and b are all one value. The in-place add_n / sub_n (a +/-= b):
// mode 4, and mode 5 with b being a itself.
func check_addsub = (int n, int mode, bool sub, ref uint64 state, out bool) {
	var a = BigInt()
	var b = BigInt()
	var d = BigInt()
	var r = BigInt()
	fill(ref a, n, ref state)
	if mode == 3 || mode == 5 {
		copy_limbs(ref b, a, n)
	} else {
		fill(ref b, n, ref state)
	}
	d.ensure(n + 1)
	d.set(n, sentinel())
	r.ensure(n + 1)
	var uint64 c = 0
	var i = 0
	while i < n; i += 1 {
		const uint64 x = a.get(i)
		const uint64 y = b.get(i)
		if sub {
			const uint64 t = x - y
			var uint64 nb = 0
			if y > x {
				nb = 1
			}
			const uint64 t2 = t - c
			if c > t {
				nb = 1
			}
			r.set(i, t2)
			c = nb
		} else {
			const uint64 t = x + y
			var uint64 nc = 0
			if t < x {
				nc = 1
			}
			const uint64 t2 = t + c
			if t2 < t {
				nc = 1
			}
			r.set(i, t2)
			c = nc
		}
	}
	var uint64 dp = d.data_ptr()
	if mode == 1 || mode == 3 || mode >= 4 {
		dp = a.data_ptr()
	}
	if mode == 2 {
		dp = b.data_ptr()
	}
	var uint64 bp = b.data_ptr()
	if mode == 3 || mode == 5 {
		bp = a.data_ptr()
	}
	var uint64 got = 0
	if mode >= 4 {
		if sub {
			got = d.sub_n(dp, bp, n)
		} else {
			got = d.add_n(dp, bp, n)
		}
	} else {
		if sub {
			got = d.sub_n3(dp, a.data_ptr(), bp, n)
		} else {
			got = d.add_n3(dp, a.data_ptr(), bp, n)
		}
	}
	if got != c {
		return false
	}
	if mode == 1 || mode == 3 || mode >= 4 {
		return same_limbs(a, r, n)
	}
	if mode == 2 {
		return same_limbs(b, r, n)
	}
	return same_limbs(d, r, n)
}

// submul_row: d -= s * m, returning the borrow-out limb. alias: s is d.
func check_submul = (int n, uint64 m, bool alias, ref uint64 state, out bool) {
	var s = BigInt()
	var d = BigInt()
	var r = BigInt()
	fill(ref d, n, ref state)
	if alias {
		copy_limbs(ref s, d, n)
	} else {
		fill(ref s, n, ref state)
	}
	r.ensure(n + 1)
	var uint64 b = 0
	var i = 0
	while i < n; i += 1 {
		const uint64 sv = s.get(i)
		const uint64 lo = sv * m
		var uint64 hi = s.mul_wide_hi(sv, m)
		const uint64 t = lo + b
		if t < lo {
			hi += 1
		}
		const uint64 u = d.get(i)
		if t > u {
			hi += 1
		}
		r.set(i, u - t)
		b = hi
	}
	var uint64 sp = s.data_ptr()
	if alias {
		sp = d.data_ptr()
	}
	const uint64 got = d.submul_row(d.data_ptr(), sp, n, m)
	return got == b && same_limbs(d, r, n)
}

// The multiplier for a trial: the edge values first, then random ones.
func pick_m = (int trial, ref uint64 state, out uint64) {
	if trial == 0 {
		return 0
	}
	if trial == 1 {
		return 1
	}
	if trial == 2 {
		return 10
	}
	if trial == 3 {
		return 18446744073709551615
	}
	if trial == 4 {
		return 18446744073709551614
	}
	if trial == 5 {
		return 9223372036854775808
	}
	return next_u64(ref state)
}

const int[] lengths = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 16, 31, 64]
var total = 0
var passed = 0
for n of lengths {
	var trial = 0
	while trial < 8; trial += 1 {
		const m = pick_m(trial, ref rng)
		var alias = false
		while true {
			total += 3
			if check_mul_1(n, m, alias, ref rng) {
				passed += 1
			} else {
				Console.write("FAIL mul_1 n=\\{n} trial=\\{trial} alias=\\{alias}\\n")
			}
			if check_submul(n, m, alias, ref rng) {
				passed += 1
			} else {
				Console.write("FAIL submul_row n=\\{n} trial=\\{trial} alias=\\{alias}\\n")
			}
			if check_mul_1(n, next_u64(ref rng), alias, ref rng) {
				passed += 1
			} else {
				Console.write("FAIL mul_1 random n=\\{n} alias=\\{alias}\\n")
			}
			if alias {
				break
			}
			alias = true
		}
	}
	var mode = 0
	while mode < 6; mode += 1 {
		var rep = 0
		while rep < 4; rep += 1 {
			total += 2
			if check_addsub(n, mode, false, ref rng) {
				passed += 1
			} else {
				Console.write("FAIL add n=\\{n} mode=\\{mode}\\n")
			}
			if check_addsub(n, mode, true, ref rng) {
				passed += 1
			} else {
				Console.write("FAIL sub n=\\{n} mode=\\{mode}\\n")
			}
		}
	}
}

// Division (div_school's submul_row step, divisor lengths 1..9 and
// quotients of 1..7 limbs, including the one-limb-quotient path): every
// result must satisfy b * q + r == a with 0 <= r < b.
var s1 = BigInt()
var div_total = 0
var div_passed = 0
var nb = 1
while nb <= 9; nb += 1 {
	var extra = 0
	while extra <= 6; extra += 1 {
		var rep = 0
		while rep < 3; rep += 1 {
			var a = BigInt()
			var b = BigInt()
			make(ref b, nb, ref rng)
			make(ref a, nb + extra, ref rng)
			var q = BigInt()
			var r = BigInt()
			q.div_to(a, b, ref r)
			var bq = BigInt()
			bq.mul_to(b, q, ref s1)
			var back = BigInt()
			back.add_to(bq, r)
			div_total += 1
			if back.cmp(a) == 0 && r.cmp(b) < 0 && r.sign >= 0 {
				div_passed += 1
			} else {
				Console.write("FAIL div nb=\\{nb} extra=\\{extra}\\n")
			}
		}
	}
}

Console.write("kernels \\{passed}/\\{total}\\n")
Console.write("div \\{div_passed}/\\{div_total}\\n")
`;
			await build_and_check_output(
				program,
				"bigint_kernels_raw",
				"kernels 1536/1536\ndiv 189/189\n",
			);
		});

		test("add/sub/mul-by-limb through the public API, every length pair and alias", async () => {
			// Native backends only: the JS backend's multi-limb BigInt paths do
			// not run yet (the hoisted data_ptr() pointer and copy_from's memcpy
			// have no JS form), so the Nomen fallback loops it keeps are pinned
			// by test/js_backend.test.ts's single-limb programs instead.
			const program =
				helpers +
				`
// r := a + b limb by limb (r has max_len + 1 limbs).
func ref_add = (ref BigInt r { digits }, BigInt a, BigInt b, out int) {
	var n = a.len
	if b.len > n {
		n = b.len
	}
	r.ensure(n + 1)
	var uint64 c = 0
	var i = 0
	while i < n; i += 1 {
		var uint64 x = 0
		if i < a.len {
			x = a.get(i)
		}
		var uint64 y = 0
		if i < b.len {
			y = b.get(i)
		}
		const uint64 t = x + y
		var uint64 nc = 0
		if t < x {
			nc = 1
		}
		const uint64 t2 = t + c
		if t2 < t {
			nc = 1
		}
		r.set(i, t2)
		c = nc
	}
	r.set(n, c)
	return n + 1
}

// r := a - b limb by limb (requires |a| >= |b|).
func ref_sub = (ref BigInt r { digits }, BigInt a, BigInt b, out int) {
	const n = a.len
	r.ensure(n + 1)
	var uint64 c = 0
	var i = 0
	while i < n; i += 1 {
		const uint64 x = a.get(i)
		var uint64 y = 0
		if i < b.len {
			y = b.get(i)
		}
		const uint64 t = x - y
		var uint64 nb = 0
		if y > x {
			nb = 1
		}
		const uint64 t2 = t - c
		if c > t {
			nb = 1
		}
		r.set(i, t2)
		c = nb
	}
	return n
}

// r := a * m limb by limb.
func ref_mul_1 = (ref BigInt r { digits }, BigInt a, uint64 m, out int) {
	const n = a.len
	r.ensure(n + 1)
	var uint64 c = 0
	var i = 0
	while i < n; i += 1 {
		const uint64 x = a.get(i)
		const uint64 lo = x * m
		var uint64 hi = a.mul_wide_hi(x, m)
		const uint64 t = lo + c
		if t < lo {
			hi += 1
		}
		r.set(i, t)
		c = hi
	}
	r.set(n, c)
	return n + 1
}

var total = 0
var passed = 0
var scratch = BigInt()
var na = 1
while na <= 9; na += 1 {
	var nb = 1
	while nb <= 9; nb += 1 {
		var rep = 0
		while rep < 2; rep += 1 {
			var a = BigInt()
			var b = BigInt()
			var r = BigInt()
			make(ref a, na, ref rng)
			make(ref b, nb, ref rng)

			// c = a + b, then the aliased forms x = x + b and x = b + x.
			const add_n = ref_add(ref r, a, b)
			var c = BigInt()
			c.add_to(a, b)
			var x = BigInt()
			x.copy_from(a)
			x.add_to(x, b)
			var y = BigInt()
			y.copy_from(a)
			y.add_to(b, y)
			total += 3
			if same_value(c, r, add_n) {
				passed += 1
			} else {
				Console.write("FAIL add na=\\{na} nb=\\{nb}\\n")
			}
			if same_value(x, r, add_n) {
				passed += 1
			} else {
				Console.write("FAIL add x=x+b na=\\{na} nb=\\{nb}\\n")
			}
			if same_value(y, r, add_n) {
				passed += 1
			} else {
				Console.write("FAIL add y=b+y na=\\{na} nb=\\{nb}\\n")
			}

			// The larger magnitude minus the smaller, plain and aliased
			// (x = x - small, and small = big - small).
			var big = BigInt()
			var small = BigInt()
			if a.cmp(b) >= 0 {
				big.copy_from(a)
				small.copy_from(b)
			} else {
				big.copy_from(b)
				small.copy_from(a)
			}
			if big.cmp(small) != 0 {
				const sub_n = ref_sub(ref r, big, small)
				var d = BigInt()
				d.sub_to(big, small)
				var u = BigInt()
				u.copy_from(big)
				u.sub_to(u, small)
				var v = BigInt()
				v.copy_from(small)
				v.sub_to(big, v)
				total += 3
				if same_value(d, r, sub_n) {
					passed += 1
				} else {
					Console.write("FAIL sub na=\\{na} nb=\\{nb}\\n")
				}
				if same_value(u, r, sub_n) {
					passed += 1
				} else {
					Console.write("FAIL sub u=u-s na=\\{na} nb=\\{nb}\\n")
				}
				if same_value(v, r, sub_n) {
					passed += 1
				} else {
					Console.write("FAIL sub v=b-v na=\\{na} nb=\\{nb}\\n")
				}
			}
		}
	}

	// a * m for a single-limb m, plain and as x.mul_to(x, m).
	var rep = 0
	while rep < 6; rep += 1 {
		var a = BigInt()
		var r = BigInt()
		make(ref a, na, ref rng)
		var uint64 m = next_u64(ref rng)
		if rep == 0 {
			m = 10
		}
		if rep == 1 {
			m = 18446744073709551615
		}
		var mb = BigInt()
		mb.set_u64(m)
		const mul_n = ref_mul_1(ref r, a, m)
		var p = BigInt()
		p.mul_to(a, mb, ref scratch)
		var x = BigInt()
		x.copy_from(a)
		x.mul_to(x, mb, ref scratch)
		var y = BigInt()
		y.copy_from(a)
		y.mul_to(mb, y, ref scratch)
		total += 3
		if same_value(p, r, mul_n) {
			passed += 1
		} else {
			Console.write("FAIL mul na=\\{na} rep=\\{rep}\\n")
		}
		if same_value(x, r, mul_n) {
			passed += 1
		} else {
			Console.write("FAIL mul x=x*m na=\\{na} rep=\\{rep}\\n")
		}
		if same_value(y, r, mul_n) {
			passed += 1
		} else {
			Console.write("FAIL mul y=m*y na=\\{na} rep=\\{rep}\\n")
		}
	}
}

Console.write("api \\{passed}/\\{total}\\n")
`;
			await build_and_check_output(program, "bigint_kernels_api", "api 1134/1134\n");
		});
	});
});

describe("bigint_pow_to_string", () => {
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
});

describe("bigint_subquadratic", () => {
	const batch = output_batch("bigint_subquadratic");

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
		batch.test(
			"gate crossing: ~700-limb squaring identity (a+a)^2 == 4(a*a)",
			`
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
`,
			"bigint_toom_double",
			"big=1 eq=1\n",
		);

		batch.test(
			"identity: (a+b)*c == a*c + b*c at Toom-3 sizes",
			`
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
`,
			"bigint_toom_distrib",
			"eq=1\n",
		);

		batch.test(
			"identity: a*(b+b) == a*b + a*b (cross-size shapes)",
			`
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
`,
			"bigint_toom_unbal",
			"eq=1\n",
		);

		batch.test(
			"below the Toom-3 gate: Karatsuba path still exact",
			`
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
`,
			"bigint_karatsuba_gate",
			"eq=1\n",
		);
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
		batch.test(
			"identity across even, odd and saturated divisor shapes",
			`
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
`,
			"bigint_bz_div",
			"111111\n",
		);
	});

	describe("BigInt multiply carry chains", () => {
		// x = 2^(64k) - 1 is all-ones limbs, the worst case for every carry and
		// borrow: x*x must equal (x+1)^2 - 2(x+1) + 1, whose operands are a single
		// set limb. Every k up to 140 crosses the paired-row schoolbook (odd and
		// even row counts) and the Karatsuba recombination (add_n / sub_n); the
		// sizes past 600 cross Toom-3.
		batch.test(
			"all-ones squares match for every limb count",
			`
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
`,
			"bigint_all_ones_squares",
			"checked=143 bad=0\n",
		);
	});

	describe("BigInt products in place, unbalanced splits and fused division", () => {
		// The schoolbook product builds straight into its destination unless the
		// destination is an operand; Karatsuba copies z0 and z2 into their own
		// limb ranges (z2 absent when one operand has no high half); Knuth
		// division subtracts q_hat * v in one fused pass. Each check is an
		// identity against an independent product or quotient.
		batch.test(
			"aliased products, a missing high half, and dividing back",
			`
func grow = (ref BigInt x { digits }, int limbs, uint64 seed) {
	var m = BigInt()
	m.set_u64(18446744073709551557)
	var s = BigInt()
	s.set_u64(seed)
	var t = BigInt()
	var scratch = BigInt()
	x.set_u64(seed)
	while x.len < limbs {
		t.mul_to(x, m, ref scratch)
		x.add_to(t, s)
	}
}

func divides_back = (BigInt p, BigInt d, BigInt want, out int) {
	var q = BigInt()
	var r = BigInt()
	q.div_to(p, d, ref r)
	var zero = BigInt(0)
	if q.cmp(want) == 0 && r.cmp(zero) == 0 {
		return 1
	}
	return 0
}

var ok = 0
var sc = BigInt()
var x = BigInt()
var y = BigInt()
var want = BigInt()

grow(ref x, 21, 7)
grow(ref y, 30, 11)
want.mul_to(x, y, ref sc)
x.mul_to(x, y, ref sc)
if x.cmp(want) == 0 {
	ok += 1
}
grow(ref x, 21, 7)
y.mul_to(x, y, ref sc)
if y.cmp(want) == 0 {
	ok += 1
}
grow(ref x, 25, 3)
want.mul_to(x, x, ref sc)
x.mul_to(x, x, ref sc)
if x.cmp(want) == 0 {
	ok += 1
}

var a = BigInt()
var b = BigInt()
var p = BigInt()
grow(ref a, 70, 5)
grow(ref b, 301, 9)
p.mul_to(a, b, ref sc)
ok += divides_back(p, a, b)
ok += divides_back(p, b, a)
var p2 = BigInt()
p2.mul_to(b, a, ref sc)
if p2.cmp(p) == 0 {
	ok += 1
}

grow(ref a, 100, 13)
grow(ref b, 97, 17)
p.mul_to(a, b, ref sc)
ok += divides_back(p, a, b)
ok += divides_back(p, b, a)
var one = BigInt(1)
var p1 = BigInt()
p1.add_to(p, one)
var q = BigInt()
var r = BigInt()
q.div_to(p1, a, ref r)
if q.cmp(b) == 0 && r.cmp(one) == 0 {
	ok += 1
}
Console.write("ok=\\{ok}\\n")
`,
			"bigint_inplace_unbalanced",
			"ok=9\n",
		);
	});
});
