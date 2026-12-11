import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// An `if` / `switch` / `match` expression used directly as a condition. C
// emitted the `if` statement inside `while (...)` (invalid C); aarch64 freed an
// arm's string temp after computing the arm's value in x0, clobbering it.
test("an if, switch or match expression as a condition", async () => {
	const input = `
import System

func is_word = (view string text, out bool) {
	return text.length > 0 && text != " "
}

func word_start = (string text, int at, out int) {
	var col = at
	while if col > 0 -> is_word(text.substring(col - 1, col)) else -> false {
		col -= 1
	}
	return col
}

func kind = (string text, int col, out string) {
	if if col > 0 -> is_word(text.substring(col - 1, col)) else -> false {
		return "word"
	}
	return "gap"
}

func big = (int n, out bool) {
	if switch {
		case n > 100 -> is_word(n.to_string())
		case _ -> false
	} {
		return true
	}
	return false
}

func named = (int n, out bool) {
	if match n {
		case 1 -> is_word("one")
		case _ -> false
	} {
		return true
	}
	return false
}

pub func main = () {
	const t = "hello world foo"
	Console.write_line("\\{word_start(t, 9)} \\{word_start(t, 3)} \\{kind(t, 9)} \\{kind(t, 6)}")
	Console.write_line("\\{big(500)} \\{big(5)} \\{named(1)} \\{named(2)}")
}
`;
	await build_and_check_output(
		input,
		"flow_condition",
		"6 0 word gap\ntrue false true false\n",
		true,
		{ js: true },
	);
});

// The right operand of `&&` / `||` runs only when it decides the result,
// temps included: `piece(...)` (an argument the checker hoists into a temp)
// used to run ahead of the whole condition, and `n.val` was read off a null.
test("hoisted call arguments respect && and || short-circuiting", async () => {
	const input = `
import System

var calls = 0

func is_word = (view string text, out bool) {
	return text.length > 0 && text != " "
}

func piece = (string text, int start, int end, out string) {
	calls += 1
	return text.substring(start, end)
}

mv struct Node {
	var val = 0
}

func word_start = (string text, int at, out int) {
	var col = at
	while col > 0 && is_word(piece(text, col - 1, col)) {
		col -= 1
	}
	return col
}

func check = (Node? n, out bool) {
	return n != null && is_word(n.val.to_string())
}

pub func main = () {
	const t = "hello world foo"
	Console.write_line("\\{word_start(t, 9)} \\{word_start(t, 3)} \\{calls}")
	if t.length > 100 && is_word(piece(t, 0, 1)) {
		Console.write_line("no")
	}
	if t.length < 100 || is_word(piece(t, 0, 1)) {
		Console.write_line("yes")
	}
	const both = t.length > 1 && is_word(piece(t, 0, 1))
	Console.write_line("\\{calls} \\{both} \\{check(null)} \\{check(Node())}")
}
`;
	await build_and_check_output(
		input,
		"short_circuit_hoisted_args",
		"6 0 7\nyes\n8 true false true\n",
		true,
		{ js: true },
	);
});
