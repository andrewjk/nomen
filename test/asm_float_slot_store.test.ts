import { expect, test } from "vite-plus/test";

import {
	float_slot_store_lines,
	set_float_slot_store_enabled,
} from "../src/build_aarch64/asm_float_slot_store";
import { output_batch } from "./output_batch";

const SPILL = "str d0, [x29, #40]";
const RELOAD = "ldr x0, [x29, #40]";
const STORE = "str x0, [x29, #16]";

test("float slot store -- stores the float register itself", () => {
	expect(float_slot_store_lines([SPILL, RELOAD, STORE])).toEqual([
		SPILL,
		RELOAD,
		"str d0, [x29, #16]",
	]);
	expect(float_slot_store_lines([SPILL, RELOAD, "str x0, [x9, x12, lsl #3]"])[2]).toEqual(
		"str d0, [x9, x12, lsl #3]",
	);
	// A store to other frame bytes in between leaves the slot alone.
	expect(float_slot_store_lines([SPILL, "str x3, [x29, #48]", RELOAD, STORE])[3]).toEqual(
		"str d0, [x29, #16]",
	);
});

test("float slot store -- keeps the store when either register or the slot changed", () => {
	for (const between of [
		[SPILL, "fmov d0, d1", RELOAD],
		[SPILL, RELOAD, "fadd d0, d0, d1"],
		[SPILL, RELOAD, "mov x0, #1"],
		[SPILL, RELOAD, "ldp x3, x0, [x1]"],
		[SPILL, "str x3, [x29, #40]", RELOAD],
		[SPILL, "stp x3, x4, [x29, #32]", RELOAD],
		[SPILL, "str x3, [x9]", RELOAD],
		[SPILL, "L1:", RELOAD],
		[SPILL, RELOAD, "bl _f"],
		// The slot is forgotten first, the register rewritten after.
		[SPILL, RELOAD, "str x3, [x9]", "mov x0, #1"],
	]) {
		const input = [...between, STORE];
		expect(float_slot_store_lines(input)).toBe(input);
	}
});

test("float slot store -- off leaves the lines alone", () => {
	const input = [SPILL, RELOAD, STORE];
	set_float_slot_store_enabled(false);
	expect(float_slot_store_lines(input)).toBe(input);
	set_float_slot_store_enabled(true);
});

const batch = output_batch("asm_float_slot_store");

batch.test(
	"float slot store -- floats copied between containers keep their values",
	`
func total = (float[4] a, out float) {
	var sum = 0.0
	for i of 0 .. 4 {
		sum = sum * 10.0 + a.at(i) * a.at(i)
	}
	return sum
}

var float[4] a = [0.0, 0.0, 0.0, 0.0]
var buffer = Buffer<float>()
buffer.alloc(8)
for i of 0 .. 8 {
	if i < buffer.cap {
		buffer.set(i, (i as float) + 0.5)
	}
}
for start of 0 .. 3 {
	for i of 0 .. 4 {
		const from = start + i
		if from >= 0 && from < buffer.cap {
			a.set(i, buffer.load(from))
		}
	}
	Console.write("\\{total(a)}\\n")
}
`,
	"float_slot_store_containers",
	"549.75\n3017.75\n7707.75\n",
);
