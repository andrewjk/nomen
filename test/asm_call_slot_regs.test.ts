import { expect, test } from "vite-plus/test";

import { keep_call_slots_in_registers } from "../src/build_aarch64/asm_call_slot_regs";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// Read-only prologue slots of a function that calls move to a callee-saved
// register the function never names, saved and restored around the frame.

function run(lines: string[], validate = true): string[] {
	const out = keep_call_slots_in_registers(lines.join("\n"));
	if (validate) expect(validate_asm(out)).toEqual([]);
	return out.split("\n").filter((l) => l.trim() !== "");
}

const base = [
	"f:",
	"stp x29, x30, [sp, #-16]!",
	"str x19, [sp, #-16]!",
	"sub sp, sp, #32",
	"mov x29, sp",
	"str x0, [x29, #0]",
	"str x1, [x29, #8]",
	"str x2, [x29, #16]",
	"L1:",
	"ldp x0, x1, [x29, #0]",
	"ldr x2, [x29, #16]",
	"bl g",
	"ldr x2, [x29, #16]",
	"ldp x3, x4, [x29, #0]",
	"cbnz x0, L1",
	"add sp, sp, #32",
	"ldr x19, [sp], #16",
	"ldp x29, x30, [sp], #16",
	"ret",
];

test("slots read across a call in a loop move to callee-saved registers", () => {
	const out = run(base);
	expect(out.slice(0, 5)).toEqual([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x28, [sp, #-16]!",
		"str x27, [sp, #-16]!",
		"str x26, [sp, #-16]!",
	]);
	expect(out).toContain("mov x28, x0");
	expect(out).toContain("mov x26, x2");
	expect(out).not.toContain("ldp x0, x1, [x29, #0]");
	expect(out).toContain("mov x3, x28");
	expect(out).toContain("mov x4, x27");
	expect(out).not.toContain("ldr x2, [x29, #16]");
	expect(out).toContain("mov x2, x26");
	// The stores stay; restores sit before the frame pop, in reverse.
	expect(out).toContain("str x0, [x29, #0]");
	expect(out.slice(-6)).toEqual([
		"ldr x19, [sp], #16",
		"ldr x26, [sp], #16",
		"ldr x27, [sp], #16",
		"ldr x28, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
});

test("a slot written again, an escaping frame address, or no loop stays", () => {
	const rewritten = base.slice();
	rewritten.splice(12, 0, "str x0, [x29, #16]");
	expect(run(rewritten).some((l) => l === "mov x2, x26" || l === "mov x2, x28")).toBe(false);
	const escape = base.slice();
	escape.splice(11, 0, "add x3, x29, #16");
	expect(run(escape)).toEqual(escape);
	const no_loop = base.filter((l) => l !== "L1:" && l !== "cbnz x0, L1");
	expect(run(no_loop)).toEqual(no_loop);
});

test("a leaf, a tail branch out, or incoming stack arguments stay", () => {
	const leaf = base.map((l) => (l === "bl g" ? "add x0, x0, #1" : l));
	expect(run(leaf)).toEqual(leaf);
	const tail = base.map((l) => (l === "cbnz x0, L1" ? "cbnz x0, other" : l));
	expect(run(tail, false)).toEqual(tail);
	const stack_arg = base.slice();
	stack_arg.splice(11, 0, "ldr x5, [x29, #48]");
	expect(run(stack_arg)).toEqual(stack_arg);
});

test("an address the next instruction overwrites does not count as an escape", () => {
	const dead = base.slice();
	dead.splice(10, 0, "add x2, x29, #16");
	expect(run(dead)).toContain("mov x2, x26");
});
