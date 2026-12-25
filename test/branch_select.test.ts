import { expect, test } from "vite-plus/test";

import { branch_cinc_lines } from "../src/build_aarch64/asm_branch_cinc";
import { output_batch } from "./output_batch";

const batch = output_batch("branch_select");

// An `if`/`else` with one instruction on each side becomes a select
// (asm_branch_cinc.ts), so data-dependent conditions don't mispredict.

function select(asm: string): string[] {
	return branch_cinc_lines(asm.trim().split("\n")).filter((l) => l !== "");
}

test("both sides run and a select picks one", () => {
	const out = select(`
cmp x4, #0
b.ge Lelse
sub x3, x3, x4
b Lend
Lelse:
add x3, x3, x4
Lend:
mov x0, x3
ret`);
	expect(out).toEqual([
		"cmp x4, #0",
		"sub x15, x3, x4",
		"add x3, x3, x4",
		"csel x3, x15, x3, lt",
		"Lend:",
		"mov x0, x3",
		"ret",
	]);
});

test("the else side stays for another jump to it", () => {
	const out = select(`
cmp x5, #0
b.le Lelse
cbz x0, Lelse
add x6, x6, #1
b Lend
Lelse:
mov x6, #1
Lend:
cmp x6, x3
mov x0, x6
ret`);
	expect(out).toEqual([
		"cmp x5, #0",
		"b.le Lelse",
		"cmp x0, #0",
		"add x6, x6, #1",
		"csinc x6, x6, xzr, ne",
		"b Lend",
		"Lelse:",
		"mov x6, #1",
		"Lend:",
		"cmp x6, x3",
		"mov x0, x6",
		"ret",
	]);
});

test("sides that touch memory, or another register, keep the branch", () => {
	for (const [yes, no] of [
		["ldr x3, [x4]", "add x3, x3, x4"],
		["sub x3, x3, x4", "ldr x3, [x4]"],
		["sub x3, x3, x4", "add x5, x3, x4"],
		["subs x3, x3, x4", "add x3, x3, x4"],
	]) {
		const asm = `cmp x4, #0\nb.ge Lelse\n${yes}\nb Lend\nLelse:\n${no}\nLend:\nmov x0, x3\nret`;
		expect(select(asm)).toEqual(asm.split("\n"));
	}
});

test("a compare isn't added while the flags are still read", () => {
	const asm = `cmp x1, x2
cbz x4, Lelse
sub x3, x3, x4
b Lend
Lelse:
add x3, x3, x4
Lend:
cset x0, eq
ret`;
	expect(select(asm)).toEqual(asm.split("\n"));
});

batch.test(
	"if/else values in loops",
	`func sides = (string s, out int) {
	var up = 0
	var run = 0
	var best = 0
	var bits = 0
	var i = 1
	while i < s.length; i += 1 {
		const d = s.char_code_at(i) - s.char_code_at(i - 1)
		if d < 0 {
			up -= d
		} else {
			up += d
		}
		if d == 0 {
			run += 1
		} else {
			run = 1
		}
		if d > 0 {
			best = run
		} else {
			best = best + d
		}
		if d > 2 {
			bits = 0
		} else {
			bits = bits ^ d
		}
	}
	return up * 1000000 + run * 10000 + best * 100 + bits
}
pub func main = () {
	Console.write_line("\\{sides("aabbbczaammm")} \\{sides("hello")} \\{sides("hellohe")} \\{sides("")}")
}
`,
	"branch_select_values",
	"62030100 13010100 23009104 0\n",
	{ raw: true },
);
