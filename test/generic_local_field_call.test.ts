import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Inside a generic body, a method call on a field of a generic local
// (`dst.items.push(...)` for `var dst = Bag<T>(...)`) or of a generic
// parameter resolves against the monomorphized struct's field type, not
// the generic `List<T>` (which linked to an undefined `List_T_push`). The
// `Bag<T>(List<T>())` constructor, deferred in the generic body, passes its
// call-result argument by address on C (it used to pass it by value).
test("method calls on fields of generic locals and params", async () => {
	await build_and_check_output(
		`import System

mv struct Bag<T> {
	mv List<T> items

	pub func doubled = (self, out Bag<T>) {
		var dst = Bag<T>(List<T>())
		var i = 0
		while i < self.items.length; i += 1 {
			dst.items.push(self.items.at(i))
			dst.items.push(self.items.at(i))
		}
		return dst
	}

	pub func add_all = (ref self, Bag<T> other) {
		var i = 0
		while i < other.items.length; i += 1 {
			self.items.push(other.items.at(i))
		}
	}
}

pub func main = () {
	var b = Bag<int>(List<int>())
	b.items.push(3)
	b.items.push(4)
	var d = b.doubled()
	d.add_all(b)
	Console.write_line("\\{d.items.length} \\{d.items.at_or(0, 0)} \\{d.items.at_or(5, 0)}")
}
`,
		"generic_local_field_call",
		"6 3 4\n",
		true,
		{ js: true, audit: true },
	);
});
