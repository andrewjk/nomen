import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("string_concat");

// Runtime string concatenation. Literal + literal is constant-folded, but
// concatenation involving variables or function results must run at runtime.

describe("string concat runtime", () => {
	batch.test(
		"concat variable with literal",
		`
var string s = "hello"
var string r = s + " world"
Console.write(r)
`,
		"concat_var_literal",
		"hello world",
	);

	batch.test(
		"concat two function results",
		`
func nt = (int code, out string) {
	if code == 0 { return "A" }
	if code == 1 { return "C" }
	if code == 2 { return "T" }
	return "G"
}

var string r = nt(0) + nt(1)
Console.write(r)
`,
		"concat_two_calls",
		"AC",
	);

	// Owned-string expression temporaries (concat, interpolation, or a call
	// returning a fresh heap string) consumed inline — as a call argument or
	// an operator operand — must be freed when the consuming statement
	// completes. build_and_check_output asserts audit cleanliness (alloc/free
	// balance) on BOTH backends, which is the regression: the aarch64 backend
	// leaked these temps.
	// per iteration: 6 + 3 + 1 + 1 + 1 + 1 + 3 + 1 + 1 = 18; i==0 adds
	// nothing extra here; 3 iterations = 54... plus the first-iteration
	// interpolation-free shapes keep it deterministic.
	batch.test(
		"owned string temps consumed inline do not leak (audit)",
		`
func render = (string a, out string) {
	return "v:" + a
}

func length_of = (string s, out int) {
	return s.length
}

var int n = 0
var int i = 0
while i < 3 {
	// owned expression as a call argument
	n = n + length_of(" " + "hello")
	n = n + length_of(render("a"))
	// owned expression as a comparison operand
	if render("b") == "v:b" { n = n + 1 }
	if " " + "z" == " z" { n = n + 1 }
	if render("x").length > 1 { n = n + 1 }
	if render("p") == render("p") { n = n + 1 }
	// parenthesized (grouped) owned operands
	n = n + length_of(("a" + "b") + "c")
	if ("a" + "b") + "c" == "abc" { n = n + 1 }
	if "abc" == "a" + "bc" { n = n + 1 }
	i = i + 1
}
Console.write("\\{n}")
`,
		"concat_owned_temps_no_leak",
		"54",
	);

	// `!=` with a heap-temp operand dispatches to the string's `eq` and must
	// invert the result — the spill-and-free path on the C backend used to
	// drop the inversion (aarch64 was correct).
	batch.test(
		"ne with owned call operand inverts (audit)",
		`
func render = (string a, out string) {
	return "v:" + a
}

var int hits = 0
var int i = 0
while i < 2 {
	if render("b") != "x" {
		hits = hits + 1
	}
	i = i + 1
}
Console.write("\\{hits}")
`,
		"concat_ne_owned_operand",
		"2",
	);
});

describe("temp_string_chain", () => {
	describe("methods chained on a temporary string", () => {
		// `text.to_string().split(...)` on aarch64: `split` returns its List through
		// x8, and building the receiver (a `string_copy` call) clobbered x8 after it
		// was set. The argument case (`split(sep.to_string())`) is the same hazard.
		batch.test(
			"split, substring and replace_all on a temporary",
			`import System

func count = (view string text, out int) {
	const lines = text.to_string().split("\\n")
	return lines.length
}

func parts = (string auth, out int) {
	const n = auth.length
	const p = auth.substring(7, n).split(".")
	return p.length
}

func clean = (view string text, out string) {
	return text.to_string().replace_all("a", "b").replace_all("c", "d")
}

func by_arg = (string text, view string sep, out int) {
	const p = text.split(sep.to_string())
	return p.length
}

pub func main = () {
	Console.write_line("\\{count("a\\nb\\nc")} \\{parts("Bearer x.y.z")} \\{clean("abcabc")} \\{by_arg("a-b", "-")}")
}
`,
			"temp_string_chain",
			"3 3 bbdbbd 2\n",
			{ raw: true, js: true },
		);
	});
});

// A string `+` chain builds its result in one allocation: the checker turns
// `a + ":" + b + "!"` into one `_string_interpolate_N` call (literals folded
// into the pattern) instead of one new string per `+`.

function build_code(source: string, arch: "c" | "aarch64"): string {
	const parsed = parse_with_imports(source, { arch });
	expect(parsed.errors).toEqual([]);
	return build(parsed.root, { arch, audit: false }).code;
}

/** The asm body of `label` up to its first `ret` (these functions have
 *  no early returns). */
function asm_body(code: string, label: string): string {
	const start = code.indexOf(`\n${label}:\n`);
	expect(start).toBeGreaterThanOrEqual(0);
	const end = code.indexOf("\nret\n", start);
	expect(end).toBeGreaterThan(start);
	return code.slice(start, end);
}

const CHAINS = `
mv struct Person {
	mv string name
	var int age
}

func make = (int n, out string) {
	return "made" * n
}

func grow = (ref string s, out int) {
	s = s + "-grown"
	return 1
}

func show = (string a, string b, string c, out string) {
	return a + ":" + b + ":" + c + "!"
}

var s = "abc"
const p = Person("pat", 30)
const n = 42
Console.write(show("a", "bb", "ccc") + "\\n")
Console.write("name " + p.name + " age " + n.to_string() + "\\n")
Console.write(make(2) + "|" + make(1) + "|" + s + "\\n")
Console.write(s + "|" + make(1) + "|" + s + "\\n")
var t = s + "-" + s.to_string() + "-" + "\\{n}"
t = t + "+" + t + "+" + t
Console.write(t + "\\n")
var acc = ""
for i of 0 .. 3 {
	acc = acc + i.to_string() + ","
}
Console.write(acc + "\\n")
Console.write("100%" + s + "%s" + s + "\\n")
const total = s + "1" + s + "2" + s + "3" + s + "4" + s + "5" + s + "6" + s + "7" + s + "8"
Console.write(total + "\\n")
const before = s + "<" + s + ">" + grow(ref s).to_string() + s
Console.write(before + "\\n")
Console.write("plain \\{s} field \\{p.name} again \\{s}\\n")
Console.write("order \\{s} \\{grow(ref s)} \\{s}\\n")
`;

describe("string + chains", () => {
	batch.test(
		"chains print the same text (both backends, audit on)",
		CHAINS,
		"string_concat_flatten",
		"a:bb:ccc!\n" +
			"name pat age 42\n" +
			"mademade|made|abc\n" +
			"abc|made|abc\n" +
			"abc-abc-42+abc-abc-42+abc-abc-42\n" +
			"0,1,2,\n" +
			"100%abc%sabc\n" +
			"abc1abc2abc3abc4abc5abc6abc7abc8\n" +
			"abc<abc>1abc-grown\n" +
			"plain abc-grown field pat again abc-grown\n" +
			"order abc-grown 1 abc-grown-grown\n",
	);

	batch.test(
		"chains and interpolation inside a generic struct's methods",
		`
struct Holder<T> {
	var T value

	pub func tag = (string s, out string) {
		return s + "!"
	}

	pub func show = (self, string a, out string) {
		const s = Holder.tag("hi")
		return a + ":" + s + ":" + a + " \\{s}"
	}
}

const h = Holder<int>(1)
Console.write(h.show("x") + "\\n")
`,
		"string_concat_flatten_generic",
		"x:hi!:x hi!\n",
	);

	const SHOW = `
func show = (string a, string b, string c, out string) {
	return a + ":" + b + ":" + c + "!"
}
Console.write(show("a", "bb", "ccc"))
`;

	test("c: a chain is one call with the literals in its pattern", () => {
		const code = build_code(SHOW, "c");
		const start = code.indexOf("nomen_string main_show(");
		const body = code.slice(start, code.indexOf("\n}\n", start));
		expect(body).toContain('_string_interpolate_3(nomen_str_lit("%s:%s:%s!", 9), a, b, c)');
		expect(body).not.toContain("string_add");
		expect(body).not.toContain("free");
	});

	test("aarch64: a chain is one call", () => {
		const body = asm_body(build_code(SHOW, "aarch64"), "main_show");
		expect(body.match(/bl _string_interpolate_3/g)?.length).toBe(1);
		expect(body).not.toContain("string_add");
		expect(body).not.toContain("free");
	});
});
