import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// On JS, `m.copy()` lowered to `new __VMap(m)`, a shallow copy: struct
// values were shared between the two maps (Set.copy the same). A `ref`
// binding of a value-struct element (`ref v = c.get_or_panic(k)`) also
// took a copy, so writes through it were lost.

test("Map and Set copies are deep, and ref element borrows alias", async () => {
	await build_and_check_output(
		`import System

struct P {
	var int n
}

pub func main = () {
	var mm = Map<string, P>()
	mm.set("k", P(1))
	var c = mm.copy()
	ref v = c.get_or_panic("k")
	v.n = 5
	var s = Set<string>()
	s.add("a")
	var t = s.copy()
	t.add("b")
	Console.write_line("\\{c.get_or_panic("k").n} \\{mm.get_or_panic("k").n} \\{s.length} \\{t.length}")
}
`,
		"js_container_copy",
		"5 1 1 2\n",
		true,
		{ js: true, audit: true },
	);
});
