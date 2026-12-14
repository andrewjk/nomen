import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import test_error from "./test_error";

const batch = output_batch("cast_explicit");

// BUILD
describe("explicit cast build", () => {
	batch.test(
		"struct to struct cast",
		`
struct Dog {
	var int value

	func #op_as = (self, out Cat) {
		return Cat(self.value + 1)
	}
}

struct Cat {
	var int value

	func to_string = (self, out string) {
		return "\\{self.value}"
	}
}

const d = Dog(5)
const c = d as Cat
Console.write(c.to_string())
`,
		"cast_struct_struct",
		"6",
	);

	batch.test(
		"struct cast with field access",
		`
struct Id {
	var int value

	func #op_as = (self, out Name) {
		return Name(self.value + 100)
	}
}

struct Name {
	var int value

	func to_string = (self, out string) {
		return "\\{self.value}"
	}
}

const id = Id(5)
const name = id as Name
Console.write(name.to_string())
`,
		"cast_field_access",
		"105",
	);

	batch.test(
		"cast inside function",
		`
struct Dog {
	var int value

	func #op_as = (self, out Cat) {
		return Cat(self.value + 1)
	}
}

struct Cat {
	var int value

	func to_string = (self, out string) {
		return "\\{self.value}"
	}
}

func convert = (Dog d, out string) {
	const c = d as Cat
	return c.to_string()
}

const dog = Dog(9)
const result = convert(dog)
Console.write(result)
`,
		"cast_inside_func",
		"10",
	);

	batch.test(
		"cast with same value",
		`
struct A {
	var int value

	func #op_as = (self, out B) {
		return B(self.value)
	}
}

struct B {
	var int value

	func to_string = (self, out string) {
		return "\\{self.value}"
	}
}

const a = A(42)
const b = a as B
Console.write(b.to_string())
`,
		"cast_same_value",
		"42",
	);

	batch.test(
		"cast with int field directly",
		`
struct Wrapped {
	var int value

	func #op_as = (self, out int) {
		return self.value
	}
}

const w = Wrapped(99)
const v = w as int
Console.write("\\{v}")
`,
		"cast_to_int",
		"99",
	);
});

// ERRORS
describe("explicit cast errors", () => {
	test("cast to wrong target type", () => {
		const input = `
struct Celsius {
	var int value

	func #op_as = (self, out Fahrenheit) {
		return Fahrenheit(self.value)
	}
}

struct Fahrenheit {
	var int value
}

struct Kelvin {
	var int value
}

func test = (out int) {
	const c = Celsius(100)
	const k = c as Kelvin
	return 0
}
`;
		const expected = [
			test_error(
				input,
				"Cannot cast from Celsius to Kelvin: as operator returns Fahrenheit",
				20,
				12,
			),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("cast without as operator", () => {
		const input = `
struct Foo {
	var int value
}

struct Bar {
	var int value
}

func test = (out int) {
	const f = Foo(1)
	const b = f as Bar
	return 0
}
`;
		const expected = [test_error(input, "Cannot cast from Foo to Bar", 12, 12)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});
