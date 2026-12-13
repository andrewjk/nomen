import { afterEach, expect, test } from "vite-plus/test";

import {
	minmax_reassoc_lines,
	read_update,
	set_minmax_reassoc_enabled,
} from "../src/build_aarch64/asm_minmax_reassoc";
import { parse_asm_instruction_shared } from "../src/build_aarch64/lift_asm";
import build_and_check_output from "./build_and_check_output";

afterEach(() => set_minmax_reassoc_enabled(true));

function clean(lines: string[]): string[] {
	return lines.map((l) => l.trim()).filter((l) => l !== "");
}

// The edit-distance inner loop after loop_carry: x16 holds the previous
// cell's result, x23 is `best`, x26 the substitution cost.
const HEAD = [
	"_f:",
	"mov x15, #1",
	"cmp x15, x24",
	"b.ge L.end",
	"add x16, x13, x15, lsl #3",
	"ldr x16, [x16]",
	"L.top:",
	"mov x26, #1",
	"sub x0, x15, #1",
	"ldrb w0, [x28, x0]",
	"cmp x0, x25",
	"csel x26, xzr, x26, eq",
	"add x9, x14, #8",
	"ldr x0, [x9, x15, lsl #3]",
	"add x23, x0, #1",
];
// insertion = curr[i - 1] + 1: the carried candidate.
const CARRIED = ["add x0, x16, #1", "cmp x0, x23", "csel x23, x0, x23, lt"];
// substitution = prev[i - 1] + cost.
const OTHER = [
	"sub x0, x15, #1",
	"add x9, x14, #8",
	"ldr x0, [x9, x0, lsl #3]",
	"add x0, x0, x26",
	"cmp x0, x23",
	"csel x23, x0, x23, lt",
];
const TAIL = [
	"add x9, x13, #8",
	"str x23, [x9, x15, lsl #3]",
	"mov x16, x23",
	"add x15, x15, #1",
	"cmp x15, x24",
	"b.lt L.top",
	"L.end:",
	"mov x0, x23",
	"ret",
];

function loop(carried: string[], other: string[], tail = TAIL): string[] {
	return [...HEAD, ...carried, ...other, ...tail];
}

test("the carried candidate's update moves after the other one", () => {
	expect(clean(minmax_reassoc_lines(loop(CARRIED, OTHER)))).toEqual(loop(OTHER, CARRIED));
});

test("the kill switch leaves the loop alone", () => {
	set_minmax_reassoc_enabled(false);
	const lines = loop(CARRIED, OTHER);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("a chain already ending in the carried candidate stays", () => {
	const lines = loop(OTHER, CARRIED);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("unreferenced labels between the updates do not block the swap", () => {
	const out = clean(minmax_reassoc_lines(loop([...CARRIED, "end_1:"], [...OTHER, "end_2:"])));
	expect(out).toEqual(loop(["end_1:", ...OTHER], [...CARRIED, "end_2:"]));
});

test("a referenced label between the updates blocks the swap", () => {
	const lines = loop([...CARRIED, "end_1:"], OTHER, [...TAIL.slice(0, -1), "b end_1", "ret"]);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("three candidates: the carried one bubbles to the end", () => {
	const third = ["add x1, x14, #16", "ldr x1, [x1]", "cmp x1, x23", "csel x23, x1, x23, le"];
	// The second move leaves `add x0` behind: the third block never names x0.
	expect(clean(minmax_reassoc_lines(loop(CARRIED, [...OTHER, ...third])))).toEqual(
		loop([...OTHER, CARRIED[0], ...third], CARRIED.slice(1)),
	);
});

test("max chains and the M-first compare normalize to one operation", () => {
	const carried = ["add x0, x16, #1", "cmp x23, x0", "csel x23, x23, x0, ge"];
	const other = ["add x1, x14, #3", "cmp x1, x23", "csel x23, x1, x23, gt"];
	expect(clean(minmax_reassoc_lines(loop(carried, other)))).toEqual(
		loop([carried[0], ...other], carried.slice(1)),
	);
});

test("min then max is not reassociated", () => {
	const other = OTHER.map((l) => (l === "csel x23, x0, x23, lt" ? "csel x23, x0, x23, gt" : l));
	const lines = loop(CARRIED, other);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("signed then unsigned is not reassociated", () => {
	const other = OTHER.map((l) => (l === "csel x23, x0, x23, lt" ? "csel x23, x0, x23, lo" : l));
	const lines = loop(CARRIED, other);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("a w-register select is not an update", () => {
	const carried = ["add w0, w16, #1", "cmp w0, w23", "csel w23, w0, w23, lt"];
	const lines = loop(carried, OTHER);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("the second candidate reading the first's register blocks the swap", () => {
	// x0 still holds the carried candidate when the other one reads it.
	const other = ["add x1, x0, x26", "cmp x1, x23", "csel x23, x1, x23, lt"];
	const lines = loop(CARRIED, other);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("the second block overwriting a register the first reads blocks the swap", () => {
	const carried = ["add x0, x16, x5", "cmp x0, x23", "csel x23, x0, x23, lt"];
	const other = ["add x5, x14, #1", "add x0, x5, #2", "cmp x0, x23", "csel x23, x0, x23, lt"];
	const lines = loop(carried, other);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("a shared temporary live after the chain blocks the swap", () => {
	const tail = ["add x2, x2, x0", ...TAIL];
	const lines = loop(CARRIED, OTHER, tail);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("flags read after the chain block the swap", () => {
	const tail = ["cset x3, lt", ...TAIL];
	const lines = loop(CARRIED, OTHER, tail);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("a store between the updates blocks the swap", () => {
	const lines = loop(CARRIED, ["str x26, [x14]", ...OTHER]);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("another flag reader between the updates blocks the swap", () => {
	const lines = loop(CARRIED, ["cset x3, lt", ...OTHER]);
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("a chain outside a loop stays", () => {
	const lines = ["_f:", ...HEAD.slice(7), ...CARRIED, ...OTHER, "mov x0, x23", "ret"];
	expect(minmax_reassoc_lines(lines)).toBe(lines);
});

test("read_update reads the four integer operations", () => {
	const read = (cmp: string, csel: string): string | undefined =>
		read_update(parse_asm_instruction_shared(cmp, 1)!, parse_asm_instruction_shared(csel, 2)!)
			?.kind;
	expect(read("cmp x0, x1", "csel x1, x0, x1, lt")).toBe("smin");
	expect(read("cmp x0, x1", "csel x1, x1, x0, ge")).toBe("smin");
	expect(read("cmp x1, x0", "csel x1, x0, x1, gt")).toBe("smin");
	expect(read("cmp x0, x1", "csel x1, x0, x1, ge")).toBe("smax");
	expect(read("cmp x0, x1", "csel x1, x0, x1, lo")).toBe("umin");
	expect(read("cmp x0, x1", "csel x1, x0, x1, hi")).toBe("umax");
	expect(read("cmp x0, x1", "csel x1, x0, x1, eq")).toBeUndefined();
	expect(read("cmp x0, x2", "csel x1, x0, x1, lt")).toBeUndefined();
	expect(read("cmp x0, x1", "csel x1, xzr, x1, lt")).toBeUndefined();
});

// ---- end to end ----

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
	if n < 0 { return 0 }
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
	if n < 0 { return 0 }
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
		"asm_minmax_reassoc",
		"3 3 2 5\n0 384 13324 248538\n9223372036854775807 -9223372036854775804 -9223372036854775808\n",
	);
});
