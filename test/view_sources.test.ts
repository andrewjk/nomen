import { describe, expect, test } from "vite-plus/test";

import parse_with_imports from "./parse_with_imports.ts";

// A view is invalid once anything it may point into is changed: the arguments
// of the call it came from, the field it was read from, the source of the
// struct it was copied from, or what any branch pointed it at.

function errors(source: string): string[] {
	return parse_with_imports(source).errors.map((e) => e.message);
}

const INVALID = [expect.stringMatching(/invalidated/)];

const HELPERS = `
func same = (view string s, out view string) => s

func first_of = (view string a, view string b, out view string) {
	return if a.length > 0 -> a else -> b
}

mv struct Tag {
	mv string text
}

mv struct Holder {
	mv string name
	mv string other
	mv Tag tag
	mv List<int> xs = List<int>()
	var count = 0

	func label = (self, out view string) {
		return self.name
	}

	func rename = (ref self { name }) {
		self.name = "renamed".copy()
	}

	func either = (self, view string s, out view string) {
		return if self.count > 0 -> self.name else -> s
	}
}

struct Line {
	var view string text
	var n = 0
}

mv struct Note {
	var view string text
	mv string title
}

struct Page {
	var n = 0
	var line = Line("blank")
}
`;

function main(body: string): string[] {
	return errors(`${HELPERS}
pub func main = () {
	var s = "abc".copy()
	var t = "def".copy()
	var h = Holder("n".copy(), "o".copy(), Tag("t".copy()))
	var xs = List<int>()
	xs.push(1)
${body}
}
`);
}

describe("a view returned by a call points into its arguments", () => {
	test.each([
		["a function", 'view v = same(s)\n s = "x".copy()'],
		["nested calls", 'view v = same(same(s))\n s = "x".copy()'],
		["either argument", 'view v = first_of(t, s)\n s = "x".copy()'],
		["a function value", 'const f = same\n view v = f(s)\n s = "x".copy()'],
		["a method's argument", 'view v = h.either(s)\n s = "x".copy()'],
		["a method's receiver", "view v = h.either(s)\n h.rename()"],
		["assigned later", 'var view v = t.slice(0, 0)\n v = same(s)\n s = "x".copy()'],
		["in parentheses", 'view v = (s.slice(0, 0))\n s = "x".copy()'],
		[
			"either arm",
			'view v = if t.length > 1 -> t.slice(0, 0) else -> s.slice(0, 0)\n s = "x".copy()',
		],
	])("%s", (_, body) => {
		expect(main(`${body}\n Console.write_line("\\{v.length}")`)).toEqual(INVALID);
	});

	test("a view of a list grown afterwards", () => {
		const source = `
func same = (view int xs, out view int) => xs

pub func main = () {
	var xs = List<int>()
	xs.push(7)
	view v = same(xs.slice(0, 1))
	for i of 0..1000 {
		xs.push(i)
	}
	Console.write_line("\\{v.length}")
}
`;
		expect(errors(source)).toEqual(INVALID);
		expect(
			errors(
				source
					.replace("view v = same", "const v = same")
					.replace("0, 1))", "0, 1)).length")
					.replace("v.length", "v"),
			),
		).toEqual([]);
	});

	test("a function parameter that returns a view", () => {
		const source = (change: string) => `
func run = (func (view string s, out view string) pick) {
	var s = "abc".copy()
	view v = pick(s)
	${change}
	Console.write_line("\\{v.length}")
}
`;
		expect(errors(source('s = "x".copy()'))).toEqual(INVALID);
		expect(errors(source('Console.write_line("\\{s}")'))).toEqual([]);
	});

	test("a lent fallback", () => {
		const body = (change: string) => `
	const names = List<string>()
	const name = names.at_or(0, s)
	${change}
	Console.write_line(name)`;
		expect(main(body('s = "x".copy()'))).toEqual(INVALID);
		expect(main(body('t = "x".copy()'))).toEqual([]);
	});

	test("a slice passed through a call beside a ref to its source", () => {
		const source = (arg: string) => `
func same = (view int xs, out view int) => xs

func grow = (ref List<int> dst, view int src) {
	for i of 0..1000 {
		dst.push(i)
	}
	Console.write_line("\\{src.length}")
}

pub func main = () {
	var xs = List<int>()
	var ys = List<int>()
	xs.push(7)
	ys.push(7)
	grow(ref xs, same(${arg}.slice(0, 1)))
}
`;
		expect(errors(source("xs"))).toEqual([expect.stringMatching(/^Aliasing: 'src' points into/)]);
		expect(errors(source("ys"))).toEqual([]);
	});

	test("a view can't leave the scope of an argument", () => {
		const body = (local: string) => `
	var view v = same(t)
	if t.length > 1 {
		var inner = "in".copy()
		v = same(${local})
		Console.write_line("\\{inner}")
	}
	Console.write_line("\\{v.length}")`;
		expect(main(body("inner"))).toEqual([expect.stringMatching(/^borrow escapes its scope/)]);
		expect(main(body("s"))).toEqual([]);
	});

	test("a lookup's key isn't lent", () => {
		expect(
			main(`
	const names = Map<string, string>()
	const name = names.get_or(s, "none")
	s = "x".copy()
	Console.write_line(name)`),
		).toEqual([]);
	});

	test.each([
		["a literal", 'view v = same("lit")\n s = "x".copy()'],
		["another variable changes", 'view v = same(t)\n s = "x".copy()'],
		["taken again", 'var view v = same(s)\n s = "x".copy()\n v = same(s)'],
		[
			"used up in one statement",
			'view v = same(t)\n Console.write_line("\\{same(s)}")\n s = "x".copy()',
		],
	])("valid: %s", (_, body) => {
		expect(main(`${body}\n Console.write_line("\\{v.length}")`)).toEqual([]);
	});
});

describe("storing a field invalidates views of what it held", () => {
	test.each([
		["from a method", 'view v = h.label()\n h.name = "x".copy()'],
		["from a slice", 'view v = h.name.slice(0, 0)\n h.name = "x"'],
		["added to", 'view v = h.label()\n h.name += "x"'],
		["a list field", "view v = h.xs.slice(0, 0)\n h.xs = List<int>()"],
		["a field below", 'view v = h.tag.text.slice(0, 0)\n h.tag.text = "x".copy()'],
		["the struct around it", 'view v = h.tag.text.slice(0, 0)\n h.tag = Tag("x".copy())'],
		["a view of the view", 'view w = h.label()\n view v = w.slice(0, 0)\n h.name = "x".copy()'],
		["in a branch", 'view v = h.label()\n if s.length > 1 {\n h.name = "x".copy()\n }'],
		[
			"held in a struct",
			'const l = Line(h.name.slice(0, 0))\n h.name = "x".copy()\n const v = l.text',
		],
	])("%s", (_, body) => {
		const read = body.includes("const v = l.text")
			? body.replace("const v = l.text", 'Console.write_line("\\{l.text.length}")')
			: `${body}\n Console.write_line("\\{v.length}")`;
		expect(main(read)).toEqual(INVALID);
	});

	test("later in a loop", () => {
		expect(
			main(`
	view v = h.label()
	for i of 0..3 {
		Console.write_line("\\{v.length}")
		h.name = "pass \\{i}"
	}`),
		).toEqual([expect.stringMatching(/invalidated later in this loop/)]);
	});

	test("in a method, through self", () => {
		const source = (field: string) => `
mv struct Pair {
	mv string a
	mv string b

	func change = (ref self) {
		view v = self.a.slice(0, 0)
		self.${field} = "x".copy()
		Console.write_line("\\{v.length}")
	}
}
`;
		expect(errors(source("a"))).toEqual(INVALID);
		expect(errors(source("b"))).toEqual([]);
	});

	test.each([
		["a slice of another field", 'view v = h.name.slice(0, 0)\n h.other = "x".copy()'],
		[
			"a struct over another field",
			'const l = Line(h.name.slice(0, 0))\n h.other = "x".copy()\n view v = l.text',
		],
		["a scalar field", "view v = h.label()\n h.count = 2"],
		[
			"read first",
			'view w = h.label()\n Console.write_line("\\{w.length}")\n h.name = "x".copy()\n view v = h.label()',
		],
		["copied first", 'const v = h.label().to_string()\n h.name = "x".copy()'],
	])("valid: %s", (_, body) => {
		expect(main(`${body}\n Console.write_line("\\{v.length}")`)).toEqual([]);
	});
});

describe("a copied struct's views have the source's sources", () => {
	const NOTE = 'var a = Note(s.slice(0, 0), "t".copy())\n';
	test.each([
		["a copy", `${NOTE} var b = a.copy()\n s = "x".copy()`],
		["a copy of a copy", `${NOTE} var b = a.copy().copy()\n s = "x".copy()`],
		["a copy of a new struct", 'var b = Note(s.slice(0, 0), "t".copy()).copy()\n s = "x".copy()'],
		["a copy made too late", `${NOTE} s = "x".copy()\n var b = a.copy()`],
		["an assigned copy", `${NOTE} var b = Note("u", "u".copy())\n b = a.copy()\n s = "x".copy()`],
		[
			"a switch's arm",
			'const l = Line(s.slice(0, 0))\n const b = switch {\n case t.length > 1 -> l\n case _ -> Line("z")\n }\n s = "x".copy()',
		],
	])("%s", (_, body) => {
		expect(main(`${body}\n Console.write_line("\\{b.text.length}")`)).toEqual([
			expect.stringMatching(/^view field 'text' was invalidated/),
		]);
	});

	test("a view read out of the struct", () => {
		expect(
			main(`
	const l = Line(s.slice(0, 0))
	view v = l.text
	s = "x".copy()
	Console.write_line("\\{v.length}")`),
		).toEqual(INVALID);
	});

	test("a struct inside a struct", () => {
		const body = (changed: string) => `
	var page = Page()
	page.line = Line(s.slice(0, 0))
	${changed} = "x".copy()
	Console.write_line("\\{page.line.text.length}")`;
		expect(main(body("s"))).toEqual([expect.stringMatching(/^view field 'text' was inval/)]);
		expect(main(body("t"))).toEqual([]);
	});

	test.each([
		["another source changes", `${NOTE} var b = a.copy()\n t = "x".copy()`],
		["given a new value", `${NOTE} var b = a.copy()\n b = Note("u", "u".copy())\n s = "x".copy()`],
	])("valid: %s", (_, body) => {
		expect(main(`${body}\n Console.write_line("\\{b.text.length}")`)).toEqual([]);
	});

	test("valid: a field that isn't a view", () => {
		expect(
			main(`${NOTE}
	var b = a.copy()
	s = "x".copy()
	Console.write_line("\\{b.title}")`),
		).toEqual([]);
	});
});

describe("a view set in a branch or a loop", () => {
	const both = (change: string) => `
	var view v = s.slice(0, 0)
	if h.count > 0 {
		v = t.slice(0, 0)
	}
	${change} = "x".copy()
	Console.write_line("\\{v.length}")`;

	test("has the owners of both paths", () => {
		expect(main(both("s"))).toEqual(INVALID);
		expect(main(both("t"))).toEqual(INVALID);
	});

	test.each([
		["for i of 0..h.count {", "}"],
		["while h.count > 0 {\n h.count -= 1", "}"],
		["for i of 0..h.count {", "break\n }"],
		["match h.count {\n case 1 {", "}\n case _ {\n }\n }"],
		["switch {\n case h.count > 1 {", "}\n }"],
	])("%s … %s", (open, close) => {
		expect(
			main(`
	var view v = s.slice(0, 0)
	${open}
		v = t.slice(0, 0)
	${close}
	t = "x".copy()
	Console.write_line("\\{v.length}")`),
		).toEqual(INVALID);
	});

	test("a struct's view field", () => {
		expect(
			main(`
	var l = Line(s.slice(0, 0))
	if h.count > 0 {
		l.text = t.slice(0, 0)
	}
	t = "x".copy()
	Console.write_line("\\{l.text.length}")`),
		).toEqual(INVALID);
	});

	test("valid: taken again on every path", () => {
		expect(
			main(`
	var view v = s.slice(0, 0)
	s = "x".copy()
	if h.count > 0 {
		v = t.slice(0, 0)
	} else {
		v = s.slice(0, 0)
	}
	Console.write_line("\\{v.length}")`),
		).toEqual([]);
	});

	test("valid: no path left it pointing there", () => {
		expect(
			main(`
	var view v = s.slice(0, 0)
	if h.count > 0 {
		v = t.slice(0, 0)
	} else {
		v = t.slice(0, 1)
	}
	s = "x".copy()
	Console.write_line("\\{v.length}")`).filter((m) => !m.startsWith("Parameter constraint")),
		).toEqual([]);
	});

	test("valid: the branch that changed it returned", () => {
		expect(
			main(`
	view v = s.slice(0, 0)
	if h.count > 0 {
		s = "x".copy()
		return
	}
	Console.write_line("\\{v.length}")`),
		).toEqual([]);
	});
});

describe("a view field retaken in a loop", () => {
	test("its new owner changes at the top of the body", () => {
		expect(
			errors(`
struct Line {
	var view string text
}
pub func main = () {
	var s = "abc \\{1}"
	var t = "x"
	var line = Line(s.slice(0, s.length))
	for i of 0..3 {
		t = "new \\{i}"
		Console.write_line("\\{line.text}")
		line.text = t.slice(0, t.length)
	}
}
`),
		).toEqual([expect.stringMatching(/invalidated later in this loop/)]);
	});

	test("the whole struct is replaced", () => {
		expect(
			errors(`
struct Line {
	var view string text
}
pub func main = () {
	var s = "abc \\{1}"
	var t = "x"
	var line = Line(s.slice(0, s.length))
	var i = 0
	while i < 3 {
		t = "new \\{i}"
		Console.write_line("\\{line.text}")
		line = Line(t.slice(0, t.length))
		i += 1
	}
}
`),
		).toEqual([expect.stringMatching(/invalidated later in this loop/)]);
	});

	test("valid: the owner changes before the field is retaken", () => {
		expect(
			errors(`
struct Line {
	var view string text
}
pub func main = () {
	var s = "abc \\{1}"
	var t = "x"
	var line = Line(s.slice(0, s.length))
	for i of 0..3 {
		Console.write_line("\\{line.text}")
		t = "new \\{i}"
		line.text = t.slice(0, t.length)
	}
	Console.write_line("\\{line.text}")
}
`),
		).toEqual([]);
	});
});

describe("the owner is moved", () => {
	test("into a call", () => {
		expect(
			errors(`
func eat = (mv string s) {
	Console.write_line(s)
}
pub func main = () {
	var s = "abc \\{1}"
	view v = s.slice(0, s.length)
	eat(mv s)
	Console.write_line("\\{v}")
}
`),
		).toEqual([expect.stringMatching(/invalidated/)]);
	});

	test("into a list", () => {
		expect(
			errors(`
pub func main = () {
	var s = "abc \\{1}"
	var xs = List<string>()
	view v = s.slice(0, s.length)
	xs.push(mv s)
	xs.clear()
	Console.write_line("\\{v}")
}
`),
		).toEqual([expect.stringMatching(/invalidated/)]);
	});

	test("into another variable", () => {
		expect(
			errors(`
pub func main = () {
	var s = "abc \\{1}"
	view v = s.slice(0, s.length)
	var t = mv s
	t = "other"
	Console.write_line("\\{v}")
}
`),
		).toEqual([expect.stringMatching(/invalidated/)]);
	});

	test("valid: the view was read before", () => {
		expect(
			errors(`
func eat = (mv string s) {
	Console.write_line(s)
}
pub func main = () {
	var s = "abc \\{1}"
	view v = s.slice(0, s.length)
	Console.write_line("\\{v}")
	eat(mv s)
}
`),
		).toEqual([]);
	});

	test("valid: a container that can't hold the result isn't its owner", () => {
		expect(
			errors(`
func firsts = (view int xs, List<string> names, out view int) {
	return xs
}
pub func main = () {
	var xs = [1, 2, 3]
	var names = List<string>()
	view v = firsts(xs.slice(0, xs.length), names)
	names.push("a")
	Console.write_line("\\{v.length}")
}
`),
		).toEqual([]);
	});
});
