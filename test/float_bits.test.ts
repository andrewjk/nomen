import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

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
