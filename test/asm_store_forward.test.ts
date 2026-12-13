import { expect, test } from "vite-plus/test";

import { forward_stores_to_loads_lines } from "../src/build_aarch64/asm_store_forward";
import build_and_check_output from "./build_and_check_output";

function run(lines: string[]): string[] {
	return forward_stores_to_loads_lines(lines).filter((l) => l.trim() !== "");
}

test("a reload into the stored register is deleted", () => {
	const out = run(["str x0, [x9, x12, lsl #3]", "add x1, x1, #1", "ldr x0, [x9, x12, lsl #3]"]);
	expect(out).toEqual(["str x0, [x9, x12, lsl #3]", "add x1, x1, #1"]);
});

test("a reload into another register becomes a move", () => {
	const out = run(["str x3, [x29, #16]", "ldr x5, [x29, #16]"]);
	expect(out).toEqual(["str x3, [x29, #16]", "mov x5, x3"]);
});

test("w, byte and half reloads keep their zero extension", () => {
	expect(run(["str w3, [x29, #16]", "ldr w5, [x29, #16]"])).toContain("mov w5, w3");
	expect(run(["strb w3, [x9, #1]", "ldrb w5, [x9, #1]"])).toContain("and w5, w3, #0xff");
	expect(run(["strh w3, [x9, #2]", "ldrh w3, [x9, #2]"])).toContain("and w3, w3, #0xffff");
	// Same-register w reload: deleting it would skip the upper-half zeroing.
	const same = ["str w3, [x29, #16]", "ldr w3, [x29, #16]"];
	expect(run(same)).toEqual(same);
});

test("sign-extending reloads of a sub-word store become sxtw/sxth/sxtb", () => {
	expect(run(["str w0, [x29, #96]", "ldrsw x2, [x29, #96]"])).toEqual([
		"str w0, [x29, #96]",
		"sxtw x2, w0",
	]);
	// Into the stored register too: the extension is the whole effect.
	expect(run(["str w3, [x29, #16]", "ldrsw x3, [x29, #16]"])).toContain("sxtw x3, w3");
	expect(run(["strh w3, [x9, #2]", "ldrsh w5, [x9, #2]"])).toContain("sxth w5, w3");
	expect(run(["strh w3, [x9, #2]", "ldrsh x5, [x9, #2]"])).toContain("sxth x5, w3");
	expect(run(["strb w3, [x9, #1]", "ldrsb w5, [x9, #1]"])).toContain("sxtb w5, w3");
	expect(run(["strb w3, [x29, #8]", "ldrsb x3, [x29, #8]"])).toContain("sxtb x3, w3");
});

test("sign-extending reloads that do not match the store are left alone", () => {
	for (const lines of [
		// Width mismatches: the load reads other bytes than the store wrote.
		["str x3, [x29, #16]", "ldrsw x5, [x29, #16]"],
		["strh w3, [x29, #16]", "ldrsw x5, [x29, #16]"],
		["str w3, [x29, #16]", "ldrsh x5, [x29, #16]"],
		["strb w3, [x29, #16]", "ldrsh w5, [x29, #16]"],
		// A float store is not a GPR value.
		["str s3, [x29, #16]", "ldrsw x5, [x29, #16]"],
		// Another address.
		["str w3, [x29, #16]", "ldrsw x5, [x29, #20]"],
		// The stored register changed in between.
		["str w3, [x29, #16]", "add w3, w3, #1", "ldrsw x5, [x29, #16]"],
		// An overlapping store in between.
		["str w3, [x29, #16]", "strb w4, [x29, #17]", "ldrsw x5, [x29, #16]"],
	]) {
		expect(run(lines)).toEqual(lines);
	}
});

test("float reloads become fmov", () => {
	expect(run(["str d1, [x29, #8]", "ldr d4, [x29, #8]"])).toContain("fmov d4, d1");
	expect(run(["str d1, [x29, #8]", "ldr d1, [x29, #8]"])).toEqual(["str d1, [x29, #8]"]);
});

test("a width mismatch is left alone", () => {
	const lines = ["str x3, [x29, #16]", "ldr w5, [x29, #16]"];
	expect(run(lines)).toEqual(lines);
});

test("an intervening store ends the scan", () => {
	const lines = ["str x3, [x29, #16]", "str x4, [x10]", "ldr x5, [x29, #16]"];
	expect(run(lines)).toEqual(lines);
});

test("a write to the stored register ends the scan", () => {
	const lines = ["str x3, [x29, #16]", "add x3, x3, #1", "ldr x5, [x29, #16]"];
	expect(run(lines)).toEqual(lines);
});

test("a write to an address register ends the scan", () => {
	const lines = ["str x3, [x9, x12, lsl #3]", "add x12, x12, #1", "ldr x5, [x9, x12, lsl #3]"];
	expect(run(lines)).toEqual(lines);
	const wb = ["str x3, [x9, #8]", "ldr x6, [x9], #16", "ldr x5, [x9, #8]"];
	expect(run(wb)).toEqual(wb);
});

test("labels, calls and unconditional branches end the scan", () => {
	for (const mid of ["L1:", "bl _f", "b L2", "ret"]) {
		const lines = ["str x3, [x29, #16]", mid, "ldr x5, [x29, #16]"];
		expect(run(lines)).toEqual(lines);
	}
});

test("a forwarded move that clobbers the stored register ends later forwarding", () => {
	const out = run(["str x3, [x29, #16]", "ldr x3, [x29, #24]", "ldr x5, [x29, #16]"]);
	expect(out).toContain("ldr x5, [x29, #16]");
});

test("other plain loads between store and reload are fine", () => {
	const out = run(["str x3, [x29, #16]", "ldr x6, [x29, #24]", "ldr x5, [x29, #16]"]);
	expect(out).toContain("mov x5, x3");
});

test("a frame-slot reload sees past stores to other frame slots", () => {
	// Argument staging: the slot-176 value is stored, another slot is
	// written, then 176 is reloaded for the call. Disjoint frame slots
	// cannot alias, so the reload still forwards.
	const out = run([
		"str x19, [x29, #176]",
		"str x0, [x29, #160]",
		"stp x0, x1, [x29, #192]",
		"ldr x4, [x29, #176]",
	]);
	expect(out).toContain("mov x4, x19");
	expect(out).not.toContain("ldr x4, [x29, #176]");
});

test("an overlapping frame store or a non-frame store still blocks forwarding", () => {
	for (const mid of ["stp x0, x1, [x29, #168]", "str w0, [x29, #180]", "str x0, [x9]"]) {
		const lines = ["str x19, [x29, #176]", mid, "ldr x4, [x29, #176]"];
		expect(run(lines)).toEqual(lines);
	}
});

test("the scan goes down a conditional branch's fall-through", () => {
	const lines = [
		"f:",
		"str x0, [x29, #136]",
		"cmp x0, #9",
		"b.ls L1",
		"ldr x1, [x29, #136]",
		"cmp x1, #46",
		"beq L1",
		"ldr x1, [x29, #136]",
		"cbz x2, L1",
		"ldr x3, [x29, #136]",
		"L1:",
		"ldr x4, [x29, #136]",
		"ret",
	];
	const out = run(lines);
	expect(out).toEqual([
		"f:",
		"str x0, [x29, #136]",
		"cmp x0, #9",
		"b.ls L1",
		"mov x1, x0",
		"cmp x1, #46",
		"beq L1",
		"mov x1, x0",
		"cbz x2, L1",
		"mov x3, x0",
		"L1:",
		"ldr x4, [x29, #136]",
		"ret",
	]);
});

test("a load seeds later loads of the same address", () => {
	const out = run([
		"ldr x2, [x19, #192]",
		"cmp x23, x2",
		"b.ge L1",
		"ldr x3, [x19, #192]",
		"ldr x2, [x19, #192]",
		"L1:",
		"ldr x4, [x19, #192]",
	]);
	expect(out).toEqual([
		"ldr x2, [x19, #192]",
		"cmp x23, x2",
		"b.ge L1",
		"mov x3, x2",
		"L1:",
		"ldr x4, [x19, #192]",
	]);
});

test("a store, a call or a changed base ends a load's reach", () => {
	for (const mid of ["str x5, [x9, #8]", "bl _f", "add x19, x19, #8", "mov x2, #0"]) {
		const lines = ["ldr x2, [x19, #192]", mid, "ldr x3, [x19, #192]"];
		expect(run(lines)).toEqual(lines);
	}
	const own = ["ldr x0, [x0, #8]", "ldr x1, [x0, #8]"];
	expect(run(own)).toEqual(own);
	const frame = ["ldr x2, [x29, #16]", "str x5, [x29, #24]", "ldr x3, [x29, #16]"];
	expect(run(frame)).toEqual(["ldr x2, [x29, #16]", "str x5, [x29, #24]", "mov x3, x2"]);
});

test("a stored constant still forwards after its register is reused", () => {
	const out = run([
		"mov x9, #1",
		"str x9, [x29, #40]",
		"ldr x9, [sp], #16",
		"str x0, [sp, #-16]!",
		"ldr x9, [x29, #40]",
	]);
	expect(out.at(-1)).toBe("mov x9, #1");
	// A later store to the slot is the value a reload sees.
	const again = run([
		"mov x9, #1",
		"str x9, [x29, #40]",
		"mov x9, #2",
		"str x9, [x29, #40]",
		"ldr x3, [x29, #40]",
	]);
	expect(again.at(-1)).toBe("mov x3, x9");
	// A push through another base than sp may write the slot.
	const other = [
		"mov x9, #1",
		"str x9, [x29, #40]",
		"ldr x9, [sp], #16",
		"str x0, [x10, #-16]!",
		"ldr x9, [x29, #40]",
	];
	expect(run(other)).toEqual(other);
});

test("sub-word temps round-trip the same on both backends", async () => {
	const source = `
// int32/int16/int8 arguments staged through frame temps and read back
// sign-extended: negative values must survive the forwarding.
func sums = (int32 seed, out string) {
	if seed == 0 {
		return "zero"
	}
	var int32[8] a
	var int16[8] h
	var int8[8] b
	for i of 0..8 {
		for j of 0..20 {
			a.set(i, a.at(i) - seed + (j as int32) % seed)
			h.set(i, h.at(i) - 3)
			b.set(i, b.at(i) - 1)
		}
		a.set(i, a.at(i) * -1000)
	}
	var int32 low = a.at(0)
	for i of 0..8 {
		if a.at(i) < low {
			low = a.at(i)
		}
	}
	return "\\{a.at(0)} \\{a.at(7)} \\{low} \\{h.at(3)} \\{b.at(5)}"
}

Console.write_line("\\{sums(7)} \\{sums(-3)} \\{sums(0)}")
`;
	await build_and_check_output(
		source,
		"asm_store_forward_subword",
		"83000 83000 83000 -60 -20 -79000 -79000 -79000 -60 -20 zero\n",
	);
});
