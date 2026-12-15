import { expect, test } from "vite-plus/test";

import { forward_zero_stores_lines } from "../src/build_aarch64/asm_zero_forward";

const ZERO = ["fmov d9, #0.0", "dup v9.2d, v9.d[0]"];

test("zero forward -- a reload of a zeroed buffer cell becomes a zero dup", () => {
	const lines = [
		"ldr x11, [x19, #8]",
		...ZERO,
		"str q9, [x11, #0]",
		"str q9, [x11, #16]",
		"mov x0, #0",
		"ldr x12, [x19, #8]",
		"ldr q20, [x12, #0]",
		"ldr q21, [x12, #16]",
		"ldr q22, [x12, #32]",
	];
	expect(forward_zero_stores_lines(lines)).toEqual([
		...lines.slice(0, 7),
		"dup v20.2d, xzr",
		"dup v21.2d, xzr",
		"ldr q22, [x12, #32]",
	]);
});

test("zero forward -- a non-zero store in between keeps the load", () => {
	const lines = [...ZERO, "str q9, [x11, #0]", "str x3, [x4]", "ldr q20, [x11, #0]"];
	expect(forward_zero_stores_lines(lines)).toBe(lines);
});

test("zero forward -- a changed base pointer source keeps the load", () => {
	const lines = [
		"ldr x11, [x19, #8]",
		...ZERO,
		"str q9, [x11, #0]",
		"mov x19, x2",
		"ldr x12, [x19, #8]",
		"ldr q20, [x12, #0]",
	];
	expect(forward_zero_stores_lines(lines)).toBe(lines);
});

test("zero forward -- a label ends the straight line", () => {
	const lines = [...ZERO, "str q9, [x11, #0]", "L.top:", "ldr q20, [x11, #0]"];
	expect(forward_zero_stores_lines(lines)).toBe(lines);
});

test("zero forward -- a register overwritten after zeroing stores a non-zero", () => {
	const lines = [...ZERO, "fadd v9.2d, v1.2d, v2.2d", "str q9, [x11, #0]", "ldr q20, [x11, #0]"];
	expect(forward_zero_stores_lines(lines)).toBe(lines);
});
