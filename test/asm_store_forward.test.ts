import { expect, test } from "vite-plus/test";

import { forward_stores_to_loads_lines } from "../src/build_aarch64/asm_store_forward";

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

test("labels, calls and branches end the scan", () => {
	for (const mid of ["L1:", "bl _f", "b.eq L2", "cbz x7, L2", "ret"]) {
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
