import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("for_ref_list");

// `for ref x of xs` over a System container binds each element in place —
// a writable borrow of the slot (`ref x = xs.at(i)`, the container's
// `SlotBorrowable` `slot_ptr`) — so writes land in the container, like
// `for ref` over an array. The loop still freezes `xs` itself. A user
// Enumerable can't borrow its elements in place, so it rejects `for ref`.

function errors_of(src: string): string[] {
	return parse_with_imports(src).errors.map((e) => e.message.split("\n")[0]);
}

const POINT = `
struct Point {
	var int x
	func bump = (ref self) {
		self.x = self.x + 10
	}
}
`;

describe("for ref over a List", () => {
	test("writes and ref self calls through the item are allowed", () => {
		expect(
			errors_of(`${POINT}
pub func main = () {
	var ps = List<Point>()
	ps.push(Point(0))
	for ref p of ps {
		p.x = p.x + 1
		p.bump()
	}
}
`),
		).toEqual([]);
	});

	test("the loop still freezes the list", () => {
		expect(
			errors_of(`${POINT}
pub func main = () {
	var ps = List<Point>()
	for ref p of ps {
		ps.push(Point(1))
	}
}
`),
		).toEqual([
			"cannot change 'ps' while a for-of loop iterates it — loop over its indices instead (for i of 0..ps.length)",
		]);
	});

	test("a const list can't be written through", () => {
		expect(
			errors_of(`${POINT}
pub func main = () {
	const ps = List<Point>()
	for ref p of ps {
		p.x = 1
	}
}
`),
		).toEqual(["cannot mutate through 'p' — source 'ps' is not var"]);
	});

	test("a plain for x of item stays read-only", () => {
		expect(
			errors_of(`${POINT}
pub func main = () {
	var ps = List<Point>()
	for p of ps {
		p.x = 1
	}
}
`),
		).toEqual(["Assignment to const: p"]);
	});

	test("a user Enumerable rejects for ref", () => {
		expect(
			errors_of(`${POINT}
mv struct Bag: Enumerable<Point> {
	mv List<Point> items
	func at = (self, int i: i >= 0 && i < self.items.length, ref out Point) {
		return self.items.at(i)
	}
}
pub func main = () {
	var l = List<Point>()
	var b = Bag(mv l)
	for ref p of b {
		p.x = 1
	}
}
`),
		).toEqual([
			"'ref' iteration isn't available for Bag: its elements can't be borrowed in place — index explicitly (for i of 0..xs.length) and use .set to write back",
		]);
	});

	test("a user container can't conform to SlotBorrowable", () => {
		const system = get_library(path.resolve(import.meta.dirname, "../core"));
		const input = `import System
mv struct Bag: SlotBorrowable<int> {
	mv List<int> items
}
pub func main = () {
}
`;
		expect(parse(input, system).errors.map((e) => e.message)).toEqual([
			"Can't access internal type: SlotBorrowable",
		]);
	});
});

for (const arch of ["c", "aarch64"] as const) {
	batch.test(
		`for ref writes land in List and StableList slots (${arch})`,
		`
import System
${POINT}
pub func main = () {
	var ps = List<Point>()
	ps.push(Point(1))
	ps.push(Point(2))
	for ref p of ps {
		p.x = p.x * 2
		p.bump()
	}
	var xs = List<int>()
	xs.push(3)
	xs.push(4)
	for ref x of xs {
		x = x + 100
	}
	var names = StableList<string>()
	names.push("a".copy())
	names.push("b".copy())
	for ref n of names {
		n = n + "!"
	}
	Console.write("\\{ps.at(0).x} \\{ps.at(1).x} \\{xs.at(0)} \\{xs.at(1)} \\{names.at(0)}\\{names.at(1)}")
}
`,
		`for_ref_list_${arch}`,
		"12 14 103 104 a!b!",
		{ raw: true, arches: [arch], audit: true },
	);
}

for (const arch of ["c", "aarch64"] as const) {
	batch.test(
		`for ref and ref bindings over LinkedList, Tree and Graph (${arch})`,
		`
import System
${POINT}
pub func main = () {
	var ll = LinkedList<Point>()
	ll.add(Point(1))
	ll.add(Point(2))
	for ref p of ll {
		p.bump()
	}
	var t = Tree<string>()
	t.add("a".copy())
	t.add("b".copy())
	for ref s of t {
		s = s + "!"
	}
	var g = Graph<int>()
	g.add_node(5)
	for ref n of g {
		n = n * 3
	}
	if ll.length() > 0 {
		ref first = ll.at(0)
		first.x = first.x + 1
	}
	for p of ll {
		Console.write("\\{p.x} ")
	}
	for s of t {
		Console.write(s)
	}
	for n of g {
		Console.write(" \\{n}")
	}
}
`,
		`for_ref_nodes_${arch}`,
		"12 12 a!b! 15",
		{ raw: true, arches: [arch], audit: true },
	);
}

describe("a plain loop item is const", () => {
	const setup = `
mv struct Tag {
	mv name = ""
}
var strings = List<string>()
var tags = List<Tag>()
var lists = List<List<int>>()
var ints = List<int>()
`;
	test.each([
		["a string", "strings", '"z"'],
		["a struct", "tags", "Tag()"],
		["a list", "lists", "List<int>()"],
		["an int", "ints", "1"],
	])("assigning %s item names 'for ref'", (_, list, value) => {
		expect(errors_of(`${setup}for x of ${list} {\n\tx = ${value}\n}\n`)).toEqual([
			"Assignment to const: x — write 'for ref x of …' to change the element",
		]);
	});

	test("'for var' names the other forms", () => {
		expect(errors_of(`${setup}for var x of ints {\n}\n`)).toEqual([
			"a loop item can't be 'var' — write 'for ref x of …' to change the elements, 'for x of …' to read them, or 'for mv x of …' to take them",
		]);
	});

	test("'for const' is redundant", () => {
		expect(errors_of(`${setup}for const x of ints {\n}\n`)).toEqual([
			"a loop item is already const — remove 'const'",
		]);
	});
});
