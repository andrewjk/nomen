import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import test_error from "./test_error";

// BUILD
describe("range build", () => {
	test("exclusive range in for loop", async () => {
		const input = `
for i of 1..4 {
  Console.write("\\{i}")
}
`;
		await build_and_check_output(input, "range_exclusive_for", "123");
	});

	test("inclusive range with expression", async () => {
		const input = `
for i of 1..(4 + 1) {
  Console.write("\\{i}")
}
`;
		await build_and_check_output(input, "range_inclusive_expr", "1234");
	});

	test("range with negative start", async () => {
		const input = `
for i of -2..2 {
  Console.write("\\{i} ")
}
`;
		await build_and_check_output(input, "range_negative_start", "-2 -1 0 1 ");
	});

	test("range starting from zero", async () => {
		const input = `
for i of 0..3 {
  Console.write("\\{i}")
}
`;
		await build_and_check_output(input, "range_from_zero", "012");
	});

	test("range with sum in for loop", async () => {
		const input = `
var total = 0
for i of 1..5 {
  total = total + i
}
Console.write("\\{total}")
`;
		await build_and_check_output(input, "range_sum", "10");
	});

	test("nested range loops", async () => {
		const input = `
var total = 0
for i of 0..3 {
  for j of 0..2 {
    total = total + 1
  }
}
Console.write("\\{total}")
`;
		await build_and_check_output(input, "range_nested", "6");
	});

	test("range with single element", async () => {
		const input = `
for i of 0..1 {
  Console.write("\\{i}")
}
`;
		await build_and_check_output(input, "range_single_element", "0");
	});

	test("range with large bounds", async () => {
		const input = `
var total = 0
for i of 0..5 {
  total = total + i
}
Console.write("\\{total}")
`;
		await build_and_check_output(input, "range_large_bounds", "10");
	});

	test("range as array literal", async () => {
		const input = `
const x = 1..4
Console.write("\\{x.at(0)}\\{x.at(1)}\\{x.at(2)}")
`;
		await build_and_check_output(input, "range_as_array", "123");
	});

	test("constant range bounds divide toward zero", async () => {
		// -7 / 2 is -3 (truncation, like C), not -4 (floor)
		const input = `
const x = (-7 / 2)..(7 / -2 + 5)
Console.write("\\{x.length} ")
for v of x {
  Console.write("\\{v} ")
}
`;
		await build_and_check_output(input, "range_const_div_trunc", "5 -3 -2 -1 0 1 ");
	});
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
