import { describe, expect, test } from "vite-plus/test";

import {
	push_scratch_lines,
	set_push_scratch_enabled,
} from "../src/build_aarch64/asm_push_scratch";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// A push that only frees a register for a few lines uses a scratch one.
describe("asm_push_scratch", () => {
	const f = (body: string[]): string[] => [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		...body,
		"ldp x29, x30, [sp], #16",
		"ret",
	];

	/** The function's body after the pass. */
	function run(body: string[]): string[] {
		const out = push_scratch_lines(f(body)).filter((l) => l !== "");
		expect(validate_asm(out.join("\n"))).toEqual([]);
		return out.slice(3, -2);
	}

	test("a borrowed register is renamed, and the push and pop go", () => {
		expect(
			run([
				"stp x20, x21, [sp, #-16]!",
				"ldr x20, [x0, #24]",
				"add x20, x20, x1, lsl #4",
				"ldr w20, [x20]",
				"mov w0, w20",
				"ldp x20, x21, [sp], #16",
			]),
		).toEqual(["ldr x9, [x0, #24]", "add x9, x9, x1, lsl #4", "ldr w9, [x9]", "mov w0, w9"]);
	});

	test("a value read before it is overwritten, or popped elsewhere, is copied", () => {
		expect(
			run(["str x0, [sp, #-16]!", "add x0, x0, #1", "mul x2, x0, x0", "ldr x0, [sp], #16"]),
		).toEqual(["mov x9, x0", "add x0, x0, #1", "mul x2, x0, x0", "mov x0, x9"]);
		expect(run(["stp x0, x1, [sp, #-16]!", "mov x0, #5", "ldp x1, x2, [sp], #16"])).toEqual([
			"mov x9, x0",
			"mov x0, #5",
			"mov x2, x1",
			"mov x1, x9",
		]);
	});

	test("the scratch register is one nobody uses there or afterwards", () => {
		expect(
			run([
				"mov x9, x1",
				"str x20, [sp, #-16]!",
				"mov x20, #3",
				"add x10, x20, #1",
				"mov x0, x10",
				"ldr x20, [sp], #16",
				"add x0, x0, x9",
			]),
		).toContain("mov x11, #3");
	});

	test("calls, branches, labels and other uses of sp keep the push", () => {
		for (const mid of ["bl g", "cbz x1, L1", "L1:", "ldr x2, [sp, #8]", "svc #0"]) {
			const body = ["str x0, [sp, #-16]!", "mov x0, #1", mid, "ldr x0, [sp], #16"];
			const lines = f(mid.startsWith("cbz") ? [...body, "L1:"] : body);
			expect(push_scratch_lines(lines)).toBe(lines);
		}
	});

	test("an outer push follows once the inner one is gone", () => {
		const out = run([
			"str x20, [sp, #-16]!",
			"mov x20, x0",
			"str x21, [sp, #-16]!",
			"mov x21, x1",
			"add x0, x21, x20",
			"ldr x21, [sp], #16",
			"ldr x20, [sp], #16",
		]);
		expect(out.some((l) => l.includes("sp"))).toBe(false);
		expect(out).toHaveLength(3);
	});

	test("the kill switch keeps the push", () => {
		const lines = f(["str x20, [sp, #-16]!", "mov x20, #3", "ldr x20, [sp], #16"]);
		set_push_scratch_enabled(false);
		try {
			expect(push_scratch_lines(lines)).toBe(lines);
		} finally {
			set_push_scratch_enabled(true);
		}
	});
});
