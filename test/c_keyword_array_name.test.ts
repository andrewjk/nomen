import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A local named after a C keyword is mangled in C (`long` → `_nomen_long`).
// The C build registered a string stack array for scope-exit cleanup under
// the mangled name, but looked it up by the Nomen name, so its elements
// leaked. The registry is now keyed by the Nomen name throughout.
test("string arrays named after C keywords free their elements", async () => {
	const input = `
import System

func ids = (string x, out string) => x.copy()

pub func main = () {
	const long = [ids("a"), ids("b")]
	const int = mv long
	const char = [ids("c"), ids("d"), ids("e")]
	Console.write("\\{int} \\{char.length} \\{char}\\n")
}
`;
	await build_and_check_output(input, "c_keyword_array_name", "ab 3 cde\n", true, {
		audit: true,
	});
});
