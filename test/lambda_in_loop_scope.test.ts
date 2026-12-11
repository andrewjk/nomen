import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A lambda written inside a loop body. Loops push the enclosing scope onto
// the outer-frame stack, and the lambda's body (built as a nested function)
// kept that stack, so on aarch64 its return destroyed the enclosing
// function's locals, addressed as globals: the link failed with an
// undefined symbol for the local's name.
test("lambda inside a loop body", async () => {
	const input = `import System

func pick = (func (out int) make, out int) {
	return make()
}

pub func main = () {
	var counts = List<int>()
	var names = List<string>()
	var i = 0
	while i < 3 {
		const n = pick(() => i * 2)
		counts.push(n)
		names.push(n.to_string())
		i += 1
	}
	for j of [0, 1] {
		counts.push(pick(() => j + 100))
	}
	Console.write_line("\\{counts.length} \\{counts.at_or(2, -1)} \\{counts.at_or(4, -1)} \\{names.length}")
}
`;
	await build_and_check_output(input, "lambda_in_loop_scope", "5 4 101 3\n", true, {
		audit: true,
		js: true,
	});
});
