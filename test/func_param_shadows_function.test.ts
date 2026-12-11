import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A zero-argument func parameter (`func (out int) make`) shadows a free
// function of the same name. The shadowing check only matched signatures
// with parameters, so `make()` resolved to the free `make(int)` ("Parameters
// missing for function: make"), and the C closure call took that
// function's parameter list. A program with its own `make` broke
// `Map.get_or_insert`, whose parameter has that name.
test("func param shadows a same-named function", async () => {
	const input = `import System

func make = (int i, out int) {
	return i
}

func run = (func (out int) make, out int) {
	return make()
}

pub func main = () {
	var groups = Map<int, List<int>>()
	ref g = groups.get_or_insert(1, () => List<int>())
	g.push(make(3))
	Console.write_line("\\{run(() => 5)} \\{make(2)} \\{groups.get_or_panic(1).length}")
}
`;
	await build_and_check_output(input, "func_param_shadows_function", "5 2 1\n", true, {
		audit: true,
		js: true,
	});
});
