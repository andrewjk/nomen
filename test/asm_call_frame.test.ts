import { describe, expect, test } from "vite-plus/test";

import { call_frame_lines, set_call_frame_enabled } from "../src/build_aarch64/asm_call_frame";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// A frame that only one straight run of calls needs goes around those calls.
describe("asm_call_frame", () => {
	const PUSH = ["stp x29, x30, [sp, #-16]!", "mov x29, sp"];
	const POP = "ldp x29, x30, [sp], #16";
	const f = (body: string[]): string[] => [".p2align 2", "f:", ...PUSH, ...body, POP, "ret"];
	const body = ["cmp x1, #64", "b.hi Llong", "mov x0, #1", "b Ldone", "Llong:"];

	function run(lines: string[]): string[] {
		const out = call_frame_lines(lines);
		expect(validate_asm(out.join("\n"))).toEqual([]);
		return out;
	}

	test("the frame moves to the calls and other paths return directly", () => {
		expect(
			run(f([...body, "mov x2, x1", "bl g", "add x0, x0, #1", "bl h", "cmp w0, #0", "Ldone:"])),
		).toEqual([
			".p2align 2",
			"f:",
			"cmp x1, #64",
			"b.hi Llong",
			"mov x0, #1",
			"ret",
			"Llong:",
			"mov x2, x1",
			...PUSH,
			"bl g",
			"add x0, x0, #1",
			"bl h",
			POP,
			"cmp w0, #0",
			"Ldone:",
			"ret",
		]);
	});

	test("a function that needs its frame keeps it", () => {
		for (const b of [
			// Every path calls.
			["mov x2, x1", "bl g"],
			// The frame is used outside the calls.
			[...body, "mov x2, x1", "bl g", "ldr x0, [x29, #8]", "Ldone:"],
			[...body, "mov x2, x1", "str x30, [x0]", "bl g", "Ldone:"],
			// A label or a branch between two calls.
			[...body, "mov x2, x1", "bl g", "Lmid:", "bl h", "Ldone:"],
			[...body, "mov x2, x1", "bl g", "cbz x0, Ldone", "bl h", "Ldone:"],
			// A loop around the call.
			[...body, "Lagain:", "mov x2, x1", "bl g", "cbnz x0, Lagain", "Ldone:"],
			// A jump out of the function.
			["cbz x0, Ldone", "cbz x1, elsewhere", "mov x2, x1", "bl g", "Ldone:"],
		]) {
			const lines = f(b);
			expect(call_frame_lines(lines)).toEqual(lines);
		}
	});

	test("the kill switch leaves the frame alone", () => {
		const lines = f([...body, "mov x2, x1", "bl g", "Ldone:"]);
		set_call_frame_enabled(false);
		try {
			expect(call_frame_lines(lines)).toBe(lines);
		} finally {
			set_call_frame_enabled(true);
		}
	});
});
