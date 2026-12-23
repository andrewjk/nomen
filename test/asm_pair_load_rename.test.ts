import { describe, expect, test } from "vite-plus/test";

import {
	pair_load_rename_lines,
	set_pair_load_rename_enabled,
} from "../src/build_aarch64/asm_pair_load_rename";

// A pair moved on right after its load is loaded where it is going.
describe("asm_pair_load_rename", () => {
	const code = (lines: string[]): string[] => pair_load_rename_lines(lines).filter((l) => l !== "");
	const LOAD = ["ldp x0, x1, [x29, #96]", "mov x2, x0", "mov x3, x1"];

	test("a string operator's right operand loads into its argument registers", () => {
		expect(code([...LOAD, "ldp x0, x1, [x29, #112]", "bl string_eq"])).toEqual([
			"ldp x2, x3, [x29, #96]",
			"ldp x0, x1, [x29, #112]",
			"bl string_eq",
		]);
		expect(code([...LOAD, "// left", "", "mov x0, x20", "mov x1, x21"])).toEqual([
			"ldp x2, x3, [x29, #96]",
			"// left",
			"mov x0, x20",
			"mov x1, x21",
		]);
	});

	test("the source registers must be overwritten at once, unread", () => {
		for (const after of [
			["bl string_eq"],
			["ldp x0, x1, [x0]"],
			["ldp x0, x1, [x1, #16]"],
			["ldp x1, x0, [x29, #112]"],
			["ldr x0, [x29, #112]", "ldr x1, [x29, #120]"],
			["mov x0, x1", "mov x1, x20"],
			["Lnext:", "ldp x0, x1, [x29, #112]"],
			["mov x0, x20"],
			[],
		]) {
			const lines = [...LOAD, ...after];
			expect(pair_load_rename_lines(lines)).toBe(lines);
		}
	});

	test("the moves must take the pair, in order, to two other registers", () => {
		for (const moves of [
			["mov x2, x1", "mov x3, x0"],
			["mov x2, x0", "mov x2, x1"],
			["mov x1, x0", "mov x3, x1"],
			["mov x2, x0", "add x3, x1, #1"],
		]) {
			const lines = ["ldp x0, x1, [x29, #96]", ...moves, "ldp x0, x1, [x29, #112]"];
			expect(pair_load_rename_lines(lines)).toBe(lines);
		}
	});

	test("the kill switch leaves the moves alone", () => {
		const lines = [...LOAD, "ldp x0, x1, [x29, #112]"];
		set_pair_load_rename_enabled(false);
		try {
			expect(pair_load_rename_lines(lines)).toBe(lines);
		} finally {
			set_pair_load_rename_enabled(true);
		}
	});
});
