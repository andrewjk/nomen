import { describe, expect, test } from "vite-plus/test";

import parse from "../src/parse";
import type CompileError from "../src/types/CompileError";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("readonly_field");

/** Build the expected error by locating `needle` in `source`. */
function at(source: string, needle: string, message: string): CompileError {
	const start = source.indexOf(needle);
	const before = source.slice(0, start);
	const line = before.split("\n").length;
	const column = start - before.lastIndexOf("\n");
	return { code: expect.any(String) as CompileError["code"], message, start, line, column };
}

describe("readonly fields", () => {
	test("readonly field is readable from outside", () => {
		const input = `
struct Counter {
	readonly count = 7
}
pub func main = () {
	var Counter c = Counter()
	var int n = c.count
}
`;
		expect(parse(input).errors).toEqual([]);
	});

	test("readonly field is not assignable from outside", () => {
		const input = `
struct Counter {
	readonly count = 0
}
pub func main = () {
	var Counter c = Counter()
	c.count = 5
}
`;
		expect(parse(input).errors).toEqual([
			at(input, "count = 5", "Cannot assign to readonly field 'count' from outside Counter"),
		]);
	});

	test("compound assignment to a readonly field from outside is rejected", () => {
		const input = `
struct Counter {
	readonly count = 0
}
pub func main = () {
	var Counter c = Counter()
	c.count += 1
}
`;
		expect(parse(input).errors).toEqual([
			at(input, "count += 1", "Cannot assign to readonly field 'count' from outside Counter"),
		]);
	});

	test("a readonly field can't be passed to a ref parameter from outside", () => {
		// The callee could write it: the same hole as assigning it directly.
		const input = `
struct Counter {
	readonly count = 0
}
func set_neg = (ref int x) {
	x = -5
}
pub func main = () {
	var Counter c = Counter()
	set_neg(ref c.count)
}
`;
		expect(parse(input).errors).toEqual([
			at(
				input,
				"c.count)",
				"Cannot pass readonly field 'count' to ref parameter 'x' from outside Counter",
			),
		]);
	});

	test("a readonly field can be passed to a ref parameter inside its declaring struct", () => {
		const input = `
func set_zero = (ref int x) {
	x = 0
}
struct Counter {
	readonly count = 3

	func reset = (ref self) {
		set_zero(ref self.count)
	}
}
pub func main = () {
	var Counter c = Counter()
	c.reset()
}
`;
		expect(parse(input).errors).toEqual([]);
	});

	test("Buffer.cap can't be passed by ref from user code", () => {
		const input = `
func set_neg = (ref int x) {
	x = -5
}
var buf = Buffer<int>()
set_neg(ref buf.cap)
`;
		const errors = parse_with_imports(input).errors.map((e) => e.message);
		expect(errors).toContain(
			"Cannot pass readonly field 'cap' to ref parameter 'x' from outside Buffer",
		);
	});

	test("readonly field is assignable inside the declaring struct's methods", () => {
		const input = `
struct Counter {
	readonly count = 0
	func bump = (ref self, out: self.count += 1) {
		self.count = self.count + 1
	}
	func reset = (ref self, out: self.count = 0) {
		self.count = 0
	}
}
`;
		expect(parse(input).errors).toEqual([]);
	});

	test("readonly field is assignable from an extend of the declaring struct", () => {
		const input = `
struct Counter {
	readonly count = 0
}
extend struct Counter {
	func bump = (ref self, out: self.count = 1) {
		self.count = 1
	}
}
`;
		expect(parse(input).errors).toEqual([]);
	});

	test("readonly field is assignable inside a monomorphized method", () => {
		const input = `
struct Box<T> {
	readonly count = 0
	func bump = (ref self, out: self.count += 1) {
		self.count += 1
	}
}
pub func main = () {
	var Box<int> b = Box<int>()
	b.bump()
}
`;
		expect(parse(input).errors).toEqual([]);
	});

	test("a method that changes a readonly field must declare it", () => {
		const input = `
struct Counter {
	readonly count = 0
	func bump = (ref self) {
		self.count += 1
	}
}
`;
		const errors = parse(input).errors;
		expect(errors[0].quick_fix?.title).toBe("Declare `out: self.count += 1`");
		expect(errors.map(({ quick_fix: _, ...e }) => e)).toEqual([
			at(
				input,
				"self.count += 1",
				"'bump' changes readonly field 'self.count' without declaring it --> add 'out: self.count = …' (or '+= k' / '-= k') to its signature",
			),
		]);
	});

	test("a function that calls a declared writer declares the change too", () => {
		const input = `
struct Counter {
	readonly count = 0
	func reset = (ref self, out: self.count = 0) {
		self.count = 0
	}
}
func clear = (ref Counter c) {
	c.reset()
}
func clear_declared = (ref Counter c, out: c.count = 0) {
	c.reset()
}
`;
		expect(parse(input).errors.map((e) => e.message)).toEqual([
			"'clear' changes readonly field 'c.count' without declaring it --> add 'out: c.count = …' (or '+= k' / '-= k') to its signature",
		]);
	});

	test("another type cannot assign a readonly field", () => {
		const input = `
struct Counter {
	readonly count = 0
}
struct Meddler {
	func clobber = (ref self, ref Counter c) {
		c.count = 9
	}
}
`;
		expect(parse(input).errors).toEqual([
			at(input, "count = 9", "Cannot assign to readonly field 'count' from outside Counter"),
		]);
	});

	test("readonly composes with visibility", () => {
		const input = `
struct Counter {
	internal readonly count = 0
	pub readonly total = 0
}
`;
		expect(parse(input).errors).toEqual([]);
	});

	test("readonly is rejected on locals", () => {
		const input = `
pub func main = () {
	readonly x = 5
}
`;
		expect(parse(input).errors).toEqual([
			at(input, "readonly x", "'readonly' can only be used on a struct or class field"),
		]);
	});

	test("readonly is rejected on trait fields", () => {
		const input = `
trait Sized {
	readonly size = 0
}
`;
		expect(parse(input).errors).toEqual([
			at(input, "readonly size", "'readonly' can only be used on a struct or class field"),
		]);
	});

	test("const field writes are rejected outside the type", () => {
		const input = `
struct Fixed {
	const count = 0
}
pub func main = () {
	var Fixed f = Fixed()
	f.count = 1
}
`;
		expect(parse(input).errors).toEqual([
			at(input, "count = 1", "Cannot assign to const field: count"),
		]);
	});

	test("const field writes are rejected inside the type too", () => {
		const input = `
struct Fixed {
	const count = 0
	func reset = (ref self) {
		self.count = 123
	}
}
`;
		expect(parse(input).errors).toEqual([
			at(input, "count = 123", "Cannot assign to const field: count"),
		]);
	});

	const TALLY = `
struct Tally {
	var n = 0
	func add = (ref self) {
		self.n += 1
	}
	func get = (self, out int) {
		return self.n
	}
}
struct Holder {
	readonly tally = Tally()
	func bump = (ref self) {
		self.tally.add()
		self.tally.n = 5
	}
}
`;

	test("a mutating method can't be called on a readonly field from outside", () => {
		const input = `${TALLY}
pub func main = () {
	var h = Holder()
	h.tally.add()
}
`;
		expect(parse(input).errors).toEqual([
			at(
				input,
				"add()\n}\n",
				"Cannot call mutating method 'add' on readonly field 'tally' from outside Holder",
			),
		]);
	});

	test("a mutating method can't be called on a readonly List field from outside", () => {
		const input = `
mv struct Bag<T> {
	readonly items = List<T>()
}
var b = Bag<int>()
b.items.push(1)
`;
		expect(parse_with_imports(input).errors.map((e) => e.message)).toEqual([
			"Cannot call mutating method 'push' on readonly field 'items' from outside Bag",
		]);
	});

	test("an inner field of a readonly field can't be assigned from outside", () => {
		const input = `${TALLY}
pub func main = () {
	var h = Holder()
	h.tally.n = 1
}
`;
		expect(parse(input).errors).toEqual([
			at(input, "tally.n = 1", "Cannot assign to readonly field 'tally' from outside Holder"),
		]);
	});

	test("an inner field of a readonly field can't be passed by ref from outside", () => {
		const input = `${TALLY}
func set_neg = (ref int x) {
	x = -5
}
pub func main = () {
	var h = Holder()
	set_neg(ref h.tally.n)
}
`;
		expect(parse(input).errors).toEqual([
			at(
				input,
				"h.tally.n)",
				"Cannot pass readonly field 'tally' to ref parameter 'x' from outside Holder",
			),
		]);
	});

	test("another type can't mutate a readonly field through a method", () => {
		const input = `${TALLY}
struct Meddler {
	func clobber = (self, ref Holder h) {
		h.tally.add()
	}
}
`;
		expect(parse(input).errors.map((e) => e.message)).toEqual([
			"Cannot call mutating method 'add' on readonly field 'tally' from outside Holder",
		]);
	});

	test("a readonly field's inner fields and non-mutating methods are readable", () => {
		const input = `${TALLY}
pub func main = () {
	var h = Holder()
	h.bump()
	const n = h.tally.n
	const m = h.tally.get()
	const total = n + m
}
`;
		expect(parse(input).errors).toEqual([]);
	});

	test("the declaring type's methods may mutate a readonly field's contents", () => {
		const input = `${TALLY}
extend struct Holder {
	func reset = (ref self) {
		self.tally.n = 0
		self.tally.add()
	}
}
`;
		expect(parse(input).errors).toEqual([]);
	});

	test("a generic type's methods may mutate its readonly List field", () => {
		const input = `
mv struct Stack<T> {
	readonly items = List<T>()
	func put = (ref self, T x) {
		self.items.push(x)
	}
}
var s = Stack<int>()
s.put(1)
Console.write("\\{s.items.length}")
`;
		expect(parse_with_imports(input).errors).toEqual([]);
	});

	batch.test(
		"readonly field mutated by its own methods runs on both backends",
		`
struct Counter {
	readonly count = 0
	func bump = (ref self, out: self.count += 1) {
		self.count += 1
	}
	func get = (self, out int) {
		return self.count
	}
}
var Counter c = Counter()
c.bump()
c.bump()
c.bump()
Console.write("\\{c.get()}")
`,
		"readonly_field_mutate",
		"3",
	);
});
