import { describe, expect, test } from "vite-plus/test";

import parse_with_imports from "./parse_with_imports.ts";

// A call through a function value or a trait can only check the constraints
// that the function type or the trait's method states.

function codes(source: string): (string | undefined)[] {
	const { errors } = parse_with_imports(source);
	return [...new Set(errors.map((e) => e.code))];
}

describe("a constrained function used as a value", () => {
	test("as an argument", () => {
		expect(
			codes(`
func third = (int i: i >= 0 && i < 3, out int) {
	const xs = [10, 20, 30]
	return xs.at(i)
}

func apply = (func (int, out int) f, int n, out int) {
	return f(n)
}

pub func main = (Init init) {
	Console.write_line("\\{apply(third, 4000)}")
}
`),
		).toEqual(["constraint_lost_in_conversion"]);
	});

	test("as a typed variable", () => {
		expect(
			codes(`
func third = (int i: i >= 0 && i < 3, out int) {
	return i
}
func f = (out int) {
	const func (int, out int) g = third
	return g(4000)
}
`),
		).toEqual(["constraint_lost_in_conversion"]);
	});

	test("as an inferred variable", () => {
		expect(
			codes(`
func third = (int i: i >= 0 && i < 3, out int) {
	return i
}
func f = (out int) {
	const g = third
	return g(4000)
}
`),
		).toEqual(["constraint_lost_in_conversion"]);
	});

	test("returned", () => {
		expect(
			codes(`
func third = (int i: i >= 0 && i < 3, out int) {
	return i
}
func give = (out func (int, out int)) {
	return third
}
`),
		).toEqual(["constraint_lost_in_conversion"]);
	});

	test("assigned", () => {
		expect(
			codes(`
func one = (int i, out int) {
	return i
}
func third = (int i: i >= 0 && i < 3, out int) {
	return i
}
func f = (out int) {
	var func (int, out int) g = one
	g = third
	return g(4000)
}
`),
		).toEqual(["constraint_lost_in_conversion"]);
	});

	test("behind a function that checks", () => {
		expect(
			codes(`
func third = (int i: i >= 0 && i < 3, out int) {
	return i
}
func apply = (func (int, out int) f, int n, out int) {
	return f(n)
}
func safe = (int i, out int) {
	if i >= 0 && i < 3 {
		return third(i)
	}
	return 0
}
func f = (out int) {
	return apply(safe, 4000)
}
`),
		).toEqual([]);
	});
});

describe("a method stricter than its trait", () => {
	test("the trait has no constraint", () => {
		expect(
			codes(`
trait Pick {
	pub func pick = (self, int i, out int)
}

pub struct Three : Pick {
	pub var int base

	pub func pick = (self, int i: i >= 0 && i < 3, out int) {
		const xs = [10, 20, 30]
		return xs.at(i) + self.base
	}
}

func call<T> = (T p, int i, out int) {
	return p.pick(i)
}

func call_trait = (Pick p, int i, out int) {
	return p.pick(i)
}

pub func main = (Init init) {
	Console.write_line("\\{call_trait(Three(0), 4000)}")
}
`),
		).toEqual(["stricter_than_trait"]);
	});

	test("the trait's is weaker", () => {
		expect(
			codes(`
trait P {
	func pick = (self, int n: n >= 0, out int)
}
struct A : P {
	var int x
	func pick = (self, int i: i >= 0 && i < 3, out int) {
		return i
	}
}
`),
		).toEqual(["stricter_than_trait"]);
	});

	test("the same or weaker is fine", () => {
		expect(
			codes(`
trait P {
	func pick = (self, int n: n >= 0 && n < 3, out int)
}
struct A : P {
	var int x
	func pick = (self, int i: i >= 0 && i < 3, out int) {
		return i
	}
}
struct B : P {
	var int x
	func pick = (self, int i: i >= 0, out int) {
		return i
	}
}
struct C : P {
	var int x
	func pick = (self, int i: i < 10, out int) {
		return i
	}
}
struct D : P {
	var int x
	func pick = (self, int i, out int) {
		return i
	}
}
`),
		).toEqual([]);
	});

	test("a generic call is checked against the type", () => {
		expect(
			codes(`
struct Three {
	pub var int base

	pub func pick = (self, int i: i >= 0 && i < 3, out int) {
		const xs = [10, 20, 30]
		return xs.at(i) + self.base
	}
}

func call<T> = (T p, int i, out int) {
	return p.pick(i)
}

pub func main = (Init init) {
	Console.write_line("\\{call(Three(0), 4000)}")
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});
});

// A library trait's `at` states no bound, since only the type knows its length.
describe("a library trait whose types constrain the method", () => {
	const all = (source: string) => codes(`${source}\npub func main = () {\n}\n`);

	test.each([
		[
			"at",
			`func f = (Indexable<int> xs, out int) { return xs.at(4000) }
`,
		],
		[
			"at, with a guard that has no length",
			`func f = (Enumerable<int> xs, int i, out int) {
	if i >= 0 {
		return xs.at(i)
	}
	return 0
}
`,
		],
		[
			"set",
			`func f = (ref Indexable<int> xs) { xs.set(4000, 1) }
`,
		],
		[
			"a field",
			`mv struct H {
	mv Indexable<int> xs
	func g = (self, out int) => self.xs.at(9)
}
`,
		],
		[
			"a variable",
			`func f = () {
	const Indexable<int> xs = List<int>()
	Console.write_line("\\{xs.at(5)}")
}
`,
		],
	])("can't be called through the trait: %s", (_, source) => {
		expect(all(source)).toEqual(["constraint_lost_in_conversion"]);
	});

	test.each([
		[
			"a method that checks",
			`func f = (ref Indexable<int> xs) { xs.set_or_panic(4000, 1) }
`,
		],
		[
			"the type itself",
			`func f = (List<int> xs, int i, out int) {
	if i >= 0 && i < xs.length {
		return xs.at(i)
	}
	return 0
}
`,
		],
		[
			"a program's trait with no constraint",
			`trait Pick {
	func at = (self, int i, out int)
}
func f = (Pick p, out int) => p.at(4000)
`,
		],
	])("accepted: %s", (_, source) => {
		expect(all(source)).toEqual([]);
	});
});
