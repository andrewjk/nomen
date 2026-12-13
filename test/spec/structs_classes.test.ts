import { describe, expect, test } from "vite-plus/test";

import { compile_module, compile_main } from "./_helpers.ts";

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
	test("readonly field mutated by its own methods", () => {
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

	test("a Copyable struct's own copy runs for each element of Array.copy()", () => {
		const input = `
mv struct Tag: Copyable {
    mv string name

    func copy = (self, out Tag) {
        return Tag(self.name.copy())
    }
}

func run = () {
    const tags = [Tag("a".copy()), Tag("b".copy())]
    const again = tags.copy()   // calls Tag.copy() for each element
    Console.write(again.at(0).name)
}
`;
		expect(compile_module(input)).toEqual([]);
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

describe("spec: generic structs", () => {
	test("generic struct declaration", () => {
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
`;
		expect(compile_module(input)).toEqual([]);
	});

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

	test("nullable and array type arguments", () => {
		const input = `
var scores = List<int?>()
scores.push(90)
scores.push(null)                    // no score yet
const second = scores.at_or_panic(1) // an int?, null here
Console.write_line("\\{second ?? 0}")

var batches = Channel<int[]>()
batches.send([1, 2, 3])
const batch = batches.receive() !! [0]   // an int[]
Console.write_line("\\{batch.length}")

var seen = Set<int?>()
seen.add(0)
seen.add(null)                       // a second key, not a duplicate of 0
Console.write_line("\\{seen.length}") // 2
`;
		expect(compile_module(input)).toEqual([]);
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
