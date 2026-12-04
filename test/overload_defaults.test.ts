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

	func tag = (self, int n, out string) => "#\\{n}"

	func tag = (self, string s, out string) => "@\\{s}"
}

pub func main = () {
	const q = Label("q")
	const r = Label(7)
	Console.write_line("\\{q.text}\\{q.count} \\{r.text}\\{r.count}")
	Console.write_line("\\{q.show(3)} \\{q.show("-")} \\{q.show("+", 5)}")
	Console.write_line("\\{q.tag(1)} \\{q.tag("x")}")
}
`;
		await build_and_check_output(
			input,
			"overload_positional_defaults",
			"q1 n7\nqx3 q-2 q+5\n#1 @x\n",
			true,
			{ js: true },
		);
	});

	test("an operator overloaded by type calls the right overload", async () => {
		const input = `import System

struct Vec {
	var int x
	var int y

	func #op_mul = (self, int k, out Vec) => Vec(self.x * k, self.y * k)

	func #op_mul = (self, Vec other, out Vec) => Vec(self.x * other.x, self.y * other.y)
}

pub func main = () {
	const a = Vec(2, 3)
	const b = a * 4
	const c = a * Vec(5, 6)
	Console.write_line("\\{b.x},\\{b.y} \\{c.x},\\{c.y}")
}
`;
		await build_and_check_output(input, "overload_operator_types", "8,12 10,18\n", true, {
			js: true,
		});
	});
});
