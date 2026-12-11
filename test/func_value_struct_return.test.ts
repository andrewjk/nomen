import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Calling a func value that returns a value struct. The callee writes its
// result through x8 (AAPCS64 indirect result), but on aarch64 the call
// loaded the code pointer into x8 and never pointed x8 at a result buffer,
// so the lambda wrote through a code address (SIGBUS). Covers a fresh
// result temp, a declaration that presets x8, and a capturing lambda.
test("func value returning a struct", async () => {
	const input = `import System

struct Stat {
	var count = 3
	var total = 4
}

func build = (func (out Stat) make, out int) {
	const s = make()
	return s.count + s.total
}

func twice = (func (out Stat) make, out int) {
	return make().count + make().total
}

pub func main = () {
	var extra = Stat()
	extra.count = 10
	Console.write_line("\\{build(() => Stat())} \\{twice(() => Stat())} \\{build(() => extra)}")
}
`;
	await build_and_check_output(input, "func_value_struct_return", "7 7 14\n", true, {
		audit: true,
		js: true,
	});
});
