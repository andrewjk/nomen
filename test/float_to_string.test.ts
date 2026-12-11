import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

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
	const lines = cases.map(([bits]) => `\tConsole.write_line(float.from_bits(${bits}).to_string())`);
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
