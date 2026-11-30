import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_program from "./parse_with_imports";

// Compiler bugs found while adding System.Process and building the Machine
// shell (FOLLOWUP.md), each reduced to a small program.
describe("constructors", () => {
	test("overloads with array parameters resolve", async () => {
		const input = `
mv struct Cmd {
	mv name = ""
	var n = 0

	func #init = (ref self, string name, Array<string> args) {
		self.name = name.copy()
		self.n = args.length
	}

	func #init = (ref self, string name, int[] nums) {
		self.name = name.copy()
		self.n = 100 + nums.length * 10 + nums.at_or(2, 0)
	}

	func #init = (ref self, string name) {
		self.name = name.copy()
	}
}

const a = Cmd("x", ["a", "b"])
const b = Cmd("y")
const c = Cmd("z", [1, 2, 3])
Console.write("\\{a.name} \\{a.n} \\{b.name} \\{b.n} \\{c.name} \\{c.n}")
`;
		await build_and_check_output(input, "ctor_overload_arrays", "x 2 y 0 z 133", false, {
			js: true,
		});
	});

	test("reassigning from a constructor with an array argument", async () => {
		const input = `
mv struct Cmd {
	mv args = List<string>()
	var k = 0

	func #init = (ref self, Array<string> args, int k) {
		for a of args {
			self.args.push(a.copy())
		}
		self.k = k
	}
}

var c = Cmd(["a"], 3)
c = Cmd(["q", "r"], 7)
Console.write("\\{c.args.length} \\{c.args.at_or(0, "?")} \\{c.k}")
`;
		await build_and_check_output(input, "ctor_reassign_array", "2 q 7", false, { js: true });
	});
});
