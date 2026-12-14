import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("int_literals");

// Hex (0x), octal (0o), and binary (0b) integer literals. These tests compile
// and run the program on BOTH the C and aarch64 backends, verifying the
// emitted code produces the correct runtime value.

describe("integer literal bases", () => {
	batch.test(
		"hex literal equals decimal value",
		`
const int hex = 0xFF
Console.write("\\{hex}")
`,
		"int_lit_hex_eq",
		"255",
	);

	batch.test(
		"octal literal equals decimal value",
		`
const int oct = 0o377
Console.write("\\{oct}")
`,
		"int_lit_oct_eq",
		"255",
	);

	batch.test(
		"binary literal equals decimal value",
		`
const int bin = 0b11111111
Console.write("\\{bin}")
`,
		"int_lit_bin_eq",
		"255",
	);

	batch.test(
		"all three bases print identically",
		`
const int a = 0xFF
const int b = 0o377
const int c = 0b11111111
Console.write("\\{a}\\{b}\\{c}")
`,
		"int_lit_all_eq",
		"255255255",
	);

	batch.test(
		"hex literal value prints",
		`
const int x = 0xCAFE
Console.write("\\{x}")
`,
		"int_lit_hex_value",
		"51966",
	);

	batch.test(
		"case-insensitive prefixes",
		`
const int a = 0Xff
const int b = 0O377
const int c = 0B1010
Console.write("\\{a}\\{b}\\{c}")
`,
		"int_lit_uppercase",
		"25525510",
	);

	batch.test(
		"underscore digit separators are ignored",
		`
const int grouped = 0xCAFE_F00D
Console.write("\\{grouped}")
`,
		"int_lit_hex_underscores",
		"3405705229",
	);

	batch.test(
		"decimal underscores",
		`
const int n = 1_000_000
Console.write("\\{n}")
`,
		"int_lit_decimal_underscores",
		"1000000",
	);

	// Int64 constant folding beyond 2^53 (FOLLOWUP.md): the aarch64 backend's
	// literal-op fold computed in JS doubles — which round beyond 2^53 AND
	// whose String() prints ~17 significant digits — so
	// `-9223372036854775807 - 1` folded to the out-of-range literal
	// `-9223372036854776000` and ran as 9223372036854775616. The fold now
	// runs on BigInt (the int_literal.ts route) and wraps like the machine.
	describe("int64 constant folding precision", () => {
		batch.test(
			"INT64_MIN spelled -max - 1 folds exactly",
			`
var int64 m = -9223372036854775807 - 1
Console.write("\\{m}")
`,
			"int64_fold_int64_min",
			"-9223372036854775808",
		);

		batch.test(
			"0 - big folds exactly (the constant operand used to fold first)",
			`
var int64 m = 0 - 9223372036854775807
Console.write("\\{m}")
`,
			"int64_fold_zero_minus_big",
			"-9223372036854775807",
		);

		batch.test(
			"the positive max folds exactly",
			`
var int64 m = 9223372036854775806 + 1
Console.write("\\{m}")
`,
			"int64_fold_int64_max",
			"9223372036854775807",
		);

		test("an overflowing product wraps like the machine's mul", async () => {
			// 3037000500^2 = 9223372037000250000 > 2^63 — the 64-bit register
			// wraps it to -9223372036709301616, and so must the fold.
			const input = `
var int64 m = 3037000500 * 3037000500
Console.write("\\{m}")
`;
			await build_and_check_output(input, "int64_fold_mul_wrap", "-9223372036709301616");
		});

		test("a shift beyond int32 width folds at 64-bit like lsl", async () => {
			// The old fold shifted in JS int32 (`1 << 62` → 1 << 30); the
			// machine's `lsl` is 64-bit.
			const input = `
var int64 s = 1 << 62
Console.write("\\{s}")
`;
			await build_and_check_output(input, "int64_fold_shift64", "4611686018427387904");
		});

		batch.test(
			"signed division truncates toward zero",
			`
var int64 q = -7 / 2
Console.write("\\{q}")
`,
			"int64_fold_div_trunc",
			"-3",
		);
	});

	batch.test(
		"type inference without annotation",
		`
const x = 0xFF
const y = 0o77
const z = 0b1010
Console.write("\\{x}\\{y}\\{z}")
`,
		"int_lit_inferred",
		"2556310",
	);

	batch.test(
		"coerce to uint8",
		`
const uint8 byte = 0xFF
Console.write("\\{byte}")
`,
		"int_lit_coerce_uint8",
		"255",
	);

	batch.test(
		"bitwise ops with hex literals",
		`
const int mask = 0xF0
const int value = 0x3C
const int result = (mask & value) | 0x01
Console.write("\\{result}")
`,
		"int_lit_bitwise",
		"49",
	);

	batch.test(
		"hex literal used in arithmetic",
		`
const int base = 0x10
const int result = base * 2 + 0xF
Console.write("\\{result}")
`,
		"int_lit_arith",
		"47",
	);

	batch.test(
		"large hex literal (max int32)",
		`
const int big = 0x7FFFFFFF
Console.write("\\{big}")
`,
		"int_lit_large",
		"2147483647",
	);

	batch.test(
		"int64 to_string with hex literal",
		`
const int64 big = 0x100000000
Console.write("\\{big}")
`,
		"int_lit_int64",
		"4294967296",
	);

	batch.test(
		"uint64 to_string with hex literal",
		`
const uint64 big = 0xFFFFFFFFFFFFFFFF
Console.write("\\{big}")
`,
		"int_lit_uint64",
		"18446744073709551615",
	);

	batch.test(
		"signed hex literal",
		`
const int neg = -0xFF
Console.write("\\{neg}")
`,
		"int_lit_signed_hex",
		"-255",
	);

	batch.test(
		"literals in arrays",
		`
const int[] codes = [0xFF, 0o377, 0b1010]
Console.write("\\{codes.at(0)}\\{codes.at(1)}\\{codes.at(2)}")
`,
		"int_lit_array",
		"25525510",
	);

	// Large literals (>16 bits) cannot be encoded as a aarch64 `mv` (movz)
	// immediate and must lower to a `ldr =imm` literal-pool load. They must also
	// be emitted in decimal — the assembler rejects `#0x..`/`#0o..`/`#0b..`.
	// Regression for the FNV-1a prime `0x01000193` failing to assemble on the
	// aarch64 backend (`mov x2, #0x01000193` → "expected compatible register or
	// logical immediate").

	batch.test(
		"large hex as arithmetic operand",
		`
const int h = 0x01000193 * 65536
Console.write("\\{h}")
`,
		"int_lit_large_hex_operand",
		"1099538038784",
	);

	batch.test(
		"large hex operand against a variable (FNV-1a shape)",
		`
func hash_step = (int h, out int) {
	return (h * 0x01000193) & 0xFFFFFFFF
}
Console.write("\\{hash_step(1)}")
`,
		"int_lit_large_hex_var_operand",
		"16777619",
	);

	batch.test(
		"large hex as array literal element",
		`
const int[] v = [0x01000193, 42]
Console.write("\\{v.at(0)}\\{v.at(1)}")
`,
		"int_lit_large_hex_array",
		"1677761942",
	);

	batch.test(
		"large binary and octal operands",
		`
const int b = 0b10000000000000000
const int o = 0o10
Console.write("\\{b * o}")
`,
		"int_lit_large_bin_oct_operand",
		"524288",
	);
});

// A based or grouped literal as a struct field default: the aarch64 ctor
// loaded it with `ldr x1, =` only when it was decimal digits, and otherwise
// took it for a constant's name (`adr x1, 0xd4d4d4`, an assembler error).
describe("integer literal field defaults", () => {
	test("hex, binary, octal and grouped defaults, with and without #init", async () => {
		const input = `
import System

struct Colors {
	var fg = 0xd4d4d4
	var mask = 0b1010
	var mode = 0o755
	var big = 1_000_000
}

mv struct Named {
	var bg = 0x1e1e1e
	mv name = ""

	pub func #init = (ref self {}, int add) {
		self.bg += add
	}
}

pub func main = () {
	const c = Colors()
	const n = Named(1)
	Console.write_line("\\{c.fg} \\{c.mask} \\{c.mode} \\{c.big} \\{n.bg}")
}
`;
		await build_and_check_output(
			input,
			"int_literal_field_defaults",
			"13948116 10 493 1000000 1973791\n",
			true,
			{ js: true },
		);
	});
});

describe("int_literal_left", () => {
	// An int literal on the LEFT of arithmetic or a comparison takes the sized
	// int type on the right, as a literal on the right already does (`3 * x`
	// with `x` an `int64` is `int64`, like `x * 3`).

	test("a left int literal adapts to a sized int", async () => {
		await build_and_check_output(
			`import System

pub func main = () {
	const x = 7 as int64
	const b = 200 as uint8
	const z = 3 * x
	const w = 3 + x
	const u = 3 - x
	const c = 3 < x
	const d = 255 - b
	Console.write_line("\\{z} \\{w} \\{u} \\{c} \\{d}")
}
`,
			"int_literal_left",
			"21 10 -4 true 55",
			true,
			{ audit: true, js: true },
		);
	});

	test("a left int literal is range-checked against the sized int", () => {
		const parsed = parse_with_imports(`const b = 200 as uint8
const d = 300 - b`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Type mismatch in operation: int (expected uint8)",
		]);
	});
});

describe("int_to_string", () => {
	// int.to_string, StringBuilder.append(int) and interpolation all render two
	// digits per step now. The edges: every digit-count boundary (9/10, 99/100,
	// …), single digits, zero, negatives and both int extremes.
	test("int to_string digit boundaries", async () => {
		const input = `import System

pub func main = () {
	var p = 1
	var k = 0
	while k < 19 {
		const lo = p - 1
		const hi = 0 - p
		var sb = StringBuilder()
		sb.append(lo)
		Console.write_line("\\{lo.to_string()} \\{p} \\{p + 1} \\{hi} \\{sb.to_string()}")
		p = p * 10
		k += 1
	}
	const big = 9223372036854775807
	const small = 0 - big - 1
	var sb = StringBuilder()
	sb.append(small)
	Console.write_line("\\{big} \\{small} \\{small.to_string()} \\{sb.to_string()} \\{0 - 7} \\{0 - 42}")
}
`;
		let expected = "";
		let p = 1n;
		for (let k = 0; k < 19; k++) {
			expected += `${p - 1n} ${p} ${p + 1n} ${-p} ${p - 1n}\n`;
			p *= 10n;
		}
		expected +=
			"9223372036854775807 -9223372036854775808 -9223372036854775808 -9223372036854775808 -7 -42\n";
		await build_and_check_output(input, "int_to_string_boundaries", expected, true, {
			audit: true,
		});
	});
});
