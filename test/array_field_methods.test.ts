import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A fixed-size array stored inline in a struct field has no length word in
// front of it. The Array methods that read the length (`copy`, `at_or`,
// `at_end`, `+`, `*`) used to get the field's first element as their
// receiver on aarch64 and a bare element pointer on C; both crashed.

const holder = `struct Holder {
	var int[3] xs
}

struct Outer {
	var Holder inner
}`;

test("array methods on an inline array field", async () => {
	await build_and_check_output(
		`import System

${holder}

pub func main = () {
	var h = Holder([1, 2, 3])
	var int[3] b = h.xs.copy()
	b.set(0, 9)
	Console.write_line("\\{h.xs.at(0)} \\{b.at(0)} \\{b.at(2)} \\{b.length}")
	Console.write_line("\\{h.xs.first()} \\{h.xs.at_end()} \\{h.xs.at_or(5, 7)} \\{h.xs.at_or(1, 7)}")
	view v = h.xs.slice(1, 3)
	Console.write_line("\\{v.length} \\{v.at(0)}")
}
`,
		"array_field_methods",
		"1 9 3 3\n1 3 7 2\n2 2\n",
		true,
		{ js: true, audit: true },
	);
});

test("array operators on an inline array field", async () => {
	await build_and_check_output(
		`import System

${holder}

pub func main = () {
	var o = Outer(Holder([1, 2, 3]))
	var a = [4, 5]
	const c = o.inner.xs + a
	const d = a + o.inner.xs
	const e = o.inner.xs * 2
	Console.write_line("\\{c.length} \\{d.length} \\{e.length}")
	const f = o.inner.xs.copy()
	Console.write_line("\\{f.length}")
}
`,
		"array_field_operators",
		"5 5 6\n3\n",
		true,
		{ js: true, audit: true },
	);
});

test("binding a long inline array field copies it", async () => {
	await build_and_check_output(
		`import System

struct Grid {
	var int[100] cells
}

pub func main = () {
	var g = Grid(Array.with(0, 100))
	var c = g.cells
	c.set(99, 5)
	Console.write_line("\\{g.cells.at(99)} \\{c.at(99)} \\{c.length}")
}
`,
		"array_field_long_binding",
		"0 5 100\n",
		true,
		{ js: true, audit: true },
	);
});
