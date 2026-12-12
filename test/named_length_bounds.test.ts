import { expect, describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// Index proofs through a named length (`const len = m + 1`) and an
// equality between a length and a variable (`Array.with(0, len)`'s
// `out.length == count`, or an `if a.length == n` guard). The checker
// records each side of the equality, the reverse relation on the base
// (`m < len`), a numeric floor carried onto the length (`len >= 1`), and
// the definition behind a const range end (`0..len` bounds the item by
// `m + 1` too). The negative cases each break one of those facts.

describe("named length bounds", () => {
	test("a two-row edit distance proves every index", async () => {
		const input = `func distance = (string s1, string s2, out int) {
	const m = s1.length
	const len = m + 1
	var prev = Array<int>.with(0, len)
	var curr = Array<int>.with(0, len)
	for i of 0..len {
		prev.set(i, i)
	}
	for j of 1..s2.length + 1 {
		curr.set(0, j)
		const c2 = s2.at(j - 1)
		for i of 1..len {
			var cost = 1
			if s1.at(i - 1) == c2 {
				cost = 0
			}
			var best = prev.at(i) + 1
			const insertion = curr.at(i - 1) + 1
			if insertion < best {
				best = insertion
			}
			const substitution = prev.at(i - 1) + cost
			if substitution < best {
				best = substitution
			}
			curr.set(i, best)
		}
		const t = mv prev
		prev = mv curr
		curr = mv t
	}
	return prev.at_or(m, -1)
}

func guarded = (int[] a, int n, out int) {
	var total = 0
	if a.length == n {
		for i of 0..n {
			total += a.at(i)
		}
	}
	return total
}

func last = (string s, out int) {
	const m = s.length
	const len = m + 1
	const row = Array<int>.with(7, len)
	return row.at(m)
}

Console.write_line("\\{distance("kitten", "sitting")} \\{distance("flaw", "lawn")} \\{guarded([1, 2, 3], 3)} \\{last("ab")}")
`;
		expect(parse_raw(`import System\n\n${input}`).errors).toEqual([]);
		await build_and_check_output(input, "named_length_bounds", "3 2 6 7\n");
	});

	const rejected: [string, string][] = [
		// `x + 1 <= a.length` is `x <= a.length - 1`, not `x < a.length - 1`.
		[
			"an inclusive shifted guard proves one less",
			`if x >= 0 && x + 1 <= a.length {
		return a.at(x + 1)
	}`,
		],
		// The reverse fact is `m < len`, so `len` itself is out of range.
		[
			"the named length itself",
			`const m = a.length
	const len = m + 1
	const row = Array<int>.with(0, len)
	return row.at(len)`,
		],
		// A range end of `m + 1` over an array of length `m`.
		[
			"a const range end one past the array",
			`const m = a.length
	const len = m + 1
	for i of 0..len {
		x += a.at(i)
	}`,
		],
		// `len >= 1` needs the base to be non-negative.
		[
			"a floor from an unknown base",
			`const len = y + 1
	if b.length == len {
		return b.at(0)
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
			// Rejected either way: unprovable, or proven out of range.
			const messages = parse_raw(input).errors.map((e) => e.message);
			expect(messages.some((m) => m.startsWith("Parameter constraint"))).toBe(true);
		});
	}
});
