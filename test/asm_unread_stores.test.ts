import { describe, expect, test } from "vite-plus/test";

import {
	set_unread_stores_enabled,
	unread_stores_lines,
} from "../src/build_aarch64/asm_unread_stores";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// Stores to frame slots nothing in the function reads are dropped.
describe("asm_unread_stores", () => {
	const f = (body: string[], objects = "0:16 16:24 40:8 48:16"): string[] => [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"sub sp, sp, #64",
		`// frame_objects ${objects}`,
		"mov x29, sp",
		...body,
		"add sp, sp, #64",
		"ldp x29, x30, [sp], #16",
		"ret",
	];

	/** The function's body after the pass. */
	function run(body: string[], objects?: string): string[] {
		const out = unread_stores_lines(f(body, objects));
		expect(validate_asm(out.join("\n"))).toEqual([]);
		return out.slice(5, -3).filter((l) => l !== "");
	}

	test("a slot past an object whose address is taken still counts as unread", () => {
		expect(
			run(["add x0, x29, #16", "bl g", "strb w0, [x29, #48]", "stp x0, x1, [x29, #48]"]),
		).toEqual(["add x0, x29, #16", "bl g"]);
	});

	test("a slot read anywhere, in any width, keeps its stores", () => {
		for (const load of [
			"ldrb w2, [x29, #52]",
			"ldp x2, x3, [x29, #40]",
			"ldr q0, [x29, #48]",
			"ldr x2, [x29, #48]",
		]) {
			const body = ["L1:", load, "str x0, [x29, #48]", "cbnz x0, L1"];
			expect(run(body)).toEqual(body);
		}
	});

	const ROUND_TRIP = ["ldr d19, [x29, #48]", "L1:", "fadd d1, d1, d2", "cbnz x0, L1"];

	test("a float slot loaded only to be stored back is dropped, loads and all", () => {
		expect(run([...ROUND_TRIP, "str d19, [x29, #48]"])).toEqual(ROUND_TRIP.slice(1));
	});

	test("a float slot whose load is used keeps its stores", () => {
		for (const use of ["str d19, [x1]", "fmov x3, d19", "str d19, [x29, #40]"]) {
			const body = ["L1:", "ldr d19, [x29, #48]", use, "str d19, [x29, #48]"];
			body.push("ldr d3, [x29, #40]", "str d3, [x1]", "cbnz x0, L1");
			expect(run(body)).toEqual(body);
		}
	});

	test("two float slots that only feed each other are dropped together", () => {
		const swap = ["ldr d19, [x29, #40]", "ldr d20, [x29, #48]"];
		const back = ["str d19, [x29, #48]", "str d20, [x29, #40]"];
		expect(run(["L1:", ...swap, ...back, "cbnz x0, L1"])).toEqual(["L1:", "cbnz x0, L1"]);
		const used = ["L1:", ...swap, "str d19, [x1]", ...back, "cbnz x0, L1"];
		expect(run(used)).toEqual(used);
	});

	test("the last outgoing argument doesn't reach into the frame", () => {
		const call = ["sub sp, sp, #16", "str x9, [sp, #8]", "bl g", "add sp, sp, #16"];
		expect(run(["str x0, [x29, #48]", ...call])).toEqual(call);
		const wide = ["str x0, [x29, #48]", ...call];
		wide[2] = "str q0, [sp, #8]";
		expect(run(wide)).toEqual(wide);
	});

	test("stores into an object whose address is taken stay", () => {
		const body = ["str x1, [x29, #24]", "add x0, x29, #16", "bl g"];
		expect(run(body)).toEqual(body);
	});

	test("the bottom of the frame may hold a variadic call's arguments", () => {
		const body = ["str x0, [x29]", "bl _printf"];
		expect(run(body)).toEqual(body);
		expect(run(["str x0, [x29]", "bl _puts"])).toEqual(["bl _puts"]);
	});

	test("a long prologue before the frame setup doesn't hide the body", () => {
		const lines = f(["str x0, [x29, #48]"]);
		lines.splice(2, 0, ...Array.from({ length: 60 }, () => "mov x3, x4"));
		expect(unread_stores_lines(lines)).not.toContain("str x0, [x29, #48]");
	});

	test("the kill switch keeps every store", () => {
		const lines = f(["str x0, [x29, #48]"]);
		set_unread_stores_enabled(false);
		try {
			expect(unread_stores_lines(lines)).toBe(lines);
		} finally {
			set_unread_stores_enabled(true);
		}
	});
});
