import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";

const batch = output_batch("stack_array_assignment");

// Assigning to a fixed-size array copies the elements (SPEC, "Copies, Moves
// and Borrows"), on aarch64, C (audit leak-checked) and JS. It used to leave
// the target unchanged on aarch64, fail to build in C for a field source,
// store garbage into a field target, fail to assemble a literal source on
// aarch64, and lose the target's index proofs.

const prelude = `import System

struct P {
	var int k
}

struct H {
	var int[2] xs = [1, 2]
}
`;

async function run(name: string, body: string, expected: string): Promise<void> {
	await build_and_check_output(
		`${prelude}
pub func main = () {
	${body}
	Console.write_line("")
}
`,
		name,
		expected,
		true,
		{ js: true, audit: true },
	);
}

test("assigning an array copies it", async () => {
	await run(
		"stack_array_assign_var",
		`var a = [1, 2, 3]
	var b = [7, 8, 9]
	b = a
	b.set(1, 50)
	a.set(2, 60)
	Console.write("\\{a.at(1)} \\{a.at(2)} \\{b.at(1)} \\{b.at(2)}")`,
		"2 60 50 3\n",
	);
});

test("fields, struct elements and literals", async () => {
	await run(
		"stack_array_assign_sources",
		`var h = H()
	var b = [7, 8]
	b = h.xs
	h.xs.set(0, 50)
	var a = [5, 6]
	var g = H()
	g.xs = a
	a.set(0, 70)
	var ps = [P(1), P(2)]
	var qs = [P(7), P(8)]
	qs = ps
	qs.set(0, P(9))
	var c = [7, 8, 9]
	c = [1, 2, 3]
	Console.write("\\{b.at(0)} \\{g.xs.at(0)} \\{ps.at(0).k} \\{qs.at(0).k} \\{qs.at(1).k} \\{c.at(1)}")`,
		"1 5 1 9 2 2\n",
	);
});

test("an assignment in a loop copies each time", async () => {
	await run(
		"stack_array_assign_loop",
		`var a = [1, 2]
	var b = [0, 0]
	for i of 0 .. 3 {
		b = a
		a.set(0, i + 10)
		Console.write("\\{b.at(0)} ")
	}`,
		"1 10 11 \n",
	);
});

test("the lengths must match, and a const array can't be assigned", () => {
	const system = get_library(path.resolve("core"));
	const errors = (body: string) =>
		parse(`import System\npub func main = () {\n\t${body}\n}\n`, system).errors.map(
			(e) => e.message,
		);
	expect(errors("var b = [7, 8, 9]\n\tconst a = [1, 2]\n\tb = a")).toEqual([
		"Type mismatch in assignment: int[2] (expected int[3])",
	]);
	expect(errors("var b = [7, 8, 9]\n\tb = [1, 2]")).toEqual([
		"Type mismatch in assignment: int[2] (expected int[3])",
	]);
	expect(errors("const b = [7, 8, 9]\n\tconst a = [1, 2, 3]\n\tb = a")).toEqual([
		"Assignment to const: b",
	]);
});

batch.test(
	"a source with no static length copies when its length is proven",
	`${prelude}
func fill = (int[] xs: xs.length == 2, out int) {
	var b = [0, 0]
	b = xs
	b.set(0, 9)
	return xs.at(0) * 10 + b.at(0)
}

func fill_heap = (Array<int> xs: xs.length == 2, out int) {
	var h = H()
	h.xs = xs
	h.xs.set(1, 8)
	return xs.at(1) * 10 + h.xs.at(1)
}

pub func main = () {
	const a = [1, 2]
	const d = Array<int>(3, 4)
	Console.write_line("\\{fill(a)} \\{a.at(0)} \\{fill_heap(d)} \\{d.at(1)}")
}
`,
	"stack_array_assignment_unsized",
	"19 1 48 4\n",
	{ raw: true, js: true },
);

test("a source with no static length must have a proven length", () => {
	const system = get_library(path.resolve("core"));
	const errors = parse(
		`import System

func fill = (int[] xs) {
	var b = [0, 0, 0]
	b = xs
}

func fill_heap = (Array<int> xs) {
	var b = [0, 0, 0]
	b = xs
}

pub func main = () {
	fill([1, 2, 3])
	fill_heap(Array<int>(1, 2, 3))
}
`,
		system,
	).errors.map((e) => e.message);
	const message =
		"Assigning to int[3] copies 3 elements, but 'xs' isn't known to hold 3 --> " +
		"constrain its length (`xs.length == 3`)";
	expect(errors).toEqual([message, message]);
});

// More than 256 elements copies in a loop instead of one store per element.
test("a long array assignment copies too", async () => {
	await run(
		"stack_array_assign_long",
		`var int[300] a
	var int[300] b
	var i = 0
	while i < 300; i += 1 {
		a.set(i, i)
	}
	b = a
	a.set(0, 99)
	a.set(299, 98)
	Console.write("\\{a.at(0)} \\{b.at(0)} \\{b.at(150)} \\{b.at(299)}")`,
		"99 0 150 299\n",
	);
});
