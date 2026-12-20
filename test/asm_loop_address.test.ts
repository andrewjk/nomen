import { describe, expect, test } from "vite-plus/test";

import { loop_address_lines } from "../src/build_aarch64/asm_loop_address";
import { output_batch } from "./output_batch";

const loop = (...body: string[]): string[] => [
	".p2align 2",
	"f:",
	"mov x16, #1",
	"L.top:",
	...body,
	"add x16, x16, #1",
	"cmp x16, x23",
	"b.lt L.top",
	"mov x0, #0",
	"ret",
];
const run = (...body: string[]): { before: string[]; inside: string[] } => {
	const out = loop_address_lines(loop(...body)).filter((l) => l !== "");
	const top = out.indexOf("L.top:");
	return { before: out.slice(3, top), inside: out.slice(top + 1, out.indexOf("add x16, x16, #1")) };
};
const same = (...body: string[]): void =>
	expect(run(...body)).toEqual({ before: [], inside: body });

describe("loop address", () => {
	test("constants that cancel leave the base as it is", () => {
		const { before, inside } = run(
			"sub x0, x16, #1",
			"add x9, x15, #8",
			"ldr x0, [x9, x0, lsl #3]",
			"str x0, [x14]",
		);
		expect(before).toEqual([]);
		expect(inside).toContain("ldr x0, [x15, x16, lsl #3]");
	});

	test("what is left over is added once, before the loop", () => {
		const { before, inside } = run(
			"add x9, x15, #8",
			"ldr x0, [x9, x16, lsl #3]",
			"add x9, x15, #8",
			"str x0, [x9, x16, lsl #3]",
			"sub x1, x16, #1",
			"ldrb w0, [x14, x1]",
			"str x0, [x14]",
		);
		expect(before).toHaveLength(2);
		expect(before[0]).toMatch(/^add x\d+, x15, #8$/);
		expect(before[1]).toMatch(/^sub x\d+, x14, #1$/);
		expect(inside.join("\n")).not.toMatch(/(?:ldr|str) x0, \[x9,/);
	});

	test("a base or index that changes in between stays", () => {
		same("add x9, x15, #8", "ldr x0, [x9, x16, lsl #3]", "add x15, x15, #8", "str x0, [x14]");
		same("sub x1, x2, #1", "ldr x2, [x14]", "ldr x0, [x15, x1, lsl #3]", "str x0, [x14]");
		same("cbz x3, L.in", "sub x1, x16, #1", "L.in:", "ldrb w0, [x15, x1]", "str x0, [x14]");
	});

	test("a constant moves out with its movk", () => {
		const { before, inside } = run(
			"movz x0, #34464",
			"movk x0, #1, lsl #16",
			"cmp x16, x0",
			"cset x1, lt",
			"str x1, [x14]",
		);
		expect(before).toHaveLength(2);
		const reg = /^movz (x\d+),/.exec(before[0])![1];
		expect(before[1]).toBe(`movk ${reg}, #1, lsl #16`);
		expect(inside).toContain(`cmp x16, ${reg}`);
	});

	test("a constant another way out still reads stays", () => {
		// The taken branch reads the 0; the other way overwrites it.
		same("mov x13, #0", "cbnz x16, L.next", "mov x13, x16", "L.next:", "str x13, [x14]");
	});

	test("a select of 0 and 1 is a cset", () => {
		expect(
			run("mov x25, #1", "cmp x16, x24", "csel x25, xzr, x25, eq", "str x25, [x14]").inside,
		).toEqual(["cmp x16, x24", "cset x25, ne", "str x25, [x14]"]);
		const two = run("mov x25, #2", "cmp x16, x24", "csel x25, xzr, x25, eq", "str x25, [x14]");
		expect(two.inside.join("\n")).toContain("csel");
	});
});

describe("loop address output", () => {
	const batch = output_batch("asm_loop_address");

	batch.test(
		"neighbouring elements and flags",
		`
func row = (string a, string b, out int) {
	const m = a.length
	const len = m + 1
	var prev = Array<int>.with(0, len)
	var curr = Array<int>.with(0, len)
	for i of 0..len {
		prev.set(i, i)
	}
	for j of 1..b.length + 1 {
		curr.set(0, j)
		const c = b.at(j - 1)
		for i of 1..len {
			var cost = 1
			if a.at(i - 1) == c {
				cost = 0
			}
			var best = prev.at(i) + 1
			const left = curr.at(i - 1) + 1
			if left < best {
				best = left
			}
			const corner = prev.at(i - 1) + cost
			if corner < best {
				best = corner
			}
			curr.set(i, best)
		}
		const t = mv prev
		prev = mv curr
		curr = mv t
	}
	return prev.at_or(m, 0)
}
func steps = (int n, out int) {
	var int[6] seen
	var sum = 0
	for i of 0..n {
		var flag = 0
		if i % 3 == 0 {
			flag = 100000
		}
		const k = i % 6
		if k >= 0 && k < 6 {
			seen.set(k, seen.at(k) + flag + 70000)
			sum += seen.at(k) % 99991
		}
	}
	return sum
}
Console.write_line("\\{row("kitten", "sitting")} \\{row("flaw", "lawn")} \\{row("a", "bcd")}")
Console.write_line("\\{steps(0)} \\{steps(1)} \\{steps(20)}")
`,
		"loop_address_neighbours",
		"3 2 3\n0 70009 880342\n",
	);
});
