import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("string_concat_flatten");

// A string `+` chain builds its result in one allocation: the checker turns
// `a + ":" + b + "!"` into one `_string_interpolate_N` call (literals folded
// into the pattern) instead of one new string per `+`. Interpolation passes
// arguments that name a string as they are, without a `to_string()` copy.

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

describe("interpolation arguments", () => {
	const GREET = `
func greet = (string name, out string) {
	return "hello \\{name}!"
}
Console.write(greet("pat"))
`;

	test("c: a named string argument is passed without a copy", () => {
		const code = build_code(GREET, "c");
		const start = code.indexOf("nomen_string main_greet(");
		const body = code.slice(start, code.indexOf("\n}\n", start));
		expect(body).toContain("_string_interpolate_1(");
		expect(body).not.toContain("string_to_string");
		expect(body).not.toContain("free");
	});

	test("aarch64: a named string argument is passed without a copy", () => {
		const body = asm_body(build_code(GREET, "aarch64"), "main_greet");
		expect(body).toContain("bl _string_interpolate_1");
		expect(body).not.toContain("string_to_string");
		expect(body).not.toContain("free");
	});
});
