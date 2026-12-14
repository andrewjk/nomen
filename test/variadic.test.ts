import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import test_error from "./test_error";

const batch = output_batch("variadic");

// BUILD
describe("variadic build", () => {
	batch.test(
		"variadic int params - sum",
		`
func sum = (...int nums, out int) {
  var total = 0
  var i = 0
  while i < nums.length {
    total = total + nums.at(i)
    i = i + 1
  }
  return total
}
Console.write("\\{sum(1, 2, 3)}")
`,
		"variadic_sum",
		"6",
	);

	batch.test(
		"variadic with zero args",
		`
func count = (...int nums, out int) => nums.length
Console.write("\\{count()}")
`,
		"variadic_zero_args",
		"0",
	);

	batch.test(
		"variadic with single arg",
		`
func first = (...int nums, out int) {
  if nums.length > 0 {
    return nums.first()
  }
  return 0
}
Console.write("\\{first(42)}")
`,
		"variadic_single_arg",
		"42",
	);

	batch.test(
		"variadic mixed with fixed params",
		`
func add_to = (int base, ...int nums, out int) {
  var total = base
  var i = 0
  while i < nums.length {
    total = total + nums.at(i)
    i = i + 1
  }
  return total
}
Console.write("\\{add_to(10, 1, 2, 3)}")
`,
		"variadic_mixed",
		"16",
	);

	batch.test(
		"variadic string params",
		`
func count_strings = (...string items, out int) => items.length
var n = count_strings("a", "b", "c")
Console.write("\\{n}")
`,
		"variadic_strings",
		"3",
	);
});

// ERRORS
describe("variadic errors", () => {
	test("variadic not last param", () => {
		const input = `
func bad = (...int nums, int x) {}
`;
		const expected = Array(
			test_error(input, "Variadic parameter must be the last parameter", 2, 13),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("variadic with default value", () => {
		const input = `
func bad = (...int nums = Array(1)) {}
`;
		const expected = Array(
			test_error(input, "Variadic parameter cannot have a default value", 2, 13),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});
