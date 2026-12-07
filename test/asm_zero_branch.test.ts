import { expect, test } from "vite-plus/test";

import { zero_branch_lines } from "../src/build_aarch64/asm_zero_branch";
import { validate_asm } from "../src/build_aarch64/lift_asm";

// `cmp xN, #0` + `b.eq`/`b.ne` becomes `cbz`/`cbnz` when the flags are dead
// after the branch, and a single-bit `and` feeding it becomes `tbz`/`tbnz`
// when the masked value is dead too.

function run(lines: string[]): string[] {
	const out = zero_branch_lines(lines);
	expect(validate_asm(out.join("\n"))).toEqual([]);
	return out
		.join("\n")
		.split("\n")
		.filter((l) => l.trim() !== "");
}

test("zero branch -- a compare with zero becomes cbz / cbnz", () => {
	const out = run([
		"f:",
		"cmp x0, #0",
		"b.eq L1",
		"cmp x1, #0",
		"b.ne L1",
		"mov x0, #1",
		"ret",
		"L1:",
		"mov x0, #2",
		"ret",
	]);
	expect(out).toEqual([
		"f:",
		"cbz x0, L1",
		"cbnz x1, L1",
		"mov x0, #1",
		"ret",
		"L1:",
		"mov x0, #2",
		"ret",
	]);
});

test("zero branch -- flags read after the branch keep the compare", () => {
	const fall = [
		"f:",
		"cmp x0, #0",
		"b.eq L1",
		"b.lt L2",
		"mov x0, #1",
		"ret",
		"L1:",
		"mov x0, #2",
		"ret",
		"L2:",
		"mov x0, #3",
		"ret",
	];
	expect(zero_branch_lines(fall)).toBe(fall);
	const taken = ["f:", "cmp x0, #0", "b.ne L1", "mov x0, #1", "ret", "L1:", "cset x0, gt", "ret"];
	expect(zero_branch_lines(taken)).toBe(taken);
});

test("zero branch -- the walk follows branches to the next flag setter", () => {
	const out = run([
		"f:",
		"cmp x0, #0",
		"b.eq L1",
		"b L2",
		"L1:",
		"add x1, x1, #1",
		"cbz x1, L2",
		"cmp x1, #5",
		"b.lt L3",
		"L2:",
		"bl g",
		"L3:",
		"ret",
	]);
	expect(out[1]).toBe("cbz x0, L1");
});

test("zero branch -- a label defined twice keeps the compare", () => {
	const lines = [
		"f:",
		"cmp x0, #0",
		"b.eq L1",
		"ret",
		"L1:",
		"ret",
		"g:",
		"L1:",
		"cset x0, eq",
		"ret",
	];
	expect(zero_branch_lines(lines)).toBe(lines);
});

test("zero branch -- a single-bit mask becomes tbz / tbnz", () => {
	const out = run([
		"f:",
		"lsr x0, x14, x0",
		"and x0, x0, #1",
		"cmp x0, #0",
		"b.eq L1",
		"and x2, x9, #0x40",
		"cmp x2, #0",
		"b.ne L1",
		"mov x0, #1",
		"ret",
		"L1:",
		"mov x0, #2",
		"ret",
	]);
	expect(out).toEqual([
		"f:",
		"lsr x0, x14, x0",
		"tbz x0, #0, L1",
		"tbnz x9, #6, L1",
		"mov x0, #1",
		"ret",
		"L1:",
		"mov x0, #2",
		"ret",
	]);
});

test("zero branch -- a mask that is read later keeps the and", () => {
	const out = run([
		"f:",
		"and x2, x9, #8",
		"cmp x2, #0",
		"b.eq L1",
		"mov x0, #1",
		"ret",
		"L1:",
		"add x0, x2, #2",
		"ret",
	]);
	expect(out.slice(0, 3)).toEqual(["f:", "and x2, x9, #8", "cbz x2, L1"]);
	const multi = run(["f:", "and x2, x9, #12", "cmp x2, #0", "b.eq L1", "L1:", "mov x0, #0", "ret"]);
	expect(multi.slice(0, 3)).toEqual(["f:", "and x2, x9, #12", "cbz x2, L1"]);
});

test("zero branch -- a masked return value stays", () => {
	const out = run([
		"f:",
		"and x0, x9, #1",
		"cmp x0, #0",
		"b.eq L1",
		"ret",
		"L1:",
		"mov x0, #7",
		"ret",
	]);
	expect(out.slice(0, 3)).toEqual(["f:", "and x0, x9, #1", "cbz x0, L1"]);
});

test("zero branch -- dotless branch spellings count as flag readers", () => {
	const out = run(["f:", "cmp x0, #0", "beq L1", "mov x0, #1", "ret", "L1:", "mov x0, #2", "ret"]);
	expect(out[1]).toBe("cbz x0, L1");
	const read = ["f:", "cmp x0, #0", "bne L1", "blt L1", "mov x0, #1", "ret", "L1:", "ret"];
	expect(zero_branch_lines(read)).toBe(read);
});

test("zero branch -- a constant takes the branch its zero test would", () => {
	const out = run([
		"f:",
		"cmp x1, #5",
		"b.lt .Lno",
		"mov x0, #1",
		"b .Lret",
		".Lno:",
		"mov x0, #0",
		".Lret:",
		"cbz x0, .Lskip",
		"mov x0, #7",
		"bl g",
		".Lskip:",
		"mov x0, #0",
		"ret",
	]);
	expect(out).toEqual([
		"f:",
		"cmp x1, #5",
		"b.lt .Lno",
		"b .Lret_nz",
		".Lno:",
		"b .Lskip",
		".Lret:",
		"cbz x0, .Lskip",
		".Lret_nz:",
		"mov x0, #7",
		"bl g",
		".Lskip:",
		"mov x0, #0",
		"ret",
	]);
});

test("zero branch -- a constant that is still read keeps its move", () => {
	const out = run([
		"f:",
		"mov x0, #0",
		"b .Lret",
		".Lmid:",
		"mov x0, #3",
		".Lret:",
		"cbz x0, .Lskip",
		"mov x0, #7",
		".Lskip:",
		"ret",
	]);
	expect(out.slice(0, 3)).toEqual(["f:", "mov x0, #0", "b .Lskip"]);
});

test("zero branch -- a constant straight into its own test", () => {
	expect(run(["f:", "mov x9, #1", "cbnz x9, .Ls", "bl g", ".Ls:", "ret"])).toEqual([
		"f:",
		"b .Ls",
		"bl g",
		".Ls:",
		"ret",
	]);
	expect(run(["f:", "mov x9, #0", "cbnz x9, .Ls", "bl g", ".Ls:", "ret"])).toEqual([
		"f:",
		"bl g",
		".Ls:",
		"ret",
	]);
	// Still read where the branch lands: the move stays.
	expect(run(["f:", "mov x0, #1", "cbnz x0, .Ls", "bl g", ".Ls:", "ret"])).toEqual([
		"f:",
		"mov x0, #1",
		"b .Ls",
		"bl g",
		".Ls:",
		"ret",
	]);
});

test("zero branch -- a register just set to zero compares as #0", () => {
	const out = run([
		"f:",
		"mov x0, #0",
		"mov x2, x0",
		"cmp x1, x0",
		"b.eq L1",
		"mov x0, #1",
		"ret",
		"L1:",
		"mov x0, #2",
		"ret",
	]);
	expect(out).toContain("cbz x1, L1");
	expect(out).not.toContain("cmp x1, x0");
});

test("zero branch -- a write between the zero and the compare keeps it", () => {
	const out = run([
		"f:",
		"mov x0, #0",
		"ldr x0, [x3]",
		"cmp x1, x0",
		"b.eq L1",
		"ret",
		"L1:",
		"ret",
	]);
	expect(out).toContain("cmp x1, x0");
});

test("zero branch -- a label between the zero and the compare keeps it", () => {
	const out = run(["f:", "mov x0, #0", "L0:", "cmp x1, x0", "b.eq L1", "b L0", "L1:", "ret"]);
	expect(out).toContain("cmp x1, x0");
});
