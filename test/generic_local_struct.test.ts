import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A generic function declared in a function body (every generic in a
// script's `main`) specializes over that body's local structs: on JS the
// clone is emitted beside its generic, inside the function, so it can reach
// the structs' methods.
test("a generic specialization calls a local struct's method", async () => {
	await build_and_check_output(
		`
struct Version {
	var int major
	var int minor

	pub func later = (self, Version other, out bool) {
		if self.major != other.major {
			return self.major > other.major
		}
		return self.minor > other.minor
	}
}
func newest<T> = (T a, T b, out T) {
	if a.later(b) {
		return a
	}
	return b
}
func twice<T> = (T value, out string) {
	return "\\{value} \\{value}"
}
const v = newest(Version(1, 9), Version(2, 0))
Console.write_line("\\{v.major}.\\{v.minor}")
Console.write_line(twice(4))
`,
		"generic_local_struct",
		"2.0\n4 4\n",
		false,
		{ js: true },
	);
});
