import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A range with runtime bounds used as an array value (`return lo .. hi`,
// `const b = lo .. 8`, a call argument) used to fail on aarch64 with
// "asm: unparseable instruction — /* dynamic range */" (and built `{lo..hi}`
// on C). The checker now builds it with `System::range_array`.

test("arrays built from runtime-bound ranges", async () => {
	await build_and_check_output(
		`import System

func span = (int lo, int hi, out Array<int>) {
	return lo .. hi
}

func sum = (Array<int> xs, out int) {
	var total = 0
	for v of xs {
		total += v
	}
	return total
}

pub func main = () {
	const a = span(2, 6)
	var total = 0
	for v of a {
		total += v
	}
	const n = a.length
	var lo = 1
	lo += n
	const b = lo .. 8
	Console.write_line("\\{a.length} \\{a.at_or(0, -1)} \\{total} \\{b.length} \\{b.at_or(0, -1)}")
	var c = n .. lo + 3
	if c.length > 0 {
		c.set(0, 9)
	}
	const empty = span(6, 2)
	Console.write_line("\\{sum(lo .. 8)} \\{c.at_or(0, -1)} \\{c.length} \\{empty.length}")
}
`,
		"dynamic_range_array",
		"4 2 14 3 5\n18 9 4 0\n",
		true,
		{ js: true, audit: true },
	);
});
