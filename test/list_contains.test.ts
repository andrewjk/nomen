import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// `List<T>.contains(v)` searches with the element's `==`: built-ins, enums,
// and structs that define it (`#op_eq`, `Equatable`). An element type
// without `==` is rejected at the call; its instantiation still compiles
// (the body's `T_HAS_EQ` guard folds the search away).

test("contains on strings, ints and Equatable structs", async () => {
	await build_and_check_output(
		`import System

struct Pt: Equatable {
	var int x
	var int y
}

struct Plain {
	var int n
}

pub func main = () {
	var names = List<string>()
	names.push("a" + "1")
	names.push("b")
	var nums = List<int>()
	nums.push(3)
	nums.push(5)
	var pts = List<Pt>()
	pts.push(Pt(1, 2))
	var plains = List<Plain>()
	plains.push(Plain(1))
	Console.write_line("\\{names.contains("b")} \\{names.contains("a1")} \\{names.contains("z")}")
	Console.write_line("\\{nums.contains(5)} \\{nums.contains(4)}")
	Console.write_line("\\{pts.contains(Pt(1, 2))} \\{pts.contains(Pt(2, 1))} \\{plains.length}")
}
`,
		"list_contains",
		"true true false\ntrue false\ntrue false 1\n",
		true,
		{ audit: true, js: true },
	);
});

// Enums define `==`; checked only, as `List<enum>` doesn't build on C yet
// (FOLLOWUP: "C: List of a simple enum").
test("contains accepts enum elements", () => {
	const parsed = parse_with_imports(`enum Color {
	case red
	case green
}
var colors = List<Color>()
colors.push(Color.red)
const has = colors.contains(Color.green)`);
	expect(parsed.errors).toEqual([]);
});

test("contains needs == on the element", () => {
	const parsed = parse_with_imports(`struct Plain {
	var int n
}
var plains = List<Plain>()
plains.push(Plain(1))
const has = plains.contains(Plain(1))`);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"List<Plain>.contains() compares elements with '==', which 'Plain' doesn't define — declare '#op_eq' on it or conform it to 'Equatable'",
	]);
});
