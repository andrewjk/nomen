import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { parse_program } from "./parse_with_imports.ts";

// A `T[]` struct field without a length is the dynamic `Array<T>` (SPEC:
// `Array<T>` is `T[]`): it can be reassigned an array of any length, so it is
// a heap buffer the struct owns, never inline storage sized by its default.
// A literal default builds that buffer, copying string literals in so the
// field owns every element. The audit runtime flags a leak or a bad free.
describe("a dynamic array field with a literal default", () => {
	const bag = (spell: string, init: string, methods = "") => `import System

mv struct Bag {
	var ${spell} items = ${init}
${methods}
}
`;

	const read = `const b = Bag()\n\tConsole.write_line("\\{b.items.length} " + b.items.at_or(1, "-"))`;

	const cases: [string, string, string, string][] = [
		["bare literals", bag("string[]", `["a", "b"]`), read, "2 b"],
		["bare copies", bag("string[]", `["a".copy(), "b".copy()]`), read, "2 b"],
		["mixed literal and copy", bag("string[]", `["a", "b".copy()]`), read, "2 b"],
		["Array<string>", bag("Array<string>", `["a", "b"]`), read, "2 b"],
		[
			"ints",
			bag("int[]", `[4, 5, 6]`),
			`const b = Bag()\n\tConsole.write_line("\\{b.items.length} \\{b.items.at_or(2, 0)}")`,
			"3 6",
		],
		[
			"copied out",
			bag("string[]", `["a", "b"]`),
			`const b = Bag()\n\tconst xs = b.items.copy()\n\tConsole.write_line("\\{xs.length} " + xs.at_or(0, "-"))`,
			"2 a",
		],
		[
			"reassigned to another length",
			bag("string[]", `["a", "b".copy()]`),
			`var b = Bag()\n\tb.items = ["x".copy(), "y".copy(), "z".copy()]\n\tConsole.write_line("\\{b.items.length} " + b.items.at_or(2, "-"))`,
			"3 z",
		],
		[
			"returned by a method",
			bag(
				"string[]",
				`["a", "b"]`,
				`\n\tfunc items_copy = (self, out string[]) {\n\t\treturn self.items.copy()\n\t}`,
			),
			`const b = Bag()\n\tconst xs = b.items_copy()\n\tConsole.write_line("\\{xs.length}")`,
			"2",
		],
	];

	for (const [label, prelude, body, out] of cases) {
		const slug = label.replaceAll(/[^a-z]+/gi, "_").toLowerCase();
		for (const arch of ["c", "aarch64"] as const) {
			test(`${label} (${arch})`, async () => {
				await build_and_check_output(
					`${prelude}\npub func main = () {\n\t${body}\n}\n`,
					`array_field_default_${slug}_${arch}`,
					out,
					true,
					{ arches: [arch] },
				);
			});
		}
	}

	test("a plain struct can't hold one", () => {
		const messages = parse_program(
			`import System\n\nstruct Bag {\n\tvar string[] items = ["a", "b"]\n}\n`,
		).errors.map((e) => e.message);
		expect(messages.some((m) => m.includes("mark the struct `mv struct Bag`"))).toBe(true);
	});
});

describe("a method returning a fresh array literal", () => {
	for (const [label, literal] of [
		["literals", `["x", "y"]`],
		["copies", `["x".copy(), "y".copy()]`],
	] as const) {
		for (const arch of ["c", "aarch64"] as const) {
			test(`${label} (${arch})`, async () => {
				await build_and_check_output(
					`import System

struct Maker {
	var int seed = 0

	func fresh = (self, out string[]) {
		return ${literal}
	}
}

pub func main = () {
	const m = Maker()
	const xs = m.fresh()
	Console.write_line("\\{xs.length} " + xs.at_or(1, "-"))
}
`,
					`array_method_fresh_${label}_${arch}`,
					"2 y",
					true,
					{ arches: [arch] },
				);
			});
		}
	}
});
