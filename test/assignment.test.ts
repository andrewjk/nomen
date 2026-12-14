import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import test_error from "./test_error";

const batch = output_batch("assignment");

// BUILD
describe("assignment build", () => {
	batch.test(
		"assignment to var",
		`
var int x
x = 5
Console.write("\\{x}")
`,
		"assign_to_var",
		"5",
	);

	batch.test(
		"single assignment to const",
		`
const int x
x = 5
Console.write("\\{x}")
`,
		"assign_to_const",
		"5",
	);

	batch.test(
		"conditional assignment to const",
		`
const int x
if true {
  x = 5
} else {
  x = 10
}
Console.write("\\{x}")
`,
		"assign_conditional_const",
		"5",
	);

	batch.test(
		"conditional assignment to const false branch",
		`
const int x
if false {
  x = 5
} else {
  x = 10
}
Console.write("\\{x}")
`,
		"assign_conditional_const_false",
		"10",
	);

	batch.test(
		"assignment to local var copied from param",
		`
func add_five = (int x, out int) {
  var int y = x
  y = y + 5
  return y
}
const result = add_five(10)
Console.write("\\{result}")
`,
		"assign_var_param",
		"15",
	);

	batch.test(
		"assignment with addition",
		`
var x = 10
x = x + 5
Console.write("\\{x}")
`,
		"assign_addition",
		"15",
	);

	batch.test(
		"assignment with subtraction",
		`
var x = 20
x = x - 8
Console.write("\\{x}")
`,
		"assign_subtraction",
		"12",
	);

	batch.test(
		"assignment with multiplication",
		`
var x = 6
x = x * 7
Console.write("\\{x}")
`,
		"assign_multiplication",
		"42",
	);

	batch.test(
		"reassign var multiple times",
		`
var x = 1
x = 2
x = 3
Console.write("\\{x}")
`,
		"assign_multiple",
		"3",
	);

	batch.test(
		"reassign var with expression from other var",
		`
var a = 10
var b = 20
a = b + a
Console.write("\\{a}")
`,
		"assign_expr_other_var",
		"30",
	);

	batch.test(
		"assignment in if block",
		`
var x = 5
if true {
  x = 15
}
Console.write("\\{x}")
`,
		"assign_in_if",
		"15",
	);

	batch.test(
		"assignment in else block",
		`
var x = 5
if false {
  x = 15
} else {
  x = 25
}
Console.write("\\{x}")
`,
		"assign_in_else",
		"25",
	);

	batch.test(
		"var string assignment",
		`
var name = "hello"
name = "world"
Console.write("\\{name}")
`,
		"assign_string",
		"world",
	);

	batch.test(
		"assignment with negative value",
		`
var x = 10
x = -3
Console.write("\\{x}")
`,
		"assign_negative",
		"-3",
	);

	batch.test(
		"const set in both branches then used",
		`
const int x
if false {
  x = 100
} else {
  x = 200
}
Console.write("\\{x}")
`,
		"assign_const_both_branches",
		"200",
	);
});

// ERRORS
describe("assignment errors", () => {
	test("type mismatch", () => {
		const input = `
var int x
x = "string?!"
`;
		const expected = [
			test_error(input, "Type mismatch in assignment: string (expected int)", 3, 5),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("type mismatch -- array", () => {
		const input = `
var int x
x = Array(1, 2)
`;
		const expected = [
			test_error(input, "Type mismatch in assignment: Array<int> (expected int)", 3, 5),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("type mismatch -- array 2", () => {
		const input = `
var Array<int> x
x = 3
`;
		const expected = [
			test_error(input, "Type mismatch in assignment: int (expected Array<int>)", 3, 5),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("type mismatch -- unknown value", () => {
		const input = `
var int x
x = z0
`;
		const expected = [test_error(input, "Unknown value: z0", 3, 5)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("unknown variable", () => {
		const input = `
var int x
y = "string?!"
`;
		const expected = [test_error(input, "Unknown value: y", 3, 1)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("assignment to const", () => {
		const input = `
const x = 5
x = 10
`;
		const expected = [test_error(input, "Assignment to const: x", 3, 1)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("double assignment to const", () => {
		const input = `
const int x
x = 5
x = 10
`;
		const expected = [test_error(input, "Assignment to const: x", 4, 1)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("assignment to const param", () => {
		const input = `
func set = (int x) {
  x = 5
}
`;
		const expected = [test_error(input, "Assignment to const: x", 3, 3)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("type mismatch -- bool to int", () => {
		const input = `
var int x
x = true
`;
		const expected = Array(
			test_error(input, "Type mismatch in assignment: bool (expected int)", 3, 5),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});

describe("field = mv local (value-struct field ownership transfer)", () => {
	// `n.children = mv buf` transfers the local's buffer into the field.
	// The plain store shallow-copies the struct, so the source local's
	// scope-exit destroy used to free the buffer the field points at
	// (dangling field, use-after-free at first read).
	test("C + aarch64 keep the field's buffer alive", async () => {
		const input = `
import System

pub mv struct Node {
	pub mv List<int> children = List<int>()
}

pub func main = (Init init) {
	var Node n = Node()
	var List<int> buf = List<int>()
	buf.push(7)
	buf.push(8)
	n.children = mv buf
	Console.write("\\{n.children.length} \\{n.children.at_or_panic(1)}")
}
`;
		await build_and_check_output(input, "field_move_local_transfer", "2 8", true, {
			audit: true,
		});
	});
});
