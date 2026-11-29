import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `var b = a.copy()` of a fixed-size array (a local or an inline field) used
// to type `b` with no known length, so `b.at(2)` failed "Parameter
// constraint cannot be verified" despite `copy`'s `out.length ==
// self.length` contract.

test("copy of a fixed-size array keeps its length", async () => {
	await build_and_check_output(
		`import System

struct H {
	var int[3] xs
}

pub func main = () {
	const a = [1, 2, 3]
	var b = a.copy()
	b.set(2, 7)
	const h = H([4, 5, 6])
	const c = h.xs.copy()
	Console.write_line("\\{a.at(2)} \\{b.at(2)} \\{b.length} \\{c.at(2)}")
}
`,
		"fixed_array_copy",
		"3 7 3 6\n",
		true,
		{ js: true, audit: true },
	);
});
