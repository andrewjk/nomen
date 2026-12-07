import { expect, test } from "vite-plus/test";

import { slot_copies_lines } from "../src/build_aarch64/asm_slot_copies";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// A frame slot stored once in the entry block is reloaded from a register
// that still holds it, across labels and branches, when every path agrees.

function fn(body: string[]): string[] {
	return [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"sub sp, sp, #32",
		"mov x29, sp",
		"str x2, [x29, #16]",
		"mov x7, x2",
		...body,
		"add sp, sp, #32",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
}

function run(lines: string[]): string[] {
	const out = slot_copies_lines(lines);
	expect(validate_asm(out.join("\n"))).toEqual([]);
	return out.filter((l) => l.trim() !== "");
}

const LOOP = ["L1:", "add x9, x9, #1", "cmp x9, #10", "b.lt L1"];

test("slot copies -- a reload after a loop takes a register that still holds the slot", () => {
	const out = run(fn([...LOOP, "ldr x0, [x29, #16]", "ldr x0, [x0]"]));
	expect(out).toContain("mov x0, x2");
	expect(out).not.toContain("ldr x0, [x29, #16]");
});

test("slot copies -- a reload into a register that already holds the slot goes", () => {
	const out = run(fn([...LOOP, "ldr x7, [x29, #16]", "ldr x0, [x7]"]));
	expect(out).not.toContain("ldr x7, [x29, #16]");
	expect(out).toContain("ldr x0, [x7]");
});

test("slot copies -- a call clobbers caller-saved holders but not callee-saved ones", () => {
	const caller = fn([...LOOP, "bl g", "ldr x0, [x29, #16]"]);
	expect(run(caller)).toEqual(caller);
	const callee = fn(["mov x19, x7", ...LOOP, "bl g", "ldr x0, [x29, #16]"]);
	expect(run(callee)).toContain("mov x0, x19");
});

test("slot copies -- paths that disagree keep the reload", () => {
	const lines = fn(["cbz x9, L2", "mov x7, #0", "L2:", "ldr x0, [x29, #16]"]);
	// x2 still holds the slot on both paths; x7 only on one.
	expect(run(lines)).toContain("mov x0, x2");
	const clobbered = fn(["cbz x9, L2", "mov x2, #0", "mov x7, #0", "L2:", "ldr x0, [x29, #16]"]);
	expect(run(clobbered)).toEqual(clobbered);
});

test("slot copies -- an escaping frame or a second store keeps every reload", () => {
	const escape = fn(["add x0, x29, #8", "bl g", ...LOOP, "ldr x0, [x29, #16]"]);
	expect(run(escape)).toEqual(escape);
	const again = fn([...LOOP, "str x3, [x29, #16]", "ldr x0, [x29, #16]"]);
	expect(run(again)).toEqual(again);
	const sp_store = fn(["str x3, [sp, #16]", ...LOOP, "ldr x0, [x29, #16]"]);
	expect(run(sp_store)).toEqual(sp_store);
});

test("slot copies -- an unreachable stub does not thin the join", () => {
	const out = run(
		fn([
			"cbz x9, L2",
			...LOOP,
			"b L2",
			"Ldead:",
			"mov x2, #0",
			"b L2",
			"L2:",
			"ldr x0, [x29, #16]",
			"ldr x0, [x0]",
		]),
	);
	expect(out).toContain("mov x0, x2");
	expect(out).not.toContain("ldr x0, [x29, #16]");
});

test("slot copies -- a tail branch out of the function is an exit", () => {
	const out = run([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"sub sp, sp, #32",
		"mov x29, sp",
		"str x2, [x29, #16]",
		"mov x7, x2",
		...LOOP,
		"ldr x0, [x29, #16]",
		"add sp, sp, #32",
		"ldp x29, x30, [sp], #16",
		"b g",
		"g:",
		"ret",
	]);
	expect(out).toContain("mov x0, x2");
});
