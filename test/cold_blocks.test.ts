import { describe, expect, test } from "vite-plus/test";

import { cold_blocks_lines } from "../src/build_aarch64/asm_cold_blocks";
import { join_loop_bounds } from "../src/build_c/utils/build_condition";
import { output_batch } from "./output_batch";

/** A loop that runs `update` under `branch`. */
const loop = (branch: string[], update: string[]): string[] => [
	".p2align 2",
	"f:",
	"L.top:",
	"ldr x0, [x16, x26, lsl #3]",
	...branch,
	...update,
	"Lend:",
	"add x26, x26, #1",
	"cmp x26, x11",
	"b.lo L.top",
	"mov x0, x27",
	"ret",
];
const branch = ["cmp x0, x27", "b.ge Lend"];
const update = ["mov x27, x0", "str x0, [x16, x23, lsl #3]"];

describe("cold blocks", () => {
	test("a new minimum is stored after the function's return", () => {
		const out = cold_blocks_lines(loop(branch, update));
		expect(out).toContain("b.lt Lend_cold");
		expect(out.slice(out.indexOf("ret"))).toEqual(["ret", "Lend_cold:", ...update, "b Lend"]);
		expect(out.slice(0, out.indexOf("ret"))).not.toContain("mov x27, x0");
	});

	test("other blocks stay in place", () => {
		const same = (lines: string[]): void => expect(cold_blocks_lines(lines)).toBe(lines);
		// Not an update of what was compared.
		same(loop(branch, ["mov x5, x0", "str x0, [x16]"]));
		// Equality says nothing about how often it happens.
		same(loop(["cmp x0, x27", "b.eq Lend"], update));
		// A label, a branch or a call inside.
		same(loop(branch, [...update, "Lin:"]));
		same(loop(branch, [...update, "cbz x0, L.top"]));
		same(loop(branch, [...update, "bl _g"]));
		// Outside any loop.
		same(loop(branch, update).filter((l) => l !== "b.lo L.top"));
	});

	test("a function that never returns keeps its blocks", () => {
		const lines = loop(branch, update).filter((l) => l !== "ret");
		const program = [...lines, "bl _abort", ".p2align 2", "g:", "ret"];
		expect(cold_blocks_lines(program)).toBe(program);
	});
});

describe("joined loop bounds", () => {
	test("plain comparisons join", () => {
		expect(join_loop_bounds("((e >= 0L) && (e < end)) && (e < g->targets.length)")).toBe(
			"((e >= 0L) & (e < end)) & (e < g->targets.length)",
		);
		expect(join_loop_bounds("(v < xs.length) && ((v + 1L) < g->offsets.length)")).toBe(
			"(v < xs.length) & ((v + 1L) < g->offsets.length)",
		);
	});

	test("anything a later test may rely on doesn't", () => {
		for (const cond of [
			"(p != 0) && (p->left < 3L)",
			"x_has && (x < 3L)",
			"(i < n) && (List_int_at(xs, i) < 3L)",
			"(i < n) && (xs[i] < 3L)",
			"(i < n) && (*p < 3L)",
			"((i < n) || (i < m)) && (i < k)",
			"(i < n) && ((a / b) < 3L)",
			"i < n",
		]) {
			expect(join_loop_bounds(cond)).toBe(cond);
		}
	});
});

describe("running extremes output", () => {
	const batch = output_batch("cold_blocks");

	batch.test(
		"minimum, maximum and several bounds",
		`
func lowest = (ref List<int> xs, List<int> order, int from, int end, out int) {
	var best = 1000
	var changes = 0
	var i = from
	while i >= 0 && i < end && i < order.length {
		const k = order.at(i)
		if k >= 0 && k < xs.length {
			const x = xs.at(k)
			if x < best {
				best = x
				xs.set(k, x + 1)
				changes += 1
			}
		}
		i += 1
	}
	return best * 100 + changes
}
func highest = (List<float> xs, out float) {
	var best = -1.0
	var at = 0
	for i of 0..xs.length {
		if xs.at(i) > best {
			best = xs.at(i)
			at = i
		}
	}
	return best + at as float
}
var xs = List<int>()
var order = List<int>()
var fs = List<float>()
for i of 0..9 {
	xs.push((i * 7 + 5) % 11)
	order.push((i * 4) % 10)
	fs.push(((i * 5) % 7) as float * 0.5)
}
Console.write_line("\\{lowest(ref xs, order, 0, 9)} \\{lowest(ref xs, order, 0, 100)}")
Console.write_line("\\{lowest(ref xs, order, -1, 9)} \\{lowest(ref xs, order, 5, 5)} \\{lowest(ref xs, order, 3, 7)}")
Console.write_line("\\{highest(fs)} \\{highest(List<float>())}")
`,
		"cold_blocks_extremes",
		"2 102\n100000 100000 203\n7.0 -1.0\n",
	);
});
