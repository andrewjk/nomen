// SPEC.md examples: types, tuples, enums, bitsets, traits, structs and classes.

import { describe, expect, test } from "vite-plus/test";

import parse from "../../src/parse.ts";
import test_error from "../test_error.ts";
import { compile_main, compile_module, core } from "./_helpers.ts";

describe("types", () => {
	describe("spec: basic types", () => {
		test("negative literals are rejected for unsigned types", () => {
			const input = `
const uint32 ratio = -0.5
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("Type mismatch"))).toBe(true);
		});
	});

	describe("spec: array types", () => {
		test("array length access", () => {
			const input = `
const int[] numbers = [1, 2, 3, 4]
const len = numbers.length
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: Array<T> type", () => {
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

		test("a plain struct cannot hold an Array<T> field", () => {
			const input = `
struct Plain {
	var Array<int> xs
}
`;
			expect(compile_module(input).map((e) => e.message)).toContain(
				"'Plain' cannot be copyable — field 'xs' owns heap memory --> mark the struct `mv struct Plain`, or remove the field",
			);
		});
	});

	describe("spec: nullable types", () => {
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

		test("a mv struct on the left of ?? needs mv", () => {
			const source = `mv struct Name {
    mv string text
}
func name_of = (int id, out Name?) {
    if id == 1 {
        return Name("Ann")
    }
    return null
}
const a = name_of(1)
const b = mv a ?? Name("nobody")
const c = name_of(2)
const d = c ?? Name("nobody")`;
			expect(compile_main(source).map((e) => e.message)).toEqual([
				"cannot copy 'Name' by value — it owns heap resources; use 'mv c'",
			]);
		});
	});

	describe("spec: nullable array elements", () => {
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

		test("a ref T? parameter needs a nullable variable", () => {
			const clear = `
func clear = (ref int? x) {
    x = null
}
`;
			expect(compile_main(`${clear}\nvar int? maybe = 5\nclear(ref maybe)\n`)).toEqual([]);
			const errors = compile_main(`${clear}\nvar count = 5\nclear(ref count)\n`);
			expect(errors.map((e) => e.message)).toEqual([
				"Cannot pass 'count' to ref parameter 'x': it can be set to null, so it needs to be declared nullable",
			]);
		});

		test("a ref array parameter can't be given a whole new array", () => {
			const reset = (body: string): string => `
func reset = (ref int[] xs) {
    ${body}
}
`;
			expect(compile_module(reset("for i of 0..xs.length { xs.set(i, 0) }"))).toEqual([]);
			const errors = compile_module(reset("xs = [0, 0]"));
			expect(errors[0].message).toContain("'xs' can't be given a whole new array");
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

    func rebalance = (ref self { stats }) {
        self.stats = mv Box<Stats>(mv Stats(0))
    }

    func touch = (ref self {}, int by) {
        self.weight = self.weight + by
    }
}

pub func main = () {
    var item = Item(1, mv Box<Stats>(mv Stats(2)))
    var s = item.stats
    item.touch(1)
    Console.write("\\{s.hits}")
}
`;

		test("the declared set keeps sibling-field borrows alive", () => {
			expect(compile_module(PROGRAM)).toEqual([]);
		});

		test("a declared mutator invalidates exactly its fields", () => {
			const with_call = PROGRAM.replace(
				"    item.touch(1)\n",
				"    item.touch(1)\n    item.rebalance()\n",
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

    func bad = (ref self {}) {
        self.stats = mv Box<Stats>(mv Stats(0))
    }
}

pub func main = () {}
`;
			const errors = compile_module(input);
			expect(
				errors.some((e) =>
					e.message.includes("'bad' declares an empty field set, but the body writes self.stats"),
				),
			).toBe(true);
		});

		test("only ref self can have a field set", () => {
			const input = `
mv struct Stats {
    var int hits
}

func bad = (ref Stats item { hits }) {}

pub func main = () {}
`;
			const errors = compile_module(input);
			expect(
				errors.some((e) =>
					e.message.includes("only a method's 'ref self' can declare a field set"),
				),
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

		test("a ref parameter may replace anything (whole-owner invalidation)", () => {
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

	describe("spec: nullable chaining", () => {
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
});

describe("spec: one object, two parameters", () => {
	const PROGRAM = `
mv struct Stats {
    var int hits
}

mv struct Item {
    var int weight
    mv Box<Stats> stats
}

func move_in = (ref Item item, Item from) {
    item.stats = mv Box<Stats>(mv Stats(from.weight))
}

pub func main = () {
    var item = Item(1, mv Box<Stats>(mv Stats(2)))
    var other = Item(5, mv Box<Stats>(mv Stats(6)))
    move_in(ref item, other)
}
`;

	test("two objects are fine", () => {
		expect(compile_module(PROGRAM)).toEqual([]);
	});

	test("one object for both is an error", () => {
		const errors = compile_module(
			PROGRAM.replace("move_in(ref item, other)", "move_in(ref item, item)"),
		);
		expect(errors.map((e) => e.message)).toEqual([
			"Aliasing: 'item' passed as both 'item' and 'from' — mutable parameter aliasing can cause use-after-free",
		]);
	});
});

describe("tuples", () => {
	describe("spec: tuples", () => {
		test("destructuring too many names is an error", () => {
			const input = `
var [a, b, c] = [1, "two"]
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("Cannot destructure index 2 of a tuple"))).toBe(
				true,
			);
		});

		test("discard a tuple position with underscore", () => {
			const input = `
var [a, _, c] = [10, "mid", true]
Console.write("\\{a} \\{c}")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("arrays of tuples", () => {
			const input = `
const [int, bool][] flags = [[1, true], [2, false]]
var Array<[int, bool]> same = [[3, true]]
Console.write("\\{flags.at(1)._0}")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("arrays of anonymous enums", () => {
			const input = `
var [.ok(int), .error(string)][] results = [.ok(1), .error("x")]
match results.at(1) {
    case .ok(v) -> Console.write("ok \\{v}")
    case .error(m) -> Console.write("err \\{m}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});
});

describe("anon_enums", () => {
	describe("spec: anonymous enums", () => {
		test("parse and return", () => {
			const input = `
func parse_age = (string s, out [.ok(int), .fail(string)]) {
    return .fail("not a number")
}

var [.ok(int), .fail(string)] result = .ok(42)
match result {
    case .ok(age) -> Console.write("\\{age}")
    case .fail(msg) -> Console.write("error \\{msg}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: generic enums", () => {
		test("core Result and Option are available from System", () => {
			const input = `
func find = (int[] xs, out Option<int>) {
    for x of xs {
        if x % 2 == 0 {
            return Option.some(x)
        }
    }
    return .none
}

var Option<int> found = find([1, 3, 4])
match found {
    case .some(v) -> Console.write("\\{v}")
    case .none -> Console.write("none")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("core Result is checked: discard is an error, binding is a use", () => {
			const fallible = `
func try_it = (out Result<int, string>) {
    return Result.fail("no")
}
`;
			const ok = compile_main(`${fallible}
var _ = try_it()
`);
			expect(ok).toEqual([]);

			const discarded = compile_main(`${fallible}
try_it()
`);
			expect(
				discarded.some((e) =>
					e.message.includes("Value of checked enum Result<int, string> is discarded"),
				),
			).toBe(true);
		});
	});
});

describe("enums_bitsets_traits", () => {
	describe("spec: enums", () => {
		test("enum comparison and reassignment", () => {
			const input = `
pub enum Direction {
    case north
    case east
    case south
    case west
}
var direction = Direction.north
if direction == Direction.north {
    direction = Direction.south
}
const label = if direction == Direction.north -> "N"
              else -> "S"
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("enum shorthand syntax", () => {
			const input = `
pub enum Direction {
    case north
    case east
    case south
    case west
}
var Direction dir = .east
dir = .west
if dir == .north {
    Console.write("north")
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: checked enums", () => {
		test("bind, explicit discard, and match are all uses", () => {
			const input = `
pub checked enum Attempt {
    case ok
    case fail(int code)
}

func try_it = (out Attempt) {
    return Attempt.fail(5)
}

_ = try_it()
var _ = try_it()
const r = try_it()
match try_it() {
    case .ok -> Console.write("ok")
    case .fail(code) -> Console.write("error \\{code}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("bare statement call discards a checked enum value", () => {
			const input = `
pub checked enum Attempt {
    case ok
    case fail(int code)
}

func try_it = (out Attempt) {
    return Attempt.fail(5)
}

try_it()
`;
			const errors = compile_main(input);
			expect(
				errors.some((e) => e.message.includes("Value of checked enum Attempt is discarded")),
			).toBe(true);
		});

		test("non-checked enums may still be discarded", () => {
			const input = `
pub enum Attempt {
    case ok
    case fail(int code)
}

func try_it = (out Attempt) {
    return Attempt.fail(5)
}

try_it()
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: checked bitsets", () => {
		test("binding and explicit discard are uses", () => {
			const input = `
pub checked bitset Flags {
    case read
    case write
}

func flags_of = (out Flags) {
    return Flags.read | Flags.write
}

var _ = flags_of()
const f = flags_of()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("bare statement call discards a checked bitset value", () => {
			const input = `
pub checked bitset Flags {
    case read
    case write
}

func flags_of = (out Flags) {
    return Flags.read | Flags.write
}

flags_of()
`;
			const errors = compile_main(input);
			expect(
				errors.some((e) => e.message.includes("Value of checked bitset Flags is discarded")),
			).toBe(true);
		});
	});

	describe("spec: bitsets", () => {
		test("bitset check and toggle", () => {
			const input = `
pub bitset Permissions {
    case read
    case write
    case execute
}
var flags = Permissions.read
flags = flags | Permissions.write
const can_write = flags & Permissions.write == Permissions.write
flags = flags ^ Permissions.execute
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: trait types", () => {
		test("trait declaration", () => {
			const input = `
pub trait Addable {
    func add = (self, out int)
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("struct implements trait", () => {
			const input = `
pub trait Animal {
    func speak = (self, out string)
}
pub trait Named {
    func name = (self, out string)
}
struct Dog : Animal, Named {
    func speak = (self, out string) { return "woof" }
    func name = (self, out string) { return "Rex" }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("assign concrete struct to trait variable", () => {
			const input = `
pub trait Named {
    func name = (self, out string)
}
struct Dog : Named {
    func name = (self, out string) { return "Rex" }
}
const Named named = Dog()
`;
			expect(compile_main(input)).toEqual([]);
		});
	});
});

describe("structs_classes", () => {
	describe("spec: struct types", () => {
		test("struct with methods and auto-init", () => {
			const input = `
pub struct Point {
    pub var int x
    pub var int y

    pub func add = (ref self, Point other, out Point) {
        return Point(self.x + other.x, self.y + other.y)
    }
}
const point = Point(5, 10)
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: initializers", () => {
		test("custom #init", () => {
			const input = `
pub struct Point {
    pub var int x
    pub var int y
    pub var int sum

    func #init = (ref self, int x, int y) {
        self.x = x
        self.y = y
        self.sum = x + y
    }
}
const p = Point(3, 4)
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: readonly fields", () => {
		test("readonly field write from outside is an error", () => {
			const errors = compile_main(`
struct Counter {
    readonly count = 0
}

var c = Counter()
c.count = 5
`);
			expect(
				errors.some((e) =>
					e.message.includes("Cannot assign to readonly field 'count' from outside Counter"),
				),
			).toBe(true);
		});

		test("mutating a readonly field's contents from outside is an error", () => {
			const input = `
struct Tally {
    var n = 0

    func add = (ref self) {
        self.n += 1
    }
}

struct Scores {
    readonly tally = Tally()

    func record = (ref self) {
        self.tally.add()
    }
}

var s = Scores()
s.record()
Console.write("\\{s.tally.n}")   // 1
`;
			expect(compile_main(input)).toEqual([]);
			const errors = compile_main(`${input}s.tally.add()\n`);
			expect(errors.map((e) => e.message)).toEqual([
				"Cannot call mutating method 'add' on readonly field 'tally' from outside Scores",
			]);
		});
	});

	describe("spec: destroy functions", () => {
		test("struct #destroy", () => {
			const input = `
pub mv struct Transaction {
    pub var int handle

    func #init = (ref self, int handle) {
        self.handle = handle
    }

    func #destroy = (ref self) {
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("discarding destroys the value at the statement", () => {
			const input = `
pub func main = () {
    var list = List<Transaction>()
    list.push(Transaction(1))
    list.push(Transaction(2))
    _ = list.remove_at_or_panic(0)   // Transaction 1 is destroyed here

    var t = Transaction(3)
    _ = mv t                         // Transaction 3 is destroyed here; t is moved
}

pub mv struct Transaction {
    pub var int handle

    func #init = (ref self, int handle) {
        self.handle = handle
    }

    func #destroy = (self) {
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a Copyable struct declaring #destroy is rejected (named fix)", () => {
			const input = `
pub struct Transaction {
    var int handle

    func #destroy = (ref self) {
    }
}
`;
			const errors = compile_module(input);
			expect(
				errors.some((e) => e.message.includes("cannot be copyable — it declares #destroy")),
			).toBe(true);
		});

		test("the mv struct moves and copying it is an error", () => {
			const input = `
pub func main = () {
    var t = Transaction(1)
    mv t2 = t
    Console.write("\\{t2.handle}")
}

pub mv struct Transaction {
    var int handle

    func #init = (ref self, int handle) {
        self.handle = handle
    }

    func #destroy = (ref self) {
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("an extend-added #destroy requires the single-owner form too", () => {
			const input = `
struct Point {
    var int x
}

extend struct Point {
    func #destroy = (ref self) {
    }
}

pub func main = () {
    var p = Point(1)
}
`;
			const errors = compile_module(input);
			expect(
				errors.some((e) => e.message.includes("cannot be copyable — it declares #destroy")),
			).toBe(true);
		});
	});

	describe("spec: consuming methods (mv self)", () => {
		test("a consuming method moves its receiver", () => {
			const input = `
pub func main = () {
    const b = Builder("hello".to_string())
    const s = b.into_text()   // b is moved into the call
    // b.into_text()          // Error: b was moved
}

mv struct Builder {
    mv string text

    func into_text = (mv self, out string) {
        return mv self.text
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: finishers (final func)", () => {
		const transaction = `
pub mv struct Transaction {
    var int handle

    final func commit = (self) {
        // write the changes
    }

    final func rollback = (self) {
        // undo the changes
    }
}
`;

		test("a value is finished on every path", () => {
			const input = `${transaction}
func transfer = (bool ok) {
    const t = Transaction(1)
    if ok {
        t.commit()
    } else {
        t.rollback()
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a struct holding a value finishes it in its finishers", () => {
			const input = `${transaction}
pub mv struct Session {
    mv Transaction tx

    final func close = (self) {
        const tx = mv self.tx
        tx.commit()
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("forgetting to finish is an error", () => {
			const input = `${transaction}
func forget = () {
    const t = Transaction(2)
}   // Error: 't' must be finished with commit() or rollback() before it goes out of scope
`;
			expect(compile_module(input).map((e) => e.message)).toEqual([
				"'t' must be finished with commit() or rollback() before it goes out of scope — Transaction has no #destroy, so it can't end on its own",
			]);
		});
	});

	describe("spec: mv structs (types section)", () => {
		test("mv struct declaration and construction", () => {
			const input = `
mv struct Config {
	mv string name
}
var c = Config("x")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("mv / .copy() / ref-Box aliasing, each spelled", () => {
			const input = `
mv struct Config {
	mv string name
}
var c = Config("x")
mv c2 = c
var c3 = c2.copy()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a plain copy of a mv binding is an error", () => {
			const input = `
mv struct Config {
	mv string name
}
var c = Config("x")
var c4 = c
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("cannot copy 'Config' by value"))).toBe(true);
		});

		test("a ref Box binding aliases the instance", () => {
			const input = `
mv struct Node {
	var int value
}
pub func main = () {
	var p = Box<Node>(Node(10))
	ref Box<Node> q = p
	q.value = 99
	Console.write("\\{p.value} \\{q.value}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("mv struct methods with ref self", () => {
			const input = `
mv struct Counter {
	var int count

	func increment = (ref self) {
		self.count = self.count + 1
	}
}
var c = Counter(0)
c.increment()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("mv struct #destroy", () => {
			const input = `
mv struct Resource {
	var int handle

	func #destroy = (ref self) {
		self.handle = -1
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("passing a mv struct to a function", () => {
			const input = `
mv struct Config {
	mv string name
}
func get_name = (Config c, out string) {
	return c.name.copy()
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("read-only param with local var copy", () => {
			const input = `
func add_five = (int x, out int) {
	var int y = x
	y = y + 5
	return y
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("an mv struct that writes copy must declare Copyable", () => {
			const input = `
mv struct Label {
    mv string text

    func copy = (self, out Label) {   // Error: 'Label' writes its own copy() but doesn't declare 'Copyable'
        return Label(self.text.copy())
    }
}
`;
			const errors = compile_module(input);
			expect(
				errors.some((e) =>
					e.message.includes("'Label' writes its own copy() but doesn't declare 'Copyable'"),
				),
			).toBe(true);
		});
	});

	describe("spec: generic functions", () => {
		test("passing a borrowed T on to an mv parameter is an error for an mv struct", () => {
			const input = `
mv struct Bag {
    mv List<int> items = List<int>()
}

func add<T> = (ref List<T> xs, T value) {
    xs.push(value)             // Error: for Bag, missing 'mv' keyword for mv parameter
}

func run = () {
    var bags = List<Bag>()
    add(ref bags, Bag())
}
`;
			const errors = compile_module(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("Missing 'mv' keyword for mv parameter");
		});
	});

	describe("spec: generic structs", () => {
		test("generic struct instantiation", () => {
			const input = `
pub struct List<T> {
    var length = 0
    var capacity = 0
    var T elem

    pub func push = (ref self, T value) {
        self.elem = value
    }
    pub func pop = (self, out T) {
        return self.elem
    }
}
var numbers = List<int>(0)
numbers.push(42)
const top = numbers.pop()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("each instantiation is its own type, even for an unused parameter", () => {
			const errors = compile_module(`
struct World { }
struct Screen { }

struct Point<Space> {
    var float x
    var float y
}

func to_screen = (Point<World> p, out Point<Screen>) {
    return Point<Screen>(p.x * 2.0, p.y * 2.0)
}

const world = Point<World>(1.0, 2.0)
const screen = to_screen(world)
const again = to_screen(screen)
`);
			expect(errors.map((e) => e.message)).toEqual([
				"Type mismatch in param: Point<Screen> (expected Point<World>)",
			]);
		});

		test("an array type argument is not a hashed key", () => {
			const errors = compile_module(`
var seen = Set<int[]>()
`);
			expect(
				errors.some((e) => e.message.includes("'Array<int>' does not conform to bound 'Hashable'")),
			).toBe(true);
		});
	});

	describe("spec: construction overrides", () => {
		test("struct constructed and passed to function", () => {
			const input = `
mv struct Circle {
    mv string name
    var int center_x
    var int center_y
    var int radius
}

func printCircle = (Circle circle) {
    Console.write("\\{circle.name}: \\{circle.center_x},\\{circle.center_y},\\{circle.radius}\\n")
}

printCircle(Circle("c", 25, 70, 15))
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("overriding fields on construction (base-seeded literal)", () => {
			// SPEC "Overriding fields on construction": the base runs first
			// (required fields positionally), named fields must have declared
			// defaults; the base may be a constructor, a factory result, or a
			// plain variable (mv structs require mv/.copy()).
			const input = `
struct LayoutParams {
    var grow = 0
    var shrink = 0
}

func layout = (int grow, out LayoutParams) {
    return [ .. LayoutParams(), grow = grow, shrink = 3 ]
}

const LayoutParams DEF = [ .. LayoutParams(), grow = 2, shrink = 3 ]
const LayoutParams TWO = [ .. DEF, grow = 2 ]
const LayoutParams THREE = layout(7)
Console.write("\\{DEF.grow} \\{DEF.shrink} \\{TWO.grow} \\{TWO.shrink} \\{THREE.grow} \\{THREE.shrink}")
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: extension methods", () => {
		test("extend adds out-of-line trait conformance", () => {
			const input = `
trait Describable {
    func to_string = (self, out string)
}

mv struct Circle {
    var int radius
}

extend struct Circle : Describable {
    func to_string = (self, out string) {
        return "Circle"
    }
}

const Describable s = Circle(5)
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: auto-derived methods", () => {
		test("Equatable derives == and !=", () => {
			const input = `
pub struct Point: Equatable {
    pub var int x
    pub var int y
}
const a = Point(1, 2)
const b = Point(1, 2)
const c = Point(3, 4)
const same = a == b
const diff = a != c
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("Stringable derives to_string", () => {
			const input = `
pub struct Point: Stringable {
    pub var int x
    pub var int y
}
const p = Point(3, 4)
const string s = p.to_string()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("Hashable derives hash", () => {
			const input = `
pub struct Point: Hashable {
    pub var int x
    pub var int y
}
const p = Point(1, 2)
const uint h = p.hash()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("the Hashable default skips @hash_ignore fields", () => {
			const input = `
pub struct Point: Hashable {
    pub var int x
    @hash_ignore
    pub var int y
}
const p = Point(1, 2)
const uint h = p.hash()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a non-derivable field is a per-field error", () => {
			const errors = compile_main(`
pub struct Weak: Hashable {
    pub var float ratio
}
pub func main = () {
    var w = Weak(1.0)
    var uint h = w.hash()
}
`);
			expect(errors.some((e) => e.message.includes("hash"))).toBe(true);
		});
	});
});

describe("reserved_words", () => {
	describe("spec: reserved words", () => {
		test("reserved word as variable name is an error", () => {
			const input = `import System

pub func main = () {
	var out = StringBuilder()
}
`;
			expect(parse(input, core).errors).toEqual([
				test_error(input, "'out' is a reserved word and cannot be used as a name", 4, 6),
			]);
		});

		test("class is retired with a dedicated error", () => {
			const input = `
class Box { var int value }
`;
			const parsed = parse(input, core);
			expect(parsed.errors).toEqual([
				test_error(
					input,
					"'class' has retired — declare `mv struct` (single-owner, move-only) and spell sharing where it happens (`ref`, `Box<T>`, `Locked<T>`, `WeakHandle<T>`)",
					2,
					1,
				),
			]);
		});

		test("try and catch are reserved (the error-side handler)", () => {
			const input = `import System

pub func main = () {
	var try = 1
	var catch = 2
}
`;
			expect(parse(input, core).errors).toEqual([
				test_error(input, "'try' is a reserved word and cannot be used as a name", 4, 6),
				test_error(input, "'catch' is a reserved word and cannot be used as a name", 5, 6),
			]);
		});

		test("keyword type names are declarable and callable", () => {
			const input = `
struct view {
    var int id
}

pub func main = () {
    var v = view(7)
    Console.write("\\{v.id}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a keyword trait name conforms and binds trait-typed", () => {
			const input = `
trait view {
    func draw = (self)
}

struct Window: view {
    pub func draw = (self) {
        Console.write("drawing")
    }
}

pub func main = () {
    const view w = Window()
    w.draw()
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("bindings named with a reserved word still error", () => {
			const input = `import System

pub func main = () {
	var string view = "x"
}
`;
			expect(parse(input, core).errors).toEqual([
				test_error(input, "'view' is a reserved word and cannot be used as a name", 4, 13),
			]);
		});

		test("keyword case names are declarable and dot-accessed", () => {
			const input = `
enum Status {
    case todo
    case done
    case unsafe
}

bitset Perm {
    case read
    case import
}

func label = (Status s, out string) {
    return match s {
        case .todo -> "todo"
        case .done -> "done"
        case .unsafe -> "unsafe"
    }
}

pub func main = () {
    var s = Status.todo
    Console.write(label(s))
    s = .done
    Console.write(label(s))
    Console.write("\\{s == Status.done}")
    var flags = Perm.read | Perm.import
    Console.write("\\{flags == Perm.import}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("case payload parameter names stay reserved", () => {
			const input = `import System

enum Res {
	case ok(int out)
}
`;
			expect(parse(input, core).errors).toEqual([
				test_error(input, "'out' is a reserved word and cannot be used as a name", 4, 14),
			]);
		});
	});
});
