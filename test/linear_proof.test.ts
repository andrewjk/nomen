import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// Indexes that are proved by putting several facts together
// (src/check/utils/linear_proof.ts), and ones that look much the same but may be
// out of bounds.

const errors = (source: string): string[] =>
	parse_program(`import System\n\n${source}\n\npub func main = () {\n}\n`).errors.map(
		(e) => e.message.split("\n")[0],
	);

const search = (body: string, start = "0", end = "xs.length", condition = "lo < hi") => `
func find = (List<int> xs, int v, out int) {
	var lo = ${start}
	var hi = ${end}
	while ${condition} {
${body}
	}
	return lo
}`;

const cell = (guard: string, index = "y * w + x", type = "int") => `
func cell = (int[] px, ${type} w, ${type} h, ${type} x, ${type} y, out int) {
	if ${guard} { return px.at(${index}) }
	return -1
}`;

const SMALL = "w <= 10000 && h <= 10000";
const INSIDE = "x >= 0 && x < w && y >= 0 && y < h";

const PROVED: [string, string][] = [
	[
		"binary search over [lo, hi)",
		search(`		const mid = lo + (hi - lo) / 2
		if xs.at(mid) < v { lo = mid + 1 } else { hi = mid }`),
	],
	[
		"binary search over [lo, hi]",
		search(
			`		const mid = lo + (hi - lo) / 2
		if xs.at(mid) < v { lo = mid + 1 } else { hi = mid - 1 }`,
			"0",
			"xs.length - 1",
			"lo <= hi",
		),
	],
	[
		"two ends",
		search(
			`		if xs.at(lo) == xs.at(hi) { return lo }
		lo += 1
		hi -= 1`,
			"0",
			"xs.length - 1",
		),
	],
	[
		"counting down",
		`func sum = (int[] xs, out int) {
	var total = 0
	var n = xs.length
	while n > 0 {
		total += xs.at(n - 1)
		n -= 1
	}
	return total
}`,
	],
	[
		"counting down in the update",
		`func sum = (int[] xs, out int) {
	var total = 0
	var i = xs.length - 1
	while i >= 0; i -= 1 {
		total += xs.at(i)
	}
	return total
}`,
	],
	["a grid", cell(`${SMALL} && ${INSIDE} && px.length == w * h`)],
	["a grid with room to spare", cell(`${SMALL} && ${INSIDE} && w * h <= px.length`)],
	["a grid, the other way round", cell(`${SMALL} && ${INSIDE} && px.length == w * h`, "x + w * y")],
	["a grid by columns", cell(`${SMALL} && ${INSIDE} && px.length == w * h`, "x * h + y")],
	["a grid of int32", cell(`${SMALL} && ${INSIDE} && px.length == w * h`, undefined, "int32")],
	[
		"a grid of a fixed width",
		cell("x >= 0 && x < 40 && y >= 0 && y < 20 && px.length >= 800", "y * 40 + x"),
	],
	[
		"a grid whose size has a name",
		`func cell = (int[] px, int w, int h, int x, int y, out int) {
	if w < 0 || h < 0 || w > 10000 || h > 10000 { return -1 }
	const size = w * h
	if px.length < size { return -1 }
	if x < 0 || x >= w || y < 0 || y >= h { return -1 }
	return px.at(y * w + x)
}`,
	],
	[
		"a grid in loops",
		`func total = (int[] px, int w, int h, out int) {
	if w < 0 || h < 0 || w > 10000 || h > 10000 || px.length != w * h { return -1 }
	var t = 0
	for y of 0 .. h {
		for x of 0 .. w { t += px.at(y * w + x) }
	}
	return t
}`,
	],
	[
		"an index that wraps around",
		`func spin = (List<int> xs, int k, out int) {
	var a = 0
	var total = 0
	if xs.length > 0 {
		for i of 0..9 {
			total += xs.at(a)
			a = (a + 1) % xs.length
		}
	}
	return total
}`,
	],
	[
		"a counter used after its loop",
		`func scan = (string s, out int) {
	var j = 0
	while j < s.length && s.at(j) != ' ' {
		j += 1
	}
	view word = s.slice(0, j)
	return word.length
}`,
	],
	[
		"a counter used after a loop with a break",
		`func scan = (List<int> xs, out int) {
	var j = 0
	while j < xs.length {
		if xs.at(j) == 0 { break }
		j += 1
	}
	if j > 0 { return xs.at(j - 1) }
	return 0
}`,
	],
	[
		"the start of a row, outside the loop over it",
		`func row = (int[] px, int w, int h, out int) {
	var total = 0
	if w > 0 && h > 0 && ${SMALL} && w * h <= px.length {
		for y of 0..h {
			const start = y * w
			for x of 0..w {
				total += px.at(start + x)
			}
		}
	}
	return total
}`,
	],
];

const UNPROVED: [string, string][] = [
	[
		"a search that may look at xs.length",
		search(
			`		const mid = lo + (hi - lo) / 2
		if xs.at(mid) < v { lo = mid + 1 } else { hi = mid - 1 }`,
			"0",
			"xs.length",
			"lo <= hi",
		),
	],
	[
		"a search that starts below zero",
		search(
			`		const mid = lo + (hi - lo) / 2
		if xs.at(mid) < v { lo = mid + 1 } else { hi = mid }`,
			"-1",
		),
	],
	[
		"a search whose hi moves up",
		search(`		const mid = lo + (hi - lo) / 2
		if xs.at(mid) < v { hi = mid + 2 } else { hi = mid }`),
	],
	[
		"counting down past the start",
		`func sum = (int[] xs, out int) {
	var total = 0
	var n = xs.length
	while n >= 0 {
		total += xs.at(n - 1)
		n -= 1
	}
	return total
}`,
	],
	[
		"counting down a list that shrinks",
		`func sum = (ref List<int> xs, out int) {
	var total = 0
	var n = xs.length
	while n > 0 {
		total += xs.at(n - 1)
		xs.clear()
		n -= 1
	}
	return total
}`,
	],
	// 2 ** 32 squared wraps to 0, which an empty array's length equals.
	["a grid whose size may wrap", cell(`${INSIDE} && px.length == w * h`)],
	[
		"a grid of int32 whose size may wrap",
		cell(`w <= 100000 && h <= 100000 && ${INSIDE} && px.length == w * h`, undefined, "int32"),
	],
	["a grid without x >= 0", cell(`${SMALL} && x < w && y >= 0 && y < h && px.length == w * h`)],
	[
		"a grid with y <= h",
		cell(`${SMALL} && x >= 0 && x < w && y >= 0 && y <= h && px.length == w * h`),
	],
	[
		"a grid with x <= w",
		cell(`${SMALL} && x >= 0 && x <= w && y >= 0 && y < h && px.length == w * h`),
	],
	[
		"a grid indexed by the wrong side",
		cell(`${SMALL} && ${INSIDE} && px.length == w * h`, "y * h + x"),
	],
	[
		"a grid whose width changed",
		`func cell = (int[] px, int width, int h, int x, int y, out int) {
	var w = width
	if ${SMALL} && ${INSIDE} && px.length == w * h {
		w += 1
		return px.at(y * w + x)
	}
	return -1
}`,
	],
	[
		"wrapping round an empty list",
		`func spin = (List<int> xs, int k, out int) {
	var a = 0
	var total = 0
	if xs.length > 0 {
		for i of 0..9 {
			total += xs.at(a)
			a = (a + 1) % 7
		}
	}
	return total
}`,
	],
	[
		"wrapping an index that starts anywhere",
		`func spin = (List<int> xs, int k, out int) {
	var a = k
	var total = 0
	if xs.length > 0 {
		for i of 0..9 {
			total += xs.at(a)
			a = (a + 1) % xs.length
		}
	}
	return total
}`,
	],
	[
		"wrapping backwards",
		`func spin = (List<int> xs, int k, out int) {
	var a = 0
	var total = 0
	if xs.length > 0 {
		for i of 0..9 {
			total += xs.at(a)
			a = (a - 1) % xs.length
		}
	}
	return total
}`,
	],
	[
		"wrapping, but set to something else as well",
		`func spin = (List<int> xs, int k, out int) {
	var a = 0
	var total = 0
	if xs.length > 0 {
		for i of 0..9 {
			total += xs.at(a)
			a = (a + 1) % xs.length
			if total > 5 { a = k }
		}
	}
	return total
}`,
	],
	[
		"a counter that steps by two, after its loop",
		`func scan = (List<int> xs, out int) {
	var j = 0
	while j < xs.length {
		j += 2
	}
	if j > 0 { return xs.at(j - 1) }
	return 0
}`,
	],
	[
		"a counter that steps twice, after its loop",
		`func scan = (List<int> xs, out int) {
	var j = 0
	while j < xs.length {
		j += 1
		if xs.length > 3 { j += 1 }
	}
	if j > 0 { return xs.at(j - 1) }
	return 0
}`,
	],
	[
		"a counter after its loop, once the list has shrunk",
		`func scan = (ref List<int> xs, out int) {
	var j = 0
	while j < xs.length {
		j += 1
		const _gone = xs.remove_at_or_panic(0)
	}
	if j > 0 { return xs.at(j - 1) }
	return 0
}`,
	],
	[
		"a counter after its loop, at the end itself",
		`func scan = (List<int> xs, out int) {
	var j = 0
	while j < xs.length {
		j += 1
	}
	return xs.at(j)
}`,
	],
	[
		"one row too many",
		`func row = (int[] px, int w, int h, out int) {
	var total = 0
	if w > 0 && h > 0 && ${SMALL} && w * h <= px.length {
		for y of 0..(h + 1) {
			const start = y * w
			for x of 0..w {
				total += px.at(start + x)
			}
		}
	}
	return total
}`,
	],
];

describe("indexes that take several facts to prove", () => {
	test.each(PROVED)("%s", (_, source) => {
		expect(errors(source)).toEqual([]);
	});
});

describe("indexes that may be out of bounds", () => {
	test.each(UNPROVED)("%s", (_, source) => {
		const found = errors(source);
		expect(found.length).toBeGreaterThan(0);
		for (const e of found) expect(e).toMatch(/^Parameter constraint (cannot|not)/);
	});
});

test("a midpoint is only below hi if hi - lo fits", () => {
	const mid = (guard: string) => `func mid = (int lo, int hi: ${guard}, out int: out < hi) {
	return lo + (hi - lo) / 2
}`;
	expect(errors(mid("lo >= 0 && lo < hi"))).toEqual([]);
	expect(errors(mid("lo < hi"))).toEqual(["Return constraint cannot be verified: out"]);
});

test("a struct's own length field, method or copy isn't an index until it is above zero", () => {
	const read = (first: string, index: string, guard = "") => `struct Ruler {
	var int length
	func count = (self, out int) => self.length
	func own = (self, int[] px, out int) {
		if ${guard && "self.length >= 0 && "}self.length < px.length { return px.at(self.length) }
		return 0
	}
}
func f = (Ruler r, int[] px, out int) {
	${first}
	if ${guard}${index} < px.length { return px.at(${index}) }
	return 0
}`;
	const unproved = "Parameter constraint cannot be verified: index";
	for (const [first, index] of [
		["", "r.length"],
		["const n = r.length", "n"],
		["const n = r.count()", "n"],
	]) {
		expect(errors(read(first, index))).toEqual([unproved, unproved]);
		expect(errors(read(first, index, `${index} >= 0 && `))).toEqual([]);
	}
});

test("a struct's own length field may be negative", () => {
	const between = (type: string, field: string, guard = "") => `struct Ruler {
	var int length
	var int count
}
func f = (${type} r, int[] px, int x, out int) {
	if ${guard}x > r.${field} && x < px.length { return px.at(x) }
	return 0
}`;
	const unproved = ["Parameter constraint cannot be verified: index"];
	expect(errors(between("Ruler", "length"))).toEqual(unproved);
	expect(errors(between("Ruler", "count"))).toEqual(unproved);
	expect(errors(between("Ruler", "length", "r.length >= 0 && "))).toEqual([]);
	expect(errors(between("List<int>", "length"))).toEqual([]);
	expect(errors(between("string", "length"))).toEqual([]);
});

describe("constrained writes that take several facts", () => {
	const take = (guard: string, write: string) => `struct Account {
	var int x: x >= 0
}
func take = (ref Account a, int n) {
	if ${guard} { ${write} }
}`;
	const raise = (guard: string, write = "r.high = 100") => `struct Range {
	var int low
	var int high: high >= low
}
func raise = (ref Range r, Range other, int n) {
	if ${guard} { ${write} }
}`;

	test.each([
		take("n >= 0 && n <= a.x", "a.x = a.x - n"),
		take("n >= 0 && n <= a.x", "a.x -= n"),
		raise("r.low < 100"),
		raise("r.low <= 100"),
		raise("100 >= r.low"),
		// (`low` is at most the old `high`.)
		raise("r.high < 100"),
	])("%s", (source) => {
		expect(errors(source)).toEqual([]);
	});

	test.each([
		take("n >= 0", "a.x = a.x - n"),
		// `a.x - n` may be too big for a very negative n, and wrap.
		take("n <= a.x", "a.x = a.x - n"),
		take("n >= 0 && n <= a.x", "a.x = a.x - n - 1"),
		raise("r.low <= 101"),
		raise("other.low < 100"),
		raise("other.high < 100"),
		raise("r.low < 100", "r = other; r.high = 100".replace("; ", "\n\t\t")),
	])("rejected: %s", (source) => {
		expect(errors(source)).toEqual([expect.stringMatching(/^Constraint cannot be verified/)]);
	});
});

output_batch("linear_proof").test(
	"searches, countdowns and grids read the right elements",
	`import System

func lower_bound = (List<int> xs, int v, out int) {
	var lo = 0
	var hi = xs.length
	while lo < hi {
		const mid = lo + (hi - lo) / 2
		if xs.at(mid) < v { lo = mid + 1 } else { hi = mid }
	}
	return lo
}

func sum_down = (int[] xs, out int) {
	var total = 0
	var n = xs.length
	while n > 0 {
		total = total * 10 + xs.at(n - 1)
		n -= 1
	}
	return total
}

func spin = (int[] xs, int times, out int) {
	var a = 0
	var total = 0
	if xs.length > 0 {
		for i of 0..times {
			total = total * 10 + xs.at(a)
			a = (a + 1) % xs.length
		}
	}
	return total
}

func first_word = (string s, out int) {
	var j = 0
	while j < s.length && s.at(j) != ' ' {
		j += 1
	}
	view word = s.slice(0, j)
	return word.length
}

func cell = (int[] px, int w, int h, int x, int y, out int) {
	if ${SMALL} && ${INSIDE} && px.length == w * h { return px.at(y * w + x) }
	return -1
}

pub func main = () {
	const xs = [1, 3, 5, 7]
	var list = List<int>()
	list.push(2)
	list.push(4)
	list.push(6)
	Console.write_line("\\{lower_bound(list, 1)} \\{lower_bound(list, 5)} \\{lower_bound(list, 9)}")
	Console.write_line("\\{sum_down(xs)} \\{spin(xs, 6)}")
	Console.write_line("\\{first_word("two words")} \\{first_word("one")} \\{first_word("")}")
	Console.write_line("\\{cell(xs, 2, 2, 1, 0)} \\{cell(xs, 2, 2, 0, 1)} \\{cell(xs, 2, 2, 2, 1)}")
}
`,
	"linear_proof",
	"0 2 3\n7531 135713\n3 3 0\n3 5 -1",
	{ raw: true },
);
