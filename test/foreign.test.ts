import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";

const batch = output_batch("foreign");

// `foreign func` declarations map a body-less Nomen function onto a C
// library symbol. The core library uses them for atoi (Init.parse_int) and
// strdup (String.to_string); these tests exercise the foreign path end to
// end on both backends.

describe("foreign functions", () => {
	test("library foreign callable from user code (string param, int return)", async () => {
		const input = `import System
pub func main = () {
	const string digits = "41"
	Console.write("\\{parse_int(digits) + 1}")
}
`;
		const expected = "42";
		await build_and_check_output(input, "foreign_atoi", expected, true);
	});

	test("foreign returning a string re-wraps the fat pair (strdup via to_string)", async () => {
		const input = `
const string original = "owned copy"
const string copy = original.to_string()
Console.write(copy)
Console.write("\\{copy.length}")
`;
		const expected = "owned copy10";
		await build_and_check_output(input, "foreign_strdup", expected);
	});

	test("method externs marshal sole float params (Math.sqrt/log)", async () => {
		const input = `
const float r = Math.sqrt(4.0)
const float l = Math.log(1.0)
Console.write("\\{r}")
Console.write("\\n")
Console.write("\\{l}")
`;
		const expected = "2.0\n0.0";
		await build_and_check_output(input, "foreign_sqrt_log", expected);
	});

	// A plain \`out string\` result is the C function's memory (getenv's
	// environment), so the adapter copies it; NULL reads as "".
	batch.test(
		"a program declares its own foreign funcs",
		`import System

foreign func getpid = (out int)
foreign func strlen = (string s, out int)
foreign func getenv = (string name, out string)

pub func main = () {
	const same = getpid() == Process.id()
	const home = getenv("HOME")
	const missing = getenv("NOMEN_SURELY_UNSET_VAR")
	Console.write_line("\\{same} \\{Process.parent_id() > 0} \\{strlen("hello")} \\{home.length > 0} [\\{missing}]")
}
`,
		"foreign_user",
		"true true 5 true []\n",
		{ raw: true },
	);

	// A foreign func declared inside a function body: its adapter is hoisted
	// out like any nested function (aarch64 once built it mid-body, where its
	// `ret` ended the enclosing function).
	batch.test(
		"foreign funcs declared inside a function",
		`
foreign func getpid = (out int)
foreign func strlen = (string s, out int)
foreign func getenv = (string name, out string)
const same = getpid() == Process.id()
const home = getenv("HOME")
Console.write("\\{same} \\{strlen("hello")} \\{home.length > 0} after")
`,
		"foreign_nested",
		"true 5 true after",
	);
});
