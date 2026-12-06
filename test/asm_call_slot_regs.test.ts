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

test("an escaping frame address or no loop stays; a slot written again is a local", () => {
	// Written twice, the slot is no read-only parameter home: it moves to
	// the register as a written local, stores included.
	const rewritten = base.slice();
	rewritten.splice(12, 0, "str x0, [x29, #16]");
	const out = run(rewritten);
	expect(out.some((l) => l.includes("[x29, #16]"))).toBe(false);
	expect(out).toContain("mov x26, x2");
	expect(out).toContain("mov x26, x0");
	expect(out).toContain("mov x2, x26");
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

// Written locals: a slot whose every access is a whole `str`/`ldr` and that
// a loop keeps coming back to lives in the register outright.
const local = [
	"f:",
	"stp x29, x30, [sp, #-16]!",
	"sub sp, sp, #48",
	"mov x29, sp",
	"str xzr, [x29, #16]",
	"L1:",
	"ldr x0, [x29, #16]",
	"bl g",
	"ldr x1, [x29, #16]",
	"add x1, x1, x0",
	"str x1, [x29, #16]",
	"cmp x1, #100",
	"b.lt L1",
	"ldr x0, [x29, #16]",
	"add sp, sp, #48",
	"ldp x29, x30, [sp], #16",
	"ret",
];

test("a local a loop reads and writes across a call lives in a callee-saved register", () => {
	expect(run(local)).toEqual([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x28, [sp, #-16]!",
		"sub sp, sp, #48",
		"mov x29, sp",
		"mov x28, #0",
		"L1:",
		"mov x0, x28",
		"bl g",
		"mov x1, x28",
		"add x1, x1, x0",
		"mov x28, x1",
		"cmp x1, #100",
		"b.lt L1",
		"mov x0, x28",
		"add sp, sp, #48",
		"ldr x28, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
});

test("a local touched only outside loops, or by another width, stays in the frame", () => {
	// Straight-line accesses are often a rarely-run arm: the save and
	// restore would cost every call.
	const straight = local.filter((l) => l !== "L1:" && l !== "b.lt L1");
	expect(run(straight)).toEqual(straight);
	const narrow = local.slice();
	narrow.splice(13, 0, "ldr w2, [x29, #16]");
	expect(run(narrow)).toEqual(narrow);
	const pair = local.slice();
	pair.splice(13, 0, "ldp x2, x3, [x29, #8]");
	expect(run(pair)).toEqual(pair);
});

test("a frame reachable off sp or through x29 keeps its locals", () => {
	// sp sits at x29 here, so `[sp, #16]` IS the slot.
	const off_sp = local.slice();
	off_sp.splice(13, 0, "ldr x2, [sp, #16]");
	expect(run(off_sp)).toEqual(off_sp);
	const address = local.slice();
	address.splice(13, 0, "add x2, sp, #0", "bl g");
	expect(run(address)).toEqual(address);
	const copy = local.slice();
	copy.splice(13, 0, "mov x2, x29", "bl g");
	expect(run(copy)).toEqual(copy);
	// Below a push, sp-relative scratch is not the frame.
	const scratch = local.slice();
	scratch.splice(
		7,
		0,
		"sub sp, sp, #32",
		"str x0, [sp, #8]",
		"ldr x0, [sp, #8]",
		"add sp, sp, #32",
	);
	expect(run(scratch)).toContain("mov x28, x1");
});

test("a stack argument read off sp in the prologue pins the frame layout", () => {
	// `[sp, #16]` counts the pushes so far: a save added here would shift it.
	const stack_arg = base.slice();
	stack_arg.splice(3, 0, "ldr x20, [sp, #32]");
	expect(run(stack_arg)).toEqual(stack_arg);
	const local_arg = local.slice();
	local_arg.splice(2, 0, "ldr x9, [sp, #16]");
	expect(run(local_arg)).toEqual(local_arg);
});
