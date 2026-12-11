import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// An overloaded method of a generic struct, called from one of its own
// methods: the mono body isn't re-checked, so the call is stamped by the
// overload its arguments pick (it used to take the first overload's label
// and return type — a type error in C, a crash on aarch64).
test("an overloaded static in a generic struct picks by its arguments", async () => {
	const input = `
import System

struct Holder<T> {
	var T value

	pub func label = (int n, out int) {
		return n * 2
	}

	pub func label = (string s, out string) {
		return s + "!"
	}

	pub func show = (self, out string) {
		const n = Holder.label(21)
		const s = Holder.label("hi")
		return "\\{n} \\{s}"
	}
}

pub func main = () {
	const h = Holder<int>(1)
	Console.write_line(h.show())
}
`;
	await build_and_check_output(input, "generic_static_overload", "42 hi!\n", true, {
		audit: true,
		js: true,
	});
});

test("an overloaded instance method in a generic struct picks by its arguments", async () => {
	const input = `
import System

struct Holder<T> {
	var T value

	pub func label = (self, int n, out int) {
		return n * 2
	}

	pub func label = (self, string s, out string) {
		return s + "!"
	}

	pub func show = (self, out string) {
		const n = self.label(21)
		const s = self.label("hi")
		return "\\{n} \\{s}"
	}
}

pub func main = () {
	const h = Holder<int>(1)
	Console.write_line(h.show())
}
`;
	await build_and_check_output(input, "generic_instance_overload", "42 hi!\n", true, {
		audit: true,
		js: true,
	});
});
