import { describe, expect, test } from "vite-plus/test";

import AccessNode from "../src/nodes/AccessNode";
import type BaseNode from "../src/nodes/BaseNode";
import FunctionCallNode from "../src/nodes/FunctionCallNode";
import ValueNode from "../src/nodes/ValueNode";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";
import { compile_main } from "./spec/_helpers";

const batch = output_batch("format_spec");

// Compile-time-checked format specs on string interpolation (`\{expr:spec}`):
// the checker validates each spec against the argument's type (precision on
// floats, base on integers, zero-padding on numerics only) and lowers the
// argument into a System `Format` call, so the interpolation helper keeps
// receiving an ordinary owned string. Every program here is built AND run on
// both backends; the expected output is spelled exactly.

const FORMATS_PROGRAM = `
var int i = 42
var int neg = -7
var uint64 u = 18446744073709551615
var int8 small = -3
var uint8 usmall = 250
var float f = 1.5
var string name = "Gojo"
var bool flag = true
var char grade = 'A'
var int big = 1234567
var int neg_big = -9876543
var float total = 1234567.891
var float speed = 0.00025
Console.write("fixed \\{f:.2}\\n")
Console.write("width \\{f:>10.3}\\n")
Console.write("zero \\{f:08.2}\\n")
Console.write("left \\{f:<8.1}|\\n")
Console.write("pad \\{name:>8}|\\n")
Console.write("padl \\{name:<8}|\\n")
Console.write("hex \\{i:x} \\{i:X}\\n")
Console.write("bin \\{i:b} oct \\{i:o}\\n")
Console.write("zint \\{i:03} \\{neg:03}\\n")
Console.write("neghex \\{neg:x}\\n")
Console.write("u64 \\{u:x}\\n")
Console.write("small \\{small:03} \\{usmall:02}\\n")
Console.write("flag \\{flag:>4}| \\{grade:>2}|\\n")
Console.write("expr \\{i * 2:04}\\n")
Console.write("mix \\{name}: \\{i:04} (\\{f:.2})\\n")
Console.write("plain \\{i} stays \\{name}\\n")
Console.write("group \\{big:n} \\{neg_big:n}\\n")
Console.write("u64g \\{u:n}\\n")
Console.write("gf \\{total:.2n} \\{f:n}\\n")
Console.write("gw [\\{big:>12n}] [\\{big:<12n}]\\n")
Console.write("exp \\{f:e} \\{f:.2E}\\n")
Console.write("expb \\{speed:e} \\{speed:.1e}\\n")
Console.write("expw [\\{f:12.2e}] [\\{f:<12.2e}]\\n")
var float ratio = 0.125
var int zero_i = 0
Console.write("pat \\{big:#,##0} \\{neg_big:#,##0}\\n")
Console.write("patf \\{total:#,##0.00} \\{f:.##} \\{f:0.00}\\n")
Console.write("patp \\{ratio:0.0%} \\{ratio:#.#%}\\n")
Console.write("patn \\{neg_big:#,##0.00;(#,##0.00)}\\n")
Console.write("patw [\\{total:>14#,##0.00}] [\\{zero_i:#,##0}]\\n")
`;

describe("format specs", () => {
	// Ordinary values are rendered in Nomen, the rest by snprintf; either way
	// the digits are the exact ones, rounded to the nearest and a tie to even.
	batch.test(
		"fixed decimals are exact, on both sides of the limits",
		`
const third = 1.0 / 3.0
Console.write("\\{2.675:.2} \\{0.125:.2} \\{0.375:.2} \\{0.5:.0} \\{1.5:.0} \\{2.5:.0}|")
Console.write("\\{999.995:.2} \\{0.9999:.2} \\{9.5:.0} \\{0.05:.4} \\{1.0:.3}|")
Console.write("\\{0.0 - 0.001:.2} [\\{0.0 - 9.996:>8.2}] [\\{12.5:<8.1}] \\{0.0 - 12.5:08.2}|")
Console.write("\\{third:.17} \\{third:.18} \\{third:.0}|")
// 2^-11 and just below it, then either side of 2^63.
Console.write("\\{0.00048828125:.11} \\{0.00048828125:.4} \\{0.0004:.4}|")
Console.write("\\{9223372036854774784.0:.1} \\{9223372036854775808.0:.1} \\{4503599627370497.5:.1}")
`,
		"format_fixed_exact",
		"2.67 0.12 0.38 0 2 2|1000.00 1.00 10 0.0500 1.000|-0.00 [  -10.00] [12.5    ] -0012.50|0.33333333333333331 0.333333333333333315 0|0.00048828125 0.0005 0.0004|9223372036854774784.0 9223372036854775808.0 4503599627370498.0",
	);

	batch.test(
		"left-aligned fixed decimals, on every backend",
		`Console.write("[\\{2.5:<8.1}|\\{2.5:>8.1}|\\{0.0 - 2.5:<8.2}]")`,
		"format_fixed_left",
		"[2.5     |     2.5|-2.50   ]",
		{ js: true },
	);

	batch.test(
		"float precision, integer base, padding, and plain args render exactly (both backends)",
		FORMATS_PROGRAM,
		"format_specs",
		"fixed 1.50\n" +
			"width      1.500\n" +
			"zero 00001.50\n" +
			"left 1.5     |\n" +
			"pad     Gojo|\n" +
			"padl Gojo    |\n" +
			"hex 2a 2A\n" +
			"bin 101010 oct 52\n" +
			"zint 042 -07\n" +
			"neghex -7\n" +
			"u64 ffffffffffffffff\n" +
			"small -03 250\n" +
			"flag true|  A|\n" +
			"expr 0084\n" +
			"mix Gojo: 0042 (1.50)\n" +
			"plain 42 stays Gojo\n" +
			"group 1,234,567 -9,876,543\n" +
			"u64g 18,446,744,073,709,551,615\n" +
			"gf 1,234,567.89 1.50\n" +
			"gw [   1,234,567] [1,234,567   ]\n" +
			"exp 1.500000e+00 1.50E+00\n" +
			"expb 2.500000e-04 2.5e-04\n" +
			"expw [    1.50e+00] [1.50e+00    ]\n" +
			"pat 1,234,567 -9,876,543\n" +
			"patf 1,234,567.89 1.5 1.50\n" +
			"patp 12.5% 12.5%\n" +
			"patn (9,876,543.00)\n" +
			"patw [  1,234,567.89] [0]\n",
		{ timeout: 120_000 },
	);

	test("spec'd arguments lower to Format calls under an all-string helper", () => {
		const parsed = parse_with_imports(FORMATS_PROGRAM);
		expect(parsed.errors).toEqual([]);
		// Collect the interpolation calls. A call that CARRIES specs must keep
		// its unsuffixed (all-string) helper name — every spec'd argument was
		// rewritten into a `Format.*` call before the kinds pass. Calls
		// without specs may still take writer-form kinds (plain `\{i}`).
		const interp_calls: FunctionCallNode[] = [];
		let format_calls = 0;
		const visit = (node: BaseNode | undefined | null) => {
			if (!node || typeof node !== "object") return;
			if (
				node.node_type === "func_call" &&
				(node as FunctionCallNode).name.startsWith("_string_interpolate_")
			) {
				interp_calls.push(node as FunctionCallNode);
			}
			if (
				node.node_type === "access" &&
				(node as AccessNode).target?.node_type === "value" &&
				((node as AccessNode).target as ValueNode).value === "Format"
			) {
				format_calls += 1;
			}
			for (const key of Object.keys(node)) {
				if (key === "parent" || key === "scope") continue;
				const value = (node as unknown as Record<string, unknown>)[key];
				if (Array.isArray(value)) {
					for (const item of value) visit(item as BaseNode);
				} else if (value && typeof value === "object" && "node_type" in value) {
					visit(value as BaseNode);
				}
			}
		};
		visit(parsed.root);
		expect(interp_calls.length).toBeGreaterThan(5);
		for (const call of interp_calls) {
			if (call.format_specs?.some(Boolean)) {
				expect(call.name).toMatch(/^_string_interpolate_\d+$/);
			}
		}
		// The Format lowerings actually happened: the program exercises
		// float_fixed, int_base, uint_base, and pad.
		expect(format_calls).toBeGreaterThanOrEqual(4);
	});
});

describe("format spec errors", () => {
	test("precision requires a float", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:.2}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("precision requires a float");
		expect(errors[0].message).toContain(":.2");
	});

	test("base requires an integer", () => {
		const errors = compile_main(`
var float f = 1.5
Console.write("\\{f:x}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("base requires an integer");
	});

	test("base requires an integer (strings included)", () => {
		const errors = compile_main(`
var string s = "x"
Console.write("\\{s:b}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("base requires an integer");
	});

	test("zero-padding requires an integer or float", () => {
		const errors = compile_main(`
var string s = "x"
Console.write("\\{s:03}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("zero-padding requires an integer or float");
	});

	test("exponential requires a float", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:e}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("exponential requires a float");
	});

	test("zero-padding cannot combine with grouping", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:08n}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("zero-padding cannot combine with grouping");
	});

	test("pattern syntax: exponential inside a pattern is rejected", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:0.00E0}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("exponential patterns are not supported");
	});

	test("pattern syntax: trailing group comma is rejected", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:#,##0,}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("group commas must sit between digit placeholders");
	});

	test("pattern syntax: three sections are rejected", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:0;-0;-0}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("at most two ';'-separated sections");
	});

	test("pattern syntax: unbalanced quotes are rejected", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:'#0}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("unbalanced pattern quotes");
	});

	test("syntax: empty alignment", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:<}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("invalid format spec");
	});

	test("syntax: zero width is rejected", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:00}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("width must be at least 1");
	});

	test("syntax: unexpected character", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:3q}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("unexpected character 'q'");
	});

	test("syntax: precision and base cannot combine", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{i:8.2x}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("precision and base cannot combine");
	});

	test("syntax: spec without an expression", () => {
		const errors = compile_main(`
var int i = 5
Console.write("\\{:8}")
`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("requires an expression before ':'");
	});
});
