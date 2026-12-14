import { expect, describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("operations");

// BUILD
describe("operations build", () => {
	batch.test(
		"addition",
		`
const x = 5 + 3
Console.write("\\{x}")
`,
		"operations_addition",
		"8",
	);

	batch.test(
		"subtraction",
		`
const x = 10 - 3
Console.write("\\{x}")
`,
		"operations_subtraction",
		"7",
	);

	batch.test(
		"multiplication",
		`
const x = 4 * 3
Console.write("\\{x}")
`,
		"operations_multiplication",
		"12",
	);

	batch.test(
		"division",
		`
const x = 10 / 2
Console.write("\\{x}")
`,
		"operations_division",
		"5",
	);

	batch.test(
		"modulo",
		`
const x = 10 % 3
Console.write("\\{x}")
`,
		"operations_modulo",
		"1",
	);

	batch.test(
		"operator precedence",
		`
const x = 1 + 2 * 3
Console.write("\\{x}")
`,
		"operations_precedence",
		"7",
	);

	batch.test(
		"grouped precedence",
		`
const x = (1 + 2) * 3
Console.write("\\{x}")
`,
		"operations_grouped",
		"9",
	);

	batch.test(
		"negative numbers in operations",
		`
const x = -5 + 3
Console.write("\\{x}")
`,
		"operations_negative",
		"-2",
	);

	batch.test(
		"multiple operations in expression",
		`
const x = 2 + 3 * 4 - 5 / 5
Console.write("\\{x}")
`,
		"operations_multiple",
		"13",
	);

	batch.test(
		"operations with variables",
		`
const a = 5
const b = 3
const c = a + b
Console.write("\\{c}")
`,
		"operations_variables",
		"8",
	);

	batch.test(
		"operations in assignment",
		`
var x = 0
x = x + 1
Console.write("\\{x}")
`,
		"operations_assignment",
		"1",
	);

	batch.test(
		"compound addition",
		`
var x = 5
x += 3
Console.write("\\{x}")
`,
		"operations_compound_add",
		"8",
	);

	batch.test(
		"compound subtraction",
		`
var x = 10
x -= 3
Console.write("\\{x}")
`,
		"operations_compound_sub",
		"7",
	);

	batch.test(
		"compound multiplication",
		`
var x = 4
x *= 3
Console.write("\\{x}")
`,
		"operations_compound_mul",
		"12",
	);

	batch.test(
		"series of operations",
		`
const x = 1 + 2 - 3 + 4
Console.write("\\{x}")
`,
		"operations_series",
		"4",
	);

	batch.test(
		"operations in function call",
		`
func add = (int a, int b, out int) {
  return a + b
}

const result = add(5, 3)
Console.write("\\{result}")
`,
		"operations_function",
		"8",
	);

	batch.test(
		"operations with zero",
		`
const x = 5 + 0
Console.write("\\{x}")
`,
		"operations_zero",
		"5",
	);

	batch.test(
		"large number operations",
		`
const x = 1000000 + 2000000
Console.write("\\{x}")
`,
		"operations_large",
		"3000000",
	);
});

describe("unary minus on variables/expressions", () => {
	batch.test(
		"negate a variable",
		`
const int d = 7
const int k = -d
Console.write("\\{k}")
`,
		"unary_minus_variable",
		"-7",
	);

	batch.test(
		"negate in a comparison (k != -d)",
		`
const int d = 5
const int k = 3
var int result = 0
if k != -d {
	result = 1
}
Console.write("\\{result}")
`,
		"unary_minus_compare",
		"1",
	);

	batch.test(
		"subtraction of a negation (a - -d does not reassociate)",
		`
const int a = 10
const int d = 3
const int r = a - -d
Console.write("\\{r}")
`,
		"unary_minus_sub_neg",
		"13",
	);

	batch.test(
		"negation binds tighter than binary ops (a * -b)",
		`
const int a = 4
const int b = 5
const int r = a * -b
Console.write("\\{r}")
`,
		"unary_minus_mul",
		"-20",
	);

	batch.test(
		"negation of a grouped expression (-(a + b))",
		`
const int a = 2
const int b = 3
const int r = -(a + b)
Console.write("\\{r}")
`,
		"unary_minus_grouped",
		"-5",
	);

	batch.test(
		"negate a function call result",
		`
func five = (out int) {
	return 5
}
const int r = -five()
Console.write("\\{r}")
`,
		"unary_minus_call",
		"-5",
	);

	batch.test(
		"negate a field access",
		`
mv struct Pt {
	var int x
}
const Pt p = Pt(7)
const int r = -p.x
Console.write("\\{r}")
`,
		"unary_minus_field",
		"-7",
	);

	test("negating a non-numeric type is an error", () => {
		const input = `
mv struct Pt {
	var int x
}
const Pt p = Pt(1)
const Pt q = -p
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Cannot negate type"))).toBe(true);
	});
});

test("comparison with && (both true)", async () => {
	const input = `
const x = 5
var int result = 0
if x > 3 && x < 7 {
	result = 1
}
Console.write("\\{result}")
`;
	await build_and_check_output(input, "op_and_both_true", "1");
});

test("comparison with && (one false)", async () => {
	const input = `
const x = 10
var int result = 0
if x > 3 && x < 7 {
	result = 1
}
Console.write("\\{result}")
`;
	await build_and_check_output(input, "op_and_one_false", "0");
});

test("comparison with || (both false)", async () => {
	const input = `
const x = 2
var int result = 0
if x > 3 || x < 1 {
	result = 1
}
Console.write("\\{result}")
`;
	await build_and_check_output(input, "op_or_both_false", "0");
});

test("comparison with || (one true)", async () => {
	const input = `
const x = 10
var int result = 0
if x > 3 || x < 7 {
	result = 1
}
Console.write("\\{result}")
`;
	await build_and_check_output(input, "op_or_one_true", "1");
});

test("chained && and ||", async () => {
	const input = `
const x = 5
var int result = 0
if x > 0 && x < 10 || x == 20 {
	result = 1
}
Console.write("\\{result}")
`;
	await build_and_check_output(input, "op_chained_and_or", "1");
});

test("equality with &&", async () => {
	const input = `
const x = 5
var int result = 0
if x == 5 && x != 3 {
	result = 1
}
Console.write("\\{result}")
`;
	await build_and_check_output(input, "op_equality_and", "1");
});

test(">= and <= with &&", async () => {
	const input = `
const x = 5
var int result = 0
if x >= 5 && x <= 5 {
	result = 1
}
Console.write("\\{result}")
`;
	await build_and_check_output(input, "op_gte_lte_and", "1");
});

test("arithmetic with comparison and &&", async () => {
	const input = `
const x = 5
var int result = 0
if x + 1 > 3 && x - 1 < 7 {
	result = 1
}
Console.write("\\{result}")
`;
	await build_and_check_output(input, "op_arith_cmp_and", "1");
});

// ERRORS
describe("operations errors", () => {
	test("type mismatch in operation", () => {
		const input = `
const x = 5 + "hello"
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Type mismatch"))).toBe(true);
	});

	test("declaration type mismatch", () => {
		const input = `
const int x = "hello" + "world"
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Type mismatch"))).toBe(true);
	});

	test("assignment type mismatch", () => {
		const input = `
var int x
x = "hello" + "world"
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Type mismatch"))).toBe(true);
	});

	test("division by zero", () => {
		const input = `
const x = 5 / 0
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Parameter constraint not satisfied: divisor");
	});

	test("modulo by zero", () => {
		const input = `
const x = 5 % 0
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Parameter constraint not satisfied: divisor");
	});

	test("undefined variable in operation", () => {
		const input = `
const x = undefined_var + 5
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Unknown value: undefined_var"))).toBe(
			true,
		);
	});

	test("invalid operator", () => {
		const input = `
const x = 5 @ 3
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("missing operand", () => {
		const input = `
const x = 5 +
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("incomplete expression", () => {
		const input = `
const x = + 5
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});
});
