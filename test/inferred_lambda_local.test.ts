import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A lambda bound without a func type (`const d = (int x, out int) => x * 2`)
// carries its own signature when every part is typed, like the annotated
// `const func (int, out int) d = ...` spelling. It used to be anonymous with
// no signature, so calling it failed with "Function not found", in a block
// or at function scope.
test("self-typed lambda locals are callable", async () => {
	const input = `import System

func id = (int x, out int) => x
func apply = (func (int, out int) f, int v, out int) => f(v)

pub func main = () {
	const base = 10
	const d = (int x, out int) => x * 2
	const b = (int x, out int) => x + base
	const q = func (int x, out int) {
		return x * 4
	}
	Console.write("\\{d(1)} \\{b(1)} \\{q(1)} \\{apply(d, 3)} \\{apply(b, 3)} ")
	if id(1) == 1 {
		const h = (int x, out int) => x * 3
		const r = h(2)
		Console.write("\\{r}")
	}
}
`;
	await build_and_check_output(input, "inferred_lambda_local", "2 11 4 6 13 6", true, {
		audit: true,
		js: true,
	});
	expect(true).toBe(true);
});

// A capture-free lambda bound to a `var` used to become a plain function, so
// reassigning the `var` failed with "Unknown variable". A reassigned one is
// now a func value like a capturing one.
test("a capture-free lambda var can be reassigned", async () => {
	const input = `import System

func id = (int x, out int) => x
func twice = (int x, out int) => x * 2
func make_adder = (int n, out func (int, out int)) {
	return (int x, out int) => x + n
}

pub func main = () {
	var func (int, out int) s = (int x, out int) => x - 1
	Console.write("\\{s(5)} ")
	s = (int x, out int) => x - 2
	Console.write("\\{s(5)} ")
	var t = (int x, out int) => x * 10
	if id(1) == 1 {
		t = make_adder(7)
	}
	Console.write("\\{t(1)} ")
	t = twice
	const k = t
	Console.write("\\{t(4)} \\{k(3)}")
}
`;
	await build_and_check_output(input, "lambda_var_reassign", "4 3 8 8 6", true, {
		audit: true,
		js: true,
	});
	expect(true).toBe(true);
});
