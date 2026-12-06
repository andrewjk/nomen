import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A mono method clone is never re-checked, so an inferred local in a generic
// struct's method could reach the C backend with no type: `Map.add`'s
// `const cap = self.keys.cap` came out as ` cap = self->keys.cap;` and clang
// rejected it. The C builder now takes the type from the initializer.
test("inferred const from a generic struct's field builds on C", async () => {
	const input = `import System

pub func main = () {
	var m = Map<string, int>()
	m.add("a", 2)
	m.add("a", 3)
	m.add("b", 1)
	Console.write("\\{m.get_or("a", 0)} \\{m.get_or("b", 0)}")
}
`;
	await build_and_check_output(input, "generic_field_inferred_const", "5 1", true, {
		audit: true,
		js: true,
	});
	expect(true).toBe(true);
});
