import { describe, expect, test } from "vite-plus/test";

import { compile_module, compile_main } from "./_helpers.ts";

describe("spec: enums", () => {
	test("basic enum declaration and use", () => {
		const input = `
pub enum Direction {
    case north
    case east
    case south
    case west
}
var direction = Direction.north
`;
		expect(compile_main(input)).toEqual([]);
	});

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

	test("enum with associated data (single field)", () => {
		const input = `
pub enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(5)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("enum with associated data (multiple fields)", () => {
		const input = `
pub enum Shape {
    case circle(int radius)
    case rect(int width, int height)
}
const shape = Shape.rect(10, 20)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("nullable and array payloads", () => {
		const input = `
pub mv enum Reading {
    case value(int? celsius)
    case batch(int[] samples)
}

const missing = Reading.value(null)
const many = Reading.batch([20, 21, 19])
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("enum methods and traits", () => {
		const input = `
pub enum Shape: Stringable {
    case circle(int radius)
    case rect(int width, int height)

    pub func area = (self, out int) {
        return match self {
            case .circle(r) -> 3 * r * r
            case .rect(w, h) -> w * h
        }
    }
}

const shape = Shape.rect(10, 20)
Console.write("\\{shape.area()} \\{shape.to_string()}")
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("derived copy, eq and hash", () => {
		const input = `
pub mv enum Event: Equatable, Hashable {
    case log(string line)
    case tick(int n)
}

const e = Event.log("hello")
const c = e.copy()
if e == c && e != Event.log("bye") {
    Console.write("same \\{e.hash() == c.hash()}")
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
	test("bitset declaration and combine", () => {
		const input = `
pub bitset Permissions {
    case read
    case write
    case execute
}
const perms = Permissions.read | Permissions.write
`;
		expect(compile_main(input)).toEqual([]);
	});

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

	test("trait function without body", () => {
		const input = `
pub trait Printable {
    func to_string = (self, out string)
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});
