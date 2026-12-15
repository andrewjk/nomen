import { expect, test } from "vite-plus/test";

import { forward_fp_reloads_lines } from "../src/build_aarch64/asm_spill_forward";

const flat = (lines: string[]): string[] =>
	lines.flatMap((l) => l.split("\n")).filter((l) => l.trim() !== "");

test("fp reload forward -- an overwritten value reloads from a spare copy", () => {
	const out = flat(
		forward_fp_reloads_lines([
			"mov x15, x0",
			"str q0, [x0, #224]",
			"fmul v0.2d, v1.2d, v2.2d",
			"ldr q0, [x15, #224]",
			"fadd v4.2d, v0.2d, v1.2d",
			"ret",
		]),
	);
	expect(out).toEqual([
		"mov x15, x0",
		"str q0, [x0, #224]",
		"mov v31.16b, v0.16b",
		"fmul v0.2d, v1.2d, v2.2d",
		"mov v0.16b, v31.16b",
		"fadd v4.2d, v0.2d, v1.2d",
		"ret",
	]);
});

test("fp reload forward -- an intact value register is read directly", () => {
	const out = flat(
		forward_fp_reloads_lines([
			"add x13, x0, #256",
			"str d5, [x0, #264]",
			"fmul d0, d1, d2",
			"ldr d7, [x13, #8]",
			"ret",
		]),
	);
	expect(out).toContain("fmov d7, d5");
	expect(out).not.toContain("ldr d7, [x13, #8]");
});

test("fp reload forward -- a store through another base forgets the cell", () => {
	const lines = ["str q0, [x0, #16]", "str x3, [x1]", "ldr q2, [x0, #16]", "ret"];
	expect(forward_fp_reloads_lines(lines)).toBe(lines);
	const lines2 = ["str d0, [x0, #16]", "str d4, [x1, #16]", "ldr d2, [x0, #16]", "ret"];
	expect(forward_fp_reloads_lines(lines2)).toBe(lines2);
});

test("fp reload forward -- an overlapping store on the same root forgets the cell", () => {
	const lines = ["str q0, [x0, #16]", "str d4, [x0, #24]", "ldr q2, [x0, #16]", "ret"];
	expect(forward_fp_reloads_lines(lines)).toBe(lines);
});

test("fp reload forward -- a redefined base is a new root", () => {
	const lines = [
		"add x14, x0, #64",
		"str d0, [x14, #8]",
		"add x14, x0, #128",
		"fmul d0, d1, d2",
		"ldr d3, [x14, #8]",
		"ret",
	];
	expect(forward_fp_reloads_lines(lines)).toBe(lines);
});

test("fp reload forward -- labels and calls end the straight line", () => {
	const a = ["str d0, [x0, #8]", "L.top:", "ldr d1, [x0, #8]", "ret"];
	expect(forward_fp_reloads_lines(a)).toBe(a);
	const b = ["str d0, [x0, #8]", "bl g", "ldr d1, [x0, #8]", "ret"];
	expect(forward_fp_reloads_lines(b)).toBe(b);
});

test("fp reload forward -- an ldp over the value register blocks the direct read", () => {
	const out = flat(
		forward_fp_reloads_lines(["str d0, [x0, #8]", "ldp d0, d1, [x2]", "ldr d3, [x0, #8]", "ret"]),
	);
	expect(out).not.toContain("fmov d3, d0");
	expect(out).toContain("fmov d3, d31");
});

test("fp reload forward -- no spare whose later read would see the copy", () => {
	// Every spare is read after the reload before being written.
	const spares = [...Array.from({ length: 16 }, (_, i) => 16 + i), 2, 3, 4, 5, 6, 7];
	const lines = [
		"str d0, [x0, #8]",
		"fmul d0, d1, d1",
		"ldr d9, [x0, #8]",
		...spares.map((n) => `fadd d8, d8, d${n}`),
		"ret",
	];
	expect(forward_fp_reloads_lines(lines)).toBe(lines);
});
