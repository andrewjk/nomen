import { expect, test } from "vite-plus/test";

import build from "../src/build";
import {
	cset_cinc_enabled,
	fold_cset_cinc,
	set_cset_cinc_enabled,
} from "../src/build_aarch64/asm_cset_cinc";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("cset_cinc");

// Carry-chain fold (PERFORMANCE §7 item 12): `cset xT, cc` … `add xD, xA,
// xT` → `cinc xD, xA, cc` when the flags are untouched in between; the
// cset goes when xT is dead after the add.

function fold(lines: string[]): string[] {
	const out = fold_cset_cinc(lines.join("\n"));
	expect(validate_asm(out)).toEqual([]);
	return out.split("\n").filter((l) => l.trim() !== "");
}

test("a carry add folds to cinc and the dead cset goes", () => {
	const out = fold([
		"f:",
		"adds x12, x13, x25",
		"cset x0, hs",
		"mov x3, x12",
		"add x25, x15, x0",
		"mov x0, x25",
		"ret",
	]);
	expect(out).toEqual([
		"f:",
		"adds x12, x13, x25",
		"mov x3, x12",
		"cinc x25, x15, hs",
		"mov x0, x25",
		"ret",
	]);
});

test("the borrow pair keeps the first cset (flags rewritten) and folds the second", () => {
	const out = fold([
		"f:",
		"subs x12, x13, x24",
		"cset x0, lo",
		"subs x13, x12, x15",
		"cset x15, lo",
		"add x24, x0, x15",
		"mov x0, x24",
		"ret",
	]);
	expect(out).toEqual([
		"f:",
		"subs x12, x13, x24",
		"cset x0, lo",
		"subs x13, x12, x15",
		"cinc x24, x0, lo",
		"mov x0, x24",
		"ret",
	]);
});

test("a flag write, label or branch in between blocks the fold", () => {
	for (const mid of ["cmp x1, x2", ".L1:", "bl g"]) {
		const src = [
			"f:",
			"adds x1, x2, x3",
			"cset x4, hs",
			mid,
			"add x5, x6, x4",
			"mov x0, x5",
			"ret",
		];
		expect(fold(src)).toEqual(src);
	}
});

test("a redefinition of xT in between blocks the fold", () => {
	const src = [
		"f:",
		"adds x1, x2, x3",
		"cset x4, hs",
		"mov x4, #1",
		"add x5, x6, x4",
		"mov x0, x5",
		"ret",
	];
	expect(fold(src)).toEqual(src);
});

test("the cset stays when xT is read later or in between", () => {
	expect(
		fold(["f:", "adds x1, x2, x3", "cset x4, hs", "add x5, x6, x4", "add x0, x5, x4", "ret"]),
	).toEqual(["f:", "adds x1, x2, x3", "cset x4, hs", "cinc x5, x6, hs", "add x0, x5, x4", "ret"]);
	expect(
		fold([
			"f:",
			"adds x1, x2, x3",
			"cset x4, hs",
			"str x4, [x29, #16]",
			"add x5, x6, x4",
			"mov x0, x5",
			"ret",
		]),
	).toEqual([
		"f:",
		"adds x1, x2, x3",
		"cset x4, hs",
		"str x4, [x29, #16]",
		"cinc x5, x6, hs",
		"mov x0, x5",
		"ret",
	]);
});

test("the add may overwrite xT itself", () => {
	expect(
		fold(["f:", "adds x1, x2, x3", "cset x4, hs", "add x4, x6, x4", "mov x0, x4", "ret"]),
	).toEqual(["f:", "adds x1, x2, x3", "cinc x4, x6, hs", "mov x0, x4", "ret"]);
});

test("xA == xT and w registers are left alone; the kill-switch is byte-identical", () => {
	const a = ["f:", "adds x1, x2, x3", "cset x4, hs", "add x5, x4, x4", "mov x0, x5", "ret"];
	expect(fold(a)).toEqual(a);
	const b = ["f:", "adds w1, w2, w3", "cset w4, hs", "add w5, w6, w4", "mov w0, w5", "ret"];
	expect(fold(b)).toEqual(b);
	const saved = cset_cinc_enabled();
	set_cset_cinc_enabled(false);
	try {
		const src = "f:\nadds x1, x2, x3\ncset x4, hs\nadd x5, x6, x4\nmov x0, x5\nret";
		expect(fold_cset_cinc(src)).toBe(src);
	} finally {
		set_cset_cinc_enabled(saved);
	}
});

const limbs = `
import System
func add2 = (int a0, int a1, int b0, int b1, out int) {
	const lo = a0 + b0
	var carry = 0
	if (lo as uint) < (a0 as uint) {
		carry = 1
	}
	return a1 + b1 + carry
}
pub func main = () {
	Console.write_line("\\{add2(-1, 5, 1, 7)} \\{add2(3, 5, 1, 7)}")
}
`;

{
	batch.test("behavioral: a two-limb carry (both backends)", limbs, "cset_cinc", "13 12\n", {
		raw: true,
	});
	test("behavioral: a two-limb carry (both backends) (checks)", () => {
		const parsed = parse_raw(limbs, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		build(parsed.root, { arch: "aarch64" });
	});
}
