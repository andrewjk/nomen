import { describe, expect, test } from "vite-plus/test";

import { compile_main, compile_module } from "./_helpers.ts";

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
	test("shift counts are taken modulo 64", () => {
		const input = `
var x = 1
x = x << 70
Console.write("\\{x}")

var int32 y = 1
y = y << 32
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

	test("mixed-sign comparison with an explicit as", () => {
		const input = `
func in_range = (int i, uint64 size, out bool) {
    return i >= 0 && (i as uint64) < size
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("mixed-sign comparisons are errors in either order", () => {
		const input = `
func in_range = (int i, uint64 size, out bool) {
    return i < size
}

func past_end = (uint64 size, int i, out bool) {
    return size <= i
}
`;
		expect(compile_module(input).map((e) => e.message)).toEqual([
			"Type mismatch in operation: cannot implicitly convert unsigned uint64 to signed int (it may not fit); use 'as int'",
			"Type mismatch in operation: cannot implicitly convert signed int to unsigned uint64; use 'as uint64'",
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
