import { expect, test } from "vite-plus/test";

import { fold_constant_indexes_lines } from "../src/build_aarch64/asm_const_index";

/** Wrap body lines in a minimal function the CFG analysis accepts. */
function fn(body: string[]): string[] {
	return [
		".p2align 2",
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		...body,
		"ldp x29, x30, [sp], #16",
		"ret",
	];
}

function run(body: string[]): string[] {
	return fold_constant_indexes_lines(fn(body)).filter((l) => l.trim() !== "");
}

test("a constant index folds into the immediate form and its mov dies", () => {
	const out = run(["mov x1, #2", "ldr x0, [x9, x1, lsl #3]", "mov x1, x0"]);
	expect(out).toContain("ldr x0, [x9, #16]");
	expect(out).not.toContain("mov x1, #2");
});

test("a frame base folds to x29 and its add dies", () => {
	const out = run([
		"mov x1, #1",
		"add x9, x29, #192",
		"ldr x0, [x9, x1, lsl #3]",
		"str x0, [x29, #16]",
		"mov x9, #0",
		"mov x1, #0",
	]);
	expect(out).toContain("ldr x0, [x29, #200]");
	expect(out).not.toContain("add x9, x29, #192");
	expect(out).not.toContain("mov x1, #1");
});

test("the mov stays when the index register is read later", () => {
	const out = run(["mov x1, #2", "ldr x0, [x9, x1, lsl #3]", "add x0, x0, x1"]);
	expect(out).toContain("ldr x0, [x9, #16]");
	expect(out).toContain("mov x1, #2");
});

test("an intervening write of the index register blocks the fold", () => {
	const out = run(["mov x1, #2", "add x1, x1, x3", "ldr x0, [x9, x1, lsl #3]"]);
	expect(out).toContain("ldr x0, [x9, x1, lsl #3]");
});

test("a load into the index register's w view blocks later folds", () => {
	const out = run(["mov x1, #2", "ldr w1, [x5]", "ldr x0, [x9, x1, lsl #3]"]);
	expect(out).toContain("ldr x0, [x9, x1, lsl #3]");
});

test("a label ends the constant's run", () => {
	const out = run(["mov x1, #2", "L1:", "ldr x0, [x9, x1, lsl #3]", "cbnz x0, L1"]);
	expect(out).toContain("ldr x0, [x9, x1, lsl #3]");
});

test("a call ends the constant's run", () => {
	const out = run(["mov x1, #2", "bl g", "ldr x0, [x9, x1, lsl #3]"]);
	expect(out).toContain("ldr x0, [x9, x1, lsl #3]");
});

test("an unscaled offset that is not size-aligned does not fold", () => {
	const out = run(["mov x1, #3", "ldr x0, [x9, x1]"]);
	expect(out).toContain("ldr x0, [x9, x1]");
});

test("an offset past the scaled encoding does not fold", () => {
	const out = run(["mov x1, #4096", "ldr x0, [x9, x1, lsl #3]"]);
	expect(out).toContain("ldr x0, [x9, x1, lsl #3]");
});

test("byte and halfword accesses scale by their own size", () => {
	const out = run(["mov x1, #5", "strb w2, [x9, x1]", "ldrh w3, [x9, x1, lsl #1]", "mov x1, x0"]);
	expect(out).toContain("strb w2, [x9, #5]");
	expect(out).toContain("ldrh w3, [x9, #10]");
});

test("a constant-index address add folds into its memory users", () => {
	const out = run(["mov x1, #3", "add x2, x9, x1, lsl #4", "ldr d0, [x2, #8]", "str d0, [x0]"]);
	expect(out).toContain("ldr d0, [x9, #56]");
	expect(out.some((l) => l.includes("add x2"))).toBe(false);
});

test("an address add read as a value stays, as an immediate add", () => {
	const out = run(["mov x1, #3", "add x2, x9, x1, lsl #4", "ldr d0, [x2, #8]", "str x2, [x0]"]);
	expect(out).toContain("add x2, x9, #48");
	expect(out).toContain("ldr d0, [x9, #56]");
});

test("a folded offset no load form reaches keeps the add's base", () => {
	const out = run(["mov x1, #40", "add x2, x9, x1, lsl #3", "ldr d0, [x2, #4]", "str d0, [x0]"]);
	expect(out).toContain("add x2, x9, #320");
	expect(out).toContain("ldr d0, [x2, #4]");
});
