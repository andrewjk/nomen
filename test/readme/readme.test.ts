// README.md's code examples, one describe block per README section.

import { describe, expect, test } from "vite-plus/test";

import { compile_main, compile_module } from "./_helpers.ts";

describe("quickstart", () => {
	describe("readme: quick start", () => {
		test("hello, world", () => {
			const input = `
pub func main = () {
    Console.write_line("Hello, World!")
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});
});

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

	describe("readme: arrays", () => {
		test("literals, at/set, + and *", () => {
			const input = `
var numbers = [1, 2, 3, 4, 5]
const first = numbers.at(0)
numbers.set(1, 99)

const combined = [1, 2] + [3, 4]
const repeated = [1, 2] * 3
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: tuples", () => {
		test("literal, field access, destructuring", () => {
			const input = `
const things = [1, "first"]
Console.write("\\{things._0} \\{things._1}")

func get_person = (int id, out [string, int]) {
    return ["Andrew", id + 100]
}

var [name2, age2] = get_person(12)
`;
			expect(compile_module(input)).toEqual([]);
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

	describe("readme: higher-order functions", () => {
		test("function-typed parameters and lambdas", () => {
			const input = `
func apply = (func (int, out int) mapper, int value, out int) {
    return mapper(value)
}

var func (int, out int) doubler = (x, out int) => x * 2

Console.write("\\{apply(doubler, 21)}")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("lambdas capture the locals around them", () => {
			const input = `
const base = 10
var func (int, out int) add_base = (x) => x + base
Console.write("\\{add_base(1)} \\{add_base(2)}")
`;
			expect(compile_main(input)).toEqual([]);
		});
	});
});

describe("structs_classes", () => {
	describe("readme: structs", () => {
		test("struct with methods and auto-init", () => {
			const input = `
pub struct Point {
    pub var int x
    pub var int y

    pub func translate = (ref self, int dx, int dy) {
        self.x = self.x + dx
        self.y = self.y + dy
    }

    pub func distance_from_origin = (self, out int) {
        return self.x * self.x + self.y * self.y
    }
}

var p = Point(3, 4)
p.translate(1, 1)
const d = p.distance_from_origin()
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: construction overrides", () => {
		test("struct constructed and passed to a function", () => {
			const input = `
mv struct Circle {
    mv string name
    var int center_x
    var int center_y
    var int radius
}

func print_circle = (Circle c) {
    Console.write("\\{c.center_x},\\{c.center_y},\\{c.radius}")
}

print_circle(Circle("C", 25, 70, 15))
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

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
		test("extend struct adds a method", () => {
			const input = `
struct Point {
    var int x
    var int y
}

extend struct Point {
    pub func manhattan = (self, out int) {
        return self.x + self.y
    }
}

const p = Point(3, 4)
const m = p.manhattan()
`;
			expect(compile_main(input)).toEqual([]);
		});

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

	describe("readme: readonly fields", () => {
		test("readonly field bumped by its own method", () => {
			const input = `
struct Counter {
    readonly count = 0

    func bump = (ref self, out: self.count += 1) {
        self.count = self.count + 1
    }
}

var c = Counter()
c.bump()
Console.write("\\{c.count}")
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: box", () => {
		test("Box is a single-owner pointer with transparent access", () => {
			const input = `
mv struct Node {
    var int value
    mv Box<Node>? next
}

var n = Node(1, null)
var b = Box<Node>(mv n)
Console.write_line("\\{b.value}")
Console.write_line("\\{b.next == null}")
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

	describe("readme: mv enum", () => {
		test("mv enum owns its payloads; bindings move", () => {
			const input = `
mv enum Connection {
    case open(string url)
    case closed
}

var c = Connection.open("example.com")
var c2 = mv c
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

	describe("readme: bitsets", () => {
		test("declare, combine, mask, and toggle flags", () => {
			const input = `
pub bitset Permissions {
    case read
    case write
    case execute
}

var flags = Permissions.read | Permissions.write
const can_write = flags & Permissions.write == Permissions.write
flags = flags ^ Permissions.execute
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
	describe("readme: operator overloading", () => {
		test("struct #op_add used with +", () => {
			const input = `
struct Vec2 {
    var int x
    var int y

    func #op_add = (self, Vec2 other, out Vec2) {
        return Vec2(self.x + other.x, self.y + other.y)
    }
}

const sum = Vec2(1, 2) + Vec2(3, 4)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("#op_cmp gives a struct the ordering operators", () => {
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

const newer = Version(1, 10) > Version(1, 2)
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: generics", () => {
		test("generic struct instantiated with concrete type args", () => {
			const input = `
struct Slot<T> {
    var T value
}

const b = Slot<int>(42)
Console.write("\\{b.value}")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("type param with trait bound (declaration only)", () => {
			const input = `
trait Named {
    func id = (self, out int)
}

struct Holder<T: Named> {
    var T item
}
`;
			expect(compile_main(input)).toEqual([]);
		});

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

		test("a generic method binds its own type parameter", () => {
			const input = `
mv struct Pair<T> {
    var T first
    var T second

    pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
        return Pair<U>(f(self.first), f(self.second))
    }
}

const sizes = Pair<int>(3, 4).map((int n, out int) => n * 10)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("type parameter: the argument is a bare type name, reflection composes", () => {
			const input = `
struct Point {
    var x = 0
    var y = 0
}

func field_names = (type T, out string) {
    var s = META.info(T).name + ": "
    #for field of META.info(T).fields {
        s = s + field.name + " "
    }
    return s
}

Console.write_line(field_names(Point))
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

		test("attributes attach metadata; #for unrolls over the fields", () => {
			const input = `
@sql_table("users")
pub mv struct User {
    @rename("user_name")
    mv string name
    var int age
}

func keys<T> = (T value, out string) {
    var s = META.info(T).attr("sql_table") + ": "
    #for field of META.info(T).fields {
        if field.has_attr("rename") {
            s = s + field.attr("rename")
        } else {
            s = s + field.name
        }
        s = s + ","
    }
    return s
}

Console.write_line(keys(User("jane", 31)))
`;
			expect(compile_module(input)).toEqual([]);
		});
	});
});

describe("concurrency", () => {
	describe("readme: concurrency — nursery", () => {
		test("async block spawns and joins tasks", () => {
			const input = `
func fetch = (uint64 id) {
    Console.write_line("fetching \\{id}")
}

pub func main = () {
    async {
        Coroutine(fetch(1)).start()
        Coroutine(fetch(2)).start()
        Coroutine(fetch(3)).start()
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("readme: concurrency — Coroutine", () => {
		test("a coroutine parks while it waits", () => {
			const input = `
func compute = (uint64 n, out uint64) {
    return n + 1
}

pub func main = () {
    async {
        var f = Coroutine(compute(41)).start()
        const r = f.result() !! 0          // parks, not blocks
        Console.write("\\{r}")
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("readme: concurrency — Thread", () => {
		test("Thread runs CPU-bound work on its own OS thread", () => {
			const input = `
func compute = (uint64 n) => n + 1

pub func main = () {
    async {
        var t = Thread(compute(41)).start()
        t.wait()
        const r = t.result() !! 0
        Console.write("\\{r}")
    }
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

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
	describe("readme: standard library — Console", () => {
		test("write, write_line, read_line, read_char, platform", () => {
			const input = `
Console.write("no newline")
Console.write_line("with newline")

const line = Console.read_line()
const c = Console.read_char()
const p = Console.platform()
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: standard library — Collections", () => {
		test("loops, keys, sorting and parsing", () => {
			const input = `
var ages = Map<string, int>()
ages.set("Ada", 36)
ages.set("Alan", 41)
for [name, age] of ages {
    Console.write_line("\\{name} is \\{age}")
}

var names = ages.keys()     // a List<string>
names.sort()
names.sort_by((a, b) => a.length < b.length)
const n = int.parse_or_null("42") ?? 0
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: standard library — Files", () => {
		test("write, read, describe and walk", () => {
			const input = `
const path = Path.join("notes", "today.txt")
const made = Directory.create_all("notes")
const wrote = File.write_all(path, "Buy milk\\n")
const text = File.read_all(path) !! ""

match File.info(path) {
    case .ok(info) -> Console.write_line("\\{info.size} bytes")
    case .fail(e) -> Console.write_line("could not find \\{path}")
}

const found = Directory.walk("notes") !! List<string>()
for entry of found {
    Console.write_line(entry)
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: standard library — Processes", () => {
		test("run, then a Process with cwd and environment", () => {
			const input = `
match Process.run("git", ["status", "--short"]) {
    case .ok(res) -> Console.write(res.stdout)
    case .fail(e) -> Console.write_line("could not start git")
}

var p = Process("make", ["test"])
p.cwd = "build"
p.set_env("CI", "1")
const code = p.status() !! -1
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: standard library — Ansi", () => {
		test("bg_red, bold, green styling helpers", () => {
			const input = `
Console.write("\\{Ansi.bg_red("ERROR")}: it didn't work")
Console.write_line(Ansi.bold(Ansi.green("success")))
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("readme: compile-time json", () => {
		test("typed structs round-trip through JSON", () => {
			const input = `
mv struct Account {
    @rename("user")
    mv id = ""
    var active = true
    @skip
    mv cache = ""
}

func round_trip = (string text, out string) {
    var a = Account()
    json_decode_into(text, ref a)
    return json_encode(ref a)
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("readme: imports and visibility", () => {
		test("imports name namespaces; qualified references resolve through them", () => {
			const input = `
import System::Controls

const size = Controls::Size()
`;
			expect(compile_module(input)).toEqual([]);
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

describe("gui", () => {
	describe("readme: GUI", () => {
		test("window, text, and show", () => {
			const input = `
import System
import System::Controls

pub func main = () {
    const win = Window("Nomen", 400, 300)
    const title = Text(win)
    title.set_text("Hello")
    win.show()
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});
});
