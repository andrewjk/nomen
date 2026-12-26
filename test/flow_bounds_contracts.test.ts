import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";
import parse_with_imports, { parse_raw } from "./parse_with_imports.ts";

const batch = output_batch("flow_bounds_contracts");

// Bounds-check elimination extensions from the PERF.md findings: bounds from
// earlier `&&` operands apply while checking later operands of the same
// condition (Gap 1); parallel-length param contracts (Gap 2); field-
// referencing out-contracts flowing to field uses (Gap 3); out-contract
// bounds transferred onto the variables a call result is bound to (Gap 4).

function expect_clean(source: string) {
	const parsed = parse_with_imports(source);
	expect(parsed.errors).toEqual([]);
}

function expect_verify_error(source: string) {
	const parsed = parse_with_imports(source);
	expect(parsed.errors.some((e) => e.message.includes("cannot be verified"))).toBe(true);
}

describe("condition-position bounds (gap 1)", () => {
	test("at() in a while && condition sees earlier operands' bounds", () => {
		expect_clean(`
func common = (List<int> xs, List<int> ys, out int) {
	var int i = 0
	while i < xs.length && i < ys.length && xs.at(i) == ys.at(i) {
		i += 1
	}
	return i
}
`);
	});

	test("at() in an if && condition sees earlier operands' bounds", () => {
		expect_clean(`
func prev_eq = (List<int> xs, int i, out bool) {
	if i > 0 && i < xs.length && xs.at(i - 1) == xs.at(i) {
		return true
	}
	return false
}
`);
	});

	test("at() after || operands sees the negated bounds", () => {
		expect_clean(`
func probe = (List<int> xs, int i, out int) {
	if i < 0 || i >= xs.length || xs.at(i) == 7 {
		return 0
	}
	return xs.at(i)
}
`);
	});

	test("bounds flow left-to-right only: at() before its guard still errors", () => {
		// The right operand's bounds must NOT apply to the left operand —
		// short-circuit evaluates left first, when nothing is known about i.
		expect_verify_error(`
func bad = (List<int> xs, int i, out int) {
	while xs.at(i) == 0 && i < xs.length {
		i += 1
	}
	return i
}
`);
	});

	batch.test(
		"common prefix loop computes correctly",
		`
func common = (List<int> xs, List<int> ys, out int) {
	var int i = 0
	while i < xs.length && i < ys.length && xs.at(i) == ys.at(i) {
		i += 1
	}
	return i
}
var List<int> a = List<int>()
a.push(1)
a.push(2)
a.push(3)
var List<int> b = List<int>()
b.push(1)
b.push(2)
b.push(9)
Console.write("\\{common(a, b)}\\n")
`,
		"bounds_cond_common",
		"2\n",
	);
});

describe("parallel-length contracts (gap 2)", () => {
	test("a.length == b.length param contract unlocks both containers", () => {
		expect_clean(`
func sum_par = (List<int> xs, List<int> hash: hash.length == xs.length, out int) {
	var int i = 0
	var int n = 0
	while i < xs.length {
		n += hash.at(i)
		i += 1
	}
	return n
}
`);
	});

	test("contract clause position does not matter", () => {
		expect_clean(`
func sum_par = (List<int> xs, List<int> hash, int hi: hash.length == xs.length && hi >= 0 && hi <= xs.length, out int) {
	var int i = 0
	while i < hi {
		const int h = hash.at(i)
		i += 1
	}
	return i
}
`);
	});

	const PAIR = "ref List<int> xs, ref List<int> hash: hash.length == xs.length";

	test.each([
		["the first item", "if xs.length > 0 { return hash.at(0) }"],
		["the last item", "if xs.length > 0 { return hash.at(xs.length - 1) }"],
		["through another bound", "if i >= 0 && i < hi && hi <= xs.length { return hash.at(i) }"],
		["an offset", "if i >= 0 && i < xs.length - 1 { return hash.at(i + 1) }"],
	])("a guard on one list bounds the other: %s", (_, body) => {
		expect_clean(`func f = (${PAIR}, int i, int hi, out int) {
	${body}
	return 0
}
`);
	});

	test.each([
		["the second item", "if xs.length > 0 { return hash.at(1) }"],
		["one past the end", "if i >= 0 && i < xs.length { return hash.at(i + 1) }"],
		["an inclusive bound", "if i >= 0 && i <= hi && hi <= xs.length { return hash.at(i) }"],
		["the first item after a pop", "if xs.length > 0 { hash.pop()\n return hash.at(0) }"],
		[
			"the last item after a pop",
			"if xs.length > 0 { hash.pop()\n return hash.at(xs.length - 1) }",
		],
		[
			"another bound after a clear",
			"if i >= 0 && i < hi && hi <= xs.length { hash.clear()\n return hash.at(i) }",
		],
	])("a guard on one list doesn't cover the other: %s", (_, body) => {
		expect_verify_error(`func f = (${PAIR}, int i, int hi, out int) {
	${body}
	return 0
}
`);
	});

	test("without the equality clause the access still errors", () => {
		expect_verify_error(`
func sum_par = (List<int> xs, List<int> hash, out int) {
	var int i = 0
	while i < xs.length {
		const int h = hash.at(i)
		i += 1
	}
	return i
}
`);
	});

	batch.test(
		"parallel-length sum computes correctly",
		`
func sum_par = (List<int> xs, List<int> hash: hash.length == xs.length, out int) {
	var int i = 0
	var int n = 0
	while i < xs.length {
		n += hash.at(i)
		i += 1
	}
	return n
}
var List<int> a = List<int>()
a.push(1)
a.push(2)
var List<int> h = List<int>()
h.push(10)
h.push(20)
if a.length == h.length { Console.write("\\{sum_par(a, h)}\\n") }
`,
		"bounds_parallel_length",
		"30\n",
	);

	// The clause used to be taken out of the contract, so no call proved it and
	// the body kept it after a list changed.
	const pair = `
func pair = (List<int> a, List<int> b: b.length == a.length, int i, out int) {
	if i >= 0 && i < b.length { return a.at(i) }
	return 0
}
func first = (List<int> a, List<int> b, int i: i >= 0 && i < a.length, out int) {
	return a.at(i)
}
mv struct Three {
	mv xs = List<int>()
	mv ys = List<int>()
	mv zs = List<int>()
	func same = (self, out int) {
		if self.xs.length == self.ys.length { return pair(self.xs, self.ys, 0) }
		return 0
	}
}
`;
	const accepted: [string, string][] = [
		[
			"inside a guard, either way round",
			`func f = (List<int> x, List<int> y, out int) {
	if y.length == x.length { return pair(x, y, 0) + pair(y, x, 0) }
	return 0
}`,
		],
		[
			"after an early return",
			`func f = (List<int> x, List<int> y, out int) {
	if x.length != y.length { return 0 }
	return pair(x, y, 0)
}`,
		],
		[
			"from the caller's own contract",
			`func f = (List<int> x, List<int> y: x.length == y.length, out int) { return pair(x, y, 0) }`,
		],
		["one list passed twice", `func f = (List<int> x, out int) { return pair(x, x, 0) }`],
		[
			"a caller whose names are the parameters', swapped",
			`func f = (List<int> a, List<int> b, int i, out int) {
	if i >= 0 && i < b.length { return first(b, a, i) }
	return 0
}`,
		],
	];
	for (const [name, source] of accepted) {
		test(`${name}: accepted`, () => expect_clean(pair + source));
	}

	const rejected: [string, string][] = [
		["no guard", `func f = (List<int> x, List<int> y, out int) { return pair(x, y, 0) }`],
		[
			"a guard that only says at most",
			`func f = (List<int> x, List<int> y, out int) {
	if x.length <= y.length { return pair(x, y, 0) }
	return 0
}`,
		],
		[
			"a guard on another list",
			`func f = (List<int> x, List<int> y, List<int> z, out int) {
	if x.length == y.length { return pair(x, z, 0) }
	return 0
}`,
		],
		[
			"a list changed after the guard",
			`func f = (ref List<int> a, List<int> b, out int) {
	if a.length == b.length {
		a.push(1)
		return pair(b, a, 0)
	}
	return 0
}`,
		],
		[
			"a field changed after the guard",
			`func f = (ref Three t, out int) {
	if t.xs.length == t.ys.length {
		t.xs.push(1)
		return pair(t.xs, t.ys, 0)
	}
	return 0
}`,
		],
		[
			"a guard on another field",
			`func f = (Three t, out int) {
	if t.xs.length == t.ys.length { return pair(t.zs, t.ys, 0) }
	return 0
}`,
		],
		[
			"swapped names",
			`func f = (List<int> a, List<int> b, int i, out int) {
	if i >= 0 && i < a.length { return first(b, a, i) }
	return 0
}`,
		],
		[
			"a list the body cleared",
			`func f = (ref List<int> a, List<int> b: b.length == a.length, int i, out int) {
	a.clear()
	if i >= 0 && i < b.length { return a.at(i) }
	return 0
}`,
		],
	];
	for (const [name, source] of rejected) {
		test(`${name}: rejected`, () => {
			const codes = parse_with_imports(pair + source).errors.map((e) => e.code);
			expect(codes).toEqual(["parameter_constraint_not_verified"]);
		});
	}

	test("arrays of different lengths: rejected", () => {
		const parsed = parse_with_imports(`
func f = (Array<int> a, Array<int> b: b.length == a.length, out int) { return a.length }
Console.write_line("\\{f([1], [3, 4])}")
`);
		expect(parsed.errors.map((e) => e.code)).toEqual(["parameter_constraint_not_satisfied"]);
	});
});

describe("field-referencing out-contracts (gap 3)", () => {
	test("out.a bounds flow to p.a uses through a class", () => {
		expect_clean(`
pub mv struct Pair {
	var int a = 0
}
func find = (List<int> xs: xs.length > 0, out Pair: out.a >= 0 && out.a < xs.length) {
	var Pair p = Pair()
	p.a = xs.length / 2
	return p
}
func use = (List<int> xs: xs.length > 0, out int) {
	const Pair p = find(xs)
	return xs.at(p.a)
}
`);
	});

	test("bounds on one field do not leak to another field", () => {
		expect_verify_error(`
pub mv struct Pair2 {
	var int a = 0
	var int b = 0
}
func find = (List<int> xs: xs.length > 0, out Pair2: out.a >= 0 && out.a < xs.length) {
	var Pair2 p = Pair2()
	p.a = xs.length / 2
	return p
}
func use = (List<int> xs: xs.length > 0, out int) {
	const Pair2 p = find(xs)
	return xs.at(p.b)
}
`);
	});
});

describe("out-contract bounds on bound variables (gap 4)", () => {
	test("const binding carries the contract", () => {
		expect_clean(`
func mid = (List<int> xs: xs.length > 0, out int: out >= 0 && out < xs.length) {
	return xs.length / 2
}
func use = (List<int> xs: xs.length > 0, out int) {
	const int m = mid(xs)
	return xs.at(m)
}
`);
	});

	test("var binding carries the contract", () => {
		expect_clean(`
func mid = (List<int> xs: xs.length > 0, out int: out >= 0 && out < xs.length) {
	return xs.length / 2
}
func use = (List<int> xs: xs.length > 0, out int) {
	var int m = mid(xs)
	return xs.at(m)
}
`);
	});

	test("assignment (not declaration) carries the contract", () => {
		expect_clean(`
func mid = (List<int> xs: xs.length > 0, out int: out >= 0 && out < xs.length) {
	return xs.length / 2
}
func use = (List<int> xs: xs.length > 0, out int) {
	var int m = 0
	m = mid(xs)
	return xs.at(m)
}
`);
	});

	test("reassigning the variable drops the contract bounds", () => {
		expect_verify_error(`
func mid = (List<int> xs: xs.length > 0, out int: out >= 0 && out < xs.length) {
	return xs.length / 2
}
func use = (List<int> xs: xs.length > 0, out int) {
	var int m = mid(xs)
	m = m + xs.length
	return xs.at(m)
}
`);
	});

	batch.test(
		"mid helper computes correctly through a binding",
		`
func mid = (List<int> xs: xs.length > 0, out int: out >= 0 && out < xs.length) {
	return xs.length / 2
}
func use = (List<int> xs: xs.length > 0, out int) {
	const int m = mid(xs)
	return xs.at(m)
}
var List<int> a = List<int>()
a.push(4)
a.push(5)
a.push(6)
a.push(7)
if a.length > 0 {
	Console.write("\\{use(a)}\\n")
}
`,
		"bounds_bound_var",
		"6\n",
	);
});

describe("named_length_bounds", () => {
	// Index proofs through a named length (`const len = m + 1`) and an
	// equality between a length and a variable (`Array.with(0, len)`'s
	// `out.length == count`, or an `if a.length == n` guard). The checker
	// records each side of the equality, the reverse relation on the base
	// (`m < len`), a numeric floor carried onto the length (`len >= 1`), and
	// the definition behind a const range end (`0..len` bounds the item by
	// `m + 1` too). The negative cases each break one of those facts.

	describe("named length bounds", () => {
		{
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
			batch.test(
				"a two-row edit distance proves every index",
				input,
				"named_length_bounds",
				"3 2 6 7\n",
			);
			test("a two-row edit distance proves every index (checks)", () => {
				expect(parse_raw(`import System\n\n${input}`).errors).toEqual([]);
			});
		}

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
});

describe("compound_index_bounds", () => {
	// Index shapes the checker proves from facts about their operands
	// (check/utils/compound_index_bounds.ts): a remainder, a constant mask, a
	// halved length, a midpoint, a reverse index, and a bound carried across an
	// equality of two lengths. Each negative case drops one fact the proof
	// needs and must still be rejected.

	describe("compound index bounds", () => {
		{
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
			batch.test(
				"each shape verifies and reads the right element",
				input,
				"compound_index_bounds",
				"3 6 5 5\n321 11\n",
				{ raw: true, js: true },
			);
			test("each shape verifies and reads the right element (checks)", () => {
				expect(parse_raw(input).errors).toEqual([]);
			});
		}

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
				expect(messages.some((m) => m.startsWith("Parameter constraint"))).toBe(true);
			});
		}
	});
});

describe("range_bound_read_once", () => {
	// A range's end is read once, before the first pass, on every backend. The
	// native backends used to re-read it each pass, so a body that pushed onto
	// the list it measured ran on (C/aarch64) while JS ran the original count.
	batch.test(
		"a range's end is read once, before the first pass",
		`import System

pub func main = () {
	var xs = List<int>()
	xs.push(1)
	for i of 0..xs.length {
		xs.push(i)
	}
	var n = 3
	var count = 0
	for i of 0..n {
		n = n + 1
		count = count + 1
	}
	const k = 2
	for i of 0..k {
		count = count + 10
	}
	Console.write_line("\\{xs.length} \\{count} \\{n}")
}
`,
		"range_bound_read_once",
		"2 23 6\n",
		{ raw: true, js: true },
	);
});
