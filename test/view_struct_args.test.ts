import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";
import { parse_program } from "./parse_with_imports.ts";

// A struct with `view` fields points into its caller's storage. A function may
// read one, as a plain parameter, and return one that points into what it was
// lent, but nothing may keep it, or a view taken from it, for longer than what
// it points into.

const LINE = `
struct Line {
	var view string text
	var hits = 0

	func show = (self) {
		Console.write("\\{self.text.to_string()}/\\{self.hits} ")
	}

	func measure = (self, ref string s, out int) {
		s = "changed" + s
		return self.text.length
	}
}
`;

function errors(top: string, body: string): string[] {
	const source = `
import System
${LINE}
${top}
pub func main = (Init init) {
	var doc = "name other".to_string() + init.args.length.to_string()
	if doc.length >= 4 {
		var line = Line(doc.slice(0, 4))
		${body}
	}
}
`;
	return parse_program(source).errors.map((e) => e.message);
}

const ESCAPES = [expect.stringMatching(/borrow escapes its scope/)];
const NOT_HERE = [expect.stringMatching(/scope-local/)];
const ALIASED = [expect.stringMatching(/^Aliasing: '\w+' points into 'doc'/)];
const STALE = [expect.stringMatching(/invalidated/)];

describe("passing a struct with view fields", () => {
	const batch = output_batch("view_struct_args");

	batch.test(
		"a function reads it, and hands it on",
		`
${LINE}
func inner = (Line l, out int) {
	return l.text.length + l.hits
}
func outer = (int before, Line l, out int) {
	l.show()
	return before + inner(l) * 2
}
var doc = "name other".to_string()
if doc.length >= 10 {
	var line = Line(doc.slice(0, 4))
	Console.write("\\{outer(1, line)} ")
	line.hits = 3
	line.text = doc.slice(5, 10)
	Console.write("\\{outer(1, line)} ")
	Console.write("\\{inner(Line(doc.slice(1, 3)))}")
}
`,
		"view_struct_args_read",
		"name/0 9 other/3 17 2",
	);

	batch.test(
		"methods, generics and function values take it too",
		`
${LINE}
struct Total {
	var sum = 0
	func add = (ref self, Line l) {
		self.sum += l.text.length
	}
}
func count<T> = (T a, T b, out int) => 2
func each = (Line a, Line b, func (Line) visit) {
	visit(a)
	visit(b)
}
var doc = "name other".to_string()
if doc.length >= 10 {
	const a = Line(doc.slice(0, 4))
	const b = Line(doc.slice(5, 10))
	var total = Total()
	total.add(a)
	total.add(b)
	Console.write("\\{total.sum} \\{count(a, b)} ")
	each(a, b, func (l) {
		l.show()
	})
}
`,
		"view_struct_args_methods",
		"9 2 name/0 other/0 ",
	);

	test("a parameter that could keep or change it is rejected", () => {
		expect(errors(`func f = (ref Line l) { l.hits += 1 }`, `f(ref line)`)).toEqual(NOT_HERE);
		expect(errors(`func f = (Line? l) { }`, `f(line)`)).toEqual(NOT_HERE);
		expect(errors(`func f = (...Line l) { }`, `f(line, line)`)).toContainEqual(NOT_HERE[0]);
		expect(errors(`struct Wrap { var Line line }`, `const w = Wrap(line)`)).toEqual(NOT_HERE);
		expect(errors(`func f = (ref List<Line> xs, Line l) { xs.push(l) }`, ``)).toEqual(NOT_HERE);
	});

	test("the function can't return it, or a view from it", () => {
		expect(errors(`func f = (Line l, out view string) { return l.text }`, ``)).toEqual([
			expect.stringMatching(/cannot return a borrowed reference/),
		]);
		expect(errors(`func f = (Line l, out Line) { return l }`, ``)).toEqual([
			expect.stringMatching(/its 'view' field\(s\) borrow from this scope/),
		]);
	});

	test("the function can't store it, or a view from it", () => {
		const g = `var kept = Line("lit")\n`;
		expect(errors(`${g}func f = (Line l) { kept = l }`, ``)).toEqual(ESCAPES);
		expect(errors(`${g}func f = (Line l) { kept.text = l.text }`, ``)).toEqual(ESCAPES);
		expect(
			errors(
				`${g}func f = (Line l) {
	var copy = l
	kept = copy
}`,
				``,
			),
		).toEqual(ESCAPES);
	});

	test("a call can't change what it points into", () => {
		const f = `func f = (ref string s, Line l) { s = "changed" + s }`;
		expect(errors(f, `f(ref doc, line)`)).toEqual(ALIASED);
		const g = `func g = (Line l, ref string s) { s = "changed" + s }`;
		expect(errors(g, `g(Line(doc.slice(0, 4)), ref doc)`)).toEqual(ALIASED);
		expect(errors(f, `var other = "x".copy()\nf(ref other, line)`)).toEqual([]);
		expect(errors(``, `line.measure(ref doc)`)).toEqual(ALIASED);
	});

	test("it can't be passed, or called on, once its source has changed", () => {
		const f = `func f = (Line l) { l.show() }`;
		expect(errors(f, `doc = "z" + doc\nf(line)`)).toEqual(STALE);
		expect(errors(f, `doc = "z" + doc\nline.show()`)).toEqual(STALE);
		expect(errors(f, `for i of 0..3 {\nf(line)\ndoc = "z" + doc\n}`)).toEqual(STALE);
		expect(errors(f, `for i of 0..3 {\nline.show()\ndoc = "z" + doc\n}`)).toEqual(STALE);
		expect(errors(f, `doc = "z" + doc\nline = Line("lit")\nf(line)`)).toEqual([]);
	});

	test("a closure can't capture it", () => {
		expect(errors(``, `var func () f = func () {\nline.show()\n}\nf()`)).toEqual([
			expect.stringMatching(/Cannot capture 'line' in a closure/),
		]);
	});

	test("a task can't take it", () => {
		expect(errors(`func f = (Line l) { l.show() }`, `async {\nThread(f(line)).start()\n}`)).toEqual(
			[expect.stringMatching(/cannot pass a 'Line' to a task/)],
		);
	});
});

describe("storing a view argument", () => {
	function put(params: string, body: string): string[] {
		return errors(
			`struct Keep {
	var view string text
	func put = (${params}) {
		${body}
	}
}`,
			``,
		);
	}

	test("a method can't store one in its struct", () => {
		expect(put(`ref self, view string v`, `self.text = v`)).toEqual(ESCAPES);
		expect(put(`ref self, view string v`, `view w = v\nself.text = w`)).toEqual(ESCAPES);
		expect(put(`ref self, view string v`, `self = Keep(v)`)).toEqual(ESCAPES);
		expect(put(`ref self, view string v`, `var o = Keep(v)\nself.text = o.text`)).toEqual(ESCAPES);
		const slice = `if v.length >= 2 {\nself.text = v.slice(0, 2)\n}`;
		expect(put(`ref self, string v`, slice)).toEqual(ESCAPES);
		expect(put(`ref Keep other, view string v`, `other.text = v`)).toEqual(ESCAPES);
	});

	test("it can store a literal, or part of what it had", () => {
		expect(put(`ref self`, `self.text = "lit"`)).toEqual([]);
		const cut = `if self.text.length >= 2 {\nself.text = self.text.slice(0, 2)\n}`;
		expect(put(`ref self`, cut)).toEqual([]);
	});

	test("a constructor can store its view parameters, but nothing of its own", () => {
		const init = (params: string, body: string) =>
			errors(
				`struct Keep {
	var view string text = "none"
	func #init = (ref self, ${params}) {
		${body}
	}
}`,
				``,
			);
		const slice = (name: string) => `if ${name}.length >= 2 {\nself.text = ${name}.slice(0, 2)\n}`;
		expect(init(`view string v`, `self.text = v`)).toEqual([]);
		expect(init(`string v`, slice("v"))).toEqual(ESCAPES);
		expect(init(`view string v`, `var own = v + "x"\n${slice("own")}`)).toEqual(ESCAPES);
	});

	test("a local view of a view parameter can be returned", () => {
		const same = `func same = (view string v, out view string) {\nview w = v\nreturn w\n}`;
		expect(errors(same, `Console.write(same(line.text).to_string())`)).toEqual([]);
	});
});

// A struct of views, numbers and flags has no storage to lend, so what its
// methods return points where its own views do.
describe("a cursor over text", () => {
	const SPLIT = `
struct Split {
	var view string text
	var at = 0
	var done = false

	func next = (ref self {}, out view string) {
		const start = self.at
		var end = self.text.index_of_from(",", start)
		if end < 0 {
			end = self.text.length
			self.done = true
		}
		self.at = end + 1
		if start >= 0 && start <= self.text.length && end >= start && end <= self.text.length {
			return self.text.slice(start, end)
		}
		return ""
	}
}
`;
	const batch = output_batch("view_cursor");

	batch.test(
		"earlier views stay good while it moves on, and after it is gone",
		`
${SPLIT}
var csv = "ann,3,blue".copy()
var view string last = ""
if csv.length > 0 {
	var fields = Split(csv)
	view name = fields.next()
	view count = fields.next()
	last = fields.next()
	Console.write("\\{name.to_string()} \\{count.to_string()} \\{fields.done} ")
}
Console.write(last.to_string())
`,
		"view_cursor_moves",
		"ann 3 true blue",
	);

	test("changing the text ends them, whichever call they came from", () => {
		const after = (change: string) =>
			errors(
				SPLIT,
				`var fields = Split(doc)
view first = fields.next()
view second = fields.next()
${change}
Console.write("\\{first.length} \\{second.length}")`,
			);
		expect(after(``)).toEqual([]);
		expect(after(`doc = "z" + doc`)).toEqual([STALE[0], STALE[0]]);
	});

	test("one that owns memory still lends its own", () => {
		const own = `
mv struct Reader {
	var view string text
	mv string buffer
	func fill = (ref self) {
		self.buffer = self.buffer + "x"
	}
	func all = (self, out view string) {
		return self.buffer
	}
}
`;
		expect(
			errors(
				own,
				`var r = Reader(doc, "abc".copy())
view all = r.all()
r.fill()
Console.write("\\{all.length}")`,
			),
		).toEqual(STALE);
	});
});

describe("returning a struct with view fields", () => {
	const batch = output_batch("view_struct_returns");
	const CUT = `
func cut = (view string text, int end, out Line) {
	if end >= 0 && end <= text.length {
		return Line(text.slice(0, end))
	}
	return Line("none")
}
mv struct Doc {
	mv string text
	func first = (self, out Line) => cut(self.text, 4)
	func grow = (ref self) {
		self.text = "q" + self.text
	}
}
`;

	batch.test(
		"it borrows from self or a view parameter",
		`
${LINE}
${CUT}
func pick = (bool first, view string a, view string b, out Line) {
	return if first -> cut(a, 1) else -> cut(b, 2)
}
const doc = "name other".to_string()
const line = cut(doc, 4)
line.show()
const own = Doc(doc.copy())
const l = own.first()
l.show()
pick(true, "ab", doc).show()
pick(false, "ab", doc).show()
Console.write_line("\\{cut(doc, 99).text.to_string()}")
`,
		"view_struct_args_returned",
		"name/0 name/0 a/0 na/0 none\n",
	);

	const LOCAL = [expect.stringMatching(/its 'view' field\(s\) borrow from this scope/)];

	test("one that borrows from the function's own variables is an error", () => {
		const bodies = [
			`var own = s + "x"\nreturn cut(own, 2)`,
			`var own = s + "x"\nconst l = cut(own, 2)\nreturn l`,
			`const own = Doc(s.to_string())\nreturn own.first()`,
			`var own = s + "x"\nreturn if s.length > 3 -> cut(s, 1) else -> cut(own, 1)`,
		];
		for (const body of bodies) {
			expect(errors(`${CUT}\nfunc bad = (view string s, out Line) {\n${body}\n}`, "")).toEqual(
				LOCAL,
			);
		}
		for (const param of ["string s", "Line l"]) {
			const value = param === "Line l" ? "l" : "cut(s, 1)";
			const top = `${CUT}\nfunc bad = (${param}, out Line) {\nreturn ${value}\n}`;
			expect(errors(top, "")).toEqual(LOCAL);
		}
	});

	test("one can't be returned in a nullable or an array", () => {
		for (const type of ["Line?", "Array<Line>"]) {
			const top = `func bad = (view string s, out ${type}) {\ntodo("later")\n}`;
			expect(errors(top, "")).toEqual(NOT_HERE);
		}
	});

	test("the caller's result borrows from what it passed", () => {
		const change = `doc = "q" + doc`;
		expect(errors(CUT, `const l = cut(doc, 2)\n${change}\nl.show()`)).toEqual(STALE);
		expect(
			errors(CUT, `view t = cut(doc, 2).text\n${change}\nConsole.write(t.to_string())`),
		).toEqual(STALE);
		expect(errors(CUT, `var d = Doc(doc.copy())\nconst l = d.first()\nd.grow()\nl.show()`)).toEqual(
			STALE,
		);
		expect(errors(CUT, `{\nconst own = doc + "x"\nline = cut(own, 2)\n}\nline.show()`)).toEqual(
			ESCAPES,
		);
	});
});
