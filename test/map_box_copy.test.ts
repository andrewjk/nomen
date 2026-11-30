import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";

// `Map.copy()` with `Box<T>` values clones each wrapper (`HandleBuffer.copy`),
// so the copy owns its own boxes, like `List.copy()` and `Array.copy()` do.
// It used to be rejected ("its store is a HandleBuffer with no copy"), and a
// struct holding such a map had no `copy()`.

test("copying a map of boxes clones each box", async () => {
	await build_and_check_output(
		`import System

mv struct Tag {
	mv string name
}

mv struct Registry {
	mv Map<string, Box<Tag>> tags
}

pub func main = () {
	var m = Map<string, Box<int>>()
	m.set("a", Box<int>(1))
	m.set("b", Box<int>(2))
	const c = m.copy()
	m.set("a", Box<int>(5))
	Console.write_line("\\{c.length} \\{c.get_or_panic("a")} \\{m.get_or_panic("a")}")

	var r = Registry(Map<string, Box<Tag>>())
	r.tags.set("x", Box<Tag>(Tag("first")))
	const r2 = r.copy()
	r.tags.set("x", Box<Tag>(Tag("second")))
	Console.write_line(r2.tags.get_or_panic("x").name + " " + r.tags.get_or_panic("x").name)
}
`,
		"map_box_copy",
		"2 1 5\nfirst second\n",
		true,
		{ js: true, audit: true },
	);
});

test("an array of structs holding a map of boxes can be copied", () => {
	const system = get_library(path.resolve("core"));
	const errors = parse(
		`import System

mv struct S {
	mv Map<string, Box<int>> m
}

func dup = (Array<S> a, out int) {
	const c = a.copy()
	return c.length
}

pub func main = () {
}
`,
		system,
	).errors.map((e) => e.message);
	expect(errors).toEqual([]);
});
