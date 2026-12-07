import { expect, test } from "vite-plus/test";

import { copy_fold_lines } from "../src/build_aarch64/asm_copy_fold";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// A copy whose register the next instruction redefines folds into that
// instruction, and a result that is copied on at once is computed where it
// is going.

function run(lines: string[]): string[] {
	const out = copy_fold_lines(lines);
	expect(validate_asm(out.join("\n"))).toEqual([]);
	return out.filter((l) => l.trim() !== "");
}

test("copy fold -- a load through a copied base reads the source", () => {
	const out = run([
		"f:",
		"mov x0, x19",
		"ldr x0, [x0, #208]",
		"mov x1, x20",
		"ldrb w1, [x1, x2]",
		"mov x3, x19",
		"add x3, x3, #16",
		"ret",
	]);
	expect(out).toEqual([
		"f:",
		"ldr x0, [x19, #208]",
		"ldrb w1, [x20, x2]",
		"add x3, x19, #16",
		"ret",
	]);
});

test("copy fold -- a copy that is not redefined stays", () => {
	const kept = ["f:", "mov x0, x19", "ldr x1, [x0, #8]", "ret"];
	expect(copy_fold_lines(kept)).toBe(kept);
	const wb = ["f:", "mov x1, x19", "ldr x1, [x1], #8", "ret"];
	expect(copy_fold_lines(wb)).toBe(wb);
	const store = ["f:", "mov x0, x19", "str x0, [x0, #8]", "ret"];
	expect(copy_fold_lines(store)).toBe(store);
});

test("copy fold -- a result copied on at once is computed in place", () => {
	const out = run([
		"f:",
		"L1:",
		"add x0, x22, #1",
		"mov x22, x0",
		"mov x0, #0",
		"mov x23, x0",
		"ldrb w0, [x9, x22]",
		"mov x1, x0",
		"bl g",
		"cbnz x0, L1",
		"ret",
	]);
	expect(out).toEqual([
		"f:",
		"L1:",
		"add x22, x22, #1",
		"mov x23, #0",
		"ldrb w0, [x9, x22]",
		"mov x1, x0",
		"bl g",
		"cbnz x0, L1",
		"ret",
	]);
});

test("copy fold -- a result that is still read keeps its register", () => {
	const ret = ["f:", "add x0, x22, #1", "mov x22, x0", "ret"];
	expect(copy_fold_lines(ret)).toBe(ret);
	const read = ["f:", "add x2, x22, #1", "mov x22, x2", "add x0, x2, x3", "ret"];
	expect(copy_fold_lines(read)).toBe(read);
	const taken = [
		"f:",
		"add x2, x22, #1",
		"mov x22, x2",
		"cbz x22, L1",
		"mov x2, #0",
		"L1:",
		"mov x0, x2",
		"ret",
	];
	expect(copy_fold_lines(taken)).toBe(taken);
});

test("copy fold -- write-back loads and frame registers are left alone", () => {
	const wb = ["f:", "ldr x2, [x1], #8", "mov x1, x2", "mov x2, #0", "ret"];
	expect(copy_fold_lines(wb)).toBe(wb);
	const fp = ["f:", "add x2, sp, #16", "mov x29, x2", "mov x2, #0", "ret"];
	expect(copy_fold_lines(fp)).toBe(fp);
});

test("copy fold -- readers between the result and its copy move with it", () => {
	const out = run([
		"f:",
		"L1:",
		"add x0, x16, #1",
		"cmp x0, x12",
		"mov x16, x0",
		"b.lt L2",
		"mov x16, #0",
		"L2:",
		"ldr x0, [x9, x16, lsl #3]",
		"cbnz x0, L1",
		"ret",
	]);
	expect(out.slice(2, 5)).toEqual(["add x16, x16, #1", "cmp x16, x12", "b.lt L2"]);
	// A reader of the copy's old value in between keeps the pair.
	const old = ["f:", "add x0, x16, #1", "cmp x0, x16", "mov x16, x0", "mov x0, #0", "ret"];
	expect(copy_fold_lines(old)).toBe(old);
});

test("copy fold -- a value pushed and popped around untouched code stays put", () => {
	const out = run([
		"f:",
		"ldr x1, [x19, #216]",
		"str x1, [sp, #-16]!",
		"ldr x2, [x19, #8]",
		"ldr x1, [sp], #16",
		"cmp x1, x2",
		"cset x0, lt",
		"ret",
	]);
	expect(out).toEqual([
		"f:",
		"ldr x1, [x19, #216]",
		"ldr x2, [x19, #8]",
		"cmp x1, x2",
		"cset x0, lt",
		"ret",
	]);
});

test("copy fold -- a push whose register or stack is used in between stays", () => {
	for (const mid of ["add x1, x1, x2", "ldr x2, [sp, #16]", "bl g", "L1:", "cbz x2, L9"]) {
		const lines = ["f:", "str x1, [sp, #-16]!", mid, "ldr x1, [sp], #16", "L9:", "ret"];
		expect(copy_fold_lines(lines)).toBe(lines);
	}
	const other = ["f:", "str x1, [sp, #-16]!", "mov x3, #0", "ldr x2, [sp], #16", "ret"];
	expect(copy_fold_lines(other)).toBe(other);
});

test("copy fold -- an immediate add chain becomes one add", () => {
	const out = run(["f:", "add x0, x19, #8", "add x0, x0, #16", "bl g", "ret"]);
	expect(out).toEqual(["f:", "add x0, x19, #24", "bl g", "ret"]);
});

test("copy fold -- an add chain past the immediate range stays", () => {
	const asm = ["f:", "add x0, x19, #4000", "add x0, x0, #200", "bl g", "ret"];
	expect(run(asm)).toEqual(asm);
});

test("copy fold -- an add chain into another register stays", () => {
	const asm = ["f:", "add x0, x19, #8", "add x1, x0, #16", "bl g", "ret"];
	expect(run(asm)).toEqual(asm);
});

test("copy fold -- a pop straight back into a push reads the stack top", () => {
	const out = run(["f:", "ldr x0, [sp], #16", "str x0, [sp, #-16]!", "bl g", "ret"]);
	expect(out).toEqual(["f:", "ldr x0, [sp]", "bl g", "ret"]);
});

test("copy fold -- a pop and a push of different registers stay", () => {
	const asm = ["f:", "ldr x0, [sp], #16", "str x1, [sp, #-16]!", "bl g", "ret"];
	expect(run(asm)).toEqual(asm);
});

test("copy fold -- a push read straight back keeps the push alone", () => {
	const out = run([
		"f:",
		"str x0, [sp, #-16]!",
		"ldr x0, [sp]",
		"bl g",
		"ldr x0, [sp], #16",
		"ret",
	]);
	expect(out).toEqual(["f:", "str x0, [sp, #-16]!", "bl g", "ldr x0, [sp], #16", "ret"]);
});

test("copy fold -- a pushed address bump folds into its stores", () => {
	const out = run([
		"f:",
		"str x0, [sp, #-16]!",
		"add x0, x0, #8",
		"mov x9, #1",
		"str x9, [x0]",
		"str xzr, [x0, #8]",
		"strb wzr, [x0, #17]",
		"ldr x0, [sp], #16",
		"ret",
	]);
	expect(out).toEqual([
		"f:",
		"mov x9, #1",
		"str x9, [x0, #8]",
		"str xzr, [x0, #16]",
		"strb wzr, [x0, #25]",
		"ret",
	]);
});

test("copy fold -- a pushed address bump read by a load stays", () => {
	const asm = [
		"f:",
		"str x0, [sp, #-16]!",
		"add x0, x0, #8",
		"ldr x1, [x0]",
		"ldr x0, [sp], #16",
		"ret",
	];
	expect(run(asm)).toEqual(asm);
});

test("copy fold -- a pushed address bump storing its own register stays", () => {
	const asm = [
		"f:",
		"str x0, [sp, #-16]!",
		"add x0, x0, #8",
		"str x0, [x0]",
		"ldr x0, [sp], #16",
		"ret",
	];
	expect(run(asm)).toEqual(asm);
});
