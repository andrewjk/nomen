import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A func local that holds a borrowed closure at one point and an owned one at
// another frees only what it owns (a runtime flag), and one whose closure was
// moved out frees the closure it is given next.
test("func local that owns and borrows closures frees only its own", async () => {
	const input = `import System

func make_adder = (int n, out func (int, out int)) {
	return (int x, out int) => x + n
}
func twice = (int x, out int) => x * 2

func run = (func (int, out int) f, out int) {
	var func (int, out int) g = f
	const a = g(1)
	g = make_adder(100)
	const b = g(1)
	g = f
	g = make_adder(200)
	return a + b + g(1)
}

pub func main = () {
	const h = make_adder(50)
	Console.write("\\{run(h)} \\{h(1)} ")
	var g = make_adder(1)
	const k = g
	g = make_adder(3)
	Console.write("\\{g(1)} \\{k(1)} ")
	var func (int, out int) m = twice
	m = make_adder(5)
	m = twice
	const n = m
	Console.write("\\{m(4)} \\{n(3)}")
}
`;
	await build_and_check_output(input, "closure_owns_flag", "353 51 4 2 8 6", true, {
		audit: true,
		js: true,
	});
	expect(true).toBe(true);
});

// A func local whose closure was moved out frees the closure it is given
// next even when that store sits in a nested block or a loop, or the move
// itself was conditional: the move clears the local's runtime owned flag
// and every store sets it, so scope exit frees exactly what the local owns.
test("func local reassigned in a nested block after a move frees it", async () => {
	const input = `import System

func id = (int x, out int) => x
func make_adder = (int n, out func (int, out int)) {
	return (int x, out int) => x + n
}

func pick = (int n, out func (int, out int)) {
	var g = make_adder(1)
	const k = g
	Console.write("\\{k(1)} ")
	if n > 0 {
		g = make_adder(n)
		return g
	}
	return make_adder(100)
}

pub func main = () {
	var g = make_adder(1)
	const k = g
	if id(1) == 1 {
		g = make_adder(3)
		Console.write("\\{g(1)} ")
	}
	var e = make_adder(1)
	const ek = e
	if id(1) == 1 {
		e = make_adder(3)
	} else {
		e = make_adder(5)
	}
	Console.write("\\{e(1)} \\{ek(1)} ")
	var w = make_adder(0)
	var i = 0
	while i < id(3); i += 1 {
		const wk = w
		Console.write("\\{wk(10)} ")
		w = make_adder(i + 1)
	}
	var c = make_adder(1)
	if id(1) == 2 {
		const ck = c
		Console.write("\\{ck(1)} ")
	}
	c = make_adder(7)
	const a = pick(id(5))
	const b = pick(id(0))
	Console.write("\\{k(1)} \\{w(10)} \\{c(1)} \\{a(1)} \\{b(1)}")
}
`;
	await build_and_check_output(
		input,
		"closure_owns_flag_nested",
		"4 4 2 10 11 12 2 2 2 13 8 6 101",
		true,
		{ audit: true, js: true },
	);
	expect(true).toBe(true);
});
