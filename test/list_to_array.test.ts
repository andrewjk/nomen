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

test("to_array copies struct elements through their copy()", async () => {
	await build_and_check_output(
		`mv struct Person {
	mv string name
	var int age
}
var a = List<Person>()
a.push(Person("Alice", 30))
a.push(Person("Bob", 25))
var arr = a.to_array()
a.set(0, Person("Carol", 40))
for p of arr {
	Console.write("\\{p.name} ")
}
`,
		"list_to_array_struct",
		"Alice Bob ",
		false,
		{ audit: true, js: true },
	);
});

test("to_array rejects elements the array would share", () => {
	const parsed = parse_with_imports(`mv struct Named {
	mv Box<int> b
}
var ns = List<Named>()
ns.push(Named(Box(1)))
const arr = ns.to_array()`);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"List<Named>.to_array() would share the stored Named instances between the source and the array — both free them on destroy (a double free). Nomen has no auto-clone: keep one mv list and index into it, or clone the elements into fresh instances.",
	]);
});

test("to_array of array elements gives a nested array", async () => {
	await build_and_check_output(
		`var b = List<int[]>()
b.push([1, 2])
b.push([3])
var rows = b.to_array()
b.set(0, [9, 9, 9])
for r of rows {
	Console.write("\\{r.length}:\\{r.at_or(0, -1)} ")
}
var names = List<string[]>()
names.push(["p", "q"])
const grid = names.to_array()
for r of grid {
	Console.write(r.at_or(1, "?"))
}
`,
		"list_to_array_wrapped",
		"2:1 1:3 q",
		false,
		{ audit: true, js: true },
	);
});

test("to_array rejects nullable elements", () => {
	const parsed = parse_with_imports(`mv struct Named {
	mv string name
}
var a = List<int?>()
a.push(1)
const xs = a.to_array()
var b = List<Named?>()
const ys = b.to_array()
var c = List<string?>()
const zs = c.to_array()`);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"List<int?>.to_array() is not available — an array can't hold 'int?' elements.",
		"List<Named?>.to_array() is not available — an array can't hold 'Named?' elements.",
		"List<string?>.to_array() is not available — an array can't hold 'string?' elements.",
	]);
});
