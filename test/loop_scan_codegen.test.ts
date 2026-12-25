import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { keep_leaf_slots_in_registers } from "../src/build_aarch64/asm_leaf_param_regs";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw } from "./parse_with_imports";

const batch = output_batch("loop_scan_codegen");

// Loops over strings and fixed-size tables, as C would write them: no flag
// joining `&&`/`||`, no copy of the table per read, no reload of the string.

const source = `func say = (int n, out bool) {
	Console.write("\\{n} ")
	return n > 2
}
func words = (string s, out int) {
	var n = 0
	for i of 0..s.length {
		if s.char_code_at(i) != 32 && (i == 0 || s.char_code_at(i - 1) == 32) {
			n += 1
		}
	}
	return n
}
func lazy = (int n, out int) {
	var hits = 0
	if n > 1 && say(n - 1) {
		hits += 1
	}
	if n > 1 || say(n + 5) {
		hits += 10
	}
	if (n > 1 && say(n * 2)) || (n < 0 && say(n - 10)) {
		hits += 100
	}
	return hits
}
func table = (string s, out int) {
	var int[8] seen
	var float[2] parts = [0.5, 1.5]
	var bool[2] flags = [true, false]
	var n = 0
	for i of 0..s.length {
		const x = s.char_code_at(i) - 97
		if seen.at_or_panic(x) == 0 {
			n += 1
		}
		if x >= 0 && x < 8 {
			seen.set(x, 1)
		}
	}
	if flags.at_or(n - 3, true) {
		n += 100
	}
	if parts.at_or_panic(1) > 1.0 {
		n += 1000
	}
	return n * 10 + seen.at_or(20, 7)
}
`;

test("c: conditions use C's operators and tables are read in place", () => {
	const parsed = parse_with_imports(`${source}pub func main = () {}\n`, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "c", audit: false }).code;
	expect(code).not.toContain("_flow_");
	expect(code).not.toContain("_arrm_");
});

// An argument is worked out where it is read, unless a call in the same
// operand could change what it reads: then it keeps its temp.
const in_place = `import System

var total = 10
func show = (int n, out bool) {
	Console.write("\\{n} ")
	return n > 3
}
func bump = (int n, out bool) {
	total += n
	return n > 0
}
func decode = (string s, out int) {
	var a = 0
	var b = 1
	for i of 0..s.length {
		var v = 0
		if s.char_code_at(i) != 48 {
			v = b
		}
		if i > 0 && (s.char_code_at(i - 1) == 49 || (s.char_code_at(i - 1) == 50 && s.char_code_at(i) <= 54)) {
			v += a
		}
		a = b
		b = v
	}
	return b
}
func sums = (int a, int b, out int) {
	if a > 0 && (show(a - b) || show((a + b) * 2 - 1)) {
		return 1
	}
	return 0
}
func by_ref = (ref int a, out int) {
	if a > 0 && (show(a - 1) || show(a + 1)) {
		return 1
	}
	return 0
}
func global = (int a, out int) {
	if a > 0 && (show(total - 1) && bump(a) && show(total + 1)) {
		return 1
	}
	return 0
}
`;

test("c: only arguments no call can change are built in place", () => {
	const parsed = parse_raw(`${in_place}pub func main = () {}\n`, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "c", audit: false }).code;
	const body = (name: string): string => {
		const at = code.search(new RegExp(`\\b${name}\\([^;{]*\\)\\s*\\{`));
		expect(at).toBeGreaterThan(0);
		return code.slice(at, code.indexOf("\n}", at));
	};
	expect(body("decode")).not.toContain("_param_");
	expect(body("sums")).not.toContain("_param_");
	expect(body("by_ref")).toContain("_param_");
	expect(body("global")).toContain("_param_");
});

batch.test(
	"arguments built in place and kept in temps",
	`${in_place}pub func main = () {
	var r = 3
	Console.write_line("\\{decode("11106")} \\{decode("226")} \\{decode("2611055971756562")}")
	Console.write_line("\\{sums(5, 2)}")
	Console.write_line("\\{by_ref(ref r)}")
	Console.write_line("\\{global(2)}")
}
`,
	"loop_scan_in_place",
	"2 3 4\n3 13 1\n2 4 1\n9 13 1\n",
	{ raw: true, alone: true }, // a file-scope variable
);

test("aarch64: a slot loaded as half of a pair moves to a register", () => {
	const out = keep_leaf_slots_in_registers(
		[
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"sub sp, sp, #32",
			"mov x29, sp",
			"stp x0, x1, [x29, #0]",
			"L1:",
			"ldp x0, x1, [x29, #0]",
			"cmp x3, x1",
			"b.lt L1",
			"add sp, sp, #32",
			"ldp x29, x30, [sp], #16",
			"ret",
		].join("\n"),
	).split("\n");
	expect(out.slice(4, 8)).toEqual(["mov x15, x0", "mov x14, x1", "L1:", "mov x0, x15"]);
	expect(out[8]).toBe("mov x1, x14");
	expect(out.join("\n")).not.toContain("[x29");
});

test("aarch64: the half of a pair with other uses stays in the frame", () => {
	const out = keep_leaf_slots_in_registers(
		[
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"sub sp, sp, #32",
			"mov x29, sp",
			"stp x0, x1, [x29, #0]",
			"L1:",
			"ldp x0, x1, [x29, #0]",
			"ldrb w2, [x29, #8]",
			"cbz w2, L1",
			"add sp, sp, #32",
			"ldp x29, x30, [sp], #16",
			"ret",
		].join("\n"),
	).split("\n");
	expect(out).toContain("mov x15, x0");
	expect(out).toContain("str x1, [x29, #8]");
	expect(out).toContain("mov x0, x15");
	expect(out).toContain("ldr x1, [x29, #8]");
});

batch.test(
	"scans, lazy operands and checked table reads",
	`${source}pub func main = () {
	Console.write_line("\\{words("  a bc  d")} \\{words("")}")
	Console.write_line("\\{lazy(0)}")
	Console.write_line("\\{lazy(4)}")
	Console.write_line("\\{lazy(-3)}")
	Console.write_line("\\{table("abca")} \\{table("ab")}")
}
`,
	"loop_scan_values",
	"3 0\n5 10\n3 8 111\n2 -13 0\n11037 11027\n",
	{ raw: true },
);
