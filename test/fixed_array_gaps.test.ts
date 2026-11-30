import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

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
const UNKNOWN_LENGTH_SOURCE = `
import System

func f = (int[] xs, out int) {
	var int[3] b = [0, 0, 0]
	b = xs
	return b.at(0)
}

pub func main = (Init init) {
	var int[3] a = [1, 2, 3]
	Console.write("\\{f(a)}")
}
`;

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

	test("copying a raw array param of unknown length is an error", () => {
		const parsed = parse_raw(UNKNOWN_LENGTH_SOURCE, { arch: "c" });
		const errors = [...parsed.errors, ...(build(parsed.root, { arch: "c" }).errors ?? [])];
		expect(errors.map((e) => e.message)).toContain(
			"Cannot copy 'xs' (a int[] of unknown length) into a int[3] --> give it a fixed length (`int[3]`)",
		);
	});
});
