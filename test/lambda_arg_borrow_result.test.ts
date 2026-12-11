import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A `ref out string` call that takes a string-returning lambda argument.
// Building the lambda left "the last result is a heap string" set (a
// closure's string return is heap), and on aarch64 that leaked to the
// enclosing call, so its borrowed result was freed as if owned: the
// stored string was freed each loop iteration (an audit stale free).
test("borrowed result of a call with a string lambda argument", async () => {
	const input = `import System

mv struct Holder {
	mv string name = ""

	pub func name_or = (ref self, func (out string) make, ref out string) {
		if self.name.length == 0 {
			self.name = make()
		}
		return self.name
	}
}

pub func main = () {
	var h = Holder()
	var round = 0
	while round < 3 {
		const tail = round.to_string()
		const got = h.name_or(() => "v" + tail)
		Console.write(got)
		round += 1
	}
	Console.write_line(" \\{h.name}")
}
`;
	await build_and_check_output(input, "lambda_arg_borrow_result", "v0v0v0 v0\n", true, {
		audit: true,
		js: true,
	});
});
