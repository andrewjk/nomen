import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { arith_fuse_lines } from "../src/build_aarch64/asm_arith_fuse";
import { branch_cinc_lines } from "../src/build_aarch64/asm_branch_cinc";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("asm_arith_fuse");

function fuse(lines: string[]): string[] {
	return arith_fuse_lines(lines).filter((l) => l.trim() !== "");
}

function cinc(lines: string[]): string[] {
	return branch_cinc_lines(lines).filter((l) => l.trim() !== "");
}

test("a right shift then a low mask is a ubfx", () => {
	expect(fuse(["asr x0, x0, #8", "and x0, x0, #255", "ret"])).toEqual([
		"ubfx x0, x0, #8, #8",
		"ret",
	]);
	expect(fuse(["lsr x1, x2, #4", "and x0, x1, #0xf", "mov x1, #0", "ret"])).toEqual([
		"ubfx x0, x2, #4, #4",
		"mov x1, #0",
		"ret",
	]);
});

test("a ubfx needs the shifted value dead and the field inside 64 bits", () => {
	const live = ["lsr x1, x2, #4", "and x0, x1, #15", "add x0, x0, x1", "ret"];
	expect(fuse(live)).toEqual(live);
	const wide = ["lsr x0, x0, #60", "and x0, x0, #255", "ret"];
	expect(fuse(wide)).toEqual(wide);
	const not_low = ["lsr x0, x0, #4", "and x0, x0, #6", "ret"];
	expect(fuse(not_low)).toEqual(not_low);
});

test("a product added or subtracted once is a madd or msub", () => {
	expect(fuse(["mul x0, x1, x0", "add x5, x5, x0", "mov x0, x5", "ret"])).toEqual([
		"madd x5, x1, x0, x5",
		"mov x0, x5",
		"ret",
	]);
	expect(fuse(["mul x0, x1, x2", "add x0, x0, x3", "ret"])).toEqual(["madd x0, x1, x2, x3", "ret"]);
	expect(fuse(["mul x0, x1, x2", "sub x3, x4, x0", "mov x0, #1", "ret"])).toEqual([
		"msub x3, x1, x2, x4",
		"mov x0, #1",
		"ret",
	]);
});

test("constant loads into other registers may sit between the mul and the add", () => {
	// An LCG step: the addend's constant is loaded after the multiply.
	expect(
		fuse(["mul x0, x0, x24", "mov x2, #12345", "add x0, x0, x2", "and x24, x0, #255", "ret"]),
	).toEqual(["mov x2, #12345", "madd x0, x0, x24, x2", "and x24, x0, #255", "ret"]);
	expect(
		fuse(["mul x0, x1, x2", "movz x3, #1", "movk x3, #2, lsl #16", "add x0, x0, x3", "ret"]),
	).toEqual(["movz x3, #1", "movk x3, #2, lsl #16", "madd x0, x1, x2, x3", "ret"]);
	// A load into a multiply source or the product blocks the fusion.
	const src = ["mul x0, x1, x2", "mov x1, #7", "add x0, x0, x1", "ret"];
	expect(fuse(src)).toEqual(src);
	const prod = ["mul x0, x1, x2", "mov x0, #7", "add x3, x3, x0", "ret"];
	expect(fuse(prod)).toEqual(prod);
});

test("the product minus something is not an msub", () => {
	const lines = ["mul x0, x1, x2", "sub x3, x0, x4", "mov x0, #1", "ret"];
	expect(fuse(lines)).toEqual(lines);
});

test("a product read again keeps its mul", () => {
	const lines = ["mul x0, x1, x2", "add x5, x5, x0", "ret"];
	expect(fuse(lines)).toEqual(lines);
});

test("a multiply by 2^k, 2^k + 1 or 2^k - 1 needs no mul", () => {
	expect(fuse(["mov x0, #33", "mul x1, x13, x0", "mov x0, #0", "ret"])).toEqual([
		"add x1, x13, x13, lsl #5",
		"mov x0, #0",
		"ret",
	]);
	expect(fuse(["mov x2, #8", "mul x0, x2, x3", "ret"])).toEqual(["lsl x0, x3, #3", "ret"]);
	expect(fuse(["mov x2, #31", "mul x0, x3, x2", "mov x2, #0", "ret"])).toEqual([
		"lsl x0, x3, #5",
		"sub x0, x0, x3",
		"mov x2, #0",
		"ret",
	]);
	// The constant still read afterwards stays in its register.
	expect(fuse(["mov x2, #9", "mul x0, x3, x2", "add x0, x0, x2", "ret"])).toEqual([
		"mov x2, #9",
		"add x0, x3, x3, lsl #3",
		"add x0, x0, x2",
		"ret",
	]);
	// 2^k - 1 overwrites the destination before the source is read again.
	const in_place = ["mov x2, #7", "mul x3, x3, x2", "mov x2, #0", "ret"];
	expect(fuse(in_place)).toEqual(in_place);
	const other = ["mov x2, #10", "mul x0, x3, x2", "mov x2, #0", "ret"];
	expect(fuse(other)).toEqual(other);
});

test("a conditional branch around one increment is a cinc", () => {
	expect(cinc(["cmp x1, #10", "b.hi L1", "add x16, x16, #1", "L1:", "ret"])).toEqual([
		"cmp x1, #10",
		"cinc x16, x16, ls",
		"L1:",
		"ret",
	]);
	expect(cinc(["cmp x1, x2", "bge L1", "add x3, x3, #1", "L0:", "L1:", "ret"])).toEqual([
		"cmp x1, x2",
		"cinc x3, x3, lt",
		"L0:",
		"L1:",
		"ret",
	]);
});

test("zero and bit tests take a compare when the flags are dead", () => {
	expect(cinc(["cbz x0, L1", "add x2, x2, #1", "L1:", "ret"])).toEqual([
		"cmp x0, #0",
		"cinc x2, x2, ne",
		"L1:",
		"ret",
	]);
	expect(cinc(["tbnz x0, #3, L1", "add x2, x2, #1", "L1:", "ret"])).toEqual([
		"tst x0, #8",
		"cinc x2, x2, eq",
		"L1:",
		"ret",
	]);
	const flags_live = ["cmp x5, x6", "cbz x0, L1", "add x2, x2, #1", "L1:", "b.lt L0", "L0:", "ret"];
	expect(cinc(flags_live)).toEqual(flags_live);
});

test("anything but one self-increment before the label keeps the branch", () => {
	const two = ["b.eq L1", "add x2, x2, #1", "add x3, x3, #1", "L1:", "ret"];
	expect(cinc(two)).toEqual(two);
	const other = ["b.eq L1", "add x2, x3, #1", "L1:", "ret"];
	expect(cinc(other)).toEqual(other);
	const elsewhere = ["b.eq L2", "add x2, x2, #1", "L1:", "ret", "L2:", "ret"];
	expect(cinc(elsewhere)).toEqual(elsewhere);
});

const LOOPS = `
import System

func dot = (int[] a, int[] b, out int) {
	var t = 0
	if a.length == b.length {
		for i of 0..a.length {
			t += a.at(i) * b.at(i)
		}
	}
	return t
}

func bytes = (int[] a, out int) {
	var t = 0
	for i of 0..a.length {
		t += (a.at(i) >> 8) & 255
	}
	return t
}

func in_range = (int[] a, out int) {
	var n = 0
	for i of 0..a.length {
		const v = a.at(i)
		if v >= 100 && v <= 600 {
			n += 1
		}
	}
	return n
}

func hash = (string s, out int) {
	var h = 5381
	for i of 0..s.length {
		h = h * 33 + (s.at(i) as int)
	}
	return h
}

pub func main = (Init init) {
	const a = [init.argc * 50, 300, 1000, 2047, 601, 600, -5]
	Console.write_line("\\{dot(a, a)} \\{bytes(a)} \\{in_range(a)} \\{hash("abc")}")
}
`;

test("the loop kernels take the fused forms in a release build", () => {
	const parsed = parse_raw(LOOPS, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64", optimize: true }).code;
	expect(code).toMatch(/madd x\d+, x\d+, x\d+, x\d+/);
	expect(code).toMatch(/ubfx x\d+, x\d+, #8, #8/);
	expect(code).toMatch(/cinc x\d+, x\d+, ls/);
	expect(code).toMatch(/add x\d+, x\d+, x\d+, lsl #5/);
});

batch.test(
	"the loop kernels compute the same values",
	LOOPS,
	"asm_arith_fuse",
	"6003935 270 2 193485963\n",
	{ raw: true },
);
