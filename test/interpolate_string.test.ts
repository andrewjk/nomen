import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("interpolate_string");

// BUILD
describe("interpolate string build", () => {
	batch.test(
		"interpolation with float literal expression",
		`
var f = 1.5
Console.write("\\{f * 2.0}\\n")
`,
		"interpolate_float_literal",
		"3.0\n",
	);

	batch.test(
		"interpolation with string variable",
		`
const name = "world"
Console.write("Hello \\{name}!")
`,
		"interpolate_string",
		"Hello world!",
	);

	batch.test(
		"interpolation in loop",
		`
var i = 0
while i < 3 {
  Console.write("\\{i} ")
  i = i + 1
}
Console.write("\\n")
`,
		"interpolate_loop",
		"0 1 2 \n",
	);

	batch.test(
		"interpolation with function call",
		`
func get_value = (out int) {
  return 42
}

Console.write("Value: \\{get_value()}")
`,
		"interpolate_function",
		"Value: 42",
	);

	batch.test(
		"interpolation with boolean",
		`
const flag = true
Console.write("Flag: \\{flag}")
`,
		"interpolate_bool",
		"Flag: true",
	);

	batch.test(
		"interpolation with array",
		`
const arr = Array(1, 2, 3)
Console.write("\\{arr}")
`,
		"interpolate_with_array",
		"123",
	);
});

// PERF_PLAN items 10/8 remainder — writer-form interpolation lowering: a
// `\{expr}` whose expression is a numeric scalar no longer lowers through
// `<expr>.to_string()` (one malloc per argument). The checker strips the wrap
// and suffixes the helper with per-argument kinds (`s` string, `i` signed
// int, `u` unsigned int); the mixed helper renders each integer argument into
// its own frame scratch with the append_int digit loop, then walks every
// argument as a (ptr, len) pair, the all-string helper's copy walk unchanged.
// A float keeps its `to_string` (the shortest round-trip text is library
// code), so it rides as an `s` argument.

const KINDS_PROGRAM = `
mv struct S {
	var int v = 0
}

var int i = 42
var int neg = -7
var int zero = 0
var int64 big = 9223372036854775807
var int64 big_neg = -9000000000000000000
var int64 wrapped_min = 0
var uint64 u = 18446744073709551615
var int8 small = -3
var int16 small16 = -300
var int32 small32 = -70000
var uint8 usmall = 250
var uint32 uwide = 3405705229
var float fv = 1.5
var float fneg = -2.25
var string name = "n"
var string empty = ""
var S st = S()
st.v = 5
wrapped_min = big + 1
Console.write("i=\\{i} neg=\\{neg} zero=\\{zero}\\n")
Console.write("big=\\{big} min=\\{big_neg} wrap=\\{wrapped_min}\\n")
Console.write("u=\\{u}\\n")
Console.write("small=\\{small} small16=\\{small16} small32=\\{small32}\\n")
Console.write("usmall=\\{usmall} uwide=\\{uwide}\\n")
Console.write("fv=\\{fv} fneg=\\{fneg}\\n")
Console.write("mix \\{name} \\{i} \\{fv}!\\n")
Console.write("empty[\\{empty}] \\{i}\\n")
Console.write("expr \\{i * 2} \\{small + 1} \\{fv * 2.0}\\n")
Console.write("pct 100% of \\{i}\\n")
Console.write("struct field \\{st.v}\\n")
Console.write("high \\{name} \\{i} \\{fv} \\{name} \\{neg} \\{fneg} \\{name} \\{st.v}\\n")
`;

describe("writer-form interpolation", () => {
	batch.test(
		"numeric arguments render exactly (both backends, audit on)",
		KINDS_PROGRAM,
		"interp_writer_form",
		"i=42 neg=-7 zero=0\n" +
			"big=9223372036854775807 min=-9000000000000000000 wrap=-9223372036854775808\n" +
			"u=18446744073709551615\n" +
			"small=-3 small16=-300 small32=-70000\n" +
			"usmall=250 uwide=3405705229\n" +
			"fv=1.5 fneg=-2.25\n" +
			"mix n 42 1.5!\n" +
			"empty[] 42\n" +
			"expr 84 -2 3.0\n" +
			"pct 100% of 42\n" +
			"struct field 5\n" +
			"high n 42 1.5 n -7 -2.25 n 5\n",
	);

	test("the call site passes numerics raw — no per-argument to_string", () => {
		const parsed = parse_with_imports(KINDS_PROGRAM, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const a64 = build(parsed.root, { arch: "aarch64", audit: false }).code;
		const parsed_c = parse_with_imports(KINDS_PROGRAM, { arch: "c" });
		expect(parsed_c.errors).toEqual([]);
		const c = build(parsed_c.root, { arch: "c", audit: false }).code;
		// Mixed helpers exist on both backends...
		expect(a64).toContain("_string_interpolate_1_i:");
		expect(a64).toContain("_string_interpolate_3_iii:");
		expect(a64).toContain("_string_interpolate_3_sis:");
		expect(a64).not.toContain("_string_interpolate_2_ff:");
		expect(a64).toContain("_string_interpolate_8_sississi:");
		expect(c).toContain("_string_interpolate_3_iii(");
		expect(c).toContain("_string_interpolate_3_sis(");
		// ...and the numeric arguments no longer call a to_string conversion:
		// the pattern/numeric call has no `${int|uint|float*}*_to_string`
		// around an interpolation site.
		const call = c.match(/_string_interpolate_[0-9]+_i+\([^;]*/)?.[0] ?? "";
		expect(call).not.toContain("_to_string(");
		// The C helper takes the typed parameters (long long / nomen_string).
		expect(c).toContain(
			"_string_interpolate_3_iis(nomen_string pattern, long long arg1, long long arg2, nomen_string arg3)",
		);
	});

	test("all-string interpolations keep the unsuffixed helper", () => {
		const parsed = parse_with_imports(
			`
var string a = "x"
var string b = "y"
Console.write("\\{a} and \\{b}\\n")
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64", audit: false }).code;
		expect(code).toContain("_string_interpolate_2:");
		expect(code).not.toContain("_string_interpolate_2_ss:");
	});

	test("the writer-form shape carries no intermediate malloc", () => {
		const parsed = parse_with_imports(
			`
var int i = 7
var uint64 u = 8
var float f = 1.25
Console.write("\\{i} \\{u} \\{f}")
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64", audit: false, optimize: true }).code;
		// The integer arguments are conversion-free: the only `<T>_to_string`
		// feeding the helper is the float's (its text is library code).
		const call_idx = code.indexOf("bl _string_interpolate_3_ius");
		expect(call_idx).toBeGreaterThan(-1);
		const before_call = code.slice(Math.max(0, call_idx - 400), call_idx);
		expect(before_call).not.toMatch(/bl \w*(int|uint64)\w*_to_string\b/);
		// The digit renderer lives in the helper (no per-argument allocation
		// for the integers).
		expect(code).toContain(".Lsi_digit_string_interpolate_3_ius_0");
	});
});

// ERRORS
describe("interpolate string errors", () => {
	test("undefined variable in interpolation", () => {
		const input = `
Console.write("\\{undefined_var}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Unknown value: undefined_var"))).toBe(
			true,
		);
	});

	test("invalid expression in interpolation", () => {
		const input = `
Console.write("\\{x +}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Unknown value: x"))).toBe(true);
	});

	test("nested interpolation", () => {
		const input = `
const x = 5
Console.write("\\{\\{x}}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Unknown value: \\"))).toBe(true);
	});

	test("empty interpolation", () => {
		const input = `
Console.write("\\{}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.some((e) => e.message.includes("Unknown value: }"))).toBe(true);
	});

	test("unclosed interpolation brace", () => {
		const input = `
Console.write("\\{x")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("interpolation with type mismatch", () => {
		const input = `
struct Point {
  x: int
  y: int
}

const p = Point { x: 1, y: 2 }
Console.write("\\{p}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("interpolation with division by zero", () => {
		const input = `
const x = 1
Console.write("\\{x / 0}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Parameter constraint not satisfied: divisor");
	});
});

describe("interp_method_ref", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	test("interpolating a method reference is a compile error", () => {
		const input = `import System
mv struct Counter {
  var int n = 0
  func count = (self, out int) { return self.n }
}
pub func main = () {
  const c = Counter()
  const sb = StringBuilder()
  Console.write("\\{c.count} \\{sb.length}")
}
`;
		const parsed = parse(input, system);
		const message = "A function value has no string form — call it with '()' to use its result";
		expect(parsed.errors.map((e) => [e.message, e.line])).toEqual([
			[message, 9],
			[message, 9],
		]);
	});

	test("calling the method inside the interpolation still works", () => {
		const input = `import System
pub func main = () {
  const sb = StringBuilder()
  Console.write("\\{sb.length()}")
}
`;
		expect(parse(input, system).errors).toEqual([]);
	});
});
