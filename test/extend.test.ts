import { expect, describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("extend");

// BUILD — each compiles on both backends (aarch64 + C) and the program is run,
// asserting the extended method behaves exactly like an in-body method.
describe("extend build", () => {
	batch.test(
		"extend struct with instance method",
		`
struct Point {
	var int x
	var int y
}
extend struct Point {
	func doubled = (self, out int) {
		return self.x + self.y
	}
}
var p = Point(3, 4)
Console.write("\\{p.doubled()}")
`,
		"extend_struct_method",
		"7",
	);

	batch.test(
		"extend class with method",
		`
mv struct Counter {
	var int count
}
extend struct Counter {
	func read = (self, out int) {
		return self.count
	}
}
var c = Counter(9)
Console.write("\\{c.read()}")
`,
		"extend_class_method",
		"9",
	);

	batch.test(
		"extend with ref self mutates the receiver",
		`
struct Box {
	var int value
}
extend struct Box {
	func bump = (ref self) {
		self.value = self.value + 10
	}
}
var b = Box(5)
b.bump()
Console.write("\\{b.value}")
`,
		"extend_ref_self",
		"15",
	);

	batch.test(
		"extend with static method",
		`
struct Temperature {
	var int celsius = 0
}
extend struct Temperature {
	func boiling = (out int) {
		return 100
	}
}
Console.write("\\{Temperature.boiling()}")
`,
		"extend_static",
		"100",
	);

	batch.test(
		"extend declared before the struct (forward reference)",
		`
extend struct Widget {
	func label = (self, out int) {
		return self.id
	}
}
struct Widget {
	var int id
}
var w = Widget(42)
Console.write("\\{w.label()}")
`,
		"extend_forward",
		"42",
	);

	batch.test(
		"multiple extends on the same struct",
		`
struct Vec2 {
	var int x
	var int y
}
extend struct Vec2 {
	func sum = (self, out int) {
		return self.x + self.y
	}
}
extend struct Vec2 {
	func product = (self, out int) {
		return self.x * self.y
	}
}
var v = Vec2(3, 5)
Console.write("\\{v.sum()}\\{v.product()}")
`,
		"extend_multiple",
		"815",
	);

	batch.test(
		"extend method can call an in-body method and vice versa",
		`
struct Account {
	var int balance
	func credit = (ref self, int amount) {
		self.balance = self.balance + amount
	}
}
extend struct Account {
	func double_balance = (self, out int) {
		return self.balance + self.balance
	}
}
var a = Account(10)
a.credit(5)
Console.write("\\{a.double_balance()}")
`,
		"extend_calls_body_method",
		"30",
	);

	batch.test(
		"extend adds out-of-line trait conformance",
		`
trait Speaker {
	func speak = (self, out string)
}
struct Dog {
}
extend struct Dog : Speaker {
	func speak = (self, out string) {
		return "woof"
	}
}
const Speaker a = Dog()
Console.write(a.speak())
`,
		"extend_trait_conformance",
		"woof",
	);

	batch.test(
		"extend conformance supplies required self method",
		`
trait Adder {
	func add = (self, int n, out int)
}
mv struct Count {
	var int value = 10
}
extend struct Count : Adder {
	func add = (self, int n, out int) {
		return self.value + n
	}
}
func combine = (Adder a, int n, out int) {
	return a.add(n)
}
Console.write("\\{combine(Count(), 5)}")
`,
		"extend_trait_required",
		"15",
	);

	batch.test(
		"extend conformance with multiple traits",
		`
trait Named {
	func name = (self, out string)
}
trait Priced {
	func price = (self, out int)
}
mv struct Product {
	var int unused = 0
}
extend struct Product : Named, Priced {
	func name = (self, out string) {
		return "w"
	}
	func price = (self, out int) {
		return 9
	}
}
const Named n = Product()
const Priced p = Product()
Console.write("\\{n.name()}\\{p.price()}")
`,
		"extend_multi_trait",
		"w9",
	);

	batch.test(
		"extend conformance with generic trait args",
		`
trait Box<T> {
	var T item
	func get = (self, out T) {
		return self.item
	}
}
struct IntBox {
	var int item = 0
}
extend struct IntBox : Box<int> {
}
func go = (out int) {
	var IntBox b = IntBox()
	b.item = 99
	return b.get()
}
Console.write("\\{go()}")
`,
		"extend_generic_trait",
		"99",
	);
});

// ERROR HANDLING
describe("extend errors", () => {
	test("extending an unknown type is an error", () => {
		const source = `
extend struct Missing {
	func foo = (self) {
	}
}
`;
		const parsed = parse_raw(source);
		expect(parsed.errors.some((e) => e.message === "Cannot extend unknown type: Missing")).toBe(
			true,
		);
	});

	test("extend struct on a mv struct merges (the class/struct mismatch era is gone)", () => {
		const source = `
mv struct Klass {
	var int x = 0
}
extend struct Klass {
	func foo = (self) {
	}
}
`;
		const parsed = parse_raw(source);
		expect(parsed.errors).toEqual([]);
	});

	test("redefining an existing method is a duplicate error", () => {
		const source = `
struct S {
	var int x = 0
	func same = (self, out int) {
		return self.x
	}
}
extend struct S {
	func same = (self, out int) {
		return self.x + 1
	}
}
`;
		const parsed = parse_raw(source);
		expect(parsed.errors.some((e) => e.message === "Function already declared: same")).toBe(true);
	});

	test("extending with an overload (different params) is allowed", () => {
		const source = `
struct S {
	var int x = 0
	func go = (self, out int) {
		return self.x
	}
}
extend struct S {
	func go = (self, int y, out int) {
		return self.x + y
	}
}
`;
		const parsed = parse_raw(source);
		expect(parsed.errors).toEqual([]);
	});

	test("empty extend body is allowed", () => {
		const source = `
struct S {
	var int x = 0
}
extend struct S {
}
`;
		const parsed = parse_raw(source);
		expect(parsed.errors).toEqual([]);
	});

	test("out-of-line conformance missing the required method is an error", () => {
		const source = `
trait Greetable {
	func greet = (self, out string)
}
struct S {
	var int x = 0
}
extend struct S : Greetable {
}
`;
		const parsed = parse_raw(source);
		expect(
			parsed.errors.some(
				(e) =>
					e.message ===
					"Type 'S' does not conform to trait 'Greetable': missing required method 'greet'",
			),
		).toBe(true);
	});

	test("duplicate out-of-line conformance is an error", () => {
		const source = `
trait Greetable {
	func greet = (self, out string)
}
struct S : Greetable {
	var int x = 0
	func greet = (self, out string) {
		return "hi"
	}
}
extend struct S : Greetable {
}
`;
		const parsed = parse_raw(source);
		expect(
			parsed.errors.some((e) => e.message === "Type 'S' already conforms to trait 'Greetable'"),
		).toBe(true);
	});
});
