import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// `List<T>.contains(v)` searches with the element's `==`: built-ins, enums,
// and structs that define it (`#op_eq`, `Equatable`). An element type
// without `==` is rejected at the call; its instantiation still compiles
// (the body's `T_HAS_EQ` guard folds the search away).

test("contains on strings, ints, enums, bitsets and Equatable structs", async () => {
	await build_and_check_output(
		`import System

enum Color {
	case red
	case green
}

bitset Perm {
	case read
	case write
}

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
	var colors = List<Color>()
	colors.push(Color.green)
	colors.set(0, Color.red)
	var perms = List<Perm>()
	perms.push(Perm.write)
	var pts = List<Pt>()
	pts.push(Pt(1, 2))
	var plains = List<Plain>()
	plains.push(Plain(1))
	Console.write_line("\\{names.contains("b")} \\{names.contains("a1")} \\{names.contains("z")}")
	Console.write_line("\\{nums.contains(5)} \\{nums.contains(4)}")
	Console.write_line("\\{colors.contains(Color.red)} \\{colors.contains(Color.green)} \\{perms.contains(Perm.write)}")
	Console.write_line("\\{pts.contains(Pt(1, 2))} \\{pts.contains(Pt(2, 1))} \\{plains.length}")
}
`,
		"list_contains",
		"true true false\ntrue false\ntrue false true\ntrue false 1\n",
		true,
		{ audit: true, js: true },
	);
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

// The rule follows the `T_HAS_EQ` guard, not the name `contains` or `List`:
// any generic method whose body guards a search with it needs `==` on that
// type argument.
test("a user generic guarding with T_HAS_EQ needs == too", () => {
	const parsed = parse_with_imports(`struct Plain {
	var int n
}
struct Box2<T> {
	var T a
	func holds = (self, T v, out bool) {
		if T_HAS_EQ {
			return self.a == v
		}
		return false
	}
}
const b = Box2<Plain>(Plain(1))
const has = b.holds(Plain(1))
const c = Box2<int>(3)
const yes = c.holds(3)`);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"Box2<Plain>.holds() compares elements with '==', which 'Plain' doesn't define — declare '#op_eq' on it or conform it to 'Equatable'",
	]);
});
