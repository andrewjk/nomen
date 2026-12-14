import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import test_error from "./test_error";

const batch = output_batch("if_else");

// BUILD
describe("if/else build", () => {
	batch.test(
		"if statement",
		`
var x = 10
if x > 5 {
  x = 15
}
Console.write("\\{x}")
`,
		"if_else_if_statement",
		"15",
	);

	batch.test(
		"if else statement",
		`
var x = 10
if x > 5 {
  x = 15
} else {
  x = 20
}
Console.write("\\{x}")
`,
		"if_else_if_else_statement",
		"15",
	);

	batch.test(
		"if else expression",
		`
const x = 10
const y = if x > 5 {
  let 50
} else {
  let 0
}
Console.write("\\{y}")
`,
		"if_else_if_else_expression",
		"50",
	);

	batch.test(
		"medium if else expression",
		`
const x = 10
const y = if x > 5 -> 50 else -> 0
Console.write("\\{y}")
`,
		"if_else_medium_if_else_expression",
		"50",
	);

	batch.test(
		"medium if else expression with statements",
		`
const x = 10
const y = if x > 5 -> (x + 1) else -> x - 1
Console.write("\\{y}")
`,
		"if_else_if_else_short_expression",
		"11",
	);

	batch.test(
		"short if else expression with statements",
		`
const x = 10
const y = if x > 5 -> x + 1 else -> (x - 1)
Console.write("\\{y}")
`,
		"if_else_if_else_short_expression",
		"11",
	);

	batch.test(
		"nested if/else",
		`
var x = 10
var y = 5
if x > 5 {
  if y > 3 {
    x = 15
  } else {
    x = 20
  }
} else {
  x = 25
}
Console.write("\\{x}")
`,
		"if_else_nested",
		"15",
	);

	batch.test(
		"less than",
		`
var x = 3
if x < 5 {
  x = 10
}
Console.write("\\{x}")
`,
		"if_else_less_than",
		"10",
	);

	batch.test(
		"less than or equal",
		`
var x = 5
if x <= 5 {
  x = 10
}
Console.write("\\{x}")
`,
		"if_else_less_than_equal",
		"10",
	);

	batch.test(
		"greater than or equal",
		`
var x = 10
if x >= 10 {
  x = 20
}
Console.write("\\{x}")
`,
		"if_else_greater_than_equal",
		"20",
	);

	batch.test(
		"equal",
		`
var x = 5
if x == 5 {
  x = 10
}
Console.write("\\{x}")
`,
		"if_else_equal",
		"10",
	);

	batch.test(
		"not equal",
		`
var x = 5
if x != 3 {
  x = 10
}
Console.write("\\{x}")
`,
		"if_else_not_equal",
		"10",
	);

	batch.test(
		"block yields in if, in else",
		`
const x = 10
const y = if x > 5 { let 50 } else { let 0 }
Console.write("\\{y}")
`,
		"if_else_let_arrow_mixed",
		"50",
	);

	// Mixed literal + interpolation branches in an if-expression: the literal
	// branch's static storage must be strdup'd so the join variable owns its
	// result uniformly (the interpolation branch's heap result is freed once
	// at scope exit; freeing the raw literal would crash).
	batch.test(
		"if else expression with mixed literal and interpolated string branches",
		`
var int n = 5
const y = if n > 0 -> "positive \\{n}" else -> "zero"
Console.write(y)
Console.write("\\n")
n = 0
const z = if n > 0 -> "positive \\{n}" else -> "zero"
Console.write(z)
Console.write("\\n")
`,
		"if_else_mixed_interp_literal",
		"positive 5\nzero\n",
	);

	batch.test(
		"if else expression with false",
		`
const x = 3
const y = if x > 5 -> 50 else -> 0
Console.write("\\{y}")
`,
		"if_else_expression_false",
		"0",
	);

	batch.test(
		"if else expression with parentheses",
		`
const x = 10
const y = if (x > 5) -> 50 else -> 0
Console.write("\\{y}")
`,
		"if_else_expression_parens",
		"50",
	);
});

// ERRORS
describe("if/else errors", () => {
	test("string condition", () => {
		const input = `
if "hi" {
  // ...
}
`;
		const expected = [test_error(input, "If/else condition must be a bool, not string", 2, 4)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("int condition", () => {
		const input = `
if 5 {
  // ...
}
`;
		const expected = [test_error(input, "If/else condition must be a bool, not int", 2, 4)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("no else in declaration expression", () => {
		const input = `
const ex = if true {
  let 5
}
`;
		const expected = [test_error(input, "If expression must have an else branch", 2, 12)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("missing closing brace", () => {
		const input = `
if true {
  const x = 5
`;
		const expected = [test_error(input, "Expected token", 4, 0)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("missing closing parenthesis", () => {
		const input = `
const x = true
const y = if (x > 5 -> 50 else -> 0
`;
		const expected = [test_error(input, "Expected )", 3, 21)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("empty condition", () => {
		const input = `
if {
  // ...
}
`;
		const expected = [test_error(input, "Expected {", 4, 1)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("multiple conditions", () => {
		const input = `
if true false {
  // ...
}
`;
		const expected = [test_error(input, "Expected {", 2, 9)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("const set in one branch only", () => {
		const input = `
const x = true
if x {
  const y = 5
} else {
  const z = 10
}
const a = y + z
`;
		const expected = [test_error(input, "Unknown value: y", 8, 11)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});

describe("else if is not supported", () => {
	test("a dedicated error names the switch fix, without cascades", () => {
		const input = `
if x > 100 {
	Console.write("big")
} else if x > 10 {
	Console.write("medium")
} else {
	Console.write("small")
}
`;
		const expected = [
			test_error(input, "'else if' isn't supported — use a 'switch' for chained conditions", 4, 8),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("a longer chain reports once", () => {
		const input = `
if a {
	Console.write("a")
} else if b {
	Console.write("b")
} else if c {
	Console.write("c")
}
`;
		const expected = [
			test_error(input, "'else if' isn't supported — use a 'switch' for chained conditions", 4, 8),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});
