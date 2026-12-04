import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

describe("#init string fields", () => {
	test("an interpolation of a string parameter assigns into a field", async () => {
		const input = `import System

mv struct Label {
	mv string text = ""

	#init = (ref self, string prefix, int n = 1) {
		self.text = "\\{prefix}\\{n}"
	}
}

pub func main = () {
	const a = Label("p", 4)
	const b = Label("q")
	Console.write_line("\\{a.text} \\{b.text}")
}
`;
		await build_and_check_output(input, "init_string_field_interp", "p4 q1\n", true, { js: true });
	});
});
