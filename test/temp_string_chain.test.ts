import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

describe("methods chained on a temporary string", () => {
	// `text.to_string().split(...)` on aarch64: `split` returns its List through
	// x8, and building the receiver (a `string_copy` call) clobbered x8 after it
	// was set. The argument case (`split(sep.to_string())`) is the same hazard.
	test("split, substring and replace_all on a temporary", async () => {
		await build_and_check_output(
			`import System

func count = (view string text, out int) {
	const lines = text.to_string().split("\\n")
	return lines.length
}

func parts = (string auth, out int) {
	const n = auth.length
	const p = auth.substring(7, n).split(".")
	return p.length
}

func clean = (view string text, out string) {
	return text.to_string().replace_all("a", "b").replace_all("c", "d")
}

func by_arg = (string text, view string sep, out int) {
	const p = text.split(sep.to_string())
	return p.length
}

pub func main = () {
	Console.write_line("\\{count("a\\nb\\nc")} \\{parts("Bearer x.y.z")} \\{clean("abcabc")} \\{by_arg("a-b", "-")}")
}
`,
			"temp_string_chain",
			"3 3 bbdbbd 2\n",
			true,
			{ audit: true, js: true },
		);
	});
});
