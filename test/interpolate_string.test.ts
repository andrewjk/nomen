import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("interpolate_string");

// BUILD
describe("interpolate string build", () => {
	batch.test(
		"basic interpolation",
		`
const x = 5
Console.write("\\{x} is the value")
`,
		"interpolate_basic",
		"5 is the value",
	);

	batch.test(
		"multiple interpolations",
		`
const x = 5
const y = 10
Console.write("\\{x} + \\{y} = \\{x + y}")
`,
		"interpolate_multiple",
		"5 + 10 = 15",
	);

	batch.test(
		"interpolation with expression",
		`
const x = 5
Console.write("\\{x * 2} is double")
`,
		"interpolate_expression",
		"10 is double",
	);

	batch.test(
		"interpolation with float literal expression",
		`
var f = 1.5
Console.write("\\{f * 2.0}\\n")
`,
		"interpolate_float_literal",
		"3.0\n",
	);

	batch.test(
		"interpolation with string variable",
		`
const name = "world"
Console.write("Hello \\{name}!")
`,
		"interpolate_string",
		"Hello world!",
	);

	batch.test(
		"interpolation with negative number",
		`
const x = -5
Console.write("Value: \\{x}")
`,
		"interpolate_negative",
		"Value: -5",
	);

	batch.test(
		"interpolation with zero",
		`
const x = 0
Console.write("Zero: \\{x}")
`,
		"interpolate_zero",
		"Zero: 0",
	);

	batch.test(
		"interpolation in loop",
		`
var i = 0
while i < 3 {
  Console.write("\\{i} ")
  i = i + 1
}
Console.write("\\n")
`,
		"interpolate_loop",
		"0 1 2 \n",
	);

	batch.test(
		"interpolation with function call",
		`
func get_value = (out int) {
  return 42
}

Console.write("Value: \\{get_value()}")
`,
		"interpolate_function",
		"Value: 42",
	);

	batch.test(
		"interpolation with boolean",
		`
const flag = true
Console.write("Flag: \\{flag}")
`,
		"interpolate_bool",
		"Flag: true",
	);

	batch.test(
		"interpolation with large number",
		`
const big = 123456789
Console.write("Big: \\{big}")
`,
		"interpolate_large",
		"Big: 123456789",
	);

	batch.test(
		"interpolation with array",
		`
const arr = Array(1, 2, 3)
Console.write("\\{arr}")
`,
		"interpolate_with_array",
		"123",
	);
});

// ERRORS
describe("interpolate string errors", () => {
	test("undefined variable in interpolation", () => {
		const input = `
Console.write("\\{undefined_var}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Unknown value: undefined_var"))).toBe(
			true,
		);
	});

	test("invalid expression in interpolation", () => {
		const input = `
Console.write("\\{x +}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Unknown value: x"))).toBe(true);
	});

	test("nested interpolation", () => {
		const input = `
const x = 5
Console.write("\\{\\{x}}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Unknown value: \\"))).toBe(true);
	});

	test("empty interpolation", () => {
		const input = `
Console.write("\\{}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Unknown value: }"))).toBe(true);
	});

	test("unclosed interpolation brace", () => {
		const input = `
Console.write("\\{x")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("interpolation with type mismatch", () => {
		const input = `
struct Point {
  x: int
  y: int
}

const p = Point { x: 1, y: 2 }
Console.write("\\{p}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("interpolation with division by zero", () => {
		const input = `
const x = 1
Console.write("\\{x / 0}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Parameter constraint not satisfied: divisor");
	});
});

describe("interp_method_ref", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	test("interpolating a method reference is a compile error", () => {
		const input = `import System
mv struct Counter {
  var int n = 0
  func count = (self, out int) { return self.n }
}
pub func main = () {
  const c = Counter()
  const sb = StringBuilder()
  Console.write("\\{c.count} \\{sb.length}")
}
`;
		const parsed = parse(input, system);
		const message = "A function value has no string form — call it with '()' to use its result";
		expect(parsed.errors.map((e) => [e.message, e.line])).toEqual([
			[message, 9],
			[message, 9],
		]);
	});

	test("calling the method inside the interpolation still works", () => {
		const input = `import System
pub func main = () {
  const sb = StringBuilder()
  Console.write("\\{sb.length()}")
}
`;
		expect(parse(input, system).errors).toEqual([]);
	});
});
