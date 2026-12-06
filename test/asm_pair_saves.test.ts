import { expect, test } from "vite-plus/test";

import { pair_saves_lines } from "../src/build_aarch64/asm_pair_saves";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// Two neighbouring callee-saved pushes become one `stp`, and the pops that
// undo them one `ldp`, keeping the 32 bytes the two pushes took.

function run(lines: string[]): string[] {
	const out = pair_saves_lines(lines);
	expect(validate_asm(out.join("\n"))).toEqual([]);
	return out.filter((l) => l.trim() !== "");
}

test("pair saves -- two pushes and their pops", () => {
	const out = run([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"str x20, [sp, #-16]!",
		"sub sp, sp, #16",
		"mov x29, sp",
		"mov x19, x0",
		"bl g",
		"add x0, x0, x19",
		"add sp, sp, #16",
		"ldr x20, [sp], #16",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	expect(out).toEqual([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"stp x20, x19, [sp, #-32]!",
		"sub sp, sp, #16",
		"mov x29, sp",
		"mov x19, x0",
		"bl g",
		"add x0, x0, x19",
		"add sp, sp, #16",
		"ldp x20, x19, [sp], #32",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
});

test("pair saves -- an odd one stays single, every epilogue changes", () => {
	const out = run([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"str x20, [sp, #-16]!",
		"str x21, [sp, #-16]!",
		"mov x29, sp",
		"cbz x0, L1",
		"ldr x21, [sp], #16",
		"ldr x20, [sp], #16",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
		"L1:",
		"ldr x21, [sp], #16",
		"ldr x20, [sp], #16",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	expect(out.filter((l) => l.startsWith("stp x20") || l.startsWith("str x21"))).toEqual([
		"stp x20, x19, [sp, #-32]!",
		"str x21, [sp, #-16]!",
	]);
	expect(out.filter((l) => l === "ldp x20, x19, [sp], #32").length).toBe(2);
	expect(out.filter((l) => l === "ldr x21, [sp], #16").length).toBe(2);
	expect(out.some((l) => l.startsWith("ldr x19") || l.startsWith("ldr x20"))).toBe(false);
});

test("pair saves -- a line between two pushes keeps them apart", () => {
	const lines = [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"mov x19, x0",
		"str x20, [sp, #-16]!",
		"mov x29, sp",
		"ldr x20, [sp], #16",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
	expect(pair_saves_lines(lines)).toBe(lines);
});

test("pair saves -- an epilogue that pops differently leaves the function alone", () => {
	const lines = [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"str x20, [sp, #-16]!",
		"mov x29, sp",
		"cbz x0, L1",
		"ldr x20, [sp], #16",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
		"L1:",
		"add sp, sp, #32",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
	expect(pair_saves_lines(lines)).toBe(lines);
});

test("pair saves -- an integer and a float register do not pair", () => {
	const lines = [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"str d8, [sp, #-16]!",
		"mov x29, sp",
		"ldr d8, [sp], #16",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
	expect(pair_saves_lines(lines)).toBe(lines);
});
