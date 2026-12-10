import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// `for x of y` iterates the ELEMENTS of any `Enumerable<T>` conformer: the
// loop counts up to the field that bounds the conformer's `at` contract and
// binds `.at(i)`. LinkedList/Tree/Graph conform alongside List/StableList
// (they used to be rejected: the old index-yielding Enumerable arm couldn't
// lower their `length()` method). Set/Map don't conform.

test("Set/Map keep the must-be-array-or-Enumerable rejection", () => {
	const parsed = parse_with_imports(`
var s = Set<int>()
s.add(1)
for x of s {
	Console.write_line(x.to_string())
}
`);
	expect(parsed.errors.map((e) => e.message)).toContain(
		"For loop list must be an array or Enumerable, not Set",
	);
});

test("working shapes stay admitted (array, range, List, StableList)", () => {
	const parsed = parse_with_imports(`
var arr = [1, 2, 3]
for x of arr {
	Console.write_line(x.to_string())
}
for i of 0..2 {
	Console.write_line(i.to_string())
}
var xs = List<int>()
xs.push(1)
for x of xs {
	Console.write_line(x.to_string())
}
var ss = StableList<int>()
ss.push(1)
for x of ss {
	Console.write_line(x.to_string())
}
`);
	expect(parsed.errors).toEqual([]);
});

test("for-of over the count containers still runs (both backends)", async () => {
	await build_and_check_output(
		`
import System
pub func main = (Init init) {
	var arr = [3, 4]
	for x of arr {
		Console.write_line(x.to_string())
	}
	var xs = List<int>()
	xs.push(1)
	xs.push(2)
	for x of xs {
		Console.write_line(x.to_string())
	}
}
`,
		"forof_admitted_shapes",
		"3\n4\n1\n2\n",
		true,
	);
});

for (const arch of ["c", "aarch64"] as const) {
	test(`for-of over LinkedList, Tree and Graph yields elements (${arch})`, async () => {
		await build_and_check_output(
			`
import System
pub func main = (Init init) {
	var ll = LinkedList<int>()
	ll.add(11)
	ll.add(12)
	for x of ll {
		Console.write("\\{x} ")
	}
	var t = Tree<int>()
	t.add(21)
	t.add(22)
	for x of t {
		Console.write("\\{x} ")
	}
	var g = Graph<int>()
	g.add_node(31)
	g.add_node(32)
	for x of g {
		Console.write("\\{x} ")
	}
}
`,
			`enumerable_forof_collections_${arch}`,
			"11 12 21 22 31 32 ",
			true,
			{ arches: [arch], audit: true },
		);
	});
}
