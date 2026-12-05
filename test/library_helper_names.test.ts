import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A program may declare a function under the name of an unexported System
// helper (Sha256.nm's `rotr` and `append_word`): the helper isn't visible to
// it, so the names don't clash. The test harness links a prebuilt System
// object that exports every helper, so it renames the program's own copy;
// this covers that path, with and without the helper's namespace imported.
describe("functions named like System helpers", () => {
	const funcs = `func rotr = (int x, int n, out int) {
	return x * 100 + n
}

func append_word = (int w, out int) {
	return w + 1
}`;

	test("without importing the helper's namespace", async () => {
		await build_and_check_output(
			`import System

${funcs}

pub func main = () {
	Console.write_line("\\{rotr(3, 4)} \\{append_word(9)}")
}
`,
			"library_helper_names",
			"304 10\n",
			true,
			{ audit: true, js: true },
		);
	});

	test("with the helper's namespace imported and in use", async () => {
		await build_and_check_output(
			`import System
import System::Crypto
import System::Text

${funcs}

pub func main = () {
	Console.write_line("\\{rotr(3, 4)} \\{append_word(9)} \\{Hex.encode(Sha256.hash("abc")).substring(0, 8)}")
}
`,
			"library_helper_names_imported",
			"304 10 ba7816bf\n",
			true,
			{ audit: true, js: true },
		);
	});
});
