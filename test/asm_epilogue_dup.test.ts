import { expect, test } from "vite-plus/test";

import { duplicate_epilogues_lines } from "../src/build_aarch64/asm_epilogue_dup";

const flat = (lines: string[]): string[] =>
	lines.flatMap((l) => l.split("\n")).filter((l) => l.trim() !== "");

const FIB = [
	"fibonacci:",
	"stp x29, x30, [sp, #-16]!",
	"stp x24, x23, [sp, #-32]!",
	"mov x29, sp",
	"cmp x0, #2",
	"b.hs Lend_55",
	"add x0, x0, x23",
	"b L.return_0",
	"Lend_55:",
	"sub x0, x23, #1",
	"bl fibonacci",
	"L.return_0:",
	"ldp x24, x23, [sp], #32",
	"ldp x29, x30, [sp], #16",
	"ret",
];

test("epilogue dup -- a jump to the return takes a copy of the epilogue", () => {
	const out = flat(duplicate_epilogues_lines(FIB));
	const i = out.indexOf("add x0, x0, x23");
	expect(out.slice(i + 1, i + 4)).toEqual([
		"ldp x24, x23, [sp], #32",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	expect(out).toContain("L.return_0:");
});

test("epilogue dup -- a label whose code does more than restore is left alone", () => {
	const lines = ["b L.out", "L.out:", "mov x0, #1", "ldp x29, x30, [sp], #16", "ret"];
	expect(duplicate_epilogues_lines(lines)).toBe(lines);
});

test("epilogue dup -- a label defined twice is ambiguous", () => {
	const lines = [
		"b L.r",
		"L.r:",
		"ldp x29, x30, [sp], #16",
		"ret",
		"L.r:",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
	expect(duplicate_epilogues_lines(lines)).toBe(lines);
});

test("epilogue dup -- conditional branches keep their target", () => {
	const lines = ["b.eq L.r", "L.r:", "ldp x29, x30, [sp], #16", "ret"];
	expect(duplicate_epilogues_lines(lines)).toBe(lines);
});
