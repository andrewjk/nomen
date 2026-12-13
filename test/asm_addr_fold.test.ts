import { expect, test } from "vite-plus/test";

import { fold_address_arithmetic } from "../src/build_aarch64/asm_addr_fold";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// Address arithmetic folds into the access's addressing mode: a field
// address `add` feeding a load that overwrites it, and a scaled index
// `lsl` + `add` feeding a zero-offset access.

function fold(lines: string[]): string[] {
	const out = fold_address_arithmetic(lines.join("\n"));
	expect(validate_asm(out)).toEqual([]);
	return out.split("\n").filter((l) => l.trim() !== "");
}

test("a field address feeding its own load folds into the offset", () => {
	const out = fold(["f:", "add x0, x19, #40", "ldr x2, [x29, #8]", "ldr x0, [x0, #8]", "ret"]);
	expect(out).toContain("ldr x0, [x19, #48]");
	expect(out).not.toContain("add x0, x19, #40");
});

test("a field address still used after the load stays", () => {
	const lines = ["f:", "add x0, x19, #40", "ldr x1, [x0, #8]", "mov x2, x0", "ret"];
	expect(fold(lines)).toEqual(lines);
});

test("a base redefined between the add and the load blocks the fold", () => {
	const lines = ["f:", "add x0, x19, #40", "mov x19, x3", "ldr x0, [x0, #8]", "ret"];
	expect(fold(lines)).toEqual(lines);
});

test("a register copy feeding an access folds like a zero-offset add", () => {
	const out = fold([
		"f:",
		"mov x0, x19",
		"ldr x2, [x19, #16]",
		"str x2, [x0, #8]",
		"mov x0, #0",
		"ret",
	]);
	expect(out).toContain("str x2, [x19, #8]");
	expect(out).not.toContain("mov x0, x19");
});

test("a register copy still read after the access stays", () => {
	const lines = ["f:", "mov x0, x19", "str x2, [x0, #8]", "mov x1, x0", "ret"];
	expect(fold(lines)).toEqual(lines);
});

test("a frame-pointer copy is left alone", () => {
	const lines = ["f:", "mov x0, x29", "str x2, [x0, #8]", "mov x0, #0", "ret"];
	expect(fold(lines)).toEqual(lines);
});

test("a scaled index feeding a zero-offset access folds into the address", () => {
	const out = fold([
		"f:",
		"ldr x0, [x19, #48]",
		"lsl x1, x25, #3",
		"add x0, x0, x1",
		"ldr x0, [x0]",
		"mov x1, #0",
		"ret",
	]);
	expect(out).toContain("ldr x0, [x0, x25, lsl #3]");
	expect(out).not.toContain("lsl x1, x25, #3");
	expect(out).not.toContain("add x0, x0, x1");
});

test("a 4-byte access takes a shift of 2", () => {
	const out = fold(["f:", "lsl x3, x4, #2", "add x5, x6, x3", "ldr w0, [x5]", "mov x3, #0", "ret"]);
	expect(out).toContain("ldr w0, [x6, x4, lsl #2]");
});

test("a mismatched shift, a live scaled index, or an in-place lsl stays", () => {
	const mismatch = ["f:", "lsl x1, x2, #3", "add x0, x0, x1", "ldr w0, [x0]", "ret"];
	expect(fold(mismatch)).toEqual(mismatch);
	// x1 is read after: the lsl stays, but the add+load still fold.
	const live = fold([
		"f:",
		"lsl x1, x2, #3",
		"add x0, x0, x1",
		"ldr x0, [x0]",
		"add x0, x0, x1",
		"ret",
	]);
	expect(live).toContain("lsl x1, x2, #3");
	expect(live).toContain("ldr x0, [x0, x2, lsl #3]");
	const in_place = ["f:", "lsl x1, x1, #3", "add x0, x0, x1", "ldr x0, [x0]", "ret"];
	expect(fold(in_place)).toEqual(in_place);
});

test("an access into another register folds when the address dies", () => {
	const out = fold([
		"f:",
		"add x0, x5, #16",
		"mov x1, x20",
		"ldr x8, [x0, #8]",
		"mov x0, #0",
		"ret",
	]);
	expect(out).toContain("ldr x8, [x5, #24]");
	expect(out).not.toContain("add x0, x5, #16");
	const st = fold(["f:", "add x0, x19, #40", "str x2, [x0, #8]", "mov x0, #0", "ret"]);
	expect(st).toContain("str x2, [x19, #48]");
	const live = ["f:", "add x0, x5, #16", "ldr x8, [x0, #8]", "ldr x9, [x0, #16]", "ret"];
	expect(fold(live)).toEqual(live);
});

test("an address the next instruction overwrites unread is dropped", () => {
	const out = fold(["f:", "add x0, x29, #16", "ldr x0, [x29, #16]", "ret"]);
	expect(out).toEqual(["f:", "ldr x0, [x29, #16]", "ret"]);
	const reads = ["f:", "add x0, x29, #16", "ldr x0, [x0]", "ret"];
	expect(fold(reads)).toEqual(reads);
	const label = ["f:", "add x0, x29, #16", "L1:", "ldr x0, [x29, #16]", "ret"];
	expect(fold(label)).toEqual(label);
	const wb = ["f:", "add x0, x29, #16", "ldr x0, [x1], #8", "ret"];
	// Write-back forms are left alone (conservative).
	expect(fold(wb)).toEqual(wb);
});
