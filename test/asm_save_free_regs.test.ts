import { describe, expect, test } from "vite-plus/test";

import {
	save_free_regs_lines,
	set_save_free_regs_enabled,
} from "../src/build_aarch64/asm_save_free_regs";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// A callee-saved register no call crosses becomes a scratch one, and its save
// and restore go.
describe("asm_save_free_regs", () => {
	function run(lines: string[]): string[] {
		const out = save_free_regs_lines(lines).join("\n");
		expect(validate_asm(out)).toEqual([]);
		return out.split("\n").filter((l) => l.trim() !== "");
	}

	const f = (body: string[], frame = 32): string[] => [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"mov x19, x0",
		"str x23, [sp, #-16]!",
		`sub sp, sp, #${frame}`,
		"mov x29, sp",
		...body,
		`add sp, sp, #${frame}`,
		"ldr x23, [sp], #16",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	];

	test("values that end before the call need no saved register", () => {
		expect(run(f(["mov x23, x1", "add x0, x19, x23", "bl g"]))).toEqual([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"sub sp, sp, #32",
			"mov x29, sp",
			"mov x9, x0",
			"mov x10, x1",
			"add x0, x9, x10",
			"bl g",
			"add sp, sp, #32",
			"ldp x29, x30, [sp], #16",
			"ret",
		]);
	});

	test("a value read after a call keeps its register", () => {
		const out = run(f(["mov x23, x1", "add x0, x19, #1", "bl g", "add x0, x0, x23"]));
		expect(out).toContain("str x23, [sp, #-16]!");
		expect(out).toContain("ldr x23, [sp], #16");
		expect(out).toContain("add x0, x0, x23");
		expect(out).toContain("add x0, x9, #1");
		expect(out.some((l) => l.includes("x19"))).toBe(false);
	});

	test("a value a loop carries around a call keeps its register", () => {
		const loop = f(["mov x23, #0", "L1:", "add x23, x23, #1", "bl g", "cbnz x0, L1"]);
		expect(run(loop)).toContain("add x23, x23, #1");
	});

	test("a scratch register in use is shared only when the two never overlap", () => {
		const all = ["x9", "x10", "x11", "x12", "x13", "x14", "x15"];
		const live = f([
			...all.map((r, k) => `mov ${r}, #${k}`),
			"mov x23, x1",
			"add x0, x23, #1",
			...all.map((r) => `add x0, x0, ${r}`),
			"bl g",
		]);
		expect(run(live)).toContain("mov x23, x1");
		const apart = f([
			...all.map((r, k) => `mov ${r}, #${k}`),
			...all.map((r) => `add x0, x0, ${r}`),
			"mov x23, x1",
			"add x0, x23, #1",
			"bl g",
		]);
		expect(run(apart).some((l) => l.includes("x23"))).toBe(false);
	});

	test("incoming stack arguments, or an epilogue that differs, leave the function alone", () => {
		const args = f(["ldr x23, [x29, #96]", "add x0, x19, x23", "bl g"]);
		expect(run(args)).toEqual(args);
		const uneven = f([
			"cbz x1, L1",
			"ldp x29, x30, [sp], #16",
			"ret",
			"L1:",
			"mov x23, x19",
			"bl g",
		]);
		expect(run(uneven)).toEqual(uneven);
	});

	test("half a saved pair crossing a call keeps both", () => {
		const pair = (body: string[]): string[] => [
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"stp x19, x20, [sp, #-16]!",
			"mov x19, x0",
			"mov x20, x1",
			"sub sp, sp, #32",
			"mov x29, sp",
			...body,
			"add sp, sp, #32",
			"ldp x19, x20, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
		];
		const crosses = pair(["add x0, x19, #1", "bl g", "add x0, x0, x20"]);
		expect(run(crosses)).toEqual(crosses);
		const free = run(pair(["add x0, x19, x20", "bl g"]));
		expect(free.some((l) => /x19|x20/.test(l))).toBe(false);
	});

	test("the kill switch keeps every save", () => {
		const lines = f(["mov x23, x1", "add x0, x19, x23", "bl g"]);
		set_save_free_regs_enabled(false);
		try {
			expect(save_free_regs_lines(lines)).toBe(lines);
		} finally {
			set_save_free_regs_enabled(true);
		}
	});
});
