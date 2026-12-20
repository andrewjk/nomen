import { expect, test } from "vite-plus/test";

import { eliminate_redundant_widen_masks } from "../src/build_aarch64/asm_opt.ts";
import { output_batch } from "./output_batch.ts";

const batch = output_batch("widen_mask");

const pass = (...lines: string[]): string[] =>
	eliminate_redundant_widen_masks(lines.join("\n")).split("\n");

test("a mask that keeps every loaded bit is dropped", () => {
	expect(pass("ldrb w1, [x0]", "and x1, x1, #255")).toEqual(["ldrb w1, [x0]"]);
	expect(pass("ldrb w1, [x0]", "and x1, x1, #65535")).toEqual(["ldrb w1, [x0]"]);
});

test("a mask that clears loaded bits stays", () => {
	for (const load of ["ldrh w1, [x0]", "ldr w1, [x0]"]) {
		expect(pass(load, "and x1, x1, #255")).toEqual([load, "and x1, x1, #255"]);
	}
});

test("a load pair overwrites both registers", () => {
	const lines = ["ldrb w1, [x0]", "ldp x2, x1, [sp]", "and x1, x1, #255"];
	expect(pass(...lines)).toEqual(lines);
});

batch.test(
	"a narrowing cast of a wider variable",
	`import System

func f = (int x, out int) {
	var v = ((1 as uint32) + (65535 as uint32)) as uint32
	var w = (((114 as uint8) << 4) ^ ((114 as uint8) >> 4)) as uint8
	return (switch { case (v as uint8) < w -> 2 case _ -> x }) & 65537
}
pub func main = () {
	Console.write("\\{f(1)} \\{f(65539)}\\n")
}
`,
	"widen_mask_narrowing_cast",
	"0 0\n",
	{ raw: true, js: true },
);
