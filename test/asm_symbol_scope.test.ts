import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("asm_symbol_scope");

// Symbols and labels the backends derive from a LOCAL name (a
// declaration-lambda's binding, an array local's cleanup loop) or from a
// per-module counter must stay unique across the whole program: two
// functions may use the same local names. Each program below repeats its
// names in two functions, and the batch puts the tests side by side in one
// program (each test body becomes its own function), so they repeat across
// tests too.

describe("declaration-lambdas are scoped to their function", () => {
	batch.test(
		"same-named lambdas in two functions",
		`import System

func apply = (func (int, out int) f, int x, out int) { return f(x) }

func one = () {
	var func (int, out int) quad = (y) => y * 4
	var func (int, out int) f = (x, out int) => x * 2
	const h = (int x, out int) => x + 100
	Console.write_line("\\{apply(quad, 3)} \\{f(3)} \\{h(1)}")
}

func two = () {
	var func (int, out int) quad = (y) => y * 5
	var func (int, out int) f = (x, out int) => x * 3
	const h = (int x, out int) => x + 200
	Console.write_line("\\{apply(quad, 3)} \\{f(3)} \\{h(1)}")
}

pub func main = () {
	one()
	two()
}
`,
		"asm_scope_decl_lambda",
		"12 6 101\n15 9 201\n",
		{ raw: true, js: true },
	);

	batch.test(
		"same-named capturing and reassigned lambdas in two functions",
		`import System

func apply = (func (int, out int) f, int x, out int) { return f(x) }

func one = () {
	var k = 10
	var func (int, out int) quad = (x) => x + k
	var func (int, out int) f = (x, out int) => x * 7
	f = (x, out int) => x * 8
	Console.write_line("\\{quad(1)} \\{apply(quad, 2)} \\{f(1)}")
}

func two = () {
	var k = 20
	var func (int, out int) quad = (x) => x + k
	var func (int, out int) f = (x, out int) => x * 9
	f = (x, out int) => x * 10
	Console.write_line("\\{quad(1)} \\{apply(quad, 2)} \\{f(1)}")
}

pub func main = () {
	one()
	two()
}
`,
		"asm_scope_capture_lambda",
		"11 12 8\n21 22 10\n",
		{ raw: true, js: true },
	);
});

describe("array cleanup labels are unique per program", () => {
	batch.test(
		"same-named box and owned-string arrays in two functions",
		`import System

mv struct P {
	var int v
	mv string s
}

func one = () {
	var Array<Box<P>> a = [Box<P>(P(1, "a" + "b")), Box<P>(P(2, "c" + "d"))]
	var Array<string> filler = Array<string>.with("x" + "y", 2)
	Console.write_line("\\{a.at(0).s} \\{filler.at(1)}")
}

func two = () {
	var Array<Box<P>> a = [Box<P>(P(3, "e" + "f"))]
	var Array<string> filler = Array<string>.with("z" + "w", 3)
	Console.write_line("\\{a.at(0).s} \\{filler.at(2)}")
}

pub func main = () {
	one()
	two()
}
`,
		"asm_scope_array_cleanup",
		"ab xy\nef zw\n",
		{ raw: true, js: true },
	);

	batch.test(
		"the same cleanup in a second test",
		`import System

mv struct P {
	var int v
	mv string s
}

pub func main = () {
	var Array<Box<P>> a = [Box<P>(P(4, "g" + "h"))]
	var Array<string> filler = Array<string>.with("u" + "v", 1)
	Console.write_line("\\{a.at(0).s} \\{filler.at(0)}")
}
`,
		"asm_scope_array_cleanup_2",
		"gh uv\n",
		{ raw: true, js: true },
	);
});

describe("null-chain and ?? labels do not collide", () => {
	batch.test(
		"chain values beside ?? over chains",
		`import System

func size = (Array<int>? xs, out int) {
	return xs?.length ?? -1
}

pub func main = () {
	var Array<int>? a = null
	const m = a?.length
	var o = "\\{a?.length ?? -1} \\{m ?? 0}"
	a = [4, 5, 6]
	const n = a?.length
	o = o + " \\{a?.at_or(1, 0) ?? -1} \\{n ?? 0} \\{size(null)} \\{size([1, 2])}"
	Console.write_line(o)
}
`,
		"asm_scope_null_chain",
		"-1 0 5 3 -1 2\n",
		{ raw: true, js: true },
	);
});
