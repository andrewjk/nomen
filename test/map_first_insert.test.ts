import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// An empty Map/Set allocates its table on the first insert through rehash
// (the load test `0 >= 0` passes, and rehash on an empty table allocates the
// same buffers), not through an inlined alloc block. Every insert entry point
// starts from an empty table here, with owning string keys so the audit
// catches a leaked or double-freed first table.

test("Map and Set first inserts allocate through rehash", async () => {
	const input = `
var a = Map<string, string>()
a.set("one", "1")
a.set("one", "uno")
var b = Map<string, int>()
b.add("x", 2)
b.add("x", 3)
var c = Map<int, List<int>>()
ref g = c.get_or_insert(7, () => List<int>())
g.push(4)
var d = Map<string, string>()
d.set("k", 1.to_string())
var s = Set<string>()
s.add("p")
s.add("p")
s.add("q")
var e = Map<int, int>()
var i = 0
while i < 100; i += 1 {
	e.set(i, i * i)
}
Console.write("\\{a.get_or("one", "-")} \\{a.length} \\{b.get_or("x", 0)} ")
Console.write("\\{c.get_or_panic(7).length} \\{d.get_or("k", "-")} \\{s.length} ")
Console.write("\\{e.length} \\{e.get_or(99, 0)}")
`;
	await build_and_check_output(input, "map_first_insert", "uno 1 5 1 1 2 100 9801");
});
