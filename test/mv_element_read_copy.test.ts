import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Reading an element of an array of `mv` structs (`const s = a.at(0)`, a
// chained `a.at(0).m.get_or(...)`, `s = a.at(1)`, `return xs.at(0)`) used
// to bind a bitwise image of the slot: the new owner shared the element's
// Map and freed it a second time at scope exit (AUDIT-STALE-FREE), and a
// write through it showed in the array. The owner now takes a deep copy.

const S = `mv struct S {
	mv Map<string, int> m
}`;

test("binding an array element copies it", async () => {
	await build_and_check_output(
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	var s = a.at(0)
	s.m.set("b", 2)
	Console.write_line("\\{s.m.get_or("b", 0)} \\{a.at(0).m.get_or("b", 0)} \\{a.at(1).m.get_or("a", 0)}")
}
`,
		"mv_element_read_stack",
		"2 0 1\n",
		true,
		{ js: true, audit: true },
	);
});

test("binding a heap Array element copies it", async () => {
	await build_and_check_output(
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	var b = Array<S>.with(S(m.copy()), 2)
	const s = b.at(1)
	Console.write_line("\\{s.m.get_or("a", 0)} \\{b.at(0).m.get_or("a", 0)}")
}
`,
		"mv_element_read_heap",
		"1 1\n",
		true,
		{ js: true, audit: true },
	);
});

test("binding a List element after a later push", async () => {
	await build_and_check_output(
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	var l = List<S>()
	l.push(S(m.copy()))
	const s = l.at(0)
	l.push(S(m.copy()))
	Console.write_line("\\{s.m.get_or("a", 0)} \\{l.length}")
}
`,
		"mv_element_read_list",
		"1 2\n",
		true,
		{ js: true, audit: true },
	);
});

test("assigning an array element copies it", async () => {
	await build_and_check_output(
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	var s = S(Map<string, int>())
	s = a.at(1)
	Console.write_line("\\{s.m.get_or("a", 0)}")
}
`,
		"mv_element_read_assign",
		"1\n",
		true,
		{ js: true, audit: true },
	);
});

test("returning an array element copies it", async () => {
	await build_and_check_output(
		`import System

${S}

func pick = (S[] xs: xs.length == 2, mv out S) {
	return xs.at(0)
}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	const s = pick(a)
	Console.write_line("\\{s.m.get_or("a", 0)}")
}
`,
		"mv_element_read_return",
		"1\n",
		true,
		{ js: true, audit: true },
	);
});
