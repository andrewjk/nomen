import { describe, expect, test } from "vite-plus/test";

import { copy_fold_lines } from "../src/build_aarch64/asm_copy_fold";
import { late_dce_lines } from "../src/build_aarch64/asm_late_dce";
import { logical_value_lines } from "../src/build_aarch64/asm_logical_value";
import { zero_branch_lines } from "../src/build_aarch64/asm_zero_branch";
import { output_batch } from "./output_batch";

const batch = output_batch("asm_logical_value");

const code = (lines: string[]): string[] => lines.filter((l) => l !== "");

/** The ends of a logical value: 1 where the tests fall out, 0 where they skip to. */
const ends = ["mov x0, #1", "b .Lsc_done_1", ".Lsc_skip_1:", "mov x0, #0", ".Lsc_done_1:", "ret"];

describe("logical values", () => {
	test("`||` becomes a conditional compare", () => {
		const out = logical_value_lines([
			"cmp x3, #4",
			"b.ls .Lcb_0",
			"cmp x4, #32",
			"b.ne .Lsc_skip_1",
			".Lcb_0:",
			...ends,
		]);
		expect(code(out)).toEqual([
			"cmp x3, #4",
			"mov x16, #32",
			"ccmp x4, x16, #4, hi",
			"cset x0, eq",
			"ret",
		]);
	});

	test("so does `&&`, three at a time", () => {
		const out = logical_value_lines([
			"cmp x3, #4",
			"b.lt .Lsc_skip_1",
			"cbz x4, .Lsc_skip_1",
			"cmp x5, x6",
			"b.ge .Lsc_skip_1",
			...ends,
		]);
		expect(code(out)).toEqual([
			"cmp x3, #4",
			"ccmp x4, #0, #4, ge",
			"ccmp x5, x6, #0, ne",
			"cset x0, lt",
			"ret",
		]);
	});

	test("a test that could fault, or a label used elsewhere, keeps the branches", () => {
		const loads = [
			"cmp x3, x4",
			"b.ge .Lsc_skip_1",
			"ldrb w5, [x6, x3]",
			"cmp x5, #32",
			"b.ne .Lsc_skip_1",
			...ends,
		];
		expect(logical_value_lines(loads)).toBe(loads);
		const shared = [
			"cbz x9, .Lcb_0",
			"add x7, x7, #1",
			"cmp x3, #4",
			"b.ls .Lcb_0",
			"cmp x4, #3",
			"b.ne .Lsc_skip_1",
			".Lcb_0:",
			...ends.slice(0, -1),
			"add x0, x0, x7",
			"ret",
		];
		expect(logical_value_lines(shared)).toBe(shared);
	});

	// Every byte through each chain, so a wrong flag or condition shows.
	batch.test(
		"every shape gives the value the branches did",
		`
import System

func or2 = (int c, out bool) => c >= 9 && c <= 13 || c == 32
func or3 = (int c, out bool) => c == 45 || c == 95 || c > 200
func and3 = (int c, out bool) => c > 10 && c != 20 && c < 60
func letter = (int c, out bool) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
func flag = (bool a, bool b, out bool) => a && !b
func signed = (int a, int b, out bool) => a < b || a == 7
func big = (int c, out bool) => c < 100 && c > 40

pub func main = () {
	var totals = Array<int>.with(0, 7)
	for c of 0..256 {
		if or2(c) { totals.set(0, totals.at(0) + c) }
		if or3(c) { totals.set(1, totals.at(1) + c) }
		if and3(c) { totals.set(2, totals.at(2) + c) }
		if letter(c) { totals.set(3, totals.at(3) + c) }
		if flag(c > 9, c > 99) { totals.set(4, totals.at(4) + c) }
		if signed(c - 128, 0 - 3) { totals.set(5, totals.at(5) + c) }
		if big(c) { totals.set(6, totals.at(6) + c) }
	}
	for t of totals {
		Console.write("\\{t} ")
	}
}
`,
		"logical_shapes",
		"87 12680 1695 4862 4905 7885 4130 ",
		{ raw: true },
	);
});

describe("folds around them", () => {
	test("a condition set only to be tested becomes the branch", () => {
		const out = zero_branch_lines([
			"cmp x3, #13",
			"cset x0, eq",
			"cbz x0, L1",
			"mov x0, #2",
			"ret",
			"L1:",
			"mov x0, #3",
			"ret",
		]);
		expect(code(out).slice(0, 2)).toEqual(["cmp x3, #13", "b.ne L1"]);
	});

	test("one still read afterwards stays", () => {
		const lines = ["cmp x3, #13", "cset x0, eq", "cbz x0, L1", "ret", "L1:", "ret"];
		expect(zero_branch_lines(lines)).toBe(lines);
	});

	test("a pair load reads through a copied address, and loads only what is read", () => {
		const folded = copy_fold_lines(["mov x0, x28", "ldp x0, x1, [x0, #8]", "cmp x3, x1"]);
		expect(code(folded)[0]).toBe("ldp x0, x1, [x28, #8]");
		const f = (use: string[]) =>
			late_dce_lines([".p2align 2", "f:", "ldp x3, x4, [x1, #8]", ...use, "mov x1, #0", "ret"]);
		expect(f(["mov x0, x4"])).toContain("ldr x4, [x1, #16]");
		expect(f(["mov x0, x3"])).toContain("ldr x3, [x1, #8]");
		expect(f(["mov x0, #1"]).join()).not.toMatch(/x3|x4/);
		expect(f(["add x0, x3, x4"])).toContain("ldp x3, x4, [x1, #8]");
	});
});

describe("a method that returns a struct", () => {
	batch.test(
		"writes it straight into the local, receiver and arguments included",
		`
import System

struct Move {
	var int a
	var int b
	var int c
	func next = (self, int n, out Move) {
		return Move(self.c + n, self.a, self.b)
	}
}

mv struct Named {
	mv string name
	func longer = (self, string more, mv out Named) {
		return Named(self.name + more)
	}
}

pub func main = () {
	var total = 0
	const first = Move(1, 2, 3)
	for i of 0..3 {
		var second = first.next(i)
		var third = second.next(second.a)
		third.b += 10
		total = total * 100 + third.a + third.b + second.c
	}
	const start = Named("a")
	const longer = start.longer("b")
	const longest = longer.longer("c")
	Console.write("\\{total} \\{start.name} \\{longer.name} \\{longest.name}")
}
`,
		"method_result_slot",
		"202224 a ab abc",
		{ raw: true },
	);
});
