import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("char_literals");

describe("char literals", () => {
	// Escapes are two characters in the source: each of these places read the
	// literal its own way on aarch64, and a field default didn't build at all.
	batch.test(
		"escapes in field defaults, arrays, locals and returns",
		`
struct CharDefaults {
	var char plain = 'x'
	var char line = '\\n'
	var char tab = '\\t'
}

func pick_char = (int n, out char) {
	if n == 1 {
		return '\\n'
	}
	return '\\\\'
}

const defaults = CharDefaults()
var char[3] list = ['\\n', '\\\\', 'x']
var c = '\\n'
Console.write("\\{defaults.plain as int} \\{defaults.line as int} \\{defaults.tab as int} ")
Console.write("\\{list.at(0) as int} \\{list.at(1) as int} \\{list.at(2) as int} ")
Console.write("\\{pick_char(1) as int} \\{pick_char(2) as int} \\{c as int} ")
c = '\\r'
Console.write("\\{c as int}")
`,
		"char_escapes",
		"120 10 9 10 92 120 10 92 10 13",
	);

	batch.test(
		"compares and ranges at their ends",
		`
func classify_char = (char c, out int) {
	if c == '\\n' {
		return 1
	}
	if '\\t' == c {
		return 2
	}
	if c >= 'a' && c <= 'z' {
		return 3
	}
	if c < '0' || c > '9' {
		return 4
	}
	return 5
}

const text = "\\n\\taz\`09/: ~é"
for i of 0..text.length {
	Console.write("\\{classify_char(text.at(i))}")
}
`,
		"char_ranges",
		"1233455444444",
	);

	test("aarch64: a letter test is one compare with an immediate", () => {
		const parsed = parse_raw(
			`
import System
func is_lower = (char c, out bool) {
	if c >= 'a' && c <= 'z' {
		return true
	}
	return false
}
pub func main = (Init init) {
	Console.write("\\{is_lower(init.args.at(0).at_or(0, 'x'))}")
}
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64" }).code;
		const start = code.indexOf("\nis_lower:\n");
		const body = code.slice(start, code.indexOf("\nret\n", start));
		expect(body).toMatch(/sub x\d+, x\d+, #97\n\s*cmp x\d+, #25/);
	});
});
