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

describe("fixed_array_add_length", () => {
	// `a + b` / `a.add(b)` of fixed-size arrays has a known length (the sum), so
	// indexing the result verifies. The operands are hoisted into temps typed
	// without a length, which used to fail with "Parameter constraint cannot be
	// verified".
	test("adding fixed-size arrays keeps the summed length", async () => {
		await build_and_check_output(
			`import System

pub func main = () {
	const a = [1, 2, 3]
	const b = [4, 5]
	const c = a + b
	const d = a.add(b)
	Console.write_line("\\{c.length} \\{c.at(4)} \\{d.at(3)} \\{(a + a).at(5)}")
}
`,
			"fixed_array_add_length",
			"5 5 4 3\n",
			true,
			{ js: true, audit: true },
		);
	});
});

describe("fixed_array_copy", () => {
	// `var b = a.copy()` of a fixed-size array (a local or an inline field) used
	// to type `b` with no known length, so `b.at(2)` failed "Parameter
	// constraint cannot be verified" despite `copy`'s `out.length ==
	// self.length` contract.

	test("copy of a fixed-size array keeps its length", async () => {
		await build_and_check_output(
			`import System

struct H {
	var int[3] xs
}

pub func main = () {
	const a = [1, 2, 3]
	var b = a.copy()
	b.set(2, 7)
	const h = H([4, 5, 6])
	const c = h.xs.copy()
	Console.write_line("\\{a.at(2)} \\{b.at(2)} \\{b.length} \\{c.at(2)}")
}
`,
			"fixed_array_copy",
			"3 7 3 6\n",
			true,
			{ js: true, audit: true },
		);
	});
});

describe("fixed_array_zero_init", () => {
	// A fixed-size local with no initializer starts with zeroed elements. It used
	// to be an uninitialized pointer on C (a crash on the first store), stale
	// stack on aarch64, and an empty array on JS.
	test("an uninitialized fixed-size array starts zeroed", async () => {
		await build_and_check_output(
			`import System

pub func main = () {
	var int[3] a
	var bool[2] flags
	var string[2] names
	a.set(1, 5)
	names.set(1, "x")
	Console.write_line("\\{a.at(0)} \\{a.at(1)} \\{a.at(2)} \\{flags.at(1)} [\\{names.at(0)}] \\{names.at(1)}")
}
`,
			"fixed_array_zero_init",
			"0 5 0 false [] x\n",
			true,
			{ js: true, audit: true },
		);
	});
});

describe("fixed_array_writes", () => {
	// `xs.at(i) = v` on a fixed-size array (a local or a `ref T[N]` param) is
	// rewritten to `xs.set(i, v)`: aarch64 used to drop the store.
	const ELEMENT_WRITES = `
import System

func bump = (ref int[3] xs, int k) {
	xs.at(0) = xs.at(0) + 100
	var i = 0
	while i < 3; i += 1 {
		xs.at(i) += k
	}
	xs.at(2) *= 2
}

pub func main = (Init init) {
	var int[3] xs = [1, 2, 3]
	bump(ref xs, 10)
	var i = 0
	var s = 0
	while i < 3; i += 1 {
		xs.at(i) = xs.at(i) + 1
		s = s + xs.at(i)
	}
	Console.write("\\{xs.at(0)} \\{xs.at(1)} \\{xs.at(2)} \\{s}")
}
`;

	// A fixed-size array of structs as a field: it was sized as ONE element, so
	// the fields after it (and the frame slots after a local) overlapped it.
	const STRUCT_ARRAY_FIELDS = `
import System

struct Body {
	var int x
	var int vx
}

struct Holder {
	var Body[3] bodies
	var int tag
	var int[2] ns
	var int tail
}

func advance = (ref Body[3] bodies, int dt) {
	var i = 0
	while i < 3; i += 1 {
		bodies.at(i).x = bodies.at(i).x + dt * bodies.at(i).vx
	}
}

pub func main = (Init init) {
	var h = Holder([Body(0, 3), Body(0, 4), Body(0, 5)], 7, [8, 9], 10)
	advance(ref h.bodies, 1)
	advance(ref h.bodies, 2)
	const b = h.bodies.at(1)
	Console.write("\\{h.bodies.at(0).x} \\{b.x} \\{h.bodies.at(2).x} \\{h.tag} \\{h.ns.at(1)} \\{h.tail}")
}
`;

	describe("fixed-size array writes", () => {
		test("element writes through a ref param and a local", async () => {
			await build_and_check_output(
				ELEMENT_WRITES,
				"fixed_array_element_writes",
				"112 13 27 152",
				true,
			);
		});

		test("struct array fields keep their neighbours", async () => {
			await build_and_check_output(
				STRUCT_ARRAY_FIELDS,
				"fixed_array_struct_fields",
				"9 12 15 7 9 10",
				true,
			);
		});
	});

	// A fixed-array local bound from a call (`var o = make()`) is a heap
	// `Array<int>` buffer. Returning it copied it as if it were a stack `T[N]`:
	// C didn't compile, aarch64 copied the length word in as element 0 (and
	// leaked the buffer).
	test("returning a fixed-array local bound from a call", async () => {
		await build_and_check_output(
			`import System

const int[4] TABLE = [7, 8, 9, 10]

func make = (out int[4]) {
	return [7, 8, 9, 10]
}

func built = (out int[4]) {
	var o = make()
	o.set(0, 7)
	return o
}

func built_from = (int[4] src, out int[4]) {
	var o = make()
	for i of 0 .. 4 {
		o.set(i, src.at(i) + 1)
	}
	return o
}

func first = (int[4] xs, out int) {
	return xs.at(0) * 1000 + xs.at(3)
}

pub func main = () {
	const held = built()
	Console.write_line("\\{first(held)} \\{first(built())} \\{first(built_from(TABLE))}")
}
`,
			"fixed_array_return_call_local",
			"7010 7010 8011\n",
			true,
			{ audit: true, js: true },
		);
	});

	// A `ref T[N]` parameter forwarded to a by-value `T[N]` one: aarch64 passed
	// the address of the param's slot, and C dereferenced it (`first(*p)`).
	test("forwarding a ref fixed-array param by value", async () => {
		await build_and_check_output(
			`import System

func gf = (out int[4]) {
	return [0, 0, 0, 0]
}

func first = (int[4] a, out int) {
	return a.at(0) * 10 + a.at(3)
}

func bump = (ref int[4] o) {
	o.set(0, o.at(0) + 1)
}

func through_ref = (ref int[4] p, out int) {
	bump(ref p)
	return first(p)
}

func through_value = (int[4] p, out int) {
	return first(p)
}

pub func main = () {
	var x = gf()
	x.set(0, 5)
	x.set(3, 2)
	var int[4] y = [7, 0, 0, 3]
	Console.write_line("\\{through_ref(ref x)} \\{through_value(x)} \\{through_ref(ref y)} \\{x.at(0)}")
}
`,
			"fixed_array_forward_ref",
			"62 62 83 6\n",
			true,
			{ audit: true, js: true },
		);
	});

	// A whole-array store into a `ref T[N]` parameter must copy the elements
	// into the caller's array: aarch64 wrote a pointer into element 0 (and
	// leaked a call's buffer, or emitted unparseable asm for a literal), and C
	// didn't compile (`*o = gf()`).
	test("assigning a whole array to a ref fixed-array param", async () => {
		await build_and_check_output(
			`import System

func gf = (out int[4]) {
	return [1, 2, 3, 4]
}

func reset = (ref int[4] o) {
	o = gf()
}

func reset_lit = (ref int[4] o) {
	o = [5, 6, 7, 8]
}

func reset_from = (ref int[4] o, int[4] src) {
	o = src
}

pub func main = () {
	var int[4] x = [9, 9, 9, 9]
	reset(ref x)
	Console.write("\\{x.at(0)} \\{x.at(3)} ")
	reset_lit(ref x)
	Console.write("\\{x.at(0)} \\{x.at(3)} ")
	var y = gf()
	reset_lit(ref y)
	Console.write("\\{y.at(0)} \\{y.at(3)} ")
	reset(ref y)
	Console.write("\\{y.at(0)} \\{y.at(3)} ")
	const z = [10, 0, 0, 40]
	reset_from(ref x, z)
	Console.write_line("\\{x.at(0)} \\{x.at(3)}")
}
`,
			"fixed_array_ref_store",
			"1 4 5 8 5 8 1 4 10 40\n",
			true,
			{ audit: true, js: true },
		);
	});
});
