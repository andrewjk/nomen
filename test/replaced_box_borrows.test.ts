import { describe, expect, test } from "vite-plus/test";

import { compile_module } from "./spec/_helpers";

// Replacing a box frees what it held, and `mv h.name swap …` hands the old bytes
// to another owner: a borrow of either taken earlier must not be read again.
const PROGRAM = `
mv struct Leaf {
	var int n
	mv string label
}
mv struct Inner {
	mv Box<Leaf> box
	mv string name
}
mv struct Holder {
	mv Box<Leaf> box
	mv Box<Leaf> other
	mv Inner inner
	mv string name
}
func leaf = (int n, out Leaf) {
	return Leaf(n, "leaf".copy())
}
func make = (out Holder) {
	return Holder(
		mv Box<Leaf>(leaf(1)),
		mv Box<Leaf>(leaf(2)),
		Inner(mv Box<Leaf>(leaf(3)), "inner".copy()),
		"abcdef".copy()
	)
}
`;
const errors = (body: string) =>
	compile_module(`${PROGRAM}
pub func main = () {
	var h = make()
${body}
}
`).map((e) => e.message);
const invalidated = (name: string) =>
	`Borrow '${name}' was invalidated by a mutation of its owner of 'h'; re-fetch it after the mutation`;

describe("borrows of a replaced value", () => {
	const REPLACE = "h.box = mv Box<Leaf>(leaf(9))";

	test.each([
		["a borrowed box", "ref q = h.box", REPLACE],
		["a plain alias of a box", "var Box<Leaf> q = h.box", REPLACE],
		[
			"a box inside a replaced struct",
			"ref q = h.inner.box",
			'h.inner = Inner(mv Box<Leaf>(leaf(9)), "x".copy())',
		],
		[
			"a swapped-out box",
			"ref q = h.box",
			"const old = mv h.box swap mv Box<Leaf>(leaf(9))\n\tConsole.write_line(old.label)",
		],
	])("%s", (_name, borrow, change) => {
		expect(
			errors(`	${borrow}
	${change}
	Console.write_line("\\{q.n}")`),
		).toEqual([invalidated("q")]);
	});

	test("a view of a swapped-out string", () => {
		expect(
			errors(`	if h.name.length > 4 {
		view v = h.name.slice(0, 4)
		const old = mv h.name swap "x".copy()
		Console.write_line(old)
		Console.write_line("\\{v}")
	}`),
		).toEqual([invalidated("v")]);
	});

	test("a string swapped into an existing variable", () => {
		expect(
			errors(`	if h.name.length > 4 {
		view v = h.name.slice(0, 4)
		var old = "y".copy()
		old = mv h.name swap "x".copy()
		Console.write_line(old)
		Console.write_line("\\{v}")
	}`),
		).toEqual([invalidated("v")]);
	});

	test("borrows of what stays are kept", () => {
		expect(
			errors(`	ref other = h.other
	ref deep = h.inner.box
	h.box = mv Box<Leaf>(leaf(9))
	const old = mv h.box swap mv Box<Leaf>(leaf(8))
	Console.write_line("\\{other.n} \\{deep.n} \\{old.n}")`),
		).toEqual([]);
	});

	test("a borrow taken again afterwards is fine", () => {
		expect(
			errors(`	ref q = h.box
	Console.write_line("\\{q.n}")
	h.box = mv Box<Leaf>(leaf(9))
	ref r = h.box
	Console.write_line("\\{r.n}")`),
		).toEqual([]);
	});
});
