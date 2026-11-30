import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A fixed-size local with no initializer starts with zeroed elements. It used
// to be an uninitialized pointer on C (a crash on the first store), stale
// stack on aarch64, and an empty array on JS.
test("an uninitialized fixed-size array starts zeroed", async () => {
	await build_and_check_output(
		`import System

pub func main = () {
	var int[3] a
	var bool[2] flags
	var string[2] names
	a.set(1, 5)
	names.set(1, "x")
	Console.write_line("\\{a.at(0)} \\{a.at(1)} \\{a.at(2)} \\{flags.at(1)} [\\{names.at(0)}] \\{names.at(1)}")
}
`,
		"fixed_array_zero_init",
		"0 5 0 false [] x\n",
		true,
		{ js: true, audit: true },
	);
});
