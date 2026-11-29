import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A raw `T[]` parameter takes its compile-time length from its callers. A
// function nobody calls has none, and its `for v of xs` loop used to crash
// the C build (it read the missing length).

test("an uncalled function can loop over a raw array param", async () => {
	await build_and_check_output(
		`import System

func sum = (int[] xs, out int) {
	var s = 0
	for v of xs {
		s += v
	}
	return s
}

func total = (float[] xs, out float) {
	var s = 0.0
	for v of xs {
		s += v
	}
	return s
}

pub func main = () {
	Console.write_line("ok")
}
`,
		"uncalled_array_param_loop",
		"ok\n",
		true,
		{ js: true, audit: true },
	);
});
