import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_bounds_fold_enabled } from "../src/build_aarch64/bounds_fold";
import { parse_raw } from "./parse_with_imports";

/**
 * Bounds-guard fold (src/build_aarch64/bounds_fold.ts): `i >= 0 && i <
 * buf.cap` on a scalar-element System Buffer is one unsigned compare
 * (`cmp i, cap; b.hs`), sound because Buffer keeps `cap >= 0` (the alloc
 * family panics on a negative size). Any other bound keeps both compares.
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

const ZERO_TEST = /cmp x\d+, #0\n/;
// One unsigned compare, then a branch or (asm_branch_cinc.ts) a select on it.
const ONE_COMPARE =
	/cmp x\d+, x\d+\n(?:b\.(?:hs|lo) |mov x\d+, #1\ncsel x\d+, x\d+, xzr, (?:hs|lo)\n|cset x\d+, (?:hs|lo)\n)/;

function guard_program(param: string, bound: string): string {
	return `
import System

struct Extent {
	var int cap
}

func guard = (${param}, int i, out int) {
	if i >= 0 && i < ${bound} {
		return 1
	}
	return 0
}

pub func main = () {}
`;
}

test("a Buffer cap guard folds to one unsigned compare", () => {
	const fn = fn_body(compile(guard_program("Buffer<int> buf", "buf.cap")), "guard");
	expect(fn).not.toMatch(ZERO_TEST);
	expect(fn).toMatch(ONE_COMPARE);
});

test("swapped operands, || negation and value position all fold", () => {
	const code = compile(`
import System

func swapped = (Buffer<uint8> buf, int i, out int) {
	if (buf.cap > i) && (0 <= i) {
		return 1
	}
	return 0
}

func outside = (Buffer<float> buf, int i, out bool) {
	return i < 0 || i >= buf.cap
}

func outside_if = (Buffer<int> buf, int i, out int) {
	if buf.cap <= i || 0 > i {
		return 1
	}
	return 0
}

pub func main = () {}
`);
	for (const name of ["swapped", "outside", "outside_if"]) {
		const fn = fn_body(code, name);
		expect(fn).not.toMatch(ZERO_TEST);
		expect(fn).toMatch(ONE_COMPARE);
	}
});

test("an Array length guard folds to one unsigned compare", () => {
	// An array's length is fixed at creation and never negative (Array.with
	// requires a non-negative count), so it bounds the compare like a cap.
	for (const param of ["Array<int> arr", "Array<float> arr", "Array<uint8> arr"]) {
		const fn = fn_body(compile(guard_program(param, "arr.length")), "guard");
		expect(fn, param).not.toMatch(ZERO_TEST);
		expect(fn, param).toMatch(ONE_COMPARE);
	}
});

test("kill switch keeps the two signed compares", () => {
	set_bounds_fold_enabled(false);
	try {
		const fn = fn_body(compile(guard_program("Buffer<int> buf", "buf.cap")), "guard");
		expect(fn).toMatch(ZERO_TEST);
		expect(fn).not.toMatch(ONE_COMPARE);
	} finally {
		set_bounds_fold_enabled(true);
	}
});

test("bounds that may be negative are never folded", () => {
	const cases: [string, string][] = [
		// A plain int can be negative.
		["int n", "n"],
		// A user struct's `cap` carries no guarantee.
		["Extent e", "e.cap"],
		// Owning elements take compiler-specialized alloc bodies.
		["Buffer<string> buf", "buf.cap"],
	];
	for (const [param, bound] of cases) {
		const fn = fn_body(compile(guard_program(param, bound)), "guard");
		expect(fn, `${param} / ${bound}`).toMatch(ZERO_TEST);
		expect(fn, `${param} / ${bound}`).not.toMatch(/b\.hs /);
	}
});

test("Buffer alloc refuses a negative size on both backends", () => {
	const source = `
import System

pub func main = () {
	var buf = Buffer<uint8>()
	buf.alloc(-1)
}
`;
	for (const arch of ["aarch64", "c"] as const) {
		const parsed = parse_raw(source, { arch });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch });
		expect(result.errors ?? []).toEqual([]);
		expect(result.code).toContain("Buffer: negative size");
	}
});

test("bounds guards give the same answers on both backends", async () => {
	const { default: build_and_check_output } = await import("./build_and_check_output");
	await build_and_check_output(
		`
func probe = (Buffer<int> buf, int i, out int) {
	if i >= 0 && i < buf.cap {
		return buf.load_int(i)
	}
	return -1
}

func probe_swapped = (Buffer<int> buf, int i, out int) {
	if (buf.cap > i) && (0 <= i) {
		return 1
	}
	return 0
}

func outside = (Buffer<int> buf, int i, out bool) {
	return i < 0 || i >= buf.cap
}

func outside_if = (Buffer<int> buf, int i, out string) {
	if buf.cap <= i || 0 > i {
		return "out"
	}
	return "in"
}

func not_inside = (Buffer<int> buf, int i, out bool) {
	return !(i >= 0 && i < buf.cap)
}

var buf = Buffer<int>()
var empty = Buffer<int>()
buf.alloc(4)
var k = 0
while k < 4; k += 1 {
	buf.store_int(k, (k + 1) * 10)
}

var probes = List<int>()
probes.push(-9223372036854775807 - 1)
probes.push(-2)
probes.push(-1)
probes.push(0)
probes.push(1)
probes.push(3)
probes.push(4)
probes.push(5)
probes.push(1000)
probes.push(9223372036854775807)
for p of probes {
	Console.write("\\{p}: \\{probe(buf, p)} \\{probe_swapped(buf, p)} \\{outside(buf, p)} \\{outside_if(buf, p)} \\{not_inside(buf, p)} | \\{probe(empty, p)} \\{outside(empty, p)}\\n")
}

// A while condition, counting down off the bottom of the buffer.
var j = 3
var sum = 0
while j >= 0 && j < buf.cap; j -= 1 {
	sum += j + 1
}
Console.write("sum \\{sum} j \\{j}\\n")

// Sieve-shaped loops over a byte buffer.
var flags = Buffer<uint8>()
flags.alloc(50)
var count = 0
var i = 2
while i < 50; i += 1 {
	if i >= 0 && i < flags.cap && flags.load_u8(i) == 0 {
		count += 1
		var m = i * 2
		while m < 50; m += i {
			if m >= 0 && m < flags.cap {
				flags.store_u8(m, 1)
			}
		}
	}
}
Console.write("primes \\{count}\\n")

// Grown buffers keep the guarantee too (grow 0 -> 4 slots).
var grown = Buffer<int>()
grown.grow(3)
Console.write("grown \\{grown.cap} \\{probe(grown, 3)} \\{probe(grown, 4)} \\{outside(grown, -1)}\\n")

// A user field named \`cap\` can be negative: never folded.
struct Extent {
	var int cap
}

func in_extent = (Extent e, int at, out bool) {
	return at >= 0 && at < e.cap
}

const neg = Extent(-3)
const pos = Extent(2)
Console.write("extent \\{in_extent(neg, 0)} \\{in_extent(neg, -5)} \\{in_extent(pos, 1)} \\{in_extent(pos, 2)}\\n")
`,
		"bounds_fold",
		`-9223372036854775808: -1 0 true out true | -1 true
-2: -1 0 true out true | -1 true
-1: -1 0 true out true | -1 true
0: 10 1 false in false | -1 true
1: 20 1 false in false | -1 true
3: 40 1 false in false | -1 true
4: -1 0 true out true | -1 true
5: -1 0 true out true | -1 true
1000: -1 0 true out true | -1 true
9223372036854775807: -1 0 true out true | -1 true
sum 10 j -1
primes 15
grown 4 0 -1 true
extent false false true false
`,
	);
});
