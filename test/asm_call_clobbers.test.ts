import { describe, expect, test } from "vite-plus/test";

import {
	call_clobbers_lines,
	set_call_clobbers_enabled,
} from "../src/build_aarch64/asm_call_clobbers";
import { set_tail_targets } from "../src/build_aarch64/asm_liveness";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// A value live across a call to a function that leaves scratch registers alone
// stays in one of those instead of a saved register.
describe("asm_call_clobbers", () => {
	const PUSH = "stp x29, x30, [sp, #-16]!";
	const POP = "ldp x29, x30, [sp], #16";
	const callee = (name: string, body: string[]): string[] => [
		".p2align 2",
		`${name}:`,
		...body,
		"ret",
	];
	// Exported: the pass skips a function nothing refers to.
	const caller = (call: string[]): string[] => [
		".p2align 2",
		".globl f",
		"f:",
		PUSH,
		"str x19, [sp, #-16]!",
		"mov x19, x1",
		"mov x29, sp",
		...call,
		"add x0, x0, x19",
		"ldr x19, [sp], #16",
		POP,
		"ret",
	];

	function run(lines: string[]): string[] {
		const out = call_clobbers_lines(lines).flatMap((l) => l.split("\n"));
		expect(validate_asm(out.join("\n"))).toEqual([]);
		return out.filter((l) => l !== "");
	}
	const kept = (lines: string[]): void => {
		expect(call_clobbers_lines(lines)).toBe(lines);
	};

	test("the caller's save goes when the callee leaves a register alone", () => {
		const out = run([...caller(["bl g"]), ...callee("g", ["add x9, x0, #1", "mov x0, x9"])]);
		expect(out.slice(0, 10)).toEqual([
			".p2align 2",
			".globl f",
			"f:",
			PUSH,
			"mov x29, sp",
			"mov x10, x1",
			"bl g",
			"add x0, x0, x10",
			POP,
			"ret",
		]);
	});

	test("what the callee's own callees overwrite counts", () => {
		const h = callee("h", ["mov x10, x0", "mov x11, x0", "add x0, x10, x11"]);
		const g = [".p2align 2", "g:", "mov x9, x0", "b h"];
		set_tail_targets(new Set(["h"]));
		try {
			const out = run([...caller(["bl g"]), ...g, ...h]);
			expect(out).toContain("add x0, x0, x12");
			expect(out).not.toContain("str x19, [sp, #-16]!");
		} finally {
			set_tail_targets(new Set());
		}
	});

	test("a rare call saves what callers rely on", () => {
		const g = [
			".p2align 2",
			"g:",
			"cmp x0, #64",
			"b.hi Llong",
			"ret",
			"Llong:",
			"mov x1, x0",
			PUSH,
			"mov x29, sp",
			"bl _memcmp",
			POP,
			"ret",
		];
		const out = run([...caller(["bl g"]), ...g]);
		expect(out).toContain("mov x9, x1");
		expect(out.slice(out.indexOf("mov x1, x0"))).toEqual([
			"mov x1, x0",
			"stp x29, x30, [sp, #-32]!",
			"mov x29, sp",
			"str x9, [sp, #16]",
			"bl _memcmp",
			"ldr x9, [sp, #16]",
			"ldp x29, x30, [sp], #32",
			"ret",
		]);
	});

	test("a rare call further down saves it too", () => {
		const h = [
			".p2align 2",
			"h:",
			"cbz x0, Lrare",
			"ret",
			"Lrare:",
			"mov x1, x0",
			PUSH,
			"mov x29, sp",
			"bl _puts",
			POP,
			"ret",
		];
		const g = [".p2align 2", "g:", PUSH, "mov x29, sp", "bl h", POP, "ret"];
		const out = run([...caller(["bl g"]), ...g, ...h]);
		expect(out).toContain("mov x9, x1");
		expect(out).toContain("str x9, [sp, #16]");
		expect(out).toContain("ldr x9, [sp, #16]");
	});

	test("an unknown or greedy callee keeps the save", () => {
		const all = [9, 10, 11, 12, 13, 14, 15].map((n) => `mov x${n}, x0`);
		kept(caller(["bl _puts"]));
		kept([...caller(["bl g", "bl _puts"]), ...callee("g", ["add x0, x0, #1"])]);
		kept([...caller(["bl g", "blr x0"]), ...callee("g", ["add x0, x0, #1"])]);
		kept([...caller(["bl g"]), ...callee("g", all)]);
		kept([...caller(["bl g"]), ...callee("g", ["svc #0x80"])]);
		// Recursion.
		kept(caller(["bl f"]));
		// Another object may replace a weak one.
		kept([...caller(["bl g"]), ".weak_definition g", ...callee("g", ["add x0, x0, #1"])]);
	});

	test("the kill switch keeps every save", () => {
		const lines = [...caller(["bl g"]), ...callee("g", ["add x0, x0, #1"])];
		set_call_clobbers_enabled(false);
		try {
			kept(lines);
		} finally {
			set_call_clobbers_enabled(true);
		}
	});
});
