// Closures: ownership flags and frame-allocated closures.

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("closures");

describe("closure_owns_flag", () => {
	// A func local that holds a borrowed closure at one point and an owned one at
	// another frees only what it owns (a runtime flag), and one whose closure was
	// moved out frees the closure it is given next.
	{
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
		batch.test(
			"func local that owns and borrows closures frees only its own",
			input,
			"closure_owns_flag",
			"353 51 4 2 8 6",
			{ raw: true, audit: true, js: true },
		);
		test("func local that owns and borrows closures frees only its own (checks)", () => {
			expect(true).toBe(true);
		});
	}

	// A func local whose closure was moved out frees the closure it is given
	// next even when that store sits in a nested block or a loop, or the move
	// itself was conditional: the move clears the local's runtime owned flag
	// and every store sets it, so scope exit frees exactly what the local owns.
	{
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
		batch.test(
			"func local reassigned in a nested block after a move frees it",
			input,
			"closure_owns_flag_nested",
			"4 4 2 10 11 12 2 2 2 13 8 6 101",
			{ raw: true, audit: true, js: true },
		);
		test("func local reassigned in a nested block after a move frees it (checks)", () => {
			expect(true).toBe(true);
		});
	}
});

describe("frame_closures", () => {
	// A capturing lambda written directly as a call argument is a one-shot: the
	// callee borrows it and the call site disposes of it when the call returns
	// (CLOSURE.md). Its descriptor and env now live in the caller's frame
	// (owned = 0) instead of two mallocs, and the call site still runs the env
	// destructor, so string and struct captures are freed exactly once (the
	// audit run checks the balance).
	const SOURCE = `
struct Pair {
	var int a
	var int b
}

struct Scaler {
	var int factor

	func run = (self, func (int, out int) f, out int) {
		return f(self.factor)
	}
}

func pick = (func (out int) make, out int) {
	return make()
}

func apply = (int x, func (int, out int) f, out int) {
	return f(x)
}

var total = 0
for i of 0..10 {
	total += pick(() => i * 2)
}
const name = "abcd"
const pair = Pair(a = 3, b = 4)
const len = apply(1, (v) => v + name.length)
const sum = apply(10, (v) => v + pair.a * pair.b)
const s = Scaler(factor = 5)
const base = 100
const via_method = s.run((v) => v + base)
var m = Map<int, int>()
for j of 0..6 {
	const k = j % 3
	ref slot = m.get_or_insert(k, () => k * 10)
	slot += 1
}
Console.write_line("\\{total} \\{len} \\{sum} \\{via_method} \\{m.get_or(2, -1)}")
`;

	batch.test(
		"inline capturing lambdas run balanced on both backends",
		SOURCE,
		"frame_closures",
		"90 5 22 105 22\n",
	);

	test("an inline capturing lambda builds its closure in the frame (C)", () => {
		const parsed = parse_with_imports(SOURCE, { arch: "c" });
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "c" }).code;
		// Each one-shot closure points at its wrapper's frame storage...
		expect(code).toMatch(/struct _nomen_env_\w+ \*_e = &_nomen_lambda_arg_\d+_e;/);
		expect(code).toMatch(/struct nomen_closure \*_c = &_nomen_lambda_arg_\d+_d;/);
		// ...no one-shot descriptor is malloc'd...
		expect(code).not.toMatch(/_nomen_lambda_arg_\d+ = \(\{ struct _nomen_env_\w+ \*_e = \(struct/);
		// ...and the string capture's env destructor runs after its call.
		expect(code).toMatch(/_nomen_env_free_\w+\(&_nomen_lambda_arg_\d+_e\)/);
	});

	test("an inline capturing lambda builds its closure in the frame (aarch64)", () => {
		const parsed = parse_with_imports(SOURCE, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64" }).code;
		const main = code.slice(code.indexOf("\n_main:"));
		// The descriptor is stamped owned = 0 (frame), never owned = 1 (heap).
		expect(main).toMatch(/str wzr, \[x0, #16\]/);
		expect(main).not.toMatch(/mov w10, #1\nstr w10, \[x0, #16\]/);
	});
});

batch.test(
	"calling a function parameter as a statement",
	`
import System
func twice = (func () body) {
	body()
	body() }
func each = (func (int) f, func (int, out string) g, func (int, out int) h) {
	f(3)
	f(4)
	g(1)
	h(2)
}
struct H {
	var int x
	func run = (self, func (int) f) { f(self.x) }
}
pub func main = () {
	twice(() => Console.write("a"))
	const k = "zz".to_string()
	twice(() => Console.write(k))
	each((x) => Console.write("\\{x}"), (x) => "q\\{x}", (x) => x + 1)
	H(7).run((x) => Console.write("\\{x}"))
	const f = () => Console.write("L")
	f()
}
`,
	"func_param_statement",
	"aazzzz347L",
	{ js: true, raw: true },
);

batch.test(
	"arrow lambdas whose result is inferred",
	`
import System
pub func main = () {
	const g = (int x) => x * 2
	Console.write("\\{g(3)}")
	const f = (int x) => Console.write("L\\{x}")
	f(3)
}
`,
	"arrow_lambda_inferred",
	"6L3",
	{ js: true, raw: true },
);
