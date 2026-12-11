import { expect, describe, test } from "vite-plus/test";

import tokenize from "../src/tokenize";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// The tokenizer consumes escape pairs left-to-right, so a literal backslash
// (`\\`) can sit next to braces, brackets, and quotes without mis-tokenizing:
// `\\{` is NOT an interpolation start and `\\"` does NOT escape the closing
// quote. Char literals decode escape pairs the same way (`'\\'`, `'\n'`).
// String.raw is used throughout so expected values need no extra escaping.

describe("string and char escape pairing", () => {
	test("escaped backslash before a brace is not interpolation", () => {
		// nomen source: "\\{code}" (one escaped backslash, then {code})
		const toks = tokenize(String.raw`"\\{code}"`);
		expect(toks.map((t) => t.value)).toEqual([String.raw`"\\{code}"`]);
		expect(toks.some((t) => t.value === String.raw`\{`)).toBe(false);
	});

	test("escaped backslash before the closing quote ends the string", () => {
		// nomen source: "a\\"
		const toks = tokenize(String.raw`"a\\"`);
		expect(toks.map((t) => t.value)).toEqual([String.raw`"a\\"`]);
	});

	test("escaped quote before an interpolation", () => {
		// nomen source: " start=\"\{n}\"" — the catastrophic case: a string
		// fragment, one interpolation, and a closing fragment.
		const toks = tokenize(String.raw`" start=\"\{n}\""`);
		const values = toks.map((t) => t.value);
		expect(values.filter((v) => v === String.raw`\{`).length).toBe(1);
		expect(values[0].startsWith(String.raw`"`)).toBe(true);
		expect(values[values.length - 1].endsWith(String.raw`"`)).toBe(true);
	});

	test("odd backslash runs interpolate; even runs do not", () => {
		// odd: "\\\{y}" interpolates; even: "\\\\{z}" is one literal token.
		const odd = tokenize(String.raw`"\\\{y}"`);
		expect(odd.some((t) => t.value === String.raw`\{`)).toBe(true);
		const even = tokenize(String.raw`"\\\\{z}"`);
		expect(even.length).toBe(1);
		expect(even.some((t) => t.value === String.raw`\{`)).toBe(false);
	});

	test("char literals consume escape pairs", () => {
		expect(tokenize(String.raw`'\\'`).map((t) => t.value)).toEqual([String.raw`'\\'`]);
		expect(tokenize(String.raw`'\n'`).map((t) => t.value)).toEqual([String.raw`'\n'`]);
		expect(tokenize(String.raw`'h'`).map((t) => t.value)).toEqual([String.raw`'h'`]);
	});

	test("end-to-end: escape runs decode identically on both backends", async () => {
		const input = String.raw`
import System

pub func main = (Init init) {
	var string a = "\\{code}"
	var string b = "a\\"
	var string c = "\\[x]"
	var string e = "a\\nb"
	var string f = "line1\nline2"
	var char nl = '\n'
	var char bs = '\\'
	Console.write("a=[" + a + "]\n")
	Console.write("b=[" + b + "]\n")
	Console.write("c=[" + c + "]\n")
	Console.write("e=[" + e + "]\n")
	Console.write("f=[" + f + "]\n")
	Console.write("nl=\{nl as int} bs=\{bs as int}\n")
	Console.write("done\n")
}
`.trimStart();
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		await build_and_check_output(
			input,
			"string_escape_runs",
			"a=[\\{code}]\nb=[a\\]\nc=[\\[x]]\ne=[a\\nb]\nf=[line1\nline2]\nnl=10 bs=92\ndone\n",
			true,
		);
	});
});

describe("hex escapes do not glue across the following character", () => {
	// The emitters re-encode `\xHH` as 3-digit octal (capped at 3 digits in
	// both C and GAS, so the encoding is self-terminating). Without it,
	// `"\x01AMP"` decoded as `\x01A` + `MP` (0x1A, 'M', 'P') — length 3.
	test("\\x01AMP decodes as 0x01 'A' 'M' 'P' (both backends)", async () => {
		const input = String.raw`
import System

pub func main = (Init init) {
	const string blob = "\x01AMP"
	Console.write("\{blob.length} \{blob.at(1) as int} \{blob.at(2) as int} \{blob.at(3) as int}\n")
}
`.trimStart();
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		await build_and_check_output(input, "string_hex_escape_boundary", "4 65 77 80\n", true);
	});
});

// `\a` (bell) and `\v` have no GAS spelling and `\a` none in JS (where it
// reads as a plain "a"): the emitters re-encode them as byte escapes. An
// escaped backslash before an `x` (`\\x41`) stays two characters.
describe("bell and vertical tab escapes", () => {
	test("\\a and \\v reach the program as bytes 7 and 11 (all backends)", async () => {
		const input = String.raw`
import System

pub func main = (Init init) {
	const s = "\a\v\\x41"
	Console.write("\{s.length} \{s.at(0) as int} \{s.at(1) as int} \{s.at(3) as int}\n")
}
`.trimStart();
		await build_and_check_output(input, "string_bell_escape", "6 7 11 120\n", true, {
			js: true,
		});
	});
});

// A string that reaches a line break without its closing quote used to run
// on silently: inside a call it surfaced as "Expected )" past the end of the
// file, and as an arrow body it swallowed the next lines' tokens. It's now an
// error at the opening quote. The multiline form (each following line starts
// with `"`) is unchanged.
describe("unterminated strings", () => {
	const unterminated = (source: string) =>
		parse_raw(source)
			.errors.filter((e) => e.message.startsWith("Unterminated string"))
			.map((e) => [e.line, e.column]);

	test("a line break inside a call's string argument", () => {
		expect(unterminated('Console.write_line("a b\n  c d")\n')).toEqual([
			[1, 20],
			[2, 6],
		]);
	});

	test("a line break in an arrow body's string", () => {
		const source = 'func t = (out string) => "line one\nfunc u = () {}\n';
		expect(unterminated(source)).toEqual([[1, 26]]);
	});

	test("end of file inside a string, with or without an interpolation", () => {
		expect(unterminated('const s = "abc')).toEqual([[1, 11]]);
		expect(unterminated('const s = "a\\{1}\nconst t = 2\n')).toEqual([[1, 11]]);
	});

	test("multiline strings still parse", () => {
		const source = 'const m =\n\t"one\n\t"two\n\t"three\nconst n = "a\n\t"b" + "c"\n';
		expect(parse_raw(source).errors).toEqual([]);
	});
});
