import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `Map.copy()` deep-copies every slot, empty ones included. A zeroed `mv`
// struct value whose copy allocated (an empty inner map's zero-size `used` /
// `hashes` slabs) leaked, since the destroy walk skips empty slots.
test("copying a map of mv struct values does not leak", async () => {
	await build_and_check_output(
		`import System

mv struct S {
	mv Map<string, int> m
	var int n
}

pub func main = () {
	var inner = Map<string, int>()
	inner.set("a", 1)
	var mm = Map<string, S>()
	mm.set("k", S(inner.copy(), 1))
	mm.set("j", S(Map<string, int>(), 2))
	var c = mm.copy()
	ref v = mm.get_or_panic("k")
	v.n = 9
	Console.write_line("\\{c.length} \\{c.get_or_panic("k").n} \\{c.get_or_panic("k").m.get_or_panic("a")} \\{c.get_or_panic("j").n}")
}
`,
		"map_copy_mv_values",
		"2 1 1 2\n",
		true,
		{ js: true, audit: true },
	);
});
