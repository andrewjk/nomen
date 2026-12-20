import { describe, expect, test } from "vite-plus/test";

import { shrink_wrap_lines } from "../src/build_aarch64/asm_shrink_wrap";
import { output_batch } from "./output_batch";

/** A function with a fast path, then a call. */
const program = (spill: string[], fast: string[], spares = "mov x9, x3"): string[] => [
	".p2align 2",
	"_f:",
	"stp x29, x30, [sp, #-16]!",
	"str x19, [sp, #-16]!",
	"mov x19, x0",
	"sub sp, sp, #32",
	"mov x29, sp",
	...spill,
	"cbz x0, slow",
	...fast,
	"b return_f",
	"slow:",
	spares,
	"bl _g",
	"ldr x0, [x29, #0]",
	"str x0, [x19]",
	"return_f:",
	"add sp, sp, #32",
	"ldr x19, [sp], #16",
	"ldp x29, x30, [sp], #16",
	"ret",
];

describe("shrink wrap over spilled arguments", () => {
	test("a spilled argument is read from a register on the way out", () => {
		const out = shrink_wrap_lines(
			program(["str x1, [x29, #0]"], ["ldr x2, [x29, #0]", "str x2, [x0]"]),
		);
		const fast = out.slice(0, out.indexOf("ret"));
		expect(fast.join("\n")).not.toMatch(/sp|x29/);
		const temp = /^mov (x\d+), x1$/m.exec(fast.join("\n"))![1];
		expect(fast).toContain(`mov x2, ${temp}`);
		// The slot is filled below the prologue, for the rest of the function.
		const rest = out.slice(out.indexOf("slow:"));
		expect(rest.indexOf(`str ${temp}, [x29, #0]`)).toBeGreaterThan(rest.indexOf("mov x29, sp"));
	});

	test("pairs, and both spellings of the first slot", () => {
		const out = shrink_wrap_lines(
			program(["stp x1, x2, [x29]"], ["ldp x3, x4, [x29, #0]", "stp x3, x4, [x0]"].slice(0, 1)),
		);
		const temps = [1, 2].map(
			(n) => new RegExp(`^mov (x\\d+), x${n}$`, "m").exec(out.join("\n"))![1],
		);
		expect(out).toContain(`mov x3, ${temps[0]}`);
		expect(out).toContain(`mov x4, ${temps[1]}`);
		expect(out).toContain(`stp ${temps.join(", ")}, [x29, #0]`);
	});

	test("any other use of the frame keeps the prologue first", () => {
		for (const fast of [
			["ldr x2, [x29, #8]"],
			["ldr w2, [x29, #0]"],
			["str x2, [x29, #0]"],
			["add x2, x29, #0"],
			["ldp x2, x3, [x29, #0]"],
		]) {
			const lines = program(["str x1, [x29, #0]"], fast);
			expect(shrink_wrap_lines(lines)).toBe(lines);
		}
	});

	test("no scratch register left, no change", () => {
		const busy = "madd x9, x10, x11, x12";
		const lines = program(["str x1, [x29, #0]"], ["ldr x2, [x29, #0]"], busy);
		lines.splice(lines.indexOf(busy), 0, "add x13, x14, x15");
		expect(shrink_wrap_lines(lines)).toBe(lines);
	});
});

describe("shrink wrap output", () => {
	const batch = output_batch("shrink_wrap_spills");

	batch.test(
		"pushes on both sides of a grow",
		`
var ints = List<int>()
var names = List<string>()
var floats = List<float>()
for i of 0..40 {
	ints.push(i * 3)
	names.push("n\\{i}")
	floats.push(i as float * 0.5)
}
var sum = 0
var total = 0.0
for i of 0..ints.length {
	sum = sum * 7 % 100003 + ints.at(i)
}
for i of 0..floats.length {
	total += floats.at(i)
}
Console.write_line("\\{sum} \\{names.at_or(0, "")} \\{names.at_or(4, "")} \\{names.at_or(39, "")} \\{total}")
`,
		"shrink_wrap_pushes",
		"98240 n0 n4 n39 390.0\n",
	);
});
