import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("foreign");

// `foreign func` declarations map a body-less Nomen function onto a C
// library symbol. The core library uses them for strdup (String.to_string),
// among others; these tests exercise the foreign path end to
// end on both backends.

describe("foreign functions", () => {
	{
		const input = `import System
foreign func atoll = (string s, out int)
pub func main = () {
	const string digits = "41"
	Console.write("\\{atoll(digits) + 1}")
}
`;
		const expected = "42";
		batch.test(
			"a foreign declared in user code (string param, int return)",
			input,
			"foreign_atoll",
			expected,
			{ raw: true },
		);
	}

	{
		const input = `
const string original = "owned copy"
const string copy = original.to_string()
Console.write(copy)
Console.write("\\{copy.length}")
`;
		const expected = "owned copy10";
		batch.test(
			"foreign returning a string re-wraps the fat pair (strdup via to_string)",
			input,
			"foreign_strdup",
			expected,
		);
	}

	{
		const input = `
const float r = Math.sqrt(4.0)
const float l = Math.log(1.0)
Console.write("\\{r}")
Console.write("\\n")
Console.write("\\{l}")
`;
		const expected = "2.0\n0.0";
		batch.test(
			"method externs marshal sole float params (Math.sqrt/log)",
			input,
			"foreign_sqrt_log",
			expected,
		);
	}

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

	// A C `int` result defines only the low 32 bits of x0 on aarch64: an
	// `out int32` foreign widens it, so a negative result reads as negative.
	batch.test(
		"a narrow foreign result is sign-extended",
		`
foreign func strcmp = (string a, string b, out int32)
const lt = strcmp("apple", "banana")
const gt = strcmp("banana", "apple")
Console.write("\\{lt < 0} \\{gt > 0} \\{strcmp("x", "x") == 0} \\{(lt as int) < 0}")
`,
		"foreign_narrow_return",
		"true true true true",
	);
	// A narrow result (a C `int` as `out int32`) called directly (a
	// pass-through foreign) gets its `sxtw` folded at the call site, so the
	// extension still runs without the adapter's call/frame; the negative
	// `abs` result proves it isn't left in the low half only.
	batch.test(
		"a direct narrow-result foreign call extends its result at the call site",
		`
foreign func abs = (int n, out int32)
const a = abs(-7)
const b = abs(9)
Console.write("\\{a} \\{b} \\{a > 0} \\{b > 0} \\{(a as int) == 7}")
`,
		"foreign_narrow_direct",
		"7 9 true true true",
	);

	// A loop variable kept in a register is loaded from its slot with the
	// slot's sign: `ldr w` zero-extended the -1, and `c >= 0` held.
	batch.test(
		"a negative int32 loop variable stays negative in its register",
		`
foreign func strcmp = (string a, string b, out int32)
var n = 0
var c = strcmp("apple", "banana")
while c >= 0 && c != 10 {
	n += 1
	c = strcmp("x", "y")
}
Console.write("\\{n} \\{c < 0}")
`,
		"foreign_negative_loop_var",
		"0 true",
	);

	// The C backend gets a libc function's prototype from its header (variadic
	// `open` needs the real one), whether or not the program uses the System
	// code that includes it.
	batch.test(
		"foreign funcs from headers the generated C doesn't include",
		`import System

foreign func kill = (int32 pid, int32 sig, out int32)
foreign func getpid = (out int32)
foreign func open = (string path, int32 flags, int32 mode, out int32)
foreign func strcasecmp = (string a, string b, out int32)
foreign func inet_addr = (string address, out uint32)

pub func main = () {
	const own = kill(getpid(), 0)
	const missing = open("/nomen/no/such/file", 0, 0)
	const order = strcasecmp("Apple", "BANANA") < 0
	Console.write_line("\\{own} \\{missing} \\{order} \\{inet_addr("1.0.0.0")}")
}
`,
		"foreign_other_headers",
		"0 -1 true 1\n",
		{ raw: true },
	);

	// Any other symbol is called as the Nomen declaration describes it.
	batch.test(
		"foreign funcs no known header declares",
		`import System

foreign func basename = (string path, out string)
foreign func flock = (int32 fd, int32 operation, out int32)

struct Paths {
	var int n
	foreign func dirname = (string path, out string)
	pub func parent = (self, string path, out string) {
		return Paths.dirname(path)
	}
}

pub func main = () {
	const base = basename("/tmp/a/b.txt")
	const paths = Paths(1)
	Console.write_line("\\{base} \\{base.length} \\{flock(-1, 8)} \\{paths.parent("/tmp/a/b.txt")}")
}
`,
		"foreign_no_header",
		"b.txt 5 -1 /tmp/a\n",
		{ raw: true },
	);

	// Float arguments travel in d/s registers, counted apart from the int ones.
	batch.test(
		"float, float32 and mixed arguments reach their own registers",
		`
foreign func fma = (float a, float b, float c, out float)
foreign func fmaf = (float32 a, float32 b, float32 c, out float32)
foreign func ldexp = (float x, int32 n, out float)
foreign func fmodf = (float32 a, float32 b, out float32)
func two = (out float) {
	return 2.0
}
const x = 3.0
Console.write("\\{fma(two(), x, 1.0)} \\{fmaf(1.5, 2.0, 0.25)} \\{ldexp(1.5, 4)} \\{fmodf(7.5, 2.0)} \\{fma(x, fma(x, x, 1.0), two())}")
`,
		"foreign_float_args",
		`7.0 3.25 24.0 1.5 32.0`,
	);
});
