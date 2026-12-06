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
