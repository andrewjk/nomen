import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import test_error from "./test_error";

// BUILD
describe("while loop build", () => {
	test("while with output", async () => {
		const input = `
var x = 0
while x < 3 {
  Console.write("\\{x} ")
  x = x + 1
}
Console.write("\\n")
`;
		await build_and_check_output(input, "while_loop_with_output", "0 1 2 \n");
	});

	test("while with greater than", async () => {
		const input = `
var x = 5
while x > 0 {
  x = x - 1
}
Console.write("\\{x}")
`;
		await build_and_check_output(input, "while_loop_greater_than", "0");
	});

	test("while with equality", async () => {
		const input = `
var x = 0
while x != 3 {
  x = x + 1
}
Console.write("\\{x}")
`;
		await build_and_check_output(input, "while_loop_equality", "3");
	});

	test("while with nested loops", async () => {
		const input = `
var i = 0
var total = 0
while i < 3 {
  var j = 0
  while j < 2 {
    total = total + 1
    j = j + 1
  }
  i = i + 1
}
Console.write("\\{total}")
`;
		await build_and_check_output(input, "while_loop_nested", "6");
	});

	test("while with update clause", async () => {
		const input = `
var x = 0
var counter = 0
while x < 3; counter += 1 {
  x = x + 1
}
Console.write("\\{x}")
`;
		await build_and_check_output(input, "while_loop_update_clause", "3");
	});

	test("while with increment in update", async () => {
		const input = `
var x = 0
while x < 3; x += 1 {
  Console.write("\\{x} ")
}
Console.write("\\n")
`;
		await build_and_check_output(input, "while_loop_increment_update", "0 1 2 \n");
	});

	test("while with modulo", async () => {
		const input = `
var x = 0
var sum = 0
while x < 10 {
  if x % 2 == 0 {
    sum = sum + x
  }
  x = x + 1
}
Console.write("\\{sum}")
`;
		await build_and_check_output(input, "while_loop_modulo", "20");
	});

	test("while with break", async () => {
		const input = `
var x = 0
while true {
  x = x + 1
  if x >= 5 {
    break
  }
}
Console.write("\\{x}")
`;
		await build_and_check_output(input, "while_loop_break", "5");
	});

	test("while with continue", async () => {
		const input = `
var x = 0
while x < 10 {
  x = x + 1
  if x % 2 == 0 {
    continue
  }
  x = x * 2
}
Console.write("\\{x}")
`;
		await build_and_check_output(input, "while_loop_continue", "14");
	});
});

// ERRORS
describe("while loop errors", () => {
	test("string condition", () => {
		const input = `
while "hi" {
  // ...
}
`;
		const expected = Array(
			test_error(input, "While loop condition must be a bool, not string", 2, 7),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("int condition", () => {
		const input = `
while 5 {
  // ...
}
`;
		const expected = [test_error(input, "While loop condition must be a bool, not int", 2, 7)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("missing opening brace", () => {
		const input = `
while x < 5
  // ...
}
`;
		const expected = [test_error(input, "Expected {", 4, 1)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("missing closing brace", () => {
		const input = `
while x < 5 {
  // ...
}
`;
		const expected = [test_error(input, "Unknown value: x", 2, 7)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("missing closing brace", () => {
		const input = `
while x < 5 {
  // ...
`;
		const expected = [test_error(input, "Expected token", 3, 0)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("empty condition", () => {
		const input = `
while {
  // ...
}
`;
		const expected = [test_error(input, "Expected {", 4, 1)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("empty update clause (bare ';' before the body)", () => {
		// The ';' introduces the update clause — it is not a terminator, and
		// the no-update form has its own spelling (`while cond { }`), so a
		// dangling ';' is malformed. The diagnostic names the update clause
		// (it used to fall through to a misleading "Expected {" against the
		// body brace).
		const input = `
var x = 5
while x > 0; {
  x = x - 1
}
`;
		const expected = [test_error(input, "Expected update clause after ';'", 3, 14)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("update with undefined variable", () => {
		const input = `
var x = 0
while x < 3; x += undefined_var {
  // body
}
`;
		const expected = [test_error(input, "Unknown value: undefined_var", 3, 19)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("update with unknown function", () => {
		const input = `
var x = 0
while x < 3; x = some_func(x) {
  // body
}
`;
		const expected = [test_error(input, "Function not found: some_func", 3, 18)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("multiple semicolons", () => {
		const input = `
var x = 0
while x < 3; x += 1; {
  // body
}
`;
		const expected = [test_error(input, "Expected {", 3, 20)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("invalid syntax in condition", () => {
		const input = `
while x + 1 > 5 {
  // ...
}
`;
		const expected = [test_error(input, "Unknown value: x", 2, 7)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("update without assignment", () => {
		const input = `
var x = 0
var counter = 0
while x < 3; x + 1 {
  // body
}
Console.write("\\{counter}")
`;
		const expected = [test_error(input, "Unknown value: Console", 7, 1)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("update with division by zero in condition", () => {
		const input = `
while 1 / 2 {
  // ...
}
`;
		const expected = [test_error(input, "While loop condition must be a bool, not int", 2, 7)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});

describe("while condition with hoisted view-adapter temps (C backend)", () => {
	// Hoisted condition temporaries used to be evaluated ONCE before the
	// loop — a temp capturing a loop-mutated variable froze the condition
	// (infinite loop or early exit). They are re-evaluated inside the
	// condition's statement expression on every check now.
	test("call with string→view adapter arg re-evaluates per iteration", async () => {
		const input = `
import System

func is_a = (view string s, out bool) {
	return s.length > 0 && s.at(0) == 'a'
}

pub func main = (Init init) {
	const string src = "aaab"
	var int i = 0
	while is_a(src.slice(i, src.length)) {
		i += 1
	}
	Console.write("\\{i}")
}
`;
		await build_and_check_output(input, "while_view_adapter_reeval", "3", true, {
			audit: true,
		});
	});

	test("compound condition with adapter arg (right side of &&)", async () => {
		const input = `
import System

func is_space = (view string s, out bool) {
	return s.length > 0 && s.at(0) == ' '
}

pub func main = (Init init) {
	const string src = "  x"
	var int q = 0
	while q < src.length && is_space(src.slice(q, q + 1)) {
		q += 1
	}
	Console.write("\\{q}")
}
`;
		await build_and_check_output(input, "while_view_adapter_compound", "2", true, {
			audit: true,
		});
	});

	test("method call argument in a method body re-evaluates per iteration", async () => {
		const input = `
import System

mv struct Flags {
	mv List<bool> items = List<bool>()

	func run_from = (self, int start, out int) {
		var count = 0
		while self.items.at_or(start + count, false) {
			count += 1
		}
		return count
	}
}

func trailing_zeros = (string digits, out int) {
	var count = digits.length
	while count > 1 && digits.char_code_at_or(count - 1, 0) == 48 {
		count -= 1
	}
	return digits.length - count
}

pub func main = () {
	var flags = Flags()
	flags.items.push(true)
	flags.items.push(true)
	flags.items.push(true)
	flags.items.push(false)
	Console.write("\\{flags.run_from(0)} \\{flags.run_from(1)} \\{trailing_zeros("12000")}")
}
`;
		await build_and_check_output(input, "while_method_arg_reeval", "3 2 3", true, {
			audit: true,
			js: true,
		});
	});
});

// A string temp re-evaluated by the condition (the call's argument to
// `is_word`) is freed before each re-store and once after the loop (C). It
// was also auto-freed at the end of every pass without being cleared — the
// next re-store freed it again — and the value the loop exited on leaked.
test("a string temp in a re-evaluated condition is freed once per value", async () => {
	const input = `
import System

func is_word = (view string text, out bool) {
	return text.length > 0 && text != " "
}

mv struct Line {
	mv text = "hello world foo"

	func piece = (self, int start, int end, out string) {
		return self.text.substring(start, end)
	}

	func word_start = (self, int at, out int) {
		var col = at
		while col > 0 && is_word(self.piece(col - 1, col)) {
			col -= 1
		}
		return col
	}
}

pub func main = () {
	const l = Line()
	Console.write_line("\\{l.word_start(9)} \\{l.word_start(3)}")
}
`;
	await build_and_check_output(input, "while_cond_string_temp", "6 0\n", true, { js: true });
});

// The same temp on a loop left by `break` or `return`: the body has already
// freed it, so the exit must not free it again.
test("a re-evaluated string temp survives break and return exits", async () => {
	const input = `
import System

func is_word = (view string text, out bool) {
	return text.length > 0 && text != " "
}

mv struct Line {
	mv text = "hello world foo"

	func piece = (self, int start, int end, out string) {
		return self.text.substring(start, end)
	}

	func until_o = (self, int at, out int) {
		var col = at
		while col > 0 && is_word(self.piece(col - 1, col)) {
			if self.text.at_or(col - 1, ' ') == 'o' {
				break
			}
			col -= 1
		}
		return col
	}

	func find_l = (self, int at, out int) {
		var col = at
		while col > 0 && is_word(self.piece(col - 1, col)) {
			if self.text.at_or(col - 1, ' ') == 'l' {
				return col * 10
			}
			col -= 1
		}
		return col
	}
}

pub func main = () {
	const l = Line()
	Console.write_line("\\{l.until_o(11)} \\{l.find_l(5)} \\{l.find_l(15)}")
}
`;
	await build_and_check_output(input, "while_cond_string_temp_exits", "8 40 12\n", true, {
		js: true,
	});
});
