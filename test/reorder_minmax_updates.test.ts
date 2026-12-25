import { afterEach, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_reorder_minmax_updates_enabled } from "../src/build_common/reorder_minmax_updates";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

/**
 * In release native builds (C and aarch64), a loop's chain of integer min (or max) updates
 * applies the candidate that reads the loop's own stores last
 * (src/build_common/reorder_minmax_updates.ts), so only one
 * compare-and-select sits on the loop-carried path.
 */

afterEach(() => set_reorder_minmax_updates_enabled(true));

function compile(source: string, arch: "c" | "aarch64" = "c", optimize = true): string {
	const parsed = parse_raw(source, { arch });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch, optimize });
	expect(result.errors ?? []).toEqual([]);
	return result.code;
}

/** A program around one loop body over two rows and a string. */
function program(cell: string, decls = ""): string {
	return `
import System

func run = (string s1, string s2, out int) {
	const m = s1.length
	const len = m + 1
	var prev = Array<int>.with(0, len)
	var curr = Array<int>.with(0, len)
	${decls}
	for i of 0..len {
		prev.set(i, i)
	}
	for j of 1..s2.length + 1 {
		curr.set(0, j)
		const c2 = s2.at(j - 1)
		for i of 1..len {
${cell}
		}
		const t = mv prev
		prev = mv curr
		curr = mv t
	}
	return prev.at_or(m, 0)
}

pub func main = (Init init) {
	Console.write("\\{run("kitten", "sitting")}\\n")
}
`;
}

const LEVENSHTEIN = program(`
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
`);

/** Whether `first`'s declaration comes before `second`'s in the C. */
function declared_before(code: string, first: string, second: string): boolean {
	const a = code.indexOf(`long long ${first} =`);
	const b = code.indexOf(`long long ${second} =`);
	expect(a).toBeGreaterThan(-1);
	expect(b).toBeGreaterThan(-1);
	return a < b;
}

test("the update reading the loop's stores moves last", () => {
	const code = compile(LEVENSHTEIN);
	expect(declared_before(code, "substitution", "insertion")).toBe(true);
	// Each declaration still comes right before its own update.
	expect(code).toMatch(
		/long long substitution = [^\n]*\n(?:[^\n]*\n)?if \(substitution < best\)[\s\S]*long long insertion = [^\n]*\n(?:[^\n]*\n)?if \(insertion < best\)/,
	);
});

test("aarch64 builds reorder the chain too", () => {
	const on = compile(LEVENSHTEIN, "aarch64");
	set_reorder_minmax_updates_enabled(false);
	const off = compile(LEVENSHTEIN, "aarch64");
	expect(on).not.toEqual(off);
});

test("the kill switch and debug builds keep the source order", () => {
	expect(declared_before(compile(LEVENSHTEIN, "c", false), "insertion", "substitution")).toBe(true);
	set_reorder_minmax_updates_enabled(false);
	expect(declared_before(compile(LEVENSHTEIN), "insertion", "substitution")).toBe(true);
});

test("the shared AST is restored after the build", () => {
	const parsed = parse_raw(LEVENSHTEIN, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	const first = build(parsed.root, { arch: "c", optimize: true }).code;
	const second = build(parsed.root, { arch: "c", optimize: true }).code;
	expect(second).toEqual(first);
	set_reorder_minmax_updates_enabled(false);
	const off_after = build(parsed.root, { arch: "c", optimize: true }).code;
	set_reorder_minmax_updates_enabled(true);
	expect(declared_before(off_after, "insertion", "substitution")).toBe(true);
});

test("mirrored comparisons and maximums reorder too", () => {
	const code = compile(
		program(`
			var best = prev.at(i)
			const left_cand = curr.at(i - 1) - 1
			if best < left_cand {
				best = left_cand
			}
			const diag_cand = prev.at(i - 1) + 2
			if diag_cand >= best {
				best = diag_cand
			}
			curr.set(i, best)
`),
	);
	expect(declared_before(code, "diag_cand", "left_cand")).toBe(true);
});

test("left alone: a candidate that reads the running minimum", () => {
	const code = compile(
		program(`
			var best = prev.at(i) + 1
			const left_cand = curr.at(i - 1) + 1
			if left_cand < best {
				best = left_cand
			}
			const diag_cand = best - 1
			if diag_cand < best {
				best = diag_cand
			}
			curr.set(i, best)
`),
	);
	expect(declared_before(code, "left_cand", "diag_cand")).toBe(true);
});

test("left alone: a candidate that reads another pair's candidate", () => {
	const code = compile(
		program(`
			var best = prev.at(i) + 1
			const left_cand = curr.at(i - 1) + 1
			if left_cand < best {
				best = left_cand
			}
			const diag_cand = left_cand + prev.at(i - 1)
			if diag_cand < best {
				best = diag_cand
			}
			curr.set(i, best)
`),
	);
	expect(declared_before(code, "left_cand", "diag_cand")).toBe(true);
});

test("left alone: a candidate computed by a call", () => {
	const code = compile(
		program(
			`
			var best = prev.at(i) + 1
			const left_cand = curr.at(i - 1) + 1
			if left_cand < best {
				best = left_cand
			}
			const diag_cand = bump(prev.at(i - 1))
			if diag_cand < best {
				best = diag_cand
			}
			curr.set(i, best)
`,
		).replace(
			"func run",
			'func bump = (int x, out int) {\n\tConsole.write("!")\n\treturn x\n}\n\nfunc run',
		),
	);
	expect(declared_before(code, "left_cand", "diag_cand")).toBe(true);
});

test("left alone: a minimum followed by a maximum", () => {
	const code = compile(
		program(`
			var best = prev.at(i) + 1
			const left_cand = curr.at(i - 1) + 1
			if left_cand < best {
				best = left_cand
			}
			const diag_cand = prev.at(i - 1)
			if diag_cand > best {
				best = diag_cand
			}
			curr.set(i, best)
`),
	);
	expect(declared_before(code, "left_cand", "diag_cand")).toBe(true);
});

test("left alone: float candidates", () => {
	const code = compile(`
import System

func run = (string s, out float) {
	const m = s.length
	const len = m + 1
	var row = Array<float>.with(0.0, len)
	var acc = 0.0
	for i of 1..len {
		var best = acc + 1.0
		const left_cand = row.at(i - 1) + 1.0
		if left_cand < best {
			best = left_cand
		}
		const diag_cand = acc * 0.5
		if diag_cand < best {
			best = diag_cand
		}
		row.set(i, best)
		acc = acc + best
	}
	return acc
}

pub func main = (Init init) {
	Console.write("\\{run("abcd")}\\n")
}
`);
	expect(code.indexOf("double left_cand =")).toBeLessThan(code.indexOf("double diag_cand ="));
	expect(code.indexOf("double left_cand =")).toBeGreaterThan(-1);
});

test("behavioral: reordered chains compute the same distances", async () => {
	await build_and_check_output(
		`
func distance = (string s1, string s2, out int) {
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
	return prev.at_or(m, 0)
}

// A running maximum with ties (>=) and a mirrored comparison.
func widest = (string s, out int) {
	const n = s.length
	const len = n + 1
	var row = Array<int>.with(0, len)
	var total = 0
	for i of 1..len {
		var best = row.at(i - 1) - 2
		const carried = row.at(i - 1) + 1
		if best <= carried {
			best = carried
		}
		const fresh = (s.at(i - 1) as int) - 100
		if fresh >= best {
			best = fresh
		}
		row.set(i, best)
		total = total + best
	}
	return total
}

Console.write("\\{distance("kitten", "sitting")} \\{distance("flaw", "lawn")} \\{distance("", "abc")}\\n")
Console.write("\\{distance("intention", "execution")} \\{distance("same", "same")}\\n")
Console.write("\\{widest("abcxyz")} \\{widest("")}\\n")
`,
		"reorder_minmax_updates",
		"3 2 3\n5 0\n69 0\n",
		false,
		{ optimize: true },
	);
});

test("min/max chains with a carried candidate run the same on both backends", async () => {
	const source = `
// Edit distance: the carried insertion candidate is tested second.
func distance = (string s1, string s2, out int) {
const m = s1.length
const len = m + 1
var prev = Array<int>.with(0, len)
var curr = Array<int>.with(0, len)
for i of 0..len { prev.set(i, i) }
for j of 1..s2.length + 1 {
	curr.set(0, j)
	const c2 = s2.at(j - 1)
	for i of 1..len {
		var cost = 1
		if s1.at(i - 1) == c2 { cost = 0 }
		var best = prev.at(i) + 1
		const insertion = curr.at(i - 1) + 1
		if insertion < best { best = insertion }
		const substitution = prev.at(i - 1) + cost
		if substitution < best { best = substitution }
		curr.set(i, best)
	}
	const t = mv prev
	prev = mv curr
	curr = mv t
}
return prev.at_or(m, 0)
}

// A running maximum whose carried candidate (the last cell, which may be
// negative) comes before two others, with <= and >= mixed in.
func peaks = (int n, int seed, out int) {
if n < 0 || n > 10000 { return 0 }
const len = n + 1
var row = Array<int>.with(0, len)
var x = seed
var total = 0
for i of 1..len {
	x = (x * 1103515245 + 12345) % 2147483648
	const a = x % 201 - 100
	const b = (x / 7) % 301 - 150
	var best = a + 1
	const carried = row.at(i - 1) - 3
	if carried >= best { best = carried }
	const other = b * 2
	if other > best { best = other }
	const third = a - b
	if best <= third { best = third }
	row.set(i, best)
	total += best
}
return total + row.at_or(n, 0)
}

// A minimum over three candidates, the carried one first, near the int range's ends.
func floors = (int n, out int) {
if n < 0 || n > 10000 { return 0 }
const len = n + 1
var row = Array<int>.with(0, len)
row.set(0, 9223372036854775807)
for i of 1..len {
	var best = 9223372036854775807 - i
	const carried = row.at(i - 1) - 1
	if carried < best { best = carried }
	const other = -9223372036854775807 + i * 3
	if other < best { best = other }
	row.set(i, best)
}
return row.at_or(n, 0)
}

const d1 = distance("kitten", "sitting")
const d2 = distance("", "abc")
const d3 = distance("flaw", "lawn")
const d4 = distance("intention", "execution")
Console.write_line("\\{d1} \\{d2} \\{d3} \\{d4}")
Console.write_line("\\{peaks(0, 1)} \\{peaks(1, 7)} \\{peaks(50, 42)} \\{peaks(1000, 99)}")
Console.write_line("\\{floors(0)} \\{floors(1)} \\{floors(5)}")
`;
	await build_and_check_output(
		source,
		"reorder_minmax_chains",
		"3 3 2 5\n0 384 13324 248538\n9223372036854775807 -9223372036854775804 -9223372036854775808\n",
		false,
		{ optimize: true },
	);
});
