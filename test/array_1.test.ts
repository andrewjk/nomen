import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

describe("array_binding", () => {
	const batch = output_batch("array_binding");

	const opts = { audit: true, js: true };

	// Binding an existing heap `Array<T>` to a new name creates a new owner, so
	// it is spelled: `mv q` transfers the buffer, `q.copy()` duplicates it.
	describe("heap array bindings", () => {
		batch.test(
			"mv and copy bindings",
			`import System
pub func main = () {
	var Array<int> q = [7, 8]
	var c = q.copy()
	if c.length > 0 {
		c.set(0, 1)
	}
	const w = mv q
	var Array<int>? nq = null
	const n0 = nq?.copy()
	nq = [3]
	const n1 = nq?.copy()
	Console.write_line("\\{c.at_or(0, 0)} \\{w.at_or(0, 0)} \\{w.length} \\{n0 == null} \\{n1?.length ?? -1}")
}
`,
			"array_binding_mv_copy",
			"1 7 2 true 1",
			{ raw: true, ...opts },
		);

		batch.test(
			"mv bindings of owning and nested arrays",
			`import System
pub func main = () {
	var Array<string> ss = ["a" + "1", "b" + "2"]
	const ts = mv ss
	var Array<Array<int>> g = [[1, 2], [3, 4, 5]]
	const h = mv g
	Console.write_line(ts.at_or(1, "-") + " \\{h.length}")
}
`,
			"array_binding_mv_owning",
			"b2 2",
			{ raw: true, ...opts },
		);

		test("a bare binding would share the buffer", () => {
			const parsed = parse_with_imports(`var Array<int> q = [7, 8]
const w = q
var Array<int>? nq = null
var v = nq`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Binding 'q' to 'w' would share its buffer --> transfer it with `mv q`, or bind a copy (`q.copy()`)",
				"Binding 'nq' to 'v' would share its buffer --> transfer it with `mv nq`, or bind a copy (`nq?.copy()`)",
			]);
		});
	});

	// A heap `Array<string>` literal owns its rows: computed elements transfer
	// (a fresh result, or the `mv` of a heap string) or are dup'd (an `mv` of a
	// folded literal).
	describe("computed string elements", () => {
		batch.test(
			"fresh, moved and literal rows",
			`import System
pub func main = () {
	var a = "q"
	a = a + "z"
	const t = a + "r"
	const f = "x" + "y"
	var Array<string> ss = ["a" + "1", mv t, mv f, "lit"]
	Console.write_line(ss.at_or(0, "-") + ss.at_or(1, "-") + ss.at_or(2, "-") + ss.at_or(3, "-"))
}
`,
			"array_string_computed_rows",
			"a1qzrxylit",
			{ raw: true, ...opts },
		);
	});
});

describe("array_box_elements", () => {
	const batch = output_batch("array_box_elements");

	// `Array<Box<T>>`, on aarch64, C (audit leak-checked) and JS: each slot owns
	// its wrapper. `Array.with`, `set`, `copy`, `+` and `*` clone it (the
	// pointee's owned state too), so a copy is independent; the buffer destroys
	// and frees every element.

	const prelude = `import System

mv struct P {
	var int v
	mv string s
}

mv struct H {
	var Array<Box<P>> xs
}

func show = (Array<Box<P>> xs) {
	for b of xs {
		Console.write("\\{b.v}\\{b.s} ")
	}
}

func eat = (mv Array<Box<P>> xs) {
	show(xs)
}
`;

	function run(title: string, name: string, body: string, expected: string): void {
		batch.test(
			title,
			`${prelude}
func run = () {
${body}
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
			name,
			expected,
			{ raw: true, js: true, audit: true },
		);
	}

	run(
		"a literal's boxes are destroyed with the array",
		"array_box_literal",
		`	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b")), Box<P>(P(2, "c" + "d"))]
	const t = a.at(0)
	Console.write("\\{t.s} ")
	show(a)`,
		"ab 1ab 2cd \n",
	);

	run(
		"Array.with clones the seed into every slot",
		"array_box_with",
		`	var a = Array.with(Box<P>(P(1, "a" + "b")), 2)
	show(a)`,
		"1ab 1ab \n",
	);

	run(
		"set destroys the displaced box and clones the new one",
		"array_box_set",
		`	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b"))]
	a.set(0, Box<P>(P(2, "c" + "d")))
	show(a)`,
		"2cd \n",
	);

	run(
		"copy clones every box",
		"array_box_copy",
		`	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b"))]
	var b = a.copy()
	for ref x of b {
		x.v = 5
	}
	a.set(0, Box<P>(P(7, "x" + "y")))
	show(a)
	show(b)`,
		"7xy 5ab \n",
	);

	run(
		"+ and * clone the boxes",
		"array_box_ops",
		`	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b"))]
	const b = a + a
	const c = a * 2
	show(b)
	show(c)`,
		"1ab 1ab 1ab 1ab \n",
	);

	run(
		"an Array<Box<T>> struct field owns its boxes",
		"array_box_field",
		`	var h = H(Array.with(Box<P>(P(1, "a" + "b")), 2))
	h.xs.set(1, Box<P>(P(2, "c" + "d")))
	show(h.xs)
	const d = h.xs.copy()
	show(d)`,
		"1ab 2cd 1ab 2cd \n",
	);

	run(
		"an mv Array<Box<T>> param takes the buffer",
		"array_box_mv_param",
		`	const a = Array.with(Box<P>(P(1, "a" + "b")), 2)
	eat(mv a)`,
		"1ab 1ab \n",
	);

	run(
		"for ref writes through a box element",
		"array_box_for_ref",
		`	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b"))]
	for ref x of a {
		x.v = 5
	}
	show(a)`,
		"5ab \n",
	);
});

describe("array_copy", () => {
	const batch = output_batch("array_copy");

	// `Array.copy()` on aarch64, C (audit leak-checked) and JS: a new heap array
	// with its own storage; string elements get their own bytes.

	function run(title: string, name: string, program: string, expected: string): void {
		batch.test(title, `import System\n${program}`, name, expected, {
			raw: true,
			js: true,
			audit: true,
		});
	}

	describe("Array.copy", () => {
		run(
			"int and string copies are independent of the source",
			"array_copy_values",
			`
pub func main = () {
	const Array<int> a = Array.with(3, 4)
	var b = a.copy()
	if b.length > 0 {
		b.set(0, 9)
	}
	Console.write_line("\\{a.at_or(0, 0)} \\{b.at_or(0, 0)} \\{b.length}")
	const Array<string> s = Array.with("a\\x00b", 2)
	var t = s.copy()
	if t.length > 1 {
		t.set(1, "zz")
	}
	Console.write_line("\\{s.at_or(1, "?").length} " + t.at_or(1, "?") + " \\{t.at_or(0, "?").char_code_at_or(1, -1)}")
	const Array<int> e = Array.with(1, 0)
	const empty = e.copy()
	Console.write_line("\\{empty.length}")
}
`,
			"3 9 4\n3 zz 0\n0\n",
		);

		run(
			"a copy can seed or replace an owned field",
			"array_copy_fields",
			`
mv struct Holder {
	var Array<string> names
}

pub func main = () {
	const a = Holder(Array.with("x", 2))
	var b = Holder(a.names.copy())
	b.names = a.names.copy()
	const Array<string> loose = a.names.copy()
	Console.write_line("\\{b.names.length} \\{loose.length} " + b.names.at_or(1, "?"))
}
`,
			"2 2 x\n",
		);

		run(
			"a struct's synthesized copy copies its Array<T> fields",
			"array_copy_struct_copy",
			`
mv struct Roster {
	var Array<string> names
	var Array<int> scores = Array.with(1, 2)
	mv string label = "r"
}

pub func main = () {
	const a = Roster(Array.with("x", 2))
	var b = a.copy()
	if b.names.length > 0 {
		b.names.set(0, "y")
	}
	if b.scores.length > 0 {
		b.scores.set(0, 7)
	}
	Console.write_line(a.names.at_or(0, "?") + b.names.at_or(0, "?") + " \\{a.scores.at_or(0, 0)} \\{b.scores.at_or(0, 0)} \\{b.scores.length} " + b.label)
}
`,
			"xy 1 7 2 r\n",
		);

		run(
			"struct elements copy through their own copy()",
			"array_copy_structs",
			`
mv struct Tag {
	mv string s
	var int n
}

pub func main = () {
	const Array<Tag> tags = [Tag("a".to_string(), 1), Tag("b".to_string(), 2)]
	var c = tags.copy()
	if c.length > 1 {
		c.set(0, Tag("z".to_string(), 9))
		Console.write_line(tags.at(0).s + c.at(0).s + c.at(1).s + " \\{c.at(1).n} \\{c.length}")
	}
}
`,
			"azb 2 2\n",
		);

		run(
			"nested arrays copy every row",
			"array_copy_nested",
			`
mv struct Rec {
	mv string name
}

pub func main = () {
	const g = [[1, 2], [3, 4]]
	var h = g.copy()
	if h.length > 1 {
		var row = h.at(1)
		if row.length > 0 {
			row.set(0, 5)
		}
		Console.write_line("\\{g.at(1).at(0)} \\{h.at(1).at(0)} \\{h.at(0).at(1)} \\{h.length}")
	}
	const w = [["ab", "cd"], ["ef"]]
	const v = w.copy()
	if v.length > 1 {
		Console.write_line(v.at(1).at(0) + v.at(0).at(1) + " \\{v.at(0).length}")
	}
	const t = [[[1, 2], [3]], [[4]]]
	const u = t.copy()
	if u.length > 1 {
		Console.write_line("\\{u.at(0).length} \\{u.at(1).length}")
	}
	const r = [[Rec("a"), Rec("b")], [Rec("c")]]
	const q = r.copy()
	if q.length > 1 {
		Console.write_line(q.at(0).at(1).name + q.at(1).at(0).name)
	}
}
`,
			"3 5 2 2\nefcd 2\n2 1\nbc\n",
		);

		test("elements with no copy story are rejected", () => {
			const system = get_library(path.resolve("core"));
			const errors = parse(
				`import System
trait Animal {
	pub func speak = (self, out string)
}

mv struct S {
	mv Map<string, Animal> m
}

func dup = (Array<S> a) {
	const c = a.copy()
	Console.write_line("\\{c.length}")
}

pub func main = () {
}
`,
				system,
				undefined,
				{ allow_internal: true },
			).errors.map((e) => e.message);
			expect(
				errors.filter((e) => e.startsWith("copy() would share the elements' heap memory")),
			).toHaveLength(1);
		});

		// `+` / `*` lower to `add` / `mul`, which copy the elements the same way:
		// the check follows the signature (a fresh array of the receiver's
		// elements), not the name `copy`.
		for (const [expr, name] of [
			["a + a", "add"],
			["a * 2", "mul"],
		]) {
			test(`${expr} with no copy story is rejected`, () => {
				const system = get_library(path.resolve("core"));
				const errors = parse(
					`import System
trait Animal {
	pub func speak = (self, out string)
}

mv struct S {
	mv Map<string, Animal> m
}

func dup = (Array<S> a) {
	const c = ${expr}
	Console.write_line("\\{c.length}")
}

pub func main = () {
}
`,
					system,
					undefined,
					{ allow_internal: true },
				).errors.map((e) => e.message);
				expect(
					errors.filter((e) => e.startsWith(`${name}() would share the elements' heap memory`)),
				).toHaveLength(1);
			});
		}

		run(
			"a struct's copy deep-copies nested array fields",
			"array_copy_struct_deep_fields",
			`
mv struct Board {
	var Array<Array<int>> rows
	var Array<Array<string>> names
}

pub func main = () {
	const a = Board([[1, 2], [3]], [["n"]])
	const b = a.copy()
	if b.rows.length > 1 {
		if b.names.length > 0 {
			Console.write_line("\\{b.rows.at(0).at(1)} \\{b.rows.at(1).length} " + b.names.at(0).at(0))
		}
	}
}
`,
			"2 1 n\n",
		);
	});
});
