import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A fixed-size array bound to a new name (`var int[3] b = a`) is a heap
// `Array<int>` copy. Passed to a `T[N]` / `ref T[N]` parameter (function or
// method) it hands over its element pointer: C passed `&b` (crash) or the
// struct pointer (reading the header), aarch64 the struct pointer (element 0
// aliased the length word). Also: a by-value array param forwarded to another
// call, and a method's by-value array param (aarch64 read the slot itself).
const ARRAY_COPY_ARGS = `
import System

struct Grid {
	var int[3] cells
	func dot = (self, int[3] xs, out int) {
		return self.cells.at(0) * xs.at(0) + self.cells.at(1) * xs.at(1) + self.cells.at(2) * xs.at(2)
	}
	func add_into = (self, ref int[3] xs) {
		var i = 0
		while i < 3; i += 1 {
			xs.set(i, xs.at(i) + self.cells.at(i))
		}
	}
}

func bump_row = (ref int[3] xs) {
	xs.set(0, xs.at(0) + 100)
}

func total = (int[3] xs, out int) {
	return xs.at(0) + xs.at(1) + xs.at(2)
}

func run = (int[3] row, out int) {
	var int[3] copy = row
	bump_row(ref copy)
	const g = Grid([10, 20, 30])
	g.add_into(ref copy)
	return total(copy) * 1000 + total(row) + g.dot(copy) * 1000000 + g.dot(row) * 1000000000
}

pub func main = (Init init) {
	var int[3] a = [1, 2, 3]
	var b = a
	bump_row(ref b)
	Console.write("\\{run(a)} \\{total(b)} \\{a.at(0)}")
}
`;

// A struct's fixed-array field passed by value: it was hoisted into a
// `_param_N` temp (C typed it as one element; aarch64 emitted an
// uninitialized data label, and loaded a scalar array field's first word).
const FIELD_ARRAY_ARGS = `
import System

struct P {
	var int v
}

mv struct Inner {
	var int[2] ns
	mv string[2] names
}

mv struct H {
	var P[2] ps
	mv Inner inner
}

struct Calc {
	var int k
	func weigh = (self, int[2] ns, out int) {
		return self.k * (ns.at(0) + ns.at(1))
	}
	func weigh_ps = (self, P[2] ps, out int) {
		return self.k * (ps.at(0).v + ps.at(1).v)
	}
}

func sum_ns = (int[2] ns, out int) {
	return ns.at(0) + ns.at(1)
}

func join = (string[2] names, out string) {
	return names.at(0) + names.at(1)
}

pub func main = (Init init) {
	const h = H([P(3), P(4)], Inner([5, 6], ["ab", "cd"]))
	const c = Calc(10)
	Console.write("\\{sum_ns(h.inner.ns)} \\{c.weigh(h.inner.ns)} \\{c.weigh_ps(h.ps)} \\{join(h.inner.names)}")
}
`;

// Arrays of a trait: elements are boxed handles. C indexed them as `Shape`
// values, typed a `Shape[N]` param as one struct pointer, and dispatched a
// `for … of` item through its address (aarch64 too).
const TRAIT_ARRAYS = `
import System

trait Shape {
	func area = (self, out int)
}

struct Sq: Shape {
	var int s
	func area = (self, out int) {
		return self.s * self.s
	}
}

struct Rect: Shape {
	var int w
	var int h
	func area = (self, out int) {
		return self.w * self.h
	}
}

func sum_areas = (Shape[2] shapes, out int) {
	var total = 0
	for s of shapes {
		total += s.area()
	}
	return total
}

func second_area = (Shape[2] shapes, out int) {
	return shapes.at(1).area()
}

pub func main = (Init init) {
	var Shape[2] shapes = [Sq(3), Rect(2, 5)]
	var total = 0
	var i = 0
	while i < 2; i += 1 {
		total += shapes.at(i).area()
	}
	var looped = 0
	for s of shapes {
		looped += s.area()
	}
	const e = shapes.at(0)
	Console.write("\\{total} \\{looped} \\{sum_areas(shapes)} \\{second_area(shapes)} \\{e.area()}")
}
`;

describe("fixed-size array arguments", () => {
	test("copies of arrays passed to array params", async () => {
		await build_and_check_output(
			ARRAY_COPY_ARGS,
			"fixed_array_copy_args",
			"142540166006 106 1",
			true,
		);
	});

	test("struct array fields passed by value", async () => {
		await build_and_check_output(
			FIELD_ARRAY_ARGS,
			"fixed_array_field_args",
			"11 110 70 abcd",
			true,
		);
	});

	test("trait arrays: index, iterate, pass", async () => {
		await build_and_check_output(TRAIT_ARRAYS, "fixed_array_traits", "19 19 19 10 9", true);
	});
});
