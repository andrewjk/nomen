import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import parse_with_imports from "./parse_with_imports.ts";

// A heap `Array<T>` parameter carries its own runtime length (the `Array_<T>`
// header field), so one parameter must accept varying-length array literals
// across call sites. The checker's compile-time length stamp — needed only
// for RAW `T[]` params (the raw ABI carries no runtime length) and its
// "conflicting array param lengths" rejection — previously fired for
// `Array<T>` params too, pinning them to the first call site's literal
// length (the error text itself recommends `Array<T>` for this shape).
// Heap-array params are no longer stamped; raw `T[]` params keep the stamp
// and the conflict check (see array_param_conflicting_lengths.test.ts).

const FUNC = `
func total_len = (Array<string> items, out int) {
	var total = 0
	for w of items {
		total += w.length
	}
	return total
}
`;

test("varying-length literals across call sites check clean", () => {
	const parsed = parse_with_imports(`
${FUNC}
pub func main = (Init init) {
	var a = total_len(["http", "https"])
	Console.write("a=\\{a}\\n")
	var b = total_len(["http", "https", "irc", "ircs", "mailto", "xmpp"])
	Console.write("b=\\{b}\\n")
}
`);
	expect(parsed.errors).toEqual([]);
});

test("raw T[] conflicting lengths are still rejected", () => {
	const parsed = parse_with_imports(`
func sum_lengths = (string[] items, out int) {
	var total = 0
	var i = 0
	while i < items.length; i += 1 {
		total += items.at_or_panic(i).length
	}
	return total
}
pub func main = (Init init) {
	Console.write("a=\\{sum_lengths(["ab", "cd"])}\\n")
	Console.write("b=\\{sum_lengths(["ab", "cd", "ef"])}\\n")
}
`);
	expect(parsed.errors.some((e) => e.message.includes("whose compile-time length is 2"))).toBe(
		true,
	);
});

test("Array<string> param runs with varying-length literals", async () => {
	const input = `
import System

${FUNC}

pub func main = (Init init) {
	var a = total_len(["http", "https"])
	Console.write("a=\\{a}\\n")
	var b = total_len(["http", "https", "irc", "ircs", "mailto", "xmpp"])
	Console.write("b=\\{b}\\n")
}
`;
	await build_and_check_output(input, "array_param_varying_lengths", "a=9\nb=26\n", true);
});

test("Array<int> param runs with varying-length literals", async () => {
	const input = `
import System

func total = (Array<int> values, out int) {
	var total = 0
	for v of values {
		total += v
	}
	return total
}

pub func main = (Init init) {
	var a = total([1, 2])
	Console.write("a=\\{a}\\n")
	var b = total([1, 2, 3, 4])
	Console.write("b=\\{b}\\n")
}
`;
	await build_and_check_output(input, "array_param_varying_lengths_int", "a=3\nb=10\n", true);
});

// A raw `T[]` param given a heap array (no compile-time length) reads the
// length from the heap header on C, so it can't also take a length-stamped
// stack array: C used the stamp for the heap array and printed `2 2`.
const MIXED_FUNCS = `
func count = (int[] xs, out int) => xs.length
func grow = (int n, out int[]) {
	return Array<int>.with(n, 4)
}
`;

test("raw T[] given a stamped array then a heap array is rejected", () => {
	const parsed = parse_with_imports(`
${MIXED_FUNCS}
pub func main = () {
	const xs = [7, 8]
	const hs = grow(3)
	Console.write("\\{count(xs)} \\{count(hs)}\\n")
}
`);
	expect(
		parsed.errors.some((e) =>
			e.message.includes("passes an array of unknown length to array parameter 'xs'"),
		),
	).toBe(true);
});

test("raw T[] given a heap array then a stamped array is rejected", () => {
	const parsed = parse_with_imports(`
${MIXED_FUNCS}
pub func main = () {
	const hs = grow(3)
	const xs = [7, 8]
	Console.write("\\{count(hs)} \\{count(xs)}\\n")
}
`);
	expect(
		parsed.errors.some((e) => e.message.includes("which another call passes an array of unknown")),
	).toBe(true);
});

describe("array_param_operand", () => {
	// A raw array parameter (`int[] xs`, `...int xs`) passed to an `Array<T>`
	// parameter — `+`'s `other`, or a free function's — must arrive with its
	// array header. The checker heap-copies a stack local, but a raw param has
	// no length until a call site stamps one, so the builds wrap it (C: a header
	// temp; aarch64: the base just before the element pointer). Before, `xs + xs`
	// passed the bare element pointer: C read `xs[1]` as the length and aarch64
	// passed the address of `xs`'s own slot.

	const SRC = `import System
func doubled = (int[] xs, out int[]) {
	return xs + xs
}

func joined = (int[] xs, int[] ys, out int[]) {
	return xs.add(ys)
}

func twice = (...int xs, out int[]) {
	return xs + xs
}

func total = (Array<int> ys, out int) {
	var t = 0
	for y of ys {
		t += y
	}
	return t
}

func forward = (int[] xs, out int) {
	return total(xs)
}

struct Twice {
	func of = (self, int[] xs, out int[]) {
		return xs + xs
	}
}

pub func main = () {
	var a = [1, 2, 3]
	var b = [4, 5]
	const c = doubled(a)
	const d = joined(a, b)
	const e = twice(7, 8)
	const f = Twice().of(b)
	for x of c {
		Console.write("\\{x} ")
	}
	Console.write("| ")
	for x of d {
		Console.write("\\{x} ")
	}
	Console.write("| ")
	for x of e {
		Console.write("\\{x} ")
	}
	Console.write("| ")
	for x of f {
		Console.write("\\{x} ")
	}
	Console.write("| \\{forward(a)}")
}
`;

	describe("a raw array param as an Array<T> argument", () => {
		for (const arch of ["c", "aarch64"] as const) {
			test(`xs + xs, xs.add(ys), and forwarding (${arch})`, async () => {
				await build_and_check_output(
					SRC,
					`array_param_operand_${arch}`,
					"1 2 3 1 2 3 | 1 2 3 4 5 | 7 8 7 8 | 4 5 4 5 | 6",
					true,
					{ arches: [arch], audit: true },
				);
			});
		}
	});
});
