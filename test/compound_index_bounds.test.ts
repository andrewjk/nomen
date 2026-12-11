import { expect, describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// Index shapes the checker proves from facts about their operands
// (check/utils/compound_index_bounds.ts): a remainder, a constant mask, a
// halved length, a midpoint, a reverse index, and a bound carried across an
// equality of two lengths. Each negative case drops one fact the proof
// needs and must still be rejected.

describe("compound index bounds", () => {
	test("each shape verifies and reads the right element", async () => {
		const input = `import System

func ring = (int[] a, int x, out int) {
	if a.length > 0 && x >= 0 {
		return a.at(x % a.length)
	}
	return -1
}

func masked = (int[] a, int h, out int) {
	if a.length >= 8 {
		return a.at(h & 7)
	}
	return -1
}

func middle = (int[] a, out int) {
	if a.length > 0 {
		return a.at(a.length / 2)
	}
	return -1
}

func midpoint = (int[] a, int lo, int hi, out int) {
	if lo >= 0 && hi < a.length && lo <= hi {
		return a.at(lo + (hi - lo) / 2)
	}
	return -1
}

func reversed_sum = (int[] a, out int) {
	var t = 0
	for i of 0..a.length {
		t = t * 10 + a.at(a.length - 1 - i)
	}
	return t
}

func dot = (int[] a, int[] b, out int) {
	var t = 0
	if a.length == b.length {
		for i of 0..a.length {
			t += a.at(i) * b.at(i)
		}
	}
	return t
}

pub func main = () {
	const a = [1, 2, 3, 4, 5, 6, 7, 8, 9]
	Console.write_line("\\{ring(a, 20)} \\{masked(a, 13)} \\{middle(a)} \\{midpoint(a, 2, 7)}")
	Console.write_line("\\{reversed_sum([1, 2, 3])} \\{dot([1, 2], [3, 4])}")
}
`;
		expect(parse_raw(input).errors).toEqual([]);
		await build_and_check_output(input, "compound_index_bounds", "3 6 5 5\n321 11\n", true, {
			js: true,
		});
	});

	const rejected: [string, string][] = [
		[
			"remainder of a possibly negative value",
			`if a.length > 0 {
		return a.at(x % a.length)
	}`,
		],
		[
			"mask wider than the guaranteed length",
			`if a.length >= 7 {
		return a.at(x & 7)
	}`,
		],
		["half of a possibly empty array", `return a.at(a.length / 2)`],
		[
			"reverse index with no upper bound on i",
			`if x >= 0 {
		return a.at(a.length - 1 - x)
	}`,
		],
		[
			"reverse index with a possibly negative i",
			`if x < a.length {
		return a.at(a.length - 1 - x)
	}`,
		],
		[
			"midpoint without lo <= hi",
			`if x >= 0 && y < a.length {
		return a.at(x + (y - x) / 2)
	}`,
		],
		[
			"bound on a different array without a length guard",
			`for i of 0..a.length {
		return b.at(i)
	}`,
		],
	];
	for (const [name, body] of rejected) {
		test(`rejects: ${name}`, () => {
			const input = `import System

func f = (int[] a, int[] b, int x, int y, out int) {
	${body}
	return 0
}

pub func main = () {
}
`;
			const messages = parse_raw(input).errors.map((e) => e.message);
			expect(messages.some((m) => m.startsWith("Parameter constraint cannot be verified"))).toBe(
				true,
			);
		});
	}
});
