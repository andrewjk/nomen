import { describe, expect, test } from "vite-plus/test";

import parse_with_imports from "./parse_with_imports.ts";

// Passing a value beside a `ref` to it is rejected (param_aliasing.test.ts).
// So is passing part of it: a slice or an element points into the same memory.

function codes(source: string): (string | undefined)[] {
	const { errors } = parse_with_imports(source);
	return [...new Set(errors.map((e) => e.code))];
}

describe("a slice or element beside a ref to its source", () => {
	test("a slice of a list", () => {
		expect(
			codes(`
func grow = (ref List<int> dst, view int src) {
	for i of 0..1000 {
		dst.push(i)
	}
	for x of src {
		Console.write_line("\\{x}")
	}
}

pub func main = (Init init) {
	var xs = List<int>()
	xs.push(7)
	grow(ref xs, xs.slice(0, 1))
}
`),
		).toEqual(["mutable_parameter_aliasing"]);
	});

	test("a slice of the receiver's field", () => {
		expect(
			codes(`
mv struct Bag {
	mv List<int> items

	pub func grow = (ref self { items }, view int src) {
		for i of 0..1000 {
			self.items.push(i)
		}
		for x of src {
			Console.write_line("\\{x}")
		}
	}
}

pub func main = (Init init) {
	var bag = Bag(List<int>())
	bag.items.push(7)
	bag.grow(bag.items.slice(0, 1))
}
`),
		).toEqual(["mutable_parameter_aliasing"]);
	});

	test("the slice first", () => {
		expect(
			codes(`
func grow = (view int src, ref List<int> dst) {
	dst.push(1)
	for x of src {
		Console.write_line("\\{x}")
	}
}
func f = () {
	var xs = List<int>()
	xs.push(7)
	grow(xs.slice(0, 1), ref xs)
}
`),
		).toEqual(["mutable_parameter_aliasing"]);
	});

	test("a slice of a string", () => {
		expect(
			codes(`
func grow = (ref string dst, view string src) {
	dst = "something \\{src.length}"
	Console.write_line(src.to_string())
}
func f = () {
	var s = "abcdef".copy()
	if s.length > 3 {
		grow(ref s, s.slice(0, 0))
	}
}
`),
		).toEqual(["mutable_parameter_aliasing"]);
	});

	test("a string element", () => {
		expect(
			codes(`
func grow = (ref List<string> dst, string src) {
	dst.clear()
	Console.write_line(src)
}
func f = () {
	var xs = List<string>()
	xs.push("abc")
	if xs.length > 0 {
		grow(ref xs, xs.at(0))
	}
}
`),
		).toEqual(["mutable_parameter_aliasing"]);
	});

	test("a struct element", () => {
		expect(
			codes(`
mv struct Ship {
	mv string name
}
func grow = (ref List<Ship> dst, Ship s) {
	dst.clear()
	Console.write_line(s.name)
}
func f = () {
	var xs = List<Ship>()
	xs.push(Ship("a"))
	if xs.length > 0 {
		grow(ref xs, xs.at(0))
	}
}
`),
		).toEqual(["mutable_parameter_aliasing"]);
	});

	test("a string beside itself", () => {
		expect(
			codes(`
func grow = (ref string dst, string src) {
	dst = "something \\{src.length}"
	Console.write_line(src)
}
func f = () {
	var s = "abcdef".copy()
	grow(ref s, s)
}
`),
		).toEqual(["mutable_parameter_aliasing"]);
	});
});

describe("arguments that share nothing the callee can free", () => {
	test("other list", () => {
		expect(
			codes(`
func grow = (ref List<int> dst, view int src) {
	dst.push(src.length)
}
func f = () {
	var xs = List<int>()
	var ys = List<int>()
	ys.push(7)
	grow(ref xs, ys.slice(0, 1))
}
`),
		).toEqual([]);
	});

	test("scalar elem", () => {
		expect(
			codes(`
func grow = (ref List<int> dst, int src) {
	dst.push(src)
}
func f = () {
	var xs = List<int>()
	xs.push(7)
	if xs.length > 0 {
		grow(ref xs, xs.at(0))
	}
}
`),
		).toEqual([]);
	});

	test("two slices", () => {
		expect(
			codes(`
func same = (view int a, view int b, out bool) {
	return a.length == b.length
}
func f = () {
	var xs = List<int>()
	xs.push(7)
	const b = same(xs.slice(0, 1), xs.slice(0, 1))
}
`),
		).toEqual([]);
	});

	test("sibling field", () => {
		expect(
			codes(`
mv struct Bag {
	mv List<int> items
	mv List<int> log
	pub func note = (ref self { log }, view int src) {
		self.log.push(src.length)
	}
}
func f = () {
	var bag = Bag(List<int>(), List<int>())
	bag.items.push(7)
	bag.note(bag.items.slice(0, 1))
}
`),
		).toEqual([]);
	});

	test("an element the callee takes as its own copy", () => {
		expect(
			codes(`
func f = () {
	var xs = List<string>()
	xs.push("abc")
	if xs.length > 0 {
		xs.push(xs.at(0))
	}
}
`),
		).toEqual([]);
	});
});
