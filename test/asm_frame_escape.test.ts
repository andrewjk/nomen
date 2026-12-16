import { expect, test } from "vite-plus/test";

import { frame_escapes } from "../src/build_aarch64/asm_frame_escape";

const facts = (lines: string[]) => frame_escapes(lines, 0, lines.length);
const holds = (lines: string[], line: number, reg: number): number =>
	facts(lines).before[line]![reg];

test("a frame address used only as a memory base never escapes", () => {
	const f = facts(["add x11, x29, #16", "ldr q0, [x11, #0]", "str q0, [x11, #16]", "ret"]);
	expect(f.escape_from).toBe(Infinity);
});

test("the prologue and epilogue keep the frame private", () => {
	const f = facts([
		"stp x29, x30, [sp, #-16]!",
		"sub sp, sp, #64",
		"mov x29, sp",
		"str x0, [x29, #8]",
		"add sp, sp, #64",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	expect(f.escape_from).toBe(Infinity);
});

test("storing a frame address escapes the frame from its object down by 8", () => {
	expect(facts(["add x10, x29, #40", "str x10, [x2]", "ret"]).escape_from).toBe(32);
	expect(facts(["add x10, x29, #40", "stp x1, x10, [x2]", "ret"]).escape_from).toBe(32);
});

test("an argument register at a call escapes", () => {
	expect(facts(["add x0, x29, #40", "bl _g", "ret"]).escape_from).toBe(32);
	expect(facts(["add x9, x29, #40", "blr x9", "ret"]).escape_from).toBe(32);
});

test("leaving the function is no escape: the frame dies there", () => {
	expect(facts(["add x3, x29, #40", "b _g"]).escape_from).toBe(Infinity);
	expect(facts(["add x0, x29, #40", "ret"]).escape_from).toBe(Infinity);
});

test("a callee-saved register survives a call without escaping", () => {
	const lines = ["add x19, x29, #40", "bl _g", "ldr q0, [x19]", "mov x0, #0", "ret"];
	expect(facts(lines).escape_from).toBe(Infinity);
	expect(holds(lines, 2, 19)).toBe(40);
});

test("a call clobbers the caller-saved registers", () => {
	const lines = ["add x9, x29, #40", "bl _g", "mov x0, #0", "ret"];
	expect(holds(lines, 2, 9)).toBe(Infinity);
});

test("derived addresses carry the lowest offset", () => {
	const lines = ["add x9, x29, #40", "add x10, x9, x1, lsl #3", "mov x11, x10", "ret"];
	expect(holds(lines, 3, 11)).toBe(40);
});

test("a pointer loaded from memory holds no frame address", () => {
	const lines = ["add x9, x29, #40", "ldr x9, [x9]", "mov x0, #0", "ret"];
	expect(holds(lines, 2, 9)).toBe(Infinity);
});

test("taint flows around a loop's back edge", () => {
	const lines = [
		"mov x9, #0",
		"L1:",
		"ldr q0, [x9]",
		"add x9, x29, #40",
		"cbnz x1, L1",
		"mov x0, #0",
		"ret",
	];
	// At the load, x9 may hold the frame address from the previous trip.
	expect(holds(lines, 2, 9)).toBe(40);
});

test("moving a frame address into a vector register escapes", () => {
	expect(facts(["add x9, x29, #40", "fmov d0, x9", "ret"]).escape_from).toBe(32);
});

test("x29 or sp as a value, or an unparsed line, escapes everything", () => {
	expect(facts(["str x29, [x2]", "ret"]).escape_from).toBe(-Infinity);
	expect(facts(["mov x9, sp", "str x9, [x2]", "ret"]).escape_from).toBe(-Infinity);
	expect(facts(["not an instruction ???", "ret"]).escape_from).toBe(-Infinity);
});
