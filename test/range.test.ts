import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import test_error from "./test_error";

const batch = output_batch("range");

// BUILD
describe("range build", () => {
	batch.test(
		"exclusive range in for loop",
		`
for i of 1..4 {
  Console.write("\\{i}")
}
`,
		"range_exclusive_for",
		"123",
	);

	batch.test(
		"inclusive range with expression",
		`
for i of 1..(4 + 1) {
  Console.write("\\{i}")
}
`,
		"range_inclusive_expr",
		"1234",
	);

	batch.test(
		"range with negative start",
		`
for i of -2..2 {
  Console.write("\\{i} ")
}
`,
		"range_negative_start",
		"-2 -1 0 1 ",
	);

	batch.test(
		"range starting from zero",
		`
for i of 0..3 {
  Console.write("\\{i}")
}
`,
		"range_from_zero",
		"012",
	);

	batch.test(
		"range with sum in for loop",
		`
var total = 0
for i of 1..5 {
  total = total + i
}
Console.write("\\{total}")
`,
		"range_sum",
		"10",
	);

	batch.test(
		"nested range loops",
		`
var total = 0
for i of 0..3 {
  for j of 0..2 {
    total = total + 1
  }
}
Console.write("\\{total}")
`,
		"range_nested",
		"6",
	);

	batch.test(
		"range with single element",
		`
for i of 0..1 {
  Console.write("\\{i}")
}
`,
		"range_single_element",
		"0",
	);

	batch.test(
		"range with large bounds",
		`
var total = 0
for i of 0..5 {
  total = total + i
}
Console.write("\\{total}")
`,
		"range_large_bounds",
		"10",
	);

	batch.test(
		"range as array literal",
		`
const x = 1..4
Console.write("\\{x.at(0)}\\{x.at(1)}\\{x.at(2)}")
`,
		"range_as_array",
		"123",
	);

	batch.test(
		"same-named local ranges in two functions keep their own values",
		// Each function's static range array gets its own data label; one
		// shared `x:` label assembled as a duplicate symbol, or (pruned)
		// had one function read the other's values.
		`
func first = () {
	const x = 1..4
	Console.write("\\{x.at(0)}\\{x.at(1)}\\{x.at(2)} ")
}
func second = () {
	const x = 7..10
	Console.write("\\{x.at(0)}\\{x.at(1)}\\{x.at(2)}")
}
first()
second()
`,
		"range_same_name_locals",
		"123 789",
	);

	batch.test(
		"constant range bounds divide toward zero",
		// -7 / 2 is -3 (truncation, like C), not -4 (floor)
		`
const x = (-7 / 2)..(7 / -2 + 5)
Console.write("\\{x.length} ")
for v of x {
  Console.write("\\{v} ")
}
`,
		"range_const_div_trunc",
		"5 -3 -2 -1 0 1 ",
	);
});

// ERRORS
describe("range errors", () => {
	test("type mismatch", () => {
		const input = `
var x = 1.."b"
`;
		const expected = Array(
			test_error(input, "Type mismatch in range: string (expected int)", 2, 12),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("string start of range", () => {
		const input = `
var x = "a".."b"
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Type mismatch in range");
	});
});
