import { expect, test } from "vite-plus/test";

import { eliminate_dead_fp_values_lines } from "../src/build_aarch64/asm_fp_dce";
import { output_batch } from "./output_batch";

// Integer vector ops update their destination in place without the pass
// counting it as a fresh value. A copy taken before such an op holds the old
// value, so the two registers can't be merged across it.

test("vector copy merge -- a source updated in place keeps the copy", () => {
	const lines = [
		"f:",
		"ldr q0, [x1]",
		"mov v4.16b, v0.16b",
		"add v0.2d, v0.2d, v0.2d",
		"str q0, [x1]",
		"str q4, [x2]",
		"ret",
	];
	const out = eliminate_dead_fp_values_lines(lines).join("\n");
	// The first store holds the doubled value, the second the loaded one.
	const doubled = /str q(\d+), \[x1\]/.exec(out)![1];
	const loaded = /str q(\d+), \[x2\]/.exec(out)![1];
	expect(doubled).not.toBe(loaded);
});

test("vector copy merge -- a copy updated in place keeps its source", () => {
	const lines = [
		"f:",
		"ldr q4, [x1]",
		"mov v0.16b, v4.16b",
		"eor v0.16b, v0.16b, v1.16b",
		"str q0, [x1]",
		"str q4, [x2]",
		"ret",
	];
	const out = eliminate_dead_fp_values_lines(lines).join("\n");
	expect(/str q(\d+), \[x1\]/.exec(out)![1]).not.toBe(/str q(\d+), \[x2\]/.exec(out)![1]);
});

test("vector copy merge -- a masked update of a copy keeps its destination", () => {
	const lines = [
		"f:",
		"ldr q5, [x1]",
		"add v5.2d, v5.2d, v5.2d",
		"mov v4.16b, v5.16b",
		"bit v4.16b, v6.16b, v7.16b",
		"str q4, [x1]",
		"str q5, [x2]",
		"ret",
	];
	const out = eliminate_dead_fp_values_lines(lines).join("\n").split("\n");
	expect(out).toContain("bit v4.16b, v6.16b, v7.16b");
	expect(out).toContain("str q5, [x2]");
});

const batch = output_batch("asm_vector_copy_merge");
batch.test(
	"integer lane loops keep a temporary they read twice",
	`
func masks = (ref Array<int> a, ref Array<int> b, int n) {
	if n <= a.length && n <= b.length {
		var i = 0
		while i < n; i += 1 {
			const p = (b.at(i) & a.at(i)) & (a.at(i) | a.at(i))
			const q = (p + p) - (p | p)
			a.set(i, q)
			b.set(i, p)
		}
	}
}
func sums = (ref Array<int> a, ref Array<int> b, int n) {
	if n <= a.length && n <= b.length {
		var i = 0
		while i < n; i += 1 {
			const p = b.at(i) - (a.at(i) + a.at(i))
			const q = (p + p) | (a.at(i) + p)
			a.set(i, (p - q) | (p - p))
			b.set(i, p)
		}
	}
}
for round of 0 .. 2 {
	var a = Array.with(0, 9)
	var b = Array.with(0, 9)
	for i of 0 .. 9 {
		a.set(i, i * 7 - 11)
		b.set(i, 5 - i)
	}
	if round == 0 {
		masks(ref a, ref b, 9)
	}
	if round == 1 {
		sums(ref a, ref b, 9)
	}
	for i of 0 .. 9 {
		Console.write("\\{a.at(i)},\\{b.at(i)} ")
	}
	Console.write("\\n")
}
`,
	"asm_vector_copy_merge_lanes",
	"5,5 4,4 3,3 2,2 1,1 0,0 31,31 38,38 45,45 \n-27,27 -12,12 3,-3 -14,-18 -31,-33 -24,-48 -33,-63 -74,-78 -51,-93 \n",
);
