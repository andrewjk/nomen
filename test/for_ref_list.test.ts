import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// `for ref x of xs` over a List or StableList binds each element in place —
// a writable borrow of the slot (`ref x = xs.at(i)`) — so writes land in the
// container, like `for ref` over an array. The loop still freezes `xs`
// itself. An Enumerable whose elements can't be borrowed in place
// (LinkedList, Tree, a user type) rejects `for ref`.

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

	test("an Enumerable without in-place elements rejects for ref", () => {
		expect(
			errors_of(`${POINT}
pub func main = () {
	var ps = LinkedList<Point>()
	for ref p of ps {
		p.x = 1
	}
}
`),
		).toEqual([
			"'ref' iteration isn't available for LinkedList<T>: its elements can't be borrowed in place — index explicitly (for i of 0..xs.length) and use .set to write back",
		]);
	});
});

for (const arch of ["c", "aarch64"] as const) {
	test(`for ref writes land in List and StableList slots (${arch})`, async () => {
		await build_and_check_output(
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
			true,
			{ arches: [arch], audit: true },
		);
	});
}
