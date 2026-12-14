import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import test_error from "./test_error";

const batch = output_batch("function_call");

// BUILD
describe("function call build", () => {
	batch.test(
		"function with string params",
		`
func greet = (string name, string title) {
  Console.write("\\{title} \\{name}")
}
greet("Andrew", "Manager")
`,
		"func_call_string_params",
		"Manager Andrew",
	);

	batch.test(
		"function call with return value",
		`
func add = (int a, int b, out int) => a + b
const x = add(1, 2)
Console.write("\\{x}")
`,
		"func_call_return_value",
		"3",
	);

	batch.test(
		"function call with default param",
		`
func greet = (string name, string greeting = "Hello") {
  Console.write("\\{greeting} \\{name}")
}
greet("Andrew")
`,
		"func_call_default_param",
		"Hello Andrew",
	);

	batch.test(
		"function call with all default params provided",
		`
func greet = (string name, string greeting = "Hello") {
  Console.write("\\{greeting} \\{name}")
}
greet("Andrew", "Hi")
`,
		"func_call_override_default",
		"Hi Andrew",
	);

	batch.test(
		"chained function calls",
		`
func double = (int x, out int) => x * 2
func triple = (int x, out int) => x * 3
Console.write("\\{triple(double(2))}")
`,
		"func_call_chained",
		"12",
	);

	batch.test(
		"function call in expression",
		`
func get_val = (out int) => 10
Console.write("\\{get_val() + 5}")
`,
		"func_call_in_expr",
		"15",
	);

	batch.test(
		"function call with int params",
		`
func multiply = (int a, int b, out int) => a * b
Console.write("\\{multiply(4, 7)}")
`,
		"func_call_int_params",
		"28",
	);

	batch.test(
		"function call with function params",
		`
func multiply = (int a, out int) => a * 5
func apply_func_to_num = (int num, func (int, out int) f, out int) => f(num)
Console.write("\\{apply_func_to_num(4, multiply)}")
`,
		"func_call_func_param",
		"20",
	);
});

// ERRORS
describe("function call errors", () => {
	test("function not found", () => {
		const input = `
greet()
`;
		const expected = [test_error(input, "Function not found: greet", 2, 1)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("too many parameters", () => {
		const input = `
func greet = (int first, int second) {}
greet(1, 2, 3)
`;
		const expected = [test_error(input, "Too many parameters for function: greet", 3, 1)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("parameters missing", () => {
		const input = `
func greet = (int first, int second) {}
greet(1)
`;
		const expected = [test_error(input, "Parameters missing for function: greet", 3, 1)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("param type mismatch", () => {
		const input = `
func greet = (int age) {}
greet("andrew")
`;
		const expected = Array(
			test_error(input, "Type mismatch in param: string (expected int)", 3, 7),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("param type mismatch -- unknown value", () => {
		const input = `
func greet = (int age) {}
greet(z0)
`;
		const expected = [test_error(input, "Unknown value: z0", 3, 7)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});
