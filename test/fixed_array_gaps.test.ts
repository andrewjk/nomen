import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";

// An unused function looping over (and reading the length of) raw `T[]`
// params: the C build crashed in build_for_loop_node — the loop bound comes
// from the callers' length stamp, and with no caller there is none.
const UNCALLED_RAW_ARRAY_LOOP = `import System

func sum = (int[] xs, float[] ys, out int) {
	var t = 0
	for v of xs {
		t += xs.length
		t += v
	}
	for y of ys {
		t += 1
	}
	return t
}

pub func main = (Init init) {
	Console.write("ok")
}
`;

// `.copy()` of an inline fixed-size array FIELD: the field has no length
// word in front of its elements (C passed the inline array as a
// `struct Array_int*`; aarch64 read the word before it — the vtable).
const FIELD_ARRAY_COPY = `import System

struct H {
	var int[3] xs
}

pub func main = (Init init) {
	const h = H([1, 2, 3])
	var c = h.xs.copy()
	var t = 0
	var i = 0
	while i < c.length; i += 1 {
		c.set(i, c.at(i) * 10)
		t += c.at(i)
	}
	Console.write("\\{t} \\{c.length} \\{h.xs.at(0)}")
}
`;

// Long fixed-array copies: a 100-element field binding (was aliased past
// 64 elements), a struct-element field, a 300-element assignment (was
// aliased past 256), a field of a field; plus a heap \`Array.with(…)\`
// filling an \`int[100]\` constructor field (both backends passed the
// header, not the elements).
const LONG_ARRAY_COPIES = `import System

struct P {
	var int x
	var int y
}

struct Big {
	var int[100] xs
	var P[2] ps
}

struct Outer {
	var Big big
}

pub func main = (Init init) {
	var b = Big(Array.with(7, 100), [P(1, 2), P(3, 4)])
	var c = b.xs
	c.set(0, 1)
	var ps = b.ps
	ps.set(0, P(9, 9))
	var int[300] lng = Array.with(0, 300)
	var int[300] other = Array.with(5, 300)
	lng = other
	other.set(299, 1)
	const o = Outer(b)
	var cs = o.big.xs.copy()
	var total = 0
	for v of cs {
		total += v
	}
	Console.write("\\{c.at(0)} \\{b.xs.at(0)} \\{ps.at(0).x} \\{b.ps.at(0).x} \\{lng.at(299)} \\{other.at(299)} \\{total} \\{cs.length}")
}
`;

// A range value is an array (JS lowered it to \`__skip\`).
const RANGE_ARRAY = `
import System

pub func main = (Init init) {
	var a = 0 .. 4
	var t = 0
	for v of a {
		t += v
	}
	Console.write("\\{t} \\{a.length}")
}
`;

// Copying a raw \`T[]\` param (no length at check time, none at run time)
// into a sized array used to alias it silently.

describe("fixed-size array gaps", () => {
	test("an uncalled function looping over raw array params builds", async () => {
		await build_and_check_output(UNCALLED_RAW_ARRAY_LOOP, "fixed_gap_uncalled_loop", "ok", true);
	});

	test("copy of an inline array field", async () => {
		await build_and_check_output(FIELD_ARRAY_COPY, "fixed_gap_field_copy", "60 3 1", true);
	});

	test("long array copies and heap arrays filling fixed fields", async () => {
		await build_and_check_output(
			LONG_ARRAY_COPIES,
			"fixed_gap_long_copies",
			"1 7 9 1 5 1 700 100",
			true,
		);
	});

	test("a range value is an array, JS included", async () => {
		await build_and_check_output(RANGE_ARRAY, "fixed_gap_range_array", "6 4", true, { js: true });
	});
});

describe("fixed_string_array_field", () => {
	// A fixed `string[N]` field of an mv struct owns every element, like a
	// dynamic `Array<string>` field: construction copies literals in, `set` frees
	// the element it displaces, destroy frees them all, and `copy()` gives the
	// copy its own elements. The audit runtime flags a leak or a bad free.
	const prelude = `import System

mv struct Names {
	var string[2] names = ["ada", "grace"]
}

mv struct Owned {
	var string[2] names = ["ada".copy(), "grace"]
}

mv struct Pair {
	var string[2] names
}

mv struct Outer {
	mv inner = Owned()
}
`;

	const cases: Record<string, [string, string]> = {
		literal_and_copied_default: [
			`pub func main = () {
	const n = Owned()
	Console.write_line(n.names.at(0) + n.names.at(1))
}`,
			"adagrace\n",
		],
		set_frees_the_displaced_element: [
			`pub func main = () {
	var n = Names()
	n.names.set(0, "z".copy())
	n.names.set(0, "y".copy())
	n.names.set(1, "lit")
	Console.write_line(n.names.at(0) + n.names.at(1))
}`,
			"ylit\n",
		],
		constructor_argument: [
			`pub func main = () {
	var string[2] row = ["p".copy(), "q"]
	const n = Pair(mv row)
	const m = Pair(["r", "s".copy()])
	Console.write_line(n.names.at(0) + n.names.at(1) + m.names.at(0) + m.names.at(1))
}`,
			"pqrs\n",
		],
		whole_field_assignment: [
			`pub func main = () {
	var n = Names()
	n.names = ["x", "y".copy()]
	Console.write_line(n.names.at(0) + n.names.at(1))
}`,
			"xy\n",
		],
		whole_local_assignment: [
			`pub func main = () {
	var string[2] a = ["a", "b"]
	a = ["c", "d".copy()]
	var string[2] b = ["e", "f"]
	b = a
	for s of b {
		Console.write(s)
	}
	Console.write_line("")
}`,
			"cd\n",
		],
		nested_struct: [
			`pub func main = () {
	var o = Outer()
	o.inner.names.set(1, "x".copy())
	Console.write_line(o.inner.names.at(0) + o.inner.names.at(1))
}`,
			"adax\n",
		],
		list_elements: [
			`pub func main = () {
	var xs = List<Owned>()
	xs.push(Owned())
	xs.push(Owned())
	var ps = List<Pair>()
	ps.push(Pair(["x", "y"]))
	const qs = ps.copy()
	Console.write_line(xs.at(1).names.at(0))
	for p of qs {
		Console.write_line(p.names.at(1))
	}
}`,
			"ada\ny\n",
		],
		custom_init_return_and_reassign: [
			`mv struct Custom {
	var string[2] names = ["c", "d"]
	mv string first

	func #init = (ref self, string f) {
		self.first = f.copy()
		self.names.set(0, f)
	}
}

func make = (out Owned) {
	var o = Owned()
	o.names.set(1, "".copy())
	return o
}

pub func main = () {
	const c = Custom("e")
	var n = Owned()
	n = Owned()
	const m = make()
	Console.write_line(c.names.at(0) + c.names.at(1) + n.names.at(1) + m.names.at(0) + "[" + m.names.at(1) + "]")
}`,
			"edgraceada[]\n",
		],
		copy_owns_its_elements: [
			`pub func main = () {
	const n = Owned()
	var m = n.copy()
	m.names.set(1, "x".copy())
	const p = Pair(["a", "b"])
	const q = p.copy()
	Console.write_line(n.names.at(0) + n.names.at(1) + m.names.at(0) + m.names.at(1) + q.names.at(1))
}`,
			"adagraceadaxb\n",
		],
	};

	for (const [name, [body, out]] of Object.entries(cases)) {
		for (const arch of ["c", "aarch64"] as const) {
			test(`${name.replaceAll("_", " ")} (${arch})`, async () => {
				await build_and_check_output(
					`${prelude}\n${body}\n`,
					`fixed_string_array_field_${name}_${arch}`,
					out,
					true,
					{ arches: [arch] },
				);
			});
		}
	}
});
