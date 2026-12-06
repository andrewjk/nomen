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
