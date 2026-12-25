// SPEC.md examples: expressions, statements and destructuring.

import { describe, expect, test } from "vite-plus/test";

import parse from "../../src/parse.ts";
import test_error from "../test_error.ts";
import { compile_main, compile_module, core } from "./_helpers.ts";

describe("expressions", () => {
	describe("spec: variables", () => {
		test("basic declarations", () => {
			const input = `
const name = "Alice"
var age = 30
var uint count = 10
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("view and var view declarations", () => {
			const input = `
const greeting = "hello"
view a = greeting.slice(0, 3)
var view b = greeting.slice(0, 3)
b = greeting.slice(1, 4)
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: literals", () => {
		test("numbers, strings, chars, bools, null", () => {
			const input = `
const a = 42
const b = 3.14
const c = -5
const s = "Hello, World!"
const ch = 'h'
const flag = true
var int? nothing = null
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("hex, octal, and binary integer literals", () => {
			const input = `
const int hex = 0xFF
const int oct = 0o377
const int bin = 0b11111111
const int grouped = 0xCAFE_F00D
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("integer literal bases inferred as int", () => {
			const input = `
const mask = 0xFF00FF00
const perms = 0o755
const flags = 0b101010
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: arrays", () => {
		test("array literals and operations", () => {
			const input = `
const numbers = [1, 2, 3, 4, 5]
const int[] empty = []
const combined = [1, 2] + [3, 4]
const repeated = [1, 2] * 3
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: ranges", () => {
		test("range expression", () => {
			const input = `
const range = 0..5
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: operators", () => {
		test("arithmetic and comparison", () => {
			const input = `
var x = 5
x = x + 2
x = x - 1
x = x * 3
x = x / 2
x = x % 4
var bool b = x > 0 && x < 10 || x == 5
var int y = (x << 2) & 3 | 1 ^ 0
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("bitwise operators bind tighter than comparisons", () => {
			// The Go/Rust order (unlike C): `flags & mask == mask` reads as
			// `(flags & mask) == mask` with no parentheses. Under the old C-like
			// order this parsed as `flags & (mask == mask)` — a bitset-and-bool
			// type error — so a clean check pins the new order.
			const input = `
pub bitset Perms {
	case read
	case write
}
var flags = Perms.read | Perms.write
var bool can_write = flags & Perms.write == Perms.write
var bool all = flags & Perms.read == Perms.read && flags & Perms.write == Perms.write
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: operator overloading", () => {
		test("add, sub, mul, div operator functions", () => {
			const input = `
struct Vec2 {
    var int x
    var int y
    func #op_add = (self, Vec2 other, out Vec2) { return Vec2(self.x + other.x, self.y + other.y) }
    func #op_sub = (self, Vec2 other, out Vec2) { return Vec2(self.x - other.x, self.y - other.y) }
    func #op_mul = (self, Vec2 other, out Vec2) { return Vec2(self.x * other.x, self.y * other.y) }
    func #op_div = (self, Vec2 other: other.x != 0 && other.y != 0, out Vec2) { return Vec2(self.x / other.x, self.y / other.y) }
}
const a = Vec2(4, 6)
const b = Vec2(1, 2)
const sum = a + b
const diff = a - b
const prod = a * b
const quot = a / b
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("#op_mod (% operator function on structs)", () => {
			const input = `
struct Vec2 {
    var int x
    var int y
    func #op_mod = (self, Vec2 other: other.x != 0 && other.y != 0, out Vec2) { return Vec2(self.x % other.x, self.y % other.y) }
}
const a = Vec2(4, 6)
const b = Vec2(1, 2)
const rem = a % b
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("compound assignment routes to operator functions", () => {
			// SPEC, Operator Functions: "Compound assignment (+=, -=, *=, /=, %=)
			// routes to the same operator functions when the left operand is a
			// struct with the matching #op_* defined."
			const input = `
struct Vec2 {
    var int x
    var int y
    func #op_mod = (self, Vec2 other: other.x != 0 && other.y != 0, out Vec2) { return Vec2(self.x % other.x, self.y % other.y) }
}
var a = Vec2(4, 6)
var b = Vec2(1, 2)
a %= b
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("division and modulo by zero (divisor contract)", () => {
			const input = `
struct Ratio {
    var int value

    func #op_div = (self, int scale: scale != 0, out Ratio) {
        return Ratio(self.value / scale)
    }
}

var r = Ratio(100)
var half = r / 2        // 2 is provably non-zero

var n = 2
var q = 10 / n          // n's initializer proves it non-zero

if n != 0 {
    var third = 10 / n  // the guard discharges the divisor contract
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("equality operator functions (#op_eq / #op_ne)", () => {
			const input = `
struct Vec2 {
    var int x
    var int y
    func #op_eq = (self, Vec2 other, out bool) { return self.x == other.x && self.y == other.y }
}
const a = Vec2(1, 2)
const b = Vec2(1, 2)
const c = Vec2(3, 4)
const same = a == b
const diff = a != c
`;
			expect(compile_main(input)).toEqual([]);
		});
		test("#op_cmp gives a struct the ordering operators, generic code included", () => {
			const input = `
struct Version {
    var int major
    var int minor

    func #op_cmp = (self, Version other, out int) {
        if self.major != other.major {
            return self.major - other.major
        }
        return self.minor - other.minor
    }
}

func larger<T> = (T a, T b, out T) {
    if a > b {
        return a
    }
    return b
}

const a = Version(1, 2)
const b = Version(1, 10)
const older = a < b
const top = larger(a, b)
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a struct without #op_cmp has no ordering", () => {
			const input = `
struct Point {
    var int x
}

const lt = Point(1) < Point(2)
`;
			expect(compile_module(input).map((e) => e.message)).toContain(
				"No operator < defined for type Point — declare '#op_cmp' (a negative, zero or positive int) to order it",
			);
		});
	});

	describe("spec: cast operator", () => {
		test("explicit casts", () => {
			const input = `
const x = 42
const float f = x as float
const int8 b = x as int8
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("custom struct casting", () => {
			const input = `
struct Dog {
    var int value
    func #op_as = (self, out Cat) {
        return Cat(self.value + 1)
    }
}
struct Cat {
    var int value
}
const dog = Dog(9)
const cat = dog as Cat
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("enum case casts (checked narrow, sound widen)", () => {
			const input = `
mv enum Res {
    case err(string message)
    case ok(int count)
}
var r = Res.ok(42)
var Res.ok ok = r as Res.ok
var back = ok as Res
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: string operations", () => {
		test("concatenation and repetition", () => {
			const input = `
const name = "World"
const greeting = "Hello, " + name
const dashes = "-" * 10
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: string interpolation", () => {
		test("interpolation in Console.write", () => {
			const input = `
const name = "Alice"
const age = 30
Console.write("Hello, \\{name}. You are \\{age} years old.")
const arr = [1, 2, 3]
Console.write("\\{arr}")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("floats render as their shortest round-trip text", () => {
			const input = `
Console.write_line("\\{0.1} \\{3.0} \\{1.0 / 3.0} \\{0.00001}")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("format specs: precision, width, zero-pad, base, grouping, exponential", () => {
			const input = `
var price = 9.5
var count = 3
var flags = 255
var label = "Go"
var total = price * (count as float)
var audience = 1234567
var speed = 0.00025
Console.write("total \\{total:.2}")
Console.write("[\\{label:>8}] [\\{count:03}] [\\{flags:x}]")
Console.write("[\\{label:<8}] [\\{flags:08X}] [\\{flags:b}]")
Console.write("\\{audience:n} viewers")
Console.write("\\{total:.2n} owed")
Console.write("speed \\{speed:.2e} m/s")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("format specs: custom patterns", () => {
			const input = `
var audience = 1234567
var total = 1234567.5
var share = 0.125
var debt = -9876
Console.write("\\{audience:#,##0} viewers")
Console.write("\\{total:#,##0.00} owed")
Console.write("\\{share:0.0%} share")
Console.write("\\{debt:#,##0.00;(#,##0.00)}")
Console.write("[\\{total:>14#,##0.00}]")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("format specs: patterns require a number", () => {
			const input = `
var string s = "x"
Console.write("\\{s:#,##0}")
`;
			const errors = compile_main(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("pattern requires an integer or float");
		});

		test("format specs: grouping on a string is an error", () => {
			const input = `
var string s = "x"
Console.write("\\{s:n}")
`;
			const errors = compile_main(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("grouping requires an integer or float");
		});

		test("format specs: exponential on an integer is an error", () => {
			const input = `
var n = 5
Console.write("\\{n:e}")
`;
			const errors = compile_main(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("exponential requires a float");
		});

		test("format specs: precision on a non-float is an error", () => {
			const input = `
var n = 5
Console.write("\\{n:.2}")
`;
			const errors = compile_main(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("precision requires a float");
		});

		test("format specs: base on a non-integer is an error", () => {
			const input = `
var string s = "x"
Console.write("\\{s:x}")
`;
			const errors = compile_main(input);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("base requires an integer");
		});
	});

	describe("spec: indexing", () => {
		test("array and string indexing", () => {
			const input = `
const arr = [10, 20, 30]
const first = arr.at(0)
const str = "hello"
const second = str.at(1)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("constant out-of-bounds is an error", () => {
			const input = `
const arr = [10, 20, 30]
const x = arr.at(5)
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
		});

		test("runtime-checked accessors: at_or_null, at_or", () => {
			const input = `
var arr = [10, 20, 30]
var c = arr.at_or_null(50) ?? 0
var v = arr.at_or(50, 0)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("at_or_null on a nested array returns a nullable row", () => {
			const input = `
const grid = [[1, 2], [3]]
const row = grid.at_or_null(1) ?? [0]
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: slicing", () => {
		test("slice, to_string, length, and at", () => {
			const input = `
const str = "hello world"
if str.length == 11 {
	view v = str.slice(0, 5)
	Console.write(v.to_string())
	Console.write("\\{v.length}")
	Console.write(v.at(1).to_string())
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("view string[] is a view of string elements", () => {
			const input = `
func total_length = (view string[] words, out int) {
    var t = 0
    for w of words {
        t = t + w.length
    }
    return t
}

const words = ["a", "bb", "ccc"]
const n = total_length(words.slice(0, 2))
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("array and list slices return a view of elements", () => {
			const input = `
const nums = [10, 20, 30, 40, 50]
view s = nums.slice(1, 4)
Console.write("\\{s.length}")
Console.write("\\{s.at(0)}")
Console.write("\\{s.at(2)}")

var list = List<int>()
list.push(1)
list.push(2)
list.push(3)
view t = list.slice(0, 2)
Console.write("\\{t.at(1)}")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("var view is a re-pointable mutable view", () => {
			const input = `
var greeting = "hello world"
var view hi = greeting.slice(0, 5)
hi = greeting.slice(6, 11)
Console.write(hi.to_string())
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("const view explicit type is equivalent to view keyword", () => {
			const input = `
const str = "hello world"
const view string v = str.slice(0, 5)
Console.write(v.to_string())
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("view keyword with an explicit element type is a const view", () => {
			const input = `
var greeting = "hello world"
view string hi = greeting.slice(0, 5)
Console.write(hi.to_string())
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("binding a view without the view keyword is an error", () => {
			const errors = compile_main(`
const str = "hello world"
var v = str.slice(0, 5)
`);
			expect(errors.some((e) => e.message.includes("view"))).toBe(true);
		});

		test("view keyword on a non-view value is an error", () => {
			const errors = compile_main(`view v = "hello"`);
			expect(errors.some((e) => e.message.includes("view"))).toBe(true);
		});

		test("user-defined Viewable container delegates slice to its Buffer", () => {
			const input = `
pub mv struct UserList: Viewable {
	var length = 0
	mv Buffer<int> items = Buffer<int>()
	pub func slice = (
		self,
		int start: start >= 0,
		int end: end >= start && end <= self.items.cap,
		out view int,
	) {
		return self.items.slice(start, end)
	}
}
`;
			// The struct declares a slice that returns a view borrowing from self —
			// sound and allowed (the caller re-roots it at the receiver). The
			// delegation must carry the backing Buffer's `end <= cap` bound.
			expect(compile_module(input)).toEqual([]);
		});

		test("returning a view is an error", () => {
			const errors = compile_module(`
func bad = (string s: s.length >= 3, out view string) {
	return s.slice(0, 3)
}
pub func main = () { Console.write("x") }
`);
			expect(errors.some((e) => e.message.includes("borrowed reference"))).toBe(true);
		});

		test("returning a view that borrows from a parameter is an error", () => {
			const errors = compile_module(`
func bad = (int[] a: a.length >= 2, out view int) {
	return a.slice(0, 2)
}
pub func main = () { Console.write("x") }
`);
			expect(errors.some((e) => e.message.includes("borrowed reference"))).toBe(true);
		});

		test("using a view after reassigning its source is an error", () => {
			const input = `
var string s = "hello"
if s.length == 5 {
	view v = s.slice(0, 3)
	s = "world"
	Console.write("\\{v.length}")
}
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("invalidat"))).toBe(true);
		});

		test("a view returned by a call borrows from its arguments", () => {
			const errors = compile_module(`
func same = (view string s, out view string) => s

pub func main = () {
	var name = "ada".copy()
	view v = same(name)
	name = "grace".copy()
	Console.write("\\{v.length}")  // Error: v may point into the old name
}
`);
			expect(errors.map((e) => e.message)).toEqual([expect.stringContaining("invalidated")]);
		});

		test("a struct may declare view fields (zero-copy slices in containers)", () => {
			const input = `
pub struct Line {
	var view string text
	var start = 0
	var len = 0
}

var doc = "name other"
var first = Line(doc.slice(0, 4))
first.text.to_string()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("returning a struct whose view field borrows from this scope is an error", () => {
			const errors = compile_module(`
struct Line {
	var view string text
}
func make_line = (out Line) {
	var doc = "hi"
	return Line(doc.slice(0, 2))
}
pub func main = () { Console.write("x") }
`);
			expect(errors.some((e) => e.message.includes("'view' field(s) borrow"))).toBe(true);
		});
	});

	describe("spec: field access", () => {
		test("a field is read from a value, not the type", () => {
			const input = `
struct Circle {
    pub const sides = 1
    var float radius

    pub func pi = (out float) => 3.14159
}

const pi = Circle.pi()
const sides = Circle.sides
`;
			const errors = compile_module(input);
			expect(errors).toHaveLength(1);
			expect(errors[0].message).toMatch(/^'sides' is a field of each 'Circle' value/);
		});

		test("access struct field", () => {
			const input = `
struct Point {
    var int x
    var int y
}
const point = Point(5, 10)
const x = point.x
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: method calls", () => {
		test("instance and static method calls", () => {
			const input = `
struct Point {
    var int x
    var int y
    func add = (self, Point other, out Point) {
        return Point(self.x + other.x, self.y + other.y)
    }
}
const point = Point(5, 10)
const summed = point.add(Point(1, 2))
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: global variables", () => {
		test("a file-scope var is visible to every function in the file", () => {
			const input = `
var total = 0

func bump = () {
    total += 1
}

pub func main = () {
    bump()
    bump()
    Console.write_line("\\{total}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: integer overflow", () => {
		test("integer arithmetic wraps silently", () => {
			const input = `
var uint8 a = 200
a += 100
Console.write("\\{a}")

var int8 b = 120
b += 120
Console.write("\\{b}")
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: integer overflow (shifts)", () => {
		test("shift counts are taken modulo the operand width", () => {
			const input = `
var x = 1
x = x << 70
Console.write("\\{x}")

var int32 y = 1
y = y << 33
Console.write("\\{y}")
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: literal coercion", () => {
		test("valid literal coercion", () => {
			const input = `
const int8 x = 42
const uint8 y = 255
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("out-of-range literal is an error", () => {
			const input = `
const int8 z = 256
`;
			const errors = compile_main(input);
			expect(errors.length).toBeGreaterThan(0);
		});

		test("non-decimal literals coerce when in range", () => {
			const input = `
const uint8 byte = 0xFF
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("non-decimal literal out of range is an error", () => {
			const input = `
const uint8 overflow = 0x100
`;
			const errors = compile_main(input);
			expect(errors.length).toBeGreaterThan(0);
		});

		test("constant expressions convert where their value fits", () => {
			const input = `
const uint32 limit = 4294967295 - 1000
const uint64 bit = 1 << 40
const mask = 0xFF << 8
const uint16 field = mask
var uint64 flags = 0
flags = flags | (1 << 63)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a constant may reach into uint64's upper half", () => {
			expect(
				compile_main(`
const uint64 high = (1 << 63) | 1
const uint64 sum = (1 << 63) + (1 << 62)
`),
			).toEqual([]);
		});

		test("a const holds its value as its own type", () => {
			const errors = compile_main(`
const int c = 1 << 63
const uint64 d = c
`);
			expect(errors.length).toBeGreaterThan(0);
		});

		test("a constant that does not fit is an error", () => {
			const errors = compile_main(`
const uint8 big = 200 + 100
`);
			expect(errors.map((e) => e.message)).toEqual([
				"Type mismatch in declaration: int (expected uint8)",
			]);
		});

		test("a negative constant never fits an unsigned type", () => {
			const errors = compile_main(`
const uint64 all = -1
`);
			expect(errors.map((e) => e.message)).toEqual([
				"Type mismatch in declaration: int (expected uint64)",
			]);
		});
	});

	describe("spec: type-to-type coercion", () => {
		test("unsigned to larger int", () => {
			const input = `
const uint8 a = 255
const int b = a
const uint c = a
const uint32 d = 4000000000
const int e = d
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("same-width signed types coerce both ways", () => {
			// `int` is 64 bits, the same width as `int64`
			const input = `
var int64 a = 1
a += 1
const int b = a
const int64 c = b
var uint64 d = 1
d += 1
const uint e = d
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("narrowing is an error", () => {
			const input = `
var a = 1
a += 1
const int32 b = a
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("Type mismatch"))).toBe(true);
		});

		test("int32 widens to int64", () => {
			const input = `
const int32 f = -7
const int64 g = f
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("signed to unsigned needs an explicit as; uint32 widens to int", () => {
			const input = `
func add_count = (uint64 total, int count, out uint64) {
    return total + count as uint64   // explicit: count is signed
}

func add_small = (int count, uint32 small, out int) {
    return count + small             // Valid: uint32 converts to int
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("implicit signed-to-unsigned and narrowing unsigned-to-signed are errors", () => {
			const input = `
func add_count = (uint64 total, int count, out uint64) {
    return total + count
}

func mask = (uint64 bits, int keep, out uint64) {
    return bits & keep
}

func add_back = (int count, uint64 total, out int) {
    return count + total
}
`;
			expect(compile_module(input).map((e) => e.message)).toEqual([
				"Type mismatch in operation: cannot implicitly convert signed int to unsigned uint64; use 'as uint64'",
				"Type mismatch in operation: cannot implicitly convert signed int to unsigned uint64; use 'as uint64'",
				"Type mismatch in operation: cannot implicitly convert unsigned uint64 to signed int (it may not fit); use 'as int'",
			]);
		});

		test("a signed value does not convert to unsigned in a declaration", () => {
			const input = `
var count = 3
count += 1
const uint64 total = count
`;
			expect(compile_main(input).map((e) => e.message)).toEqual([
				"Type mismatch in declaration: cannot implicitly convert signed int to unsigned uint64; use 'as uint64'",
			]);
		});

		test("mixed-sign comparisons compare values in either order", () => {
			const input = `
func in_range = (int i, uint64 size, out bool) {
    return i >= 0 && i < size
}

func past_end = (uint64 size, int i, out bool) {
    return size <= i
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a mixed-sign comparison of two calls is an error", () => {
			const input = `
func id = (int x, out int) => x
func size = (out uint64) => 10

func check = (out bool) {
    return id(-1) < size()
}
`;
			expect(compile_module(input).map((e) => e.message)).toEqual([
				"Comparing a signed int with an unsigned uint64: bind one side to a variable first, or use 'as'",
			]);
		});

		test("a shift count may be any integer type", () => {
			const input = `
func shift = (uint32 bits, int n, out uint32) {
    return bits << n        // a uint32, shifted by an int count
}

func power_of_two = (uint8 k, out int) {
    return 1 << k           // an int: a literal left operand is an int
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: structs (overview)", () => {
		test("struct with methods and usage", () => {
			const input = `
pub struct Point {
    pub var int x
    pub var int y
    pub func translate = (ref self, int dx, int dy) {
        self.x = self.x + dx
        self.y = self.y + dy
    }
    pub func distance_from_origin = (self, out int) {
        return (self.x * self.x + self.y * self.y)
    }
}
var p = Point(3, 4)
p.translate(1, 1)
const d = p.distance_from_origin()
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: traits (overview)", () => {
		test("trait implementation and polymorphic assignment", () => {
			const input = `
pub trait Printable {
    func to_string = (self, out string)
}
pub struct Point : Printable {
    pub var int x
    pub var int y
    pub func to_string = (self, out string) {
        return "Point(\\{self.x}, \\{self.y})"
    }
}
const Printable p = Point(1, 2)
const s = p.to_string()
`;
			expect(compile_main(input)).toEqual([]);
		});
	});
});

describe("statements", () => {
	describe("spec: if/else", () => {
		test("basic if/else with blocks", () => {
			const input = `
var x = 1
if x > 0 {
    Console.write("positive")
} else {
    Console.write("zero")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("if expression with else", () => {
			const input = `
var x = 1
const result = if x > 0 -> "positive"
               else -> "zero"
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("else if chain (nested else blocks)", () => {
			const input = `
var x = 1
if x > 0 {
    Console.write("positive")
} else {
    if x < 0 {
        Console.write("negative")
    } else {
        Console.write("zero")
    }
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("switch for chained conditions (no `else if`)", () => {
			const input = `
var x = 1
switch {
    case x > 0 -> Console.write("positive")
    case x < 0 -> Console.write("negative")
	case _ -> Console.write("zero")
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: if expression", () => {
		test("if -> return syntax", () => {
			const input = `
var condition = true
const result = if condition -> "yes"
               else -> "no"
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: match statement", () => {
		test("match with else", () => {
			const input = `
var x = 1
const result = match x {
    case 1 -> "one"
    case 2 -> "two"
	case _ -> "other"
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("match enum shorthand", () => {
			const input = `
enum Direction {
    case north
    case south
    case east
    case west
}
const direction = Direction.north
match direction {
    case .north -> Console.write("north")
    case .south -> Console.write("south")
    case .east -> Console.write("east")
    case .west -> Console.write("west")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("match bool exhaustive", () => {
			const input = `
var flag = true
match flag {
    case true -> Console.write("yes")
    case false -> Console.write("no")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("match enum with associated data (single payload)", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case .ok -> "it's ok"
    case .fail(code) -> "error \\{code} encountered"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (qualified case name)", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case Status.ok -> "it's ok"
    case Status.fail(code) -> "error \\{code} encountered"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (multiple cases with payloads)", () => {
			const input = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
    case empty
}
const shape = Shape.rect(3, 4)
const area = match shape {
    case .circle(r) -> r * r * 3
    case .rect(w, h) -> w * h
    case .empty -> 0
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (payload used in expression)", () => {
			const input = `
enum Number {
    case int(int value)
    case float(float value)
}
const n = Number.int(42)
const label = match n {
    case .int(v) -> "int: \\{v}"
    case .float(v) -> "float: \\{v}"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (else branch)", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case .fail(code) -> "error \\{code}"
	case _ -> "unknown"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (string payload)", () => {
			const input = `
mv enum Event {
    case click(string label)
    case quit
}
const event = Event.click("button")
const label = match event {
    case .click(name) -> name
    case .quit -> "quit"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (binding shadowing outer var)", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
const code = 99
const result = Status.fail(5)
const message = match result {
    case .fail(code) -> "inner code is \\{code}"
    case .ok -> "ok"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (multiple payloads used)", () => {
			const input = `
enum Pair {
    case pair(int a, int b)
}
const p = Pair.pair(1, 2)
const sum = match p {
    case .pair(x, y) -> x + y
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (nested in function)", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
func describe = (Status r, out string) => match r {
    case .ok -> "ok"
    case .fail(code) -> "error \\{code}"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (returned expression)", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
func code_of = (Status r, out int) {
    return match r {
        case .ok -> 0
        case .fail(code) -> code
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (tuple variable payload)", () => {
			const input = `
enum Coord {
    case point([int, int] at)
}
const c = Coord.point([1, 2])
const x = match c {
    case .point(p) -> p[0]
}
`;
			const errors = compile_module(input);
			// TODO: enabled once tuple-typed enum payloads are supported (parse gap).
			expect(errors.length).toBeGreaterThan(0);
		});

		test("match enum with associated data (calling method on payload)", () => {
			const input = `
mv enum Wrapper {
    case text(string s)
}
const w = Wrapper.text("hello")
const len = match w {
    case .text(s) -> s.length
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (all cases covered, no else)", () => {
			const input = `
enum Option {
    case some(int value)
    case none
}
const o = Option.some(7)
const v = match o {
    case .some(value) -> value
    case .none -> 0
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (payload compared in guard-like branch)", () => {
			const input = `
enum Number {
    case int(int value)
}
const n = Number.int(5)
const is_big = match n {
    case .int(value) -> value > 100
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (two enums, independent)", () => {
			const input = `
enum A {
    case x(int v)
    case y
}
mv enum B {
    case p(string s)
    case q
}
const a = A.x(1)
const b = B.p("hi")
const av = match a {
    case .x(v) -> v
    case .y -> 0
}
const bv = match b {
    case .p(s) -> s.length
    case .q -> 0
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (payload passed to function)", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
func report = (int c, out string) => "code is \\{c}"
const result = Status.fail(3)
const msg = match result {
    case .fail(code) -> report(code)
    case .ok -> "ok"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (reassigned enum value)", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
var Status result = Status.ok
result = Status.fail(8)
const message = match result {
    case .ok -> "ok"
    case .fail(code) -> "error \\{code}"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("match enum with associated data (payload in nested match branch)", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(2)
const outer = match result {
    case .fail(code) -> match result {
        case .fail(c) -> c
        case .ok -> 0
    }
    case .ok -> 0
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("exhaustiveness error when associated-data case missing", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case .ok -> "ok"
}
`;
			const errors = compile_module(input);
			expect(errors.some((e) => e.message.includes("Non-exhaustive"))).toBe(true);
		});

		test("error when payload arity mismatches enum case", () => {
			const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case .ok -> "ok"
    case .fail(a, b) -> "two"
}
`;
			const errors = compile_module(input);
			expect(errors.length).toBeGreaterThan(0);
		});
	});

	describe("spec: switch statement", () => {
		test("switch as expression", () => {
			const input = `
var x = 5
const size = switch {
    case x > 100 -> "big"
    case x > 10 -> "medium"
	case _ -> "small"
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: while loop", () => {
		test("basic while", () => {
			const input = `
var x = 0
while x < 10 {
    Console.write("\\{x}")
    x += 1
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("while with update clause", () => {
			const input = `
var x = 0
while x < 10; x += 1 {
    Console.write("\\{x}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: for loop", () => {
		test("for-of array", () => {
			const input = `
const int[] items = [1, 2, 3]
for item of items {
    Console.write("\\{item}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("for-of range", () => {
			const input = `
for i of 0..10 {
    Console.write("\\{i}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("for-of over a List reads it; an index loop changes it", () => {
			const input = `
var counts = List<int>()
counts.push(1)
for c of counts {
    Console.write("\\{c} of \\{counts.length}")   // reading is fine
}
for i of 0..counts.length {
    counts.set(i, counts.at(i) * 2)             // an index loop may change it
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("for-of over a List a call returns", () => {
			const input = `
func evens = (int count, mv out List<int>) {
    var l = List<int>()
    for i of 0..count {
        l.push(i * 2)
    }
    return l
}

func sum_evens = (int count, out int) {
    var total = 0
    for e of evens(count) {
        total += e
    }
    return total
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("for-of over an Enumerable conformer", () => {
			const input = `
mv struct Shelf: Enumerable<string> {
    mv List<string> books
    func at = (self, int i: i >= 0 && i < self.books.length, ref out string) {
        return self.books.at(i)
    }
}

var books = List<string>()
books.push("Emma")
books.push("Dune")
const shelf = Shelf(mv books)
for b of shelf {
    Console.write("\\{b} ")    // Emma Dune
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("for-of over a Map and a Set", () => {
			const input = `
var ages = Map<string, int>()
ages.set("Ada", 36)
ages.set("Alan", 41)
for [name, age] of ages {
    Console.write_line("\\{name} is \\{age}")
}

var tags = Set<string>()
tags.add("new")
for tag of tags {
    Console.write_line(tag)
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("for-of with a pattern", () => {
			const input = `
for [width, resizable] of [[640, true], [800, false]] {
    Console.write_line("\\{width} \\{resizable}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("for-of with update clause", () => {
			const input = `
const int[] items = [1, 2, 3]
var total = 0
for item of items; total += item {
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("for ref x of arr: mutable element access", () => {
			const input = `
var int[] nums = [1, 2, 3]
for ref n of nums {
    n = 0
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("for ref over a List borrows each element in place", () => {
			const input = `
var scores = List<int>()
scores.push(10)
scores.push(20)
for ref s of scores {
    s = s + 1       // the list now holds 11, 21
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("for ref on const array is an error", () => {
			const errors = compile_main(`
const int[] nums = [1, 2, 3]
for ref n of nums {
    n = 0
}
`);
			expect(errors.some((e) => e.message.includes("const"))).toBe(true);
		});

		test("for ref on range is an error", () => {
			const errors = compile_main(`for ref i of 0..10 { Console.write("\\{i}") }`);
			expect(errors.some((e) => e.message.includes("ref"))).toBe(true);
		});
	});

	describe("spec: break and continue", () => {
		test("break and continue inside while", () => {
			const input = `
var should_exit = false
var should_skip = false
while true {
    if should_exit {
        break
    }
    if should_skip {
        continue
    }
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: nested blocks", () => {
		test("bare block is a lexical scope; declarations die at the closing brace", () => {
			const input = `
const shared = "outer"
{
    var temp = "heap value".to_string()
    Console.write(temp)
}
Console.write(shared)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a block-local is invisible after the block", () => {
			const input = `
{
    var int temp = 5
}
Console.write(temp)
`;
			const errors = compile_main(input);
			expect(errors.some((e: any) => e.message.includes("Unknown value: temp"))).toBe(true);
		});

		test("return inside a nested block returns from the function", () => {
			const input = `
func pick = (int k, out int) {
    {
        if k == 0 {
            return 7
        }
    }
    return 9
}
Console.write("\\{pick(0)}\\{pick(1)}")
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: return", () => {
		test("return value", () => {
			const input = `
func get = (out int) {
    return 5
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: let vs -> outside expressions", () => {
		test("standalone `let` in function body is a compile error (not an implicit return)", () => {
			const input = `
func build = (int x, out string) {
    let "value is \\{x}"
}
`;
			const errors = compile_main(input);
			// By design `let` is not an implicit return; a function must use `return`.
			expect(errors.length).toBeGreaterThan(0);
		});
	});

	describe("spec: branch values", () => {
		test("one-line arms take `->`; block arms yield with `let`", () => {
			const input = `
var x = 1
const a = if x > 0 -> "yes"
          else -> "no"
const b = if x > 0 {
    let "yes"
} else {
    let "no"
}
const c = match x {
    case 1 -> "one"
    case _ -> "other"
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("`let` in a one-line branch names the `->` fix", () => {
			const input = `
var x = 1
const b = if x > 0 let "yes"
          else let "no"
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("'let' yields a block branch"))).toBe(true);
		});

		test("`->` in a block branch names the `let` fix", () => {
			const input = `
var x = 1
const b = if x > 0 {
    -> "yes"
} else {
    -> "no"
}
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("'->' doesn't yield a block"))).toBe(true);
		});

		test("a return inside a value branch returns from the function", () => {
			const input = `
func size = (string text, out int) {
    const n = if text == "" {
        return -1
    } else {
        let text.length
    }
    return n * 10
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: panic", () => {
		test("panic takes a parenthesized message", () => {
			const input = `
panic("something went wrong")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("panic without parens is an error", () => {
			const errors = compile_main(`panic "something went wrong"`);
			expect(errors.length).toBeGreaterThan(0);
			expect(errors.some((e) => e.message.includes("Expected ( after panic"))).toBe(true);
		});
	});

	describe("spec: todo", () => {
		test("todo takes a parenthesized message", () => {
			const input = `
todo("not implemented yet")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("todo without parens is an error", () => {
			const errors = compile_main(`todo "not implemented yet"`);
			expect(errors.length).toBeGreaterThan(0);
			expect(errors.some((e) => e.message.includes("Expected ( after todo"))).toBe(true);
		});
	});

	describe("spec: method/function calls as expressions", () => {
		test("match, switch, if as expressions", () => {
			const input = `
var x = 5
const label = match x {
    case 1 -> "one"
    case 2 -> "two"
	case _ -> "other"
}
const size = switch {
    case x > 100 -> "big"
    case x > 10 -> "medium"
	case _ -> "small"
}
const verdict = if x > 0 -> "yes"
                else -> "no"
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: imports", () => {
		test("top-level imports", () => {
			const input = `
import System
import System::Controls
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("module files are invisible to imports", () => {
			// docs/SCOPING.md: an import names a NAMESPACE directory. Geometry.nm
			// is a module file, not a namespace — the file-segment spelling is an
			// error.
			const input = `
import System::Controls::Geometry
`;
			expect(parse(input, core).errors).toEqual([
				test_error(
					input,
					"Can't import System::Controls::Geometry: imports name namespaces (folders), not module files or types --> use 'import System::Controls'",
					2,
					1,
				),
			]);
		});
	});

	describe("spec: qualified references", () => {
		test("namespace-qualified type and method references", () => {
			const input = `
import System
import System::Text
import System::Controls

const ok = Text::Regex.test("a+b", "aaab")
const size = Controls::Size()
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("unknown namespace prefix is an error", () => {
			const input = `import System

const size = Control::Geometry::Size()
`;
			expect(parse(input, core).errors).toEqual([
				test_error(input, "Namespace Control::Geometry is not imported", 3, 14),
			]);
		});
	});

	describe("spec: match payload bindings", () => {
		const types = `
mv struct Tab {
    var visits = 0
    mv history = List<string>()
}
mv enum Pane {
    case tab(Tab tab)
    case count(int n)
}
`;

		test("a struct payload is bound in place, a number is a copy", () => {
			const input = `${types}
func main = () {
    var pane = Pane.tab(Tab())
    match pane {
        case .tab(tab) {
            tab.visits += 1
            tab.history.push("home")
        }
        case .count(n) {
            n += 1
        }
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a payload matched out of an element read is read-only", () => {
			const input = `${types}
func main = () {
    var panes = [Pane.tab(Tab()), Pane.count(1)]
    match panes.at(0) {
        case .tab(tab) {
            tab.visits += 1
        }
        case .count(n) {
            n += 1
        }
    }
}
`;
			expect(compile_module(input).length).toBeGreaterThan(0);
		});
	});

	describe("spec: match guards", () => {
		test("guards refine arms and fall through to the next arm", () => {
			const input = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
}

func describe = (Shape s, out string) {
    return match s {
        case .rect(w, h) && w == h -> "square \\{w}"
        case .rect(w, h) -> "rect \\{w}x\\{h}"
        case .circle(radius) && radius > 10 -> "big circle"
        case .circle(radius) -> "circle \\{radius}"
    }
}

func sign = (int n, out string) {
    return match n {
        case 0 -> "zero"
        case _ && n < 0 -> "negative"
        case _ -> "positive"
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a guarded arm does not count toward exhaustiveness", () => {
			const input = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
}

func describe = (Shape s, out string) {
    return match s {
        case .rect(w, h) && w == h -> "square"
        case .circle(radius) -> "circle"
    }
}
`;
			const errors = compile_module(input);
			expect(errors.some((e) => e.message.startsWith("Non-exhaustive match"))).toBe(true);
		});
	});

	describe("spec: or-patterns", () => {
		const SHAPE = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
    case dot
}
`;

		test("alternatives share one arm", () => {
			const input = `${SHAPE}
func size = (Shape s, out int) {
    return match s {
        case .circle(n), .rect(n, _) -> n
        case .dot -> 0
    }
}

func small = (int n, out bool) {
    return match n {
        case 1, 2, 3 -> true
        case _ -> false
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("alternatives must bind the same names", () => {
			const input = `${SHAPE}
func f = (Shape shape, out int) {
    return match shape {
        case .circle(n), .rect(w, h) -> 1
        case .dot -> 0
    }
}
`;
			const errors = compile_module(input);
			expect(
				errors.some(
					(e) => e.message === "Every alternative of an or-pattern must bind the same names",
				),
			).toBe(true);
		});
	});

	describe("spec: nested and struct patterns", () => {
		test("patterns nest through payloads and struct fields", () => {
			const input = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
}

enum Slot {
    case empty
    case full(Shape shape)
}

struct Point {
    var int x
    var int y
}

func slot = (Slot s, out string) {
    return match s {
        case .full(.circle(r)) -> "circle \\{r}"
        case .full(.rect(w, 0)) -> "flat \\{w}"
        case .full(_) -> "other shape"
        case .empty -> "empty"
    }
}

func where = (Point p, out string) {
    return match p {
        case [x = 0, y = 0] -> "origin"
        case [x = 0, y] -> "on the y axis at \\{y}"
        case [x, y] && x == y -> "diagonal"
        case _ -> "elsewhere"
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: range patterns", () => {
		test("ranges match a half-open or closed interval", () => {
			const input = `
func grade = (int score, out string) {
    return match score {
        case 90..=100 -> "A"
        case 80..90 -> "B"
        case _ && score >= 0 -> "C"
        case _ -> "invalid"
    }
}

func is_letter = (char c, out bool) {
    return match c {
        case 'a'..='z', 'A'..='Z' -> true
        case _ -> false
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});
});

describe("destructuring", () => {
	describe("spec: destructuring", () => {
		test("array destructuring", () => {
			const input = `
pub func main = () {
	const int[] arr = [1, 2, 3]
	var [a, b, c] = arr
	Console.write("\\{a} \\{b} \\{c}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("array destructuring out of bounds is an error", () => {
			const input = `
pub func main = () {
	var [a, b, c] = [1, 2]
}
`;
			const errors = compile_module(input);
			expect(errors.some((e) => e.message.includes("Cannot destructure index 2 of an array"))).toBe(
				true,
			);
		});

		test("discard an array position with underscore", () => {
			const input = `
pub func main = () {
	const int[] nums = [1, 2, 3]
	var [first, _, last] = nums
	Console.write("\\{first} \\{last}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("struct destructuring (bare names)", () => {
			const input = `
struct Point {
	var int x
	var int y
}
pub func main = () {
	const p = Point(3, 4)
	var [x, y] = p
	Console.write("\\{x} \\{y}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("struct destructuring (rename)", () => {
			const input = `
struct Point {
	var int x
	var int y
}
pub func main = () {
	const p = Point(3, 4)
	var [x = px, y = py] = p
	Console.write("\\{px} \\{py}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("struct destructuring (partial)", () => {
			const input = `
struct Box {
	var int width
	var int height
	var int depth
}
pub func main = () {
	const b = Box(2, 4, 6)
	var [width = w, depth = d] = b
	Console.write("\\{w} \\{d}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("mv-struct mv destructuring", () => {
			const input = `
mv struct Totals {
	var int count
	var int total
}
pub func main = () {
	var c = Totals(5, 50)
	var [count = mv n, total = mv t] = c
	Console.write("\\{n} \\{t}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("tuple literal transfers at last use; bindings own the temp", () => {
			const input = `
func make = (out [List<string>, List<int>]) {
	var t = List<string>()
	var c = List<int>()
	return [t, c]
}
pub func main = () {
	var [a, b] = make()
	Console.write("{a.length} {b.length}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("mv struct destructuring with rename", () => {
			const input = `
mv struct Slot {
	mv items = List<string>()
}
pub func main = () {
	var s = Slot()
	var [items = mv mine] = s
	Console.write(mine.length.to_string())
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("array mv destructuring is an error", () => {
			const input = `
pub func main = () {
	const int[] arr = [1, 2, 3]
	var [mv a] = arr
}
`;
			const errors = compile_module(input);
			expect(
				errors.some((e) => e.message.includes("mv destructuring requires a tuple or struct")),
			).toBe(true);
		});

		test("explicit mv destructuring from a named source", () => {
			const input = `
func make = (out [List<string>, List<int>]) {
	var t = List<string>()
	var c = List<int>()
	return [t, c]
}
pub func main = () {
	var pair = make()
	var [mv a, mv b] = pair
	Console.write("done")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("tuple element read after the literal is an error", () => {
			const input = `
pub func main = () {
	var t = List<string>()
	var c = List<int>()
	var pair = [t, c]
	t.push("more")
	Console.write(c.length.to_string())
}
`;
			const errors = compile_module(input);
			expect(errors.some((e) => e.message.includes("cannot copy 'List"))).toBe(true);
		});
	});
});
