import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("char_class");

describe("char classification helpers", () => {
	batch.test(
		"is_digit and is_alpha are ASCII-only",
		`
var char zero = '0'
var char nine = '9'
var char slash = '/'
var char colon = ':'
var char upper = 'Z'
var char lower = 'z'
var char at = '@'
var char bracket = '['
Console.write("\\{zero.is_digit()} \\{nine.is_digit()} \\{slash.is_digit()} \\{colon.is_digit()}\\n")
Console.write("\\{upper.is_alpha()} \\{lower.is_alpha()} \\{at.is_alpha()} \\{bracket.is_alpha()}\\n")
Console.write("\\{upper.is_digit()} \\{slash.is_alpha()}\\n")
`,
		"char_digit_alpha",
		"true true false false\ntrue true false false\nfalse false\n",
		{ js: true },
	);

	batch.test(
		"is_ascii_space covers tab..CR and space",
		`
var char space = ' '
var char tab = '\\t'
var char nl = '\\n'
var char cr = '\\r'
var char x = 'x'
Console.write("\\{space.is_ascii_space()} \\{tab.is_ascii_space()} \\{nl.is_ascii_space()} \\{cr.is_ascii_space()} \\{x.is_ascii_space()}\\n")
`,
		"char_ascii_space",
		"true true true true false\n",
		{ js: true },
	);

	batch.test(
		"is_alphanumeric joins the two",
		`
var char d = '7'
var char a = 'Q'
var char s = '-'
Console.write("\\{d.is_alphanumeric()} \\{a.is_alphanumeric()} \\{s.is_alphanumeric()}\\n")
`,
		"char_alphanumeric",
		"true true false\n",
		{ js: true },
	);

	batch.test(
		"string trim uses the shared classifier",
		`
Console.write("[" + "  hi  ".trim() + "]\\n")
Console.write("[" + "\\t\\n\\r hi \\013\\014".trim() + "]\\n")
`,
		"char_trim_shared",
		"[hi]\n[hi]\n",
	);
});
