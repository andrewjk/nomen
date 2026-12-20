import { afterEach, expect, test } from "vite-plus/test";

import {
	float_staging_lines,
	set_float_staging_enabled,
} from "../src/build_aarch64/asm_float_staging";
import { eliminate_dead_fp_values_lines } from "../src/build_aarch64/asm_fp_dce";
import { output_batch } from "./output_batch";

// Float values staged through x0 or the stack (asm_float_staging.ts), and
// container `set`s spliced at the call site.

afterEach(() => set_float_staging_enabled(true));

const run = (lines: string[]): string[] => float_staging_lines(lines);

test("a float element loads straight into its d register", () => {
	expect(
		run(["ldr x0, [x19, #8]", "ldr x0, [x0, x1, lsl #3]", "fmov d3, x0", "mov x0, #0", "ret"]),
	).toEqual(["ldr x0, [x19, #8]", "ldr d3, [x0, x1, lsl #3]", "mov x0, #0", "ret"]);
});

test("a load whose bits are read again keeps its x register", () => {
	const again = ["ldr x2, [x1]", "fmov d3, x2", "str x2, [x4]", "mov x0, #0", "ret"];
	expect(run(again)).toBe(again);
	// Read past a branch, on one path only.
	const branch = [
		"ldr x2, [x1]",
		"fmov d3, x2",
		"cbz x5, .La",
		"mov x2, #0",
		".La:",
		"mov x0, x2",
		"ret",
	];
	expect(run(branch)).toBe(branch);
});

test("nested pushed floats park in separate registers", () => {
	expect(
		run([
			"str d0, [sp, #-16]!",
			"ldr d0, [x1]",
			"str d0, [sp, #-16]!",
			"ldr d0, [x2]",
			"fmov d1, d0",
			"ldr d0, [sp], #16",
			"ldr d2, [sp], #16",
			"fmadd d0, d0, d1, d2",
			"ret",
		]),
	).toEqual([
		"fmov d30, d0",
		"ldr d0, [x1]",
		"fmov d31, d0",
		"ldr d0, [x2]",
		"fmov d1, d0",
		"fmov d0, d31",
		"fmov d2, d30",
		"fmadd d0, d0, d1, d2",
		"ret",
	]);
});

test("a push stays when a call, a label or sp sits before its pop", () => {
	for (const between of ["bl _f", ".La:", "ldr x3, [sp, #8]"]) {
		const lines = ["str d0, [sp, #-16]!", between, "ldr d0, [sp], #16", "ret"];
		expect(run(lines)).toBe(lines);
	}
});

test("a register the function names is never used for parking", () => {
	expect(
		run(["str q31, [x1]", "str d0, [sp, #-16]!", "ldr d0, [x2]", "ldr d1, [sp], #16"]),
	).toEqual(["str q31, [x1]", "fmov d30, d0", "ldr d0, [x2]", "fmov d1, d30"]);
});

test("the switch turns the pass off", () => {
	set_float_staging_enabled(false);
	const lines = ["str d0, [sp, #-16]!", "ldr d0, [x2]", "ldr d1, [sp], #16"];
	expect(run(lines)).toBe(lines);
});

test("a copied argument is not read as the call's result", () => {
	// d31 holds the argument; d0 after the call is what _fmod returned.
	const lines = [
		"fmov d31, x0",
		"fmov d1, x1",
		"fmov d0, d31",
		"bl _fmod",
		"fmov x0, d0",
		"fmov d0, x1",
		"ret",
	];
	// (The pass may hand back several lines in one entry.)
	const out = eliminate_dead_fp_values_lines(lines).join("\n").split("\n");
	expect(out).toContain("bl _fmod");
	expect(out).toContain("fmov x0, d0");
});

const batch = output_batch("asm_float_staging");

batch.test(
	"List.set in a loop, for each scalar width",
	`
var floats = List<float>()
var halves = List<float32>()
var bytes = List<int8>()
var shorts = List<int16>()
var words = List<int32>()
var chars = List<char>()
var flags = List<bool>()
for i of 0..9 {
	floats.push(i as float)
	halves.push(i as float32)
	bytes.push(i as int8)
	shorts.push(i as int16)
	words.push(i as int32)
	chars.push('a')
	flags.push(false)
}
// Every other element, so a store wider than its element shows.
for i of 0..9 {
	if i % 2 == 0 && i < floats.length && i < halves.length && i < bytes.length && i < shorts.length && i < words.length && i < chars.length && i < flags.length {
		floats.set(i, floats.at(i) * 0.5 + floats.at(i) * 2.0)
		halves.set(i, 1.5 as float32)
		bytes.set(i, -1 as int8)
		shorts.set(i, -2 as int16)
		words.set(i, -3 as int32)
		chars.set(i, 'z')
		flags.set(i, true)
	}
}
for i of 0..9 {
	if i < floats.length && i < halves.length && i < bytes.length && i < shorts.length && i < words.length && i < chars.length && i < flags.length {
		Console.write("\\{floats.at(i)} \\{halves.at(i)} \\{bytes.at(i)} \\{shorts.at(i)} \\{words.at(i)} \\{chars.at(i)} \\{flags.at(i)}|")
	}
}
`,
	"list_set_widths",
	"0.0 1.5 -1 -2 -3 z true|1.0 1.0 1 1 1 a false|5.0 1.5 -1 -2 -3 z true|3.0 3.0 3 3 3 a false|10.0 1.5 -1 -2 -3 z true|5.0 5.0 5 5 5 a false|15.0 1.5 -1 -2 -3 z true|7.0 7.0 7 7 7 a false|20.0 1.5 -1 -2 -3 z true|",
);

batch.test(
	"compound float operands over several lists",
	`
var a = List<float>()
var b = List<float>()
for i of 0..5 {
	a.push(i as float)
	b.push(10.0 - (i as float))
}
for i of 0..5 {
	if i < a.length && i < b.length {
		const x = (a.at(i) + b.at(i) * 2.0) * (a.at(i) - b.at(i) * 0.5)
		a.set(i, x)
		b.set(i, a.at(i) - x + (b.at(i) * 2.0 - a.at(i) * 0.5))
	}
}
var sum = 0.0
for i of 0..5 {
	if i < a.length && i < b.length {
		sum += a.at(i) * 100.0 + b.at(i)
	}
}
Console.write("\\{sum}")
`,
	"float_lists",
	"-19322.5",
);
