import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A loop accumulator promoted into a register outside the destination-hint
// pools (`x8` here) lost its write-back on aarch64 when its RHS was too big
// for the int-tree fast path: the unset hint read as "consumed", so the new
// total stayed in x0 and `f` returned the initial 0. The calls go through a
// function value so `f` runs as a real call instead of being inlined.
test("a promoted loop accumulator keeps its write-back", async () => {
	await build_and_check_output(
		`import System

func f = (int base, int off, out int) {
	var int total = 0
	var int i = 0
	while i < 4 {
		total = total + (base + off + i) + (base + off + i + 1)
		i += 1
	}
	return total
}

func g = (out int) {
	var int total = 0
	var int i = 0
	while i < 5 {
		total = total + (i + 1) + (i + 2)
		i += 1
	}
	return total
}

pub func main = () {
	const ff = f
	const gg = g
	Console.write_line("\\{ff(1, 0)} \\{gg()}")
}
`,
		"loop_accumulator_writeback",
		"24 35\n",
		true,
		{ js: true },
	);
});
