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

// `.set` on a trait array: the slot owns its boxed handle. C stored the
// struct value into the `void *` slot and aarch64 stored its first word;
// the scope-exit cleanup also freed the literal's boxes, not the slots.
const TRAIT_ARRAY_SET = `
import System

trait Shape {
	func area = (self, out int)
	func label = (self, out string)
}

struct Sq: Shape {
	var int s
	func area = (self, out int) {
		return self.s * self.s
	}
	func label = (self, out string) {
		return "sq"
	}
}

mv struct Tag: Shape {
	mv string name
	var int n
	func area = (self, out int) {
		return self.n
	}
	func label = (self, out string) {
		return self.name.copy()
	}
}

func replace_first = (ref Shape[2] shapes, int n) {
	shapes.set(0, Tag("t\\{n}", n))
}

pub func main = (Init init) {
	var Shape[2] shapes = [Sq(3), Tag("a", 7)]
	var i = 0
	while i < 3; i += 1 {
		shapes.set(1, Tag("loop\\{i}", i * 10))
	}
	replace_first(ref shapes, 5)
	const q = Sq(4)
	var total = 0
	for s of shapes {
		total += s.area()
	}
	Console.write("\\{total} \\{shapes.at(0).label()} \\{shapes.at(1).label()}")
	shapes.set(0, q)
	Console.write(" \\{shapes.at(0).area()}")
	var t = Tag("moved", 8)
	shapes.set(1, t)
	Console.write(" \\{shapes.at(1).label()}")
}
`;

// Fixed-size array params of a trait DEFAULT method: aarch64's shared
// default-body builder read a by-value param's slot as the elements and
// dereferenced a `ref` one twice; both backends passed a heap copy's struct
// pointer (the callee's signature was looked up off by the `self` param).
const TRAIT_DEFAULT_ARRAYS = `
import System

func total = (int[3] xs, out int) {
	return xs.at(0) + xs.at(1) + xs.at(2)
}

trait Weigher {
	func k = (self, out int)
	func weigh = (self, int[3] xs, out int) {
		return self.k() * (xs.at(0) + xs.at(1) + xs.at(2))
	}
	func weigh_fwd = (self, int[3] xs, out int) {
		return self.k() * total(xs)
	}
	func bump = (self, ref int[3] xs) {
		xs.set(2, xs.at(2) + self.k())
	}
}

struct W: Weigher {
	var int n
	func k = (self, out int) {
		return self.n
	}
}

pub func main = (Init init) {
	const w = W(10)
	var int[3] a = [1, 2, 3]
	w.bump(ref a)
	var int[3] b = a
	w.bump(ref b)
	Console.write("\\{w.weigh(a)} \\{w.weigh(b)} \\{w.weigh_fwd(a)} \\{w.weigh_fwd(b)} \\{a.at(2)} \\{b.at(2)}")
}
`;

// A field write through an element (`ns.at(0).v = 5`): on an mv-struct
// element array the receiver was hoisted into an owning `_recv_N` copy
// ("Unknown variable: _recv_N"), and on any fixed array the write cleared
// the array's compile-time length, failing every later `.at(k)` bounds
// proof. Also: a value-struct function returning differently named locals
// (`return node` / `return leaf`) took the NRVO path for the first name
// only, leaving the other branch returning an undeclared `_return_val`.
const ELEMENT_FIELD_WRITES = `
import System

mv struct N {
	var int v
	mv string s
}

struct P {
	var int x
	var int y
}

struct Tree {
	var int v
	var int w
}

func make = (int depth, out Tree) {
	if depth > 0 {
		var node = Tree(0, 1)
		node.v = depth
		return node
	}
	var leaf = Tree(0, 2)
	leaf.v = 99
	return leaf
}

pub func main = (Init init) {
	var N[2] ns = [N(1, "a"), N(2, "b")]
	ns.at(0).v = 5
	ns.at(1).s = "zz"
	ns.at(0).v += 10
	var i = 0
	while i < 2; i += 1 {
		ns.at(i).v = ns.at(i).v * 2
	}
	var P[2] ps = [P(1, 2), P(3, 4)]
	ps.at(1).y = 40
	const a = make(3)
	const b = make(0)
	Console.write("\\{ns.at(0).v} \\{ns.at(1).v}\\{ns.at(1).s} \\{ps.at(1).y} \\{a.v}\\{a.w} \\{b.v}\\{b.w}")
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

	test("trait arrays: set", async () => {
		await build_and_check_output(
			TRAIT_ARRAY_SET,
			"fixed_array_trait_set",
			"25 t5 loop2 16 moved",
			true,
		);
	});

	test("trait default methods with array params", async () => {
		await build_and_check_output(
			TRAIT_DEFAULT_ARRAYS,
			"fixed_array_trait_defaults",
			"160 260 160 260 13 23",
			true,
		);
	});

	test("element field writes and differently named returned locals", async () => {
		await build_and_check_output(
			ELEMENT_FIELD_WRITES,
			"fixed_array_element_field_writes",
			"30 4zz 40 31 992",
			true,
		);
	});
});
