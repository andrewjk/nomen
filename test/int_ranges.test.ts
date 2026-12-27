import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("int_ranges");

const FUNCS = `
func lcg_sum = (int n, out int) {
	var seed = 42
	var total = 0
	for k of 0..n {
		seed = (seed * 1103515245 + 12345) % 2147483648
		total += (seed / 65536) % 4096 + k % 8
	}
	return total
}

func goes_negative = (int n, out int) {
	var x = 5
	var total = 0
	for k of 0..n {
		x = x - 3
		total = total * 3 + x % 4 + x / 8
	}
	return total
}

func compound_negative = (int n, out int) {
	var x = 2
	var total = 0
	while x > -40 {
		x -= 7
		total = total * 5 + x % 8 + x / 16
	}
	return total + n
}

func wraps = (int n, out int) {
	var x = 1
	var total = 0
	for k of 0..n {
		x = x * 1000003 + 7
		total = total + x % 1024 + x / 4096 % 16
	}
	return total
}

func bump_down = (ref int v) {
	v = v - 100
}

func by_ref = (out int) {
	var x = 10
	bump_down(ref x)
	return x % 8 * 1000 + x / 4
}

func shadowed = (int n, out int) {
	var total = 0
	var x = 3
	if n > 0 {
		var y = -n
		total += y % 4
	}
	total += x % 4
	return total
}

func signed_items = (out int) {
	var total = 0
	for i of -9..5 {
		total = total * 3 + i % 4 + i / 2
	}
	return total
}
`;

/** One function's aarch64 text from a program made of FUNCS. */
function asm_of(name: string): string {
	const src = `import System\n${FUNCS}\npub func main = (Init init) {\n\tConsole.write_line("\\{lcg_sum(init.argc)} \\{goes_negative(init.argc)} \\{signed_items()}")\n}\n`;
	const parsed = parse_raw(src, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64", optimize: true }).code;
	const start = code.indexOf(`\n${name}:`);
	return code.slice(start, code.indexOf("\nret", start));
}

// A signed `/` or `%` by a positive constant takes the unsigned form when
// the dividend is known non-negative: an LCG's seed stays in [0, 2^31), and
// a range loop's item is at least its start (utils/int_ranges.ts).
describe("int ranges", () => {
	test("a non-negative dividend divides unsigned", () => {
		const f = asm_of("lcg_sum");
		expect(f).toMatch(/and x\d+, x\d+, #0x7fffffff/);
		expect(f).not.toMatch(/asr x\d+, x\d+, #63|csneg/);
	});

	test("a local that may go negative keeps the signed form", () => {
		expect(asm_of("goes_negative")).toMatch(/asr x\d+, x\d+, #63/);
		expect(asm_of("signed_items")).toMatch(/csneg x\d+, x\d+, x\d+, mi/);
	});

	batch.test(
		"values agree with signed division wherever a local can go",
		FUNCS +
			`
Console.write_line("\\{lcg_sum(1000)} \\{goes_negative(30)} \\{compound_negative(1)}")
Console.write_line("\\{wraps(5000)} \\{by_ref()}")
Console.write_line("\\{shadowed(7)} \\{signed_items()}")
`,
		"int_ranges_values",
		`2038363 103243731558748 -18716
48185 -2022
0 -11538787
`,
	);
});
