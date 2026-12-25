// README.md's code examples, one describe block per README section.

import { describe, expect, test } from "vite-plus/test";

import { compile_main, compile_module } from "./_helpers.ts";

describe("types_variables", () => {
	describe("readme: data types", () => {
		test("basic types", () => {
			const input = `
const i = 1
const uint u = 2
const int8 small = 3
const f = 3.0
const s = "hello"
const c = 'h'
const ready = true
const int[] arr = [1, 2, 3]
var int? maybe = null
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: variables", () => {
		test("const, var, and inference", () => {
			const input = `
const name = "Alice"
var age = 30
var count = 10
`;
			expect(compile_main(input)).toEqual([]);
		});
	});
});

describe("expressions", () => {
	describe("readme: strings", () => {
		test("concatenation, repetition, interpolation", () => {
			const input = `
const name = "Alice"
var age = 30
const string greeting = "Hello, " + name
const string dashes = "-" * 10
Console.write("You are \\{age} years old.")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("view string slice returns a non-mv view", () => {
			const input = `
const greeting = "Hello, world"
if greeting.length >= 5 {
    view hi = greeting.slice(0, 5)
    Console.write(hi.to_string())
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});
});

describe("control_flow", () => {
	describe("readme: control flow", () => {
		test("if/else, switch, match, while, for", () => {
			const input = `
enum Direction {
    case north
    case south
    case east
    case west
}

var x = 5
var Direction direction = Direction.north
const int[] items = [1, 2, 3]

if x > 0 {
    Console.write("positive")
} else {
    Console.write("zero")
}

switch {
    case x > 100 -> Console.write("big")
    case x > 10 -> Console.write("medium")
	case _ -> Console.write("small")
}

const label = match direction {
    case .north -> "N"
    case .south -> "S"
	case _ -> "?"
}

while x < 10; x += 1 {
    Console.write("\\{x}")
}

for item of items {
    Console.write("\\{item}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});
});

describe("functions", () => {
	describe("readme: functions", () => {
		test("function bodies, arrow form, defaults, variadic", () => {
			const input = `
func add = (int a, int b, out int) {
    return a + b
}

pub func double = (int x, out int) => x * 2

Console.write("\\{add(1, 2)}")

func greet = (string name = "world", string greeting = "Hello") {
    Console.write("\\{greeting}, \\{name}!")
}

greet()
greet("Alice")
greet(greeting = "Hi")

func sum = (...int numbers, out int) {
    var total = 0
    for i of 0..numbers.length {
        total += numbers.at(i)
    }
    return total
}

sum(1, 2, 3)
`;
			expect(compile_main(input)).toEqual([]);
		});
	});
});

describe("structs_classes", () => {
	describe("readme: ownership", () => {
		test("mv struct with ref self method and mv field", () => {
			const input = `
mv struct Box {
	var int value
}

mv struct Holder {
	mv Box content
}

func take = (mv Box b, out int) {
	return b.value
}

pub func main = () {
	const h = Holder(mv Box(7))
	var b = Box(42)
	var int v = take(mv b)
	Console.write("\\{v} \\{h.content.value}")
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: extension methods", () => {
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

	describe("readme: auto-derived methods", () => {
		test("Equatable and Stringable derive methods", () => {
			const input = `
pub struct Point : Equatable, Stringable {
    pub var int x
    pub var int y
}

const a = Point(1, 2)
const b = Point(1, 2)
const same = a == b
const diff = a != b
const s = a.to_string()
`;
			expect(compile_main(input)).toEqual([]);
		});
	});
});

describe("enums_traits", () => {
	describe("readme: enums", () => {
		test("plain enum, enum with associated data, shorthand", () => {
			const input = `
pub enum Direction {
    case north
    case south
    case east
    case west
}

pub enum Shape {
    case circle(int radius)
    case rect(int width, int height)
}

var Direction dir = .east
const shape = Shape.rect(10, 20)
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("readme: traits", () => {
		test("trait with implementing struct assigned to trait type", () => {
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

describe("pattern_matching_bitsets", () => {
	describe("readme: pattern matching", () => {
		test("match on enum with associated data, binding the payload", () => {
			const input = `
pub enum Shape {
    case circle(int radius)
    case rect(int width, int height)
}

const shape = Shape.rect(10, 20)
const message = match shape {
    case .circle(r) -> "radius \\{r}"
    case .rect(w, h) -> "\\{w}x\\{h}"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a guard refines an arm", () => {
			const input = `
pub enum Shape {
    case circle(int radius)
    case rect(int width, int height)
}

const shape = Shape.rect(10, 20)
const label = match shape {
    case .rect(w, h) && w == h -> "square"
    case .rect(w, h) -> "\\{w}x\\{h}"
    case .circle(r) -> "radius \\{r}"
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("alternatives share one arm", () => {
			const input = `
pub enum Shape {
    case circle(int radius)
    case rect(int width, int height)
}

const shape = Shape.rect(10, 20)
const side = match shape {
    case .circle(n), .rect(n, _) -> n
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});
});

describe("destructuring", () => {
	describe("readme: destructuring", () => {
		test("tuple, array, and struct destructuring", () => {
			const input = `
struct Point {
	var int x
	var int y
}
pub func main = () {
	// Tuples — bind positionally
	func get_person = (int id, out [string, int]) {
		return ["Andrew", id + 100]
	}
	var [pname, page] = get_person(12)
	var [a, b] = [11, "hello"]

	// Arrays — bind positionally by index
	const int[] nums = [1, 2, 3]
	var [first, second, third] = nums

	// Structs and classes — bind by field name (bare name or field = name)
	const p = Point(3, 4)
	var [x, y] = p
	var [x = px, y = py] = p
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("anonymous struct destructures by field name", () => {
			const input = `
pub func main = () {
	const p = [ name = "C", x = 25, y = 70 ]
	Console.write("\\{p.name} \\{p.x} \\{p.y}")
	var [x, y] = p   // destructures by field name
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});
});

describe("null_errors", () => {
	describe("readme: null safety", () => {
		test("nullable types and the compile-time null tracking", () => {
			const input = `
var int? maybe = null        // any type can be nullable

var int? x = 5
const y = x + 1              // OK — the compiler knows x is not null

var int? n = null
const bad = n + 1            // Error: Variable 'n' is null
`;
			const errors = compile_main(input, { arch: "c", platform: "macos" });
			expect(errors.some((e) => e.message.includes("Variable 'n' may be null"))).toBe(true);
		});

		test("?. chains read on the non-null path; ?? picks the fallback", () => {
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

func score_or = (int id, out int) {
    var p = find(id)
    return p?.score ?? 0     // the fallback runs only when p is null
}
`;
			expect(compile_module(input, { arch: "c", platform: "macos" })).toEqual([]);
		});
	});

	describe("readme: early-exit coalesce", () => {
		test("?? return binds the value or exits", () => {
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

func score_of = (int id, out int) {
    const p = find(id) ?? return -1   // non-null from here on
    return p.score
}
`;
			expect(compile_module(input, { arch: "c", platform: "macos" })).toEqual([]);
		});
	});

	describe("readme: error handling", () => {
		test("error enums, T ! E results, and lifted bare returns", () => {
			const input = `
error FetchError {
    case notfound
}

func fetch = (string url, out int ! FetchError) {
    if url == "" {
        return .notfound     // lifts to Result.fail
    }
    return 7                 // lifts to Result.ok
}

var result = fetch("u")
match result {
    case .ok(value) -> Console.write("\\{value}")
    case .fail(err) -> Console.write("failed")
}

const body = fetch("example.com") !! 0   // the value, or 0 on failure

func reload = (string url, out int ! FetchError) {
    return fetch(url)!                   // propagate to the caller
}
`;
			expect(compile_main(input, { arch: "c", platform: "macos" })).toEqual([]);
		});

		test("try expr catch handles the error side at the point of encounter", () => {
			const input = `
error FetchError {
    case notfound
}

func fetch = (string url, out int ! FetchError) {
    if url == "" {
        return .notfound
    }
    return 7
}

func describe = (string url, out int) {
    return try fetch(url) catch {
        case .notfound -> -1
    }
}
`;
			expect(compile_module(input, { arch: "c", platform: "macos" })).toEqual([]);
		});
	});
});

describe("memory_borrow", () => {
	describe("readme: memory management", () => {
		test("struct with custom #init and #destroy", () => {
			const input = `
mv struct Transaction {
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
	});

	describe("readme: ownership and borrows", () => {
		test("mv mv field and mv mv parameter", () => {
			const input = `
mv struct Crate {
    var int value
}

mv struct Holder {
    mv Crate content
}

func take = (mv Crate c) {
    Console.write("\\{c.value}")
}

pub func main = () {
    const h = Holder(mv Crate(7))
    var c = Crate(42)
    take(mv c)
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("view string slice borrows from source", () => {
			const input = `
pub func main = () {
    var s = "hello world"
    view v = s.slice(0, 5)
    Console.write(v.to_string())
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("using a view after reassigning its source is rejected", () => {
			const input = `
pub func main = () {
    var s = "hello world"
    view v = s.slice(0, 5)
    s = "changed"
    Console.write("\\{v.length}")
}
`;
			expect(compile_module(input).some((e) => e.message.includes("invalidat"))).toBe(true);
		});
	});
});

describe("operators_constraints", () => {
	describe("readme: generics", () => {
		test("generic free function infers T from the call site", () => {
			const input = `
struct Slot<T> {
    var T value
}

func unwrap<T> = (Slot<T> slot, out T) {
    return slot.value
}

const b = Slot<int>(42)
const v = unwrap(b)
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: constraints", () => {
		test("parameter constraint — ok call compiles", () => {
			const input = `
func restricted = (int x: x > 5) {
    Console.write("\\{x}")
}

restricted(10)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("parameter constraint — violating call is an error", () => {
			const input = `
func restricted = (int x: x > 5) {
    Console.write("\\{x}")
}

restricted(2)
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("constraint"))).toBe(true);
		});

		test("in-bounds reads discharge: guarded read and range-for", () => {
			const input = `
func sum = (...int nums, out int) {
    // ok, because we make sure we are in bounds:
    const second = if nums.length > 2 -> nums.at(1)
                   else -> -1

    // ok, because we know we are in bounds in each iteration:
    var result = 0
    for i of 0..nums.length {
        result += nums.at(i)
    }
    return result + second
}

sum(1, 2, 3)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("an unproven bounds read is an error", () => {
			const input = `
func first = (...int nums, out int) {
    // not ok, because we don't know how many items are in nums:
    return nums.at(0)
}

first(1)
`;
			const errors = compile_main(input);
			expect(errors.some((e) => e.message.includes("cannot be verified"))).toBe(true);
		});
	});
});

describe("comptime", () => {
	describe("readme: compile-time metaprogramming", () => {
		test("#if selects code per compile target", () => {
			const body = `
#if META.arch == "c" {
    Console.write_line("portable path")
} else {
    Console.write_line("not c")
}
`;
			expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
			expect(compile_main(body, { arch: "aarch64", platform: "macos" })).toEqual([]);
		});
	});
});

describe("concurrency", () => {
	describe("readme: concurrency — Channel", () => {
		test("a typed channel carries strings between tasks", () => {
			const input = `
func produce = (Channel<string> ch) {
    ch.send("ping")
}

pub func main = () {
    var ch = Channel<string>()
    async {
        Coroutine(produce(ch)).start()
    }
    Console.write_line(ch.receive() !! "")   // "ping"
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});
});

describe("stdlib", () => {
	describe("readme: standard library — Ansi", () => {
		test("bg_red, bold, green styling helpers", () => {
			const input = `
Console.write("\\{Ansi.bg_red("ERROR")}: it didn't work")
Console.write_line(Ansi.bold(Ansi.green("success")))
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: ffi", () => {
		test("a program declares and calls a foreign func", () => {
			const input = `
foreign func getenv = (string name, out string)

pub func main = () {
    Console.write_line(getenv("HOME"))
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});
});
