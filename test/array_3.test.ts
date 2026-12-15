import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";
import { compile_main } from "./spec/_helpers";

describe("array_of_tuples", () => {
	const batch = output_batch("array_of_tuples");

	/**
	 * Bracket-aggregate composition: arrays of tuples, the nested-raw-array
	 * rejections, and the base-spread (`[ .. base, ... ]` ) base-type rules.
	 * See SPEC "Arrays of Tuples" and the tuple-spread follow-up history.
	 *
	 * Array-of-tuples elements are limited to NON-owning shapes ([int, bool],
	 * ...): literal-seeded string/mv tuple fields hold rodata, and any element
	 * copy out of the array frees one (AUDIT-STALE-FREE) — owning elements are
	 * a clear check error until element seeding produces uniformly heap fields.
	 */
	describe("array of tuples", () => {
		test("annotated [T1, T2][] accepts tuple-element literals", () => {
			const input = `
	var [int, bool][] flags = [[1, true], [2, false]]
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("Array<[T1, T2]> spelling", () => {
			const input = `
	var Array<[int, bool]> flags = [[3, true]]
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("same-shaped tuple elements infer an ARRAY of tuples (not a tuple of tuples)", () => {
			const input = `
	var flags = [[1, true], [2, false]]
	var int n = flags.at(1)._0
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("destructure a tuple element out of the array", () => {
			const input = `
	var [int, bool][] flags = [[1, true]]
	var [n, b] = flags.at(0)
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("heterogeneous inner shapes still tuple-ize the outer literal", () => {
			const input = `
	var mixed = [[1, true], [2, false, 3]]
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("owning tuple elements are seeded heap (string fields)", () => {
			const input = `
	var [int, string][] pairs = [[1, "a"], [2, "b"]]
	var string s = pairs.at(1)._1.copy()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("inferred owning-element arrays work too", () => {
			const input = `
	var pairs = [[1, "a"], [2, "b"]]
	Console.write("\\{pairs.at(0)._1}")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("destructuring an owning element out of the array is rejected", () => {
			const input = `
	var [int, string][] pairs = [[1, "a"]]
	var [n, s] = pairs.at(0)
`;
			expect(
				compile_main(input).some((e) =>
					e.message.includes("cannot destructure 'string' out of an array element"),
				),
			).toBe(true);
		});

		batch.test(
			"run: owning-element construction and field reads",
			`
var [int, string][] pairs = [[1, "a"], [2, "b"]]
Console.write("\\{pairs.at(0)._0} \\{pairs.at(1)._1}")
`,
			"array_of_tuples_owning",
			"1 b",
		);

		batch.test(
			"run: inferred owning-element array",
			`
var pairs = [[1, "a"], [2, "b"]]
Console.write("\\{pairs.at(1)._0} \\{pairs.at(0)._1}")
`,
			"array_of_tuples_owning_infer",
			"2 a",
		);

		batch.test(
			"run: copying an owning element out",
			`
var [int, string][] pairs = [[1, "a"]]
var e = pairs.at(0)
Console.write("\\{e._0} \\{e._1} \\{pairs.at(0)._1}")
`,
			"array_of_tuples_owning_copyout",
			"1 a a",
		);

		batch.test(
			"run: index and read tuple fields",
			`
var [int, bool][] flags = [[1, true], [2, false]]
Console.write("\\{flags.at(1)._0} \\{flags.at(1)._1}")
`,
			"array_of_tuples_read",
			"2 false",
		);

		batch.test(
			"run: inferred array of tuples",
			`
var flags = [[1, true], [2, false]]
Console.write("\\{flags.at(0)._1}")
`,
			"array_of_tuples_inferred",
			"true",
		);

		batch.test(
			"run: destructure an element",
			`
var [int, bool][] flags = [[1, true], [2, false]]
var [n, b] = flags.at(1)
Console.write("\\{n} \\{b}")
`,
			"array_of_tuples_destructure",
			"2 false",
		);
	});

	describe("nested raw arrays", () => {
		// Full nested-array coverage lives in nested_arrays.test.ts.
		test("int[][] parses (fixed outer, heap inner)", () => {
			const input = `
pub func main = () {
	var int[][] grid = [[1, 2], [3, 4]]
}
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([]);
		});

		test("Array<Array<int>> parses", () => {
			const input = `
pub func main = () {
	var Array<Array<int>> grid = [[1, 2], [3, 4]]
}
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([]);
		});

		test("array literal elements infer an array of arrays", () => {
			const input = `
pub func main = () {
	var grid = [[1, 2], [3, 4]]
	var int n = grid.at(0).at(1)
}
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([]);
		});
	});

	describe("base-spread base types", () => {
		test("struct base still spreads", () => {
			const input = `
struct LayoutParams {
	var int grow = 0
	var int shrink = 0
}
pub func main = () {
	const P = [ .. LayoutParams(), grow = 2 ]
}
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([]);
		});

		test("tuple base is rejected (no overridable fields)", () => {
			const input = `
pub func main = () {
	var base = [1, "a"]
	var [int, string] t = [ .. base ]
}
`;
			const parsed = parse(input);
			expect(
				parsed.errors.some((e) =>
					e.message.includes("needs a struct base with overridable fields"),
				),
			).toBe(true);
		});

		test("tuple base with an override is rejected", () => {
			const input = `
pub func main = () {
	var [int, string] t = [ .. [1, "a"], _0 = 5 ]
}
`;
			const parsed = parse(input);
			expect(
				parsed.errors.some((e) =>
					e.message.includes("needs a struct base with overridable fields"),
				),
			).toBe(true);
		});

		test("array base is rejected with an array-aware message", () => {
			const input = `
pub func main = () {
	var int[] a = [ .. [1, 2] ]
}
`;
			const parsed = parse(input);
			expect(
				parsed.errors.some((e) =>
					e.message.includes("Array<int> is an array; use '+' to concatenate arrays"),
				),
			).toBe(true);
		});
	});
});

describe("array_operators", () => {
	const batch = output_batch("array_operators");

	describe("array + and *", () => {
		batch.test(
			"flat arrays build fresh owned copies",
			`import System
mv struct Rec {
	mv string name
}
pub func main = () {
	var a = [1, 2]
	const b = [3]
	const c = a + b
	const d = a * 2
	Console.write("\\{c.length} \\{c.at_or(2, 0)} \\{d.length} \\{d.at_or(3, 0)} ")
	var h = Array<int>.with(1, 2)
	const e = (h * 3) + [5]
	Console.write("\\{(h + h).length} \\{e.length} \\{e.at_or(6, 0)} ")
	Console.write("\\{([1] * 0).length} \\{([1] * -2).length} ")
	const s = ["x", "y"]
	var t = Array<string>.with("ab", 2)
	Console.write((s + ["z"]).at_or(2, "") + (s * 2).at_or(3, "") + (t + s).at_or(1, "") + " ")
	var r = [Rec("p")]
	var q = Array<Rec>.with(Rec("q"), 2)
	const rs = r + q
	const rm = q * 2
	Console.write(rs.at_or(2, Rec("-")).name + "\\{rm.length}")
}
`,
			"array_operators_flat",
			"3 3 4 2 4 7 5 0 0 zyab q4",
			{ raw: true, js: true },
		);

		batch.test(
			"nested arrays copy every row",
			`import System
mv struct Rec {
	mv string name
}
pub func main = () {
	var g = [[1, 2], [3]]
	const c = g + [[4]]
	const d = g * 2
	g.at(0).set(0, 9)
	Console.write("\\{c.length} \\{c.at(2).at(0)} \\{d.length} \\{c.at(0).at(0)} \\{d.at(2).at(0)} ")
	const w = [["a", "b"], ["c"]]
	const r = [[Rec("x")]]
	Console.write((w + [["d"]]).at(2).at(0) + (r * 2).at(1).at(0).name + " ")
	const t = [[[1, 2], [3]], [[4]]]
	const u = (t * 2) + t
	Console.write("\\{u.length} \\{u.at(4).at(1).length} \\{(t * 0).length}")
}
`,
			"array_operators_nested",
			"3 4 4 1 1 dx 6 1 0",
			{ raw: true, js: true },
		);

		batch.test(
			"length of an array-returning call",
			`import System
func make = (out Array<int>) {
	return Array<int>.with(4, 2)
}
pub func main = () {
	var xs = Array<int>.with(1, 5)
	Console.write_line("\\{make().length} \\{Array<int>.with(1, 3).length} \\{xs.copy().length}")
}
`,
			"array_call_length",
			"2 3 5",
			{ raw: true, js: true },
		);

		test("operand mismatches are rejected", () => {
			const errors = (src: string) => parse_with_imports(src).errors.map((e) => e.message);
			expect(errors("const a = [1] + 5")).toContain(
				"Type mismatch in param: int (expected Array<int>)",
			);
			expect(errors(`const a = [1] * "x"`)).toContain(
				"Type mismatch in param: string (expected int)",
			);
			expect(errors("const a = [[1]] + [1]")).toContain(
				"Type mismatch in array: int (expected Array<int>)",
			);
			expect(errors(`const a = [[1]] * "x"`)).toContain(
				"Type mismatch in param: string (expected int)",
			);
		});
	});
});

describe("array_param_varying_lengths", () => {
	const batch = output_batch("array_param_varying_lengths");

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

	batch.test(
		"Array<string> param runs with varying-length literals",
		`
import System

${FUNC}

pub func main = (Init init) {
	var a = total_len(["http", "https"])
	Console.write("a=\\{a}\\n")
	var b = total_len(["http", "https", "irc", "ircs", "mailto", "xmpp"])
	Console.write("b=\\{b}\\n")
}
`,
		"array_param_varying_lengths",
		"a=9\nb=26\n",
		{ raw: true },
	);

	batch.test(
		"Array<int> param runs with varying-length literals",
		`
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
`,
		"array_param_varying_lengths_int",
		"a=3\nb=10\n",
		{ raw: true },
	);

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
			parsed.errors.some((e) =>
				e.message.includes("which another call passes an array of unknown"),
			),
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
				batch.test(
					`xs + xs, xs.add(ys), and forwarding (${arch})`,
					SRC,
					`array_param_operand_${arch}`,
					"1 2 3 1 2 3 | 1 2 3 4 5 | 7 8 7 8 | 4 5 4 5 | 6",
					{ raw: true, arches: [arch], audit: true },
				);
			}
		});
	});
});
