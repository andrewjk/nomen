import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A generic method that calls a func-typed parameter (`make()` for
// `func (out TV) make`), on a struct declared BELOW its first use. The use
// triggers the specialization before the generic body is checked, so the
// clone lacked the checker's func-param stamp and the call's type: C emitted
// `value = make();` (an untyped local and a plain call to a closure
// pointer), and aarch64 failed to link. Every System library generic is in
// that position. Covers a capture-free lambda, a capturing one, and an
// owning (string) return.
test("func param call in a generic declared after use", async () => {
	const input = `import System

pub func main = () {
	var p = Pairs<string, int>()
	const a = p.get_or_make(0, () => 7)
	const b = p.get_or_make(0, () => 9)
	var names = Pairs<int, string>()
	const suffix = "!".to_string()
	const s1 = names.get_or_make(0, () => "hi" + suffix)
	const s2 = names.get_or_make(0, () => "bye")
	const s3 = names.get_or_make(5, () => "new")
	Console.write_line("\\{a} \\{b} \\{p.values.length} \\{s1} \\{s2} \\{s3} \\{names.values.length}")
}

mv struct Pairs<TK, TV> {
	var keys = List<TK>()
	var values = List<TV>()

	pub func get_or_make = (ref self, int i, func (out TV) make, out TV) {
		if i >= 0 && i < self.values.length {
			return self.values.at(i)
		}
		const value = make()
		self.values.push(value)
		return value
	}
}
`;
	await build_and_check_output(input, "generic_func_param_mono", "7 7 1 hi! hi! new 2\n", true, {
		audit: true,
		js: true,
	});
});
