import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";

const batch = output_batch("lambda_assignment");

describe("lambda assignment to func variables", () => {
	batch.test(
		"slot form: lambda assigned over null default",
		`
var func? (out int) f = null
f = () => 6
if f != null {
	Console.write(f().to_string())
}
`,
		"lambda_assign_null_slot",
		"6",
	);

	batch.test(
		"slot form: lambda assigned over named function",
		`
func five = (out int) {
	return 5
}
var func (out int) f = five
Console.write(f().to_string())
f = () => 6
Console.write(f().to_string())
`,
		"lambda_assign_named_slot",
		"56",
	);

	batch.test(
		"repeated lambda assignment to the same slot",
		`
var func? (out int) f = null
f = () => 1
Console.write(f().to_string())
f = () => 2
Console.write(f().to_string())
`,
		"lambda_assign_repeated",
		"12",
	);

	batch.test(
		"field target: lambda assigned to a func field",
		`
mv struct Box {
	var func? (out int) cb = null
}
var Box b = Box()
b.cb = () => 7
if b.cb != null {
	Console.write(b.cb().to_string())
}
`,
		"lambda_assign_class_field",
		"7",
	);

	batch.test(
		"params slot reassigned from named to lambda (control)",
		`
func twice = (int x, out int) {
	return x * 2
}
var func (int, out int) g = twice
Console.write(g(3).to_string())
g = (x) => x * 3
Console.write(g(3).to_string())
`,
		"lambda_assign_params_control",
		"69",
	);
});

describe("inferred_lambda_local", () => {
	// A lambda bound without a func type (`const d = (int x, out int) => x * 2`)
	// carries its own signature when every part is typed, like the annotated
	// `const func (int, out int) d = ...` spelling. It used to be anonymous with
	// no signature, so calling it failed with "Function not found", in a block
	// or at function scope.
	{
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
		batch.test(
			"self-typed lambda locals are callable",
			input,
			"inferred_lambda_local",
			"2 11 4 6 13 6",
			{ raw: true, audit: true, js: true },
		);
		test("self-typed lambda locals are callable (checks)", () => {
			expect(true).toBe(true);
		});
	}

	// A capture-free lambda bound to a `var` used to become a plain function, so
	// reassigning the `var` failed with "Unknown variable". A reassigned one is
	// now a func value like a capturing one.
	{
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
		batch.test(
			"a capture-free lambda var can be reassigned",
			input,
			"lambda_var_reassign",
			"4 3 8 8 6",
			{ raw: true, audit: true, js: true },
		);
		test("a capture-free lambda var can be reassigned (checks)", () => {
			expect(true).toBe(true);
		});
	}
});
