import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A method call on a struct RVALUE receiver — a constructor or a call
// result, generic or not — needs an addressable self on C (a one-element
// compound literal); `mv` struct results are hoisted by the checker.
test("a method call on a struct rvalue", async () => {
	await build_and_check_output(
		`
mv struct Pair<T> {
	var T first
	var T second

	pub func larger = (self, out T) {
		if self.first > self.second {
			return self.first
		}
		return self.second
	}
}
struct Point {
	var int x
	var int y

	pub func sum = (self, out int) {
		return self.x + self.y
	}
}
Console.write_line("\\{Pair<int>(7, 3).larger()}")
struct Duo<T> {
	var T a
	var T b

	pub func first_of = (self, out T) {
		return self.a
	}
}
func mk = (out Point) {
	return Point(1, 2)
}
Console.write_line("\\{Point(2, 5).sum()}")
Console.write_line("\\{mk().sum()}")
Console.write_line("\\{Duo<int>(8, 9).first_of()}")
`,
		"rvalue_receiver",
		"7\n7\n3\n8\n",
		false,
		{ audit: true, js: true },
	);
});
