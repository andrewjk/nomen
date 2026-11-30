import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// An array literal of `mv` struct constructors whose args are temporaries
// (`[S(m.copy())]`): the hoisted `m.copy()` temp moves into the element.
// aarch64 still destroyed the temp at scope exit, so the element's Map was
// freed twice (AUDIT-STALE-FREE); C already skipped it.

test("mv struct literal elements own their moved args", async () => {
	await build_and_check_output(
		`import System

mv struct S {
	mv Map<string, int> m
}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	var b = [S(Map<string, int>())]
	b.set(0, S(m.copy()))
	Console.write_line("\\{a.length} \\{b.length} \\{m.get_or("a", 0)}")
}
`,
		"mv_struct_literal_moves",
		"2 1 1\n",
		true,
		{ js: true, audit: true },
	);
});
