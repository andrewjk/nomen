import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `Array<Box<T>>`, on aarch64, C (audit leak-checked) and JS: each slot owns
// its wrapper. `Array.with`, `set`, `copy`, `+` and `*` clone it (the
// pointee's owned state too), so a copy is independent; the buffer destroys
// and frees every element.

const prelude = `import System

mv struct P {
	var int v
	mv string s
}

mv struct H {
	var Array<Box<P>> xs
}

func show = (Array<Box<P>> xs) {
	for b of xs {
		Console.write("\\{b.v}\\{b.s} ")
	}
}

func eat = (mv Array<Box<P>> xs) {
	show(xs)
}
`;

async function run(name: string, body: string, expected: string): Promise<void> {
	await build_and_check_output(
		`${prelude}
func run = () {
${body}
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
		name,
		expected,
		true,
		{ js: true, audit: true },
	);
}

test("a literal's boxes are destroyed with the array", async () => {
	await run(
		"array_box_literal",
		`	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b")), Box<P>(P(2, "c" + "d"))]
	const t = a.at(0)
	Console.write("\\{t.s} ")
	show(a)`,
		"ab 1ab 2cd \n",
	);
});

test("Array.with clones the seed into every slot", async () => {
	await run(
		"array_box_with",
		`	var a = Array.with(Box<P>(P(1, "a" + "b")), 2)
	show(a)`,
		"1ab 1ab \n",
	);
});

test("set destroys the displaced box and clones the new one", async () => {
	await run(
		"array_box_set",
		`	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b"))]
	a.set(0, Box<P>(P(2, "c" + "d")))
	show(a)`,
		"2cd \n",
	);
});

test("copy clones every box", async () => {
	await run(
		"array_box_copy",
		`	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b"))]
	var b = a.copy()
	for ref x of b {
		x.v = 5
	}
	a.set(0, Box<P>(P(7, "x" + "y")))
	show(a)
	show(b)`,
		"7xy 5ab \n",
	);
});

test("+ and * clone the boxes", async () => {
	await run(
		"array_box_ops",
		`	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b"))]
	const b = a + a
	const c = a * 2
	show(b)
	show(c)`,
		"1ab 1ab 1ab 1ab \n",
	);
});

test("an Array<Box<T>> struct field owns its boxes", async () => {
	await run(
		"array_box_field",
		`	var h = H(Array.with(Box<P>(P(1, "a" + "b")), 2))
	h.xs.set(1, Box<P>(P(2, "c" + "d")))
	show(h.xs)
	const d = h.xs.copy()
	show(d)`,
		"1ab 2cd 1ab 2cd \n",
	);
});

test("an mv Array<Box<T>> param takes the buffer", async () => {
	await run(
		"array_box_mv_param",
		`	const a = Array.with(Box<P>(P(1, "a" + "b")), 2)
	eat(mv a)`,
		"1ab 1ab \n",
	);
});

test("for ref writes through a box element", async () => {
	await run(
		"array_box_for_ref",
		`	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b"))]
	for ref x of a {
		x.v = 5
	}
	show(a)`,
		"5ab \n",
	);
});
