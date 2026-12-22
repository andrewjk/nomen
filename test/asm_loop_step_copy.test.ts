import { describe, expect, test } from "vite-plus/test";

import { loop_step_copy_lines } from "../src/build_aarch64/asm_loop_step_copy";
import { output_batch } from "./output_batch";

const loop = (skip: string, step: string[], back: string, below = ["L.end:"]): string[] => [
	"mov x23, #2",
	"L.top:",
	"ldrb w0, [x26, x23]",
	skip,
	"add x8, x8, #1",
	"Lnext:",
	...step,
	back,
	...below,
	"ret",
];
const step = ["add x23, x23, #1", "cmp x23, x25"];

describe("loop step copy", () => {
	test("a skip lands on a copy of the step that falls into the header", () => {
		const out = loop_step_copy_lines(loop("cbnz x0, Lnext", step, "b.lt L.top"));
		expect(out).toEqual([
			"mov x23, #2",
			"b L.top",
			"Lstep_0:",
			...step,
			"b.ge L.end",
			"L.top:",
			"ldrb w0, [x26, x23]",
			"cbnz x0, Lstep_0",
			"add x8, x8, #1",
			"Lnext:",
			...step,
			"b.lt L.top",
			"L.end:",
			"ret",
		]);
	});

	test("any closing branch is inverted, and the way out gets a label", () => {
		const closing = (back: string): string[] =>
			loop_step_copy_lines(loop("b.eq Lnext", ["sub x23, x23, #1"], back, []));
		expect(closing("cbnz x23, L.top")).toContain("cbz x23, Lstep_end_0");
		expect(closing("tbz x23, #63, L.top")).toContain("tbnz x23, #63, Lstep_end_0");
		const out = closing("cbnz x23, L.top");
		expect(out.indexOf("Lstep_end_0:")).toBe(out.indexOf("cbnz x23, L.top") + 1);
	});

	test("loops that gain nothing stay as they are", () => {
		const same = (lines: string[]): void => expect(loop_step_copy_lines(lines)).toBe(lines);
		// Only a bounds check skips.
		same(loop("b.hs Lnext", step, "b.lt L.top"));
		// Nothing skips.
		same(loop("nop", step, "b.lt L.top"));
		// The step is long, or stores.
		same(loop("cbnz x0, Lnext", [...step, ...step, "mov x1, x2"], "b.lt L.top"));
		same(loop("cbnz x0, Lnext", ["str x23, [x9]", ...step], "b.lt L.top"));
		// The step is the header: there is no skip to move.
		same(["L.top:", ...step, "b.lt L.top", "ret"]);
	});

	const batch = output_batch("asm_loop_step_copy");
	batch.test(
		"loops that skip, branch both ways, nest and leave early",
		`
func sieve = (int n, out int) {
	if n < 0 {
		return 0
	}
	var flags = Array.with(0 as uint8, n)
	var count = 0
	var i = 2
	while i < n; i += 1 {
		if i >= 0 && i < flags.length && flags.at(i) == 0 {
			count += 1
			var j = i * 2
			while j < n; j += i {
				if j >= 0 && j < flags.length {
					flags.set(j, 1)
				}
			}
		}
	}
	return count
}
func arms = (int n, out int) {
	var a = 0
	for i of 0..n {
		switch {
			case i % 3 == 0 {
				a += i
			}
			case i % 5 == 0 {
				a -= 1
			}
		}
	}
	return a
}
func pairs = (int n, out int) {
	var hits = 0
	for i of 0..n {
		for j of 0..i {
			if (i + j) % 7 != 0 {
				continue
			}
			if i * j > 900 {
				break
			}
			hits += 1
		}
	}
	return hits
}
func countdown = (int n, out int) {
	var i = n
	var odd = 0
	while i > 0; i -= 1 {
		if i & 1 == 1 {
			odd += i
		}
	}
	return odd
}
Console.write_line("\\{sieve(10000)} \\{sieve(3)} \\{sieve(2)} \\{sieve(0)}")
Console.write_line("\\{arms(100)} \\{arms(1)} \\{arms(0)}")
Console.write_line("\\{pairs(60)} \\{countdown(99)} \\{countdown(0)}")
`,
		"loop_step_copy_values",
		"1229 1 0 0\n1670 0 0\n152 2500 0\n",
	);
});
