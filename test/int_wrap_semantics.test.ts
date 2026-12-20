import { exec } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { C_SEMANTICS_FLAGS_STR } from "../src/c_flags";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";
import { postprocess_macos } from "./postprocess";

const execPromise = util.promisify(exec);

// SPEC "Integer Overflow": integer arithmetic wraps (two's complement) on
// every backend. The C backend used to emit plain signed arithmetic — UB on
// overflow, so -O3 printed garbage — and signed MIN / -1 (UB in C even with
// -fwrapv) folded to nonsense. The aarch64 backend picked udiv/lsr/unsigned
// compares whenever EITHER operand was unsigned, so `int32 -100 / uint16 7`
// was 613566742 there and -14 on C. These pin both backends to one answer.

// Runtime operands (function parameters) so nothing folds at compile time.
const WRAP_PROGRAM = `
func lcg = (int seed, int n, out int) {
	var x = seed
	for i of 0..n {
		x = x * 6364136223846793005 + 1442695040888963407
	}
	return x
}
func add64 = (int a, int b, out int) {
	return a + b
}
func neg64 = (int a, out int) {
	return -a
}
func mul32 = (int32 a, int32 b, out int32) {
	return a * b
}
func add32 = (int32 a, int32 b, out int32) {
	return a + b
}
func add8 = (int8 a, int8 b, out bool) {
	return a + b > 0
}
func neg8 = (int8 a, out int8) {
	return -a
}
func add_u8 = (uint8 a, uint8 b, out bool) {
	return a + b < 100
}
func mul16 = (int16 a, int16 b, out int16) {
	return a * b
}
Console.write_line("lcg \\{lcg(1, 10)}")
const max = 9223372036854775807
Console.write_line("add64 \\{add64(max, 1)}")
Console.write_line("neg64 \\{neg64(add64(max, 1))}")
Console.write_line("mul32 \\{mul32(100000, 100000)}")
Console.write_line("add32 \\{add32(2147483647, 1)}")
Console.write_line("add8 \\{add8(100, 100)}")
Console.write_line("neg8 \\{neg8(-128)}")
Console.write_line("add_u8 \\{add_u8(200, 100)}")
Console.write_line("mul16 \\{mul16(300, 300)}")
`;

const WRAP_EXPECTED = `lcg 3660572683296592931
add64 -9223372036854775808
neg64 -9223372036854775808
mul32 1410065408
add32 -2147483648
add8 false
neg8 -128
add_u8 true
mul16 24464
`;

// MIN / -1 wraps to MIN and MIN % -1 is 0, at every width — including when
// the quotient feeds a comparison before any store narrows it.
const DIV_PROGRAM = `
func div64 = (int a, int b, out int) {
	if b == 0 {
		return 0
	}
	return a / b
}
func mod64 = (int a, int b, out int) {
	if b == 0 {
		return 0
	}
	return a % b
}
func div32 = (int32 a, int32 b, out int32) {
	if b == 0 {
		return 0
	}
	return a / b
}
func mod32 = (int32 a, int32 b, out int32) {
	if b == 0 {
		return 0
	}
	return a % b
}
func neg_quot32 = (int32 a, int32 b, out bool) {
	if b == 0 {
		return false
	}
	return a / b < 0
}
func div16 = (int16 a, int16 b, out int16) {
	if b == 0 {
		return 0
	}
	return a / b
}
func div8 = (int8 a, int8 b, out int8) {
	if b == 0 {
		return 0
	}
	return a / b
}
func neg_quot8 = (int8 a, int8 b, out bool) {
	if b == 0 {
		return false
	}
	return a / b < 0
}
const min64 = -9223372036854775807 - 1
var int32 min32 = -2147483647
min32 -= 1
Console.write_line("div64 \\{div64(min64, -1)}")
Console.write_line("mod64 \\{mod64(min64, -1)}")
Console.write_line("div64b \\{div64(-7, 2)} \\{mod64(-7, 2)} \\{div64(7, -2)} \\{mod64(7, -2)}")
Console.write_line("div32 \\{div32(min32, -1)}")
Console.write_line("mod32 \\{mod32(min32, -1)}")
Console.write_line("neg_quot32 \\{neg_quot32(min32, -1)}")
Console.write_line("div16 \\{div16(-32768, -1)}")
Console.write_line("div8 \\{div8(-128, -1)} \\{div8(-100, 7)}")
Console.write_line("neg_quot8 \\{neg_quot8(-128, -1)}")
`;

const DIV_EXPECTED = `div64 -9223372036854775808
mod64 0
div64b -3 -1 -3 1
div32 -2147483648
mod32 0
neg_quot32 true
div16 -32768
div8 -128 -14
neg_quot8 true
`;

// Mixed signedness follows C's usual arithmetic conversions: an unsigned
// operand of <= 16 bits (or a uint32 against a 64-bit signed one) converts
// to the signed type, so `/`, `%` and ordering compares are signed; `>>`
// depends only on the shifted value.
const MIXED_PROGRAM = `
func div_i32_u16 = (int32 a, uint16 b, out int32) {
	if b == 0 {
		return 0
	}
	return a / b
}
func mod_i32_u16 = (int32 a, uint16 b, out int32) {
	if b == 0 {
		return 0
	}
	return a % b
}
func div_i64_u32 = (int64 a, uint32 b, out int64) {
	if b == 0 {
		return 0
	}
	return a / b
}
func div_int_u32 = (int a, uint32 b, out int) {
	if b == 0 {
		return 0
	}
	return a / b
}
func lt_int_u32 = (int a, uint32 b, out bool) {
	return a < b
}
func lt_i32_u16 = (int32 a, uint16 b, out bool) {
	return a < b
}
func lt_i64_u32 = (int64 a, uint32 b, out bool) {
	return a < b
}
func shr_i32_u8 = (int32 a, uint8 s, out int32) {
	return a >> s
}
func div_u32_lit = (uint32 a, out uint32) {
	return a / 10
}
Console.write_line("div_i32_u16 \\{div_i32_u16(-100, 7)}")
Console.write_line("mod_i32_u16 \\{mod_i32_u16(-100, 7)}")
Console.write_line("div_i64_u32 \\{div_i64_u32(-100, 7)}")
Console.write_line("div_int_u32 \\{div_int_u32(-100, 7)} \\{div_int_u32(-100, 4000000000)}")
Console.write_line("lt_int_u32 \\{lt_int_u32(-1, 5)} \\{lt_int_u32(5000000000, 4000000000)}")
Console.write_line("lt_i32_u16 \\{lt_i32_u16(-1, 5)} \\{lt_i32_u16(70000, 5)}")
Console.write_line("lt_i64_u32 \\{lt_i64_u32(-1, 5)}")
Console.write_line("shr_i32_u8 \\{shr_i32_u8(-64, 2)}")
Console.write_line("div_u32_lit \\{div_u32_lit(4000000000)}")
`;

const MIXED_EXPECTED = `div_i32_u16 -14
mod_i32_u16 -2
div_i64_u32 -14
div_int_u32 -14 0
lt_int_u32 true false
lt_i32_u16 true false
lt_i64_u32 true
shr_i32_u8 -16
div_u32_lit 400000000
`;

// Shift counts are taken modulo the shifted value's width (SPEC "Integer
// Overflow"): `int32 << 33` shifts by 1, `uint8 << 9` by 1. C leaves a shift
// by the width or more undefined, so the C backend masks the count too.
const SHIFT_PROGRAM = `
func shl = (int x, int n, out int) {
	return x << n
}
func shr = (int x, int n, out int) {
	return x >> n
}
func shr_u = (uint64 x, int n, out uint64) {
	return x >> n
}
func shl32 = (int32 x, int32 n, out int32) {
	return x << n
}
func shr32 = (int32 x, int32 n, out int32) {
	return x >> n
}
func shr_u32 = (uint32 x, uint32 n, out uint32) {
	return x >> n
}
func shl_u8 = (uint8 x, uint8 n, out uint8) {
	return x << n
}
func shr_i8 = (int8 x, int8 n, out int8) {
	return x >> n
}
func shl_lit = (int x, out int) {
	return x << 70
}
func shr32_lit = (int32 x, out int32) {
	return x >> 40
}
Console.write_line("shl \\{shl(1, 70)} \\{shl(1, 64)} \\{shl(1, -1)} \\{shl(3, 2)}")
Console.write_line("shr \\{shr(-256, 68)} \\{shr(-256, 64)} \\{shr(1024, -54)}")
Console.write_line("shr_u \\{shr_u(1024, 68)} \\{shr_u(0xFFFFFFFFFFFFFFFF, 127)}")
Console.write_line("shl32 \\{shl32(1, 40)} \\{shl32(1, 31)} \\{shl32(3, 64)} \\{shl32(-1, 33)}")
Console.write_line("shr32 \\{shr32(-256, 40)} \\{shr32(256, 40)} \\{shr32(-256, 66)}")
Console.write_line("shr_u32 \\{shr_u32(4000000000, 33)} \\{shr_u32(4000000000, 65)}")
Console.write_line("shl_u8 \\{shl_u8(200, 9)} \\{shl_u8(3, 66)} \\{shl_u8(1, 200)}")
Console.write_line("shr_i8 \\{shr_i8(-128, 100)} \\{shr_i8(-128, -63)}")
Console.write_line("lit \\{shl_lit(1)} \\{shr32_lit(-256)}")
`;

const SHIFT_EXPECTED = `shl 64 1 -9223372036854775808 12
shr -16 -256 1
shr_u 64 1
shl32 256 -2147483648 3 -2
shr32 -1 1 -64
shr_u32 2000000000 2000000000
shl_u8 144 12 1
shr_i8 -8 -64
lit 64 -1
`;

describe("integer wrap semantics agree across backends", () => {
	test("overflowing arithmetic wraps", async () => {
		await build_and_check_output(WRAP_PROGRAM, "int_wrap_arith", WRAP_EXPECTED);
	});

	test("signed MIN / -1 wraps and MIN % -1 is 0", async () => {
		await build_and_check_output(DIV_PROGRAM, "int_wrap_div", DIV_EXPECTED);
	});

	test("mixed-signedness operands", async () => {
		await build_and_check_output(MIXED_PROGRAM, "int_wrap_mixed", MIXED_EXPECTED);
	});

	test("shift counts are taken modulo the operand width", async () => {
		await build_and_check_output(SHIFT_PROGRAM, "int_wrap_shift", SHIFT_EXPECTED, false, {
			js: true,
		});
	});

	test("constants fold exactly into uint64's upper half", async () => {
		await build_and_check_output(
			`const uint64 a = 1 << 63
const uint64 b = (1 << 63) | 1
const int c = 1 << 63
const uint64 e = (1 << 63) + (1 << 62)
const uint64 f = ((1 << 63) | 0xFF) ^ 0x0F
const int g = -(1 << 62) * 2
var uint32 h = 1
h = h << 33
var uint8 k = 3
k = k << 9
Console.write_line("\\{a} \\{b} \\{c} \\{e} \\{f} \\{g} \\{h} \\{k}")
`,
			"int_wrap_const_fold",
			"9223372036854775808 9223372036854775809 -9223372036854775808 13835058055282163712 9223372036854776048 -9223372036854775808 2 6\n",
			false,
			{ js: true },
		);
	});

	test("C masks a shift count it can't prove in range", () => {
		const parsed = parse_with_imports(
			`func f = (int x, int n, out int) {\n\treturn (x << n) + (x >> 3)\n}\nConsole.write("\\{f(1, 2)}")`,
			{ arch: "c" },
		);
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "c" }).code;
		expect(code).toContain("(x << ((n) & 63))");
		expect(code).toContain("(x >> 3L)");
	});

	test("int8 lowers to signed char on the C backend", () => {
		const parsed = parse_with_imports(`var int8 x = -1\nConsole.write("\\{x}")`, { arch: "c" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.code).toMatch(/signed char x\b/);
	});
});

/**
 * Release builds: the observed failure was -O3 only (clang exploiting
 * signed-overflow UB), which the debug-mode harness above can't see. Build
 * a single TU per backend the way `nomen build --release` does — C at -O3
 * with the generated-C semantics flags, aarch64 with its passes on.
 */
async function run_release(name: string, input: string, arch: "c" | "aarch64"): Promise<string> {
	const parsed = parse_with_imports(input, { arch });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch, optimize: true });
	expect(result.errors ?? []).toEqual([]);
	const folder = path.resolve(".", "test", "out", arch, name);
	fs.mkdirSync(folder, { recursive: true });
	const comp_ext = process.platform === "darwin" ? ".m" : ".c";
	const code_ext = arch === "aarch64" ? ".s" : comp_ext;
	const codefile = path.join(folder, `main${code_ext}`);
	fs.writeFileSync(codefile, postprocess_macos(result.code, false, arch));
	if (result.headers) fs.writeFileSync(path.join(folder, "main.h"), result.headers);
	let link_inputs = codefile;
	if (result.companion) {
		const companionfile = path.join(folder, `main_companion${comp_ext}`);
		fs.writeFileSync(companionfile, result.companion);
		link_inputs += ` ${companionfile}`;
	}
	const outfile = path.join(folder, "main.out");
	await execPromise(`clang${C_SEMANTICS_FLAGS_STR} -O3 -o ${outfile} ${link_inputs}`, {
		maxBuffer: 10 * 1024 * 1024,
	});
	const { stdout } = await execPromise(outfile, { cwd: folder });
	fs.writeFileSync(path.join(folder, "output.txt"), stdout);
	return stdout;
}

describe("integer wrap semantics in release builds", () => {
	for (const arch of ["c", "aarch64"] as const) {
		test(`wrapping and MIN / -1 at -O3 (${arch})`, async () => {
			const out = await run_release(
				"int_wrap_release",
				WRAP_PROGRAM + DIV_PROGRAM + SHIFT_PROGRAM,
				arch,
			);
			expect(out).toBe(WRAP_EXPECTED + DIV_EXPECTED + SHIFT_EXPECTED);
		});
	}
});

// Runtime operands (through `f`), inlined into main at -O3.
const NARROW_PROGRAM = `
func literals = (uint32 a, int32 b) {
	Console.write_line("\\{(a * 31) >> 19} \\{(a - 1) >> 4} \\{(b * 3) >> 16} \\{((a & 0xffffffff) << 14) >> 22}")
}
func reassigned = (int32 a, int32 c0, out int32) {
	var c = c0
	c = (a * 3) + c
	return c * 3
}
func times_65537 = (uint32 a, uint32 b, uint32 c, out uint32) {
	const t = ((c * 65537) ^ (b & 0xffffffff)) + (a << 21)
	return c ^ t
}
func rotates = (uint32 a, uint64 b, uint32 n, out uint32) {
	const r = (a << 7) | (a >> 25)
	const s = (b << 40) ^ (b >> 24)
	const not_rotate = (a << 7) | (a >> 24)
	return r + (s as uint32) + not_rotate + n
}
literals(0xffffffff, 1073741824)
literals(0, 2147483647)
Console.write_line("\\{reassigned(1, 41)} \\{times_65537(1, 1, 4294967295)}")
Console.write_line("\\{rotates(0x80000001, 0x123456789abcdef, 5)}")
`;
const r32 = (a: number, n: number): number => ((a << n) | (a >>> (32 - n))) >>> 0;
const rotated = (() => {
	const a = 0x80000001;
	const b = 0x123456789abcdefn;
	const s = BigInt.asUintN(64, b << 40n) ^ (b >> 24n);
	const not_rotate = ((a << 7) | (a >>> 24)) >>> 0;
	return (r32(a, 7) + Number(s & 0xffffffffn) + not_rotate + 5) % 2 ** 32;
})();
const NARROW_EXPECTED = `8191 268435455 -16384 1023
0 268435455 32767 0
132 4292935681
${rotated}
`;

// Three ways 32-bit arithmetic went wrong:
// - C: a literal operand is a 64-bit `long` there, so `a * 31` kept the bits
//   above 32 and `>>` shifted them back in.
// - aarch64: a store read only by `ldrsw` (an int32 local) was dropped as
//   dead, and a constant known for `x0` outlived a write to `w0`, so a
//   multiply by another register became a shift.
describe("32-bit arithmetic with literals and reassigned locals", () => {
	for (const arch of ["c", "aarch64"] as const) {
		test(`wraps before a right shift (${arch})`, async () => {
			expect(await run_release("int_wrap_narrow", NARROW_PROGRAM, arch)).toBe(NARROW_EXPECTED);
		});
	}
});
