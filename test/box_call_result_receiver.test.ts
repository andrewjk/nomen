import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A `Box<T>` a call hands back and used inline as a receiver — read through
// (`make_p().name`), called through (`make_p().get()`) or interpolated
// (`"\{make()}"`, whose `.to_string()` wrap reads through the box) — is freed
// after the statement, like a bound `const b = make()` (on aarch64, C (audit
// leak-checked) and JS).

test("a Box call result used inline is freed", async () => {
	await build_and_check_output(
		`
import System

mv struct P {
	mv string name
	var int k = 3

	func get = (self, out int) {
		return self.k
	}
}

func make = (out Box<int>) {
	return Box<int>(7)
}

func make_p = (out Box<P>) {
	return Box<P>(P("a" + "b"))
}

pub func main = () {
	Console.write("\\{make()} ")
	Console.write(make().to_string())
	Console.write(" \\{make_p().k} \\{make_p().get()} ")
	Console.write(make_p().name)
	Console.write(" \\{make_p().name} \\{Box<int>(9)}")
	for i of 0 .. 3 {
		Console.write(" \\{make_p().name}\\{i}")
	}
	Console.write_line("")
}
`,
		"box_call_result_receiver",
		"7 7 3 3 ab ab 9 ab0 ab1 ab2\n",
		true,
		{ js: true, audit: true },
	);
});
