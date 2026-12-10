import { describe, expect, test } from "vite-plus/test";

import { compile_main, compile_module } from "./_helpers.ts";

describe("spec: basic types", () => {
	test("sized and unsigned numeric types with literal coercion", () => {
		const input = `
const int16 small = 300
const int doubled = small * 2
const ratio = 0.5
const scaled = ratio * 2.0
Console.write("\\{doubled} \\{scaled}\\n")
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("negative literals are rejected for unsigned types", () => {
		const input = `
const uint32 ratio = -0.5
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("Type mismatch"))).toBe(true);
	});
});

describe("spec: comments", () => {
	test("single and nested block comments", () => {
		const input = `
// Single-line comment

/* Block comment
   /* nested comments supported */ */
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("a doc comment attaches to the following declaration", () => {
		const input = `
/**
 * Returns the sum of two ints
 **/
pub func add = (int a, int b, out int) {
    return a + b
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});

describe("spec: array types", () => {
	test("basic array declarations", () => {
		const input = `
const int[] numbers = [1, 2, 3, 4]
const char[] letters = ['a', 'b', 'c']
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("fixed-length array", () => {
		const input = `
const int[10] buffer = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("array length access", () => {
		const input = `
const int[] numbers = [1, 2, 3, 4]
const len = numbers.length
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: Array<T> type", () => {
	test("constructors", () => {
		const input = `
const ints = Array<int>(1, 2, 3)
const Array<string> names = ["a", "b"]
const nums = Array<int>(0, 1, 2)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("static with method", () => {
		const input = `
const zeros = Array.with(0, 3)
const strs = Array<string>.with("x", 2)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("copy", () => {
		const input = `
const Array<string> names = Array.with("x", 2)
var mine = names.copy()
const grid = [[1, 2], [3, 4]]
var grid2 = grid.copy()
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("binding an array is spelled", () => {
		const input = `
var Array<int> q = [1, 2]
const w = q
var c = q.copy()
const m = mv q
`;
		expect(compile_main(input).map((e) => e.message)).toEqual([
			"Binding 'q' to 'w' would share its buffer --> transfer it with `mv q`, or bind a copy (`q.copy()`)",
		]);
	});

	test("struct fields need an mv struct", () => {
		const input = `
mv struct Blocks {
	var Array<int> block = Array.with(0, 4)
	var string[] tags = ["new", "draft".copy()]

	func reset = (ref self { block }) {
		self.block = Array.with(0, 8)
	}
}

mv struct Names {
	var Array<string> items
}

func make_names = (mv out Names) {
	const Array<string> items = Array.with("x", 2)
	return Names(mv items)
}

func clone_names = (Names src, mv out Names) {
	return src.copy()
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("a plain struct cannot hold an Array<T> field", () => {
		const input = `
struct Plain {
	var Array<int> xs
}
`;
		expect(compile_module(input).map((e) => e.message)).toContain(
			"'Plain' cannot be Copyable — field 'xs' owns heap memory --> mark the struct `mv struct Plain`, or remove the field",
		);
	});
});

describe("spec: nullable types", () => {
	test("assigning null to nullable", () => {
		const input = `
var int? x = null
var string? name = null
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("nullable initialized with value", () => {
		const input = `
var int? x = 5
const y = x + 1
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("assigning null to non-nullable is an error", () => {
		const input = `
const int x = null
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("null"))).toBe(true);
	});

	test("using a null variable is an error", () => {
		const input = `
var int? x = null
const y = x + 1
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("null"))).toBe(true);
	});

	test("nullable call results must be checked", () => {
		const input = `
func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

const a = find(1)
const b = a + 1
if a != null {
    const c = a + 1
}
const d = a ?? 0
`;
		expect(compile_main(input).map((e) => e.message)).toEqual(["Variable 'a' may be null"]);
	});

	test("an operator other than ==, != and ?? needs a value", () => {
		const input = `
func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

const e = find(1) + 1
const f = (find(1) ?? 0) + 1
const g = find(2) == 10
`;
		expect(compile_main(input).map((e) => e.message)).toEqual([
			"'+' needs a value, but the call may be null --> coalesce it first with '??'",
		]);
	});

	test("?? chains group to the right and end in a non-null fallback", () => {
		const input = `
func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

const e = find(2) ?? find(1) ?? 0
const f = find(2) ?? find(1)
`;
		expect(compile_main(input).map((e) => e.message)).toEqual([
			"the '??' fallback may be null — end the chain with a non-null fallback ('a ?? b ?? default')",
		]);
	});

	test("nullable arrays", () => {
		const input = `
var Array<int>? xs = null
const Array<int> none = [0]
const n = (xs ?? none).length
xs = [1, 2, 3]
if xs != null {
    Console.write_line("\\{xs.length}")
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("nullable array chaining", () => {
		const input = `
var Array<int>? xs = null
const n = xs?.length ?? 0
const first = xs?.at_or(0, -1)
const c = xs?.copy()
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: nullable array elements", () => {
	test("nullable elements read back as nullable", () => {
		const input = `
var int?[] scores = [90, null, 75]
scores.set(1, 60)
for s of scores {
    Console.write_line("\\{s ?? 0}")
}
const names = ["ann", null]
const first = names.at_or(0, null) ?? "nobody"
var bool?[3] flags
flags.set(0, false)
const filled = Array<int?>.with(null, 4)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("an array literal of only null needs its element type", () => {
		const input = `
const a = [null, null]
`;
		expect(compile_main(input).map((e) => e.message)).toContain(
			"Can't infer the element type of an array literal holding null — declare it (e.g. 'int?[]')",
		);
	});
});

describe("spec: reference types", () => {
	test("ref type declarations", () => {
		const input = `
struct Character { var int code }
struct Node { var int value }
func takeRef = (ref int x) { var int y = x }
func takeRefNode = (ref Node? n) { var z = 0 }
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("reference parameters", () => {
		const input = `
func make_five = (ref int x) {
    x = 5
}
var num = 1
make_five(ref num)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("calling without ref is an error", () => {
		const input = `
func make_five = (ref int x) {
    x = 5
}
var num = 1
make_five(num)
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("ref"))).toBe(true);
	});

	test("ref for non-ref parameter is an error", () => {
		const input = `
func print = (int x) {}
print(ref 5)
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("ref"))).toBe(true);
	});

	test("const value cannot be passed to ref parameter", () => {
		const input = `
func make_five = (ref int x) {
    x = 5
}
const fixed = 1
make_five(ref fixed)
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("const"))).toBe(true);
	});

	test("var value can be passed to ref parameter", () => {
		const input = `
func make_five = (ref int x) {
    x = 5
}
var mutable = 1
make_five(ref mutable)
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: declared field effects", () => {
	const PROGRAM = `
mv struct Stats {
    var int hits
}

mv struct Item {
    var int weight
    mv Box<Stats> stats
}

func rebalance = (ref Item item { stats }) {
    item.stats = mv Box<Stats>(mv Stats(0))
}

func touch = (ref Item item {}, int by) {
    item.weight = item.weight + by
}

pub func main = () {
    var item = Item(1, mv Box<Stats>(mv Stats(2)))
    var s = item.stats
    touch(ref item, 1)
    Console.write("\\{s.hits}")
}
`;

	test("the declared set keeps sibling-field borrows alive", () => {
		const clean = PROGRAM.replace("    rebalance(ref item)\n", "");
		expect(compile_module(clean)).toEqual([]);
	});

	test("a declared mutator invalidates exactly its fields", () => {
		const with_call = PROGRAM.replace(
			`    touch(ref item, 1)\n`,
			`    touch(ref item, 1)\n    rebalance(ref item)\n`,
		);
		const errors = compile_module(with_call);
		expect(errors.some((e) => e.message.includes("was invalidated"))).toBe(true);
	});

	test("writing an undeclared field is an error", () => {
		const input = `
mv struct Stats {
    var int hits
}

mv struct Item {
    mv Box<Stats> stats
}

func bad = (ref Item item {}) {
    item.stats = mv Box<Stats>(mv Stats(0))
}

pub func main = () {}
`;
		const errors = compile_module(input);
		expect(
			errors.some((e) =>
				e.message.includes("'bad' declares an empty field set, but the body writes item.stats"),
			),
		).toBe(true);
	});

	test("a field set is only allowed on ref parameters", () => {
		const input = `
mv struct Stats {
    var int hits
}

func bad = (Stats item { hits }) {}

pub func main = () {}
`;
		const errors = compile_module(input);
		expect(
			errors.some((e) => e.message.includes("a field set is only allowed on a 'ref' parameter")),
		).toBe(true);
	});

	test("a field set on bare self is rejected", () => {
		const input = `
mv struct Item {
    var int weight

    func bad = (self { weight }) {}
}

pub func main = () {}
`;
		const errors = compile_module(input);
		expect(errors.some((e) => e.message.includes("bare 'self' is a read-only receiver"))).toBe(
			true,
		);
	});

	test("an un-annotated ref parameter is a wildcard (whole-owner invalidation)", () => {
		const input = `
mv struct Stats {
    var int hits
}

mv struct Item {
    var int weight
    mv Box<Stats> stats
}

func touch = (ref Item item, int by) {
    item.weight = item.weight + by
}

pub func main = () {
    var item = Item(1, mv Box<Stats>(mv Stats(2)))
    var s = item.stats
    touch(ref item, 1)
    Console.write("\\{s.hits}")
}
`;
		const errors = compile_module(input);
		expect(errors.some((e) => e.message.includes("was invalidated"))).toBe(true);
	});

	test("a trait's declared set binds conformers (subset ok, widening rejected)", () => {
		const ok = `
mv struct Stats {
    var int hits
}

trait Holderish {
    func rebalance = (ref self { stats })
}

mv struct H: Holderish {
    mv Box<Stats> stats

    func rebalance = (ref self { stats }) {
        self.stats = mv Box<Stats>(mv Stats(0))
    }
}

pub func main = () {}
`;
		expect(compile_module(ok)).toEqual([]);

		const widened = `
mv struct Stats {
    var int hits
}

trait Holderish {
    func rebalance = (ref self { stats })
}

mv struct H: Holderish {
    mv Box<Stats> stats
    var int weight

    func rebalance = (ref self { stats, weight }) {
        self.stats = mv Box<Stats>(mv Stats(0))
        self.weight = 0
    }
}

pub func main = () {}
`;
		const errors = compile_module(widened);
		expect(errors.some((e) => e.message.includes("widens the trait's field set"))).toBe(true);
	});
});

describe("spec: range types", () => {
	test("range expression", () => {
		const input = `
const range = 0..10
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: nullable chaining", () => {
	test("chains consume through ?? and null tests", () => {
		const input = `
struct Profile {
	var int score
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(7)
	}
	return null
}

func describe = (int id, out string) {
	var p = find(id)
	if p?.score != null {
		return "found"
	}
	return "missing"
}

func score_or = (int id, out int) {
	var p = find(id)
	return p?.score ?? 0
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("chains are nullable values in declaration/return/argument positions", () => {
		const input = `
struct Profile {
	var int score
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(7)
	}
	return null
}

func score_of = (int id, out int?) {
	var p = find(id)
	return p?.score
}

func show = (int? s) {}

pub func main = () {
	var p = find(1)
	var s = p?.score
	show(score_of(2))
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("method-call hops and call bases evaluate once", () => {
		const input = `
struct Profile {
	var int score
	func double = (self, out int) {
		return self.score * 2
	}
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(7)
	}
	return null
}

pub func main = () {
	var p = find(1)
	var d = p?.double()
	var v = find(1)?.score
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("a nullable chain cannot be a ?? fallback", () => {
		const input = `
struct Profile {
	var int score
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(7)
	}
	return null
}

pub func main = () {
	var p = find(1)
	var int? x = null
	var y = x ?? p?.score
}
`;
		const errors = compile_module(input);
		expect(
			errors.some((e) => e.message.includes("a nullable chain cannot be a '??' fallback")),
		).toBe(true);
	});

	test("a field read on a nullable base coalesces like the chain spelling", () => {
		const input = `
struct Profile {
	var int score
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(7)
	}
	return null
}

pub func main = () {
	var p = find(1)
	var a = p.score ?? 0
	var b = p?.score ?? 0
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("`??` on a non-nullable left is an error", () => {
		const input = `
pub func main = () {
	var string lit = "lit"
	var s = lit ?? "none"
}
`;
		const errors = compile_module(input);
		expect(errors.some((e) => e.message.includes("'??' needs a nullable left"))).toBe(true);
	});
});
