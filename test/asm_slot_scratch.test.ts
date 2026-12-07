import { afterEach, expect, test } from "vite-plus/test";

import {
	keep_slots_in_scratch,
	set_slot_scratch_enabled,
} from "../src/build_aarch64/asm_slot_scratch";
import { validate_asm } from "../src/build_aarch64/lift_asm";

/**
 * Frame slots in scratch registers over call-free live ranges: a whole-word
 * slot whose live range holds no call rides a caller-saved register that
 * is dead and unwritten across that range.
 */

afterEach(() => set_slot_scratch_enabled(true));

function run(asm: string[]): string[] {
	const out = keep_slots_in_scratch(asm.join("\n"));
	expect(validate_asm(out)).toEqual([]);
	return out.split("\n").filter((l) => l.trim() !== "");
}

const PROLOGUE = [
	".p2align 2",
	"f:",
	"stp x29, x30, [sp, #-16]!",
	"sub sp, sp, #32",
	"mov x29, sp",
];
const EPILOGUE = ["add sp, sp, #32", "ldp x29, x30, [sp], #16", "ret"];

test("a slot reloaded before the next call rides a scratch register", () => {
	const out = run([
		...PROLOGUE,
		"bl g",
		"str x0, [x29, #8]",
		"add x1, x0, #1",
		"ldr x2, [x29, #8]",
		"add x0, x1, x2",
		"bl g",
		...EPILOGUE,
	]);
	expect(out.join("\n")).not.toContain("[x29, #8]");
	expect(out).toContain("mov x9, x0");
	expect(out).toContain("mov x2, x9");
});

test("a slot live across a call stays in the frame", () => {
	const lines = [
		...PROLOGUE,
		"str x0, [x29, #8]",
		"bl g",
		"ldr x0, [x29, #8]",
		"bl g",
		...EPILOGUE,
	];
	expect(run(lines)).toContain("str x0, [x29, #8]");
});

test("the register is dead across the range: a live x9 picks x10", () => {
	const out = run([
		...PROLOGUE,
		"mov x9, #5",
		"str x0, [x29, #8]",
		"add x1, x9, #1",
		"ldr x2, [x29, #8]",
		"add x0, x1, x2",
		"add x0, x0, x9",
		...EPILOGUE,
	]);
	expect(out).toContain("mov x10, x0");
	expect(out).toContain("mov x2, x10");
});

test("a register written on the range is not chosen", () => {
	const out = run([
		...PROLOGUE,
		"str x0, [x29, #8]",
		"mov x9, #5",
		"add x1, x9, #1",
		"ldr x2, [x29, #8]",
		"add x0, x1, x2",
		...EPILOGUE,
	]);
	expect(out).toContain("mov x10, x0");
});

test("a slot read before any store on some path stays", () => {
	// The loop's first iteration reads the slot's entry contents.
	const lines = [
		...PROLOGUE,
		".L1:",
		"ldr x1, [x29, #8]",
		"add x1, x1, #1",
		"str x1, [x29, #8]",
		"subs x0, x0, #1",
		"b.ne .L1",
		...EPILOGUE,
	];
	expect(run(lines)).toContain("ldr x1, [x29, #8]");
});

test("a loop-carried slot stored before the loop rides a register", () => {
	const out = run([
		...PROLOGUE,
		"str xzr, [x29, #8]",
		".L1:",
		"ldr x1, [x29, #8]",
		"add x1, x1, #1",
		"str x1, [x29, #8]",
		"subs x0, x0, #1",
		"b.ne .L1",
		"ldr x0, [x29, #8]",
		...EPILOGUE,
	]);
	expect(out.join("\n")).not.toContain("[x29, #8]");
	expect(out).toContain("mov x9, #0");
	expect(out).toContain("mov x1, x9");
	expect(out).toContain("mov x9, x1");
	expect(out).toContain("mov x0, x9");
});

test("a store nothing reads is deleted", () => {
	const out = run([
		...PROLOGUE,
		"str x0, [x29, #8]",
		"ldr x1, [x29, #8]",
		"str x1, [x29, #8]",
		"mov x0, x1",
		...EPILOGUE,
	]);
	expect(out.join("\n")).not.toContain("[x29, #8]");
	expect(out.filter((l) => l.startsWith("mov x9"))).toEqual(["mov x9, x0"]);
});

test("an escaping frame address keeps every slot", () => {
	const lines = [
		...PROLOGUE,
		"str x0, [x29, #8]",
		"add x0, x29, #8",
		"bl g",
		"ldr x0, [x29, #8]",
		...EPILOGUE,
	];
	expect(run(lines)).toContain("str x0, [x29, #8]");
});

test("kill-switch leaves the slots alone", () => {
	set_slot_scratch_enabled(false);
	const lines = [
		...PROLOGUE,
		"str x0, [x29, #8]",
		"ldr x2, [x29, #8]",
		"add x0, x2, #1",
		...EPILOGUE,
	];
	expect(run(lines)).toContain("str x0, [x29, #8]");
});
