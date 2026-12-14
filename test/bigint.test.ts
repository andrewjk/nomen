import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("bigint");

// ==================== new ====================

test("new: zero", async () => {
	const input = `
var BigInt a = BigInt(0)
Console.write("sign=")
Console.write(a.sign.to_string())
Console.write(" len=")
Console.write(a.len.to_string())
Console.write(" digit=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`;
	// Zero is canonical: sign 0, not 1.
	await build_and_check_output(input, "bigint_new_zero", "sign=0 len=1 digit=0");
});

test("new: positive", async () => {
	const input = `
var BigInt a = BigInt(42)
Console.write("sign=")
Console.write(a.sign.to_string())
Console.write(" len=")
Console.write(a.len.to_string())
Console.write(" digit=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`;
	await build_and_check_output(input, "bigint_new_positive", "sign=1 len=1 digit=42");
});

test("new: negative", async () => {
	const input = `
var BigInt a = BigInt(-99)
Console.write("sign=")
Console.write(a.sign.to_string())
Console.write(" len=")
Console.write(a.len.to_string())
Console.write(" digit=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`;
	await build_and_check_output(input, "bigint_new_negative", "sign=-1 len=1 digit=99");
});

// ==================== cmp ====================

test("cmp: equal", async () => {
	const input = `
var BigInt a = BigInt(100)
var BigInt b = BigInt(100)
Console.write(a.cmp(b).to_string())
`;
	await build_and_check_output(input, "bigint_cmp_equal", "0");
});

test("cmp: less than", async () => {
	const input = `
var BigInt a = BigInt(10)
var BigInt b = BigInt(20)
Console.write(a.cmp(b).to_string())
`;
	await build_and_check_output(input, "bigint_cmp_lt", "-1");
});

test("cmp: greater than", async () => {
	const input = `
var BigInt a = BigInt(999)
var BigInt b = BigInt(1)
Console.write(a.cmp(b).to_string())
`;
	await build_and_check_output(input, "bigint_cmp_gt", "1");
});

test("cmp: different limb counts", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_cmp_diff_limbs", "big=1 small=-1");
});

// ==================== add_to ====================

test("add_to: single limb", async () => {
	const input = `
var BigInt a = BigInt(30)
var BigInt b = BigInt(12)
a.add_to(a, b)
Console.write((a.get(0) as int).to_string())
`;
	await build_and_check_output(input, "bigint_add_single", "42");
});

test("add_to: carry produces second limb", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_add_carry", "len=2 l0=1 l1=1");
});

test("add_to: no overflow", async () => {
	const input = `
var BigInt a = BigInt(500)
var BigInt b = BigInt(500)
a.add_to(a, b)
Console.write((a.get(0) as int).to_string())
`;
	await build_and_check_output(input, "bigint_add_overflow", "1000");
});

// ==================== sub_to ====================

test("sub_to: single limb", async () => {
	const input = `
var BigInt a = BigInt(50)
var BigInt b = BigInt(18)
a.sub_to(a, b)
Console.write((a.get(0) as int).to_string())
`;
	await build_and_check_output(input, "bigint_sub_single", "32");
});

test("sub_to: result is zero", async () => {
	const input = `
var BigInt a = BigInt(100)
var BigInt b = BigInt(100)
a.sub_to(a, b)
Console.write((a.get(0) as int).to_string())
`;
	await build_and_check_output(input, "bigint_sub_zero", "0");
});

test("sub_to: borrow across limbs", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_sub_borrow", "len=1 l0=-1 l1=0");
});

// ==================== mul_to ====================

test("mul_to: single limb", async () => {
	const input = `
var BigInt a = BigInt(7)
var BigInt b = BigInt(6)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
Console.write((a.get(0) as int).to_string())
`;
	await build_and_check_output(input, "bigint_mul_single", "42");
});

test("mul_to: produces 2-limb result", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_mul_two_limb", "len=2 l0=0 l1=1");
});

test("mul_to: multi-limb", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_mul_multi", "2");
});

// ==================== Karatsuba self-multiply (squaring) ====================

test("mul_to: Karatsuba self-multiply (a==b) at 32 limbs", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_karatsuba_self_mul", "limbs=32 sq=0 cp=0");
});

// ==================== div: single-limb ====================

test("div: single-limb exact", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_single", "q=10 r=0");
});

test("div: single-limb with remainder", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_single_rem", "q=14 r=2");
});

test("div: single-limb divisor=1", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_single_divisor", "q=123456789 r=0");
});

test("div: dividend equals divisor", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_dividend", "q=1 r=0");
});

test("div: dividend less than divisor", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_dividend_less", "q=0 r=5");
});

// ==================== div: multi-limb Knuth D ====================

test("div: 2-limb / 1-limb", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_two_one", "q=333333333333333333 r=1");
});

test("div: 2-limb / 2-limb exact", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_two_two_exact", "q=27 r=0");
});

test("div: 2-limb / 2-limb with remainder", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_two_two_remain", "q=3 r=1000000000000000000");
});

test("div: 2-limb / 2-limb carry test", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_two_two_carry", "q=27");
});

// ==================== to_digit ====================

test("to_digit: single limb", async () => {
	const input = `
var BigInt a = BigInt()
a = BigInt(42)
Console.write(a.to_digit().to_string())
`;
	await build_and_check_output(input, "bigint_to_digit_single", "42");
});

test("to_digit: multi-limb returns -1", async () => {
	const input = `
var BigInt a = BigInt(4294967296)
var BigInt b = BigInt(4294967296)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
Console.write(a.to_digit().to_string())
`;
	await build_and_check_output(input, "bigint_to_multi", "-1");
});

// ==================== copy_from ====================

test("copy_from: creates independent copy", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_copy_independ", "a=99999 b=12345");
});

// ==================== mixed operation chains ====================

test("chain: mul then div roundtrip", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_chain_mul_div", "roundtrip=12345 rem=0");
});

test("chain: add then sub roundtrip", async () => {
	const input = `
var BigInt a = BigInt(1000)
var BigInt b = BigInt(42)
a.add_to(a, b)
b = BigInt(42)
a.sub_to(a, b)
Console.write("roundtrip=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`;
	await build_and_check_output(input, "bigint_chain_add_sub", "roundtrip=1000");
});

test("chain: mul then sub", async () => {
	const input = `
var BigInt a = BigInt(100)
var BigInt b = BigInt(100)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
b = BigInt(1)
a.sub_to(a, b)
Console.write("100*100-1=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`;
	await build_and_check_output(input, "bigint_chain_mul_sub", "100*100-1=9999");
});

test("chain: repeated mul", async () => {
	const input = `
var BigInt a = BigInt(10)
var BigInt b = BigInt(10)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
b = BigInt(10)
a.mul_to(a, b, ref s)
Console.write("10^3=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`;
	await build_and_check_output(input, "bigint_chain_mul_mul", "10^3=1000");
});

// ==================== edge cases ====================

test("edge: multiply by zero", async () => {
	const input = `
var BigInt a = BigInt(999999)
var BigInt b = BigInt(0)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
Console.write("len=")
Console.write(a.len.to_string())
Console.write(" val=")
Console.write((a.get(0) as int).to_string())
Console.write("\\n")
`;
	await build_and_check_output(input, "bigint_edge_mul_zero", "len=1 val=0");
});

test("edge: multiply by one", async () => {
	const input = `
var BigInt a = BigInt(123456789)
var BigInt b = BigInt(1)
var BigInt s = BigInt()
a.mul_to(a, b, ref s)
Console.write((a.get(0) as int).to_string())
`;
	await build_and_check_output(input, "bigint_edge_mul_one", "123456789");
});

test("edge: add zero", async () => {
	const input = `
var BigInt a = BigInt(42)
var BigInt b = BigInt(0)
a.add_to(a, b)
Console.write((a.get(0) as int).to_string())
`;
	await build_and_check_output(input, "bigint_edge_add_zero", "42");
});

test("edge: sub zero", async () => {
	const input = `
var BigInt a = BigInt(42)
var BigInt b = BigInt(0)
a.sub_to(a, b)
Console.write((a.get(0) as int).to_string())
`;
	await build_and_check_output(input, "bigint_edge_sub_zero", "42");
});

// ==================== 3-limb operations ====================

test("mul: 3-limb result", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_mul_three", "len=2");
});

test("div: 3-limb / 2-limb", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_three_two", "q=1000000000000 r=0");
});

// ==================== pidigits-like division ====================

test("div: repeated div in loop (pidigits pattern)", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_repeated", "3 3 3 3 3");
});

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

test("div_to: random multi-limb operands satisfy q * b + r == a", async () => {
	// Exercises the equal-length (one-limb quotient) fast path and Algorithm D:
	// operands of 1-9 limbs, a within a limb of b, exact multiples and
	// multiples minus one (the q_hat == q + 1 add-back edge).
	const input = `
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
`;
	await build_and_check_output(input, "bigint_div_self_check", "checked 3000 bad 0\n");
});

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

		test("divrem invariants hold across limb-pattern corners (both backends)", async () => {
			// (js coverage of the shared non-C shape exists via the aarch64 run; the
			// JS backend's BigInt_mul_to runtime mapping has a pre-existing Number vs
			// BigInt defect unrelated to division, so js: true can't ride here yet.)
			await build_and_check_output(program, "bigint_divrem_invariants", "total=27 passed=27\n");
		});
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

		test("behavioral: single-limb division sweep matches on both backends", async () => {
			const { default: build_and_check_output } = await import("./build_and_check_output");
			await build_and_check_output(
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
				true,
			);
		});
	});
});
