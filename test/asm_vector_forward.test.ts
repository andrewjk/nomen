import { afterEach, expect, test } from "vite-plus/test";

import {
	set_vector_forward_enabled,
	vector_forward_lines,
} from "../src/build_aarch64/asm_vector_forward";

afterEach(() => set_vector_forward_enabled(true));

const run = (lines: string[]): string[] => vector_forward_lines(lines);

test("a reload of a stored frame cell becomes a register move", () => {
	const lines = [
		"add x11, x29, #16",
		"str q3, [x11, #16]",
		"fadd v4.2d, v4.2d, v4.2d",
		"add x12, x29, #32",
		"ldr q5, [x12, #0]",
		"str q5, [x29, #64]",
	];
	const out = run(lines);
	expect(out).toContain("mov v5.16b, v3.16b");
	expect(out).not.toContain("ldr q5, [x12, #0]");
});

test("a store the next store overwrites is deleted", () => {
	const lines = [
		"add x11, x29, #16",
		"str q3, [x11, #0]",
		"ldr q6, [x11, #0]",
		"fadd v7.2d, v6.2d, v6.2d",
		"str q7, [x11, #0]",
		"b .Lout",
	];
	const out = run(lines);
	expect(out).toEqual([
		"add x11, x29, #16",
		"mov v6.16b, v3.16b",
		"fadd v7.2d, v6.2d, v6.2d",
		"str q7, [x11, #0]",
		"b .Lout",
	]);
});

test("a register-offset load keeps the stores it may read", () => {
	const lines = [
		"add x11, x29, #16",
		"str q3, [x11, #0]",
		"ldr q6, [x11, x10, lsl #4]",
		"str q7, [x11, #0]",
	];
	expect(run(lines)).toBe(lines);
});

test("a store through a pointer that may reach the frame forgets frame cells", () => {
	// x2 holds a frame address, but the label (something jumps to it) drops
	// what the pass knew about x2's base, so the store's key is unknown.
	const lines = [
		"add x2, x29, #64",
		"L1:",
		"add x11, x29, #16",
		"str q3, [x11, #0]",
		"str q4, [x2, #0]",
		"ldr q5, [x11, #0]",
		"b L1",
	];
	expect(run(lines)).toBe(lines);
});

test("a store through a pointer that can't reach the frame keeps frame cells", () => {
	// x9 is loaded from memory and x2 is passed in: neither can hold this
	// frame's address, since none escapes.
	for (const [load, ptr] of [
		["ldr x9, [x29, #0]", "x9"],
		["", "x2"],
	]) {
		const lines = [
			...(load ? [load] : []),
			"str q3, [x29, #16]",
			`str q4, [${ptr}, #0]`,
			"ldr q5, [x29, #16]",
		];
		expect(run(lines)).toContain("mov v5.16b, v3.16b");
	}
});

test("an escaped frame address makes pointers alias the frame again", () => {
	for (const leak of ["str x10, [x2]", "fmov d1, x10"]) {
		const lines = [
			"add x10, x29, #8",
			leak,
			"str q3, [x29, #16]",
			"str q4, [x2, #0]",
			"ldr q5, [x29, #16]",
		];
		expect(run(lines)).toBe(lines);
	}
	// A frame address passed to a call escapes too (the call itself also
	// ends the straight line, so the store and load come after it).
	const call = [
		"add x0, x29, #8",
		"bl _g",
		"str q3, [x29, #16]",
		"str q4, [x2, #0]",
		"ldr q5, [x29, #16]",
	];
	expect(run(call)).toBe(call);
});

test("a frame cell below the escaped object stays private", () => {
	// Only the object at 64 (and its length word at 56) escapes.
	const lines = [
		"add x10, x29, #64",
		"str x10, [x2]",
		"str q3, [x29, #16]",
		"str q4, [x2, #0]",
		"ldr q5, [x29, #16]",
	];
	expect(run(lines)).toContain("mov v5.16b, v3.16b");
});

test("overlapping stores to the same base forget the cell", () => {
	const lines = ["str q3, [x29, #16]", "str d4, [x29, #24]", "ldr q5, [x29, #16]"];
	expect(run(lines)).toBe(lines);
});

test("a disjoint store to the same base keeps the cell", () => {
	const lines = ["str q3, [x29, #16]", "str d4, [x29, #32]", "ldr q5, [x29, #16]"];
	expect(run(lines)).toContain("mov v5.16b, v3.16b");
});

test("labels something jumps to, and calls, end the straight line", () => {
	for (const stop of ["L1:", "bl _f"]) {
		const lines = ["str q3, [x29, #16]", stop, "ldr q5, [x29, #16]", "b L1"];
		expect(run(lines)).toBe(lines);
	}
});

test("a label nothing names is only fallen into", () => {
	const lines = ["str q3, [x29, #16]", "L1:", "ldr q5, [x29, #16]"];
	expect(run(lines)).toContain("mov v5.16b, v3.16b");
});

test("a conditional branch keeps forwarding but not dead stores", () => {
	const lines = ["str q3, [x29, #16]", "cbz x0, L1", "ldr q5, [x29, #16]", "str q6, [x29, #16]"];
	const out = run(lines);
	expect(out).toContain("str q3, [x29, #16]");
	expect(out).toContain("mov v5.16b, v3.16b");
});

test("a base loaded from a slot names the same pointer until the slot changes", () => {
	const lines = [
		"ldr x11, [x29, #24]",
		"str q3, [x11, #0]",
		"ldr x12, [x29, #24]",
		"ldr q5, [x12, #0]",
	];
	expect(run(lines)).toContain("mov v5.16b, v3.16b");
	const changed = [
		"ldr x11, [x29, #24]",
		"str q3, [x11, #0]",
		"str x4, [x29, #24]",
		"ldr x12, [x29, #24]",
		"ldr q5, [x12, #0]",
	];
	expect(run(changed)).toBe(changed);
});

test("an overwritten source is copied into a register the function never names", () => {
	const lines = [
		".p2align 2",
		"f:",
		"mov x9, x0",
		"str q3, [x29, #16]",
		"fadd v3.2d, v4.2d, v4.2d",
		"ldr q5, [x29, #16]",
		"ret",
	];
	const out = run(lines);
	const spare = out.find((l) => /^mov v(\d+)\.16b, v3\.16b$/.test(l));
	expect(spare).toBeDefined();
	const n = /^mov v(\d+)/.exec(spare!)![1];
	expect(Number(n)).toBeGreaterThanOrEqual(16);
	// The copy sits right after the store, before v3 is overwritten.
	expect(out.indexOf(spare!)).toBe(out.indexOf("str q3, [x29, #16]") + 1);
	expect(out).toContain(`mov v5.16b, v${n}.16b`);
});

test("no spare register when the function names them all", () => {
	const names = Array.from({ length: 16 }, (_, k) => `fmov d${16 + k}, d0`);
	const lines = [
		".p2align 2",
		"f:",
		...names,
		"str q3, [x29, #16]",
		"fadd v3.2d, v4.2d, v4.2d",
		"ldr q5, [x29, #16]",
		"ret",
	];
	expect(run(lines)).toBe(lines);
});

test("kill switch", () => {
	set_vector_forward_enabled(false);
	const lines = ["str q3, [x29, #16]", "ldr q5, [x29, #16]"];
	expect(run(lines)).toBe(lines);
});
