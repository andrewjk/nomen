import { expect, test } from "vite-plus/test";

import { loop_carry_lines } from "../src/build_aarch64/asm_loop_carry";
import { loop_checks_lines, set_loop_checks_enabled } from "../src/build_aarch64/asm_loop_checks";
import {
	set_vectorize_bytes_enabled,
	vectorize_bytes_lines,
} from "../src/build_aarch64/asm_vectorize_bytes";
import { output_batch } from "./output_batch";

const batch = output_batch("byte_loops");

const run = (pass: (lines: string[]) => string[], body: string[]): string[] =>
	pass(["f:", ...body, "ret"])
		.slice(1, -1)
		.filter((l) => l !== "");

/** A loop over the bytes at x1, x2 of them, totalling into x3. */
const scan = (body: string[], end = ["add x5, x5, #1", "cmp x5, x2"]): string[] => [
	"mov x3, #0",
	"mov x5, #0",
	"cmp x5, x2",
	"b.ge Lend",
	"Ltop:",
	...body,
	...end,
	"b.lt Ltop",
	"Lend:",
	"mov x0, x3",
];
const bytes = (body: string[], end?: string[]): string[] =>
	run(vectorize_bytes_lines, scan(body, end));
/** What runs sixteen at a time. */
const wide = (out: string[]): string[] =>
	out.slice(out.findIndex((l) => /^Lbytes_\d+:$/.test(l)) + 1).filter((l) => / [vq]\d/.test(l));
const ops = (out: string[]): string[] => wide(out).map((l) => l.split(" ")[0]);

test("a distance between bytes stays in bytes until it is added up", () => {
	const out = bytes([
		"sub x6, x5, #1",
		"ldrb w7, [x1, x5]",
		"ldrb w8, [x1, x6]",
		"sub x9, x7, x8",
		"cmp x9, #0",
		"sub x10, x3, x9",
		"add x3, x3, x9",
		"csel x3, x10, x3, lt",
	]);
	expect(ops(out).slice(0, 6)).toEqual(["ldr", "ldr", "uabd", "uaddlp", "uaddlp", "uadalp"]);
	// The scalar loop is still there for the rest.
	expect(out).toContain("Ltop:");
	expect(out).toContain("csel x3, x10, x3, lt");
});

test("values get the lanes their range needs", () => {
	const count = bytes(["ldrb w7, [x1, x5]", "cmp x7, #48", "cinc x3, x3, eq"]);
	expect(ops(count)).toContain("cmeq");
	expect(ops(count)).not.toContain("ushll");
	const signed = bytes(["ldrb w7, [x1, x5]", "sub x7, x7, #48", "add x3, x3, x7"]);
	expect(ops(signed)).toContain("ushll");
	expect(ops(signed)).toContain("saddlp");
	const squares = bytes(["ldrb w7, [x1, x5]", "sub x7, x7, #48", "madd x3, x7, x7, x3"]);
	expect(ops(squares)).toContain("smull2");
});

test("a loop this can't prove stays as it is", () => {
	const kept = (body: string[], end?: string[]): void =>
		expect(bytes(body, end)).toEqual(scan(body, end));
	const load = "ldrb w7, [x1, x5]";
	// Stores, a total read elsewhere, a value of unknown size, one that
	// outgrows 32 bits, a way out, a total that isn't a sum.
	kept([load, "strb w7, [x8, x5]", "add x3, x3, x7"]);
	kept([load, "add x3, x3, x7", "add x4, x4, x3"]);
	kept([load, "add x7, x7, x9", "add x3, x3, x7"]);
	kept([load, "mul x7, x7, x7", "mul x7, x7, x7", "add x3, x3, x7"]);
	kept([load, "cbz x7, Lend", "add x3, x3, x7"]);
	kept([load, "cmp x7, x3", "csel x3, x7, x3, gt"]);
	kept([load, "add x3, x3, x7"], ["add x5, x5, #2", "cmp x5, x2"]);
	set_vectorize_bytes_enabled(false);
	try {
		kept([load, "add x3, x3, x7"]);
	} finally {
		set_vectorize_bytes_enabled(true);
	}
});

/** A table row at x9, checked against 257, for x4 from 1 to x8. */
const row = (body: string[]): string[] => [
	"mov x4, #1",
	"cmp x4, x8",
	"b.gt Lend",
	"Ltop:",
	...body,
	"add x4, x4, #1",
	"cmp x4, x8",
	"b.le Ltop",
	"Lend:",
	"mov x0, x3",
];
const CELLS = [
	"cmp x4, #257",
	"b.hs Lpanic",
	"ldr x6, [x9, x4, lsl #3]",
	"sub x0, x4, #1",
	"cmp x0, #257",
	"b.hs Lpanic",
	"ldr x7, [x9, x0, lsl #3]",
	"add x3, x6, x7",
	"str x3, [x9, x4, lsl #3]",
];
/** Above the function's only `ret`, which would end what the pass looks at. */
const PANIC = ["b Lout", "Lpanic:", "mov x0, #0", "Lout:"];
const checks = (body: string[]): string[] => run(loop_checks_lines, [...row(body), ...PANIC]);
const copy = (out: string[]): string[] =>
	out.slice(out.indexOf("Lunchecked_0:"), out.indexOf("b Ldone_0"));

test("checks the loop's bounds decide are made once", () => {
	const out = checks(CELLS);
	expect(copy(out).length).toBeGreaterThan(5);
	expect(copy(out)).not.toContain("b.hs Lpanic");
	// The loop as it was, for when a check would fail.
	const slow = out.slice(out.indexOf("Lchecked_0:"));
	expect(slow.filter((l) => l === "b.hs Lpanic")).toHaveLength(2);
	// The cell before is then the one just stored.
	const carried = loop_carry_lines(["f:", ...out, "ret"]);
	expect(copy(carried).filter((l) => l.startsWith("ldr "))).toHaveLength(1);
});

test("checks on anything else keep the loop", () => {
	const kept = (body: string[]): void => expect(checks(body)).toEqual([...row(body), ...PANIC]);
	// An index read from memory; a bound or an index the loop changes; one
	// check alone.
	kept(CELLS.map((l) => (l === "sub x0, x4, #1" ? "ldr x0, [x9]" : l)));
	kept([...CELLS.map((l) => l.replace("#257", "x10")), "add x10, x10, #1"]);
	kept([...CELLS, "add x4, x4, #1"]);
	kept(CELLS.slice(3));
	set_loop_checks_enabled(false);
	try {
		kept(CELLS);
	} finally {
		set_loop_checks_enabled(true);
	}
});

batch.test(
	"byte totals and table rows",
	`import System

func variation = (string s, out int) {
	var total = 0
	var i = 1
	while i < s.length; i += 1 {
		const d = s.char_code_at(i) - s.char_code_at(i - 1)
		if d < 0 {
			total -= d
		} else {
			total += d
		}
	}
	return total
}

func mixed = (string s, int start, out int) {
	var rises = 0
	var squares = start
	var fives = 0
	var i = 0
	while i < s.length; i += 1 {
		const x = s.char_code_at(i) - 100
		squares -= x * x
		if x > 27 {
			rises += x
		}
		if s.char_code_at(i) == 53 {
			fives += 1
		}
	}
	return rises * 1000000 + squares * 10 + fives
}

func edit = (string a, string b, out int) {
	var int[40] row
	var j = 0
	while j < row.length; j += 1 {
		row.set(j, j)
	}
	var i = 1
	while i <= a.length; i += 1 {
		var diagonal = row.at(0)
		row.set(0, i)
		j = 1
		while j <= b.length; j += 1 {
			const old = row.at_or_panic(j)
			var v = diagonal
			if a.char_code_at_or_panic(i - 1) != b.char_code_at_or_panic(j - 1) {
				v += 1
			}
			if old + 1 < v {
				v = old + 1
			}
			if row.at_or_panic(j - 1) + 1 < v {
				v = row.at_or_panic(j - 1) + 1
			}
			if j >= 0 && j < row.length {
				row.set(j, v)
			}
			diagonal = old
		}
	}
	return row.at_or_panic(b.length)
}

pub func main = () {
	const text = "7263 5485é019 zz~!0A 5050aa9 00001 7263548501998877665 abcÿ the end"
	for n of [0, 1, 2, 15, 16, 17, 18, 32, 33, 34, 50, 66] {
		const s = text.substring(0, n)
		Console.write("\\{variation(s)}:\\{mixed(s, n)} ")
	}
	Console.write_line("")
	Console.write_line("\\{edit("kitten", "sitting")} \\{edit("", "abc")} \\{edit("abc", "")}")
	Console.write_line("\\{edit("saturday morning", "sunday evening")}")
}
`,
	"byte_loops_values",
	"0:0 0:-20240 5:-45230 383:163521272 473:163516442 473:163511612 477:163504862 801:163157334 801:163130304 801:163103274 879:162725436 1397:348306037 \n3 3 3\n6\n",
	// Not JS, whose strings count characters where these count bytes.
	{ raw: true },
);
