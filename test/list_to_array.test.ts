import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// `List<T>.to_array()` copies the elements into a new `Array<T>`, like
// `copy()`: strings get their own bytes, so the list and the array are
// independent.

test("to_array copies strings, ints, enums and value structs", async () => {
	await build_and_check_output(
		`import System

enum Color {
	case red
	case green
}

struct P {
	var int n
}

func join_all = (Array<string> xs, out string) {
	var acc = ""
	for x of xs {
		acc = acc + x + ","
	}
	return acc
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
	var ps = List<P>()
	ps.push(P(7))
	const arr = names.to_array()
	const narr = nums.to_array()
	const carr = colors.to_array()
	const parr = ps.to_array()
	const empty = List<string>().to_array()
	names.set(0, "changed")
	Console.write_line(join_all(arr))
	Console.write_line("\\{narr.length} \\{narr.at_or(1, -1)} \\{parr.at_or(0, P(0)).n} \\{empty.length}")
	Console.write_line("\\{carr.at_or(0, Color.red) == Color.green} \\{names.at_or(0, "")}")
}
`,
		"list_to_array",
		"a1,b,\n2 5 7 0\ntrue changed\n",
		true,
		{ audit: true, js: true },
	);
});

test("to_array rejects elements the array would share", () => {
	const parsed = parse_with_imports(`mv struct Named {
	mv string name
}
var ns = List<Named>()
ns.push(Named("x"))
const arr = ns.to_array()`);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"List<Named>.to_array() would share the stored Named instances between the source and the array — both free them on destroy (a double free). Nomen has no auto-clone: keep one mv list and index into it, or clone the elements into fresh instances.",
	]);
});
