import { afterEach, expect, test } from "vite-plus/test";

import { linear_sums_lines, set_linear_sums_enabled } from "../src/build_aarch64/asm_linear_sums";
import { output_batch } from "./output_batch";

afterEach(() => set_linear_sums_enabled(true));

/** A loop over x6 below x9; x3, x4 and x5 don't change in it. */
const loop = (body: string[], after: string[] = []): string[] => [
	".p2align 2",
	"step:",
	"// one_word_return step",
	"mov x6, #0",
	"L.top:",
	...body,
	"add x6, x6, #1",
	"cmp x6, x9",
	"b.lt L.top",
	...after,
	"mov x0, #0",
	"ret",
];
const body_of = (out: string[]): string[] =>
	out.slice(out.indexOf("L.top:") + 1, out.indexOf("b.lt L.top"));
const sums = (out: string[]): number =>
	body_of(out).filter((l) => /^(?:add|sub|lsl) /.test(l)).length;

const first = ["add x0, x6, x3", "add x0, x0, x4", "add x0, x0, #1", "str x0, [x10, x6, lsl #3]"];
const second = ["add x1, x6, x3", "add x1, x1, x4", "add x1, x1, #5", "str x1, [x11, x6, lsl #3]"];

test("linear sums -- what doesn't change is added up before the loop", () => {
	const input = loop([...first, ...second]);
	const out = linear_sums_lines(input);
	// One addition for each value, and the step.
	expect(sums(out)).toBe(3);
	expect(body_of(out).filter((l) => l.startsWith("str"))).toEqual([first[3], second[3]]);
	set_linear_sums_enabled(false);
	expect(linear_sums_lines(input)).toBe(input);
});

test("linear sums -- a value comes from the nearest one held", () => {
	const chain = ["add x1, x0, x6", "add x1, x1, x4", "add x1, x1, #2", "str x1, [x11, x6, lsl #3]"];
	const out = linear_sums_lines(loop([...first, ...chain]));
	expect(sums(out)).toBeLessThanOrEqual(4);
});

test("linear sums -- a register live after the loop keeps its last value", () => {
	const out = linear_sums_lines(loop([...first, ...second, "add x2, x6, x5"], ["str x2, [x10]"]));
	expect(body_of(out).filter((l) => l.startsWith("add x2, "))).toHaveLength(1);
	const dead = linear_sums_lines(loop([...first, ...second, "add x2, x6, x5"]));
	expect(body_of(dead).some((l) => l.startsWith("add x2, "))).toBe(false);
});

test("linear sums -- loops it can't follow stay as they are", () => {
	const all = [...first, ...second];
	for (const extra of [
		["bl _other"],
		["cbz x3, L.skip", "add x2, x2, #1", "L.skip:"],
		["ldr x2, [x12], #8"],
		["adds x2, x2, #1"],
		["movk x2, #1, lsl #16"],
	]) {
		const input = loop([...all, ...extra]);
		expect(linear_sums_lines(input)).toBe(input);
	}
	// Nothing to gain.
	const small = loop(["add x0, x6, x3", "str x0, [x10, x6, lsl #3]"]);
	expect(linear_sums_lines(small)).toBe(small);
});

const batch = output_batch("asm_linear_sums");
batch.test(
	"regrouped sums wrap, carry and leave the loop as before",
	`
func lanes = (ref Array<int> a, int n, int p, int q, out int) {
	var t = p
	var c = q
	var last = 0
	if n <= a.length {
		var i = 0
		while i < n; i += 1 {
			const s = i + p
			const u = t + s + 1
			const v = u + s + 2 + q
			a.set(i, a.at(i) + u + c + q)
			last = v + c + q + q - i * 4
			t = v + s + 3
			c += q + q
		}
	}
	return t * 31 + c * 7 + last
}
func swap = (ref Array<int> a, int n, int p, out int) {
	var x = 1
	var y = 2
	if n <= a.length {
		var i = 0
		while i < n; i += 1 {
			const old = x + p + p
			x = y + p + i + i
			y = old - i - i - p
			a.set(i, x + y + p + 5000)
		}
	}
	return x * 1000 + y
}
for n of 0..4 {
	var a = Array.with(3, n + 1)
	Console.write("\\{lanes(ref a, n, 5, 9223372036854775800)} ")
	Console.write("\\{swap(ref a, n, n - 7)} \\{a.at_or(0, 0)}\\n")
}
`,
	"asm_linear_sums",
	"-9223372036854775709 1002 3\n376 -4005 4985\n755 -7010 4988\n1230 -8013 4991\n",
);
