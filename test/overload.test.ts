import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";

const batch = output_batch("overload");

describe("function overloading", () => {
	batch.test(
		"overloaded method by param type",
		`
mv struct Printer {
  var int last_int
  mv string last_str
  pub func print = (ref self, int value) {
    self.last_int = value
  }
  pub func print = (ref self, string value) {
    self.last_str = value.copy()
  }
}
var Printer p = Printer(0, "")
p.print(42)
p.print("hello")
Console.write("\\{p.last_int} \\{p.last_str}")
`,
		"overload_print",
		"42 hello",
	);

	batch.test(
		"overloaded method with struct params",
		`
struct Vec2 {
  var int x
  var int y
  pub func scale = (ref self, int s) {
    self.x = self.x * s
    self.y = self.y * s
  }
  pub func scale = (ref self, Vec2 other) {
    self.x = self.x * other.x
    self.y = self.y * other.y
  }
}
var Vec2 v1 = Vec2(2, 3)
v1.scale(4)
var Vec2 v2 = Vec2(5, 6)
var Vec2 v3 = Vec2(2, 3)
v3.scale(v2)
Console.write("\\{v1.x} \\{v1.y} \\{v3.x} \\{v3.y}")
`,
		"overload_struct_params",
		"8 12 10 18",
	);

	batch.test(
		"overloaded operator",
		`
struct Vec2 {
  var int x
  var int y
  pub func #op_add = (self, Vec2 other, out Vec2) {
    return Vec2(self.x + other.x, self.y + other.y)
  }
  pub func #op_add = (self, int scalar, out Vec2) {
    return Vec2(self.x + scalar, self.y + scalar)
  }
}
const a = Vec2(1, 2)
const b = Vec2(3, 4)
const c = a + b
const d = a + 10
Console.write("\\{c.x} \\{c.y} \\{d.x} \\{d.y}")
`,
		"overload_operator",
		"4 6 11 12",
	);
});

describe("overload_defaults", () => {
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
});
