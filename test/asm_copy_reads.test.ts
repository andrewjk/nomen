import { describe, expect, test } from "vite-plus/test";

import { copy_fold_lines } from "../src/build_aarch64/asm_copy_fold";
import { output_batch } from "./output_batch";

const batch = output_batch("asm_copy_reads");

const fold = (lines: string[]): string[] => copy_fold_lines(lines).filter((l) => l !== "");
/** What the pass must leave alone. */
const stays = (lines: string[]): void => expect(copy_fold_lines(lines)).toBe(lines);

describe("a copy whose original is read again", () => {
	test("reads the copy, up to where the original is redefined", () => {
		expect(
			fold(["and x0, x1, x0", "ldr x11, [x12]", "mov x9, x0", "ldr w0, [x11, x0, lsl #2]", "ret"]),
		).toEqual(["and x9, x1, x0", "ldr x11, [x12]", "ldr w0, [x11, x9, lsl #2]", "ret"]);
	});

	test("a 32-bit definition is copied whole by a 32-bit copy", () => {
		expect(
			fold([
				"ldr w0, [x9]",
				"mov w10, w0",
				"cbz x0, L1",
				"mov x0, #1",
				"L1:",
				"mov x0, x10",
				"ret",
			]),
		).toEqual(["ldr w10, [x9]", "cbz x10, L1", "mov x0, #1", "L1:", "mov x0, x10", "ret"]);
		// This one drops the top half.
		stays(["add x0, x9, x9", "mov w10, w0", "str x0, [x9]", "mov x0, x10", "ret"]);
	});

	test("a copy only read is replaced by what it copies", () => {
		expect(fold(["mov x1, x23", "cmp x1, x2", "str x1, [x3]", "mov x1, #0", "ret"])).toEqual([
			"cmp x23, x2",
			"str x23, [x3]",
			"mov x1, #0",
			"ret",
		]);
	});

	test("stays when a call, a return or another path still wants the original", () => {
		stays(["mov x1, x23", "cmp x1, x2", "bl _f", "ret"]);
		stays(["mov x1, x23", "cmp x1, x2", "ret"]);
		stays(["mov x3, x23", "cbz x3, L1", "mov x3, #0", "L1:", "mov x0, x3", "ret"]);
	});

	test("stays when the other register changes while the original is read", () => {
		stays(["mov x3, x23", "add x23, x23, #1", "add x0, x3, x23", "ret"]);
		stays(["mov x3, x23", "ldr x23, [x4], #8", "add x0, x3, x23", "ret"]);
		// Only the reads before x9 changes share x3.
		expect(
			fold([
				"add x3, x4, #1",
				"str x9, [x5]",
				"mov x9, x3",
				"cmp x9, x2",
				"ldr x9, [x6]",
				"add x0, x3, x9",
				"ret",
			]),
		).toEqual([
			"add x3, x4, #1",
			"str x9, [x5]",
			"cmp x3, x2",
			"ldr x9, [x6]",
			"add x0, x3, x9",
			"ret",
		]);
	});

	test("an address that steps its own register stays", () => {
		stays(["mov x3, x23", "str x5, [x3], #8", "str x6, [x3]", "ret"]);
		stays(["mov x3, x23", "stp x5, x6, [x3, #16]!", "str x6, [x3]", "ret"]);
	});
});

describe("probing and shifting", () => {
	// Clusters that wrap past the end of the table, against a plain model.
	batch.test(
		"a map and a set agree with an array through adds and removes",
		`
const size = 97
var model = Array<int>.with(-1, size)
var map = Map<int, int>()
var set = Set<int>()
var state = 7
var bad = 0
for step of 0..20000 {
	state = (state * 1103515245 + 12345) & 2147483647
	const key = (state >> 8) % size
	if key >= 0 && key < model.length {
		if (state >> 20) & 3 < 2 {
			map.set(key, step)
			set.add(key)
			model.set(key, step)
		} else {
			map.remove(key)
			set.remove(key)
			model.set(key, -1)
		}
		const other = (key * 31 + step) % size
		if other >= 0 && other < model.length {
			const want = model.at(other)
			if map.get_or(other, -1) != want { bad += 1 }
			if set.has(other) != (want >= 0) { bad += 1 }
		}
	}
}
var live = 0
for value of model {
	if value >= 0 { live += 1 }
}
Console.write("\\{bad} \\{live == map.length} \\{live == set.length} \\{live > 20}")
`,
		"map_set_model",
		"0 true true true",
	);
});
