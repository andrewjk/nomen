import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_program } from "./parse_with_imports";

const batch = output_batch("nested_arrays");

/**
 * Nested arrays (`int[][]`, `Array<Array<int>>`, `[[1, 2], [3, 4]]`, and
 * deeper chains `int[][][]`).
 *
 * A nested array is HEAP-OF-POINTERS at every level: each level is a heap
 * `Array_<T>`-shaped buffer whose slots are `Array_<T>*` row pointers (the
 * innermost level holds scalars/owning values). A nested array value is a
 * single pointer — returnable, storable in struct fields, passable as a
 * parameter (a borrow). Owning inner elements (strings, mv structs) are
 * allowed; the destroy walks reclaim the rows recursively.
 */
describe("nested arrays", () => {
	batch.test(
		"inferred nested read",
		`
var g = [[1, 2], [3, 4]]
Console.write("\\{g.at(1).at(0)} \\{g.at(0).at(1)}")
`,
		"nested_infer",
		"3 2",
	);

	batch.test(
		"annotated int[][] read + lengths",
		`
var int[][] g = [[1, 2], [3, 4]]
Console.write("\\{g.length} \\{g.at(0).length} \\{g.at(1).length}")
`,
		"nested_annot",
		"2 2 2",
	);

	batch.test(
		"Array<Array<int>> spelling",
		`
var Array<Array<int>> g = [[5, 6]]
Console.write("\\{g.at(0).at(1)}")
`,
		"nested_alias",
		"6",
	);

	batch.test(
		"mixed inner lengths",
		`
var g = [[1, 2, 3], [4]]
Console.write("\\{g.at(0).length} \\{g.at(1).length} \\{g.at(1).at(0)}")
`,
		"nested_mixed",
		"3 1 4",
	);

	batch.test(
		"fixed-length outer",
		`
var int[2][] g = [[1], [2, 3]]
Console.write("\\{g.at(1).at(1)}")
`,
		"nested_fixed",
		"3",
	);

	batch.test(
		"row loop idiom (row local + bounds)",
		`
var g = [[1, 2], [3, 4]]
var int total = 0
var int i = 0
while i < g.length {
	var row = g.at(i)
	var int j = 0
	while j < row.length {
		total = total + row.at(j)
		j = j + 1
	}
	i = i + 1
}
Console.write("\\{total}")
`,
		"nested_rows",
		"10",
	);

	batch.test(
		"set through an inner row",
		`
var g = [[1, 2], [3, 4]]
g.at(0).set(1, 9)
Console.write("\\{g.at(0).at(0)} \\{g.at(0).at(1)}")
`,
		"nested_set",
		"1 9",
	);

	batch.test(
		"for-of over rows",
		`
var g = [[1, 2], [3, 4]]
for row of g {
	var int j = 0
	while j < row.length {
		Console.write("\\{row.at(j)}")
		j = j + 1
	}
}
`,
		"nested_forof",
		"1234",
	);

	test("wrong inner element type is rejected", () => {
		const input = `
pub func main = () {
	var int[][] g = [["a", "b"]]
}
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	batch.test(
		"string inner elements own their rows (audit clean)",
		`
var g = [["ab", "cd"], ["ef"]]
Console.write("\\{g.at(0).at(1)} \\{g.at(1).at(0)} \\{g.at(0).length}")
`,
		"nested_strings",
		"cd ef 2",
	);

	batch.test(
		"string[][] set + lengths",
		`
var string[][] g = [["a"], ["b", "c"]]
g.at(1).set(0, "z")
Console.write("\\{g.at(1).at(0)} \\{g.at(1).length}")
`,
		"nested_strings_set",
		"z 2",
	);

	batch.test(
		"three levels read + write",
		`
var int[][][] g = [[[1, 2], [3]], [[4]]]
g.at(0).at(1).set(0, 9)
Console.write("\\{g.at(0).at(1).at(0)} \\{g.at(1).at(0).at(0)} \\{g.length} \\{g.at(0).length}")
`,
		"nested_three",
		"9 4 2 2",
	);

	batch.test(
		"nested array returned from a function",
		`
func make_grid = (out int[][]) {
	return [[1, 2], [3, 4, 5]]
}
var g = make_grid()
Console.write("\\{g.length} \\{g.at(1).at(2)} \\{g.at(0).length}")
`,
		"nested_return",
		"2 5 2",
	);

	batch.test(
		"nested array literal returned from a function",
		`
func make_grid = (out int[][]) {
	return [[7, 8]]
}
var g = make_grid()
Console.write("\\{g.at(0).at(1)} \\{g.length}")
`,
		"nested_return_lit",
		"8 1",
	);

	batch.test(
		"nested array in a struct field (literal-seeded)",
		`
mv struct Board {
	var int[][] grid
}
var b = Board([[1, 2], [3]])
Console.write("\\{b.grid.at(1).at(0)} \\{b.grid.at(0).at(1)}")
`,
		"nested_field",
		"3 2",
	);

	batch.test(
		"nested array passed to a function (param borrow)",
		`
func total = (int[][] g, out int) {
	var int t = 0
	var int i = 0
	while i < g.length {
		var int j = 0
		while j < g.at(i).length {
			t = t + g.at(i).at(j)
			j = j + 1
		}
		i = i + 1
	}
	return t
}
var g = [[1, 2], [3, 4]]
Console.write("\\{total(g)} \\{g.at(0).at(0)}")
`,
		"nested_param",
		"10 1",
	);

	batch.test(
		"library accessors on a row (at_or / at_or_panic)",
		`
mv struct Rec {
	mv string name
}
var w = [["ab", "cd"], ["ef"]]
Console.write(w.at(1).at_or(0, "?") + w.at(0).at_or(1, "?") + w.at(1).at_or(5, "?") + " ")
var n = [[5, 6], [7]]
Console.write("\\{n.at(1).at_or(0, 9)} \\{n.at(0).at_or_panic(1)} ")
var r = [[Rec("a"), Rec("b")], [Rec("c")]]
Console.write(r.at(0).at_or_panic(1).name + r.at(1).at_or_panic(0).name + " ")
var t = [[[1, 2], [3]], [[4]]]
Console.write("\\{t.at(0).at(1).at_or(0, 9)}")
`,
		"nested_row_accessors",
		"efcd? 7 6 bc 3",
	);

	batch.test(
		"owning struct rows (mv element teardown)",
		`
mv struct Rec {
	mv string name
}
var g = [[Rec("a"), Rec("b")], [Rec("c")]]
Console.write("\\{g.at(0).at(1).name} \\{g.at(1).at(0).name} \\{g.at(0).length}")
`,
		"nested_mv_rows",
		"b c 2",
	);

	batch.test(
		"first / at_end return the row (row-keyed Array mono)",
		`import System
mv struct Rec {
	mv string name
}
pub func main = () {
	const g = [[1, 2], [3]]
	Console.write("\\{g.first().length} \\{g.at_end().length} \\{g.first().at_or(1, 0)} ")
	const w = [["ab", "cd"], ["ef"]]
	Console.write(w.first().at_or(1, "?") + w.at_end().at_or(0, "?") + " ")
	const r = [[Rec("a"), Rec("b")], [Rec("c")]]
	Console.write(r.first().at_or_panic(1).name + r.at_end().at_or_panic(0).name + " ")
	const t = [[[1, 2], [3]], [[4, 5, 6]]]
	Console.write("\\{t.first().length} \\{t.at_end().first().length} \\{t.first().at_end().at_or(0, 9)}")
}
`,
		"nested_first_at_end",
		"2 1 2 cdef bc 2 3 3",
		{ raw: true, js: true },
	);

	batch.test(
		"set replaces a row (copy in, displaced row freed)",
		`import System
mv struct Rec {
	mv string name
}
pub func main = () {
	var g = [[1, 2], [3]]
	g.set(1, [5, 6, 7])
	var row = [8, 9]
	g.set(0, row)
	g.set(1, g.at(0))
	Console.write("\\{g.at(0).length} \\{g.at(1).length} \\{row.length} ")
	var w = [["ab", "cd"], ["ef"]]
	w.set(0, ["x"])
	const r2 = ["p", "q"]
	w.set(1, r2)
	Console.write(w.at(0).at(0) + w.at(1).at(1) + r2.at(0) + " ")
	var r = [[Rec("a"), Rec("b")], [Rec("c")]]
	r.set(1, r.at(0))
	Console.write(r.at(1).at(1).name + r.at(0).at(0).name + " ")
	var t = [[[1, 2], [3]], [[4]]]
	t.set(1, [[5, 6, 7], [8]])
	t.at(0).set(1, [9, 9])
	Console.write("\\{t.at(1).at(0).length} \\{t.at(0).at(1).length}")
}
`,
		"nested_set_rows",
		"2 2 2 xqp ba 3 2",
		{ raw: true, js: true },
	);

	test("set with a non-row value is rejected", () => {
		const parsed = parse(`var g = [[1, 2], [3]]
g.set(0, 5)`);
		expect(parsed.errors.map((e) => e.message)).toContain(
			"Type mismatch in param: int (expected a row of int)",
		);
	});

	batch.test(
		"with fills independent row copies",
		`import System
mv struct Rec {
	mv string name
}
pub func main = () {
	const row = [1, 2]
	var s = Array<Array<int>>.with(row, 3)
	s.at(0).set(0, 9)
	s.set(2, [7])
	Console.write("\\{s.length} \\{s.at(0).at(0)} \\{s.at(1).at(0)} \\{s.at(2).length} \\{row.at(0)} ")
	const w = Array<Array<string>>.with(["a", "b"], 2)
	var r = Array<Array<Rec>>.with([Rec("x")], 2)
	r.set(0, [Rec("q"), Rec("z")])
	Console.write(w.at(1).at(1) + r.at(0).at(1).name + r.at(1).at(0).name + " ")
	const g = [[1], [2, 3]]
	const t = Array<Array<Array<int>>>.with(g, 2)
	const e = Array<Array<int>>.with([], 2)
	Console.write("\\{t.length} \\{t.at(1).at(1).at(1)} \\{e.at(1).length}")
}
`,
		"nested_with_rows",
		"3 9 1 1 1 bzx 2 3 0",
		{ raw: true, js: true },
	);

	test("with a non-row value is rejected", () => {
		const parsed = parse_with_imports(`const s = Array<Array<int>>.with(5, 2)`);
		expect(parsed.errors.map((e) => e.message)).toContain(
			"Type mismatch in param: int (expected a row of int)",
		);
	});

	batch.test(
		"literal rows from variables are copied in",
		`import System
mv struct Rec {
	mv string name
}
func make = (out Array<int>) {
	return Array<int>.with(4, 2)
}
pub func main = () {
	var r = [7, 8]
	var h = [r, [3], r]
	r.set(0, 1)
	h.at(0).set(1, 5)
	Console.write("\\{h.at(0).at(0)} \\{h.at(2).at(1)} \\{r.at(1)} ")
	var hr = Array<int>.with(7, 2)
	var g = [hr, make()]
	hr.set(0, 1)
	Console.write("\\{g.at(0).at(0)} \\{g.at(1).at(1)} ")
	const s = ["a"]
	var hs = Array<string>.with("b", 1)
	const q = [Rec("x")]
	const w = [s, hs]
	const k = [q, q]
	Console.write(w.at(0).at(0) + w.at(1).at(0) + k.at(1).at(0).name + " ")
	const n = [[1], [2, 3]]
	const t = [n, [[4]], n]
	const u = [n.at(1), [4]]
	Console.write("\\{t.at(2).at(1).at(1)} \\{u.at(0).length}")
}
`,
		"nested_literal_var_rows",
		"7 8 8 7 4 abx 3 2",
		{ raw: true, js: true },
	);

	batch.test(
		"slice views the rows",
		`import System
mv struct Rec {
	mv string name
}
pub func main = () {
	const g = [[1, 2], [3], [4, 5, 6]]
	view v = g.slice(1, 3)
	const row = v.at(1)
	Console.write("\\{v.length} \\{v.at(1).length} \\{v.at(1).at(2)} \\{row.at_or(0, 0)} ")
	Console.write("\\{g.slice(0, 2).at(1).at(0)} \\{g.slice(1, 1).length} ")
	const w = [["a", "b"], ["c"]]
	const r = [[Rec("x")], [Rec("y"), Rec("z")]]
	view vw = w.slice(0, 1)
	view vr = r.slice(1, 2)
	Console.write(vw.at(0).at(1) + vr.at(0).at(1).name + " ")
	const t = [[[1, 2], [3]], [[4]]]
	view vt = t.slice(0, 1)
	const s = Array<Array<int>>.with([5, 6], 3)
	view vs = s.slice(1, 3)
	Console.write("\\{vt.at(0).length} \\{vt.at(0).at(1).at(0)} \\{vs.at(1).at(1)}")
}
`,
		"nested_slice_rows",
		"2 3 6 4 3 0 bz 2 3 6",
		{ raw: true, js: true },
	);

	batch.test(
		"view of mv structs",
		`import System
mv struct Rec {
	mv string name
}
pub func main = () {
	const r = [Rec("y"), Rec("z")]
	view vr = r.slice(1, 2)
	Console.write_line(vr.at(0).name)
}
`,
		"view_mv_structs",
		"z",
		{ raw: true, js: true },
	);

	batch.test(
		"a field default can be a nested array",
		`import System
mv struct Item {
	mv s = "hi"
	mv l = List<int>()
}
mv struct D {
	pub var Array<Array<int>> grid = [[1], [2, 3], []]
	pub var Array<Array<string>> words = [["a", "b"], ["c"]]
	pub var Array<Array<Item>> items = [[Item()], [], [Item(), Item()]]
	pub var Array<Array<Array<int>>> cube = [[[1], [2, 3]], [[4]]]
	pub var int[][] raw = [[7, 8]]
	pub var Array<Array<bool>> none = []
}
mv struct C {
	pub var Array<Array<string>> words = [["x"]]
	pub var n = 0
	pub func #init = (ref self, int n) {
		self.n = n
	}
}
pub func main = () {
	var d = D()
	Console.write_line("\\{d.grid.length} \\{d.grid.at(1).at(1)} \\{d.words.at(0).at(1)} \\{d.items.at(2).length} \\{d.cube.at(0).at(1).at(1)} \\{d.raw.at(0).at(1)} \\{d.none.length}")
	d.grid = [[9]]
	d.words = [["z"]]
	Console.write_line("\\{d.grid.at(0).at(0)} \\{d.words.at(0).at(0)}")
	const e = D()
	Console.write_line("\\{e.grid.at(0).at(0)} \\{e.items.at(0).length}")
	const c = C(4)
	Console.write_line("\\{c.words.at(0).at(0)} \\{c.n}")
}
`,
		"nested_field_default",
		["3 3 b 2 3 8 0", "9 z", "1 1", "x 4"].join("\n") + "\n",
		{ raw: true, js: true },
	);

	batch.test(
		"the length of a row of structs in a field",
		`import System
mv struct Item {
	mv s = "hi"
}
mv struct D {
	pub var Array<Array<Item>> items = []
}
pub func main = () {
	const Array<Array<Item>> g = [[Item()], [Item(), Item()]]
	Console.write_line("\\{g.at(1).length}")
	const n = g.at(1).length
	Console.write_line("\\{n}")
	var d = D()
	d.items = [[Item()], [Item(), Item()]]
	if d.items.length > 1 {
		const m = d.items.at(1).length
		Console.write_line("\\{m}")
	}
}
`,
		"nested_field_row_length",
		"2\n2\n2\n",
		{ raw: true, js: true },
	);

	batch.test(
		"a loop over a nested array returned by a call",
		`import System
mv struct Item {
	mv s = "hi"
}
func rows = (out Array<Array<int>>) {
	return [[1], [2, 3]]
}
func items = (out Array<Array<Item>>) {
	return [[Item()], [Item(), Item()]]
}
pub func main = () {
	for r of rows() {
		Console.write_line("\\{r.length}")
	}
	for r of items() {
		Console.write_line("\\{r.length}")
	}
	const g = rows()
	for r of g {
		Console.write_line("\\{r.length}")
	}
}
`,
		"nested_loop_call",
		"1\n2\n1\n2\n1\n2\n",
		{ raw: true, js: true },
	);

	batch.test(
		"a struct copy has its own rows",
		`import System
mv struct Item {
	mv s = "hi"
}
mv struct D {
	pub var Array<Array<Item>> items = [[Item()], [Item(), Item()]]
	pub var Array<Array<string>> words = [["a", "b"]]
	pub var Array<Array<int>> grid = [[1], [2, 3]]
}
pub func main = () {
	var d = D()
	const e = d.copy()
	d.grid.at(1).set(0, 9)
	d.words.at(0).set(0, "z")
	Console.write_line("\\{e.items.at(1).length} \\{e.words.at(0).at(0)} \\{e.grid.at(1).at(0)} \\{d.grid.at(1).at(0)}")
}
`,
		"nested_struct_copy",
		"2 a 2 9\n",
		{ raw: true, js: true },
	);

	test("a struct holding a list of nested arrays has no copy", () => {
		const { errors } = parse_program(`
import System
mv struct Item {
	mv s = "hi"
}
mv struct D {
	pub mv l = List<Array<Array<Item>>>()
	pub mv name = "d"
}
pub func main = () {
	const d = D()
	const e = d.copy()
	Console.write_line("\\{e.l.length}")
}
`);
		expect(errors.map((e) => e.code)).toContain("function_not_found");
	});
});
