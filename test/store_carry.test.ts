import { expect, test } from "vite-plus/test";

import { store_carry_lines } from "../src/build_aarch64/asm_store_carry";
import { output_batch } from "./output_batch";

// A value stored and read back soon after stays in a register
// (asm_store_carry.ts), unless something between could change either one.

const batch = output_batch("store_carry");

const carry = (between: string[], after: string[] = []): string[] =>
	store_carry_lines(["f:", "str x0, [x22]", ...between, "ldr x0, [x22]", ...after, "ret"]);
const loads = (lines: string[]): number => lines.filter((l) => l === "ldr x0, [x22]").length;

test("a reload reads a copy of the stored register", () => {
	expect(carry(["asr x0, x0, #16"])).toEqual([
		"f:",
		"str x0, [x22]",
		"mov x9, x0",
		"asr x0, x0, #16",
		"mov x0, x9",
		"ret",
	]);
	// Still in its own register: no copy.
	expect(carry(["add x1, x0, #1"])).toEqual(["f:", "str x0, [x22]", "add x1, x0, #1", "ret"]);
});

test("a register in use is not the copy", () => {
	expect(carry(["asr x0, x0, #16"], ["add x0, x0, x9"])).toContain("mov x10, x0");
	expect(carry(["mov x9, #3", "asr x0, x0, x9"])).toContain("mov x10, x0");
	// Read where a branch out of the run goes.
	const out = store_carry_lines([
		"f:",
		"str x0, [x22]",
		"asr x0, x0, #16",
		"cbz x0, L1",
		"ldr x0, [x22]",
		"ret",
		"L1:",
		"mov x0, x9",
		"ret",
	]);
	expect(out).toContain("mov x10, x0");
});

test("the load stays past a store, a call, a label or a new base", () => {
	expect(loads(carry(["asr x0, x0, #16", "str x1, [x22, #8]"]))).toBe(0);
	for (const between of [
		["str x1, [x22, #4]"],
		["str x1, [x3]"],
		["strb w1, [x22, #8]"],
		["str q0, [x22, #16]"],
		["stp x1, x2, [x22, #8]"],
		["str x1, [sp, #-16]!"],
		["bl g"],
		["L1:"],
		["add x22, x22, #8"],
		["ldr x1, [x22], #8"],
	]) {
		expect(loads(carry(["asr x0, x0, #16", ...between])), between[0]).toBe(1);
	}
});

batch.test(
	"values stepped through a ref, and two refs side by side",
	`
func next = (ref int seed, int below: below > 0, out int) {
	seed = (seed * 1103515245 + 12345) % 2147483648
	return (seed / 65536) % below
}

func roll = (ref int seed, out int) {
	const a = next(ref seed, 100)
	const b = next(ref seed, 10)
	if b == 3 {
		return a
	}
	return a * 10 + next(ref seed, 7)
}

func pair = (ref int a, ref int b, out int) {
	a += 3
	b = b * 2 + a
	a += b
	b -= 1
	return a * 1000 + b
}

var seed = 7
var total = 0
for _ of 0..500 {
	total += roll(ref seed)
}
var x = 1
var y = 2
const first = pair(ref x, ref y)
const second = pair(ref x, ref y)
Console.write_line("\\{seed} \\{total} \\{first} \\{second} \\{x} \\{y}")
`,
	"store_carry_refs",
	"360784964 225567 12007 44028 44 28\n",
);
