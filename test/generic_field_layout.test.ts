import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A value typed `Pair<string>` / `Pair<bool>` (a call's `out` type, a local
// constructed from `Pair<T>(...)`) must read and write its fields at the
// MONO struct's offsets: the bare generic sizes a `T` field as one word,
// which put a string's second half and a sub-word field in the wrong place
// on aarch64. Run under --audit on every backend.
const pair = `
mv struct Pair<T> {
	var T first
	var T second

	pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
		return Pair<U>(f(self.first), f(self.second))
	}

	pub func names = (self, out Pair<string>) {
		return Pair<string>("a\\{self.first}", "b\\{self.second}")
	}
}
`;

describe("generic struct field layout", () => {
	test("fields of a returned generic struct", async () => {
		await build_and_check_output(
			pair +
				`
func words = (Pair<int> p, out Pair<string>) {
	return Pair<string>("n\\{p.first}", "n\\{p.second}")
}
func odd = (Pair<int> p, out Pair<bool>) {
	return Pair<bool>(p.first % 2 == 1, p.second % 2 == 1)
}
const w = words(Pair<int>(3, 4))
Console.write_line(w.first + " " + w.second)
const b = odd(Pair<int>(3, 4))
Console.write_line("\\{b.first} \\{b.second}")
`,
			"generic_field_layout_return",
			"n3 n4\ntrue false\n",
			false,
			{ audit: true, js: true },
		);
	});

	test("fields of a generic struct from a method", async () => {
		await build_and_check_output(
			pair +
				`
const p = Pair<int>(3, 4)
const s = p.map((int x, out string) => "n\\{x}")
Console.write_line(s.first + " " + s.second)
const b = p.map((int x, out bool) => x % 2 == 1)
Console.write_line("\\{b.first} \\{b.second}")
const n = p.names()
Console.write_line(n.first + " " + n.second)
`,
			"generic_field_layout_method",
			"n3 n4\ntrue false\na3 b4\n",
			false,
			{ audit: true, js: true },
		);
	});

	test("field writes on a generic struct", async () => {
		await build_and_check_output(
			pair +
				`
mv struct Holder {
	mv Pair<bool> flags
}
func odd = (Pair<int> p, out Pair<bool>) {
	return Pair<bool>(p.first % 2 == 1, p.second % 2 == 1)
}
func show = (bool x, out string) {
	return "\\{x}"
}
var w = Pair<string>("a", "b")
w.second = "z"
Console.write_line(w.first + " " + w.second)
var b = odd(Pair<int>(3, 4))
b.second = true
b.first = false
Console.write_line(show(b.first) + " " + show(b.second))
const h = Holder(odd(Pair<int>(4, 5)))
Console.write_line("\\{h.flags.first} \\{h.flags.second}")
`,
			"generic_field_layout_write",
			"a z\nfalse true\nfalse true\n",
			false,
			{ audit: true, js: true },
		);
	});
});
