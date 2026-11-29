import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A generic function's body is cloned for each specialization; the clone
// keeps each arm's pattern and guard (they used to be dropped, leaving a
// `case _ && …` arm as an unknown value `_`).

test("guards and range patterns in a generic function", async () => {
	await build_and_check_output(
		`
import System

func pick<T> = (T fallback, int n, out string) {
	return match n {
		case 0 -> "zero"
		case 1..=9 -> "small"
		case _ && n < 0 -> "negative"
		case _ -> "big"
	}
}

pub func main = () {
	Console.write_line("\\{pick(1, 0)} \\{pick(1, 5)} \\{pick(1, -3)} \\{pick(1, 50)}")
}
`,
		"match_patterns_generic",
		"zero small negative big\n",
		true,
		{ js: true, audit: true },
	);
});
