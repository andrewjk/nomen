import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { compile_module } from "./spec/_helpers.ts";

const batch = output_batch("flow_narrowing");

// Residual flow-fact narrowing: the else arm, the code after an if whose
// other arm always exits, `||` guards on nullables, `!` negations, grouped
// conditions and `while` conjuncts.

const PRELUDE = `
func above_zero = (int x: x > 0) {
    Console.write("\\{x}")
}

func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}
`;

function check(body: string) {
	return compile_module(`${PRELUDE}\n${body}\n\npub func main = () {\n    run(3)\n}\n`);
}

function messages(body: string): string[] {
	return check(body).map((e) => e.message);
}

describe("residual flow-fact narrowing", () => {
	test("the else arm sees the negated condition", () => {
		expect(
			messages(`func run = (int n) {
    if n <= 0 {
        Console.write("no")
    } else {
        above_zero(n)
    }
}`),
		).toEqual([]);
	});

	test("an exiting if arm with an else proves the negation after", () => {
		expect(
			messages(`func run = (int n) {
    if n <= 0 {
        return
    } else {
        Console.write("x")
    }
    above_zero(n)
}`),
		).toEqual([]);
	});

	test("an exiting else arm proves the condition after", () => {
		expect(
			messages(`func run = (int n) {
    const a = find(n)
    if a != null && n > 0 {
        Console.write("y")
    } else {
        return
    }
    Console.write("\\{a + 1}")
    above_zero(n)
}`),
		).toEqual([]);
	});

	test("an || null guard narrows every disjunct", () => {
		expect(
			messages(`func run = (int n) {
    const a = find(n)
    const b = find(n + 1)
    if a == null || b == null {
        return
    }
    Console.write("\\{a + b}")
}`),
		).toEqual([]);
	});

	test("the else of an || null check narrows", () => {
		expect(
			messages(`func run = (int n) {
    const a = find(n)
    if a == null || n <= 0 {
        Console.write("none")
    } else {
        Console.write("\\{a + 1}")
        above_zero(n)
    }
}`),
		).toEqual([]);
	});

	test("negated and grouped guards narrow", () => {
		expect(
			messages(`func run = (int n) {
    const a = find(n)
    if !(a != null) {
        return
    }
    Console.write("\\{a + 1}")
    if !(n > 0) {
        return
    }
    above_zero(n)
}`),
		).toEqual([]);
	});

	test("while conjuncts narrow nullables and bounds in the body", () => {
		expect(
			messages(`func run = (int n) {
    var a = find(n)
    while a != null && n > 0 {
        Console.write("\\{a + 1}")
        above_zero(n)
        a = find(a + 1)
    }
    var i = n
    while !(i <= 0) {
        above_zero(i)
        i = i - 1
    }
}`),
		).toEqual([]);
	});

	test("the right operand of || sees the left false", () => {
		expect(
			messages(`func run = (int n) {
    const a = find(n)
    if a == null || a > 3 {
        return
    }
    Console.write("\\{a + 1}")
}`),
		).toEqual([]);
	});
});

describe("residual flow-fact narrowing stays sound", () => {
	test("a fall-through if/else proves nothing after", () => {
		const errors = messages(`func run = (int n) {
    if n > 0 {
        Console.write("a")
    } else {
        Console.write("b")
    }
    above_zero(n)
}`);
		expect(errors.some((m) => m.includes("cannot be verified"))).toBe(true);
	});

	test("a true || proves no disjunct", () => {
		const errors = messages(`func run = (int n) {
    if n > 0 || n < -5 {
        above_zero(n)
    }
}`);
		expect(errors.some((m) => m.includes("cannot be verified"))).toBe(true);
	});

	test("the else of && proves no conjunct", () => {
		const errors = messages(`func run = (int n) {
    const a = find(n)
    if a != null && n > 0 {
        Console.write("y")
    } else {
        Console.write("\\{a + 1}")
    }
}`);
		expect(errors.some((m) => m.includes("may be null"))).toBe(true);
	});

	test("a false != null leaves the binding null", () => {
		const errors = messages(`func run = (int n) {
    const a = find(n)
    if a != null || n > 0 {
        return
    }
    Console.write("\\{a + 1}")
}`);
		expect(errors.some((m) => m.includes("may be null"))).toBe(true);
	});
});

describe("flow_condition", () => {
	// An `if` / `switch` / `match` expression used directly as a condition. C
	// emitted the `if` statement inside `while (...)` (invalid C); aarch64 freed an
	// arm's string temp after computing the arm's value in x0, clobbering it.
	batch.test(
		"an if, switch or match expression as a condition",
		`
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
`,
		"flow_condition",
		"6 0 word gap\ntrue false true false\n",
		{ raw: true, js: true },
	);

	// The right operand of `&&` / `||` runs only when it decides the result,
	// temps included: `piece(...)` (an argument the checker hoists into a temp)
	// used to run ahead of the whole condition, and `n.val` was read off a null.
	batch.test(
		"hoisted call arguments respect && and || short-circuiting",
		`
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
`,
		"short_circuit_hoisted_args",
		"6 0 7\nyes\n8 true false true\n",
		// Alone: it reads file-scope globals, which the shared program
		// would make locals of its test function.
		{ raw: true, js: true, alone: true },
	);
});
