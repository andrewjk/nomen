import { expect, test } from "vite-plus/test";

import { rewrite_slot_pushes_lines } from "../src/build_aarch64/asm_slot_push";

function run(asm: string[]): string[] {
	return rewrite_slot_pushes_lines(asm).filter((l) => l !== "");
}

const PROLOGUE = ["f:", "stp x29, x30, [sp, #-16]!", "sub sp, sp, #64", "mov x29, sp"];

test("a pushed slot reload pops as a reload of the slot", () => {
	const out = run([
		...PROLOGUE,
		"ldr x0, [x29, #16]",
		"str x0, [sp, #-16]!",
		"mov x0, #32",
		"bl _malloc",
		"mov x2, x0",
		"ldr x0, [sp], #16",
		"str x2, [x0, #8]",
	]);
	expect(out).not.toContain("str x0, [sp, #-16]!");
	expect(out).toContain("ldr x0, [x29, #16]");
	expect(out.slice(-2)).toEqual(["ldr x0, [x29, #16]", "str x2, [x0, #8]"]);
});

test("nested push/pop pairs stay balanced", () => {
	const out = run([
		...PROLOGUE,
		"ldr x0, [x29, #16]",
		"str x0, [sp, #-16]!",
		"str x1, [sp, #-16]!",
		"bl g",
		"ldr x1, [sp], #16",
		"ldr x3, [sp], #16",
	]);
	expect(out).toContain("str x1, [sp, #-16]!");
	expect(out).toContain("ldr x1, [sp], #16");
	expect(out[out.length - 1]).toBe("ldr x3, [x29, #16]");
});

test("a store to the slot keeps the push", () => {
	const asm = [
		...PROLOGUE,
		"ldr x0, [x29, #16]",
		"str x0, [sp, #-16]!",
		"str xzr, [x29, #16]",
		"ldr x0, [sp], #16",
	];
	expect(run(asm)).toEqual(asm);
});

test("a branch or label in the region keeps the push", () => {
	const branchy = [
		...PROLOGUE,
		"ldr x0, [x29, #16]",
		"str x0, [sp, #-16]!",
		"cbz x1, L1",
		"ldr x0, [sp], #16",
	];
	expect(run(branchy)).toEqual(branchy);
	const labelled = [
		...PROLOGUE,
		"ldr x0, [x29, #16]",
		"str x0, [sp, #-16]!",
		"L1:",
		"ldr x0, [sp], #16",
	];
	expect(run(labelled)).toEqual(labelled);
});

test("a taken frame address at or below the slot keeps the push", () => {
	const asm = [
		...PROLOGUE,
		"add x1, x29, #8",
		"ldr x0, [x29, #16]",
		"str x0, [sp, #-16]!",
		"bl g",
		"ldr x0, [sp], #16",
	];
	expect(run(asm)).toEqual(asm);
});

test("an sp-relative read of the pushed value keeps the push", () => {
	const asm = [
		...PROLOGUE,
		"ldr x0, [x29, #16]",
		"str x0, [sp, #-16]!",
		"ldr x2, [sp]",
		"ldr x0, [sp], #16",
	];
	expect(run(asm)).toEqual(asm);
});

test("a nested push's top-of-stack read does not block the rewrite", () => {
	const out = run([
		...PROLOGUE,
		"ldr x0, [x29, #16]",
		"str x0, [sp, #-16]!",
		"bl g",
		"str x0, [sp, #-16]!",
		"ldr x1, [sp]",
		"ldr x2, [sp], #16",
		"ldr x0, [sp], #16",
	]);
	expect(out[out.length - 1]).toBe("ldr x0, [x29, #16]");
	expect(out).toContain("ldr x1, [sp]");
});

test("an adjacent pair push and pop of the same registers goes", () => {
	const out = run([...PROLOGUE, "stp x0, x1, [sp, #-16]!", "ldp x0, x1, [sp], #16", "bl g"]);
	expect(out).toEqual([...PROLOGUE, "bl g"]);
});

test("a frame pair load narrows when its second register dies unread", () => {
	const out = run([...PROLOGUE, "ldp x0, x1, [x29, #0]", "add x0, x0, x10", "mov x1, #2", "bl g"]);
	expect(out).toContain("ldr x0, [x29, #0]");
	expect(out).not.toContain("ldp x0, x1, [x29, #0]");
});

test("a frame pair load whose second register is read stays", () => {
	const asm = [...PROLOGUE, "ldp x0, x1, [x29, #0]", "add x0, x0, x1", "bl g"];
	expect(run(asm)).toEqual(asm);
});
