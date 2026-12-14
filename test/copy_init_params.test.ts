import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";

const batch = output_batch("copy_init_params");

// A struct whose written `#init`s all take other parameters still gets a
// synthesized `copy()` (on aarch64, C (audit leak-checked) and JS): the copy
// builds its value with a private field-wise constructor instead of re-running
// the user's `#init`, so `Array.copy()`, `Array.with`, `set`, `+` and `*`
// work on it too.

const prelude = `import System

mv struct S {
	mv string s
	var int k
	var Array<int> xs = Array.with(0, 2)

	#init = (ref self, int n) {
		self.s = "x" + "y"
		self.k = n
	}
}

mv struct Outer {
	mv S inner
	mv string name
}

func show = (Array<S> a) {
	for e of a {
		Console.write("\\{e.s}\\{e.k}\\{e.xs.length} ")
	}
}
`;

async function run(name: string, body: string, expected: string): Promise<void> {
	await build_and_check_output(
		`${prelude}
func run = () {
${body}
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
		name,
		expected,
		true,
		{ js: true, audit: true },
	);
}

test("copy() skips the user's #init", async () => {
	await run(
		"copy_init_params_copy",
		`	var a = S(3)
	var b = a.copy()
	b.k = 4
	b.s = "q" + "r"
	Console.write("\\{a.s}\\{a.k} \\{b.s}\\{b.k} ")`,
		"xy3 qr4 \n",
	);
});

test("a nested struct field copies through it", async () => {
	await run(
		"copy_init_params_nested",
		`	var t = Outer(S(4), "n" + "m")
	const u = t.copy()
	t.inner.k = 6
	Console.write("\\{u.inner.k}\\{u.inner.s}\\{u.name} \\{t.inner.k} ")`,
		"4xynm 6 \n",
	);
});

test("Array.copy, with and set copy the elements", async () => {
	await run(
		"copy_init_params_array",
		`	var a = Array.with(S(1), 2)
	const b = a.copy()
	a.set(0, S(5))
	show(a)
	show(b)`,
		"xy52 xy12 xy12 xy12 \n",
	);
});

test("+ and * copy the elements", async () => {
	await run(
		"copy_init_params_ops",
		`	var a = Array.with(S(1), 1)
	show(a + a)
	show(a * 2)`,
		"xy12 xy12 xy12 xy12 \n",
	);
});

batch.test(
	"an #init with the fields' own parameter types",
	`import System

mv struct N {
	mv string s

	#init = (ref self, string name) {
		self.s = name + "!"
	}
}

func run = () {
	var a = N("a" + "b")
	const b = a.copy()
	var xs = Array.with(N("c"), 2)
	const ys = xs.copy()
	xs.set(0, N("d"))
	Console.write("\\{a.s} \\{b.s} ")
	for y of ys {
		Console.write("\\{y.s} ")
	}
	Console.write("\\{xs.at(0).s}")
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
	"copy_init_params_matching",
	"ab! ab! c! c! d!\n",
	{ raw: true, js: true },
);

test("the field-wise constructor is not callable", () => {
	const system = get_library(path.resolve("core"));
	const errors = parse(
		`${prelude}
pub func main = () {
	const a = S("a", 1)
}
`,
		system,
		undefined,
		{ allow_internal: true },
	).errors.map((e) => e.message);
	expect(errors).toEqual(["Too many parameters for function: S"]);
});
