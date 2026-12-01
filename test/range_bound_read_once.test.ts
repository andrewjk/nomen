import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A range's end is read once, before the first pass, on every backend. The
// native backends used to re-read it each pass, so a body that pushed onto
// the list it measured ran on (C/aarch64) while JS ran the original count.
test("a range's end is read once, before the first pass", async () => {
	await build_and_check_output(
		`import System

pub func main = () {
	var xs = List<int>()
	xs.push(1)
	for i of 0..xs.length {
		xs.push(i)
	}
	var n = 3
	var count = 0
	for i of 0..n {
		n = n + 1
		count = count + 1
	}
	const k = 2
	for i of 0..k {
		count = count + 10
	}
	Console.write_line("\\{xs.length} \\{count} \\{n}")
}
`,
		"range_bound_read_once",
		"2 23 6\n",
		true,
		{ js: true, audit: true },
	);
});
