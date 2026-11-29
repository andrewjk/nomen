import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Binding a fixed-size array to a new name copies it (SPEC, "Copies, Moves
// and Borrows"): writing through either name leaves the other alone. It used
// to bind the same storage on every backend (and on aarch64 a `const` copy
// read zeros, a struct array failed to build in C, and a `const` array
// parameter could be written through a `var` copy in the callee).

const prelude = `import System

struct P {
	var int k
}

struct H {
	var int[2] xs = [1, 2]
}

func poke = (int[] xs) {
	var b = xs
	if b.length > 1 {
		b.set(1, 50)
	}
}
`;

async function run(name: string, body: string, expected: string, js = true): Promise<void> {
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
		{ js, audit: true },
	);
}

test("a var binding copies the array", async () => {
	await run(
		"stack_array_binding_var",
		`var a = [1, 2, 3]
	var b = a
	b.set(1, 50)
	var int[3] f = a
	f.set(2, 60)
	Console.write("\\{a.at(1)} \\{a.at(2)} \\{b.at(1)} \\{f.at(2)}")`,
		"2 3 50 60\n",
	);
});

test("a const binding keeps the old values", async () => {
	await run(
		"stack_array_binding_const",
		`const a = [1, 2, 3]
	var b = a
	b.set(1, 50)
	var c = [4, 5, 6]
	const d = c
	c.set(1, 70)
	Console.write("\\{a.at(1)} \\{b.at(1)} \\{c.at(1)} \\{d.at(1)}")`,
		"2 50 70 5\n",
	);
});

test("struct elements, a field, and a parameter", async () => {
	await run(
		"stack_array_binding_sources",
		`var a = [P(1), P(2)]
	var b = a
	b.set(0, P(9))
	var h = H()
	var x = h.xs
	x.set(0, 50)
	const n = [1, 2, 3]
	poke(n)
	Console.write("\\{a.at(0).k} \\{b.at(0).k} \\{h.xs.at(0)} \\{x.at(0)} \\{n.at(1)}")`,
		"1 9 1 50 2\n",
	);
});

// JS doesn't build an array from a range yet (FOLLOWUP.md).
test("an array built from a range", async () => {
	await run(
		"stack_array_binding_range",
		`var a = 0 .. 3
	var b = a
	Console.write("\\{a.at_or(1, 0)} \\{b.at_or(2, 0)}")`,
		"1 2\n",
		false,
	);
});
