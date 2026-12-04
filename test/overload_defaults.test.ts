import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

describe("overload resolution", () => {
	test("a positional call to an overload can rely on its defaults", async () => {
		const input = `import System

mv struct Label {
	mv string text = ""
	var int count = 0

	#init = (ref self, int n) {
		self.text = "n"
		self.count = n
	}

	#init = (ref self, string prefix, int n = 1) {
		self.text = prefix.copy()
		self.count = n
	}

	func show = (self, int times, out string) => "\\{self.text}x\\{times}"

	func show = (self, string sep, int times = 2, out string) => "\\{self.text}\\{sep}\\{times}"
}

pub func main = () {
	const q = Label("q")
	const r = Label(7)
	Console.write_line("\\{q.text}\\{q.count} \\{r.text}\\{r.count}")
	Console.write_line("\\{q.show(3)} \\{q.show("-")} \\{q.show("+", 5)}")
}
`;
		// No JS: the JS backend doesn't mangle overloaded methods yet
		// (FOLLOWUP "JS: overloaded methods share one name").
		await build_and_check_output(
			input,
			"overload_positional_defaults",
			"q1 n7\nqx3 q-2 q+5\n",
			true,
		);
	});
});
