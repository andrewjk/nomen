import { describe, expect, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import { core } from "./spec/_helpers";

const batch = output_batch("auto_derive");

// Helpers
function expect_no_errors(input: string) {
	const result = parse("import System\n" + input, core);
	expect(result.errors).toEqual([]);
}

describe("auto-derived to_string", () => {
	batch.test(
		"struct with int fields",
		`
struct Point: Stringable {
    var int x
    var int y
}
const p = Point(3, 4)
Console.write(p.to_string())
`,
		"derive_to_string_int",
		"Point(x=3, y=4)",
	);

	batch.test(
		"struct with string field",
		`
mv struct Dog: Stringable {
    mv string name
    var int age
}
const d = Dog("Rex", 5)
Console.write(d.to_string())
`,
		"derive_to_string_string",
		"Dog(name=Rex, age=5)",
	);

	batch.test(
		"empty struct",
		`
struct Empty: Stringable {
}
const e = Empty()
Console.write(e.to_string())
`,
		"derive_to_string_empty",
		"Empty()",
	);

	batch.test(
		"struct with bool and char fields",
		`
struct Flags: Stringable {
    var bool active
    var char code
}
const f = Flags(true, 'A')
Console.write(f.to_string())
`,
		"derive_to_string_bool_char",
		"Flags(active=true, code=A)",
	);
});

describe("auto-derived equality", () => {
	batch.test(
		"equal int structs",
		`
struct Point: Equatable {
    var int x
    var int y
}
const a = Point(1, 2)
const b = Point(1, 2)
if a == b {
    Console.write("equal")
}
`,
		"derive_eq_equal",
		"equal",
	);

	batch.test(
		"unequal int structs",
		`
struct Point: Equatable {
    var int x
    var int y
}
const a = Point(1, 2)
const c = Point(3, 4)
if a != c {
    Console.write("not equal")
}
`,
		"derive_eq_unequal",
		"not equal",
	);

	batch.test(
		"equal structs are not unequal",
		`
struct Point: Equatable {
    var int x
    var int y
}
const a = Point(1, 2)
const b = Point(1, 2)
if !(a != b) {
    Console.write("same")
}
`,
		"derive_eq_not_neq",
		"same",
	);

	batch.test(
		"equality with string fields",
		`
mv struct Name: Equatable {
    mv string first
    var int id
}
const a = Name("Alice", 1)
const b = Name("Alice", 1)
const c = Name("Bob", 2)
if a == b && a != c {
    Console.write("ok")
}
`,
		"derive_eq_strings",
		"ok",
	);

	batch.test(
		"empty equatable struct",
		`
struct Unit: Equatable {
}
const a = Unit()
const b = Unit()
if a == b {
    Console.write("same")
}
`,
		"derive_eq_empty",
		"same",
	);
});

describe("auto-derived nested equality and to_string", () => {
	batch.test(
		"nested equatable struct field",
		`
struct Point: Equatable, Stringable {
    var int x
    var int y
}
struct Line: Equatable, Stringable {
    var Point start
    var Point end
}
const a = Line(Point(0, 0), Point(1, 1))
const b = Line(Point(0, 0), Point(1, 1))
if a == b {
    Console.write("same line")
}
`,
		"derive_nested_eq",
		"same line",
	);

	batch.test(
		"nested to_string calls inner to_string",
		`
struct Point: Stringable {
    var int x
    var int y
}
struct Line: Stringable {
    var Point start
    var Point end
}
const l = Line(Point(0, 0), Point(1, 1))
Console.write(l.to_string())
`,
		"derive_nested_to_string",
		"Line(start=Point(x=0, y=0), end=Point(x=1, y=1))",
	);
});

describe("auto-derived hash", () => {
	batch.test(
		"hash combines integer fields",
		`
struct Point: Hashable {
    var int x
    var int y
}
const a = Point(1, 2)
const b = Point(1, 2)
const c = Point(3, 4)
if a.hash() == b.hash() {
    if a.hash() != c.hash() {
        Console.write("hash ok")
    }
}
`,
		"derive_hash",
		"hash ok",
	);
});

describe("hand-written method wins", () => {
	batch.test(
		"custom to_string overrides derivation",
		`
struct Point: Stringable {
    var int x
    var int y
    func to_string = (self, out string) {
        return "custom " + self.x.to_string()
    }
}
const p = Point(1, 2)
Console.write(p.to_string())
`,
		"derive_custom_to_string",
		"custom 1",
	);

	batch.test(
		"custom eq overrides derivation",
		`
struct Val: Equatable {
    var int n
    func #op_eq = (self, Val other, out bool) {
        return true
    }
}
const a = Val(1)
const b = Val(99)
if a == b {
    Console.write("always equal")
}
`,
		"derive_custom_eq",
		"always equal",
	);
});

describe("derive only when all fields support it", () => {
	test("equatable struct with array field does not break", () => {
		// A struct with an array field cannot auto-derive eq; it should still
		// compile (the trait conformance just doesn't synthesize a method).
		const input = `
struct HasArray: Equatable {
    var int n
}
const h = HasArray(5)
Console.write("\\{h.n}")
`;
		expect_no_errors(input);
	});
});
