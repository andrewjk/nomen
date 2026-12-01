import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_program } from "./parse_with_imports";

// `for v of make_list()` / `for v of l.copy()`: a List returned by a call is
// bound to a hidden local before the loop, so the call runs once, the loop
// owns the result (freed when it ends), and nothing else names it — the body
// may change the list it was copied from.

test("for-of over a List a call returns", async () => {
	await build_and_check_output(
		`import System

mv struct S {
	mv Map<string, int> m
	var int n
}

func make = (int count, mv out List<int>) {
	var l = List<int>()
	for i of 0..count {
		l.push(i * 10)
	}
	return l
}

func names = (mv out List<string>) {
	var l = List<string>()
	l.push("a")
	l.push("bc")
	return l
}

func structs = (mv out List<S>) {
	var l = List<S>()
	l.push(S(Map<string, int>(), 4))
	l.push(S(Map<string, int>(), 5))
	return l
}

pub func main = () {
	var total = 0
	for v of make(3) {
		total += v
	}
	var l = List<int>()
	l.push(1)
	l.push(2)
	for v of l.copy() {
		l.push(v)
	}
	var text = ""
	for s of names() {
		text = text + s
	}
	var ns = 0
	for s of structs() {
		ns += s.n
	}
	Console.write_line("\\{total} \\{l.length} \\{text} \\{ns}")
}
`,
		"for_of_call_result",
		"30 4 abc 9\n",
		true,
		{ js: true, audit: true },
	);
});

test("for-of over a call that takes a moved List, nested", async () => {
	await build_and_check_output(
		`import System

func make = (int count, mv out List<int>) {
	var l = List<int>()
	for i of 0..count {
		l.push(i)
	}
	return l
}

func take = (mv List<int> l, mv out List<int>) {
	return l
}

pub func main = () {
	var l = make(2)
	var t = 0
	for v of take(mv l) {
		for w of make(v + 1) {
			t += w + 1
		}
	}
	Console.write_line("\\{t}")
}
`,
		"for_of_call_result_nested",
		"4\n",
		true,
		{ js: true, audit: true },
	);
});

test("an error in the iterated call is reported once", () => {
	const parsed = parse_program(`import System

func make = (int count, mv out List<int>) {
	return List<int>()
}

pub func main = () {
	for v of make("x") {
		Console.write_line("\\{v}")
	}
}
`);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"Type mismatch in param: string (expected int)",
	]);
});
