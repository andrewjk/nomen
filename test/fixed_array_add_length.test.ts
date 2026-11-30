import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `a + b` / `a.add(b)` of fixed-size arrays has a known length (the sum), so
// indexing the result verifies. The operands are hoisted into temps typed
// without a length, which used to fail with "Parameter constraint cannot be
// verified".
test("adding fixed-size arrays keeps the summed length", async () => {
	await build_and_check_output(
		`import System

pub func main = () {
	const a = [1, 2, 3]
	const b = [4, 5]
	const c = a + b
	const d = a.add(b)
	Console.write_line("\\{c.length} \\{c.at(4)} \\{d.at(3)} \\{(a + a).at(5)}")
}
`,
		"fixed_array_add_length",
		"5 5 4 3\n",
		true,
		{ js: true, audit: true },
	);
});
