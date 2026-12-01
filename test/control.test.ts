import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";
import test_error from "./test_error";

// BUILD
describe("control build", () => {
	test("if true", async () => {
		const input = `
var int x = 0
if true {
  x = 1
}
Console.write("\\{x}")
`;
		await build_and_check_output(input, "control_if_true", "1", false, { js: true });
	});

	test("if false", async () => {
		const input = `
var int x = 0
if false {
  x = 1
}
Console.write("\\{x}")
`;
		await build_and_check_output(input, "control_if_false", "0");
	});

	test("if else true", async () => {
		const input = `
var int x = 0
if true {
  x = 1
} else {
  x = 2
}
Console.write("\\{x}")
`;
		await build_and_check_output(input, "control_if_else_true", "1");
	});

	test("if else false", async () => {
		const input = `
var int x = 0
if false {
  x = 1
} else {
  x = 2
}
Console.write("\\{x}")
`;
		await build_and_check_output(input, "control_if_else_false", "2", false, { js: true });
	});

	test("if with condition", async () => {
		const input = `
const a = 5
var int result = 0
if a > 3 {
  result = 1
}
Console.write("\\{result}")
`;
		await build_and_check_output(input, "control_if_condition", "1");
	});

	test("if else with condition", async () => {
		const input = `
const a = 2
var int result = 0
if a > 3 {
  result = 1
} else {
  result = 2
}
Console.write("\\{result}")
`;
		await build_and_check_output(input, "control_if_else_condition", "2");
	});

	test("for loop with break", async () => {
		const input = `
var int sum = 0
for i of 0..10 {
  if i == 5 {
    break
  }
  sum = sum + i
}
Console.write("\\{sum}")
`;
		await build_and_check_output(input, "control_for_break", "10", false, { js: true });
	});

	test("for loop with continue", async () => {
		const input = `
var int sum = 0
for i of 0..5 {
  if i == 2 {
    continue
  }
  sum = sum + i
}
Console.write("\\{sum}")
`;
		await build_and_check_output(input, "control_for_continue", "8", false, { js: true });
	});

	test("while loop", async () => {
		const input = `
var int x = 0
var int count = 0
while x < 5 {
  x = x + 1
  count = count + 1
}
Console.write("\\{count}")
`;
		await build_and_check_output(input, "control_while", "5", false, { js: true });
	});

	test("while loop with break", async () => {
		const input = `
var int x = 0
while true {
  if x == 3 {
    break
  }
  x = x + 1
}
Console.write("\\{x}")
`;
		await build_and_check_output(input, "control_while_break", "3");
	});

	test("while loop with update clause", async () => {
		const input = `
var int x = 0
var int sum = 0
while x < 5; x = x + 1 {
  sum = sum + x
}
Console.write("\\{sum}")
`;
		await build_and_check_output(input, "control_while_update", "10");
	});

	test("for loop iterating array", async () => {
		const input = `
const arr = Array(10, 20, 30)
var int sum = 0
for item of arr {
  sum = sum + item
}
Console.write("\\{sum}")
`;
		await build_and_check_output(input, "control_for_array", "60");
	});

	test("for loop with index array access", async () => {
		const input = `
const arr = Array(10, 20, 30)
var int sum = 0
for i of 0..3 {
  sum = sum + arr.at(i)
}
Console.write("\\{sum}")
`;
		await build_and_check_output(input, "control_for_index_array", "60");
	});

	test("nested loops", async () => {
		const input = `
var int count = 0
for i of 0..3 {
  for j of 0..2 {
    count = count + 1
  }
}
Console.write("\\{count}")
`;
		await build_and_check_output(input, "control_nested_loops", "6");
	});

	test("if else with comparison operators", async () => {
		const input = `
var int result = 0
if 3 >= 3 {
  result = result + 1
}
if 3 <= 3 {
  result = result + 1
}
if 4 != 3 {
  result = result + 1
}
if 3 == 3 {
  result = result + 1
}
Console.write("\\{result}")
`;
		await build_and_check_output(input, "control_comparisons", "4");
	});

	test("logical operators in conditions", async () => {
		const input = `
var int result = 0
if true && true {
  result = result + 1
}
if true && false {
  result = result + 10
}
if false || true {
  result = result + 1
}
if false || false {
  result = result + 10
}
Console.write("\\{result}")
`;
		await build_and_check_output(input, "control_logical_ops", "2");
	});

	test("panic outputs message", () => {
		const input = `
func crash = (out int) {
  panic("something went wrong")
}
crash()
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		const result = build(parsed.root, { arch: "aarch64", audit: true });
		expect(parsed.errors).toEqual([]);
		expect(result.code).toContain("something went wrong");
	});

	test("todo outputs message", () => {
		const input = `
func incomplete = (out int) {
  todo("not done yet")
}
incomplete()
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		const result = build(parsed.root, { arch: "aarch64", audit: true });
		expect(parsed.errors).toEqual([]);
		expect(result.code).toContain("not done yet");
	});
});

// ERRORS
describe("control errors", () => {
	test("break outside loop", () => {
		const input = `
func add = (out int) {
  break
  return 5
}
`;
		const expected = [test_error(input, "Break must be inside a for or while loop", 3, 3)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("continue outside loop", () => {
		const input = `
func add = (out int) {
  continue
  return 5
}
`;
		const expected = [test_error(input, "Continue must be inside a for or while loop", 3, 3)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("panic without a message", () => {
		const input = `
func add = (out int) {
  panic
}
`;
		const expected = [
			test_error(input, "Expected ( after panic", 4, 1),
			test_error(input, "Expected a panic message", 4, 1),
			test_error(input, "Expected ) after panic message", 4, 1),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("todo without a message", () => {
		const input = `
func add = (out int) {
  todo
}
`;
		const expected = [
			test_error(input, "Expected ( after todo", 4, 1),
			test_error(input, "Expected a todo message", 4, 1),
			test_error(input, "Expected ) after todo message", 4, 1),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});

describe("while_update_owned_return", () => {
	// An owned (`mv out T`) call result used as the `while` POST-STATEMENT
	// (`while cond; call() { }`) was discarded without being freed — one leak per
	// iteration. The same call as a body statement, or a bare discarded call,
	// freed correctly, so the fix routes the post-statement through the same
	// statement-drop machinery as the body path (both backends).

	describe("owned return discarded in a while post-statement", () => {
		test("mv out call in the update clause frees each result", async () => {
			const input = `
import System

func step = (ref int i, mv out string) {
	i += 1
	return "x".to_string()
}

pub func main = (Init init) {
	var i = 0
	while i < 3; step(ref i) {
	}
	Console.write_line("done i=\\{i}")
}
`;
			await build_and_check_output(input, "while_update_owned_return", "done i=3\n", true);
		});

		test("List.pop in the update clause frees each popped element", async () => {
			const input = `
import System

pub func main = (Init init) {
	var l = List<string>()
	l.push("a".to_string())
	l.push("b".to_string())
	l.push("c".to_string())
	while l.length > 0; l.pop() {
	}
	Console.write_line("len=\\{l.length}")
}
`;
			await build_and_check_output(input, "while_update_list_pop", "len=0\n", true);
		});
	});
});

describe("switch_condition_allocation", () => {
	// A switch case condition's hoisted call-argument temps (`const _param_N =
	// lt + 1`) leaked into the case BRANCH: the condition's parent is the switch
	// (not a block), so promote_allocations left them pending and the next
	// checked statement — the branch's first one — carried them. The generated
	// code read `_param_N` in the `if` before its declaration inside the branch
	// body (C: "use of undeclared identifier"; aarch64: undefined `_param_N`
	// symbol in Span_init). They are now anchored on the condition node, and
	// build_switch_node's statement splitter hoists them ahead of the `if`.

	describe("switch case condition allocations", () => {
		test("case condition is a method call with a computed argument", async () => {
			const input = `
import System

struct Span {
	var text_end = 0
	var next = 0
}

func probe = (string content, int from, out Span) {
	var done = false
	while !done {
		var lt = content.index_of_from("<", from)
		switch {
			case content.char_code_at_or(lt + 1, -1) != 47 {
				done = true
			}
			case _ {
				done = true
			}
		}
	}
	var result = Span()
	result.text_end = from
	return result
}

pub func main = (Init init) {
	var span = probe("a<b", 0)
	Console.write("text_end=\\{span.text_end}\\n")
}
`;
			await build_and_check_output(input, "switch_condition_alloc", "text_end=0\n", true);
		});

		test("case condition temp in a plain (void) switch", async () => {
			const input = `
import System

func classify = (string tag, out int) {
	var kind = 0
	switch {
		case tag.char_code_at_or(0, -1) == 112 {
			kind = 1
		}
		case _ {
			kind = 2
		}
	}
	return kind
}

pub func main = (Init init) {
	Console.write("p=\\{classify("p")} x=\\{classify("x")}\\n")
}
`;
			await build_and_check_output(input, "switch_condition_alloc_void", "p=1 x=2\n", true);
		});
	});
});
