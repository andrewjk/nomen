import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import test_error from "./test_error";

const batch = output_batch("switch");

// BUILD
describe("switch build", () => {
	batch.test(
		"switch single case",
		`
var x = 10
switch {
	case x > 5 {
		Console.write("big")
	}
}
`,
		"switch_single",
		"big",
	);

	batch.test(
		"switch single case not matched",
		`
var x = 10
var int result = 0
switch {
	case x > 20 {
		result = 1
	}
}
Console.write("\\{result}")
`,
		"switch_not_matched",
		"0",
	);

	batch.test(
		"switch multiple cases first matches",
		`
var x = 10
switch {
	case x > 9 {
		Console.write("big")
	}
	case x > 5 {
		Console.write("medium")
	}
	case x > 0 {
		Console.write("small")
	}
}
`,
		"switch_first_matches",
		"big",
	);

	batch.test(
		"switch multiple cases second matches",
		`
var x = 7
switch {
	case x > 9 {
		Console.write("big")
	}
	case x > 5 {
		Console.write("medium")
	}
	case x > 0 {
		Console.write("small")
	}
}
`,
		"switch_second_matches",
		"medium",
	);

	batch.test(
		"switch multiple cases third matches",
		`
var x = 3
switch {
	case x > 9 {
		Console.write("big")
	}
	case x > 5 {
		Console.write("medium")
	}
	case x > 0 {
		Console.write("small")
	}
}
`,
		"switch_third_matches",
		"small",
	);

	batch.test(
		"switch with else branch",
		`
const x = 10
switch {
	case x > 20 {
		Console.write("big")
	}
	case _ {
		Console.write("small")
	}
}
`,
		"switch_else",
		"small",
	);

	batch.test(
		"switch expression",
		`
var x = 10
const y = switch {
	case x > 9 -> "big"
	case x > 5 -> "medium"
	case x > 0 -> "small"
	case _ -> "nothing"
}
Console.write(y)
`,
		"switch_expression",
		"big",
	);

	batch.test(
		"switch expression else branch",
		`
var x = -1
const y = switch {
	case x > 9 -> "big"
	case x > 5 -> "medium"
	case x > 0 -> "small"
	case _ -> "nothing"
}
Console.write(y)
`,
		"switch_expression_else",
		"nothing",
	);

	// Mixed literal + interpolation branches in a switch-expression: the
	// literal branch's static storage must be strdup'd so the join variable
	// owns its result uniformly (the interpolation branch's heap result is
	// freed once at scope exit; freeing the raw literal would crash).
	batch.test(
		"switch expression with mixed literal and interpolated string branches",
		`
var int x = 42
const y = switch {
	case x > 100 -> "huge"
	case x > 10 -> "big \\{x}"
	case _ -> "small"
}
Console.write(y)
Console.write("\\n")
x = 7
const z = switch {
	case x > 100 -> "huge"
	case x > 10 -> "big \\{x}"
	case _ -> "small"
}
Console.write(z)
Console.write("\\n")
`,
		"switch_expression_mixed_interp_literal",
		"big 42\nsmall\n",
	);

	batch.test(
		"switch with variable assignment",
		`
var int x = 10
var int result = 0
switch {
	case x > 15 {
		result = 3
	}
	case x > 5 {
		result = 2
	}
	case x > 0 {
		result = 1
	}
}
Console.write("\\{result}")
`,
		"switch_var_assign",
		"2",
	);

	batch.test(
		"switch with comparison operators",
		`
var int result = 0
const x = 3
switch {
	case x >= 3 {
		result = result + 1
	}
	case x <= 3 {
		result = result + 10
	}
}
switch {
	case x != 3 {
		result = result + 10
	}
	case x == 3 {
		result = result + 1
	}
}
Console.write("\\{result}")
`,
		"switch_comparisons",
		"2",
	);

	batch.test(
		"switch with logical operators",
		`
var int result = 0
const x = 5
switch {
	case x > 3 && x < 7 {
		result = 1
	}
	case _ {
		result = 0
	}
}
Console.write("\\{result}")
`,
		"switch_logical",
		"1",
	);

	batch.test(
		"nested switch",
		`
var int x = 5
var int y = 3
var int result = 0
switch {
	case x > 3 {
		switch {
			case y > 5 {
				result = 1
			}
			case _ {
				result = 2
			}
		}
	}
	case _ {
		result = 0
	}
}
Console.write("\\{result}")
`,
		"switch_nested",
		"2",
	);

	batch.test(
		"switch expression with int result",
		`
const x = 7
const y = switch {
	case x > 9 -> 1
	case x > 5 -> 2
	case _ -> 3
}
Console.write("\\{y}")
`,
		"switch_int_expression",
		"2",
	);

	batch.test(
		"switch inside for loop",
		`
var int result = 0
for i of 0..5 {
	switch {
		case i == 2 {
			result = result + 10
		}
		case i == 3 {
			result = result + 20
		}
		case _ {
			result = result + 1
		}
	}
}
Console.write("\\{result}")
`,
		"switch_in_for",
		"33",
	);

	batch.test(
		"switch with negation",
		`
const x = 5
var int result = 0
switch {
	case !true {
		result = 1
	}
	case _ {
		result = 2
	}
}
Console.write("\\{result}")
`,
		"switch_negation",
		"2",
	);

	// The condition hoister used to split at EVERY semicolon, shredding
	// the `({ ...; ...; })` statement-expression the C backend emits for
	// a string argument borrowed into a `view string` param — the case's
	// `if (` then landed at the END of the condition (invalid C).
	batch.test(
		"case condition with string→view adapter arg (C backend)",
		`
import System

func is_hi = (view string s, out bool) {
	return s == "hi"
}

pub func main = (Init init) {
	const string mode = "hi"
	switch {
		case is_hi(mode) && mode.contains("i;") == false {
			Console.write("one")
		}
		case _ {
			Console.write("other")
		}
	}
}
`,
		"switch_case_view_adapter",
		"one",
		{ raw: true },
	);
});

// ERRORS
describe("switch errors", () => {
	test("string condition", () => {
		const input = `
switch {
	case "hi" {
	}
}
`;
		const expected = Array(
			test_error(input, "Switch case condition must be a bool, not string", 3, 7),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("int condition", () => {
		const input = `
switch {
	case 42 {
	}
}
`;
		const expected = Array(
			test_error(input, "Switch case condition must be a bool, not int", 3, 7),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});

describe("switch statement discarded arm values", () => {
	function warnings(source: string): string[] {
		return (parse(source).warnings ?? []).map((w) => w.message);
	}

	test("statement switch with value arms warns", () => {
		const messages = warnings(`
import System
var x = 50
switch {
	case x > 100 -> "big"
	case x > 10 -> "medium"
	case _ -> "small"
}
`);
		const hits = messages.filter((m) => m.includes("Switch arm value is discarded"));
		expect(hits.length).toBe(3);
	});

	test("void arm calls do not warn", () => {
		const messages = warnings(`
import System
var x = 50
switch {
	case x > 100 -> Console.write("big")
	case _ -> Console.write("small")
}
`);
		expect(messages.some((m) => m.includes("Switch arm value is discarded"))).toBe(false);
	});

	test("expression-position switches do not warn", () => {
		const messages = warnings(`
import System
var x = 50
const label = switch {
	case x > 100 -> "big"
	case _ -> "small"
}
var other = "x"
other = switch {
	case x > 100 -> "big"
	case _ -> "small"
}
`);
		expect(messages.some((m) => m.includes("Switch arm value is discarded"))).toBe(false);
	});
});

// A value-producing `switch`/`if`/`match` in parentheses is a value wherever
// the parentheses sit. The C backend once emitted its arms as statements
// there (`(if (a > b) { a; } …)`, which clang rejects); found by the
// differential test (test/differential).
describe("value flows inside parentheses", () => {
	batch.test(
		"a parenthesized switch, if or match is a value anywhere",
		`
enum Dir {
	case up
	case down
}

func twice = (int v, out int) {
	return v * 2
}

var a = 3
var b = 5
var r = 10
r -= (switch { case a < b -> a case _ -> b })
const bound = (switch { case a > b -> a case _ -> b })
const sum = 1 + (switch { case a > b -> a case _ -> b })
const arg = twice((switch { case a > b -> a case _ -> b }))
const bare = twice(switch { case a > b -> a case _ -> b })
const nested = (switch { case (switch { case a < b -> 1 case _ -> 0 }) == 1 -> a case _ -> b })
const chosen = 1 + (if a > b -> a else -> b)
var d = Dir.down
const moved = 10 + (match d { case .up -> 1 case .down -> 2 })
Console.write("\\{r} \\{bound} \\{sum} \\{arg} \\{bare} \\{nested} \\{chosen} \\{moved}\\n")

const s = "it is " + (switch { case a > b -> "big" case _ -> "small" })
const t = "<" + (switch { case a > b -> "a=\\{a}" case _ -> "b=\\{b}" }) + ">"
Console.write("\\{s} \\{t}\\n")
`,
		"switch_value_in_parens",
		"7 5 6 10 10 3 6 12\nit is small <b=5>\n",
	);
});

// The assignment's destination-register hint belongs to its value's root
// operator. A branching value has no single root: the first arm's operator
// took the hint and wrote the target directly, the call arm left its result
// in x0, and the skipped writeback kept the target's old value (aarch64;
// found by test/differential, seed 4).
describe("branching values assigned to a register-held variable", () => {
	batch.test(
		"every arm's value reaches the variable",
		`
func pick = (int x, out int) {
	return x + 250
}

func run = (int a, int b, out int) {
	var r = -251
	r = (switch { case a > 5 -> (r ^ r) case _ -> pick(b) })
	var s = -1
	s = (if a > 5 -> (s * 3) else -> pick(b))
	var t = 7
	t = (match a > 5 { case true -> (t + t) case false -> pick(b) })
	return r + s + t
}

Console.write("\\{run(2, 5)} \\{run(9, 5)}\\n")
`,
		"switch_branch_value_hint",
		"765 11\n",
	);
});

// A call's earlier argument temps are hoisted before a later `switch`
// argument and hang off that switch's first case condition, so they nest one
// temp inside the next. aarch64 emitted only one level and the call read an
// undefined `_param_N` (a link error; found by test/differential, seeds 24,
// 31 and 36).
describe("calls with several switch arguments", () => {
	batch.test(
		"every hoisted argument is emitted",
		`
func three = (int a, int b, int c, out int) {
	return a * 100 + b * 10 + c
}

func one = (int a, out int) {
	return a
}

func run = (int x, int y, out int) {
	var total = 0
	for i of 0..3 {
		const v = three((y << 1), (switch { case x == y -> total case _ -> 5 }), (switch { case 250 > i -> i case _ -> 0 }))
		total += v
		total = (switch { case (total & i) == -1 -> three(one(total), (switch { case i <= total -> 1 case _ -> 2 }), 3) case _ -> total })
	}
	return total
}

Console.write("\\{run(1, 2)}\\n")
`,
		"switch_args_nested_temps",
		"1353\n",
	);
});
