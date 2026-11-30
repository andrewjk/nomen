import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `Array.with(call(), n)` with no declared type infers its element from the
// call's result type. The argument isn't checked yet at that point, so the
// call used to bind to whichever `Array_*` mono was listed first (here
// `Array_int`, from the earlier `Array.with(0, 3)`) and failed to link.

test("Array.with infers its element from a call argument", async () => {
	await build_and_check_output(
		`import System

pub func main = () {
	const xs = Array.with(0, 3)
	const a = 42
	const f = Array.with(a.to_string(), 2)
	Console.write_line("\\{xs.length} \\{f.at_or(1, "none")} \\{f.length}")
}
`,
		"array_with_infer_call",
		"3 42 2\n",
		true,
		{ js: true, audit: true },
	);
});
