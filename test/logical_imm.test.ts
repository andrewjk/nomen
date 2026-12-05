import { expect, test } from "vite-plus/test";

import {
	fold_logical_immediates,
	is_logical_imm64,
	logical_imm_enabled,
	set_logical_imm_enabled,
} from "../src/build_aarch64/asm_logical_imm";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// Logical-immediate fold: a staged literal feeding and/orr/eor becomes the
// immediate form when it is an encodable bitmask; the staging mov goes when
// its register is dead.

function fold(lines: string[]): string[] {
	const out = fold_logical_immediates(lines.join("\n"));
	expect(validate_asm(out)).toEqual([]);
	return out.split("\n").filter((l) => l.trim() !== "");
}

test("bitmask immediate encodability", () => {
	for (const v of [
		1n,
		0xffn,
		0x80000000n,
		0xffffffffn,
		0x5555555555555555n,
		0x00ff00ff00ff00ffn,
		0xfffffffffffffffen,
		-2n,
		0x8000000000000000n,
	]) {
		expect(is_logical_imm64(v)).toBe(true);
	}
	for (const v of [0n, -1n, 0xffffffffffffffffn, 5n, 0x12345678n, 0x80000001n + 2n]) {
		expect(is_logical_imm64(v)).toBe(false);
	}
});

test("a staged mask folds into the op and the dead staging load goes", () => {
	expect(fold(["f:", "ldr x2, =2147483648", "orr x0, x0, x2", "mov x2, x0", "ret"])).toEqual([
		"f:",
		"orr x0, x0, #2147483648",
		"mov x2, x0",
		"ret",
	]);
	expect(fold(["f:", "mov x3, #255", "and x0, x3, x1", "ret"])).toEqual([
		"f:",
		"and x0, x1, #255",
		"ret",
	]);
});

test("a live staging register keeps its mov; unencodable values are left alone", () => {
	expect(fold(["f:", "mov x2, #255", "eor x0, x0, x2", "add x0, x0, x2", "ret"])).toEqual([
		"f:",
		"mov x2, #255",
		"eor x0, x0, #255",
		"add x0, x0, x2",
		"ret",
	]);
	const src = ["f:", "mov x2, #5", "orr x0, x0, x2", "ret"];
	expect(fold(src)).toEqual(src);
	const saved = logical_imm_enabled();
	set_logical_imm_enabled(false);
	try {
		const text = "f:\nmov x2, #255\nand x0, x0, x2\nret";
		expect(fold_logical_immediates(text)).toBe(text);
	} finally {
		set_logical_imm_enabled(saved);
	}
});

test("a staged small literal folds into add/sub/cmp", () => {
	const out = fold([
		"f:",
		"mov x2, #1",
		"sub x0, x23, x2",
		"mov x2, #0",
		"cmp x0, x2",
		"b.eq .Ldone",
		"mov x3, #-8",
		"add x0, x0, x3",
		"mov x0, #5",
		"add x0, x1, x0",
		".Ldone:",
		"ret",
	]);
	expect(out).toContain("sub x0, x23, #1");
	expect(out).toContain("cmp x0, #0");
	expect(out).toContain("sub x0, x0, #8");
	expect(out).toContain("add x0, x1, #5");
	expect(out).not.toContain("mov x2, #1");
	expect(out).not.toContain("mov x0, #5");
});

test("out-of-range, negative-cmp and first-operand sub literals stay", () => {
	const lines = [
		"f:",
		"mov x2, #5000",
		"add x0, x1, x2",
		"mov x2, #-1",
		"cmp x0, x2",
		"mov x2, #3",
		"sub x0, x2, x1",
		"ret",
	];
	expect(fold(lines)).toEqual(lines);
});
