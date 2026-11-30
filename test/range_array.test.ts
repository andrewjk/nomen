import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// An array built from a range (`var a = 0 .. 3`) on every backend. On JS it
// used to lower to `__skip("expression range")`, so any read threw; on
// aarch64 a `var` range sat in read-only data, so a write crashed.

test("arrays built from ranges", async () => {
	await build_and_check_output(
		`import System

pub func main = () {
	const a = 2 .. 5
	var total = 0
	for v of a {
		total += v
	}
	var b = 0 .. 4
	b.set(3, 9)
	Console.write_line("\\{a.length} \\{a.at(0)} \\{total} \\{b.at(3)} \\{b.at_or(2, 0)}")
}
`,
		"range_array",
		"3 2 9 9 2\n",
		true,
		{ js: true, audit: true },
	);
});
