import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

/**
 * The public element APIs the benchmarks use (bench/compile_nomen.ts
 * compiles them as user code, with no `internal` library members):
 *
 * - Buffer's public `load`/`set` on a scalar element take the typed
 *   accessors' inline paths on aarch64 (src/build_aarch64/
 *   typed_buffer_access.ts), so a float loads straight into a d register.
 * - Array's inline `at`/`set` load a float element into a d register and
 *   scale the index in the address, and count as call-free so float
 *   expression trees can use them.
 * - A loop over a heap array keeps its data pointer and length in
 *   registers (region pins, src/build_aarch64/region_pool.ts), as it does a
 *   Buffer's data pointer.
 * - Spawning a function that takes an `Array<float>` passes the array's
 *   handle on the C backend (it was typed as its element).
 */

function compile(source: string): string {
	const parsed = parse_raw(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64" });
	expect(result.errors ?? []).toEqual([]);
	return result.code;
}

/** The body of `name` in the emitted asm (up to the next function). */
function fn_body(code: string, name: string): string {
	const start = code.indexOf(`\n${name}:`);
	expect(start).toBeGreaterThanOrEqual(0);
	const end = code.indexOf("\n.p2align 2\n.globl", start + 1);
	return code.slice(start, end < 0 ? undefined : end);
}

test("public Buffer load/set use the typed inline accessors on aarch64", () => {
	const code = compile(`
import System

func sum = (Buffer<float> buf, int n, out float) {
	var total = 0.0
	if n <= buf.cap {
		var i = 0
		while i < n; i += 1 {
			total += buf.load(i)
		}
	}
	return total
}

func fill = (ref Buffer<uint32> buf, int n) {
	if n <= buf.cap {
		var i = 0
		while i < n; i += 1 {
			buf.set(i, i as uint32)
		}
	}
}

pub func main = () {}
`);
	const sum = fn_body(code, "sum");
	expect(sum).toMatch(/ldr d\d+, \[x\d+/);
	expect(sum).not.toMatch(/\bbl\b/);
	const fill = fn_body(code, "fill");
	expect(fill).toMatch(/str w\d+, \[x\d+/);
	expect(fill).not.toMatch(/\bbl\b/);
});

test("a float Array element loads straight into a d register", () => {
	const code = compile(`
import System

func dot = (Array<float> a, Array<float> b, out float) {
	var total = 0.0
	var i = 0
	while i < a.length && i < b.length; i += 1 {
		total += a.at(i) * b.at(i)
	}
	return total
}

pub func main = () {}
`);
	const dot = fn_body(code, "dot");
	expect(dot).toMatch(/ldr d\d+, \[x\d+(, x\d+, lsl #3\]|\], #8)/);
	expect(dot).not.toMatch(/fmov d\d+, x0/);
	expect(dot).not.toMatch(/\bbl\b/);
	// The compound form builds its call-free RHS in d-temps and adds in
	// place: no stack spill of the accumulator or the product operands.
	expect(dot).toMatch(/fadd d\d+, d\d+, d\d+/);
	const loop = dot.slice(dot.indexOf("_rot:"), dot.indexOf("_update_"));
	expect(loop).not.toMatch(/\[sp/);
});

test("float compound assignments with -= and *= stay in registers", () => {
	const code = compile(`
import System

func scale = (Array<float> a, float k, int n, out float) {
	var acc = 1.0
	var i = 0
	while i < n && i < a.length; i += 1 {
		acc *= a.at(i)
		acc -= a.at(i) * k
		acc += acc * 0.5
	}
	return acc
}

pub func main = () {}
`);
	const fn = fn_body(code, "scale");
	expect(fn).toMatch(/fmul d\d+, d\d+, d\d+/);
	expect(fn).toMatch(/fsub d\d+, d\d+, d\d+/);
	expect(fn).toMatch(/fadd d\d+, d\d+, d\d+/);
	const loop = fn.slice(fn.indexOf("_rot:"), fn.indexOf("_update_"));
	expect(loop).not.toMatch(/\[sp/);
});

test("a loop pins a heap array's data pointer and length", () => {
	const code = compile(`
import System

func sieve = (int n, out int) {
	if n < 2 {
		return 0
	}
	var flags = Array.with(0 as uint8, n)
	var count = 0
	var i = 2
	while i < n; i += 1 {
		if i < flags.length && flags.at(i) == 0 {
			count += 1
			var j = i * 2
			while j < n; j += i {
				if j >= 0 && j < flags.length {
					flags.set(j, 1)
				}
			}
		}
	}
	return count
}

pub func main = () {}
`);
	const fn = fn_body(code, "sieve");
	// The inner loop: the store and its bounds check read registers set
	// before the loop — no header load (\`ldr xN, [arr]\`), no \`arr + 8\`.
	const start = fn.lastIndexOf("_rot:");
	expect(start).toBeGreaterThanOrEqual(0);
	const inner = fn.slice(start, fn.indexOf(".end_while", start));
	expect(inner).toMatch(/strb w\d+, \[x\d+, x\d+\]/);
	expect(inner).not.toMatch(/add x\d+, x\d+, #8\n/);
	expect(inner).not.toMatch(/ldur? x\d+, \[x\d+(, #-8)?\]\n/);
});

const batch = output_batch("public_buffer_array");

describe("public Buffer and Array element access", () => {
	batch.test(
		"Buffer load/set on scalar elements and through a ref Buffer",
		`import System

struct Point {
	var float x
	var float y
}

func fill = (ref Buffer<int> buf, int base) {
	var i = 0
	while i < buf.cap; i += 1 {
		buf.set(i, base + i)
	}
}

pub func main = () {
	var f = Buffer<float>()
	f.alloc(4)
	var i = 0
	while i < 4; i += 1 {
		f.set(i, i as float * 1.5)
	}
	var total = 0.0
	i = 0
	while i < 4; i += 1 {
		total += f.load(i) * 2.0
	}
	Console.write_line("float \\{total}")

	var n = Buffer<int>()
	n.alloc(3)
	fill(ref n, -1)
	n.set(2, n.load(2) * 50)
	Console.write_line("int \\{n.load(0)} \\{n.load(1)} \\{n.load(2)}")

	var b = Buffer<uint8>()
	b.alloc(3)
	b.set(0, 250)
	b.set(1, 5)
	b.set(2, b.load(0) + b.load(1))
	Console.write_line("uint8 \\{b.load(2)}")

	var w = Buffer<uint32>()
	w.alloc(2)
	w.set(0, 4000000000)
	w.set(1, w.load(0) / 2)
	Console.write_line("uint32 \\{w.load(0)} \\{w.load(1)}")

	var p = Buffer<Point>()
	p.alloc(1)
	p.set(0, Point(1.5, 2.5))
	Console.write_line("struct \\{p.load(0).x + p.load(0).y}")
}
`,
		"buffer_scalar_elements",
		"float 18.0\nint -1 0 50\nuint8 255\nuint32 4000000000 2000000000\nstruct 4.0\n",
		{ raw: true },
	);

	batch.test(
		"Array at/set on float, int and uint8 elements",
		`import System

func guard = (Array<int> arr, int i, out int) {
	if i >= 0 && i < arr.length {
		return arr.at(i)
	}
	return -1
}

pub func main = () {
	var f = Array.with(0.0, 4)
	var i = 0
	while i < 4; i += 1 {
		f.set(i, i as float + 0.25)
	}
	var total = 0.0
	i = 0
	while i < f.length; i += 1 {
		total += f.at(i) * f.at(i)
	}
	Console.write_line("float \\{total}")

	var n = Array.with(3, 3)
	n.set(1, -4)
	Console.write_line("int \\{guard(n, 1)} \\{guard(n, -1)} \\{guard(n, 3)}")

	var b = Array.with(0 as uint8, 5)
	b.set(4, 200)
	b.set(0, b.at(4) + 50)
	Console.write_line("uint8 \\{b.at(0)} \\{b.at(4)}")
}
`,
		"array_scalar_elements",
		"float 17.25\nint -4 -1 -1\nuint8 250 200\n",
		{ raw: true },
	);

	batch.test(
		"array pins follow a reassigned array and ref array params",
		`import System

func scale = (ref Array<float> xs, float k) {
	var i = 0
	while i < xs.length; i += 1 {
		xs.set(i, xs.at(i) * k)
	}
}

func total = (Array<int> xs, out int) {
	var sum = 0
	var i = 0
	while i < xs.length; i += 1 {
		sum += xs.at(i)
	}
	return sum
}

pub func main = () {
	var xs = Array.with(1.5, 4)
	scale(ref xs, 2.0)
	Console.write_line("scaled \\{xs.at(0)} \\{xs.length}")

	// The loop replaces the array it reads: every pass must see the new
	// one, with its own length.
	var ns = Array.with(1, 1)
	var seen = 0
	var round = 0
	while round < 4; round += 1 {
		seen += total(ns)
		var k = 0
		while k < ns.length; k += 1 {
			seen += ns.at(k)
		}
		ns = Array.with(round + 2, round + 2)
	}
	Console.write_line("seen \\{seen} \\{ns.length}")
}
`,
		"array_pin_reassigned",
		"scaled 3.0 4\nseen 60 5\n",
		{ raw: true },
	);

	batch.test(
		"spawning a function that takes an Array<float>",
		`import System

func band = (Array<float> values, int start, int count, out float) {
	var total = 0.0
	var i = 0
	while i < values.length; i += 1 {
		if i >= start && i < start + count {
			total += values.at(i)
		}
	}
	return total
}

pub func main = () {
	const values = Array.with(1.5, 8)
	async {
		var a = Thread(band(values, 0, 4)).start()
		var b = Thread(band(values, 4, 4)).start()
		Console.write_line("bands \\{(a.result() !! 0.0) + (b.result() !! 0.0)}")
	}
}
`,
		"spawn_array_float_arg",
		"bands 12.0\n",
		{ raw: true },
	);
});
