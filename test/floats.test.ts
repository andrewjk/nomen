// Floats: bit casts, switch cases, and to_string.

import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";

describe("float_bits", () => {
	// to_bits / from_bits: a float's IEEE 754 bit pattern and back (binary64 for
	// float/float64, binary32 for float32), e.g. for protobuf doubles.
	describe("float bit casts", () => {
		test("to_bits and from_bits round-trip on every float type", async () => {
			const input = `import System

pub func main = () {
	const one = 1.0
	Console.write_line("\\{one.to_bits()} \\{(-2.5).to_bits()} \\{float.from_bits(4607182418800017408)} \\{float.from_bits((0.1).to_bits())}")
	var x = 3.75
	const b = x.to_bits()
	Console.write_line("\\{b} \\{float.from_bits(b) == x} \\{float.from_bits(b) * 2.0}")
	const f = 1.0 as float32
	const back = float32.from_bits(1069547520)
	Console.write_line("\\{f.to_bits()} \\{back} \\{back * (2.0 as float32)} \\{(-0.15625 as float32).to_bits()}")
	const d = 2.0 as float64
	Console.write_line("\\{d.to_bits()} \\{float64.from_bits(d.to_bits())} \\{float.from_bits(9218868437227405312)}")
}
`;
			await build_and_check_output(
				input,
				"float_bits",
				"4607182418800017408 13836183955189006336 1.0 0.1\n4615626668101337088 true 7.5\n1065353216 1.5 3.0 3189768192\n4611686018427387904 2.0 inf\n",
				true,
				{ audit: true, js: true },
			);
		});

		test("float.parse reads decimal text like strtod", async () => {
			const input = `import System

func half = (string text, out float) {
	return float.parse(text) / 2.0
}

pub func main = () {
	Console.write_line("\\{float.parse("1.5")} \\{float.parse("-0.25")} \\{float.parse("  42")} \\{float.parse("1e3")} \\{float.parse("2.5E-2")}")
	Console.write_line("\\{float.parse("3.14abc")} \\{float.parse("abc")} \\{float.parse("")} \\{float.parse("-inf")} \\{float.parse("nan")}")
	const x = 1.0 / 3.0
	Console.write_line("\\{float.parse(x.to_string()) == x} \\{half("7")} \\{float64.parse("0.1")}")
}
`;
			await build_and_check_output(
				input,
				"float_parse",
				"1.5 -0.25 42.0 1000.0 0.025\n3.14 0.0 0.0 -inf nan\ntrue 3.5 0.1\n",
				true,
				{ audit: true, js: true },
			);
		});
	});
});

describe("float_switch_case", () => {
	// Float comparisons as `switch` case conditions. A case condition is built
	// as a value (a float `<` materializes as `cset x0, mi`) and tested with
	// `cmp x0, #0; beq`. The aarch64 peephole fused that triple into `b.ne`,
	// because its inverse-condition table had no `mi`, so every `x < y` case
	// took the wrong arm. The method variant covers the same pass on struct
	// method bodies.

	const program = `import System

func classify = (float x, out int) {
	switch {
		case x < 0.5 {
			return 1
		}
		case x <= 1.5 {
			return 2
		}
		case x > 4.5 {
			return 4
		}
		case x >= 2.5 {
			return 3
		}
		case _ {
			return 0
		}
	}
}

struct Bands {
	var float low

	func band = (self, float x, out int) {
		switch {
			case x < self.low {
				return 1
			}
			case x != 2.0 {
				return 2
			}
			case _ {
				return 3
			}
		}
	}
}

pub func main = () {
	Console.write("\\{classify(0.25)} \\{classify(0.5)} \\{classify(1.5)} \\{classify(2.0)}")
	Console.write(" \\{classify(2.5)} \\{classify(4.5)} \\{classify(5.0)}")
	const b = Bands(0.5)
	Console.write_line(" \\{b.band(0.25)} \\{b.band(0.5)} \\{b.band(2.0)}")
}
`;

	test("float comparisons in switch cases", async () => {
		await build_and_check_output(program, "float_switch_case", "1 2 2 0 3 3 4 1 2 3\n", true, {
			js: true,
			audit: true,
		});
	});
});

describe("float_to_string", () => {
	// float.to_string renders the shortest decimal that reads back as exactly the
	// value (a Schubfach port in core/System/float.nm). Expected strings are
	// JavaScript's shortest round-trip digits in the same layout, covering the
	// exponent-form boundaries (1e-05 / 0.0001, 1e+16), subnormals (including the
	// widened search that gives 5e-324), the largest double, integers around
	// 2^53, and a power of two whose shortest form is 16 digits (the old trial
	// loop printed 17).
	const cases: [string, string][] = [
		["0x0", "0.0"],
		["0x8000000000000000", "-0.0"],
		["0x7ff0000000000000", "inf"],
		["0xfff0000000000000", "-inf"],
		["0x7ff8000000000000", "nan"],
		["0x3fb999999999999a", "0.1"],
		["0x3fd5555555555555", "0.3333333333333333"],
		["0x3ee4f8b588e368f1", "1e-05"],
		["0x3f1a36e2eb1c432d", "0.0001"],
		["0x430c6bf526340000", "1000000000000000.0"],
		["0x4341c37937e08000", "1e+16"],
		["0x4341c37937e07fff", "9999999999999998.0"],
		["0x444b1ae4d6e2ef50", "1e+21"],
		["0x44b52d02c7e14af6", "1e+23"],
		["0x1", "5e-324"],
		["0x2", "1e-323"],
		["0x10000000000000", "2.2250738585072014e-308"],
		["0x7fefffffffffffff", "1.7976931348623157e+308"],
		["0x4340000000000000", "9007199254740992.0"],
		["0x4340000000000001", "9007199254740994.0"],
		["0x60000000000000", "7.120236347223045e-307"],
		["0xc028800000000000", "-12.25"],
		["0x41b1de784a000000", "299792458.0"],
		["0x40fe240c9fbe76c9", "123456.789"],
	];

	test("float to_string gives the shortest round-trip decimal", async () => {
		const lines = cases.map(
			([bits]) => `\tConsole.write_line(float.from_bits(${bits}).to_string())`,
		);
		const input = `import System

pub func main = () {
${lines.join("\n")}
	var sb = StringBuilder()
	sb.append(0.1)
	sb.append_char(' ')
	sb.append(float.from_bits(0x1))
	Console.write_line(sb.to_string())
}
`;
		await build_and_check_output(
			input,
			"float_to_string_shortest",
			cases.map(([, text]) => text + "\n").join("") + "0.1 5e-324\n",
			true,
			{ audit: true, js: true },
		);
	});
});
