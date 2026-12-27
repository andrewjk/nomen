import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// A `view` in a tuple is tied to what it points into, as in a struct's field.

const codes = (source: string): string[] =>
	parse_program(`import System\n\n${source}\npub func main = () {\n}\n`).errors.map((e) => e.code);

describe("a tuple's view can't outlive its source", () => {
	test.each([
		[
			"an element after its source changed",
			"view_field_invalidated",
			`func f = () {
	var s = "ab".copy()
	const t = [s.slice(0, 0), 1]
	s = "cd".copy()
	Console.write_line("\\{t._0.length}")
}
`,
		],
		[
			"a view variable",
			"view_field_invalidated",
			`func f = () {
	var s = "ab".copy()
	view line = s.slice(0, 0)
	const t = [line, 1]
	s = "cd".copy()
	Console.write_line("\\{t._0.length}")
}
`,
		],
		[
			"a nested tuple",
			"view_field_invalidated",
			`func f = () {
	var s = "ab".copy()
	const t = [[s.slice(0, 0), 1], true]
	s = "cd".copy()
	Console.write_line("\\{t._0._0.length}")
}
`,
		],
		[
			"a struct with a view",
			"view_field_invalidated",
			`struct V {
	var view string a
	var int b
}
func f = () {
	var s = "ab".copy()
	const t = [V(s.slice(0, 0), 1), true]
	s = "cd".copy()
	Console.write_line("\\{t._0.a.length}")
}
`,
		],
		[
			"a declared type",
			"view_field_invalidated",
			`func f = () {
	var s = "ab".copy()
	const [view string, view string] t = [s.slice(0, 0), "x"]
	s = "cd".copy()
	Console.write_line("\\{t._0.length}")
}
`,
		],
		[
			"a nullable tuple",
			"view_field_invalidated",
			`func f = () {
	var s = "ab".copy()
	const [view string, int]? t = [s.slice(0, 0), 1]
	s = "cd".copy()
	if t != null {
		Console.write_line("\\{t._0.length}")
	}
}
`,
		],
		[
			"a copy of the tuple",
			"view_field_invalidated",
			`func f = () {
	var s = "ab".copy()
	const t = [s.slice(0, 0), 1]
	const u = t
	s = "cd".copy()
	Console.write_line("\\{u._0.length}")
}
`,
		],
		[
			"a slice of a list",
			"view_field_invalidated",
			`func f = () {
	var xs = List<int>()
	xs.push(1)
	const t = [xs.slice(0, 0), true]
	xs.push(2)
	Console.write_line("\\{t._0.length}")
}
`,
		],
		[
			"a view read out of the tuple",
			"borrow_invalidated_mutation",
			`func f = () {
	var s = "ab".copy()
	const t = [s.slice(0, 0), 1]
	view a = t._0
	s = "cd".copy()
	Console.write_line("\\{a.length}")
}
`,
		],
		[
			"the next pass of a loop",
			"borrow_invalidated_mutation",
			`func f = () {
	var s = "ab".copy()
	var t = [s.slice(0, 0), 1]
	for i of 0 .. 3 {
		Console.write_line("\\{t._0.length} \\{i}")
		s = "cd".copy()
	}
}
`,
		],
		[
			"a source in an inner scope",
			"borrow_escapes_scope_constructed",
			`func f = () {
	var t = ["x".slice(0, 0), 1]
	if true {
		const s = "ab".copy()
		t = [s.slice(0, 0), 2]
	}
	Console.write_line("\\{t._0.length}")
}
`,
		],
		[
			"a view in an owned slot",
			"cannot_pass_view",
			`func g = (mv [string, int] t) { Console.write_line(t._0) }
func f = () {
	const s = "ab".copy()
	g([s.slice(0, 0), 1])
}
`,
		],
	])("%s", (_, code, source) => {
		expect(codes(source)).toEqual([code]);
	});
});

describe("accepted", () => {
	test.each([
		[
			"a read before the source changes",
			`func f = () {
	var s = "ab".copy()
	const t = [s.slice(0, 0), 1]
	Console.write_line("\\{t._0.length}")
	s = "cd".copy()
}
`,
		],
		[
			"another element",
			`func f = () {
	var s = "ab".copy()
	const t = [s.slice(0, 0), 1]
	s = "cd".copy()
	Console.write_line("\\{t._1}")
}
`,
		],
		[
			"a view of something else",
			`func f = () {
	var s = "ab".copy()
	const u = "ef".copy()
	const [view string, view string] t = [s.slice(0, 0), u.slice(0, 0)]
	s = "cd".copy()
	Console.write_line("\\{t._1.length}")
}
`,
		],
		[
			"an owned value in a view element",
			`func g = ([view string, int] t) { Console.write_line("\\{t._0.length}") }
func f = () {
	const own = "x".copy()
	g([own, 1])
	Console.write_line(own)
}
`,
		],
	])("%s", (_, source) => {
		expect(codes(source)).toEqual([]);
	});
});

const { test: run } = output_batch("tuple_views");

run(
	"tuples of views, beside tuples of owned strings",
	`import System

struct V {
	var view string a
	var int b
}

pub func main = () {
	const s = "abcdef".copy()
	if s.length > 3 {
		const v = [s.slice(1, 3), 2]
		const own = ["x".copy() + "y", 1]
		const n = [[s.slice(0, 2), 1], "q".copy() + "r"]
		const p = [V(s.slice(2, 3), 5), true]
		const [view string, int] t = ["temp".copy() + "s", 1]
		Console.write("\\{v._0.to_string()} \\{v._1} \\{own._0} \\{n._0._0.to_string()} \\{n._1} ")
		Console.write_line("\\{p._0.a.to_string()} \\{p._0.b} \\{t._0.to_string()}")
	}
}
`,
	"tuple_views",
	"bc 2 xy ab qr c 5 temps",
	{ raw: true, js: true },
);
