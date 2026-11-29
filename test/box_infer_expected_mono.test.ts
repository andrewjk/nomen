import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";

// `Box(…)` takes its type argument from the expected type, and that type may
// be a container's bound element mono (`Box_int` — a `List<Box<int>>`'s
// `mv T value` parameter), not only a spelled `Box<int>`.

test("Box(…) infers from a container's element type", async () => {
	await build_and_check_output(
		`
import System

mv struct P {
	mv string name
}

pub func main = (Init init) {
	var l = List<Box<int>>()
	l.push(Box(1))
	l.push(Box(3))
	l.set_or_panic(0, Box(2))
	var ps = List<Box<P>>()
	ps.push(Box(P("p" + "q")))
	const a = Array.with(Box<int>(6), 2)
	const f = a.at_or(5, Box(0))
	Console.write("\\{l.at_or_panic(0)} \\{l.at_or_panic(1)} \\{ps.at_or_panic(0).name} \\{f}\\n")
}
`,
		"box_infer_expected_mono",
		"2 3 pq 0\n",
		true,
		{ js: true, audit: true },
	);
});

test("Box(…) with no expected type still asks for its type argument", () => {
	const system = get_library(path.resolve("core"));
	const errors = parse(
		`import System
pub func main = () {
	const a = Array.with(Box(6), 2)
}
`,
		system,
		undefined,
		{ allow_internal: true },
	).errors.map((e) => e.message);
	expect(errors).toContain(
		"Cannot infer type arguments for Box — spell them, e.g. 'Box<...>(...)'",
	);
});
