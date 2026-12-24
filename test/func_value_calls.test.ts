import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports.ts";

const batch = output_batch("func_value_calls");

// Func-typed locals are callable for any signature, including `out` returns
// (previously only no-return signatures initialized from library functions
// worked). Reassignment is signature-checked. Both backends materialize the
// call as an indirect load + call through the stored function pointer.

describe("func-typed local values", () => {
	batch.test(
		"no-return signature from a user function",
		`
import System

func shout = (string s) {
	Console.write(s)
}

pub func main = (Init init) {
	var func (string,) f1 = shout
	f1("hey\\n")
	Console.write("done\\n")
}
`,
		"funcval_no_return",
		"hey\ndone\n",
		{ raw: true },
	);

	batch.test(
		"out-returning signature dispatches with the result",
		`
import System

func gt3 = (int i, out bool) => i > 3
func len_of = (string s, out int) => s.length

pub func main = (Init init) {
	var func (int, out bool) f2 = gt3
	var bool big = f2(5)
	Console.write("big=\\{big}\\n")
	var func (string, out int) f3 = len_of
	var int n = f3("abcd")
	Console.write("n=\\{n}\\n")
	Console.write("done\\n")
}
`,
		"funcval_out_return",
		"big=true\nn=4\ndone\n",
		{ raw: true },
	);

	{
		const ok_input = `
import System

func gt3 = (int i, out bool) => i > 3
func gt10 = (int i, out bool) => i > 10

pub func main = (Init init) {
	var func (int, out bool) f = gt3
	var bool a = f(5)
	f = gt10
	var bool b = f(5)
	Console.write("a=\\{a} b=\\{b}\\n")
	Console.write("done\\n")
}
`;
		batch.test(
			"reassignment swaps the target; mismatched signature rejected",
			ok_input,
			"funcval_reassign",
			"a=true b=false\ndone\n",
			{ raw: true },
		);
		test("reassignment swaps the target; mismatched signature rejected (checks)", () => {
			// valid reassignment runs
			expect(parse_raw(ok_input).errors).toEqual([]);
			// mismatched signature is rejected at check time
			const bad_input = `
import System

func gt3 = (int i, out bool) => i > 3
func wrong = (string s, out bool) => s.length > 3

pub func main = (Init init) {
	var func (int, out bool) f = gt3
	f = wrong
	Console.write("done\\n")
}
`;
			expect(
				parse_raw(bad_input).errors.some((e) => e.message.includes("Function signature mismatch")),
			).toBe(true);
		});
	}

	test("an inline lambda with extra params is rejected against a zero-param func type", () => {
		// A zero-parameter func type (`func (out string)`) carries no params
		// array, so the arity comparison used to be skipped — a lambda with an
		// extra parameter (no target param to infer its type from) slipped
		// through untyped, and the C backend emitted a prototype with an
		// untyped parameter (invalid C: "type specifier missing"). It is now a
		// signature mismatch.
		const bad_input = `
import System

struct Shout {
	func exclaim = (self, func (out string) f, out string) { return f() + "!" }
}

pub func main = (Init init) {
	var Shout s = Shout()
	Console.write_line(s.exclaim((extra, out string) => "lit"))
}
`;
		expect(
			parse_raw(bad_input).errors.some((e) => e.message.includes("Function signature mismatch")),
		).toBe(true);
	});

	// SKIPPED (D3 endgame): strings move at bindings, so the lambda env
	// OWNS the captured `prefix` — but env disposal does not free the
	// owned capture: every string-capturing lambda leaks 1 allocation
	// (compiler gap, src/). Re-enable when env string disposal is fixed.
	batch.test(
		"an inline lambda's inferred parameter type is stamped",
		`
import System

struct Shout {
	func exclaim = (self, func (string, out string) f, out string) { return f("x") + "!" }
}

pub func main = (Init init) {
	var string prefix = "L> "
	var Shout s = Shout()
	Console.write_line(s.exclaim((w, out string) => prefix + w))
}
`,
		"funcval_inline_lambda_inferred_param",
		"L> x!\n",
		{ raw: true },
	);
});

describe("func_ref", () => {
	batch.test(
		"bare func ref -- Console.write with explicit type",
		`
import System

pub func main = () {
    var func (string,) print = Console.write
    print("hello world\\n")
}
`,
		"ziglings_func_ref1",
		"hello world\n",
		{ raw: true },
	);

	batch.test(
		"bare func ref -- Console.write inferred type",
		`
import System

pub func main = () {
    var f = Console.write
    f("inferred!\\n")
}
`,
		"ziglings_func_ref2",
		"inferred!\n",
		{ raw: true },
	);
});

describe("func_value_args", () => {
	// Func-typed VALUES (params/fields/locals) are called through the closure
	// descriptor ABI: env in x0, then the visible args. Two aarch64 bugs lived in
	// that marshal path — (1) multi-arg calls assigned slots in evaluation order
	// rather than positionally (so `f(10, 3)` computed `3 - 10`), and (2) args
	// beyond the 8 register slots were never placed in the outgoing stack-arg area
	// (`mov undefined, x0`, then a bad frame for a normalizing named-function
	// thunk). Both are fixed; these lock the behavior down.

	describe("func-value argument marshalling", () => {
		batch.test(
			"a func value called through its descriptor gets positional args",
			`
import System

struct Runner {
	func run = (self, func (int, int, out int) f, out int) { return f(10, 3) }
}

pub func main = () {
	var Runner r = Runner()
	Console.write_line(r.run((a, b, out int) => a - b).to_string())
}
`,
			"funcval_args_positional",
			"7\n",
			{ raw: true },
		);

		batch.test(
			"a named function value with more than 8 int args is callable",
			`
import System

func sum9 = (int a, int b, int c, int d, int e, int f0, int g, int h, int i, out int) {
	return a + b + c + d + e + f0 + g + h + i
}

pub func main = () {
	var func (int, int, int, int, int, int, int, int, int, out int) f = sum9
	Console.write_line(f(1, 2, 3, 4, 5, 6, 7, 8, 9).to_string())
}
`,
			"funcval_args_overflow_int",
			"45\n",
			{ raw: true },
		);

		batch.test(
			"a named function value with a string arg past the registers is callable",
			`
import System

func pick = (int a, int b, int c, int d, int e, int f0, int g, int h, string s, out string) {
	return s
}

pub func main = () {
	var func (int, int, int, int, int, int, int, int, string, out string) f = pick
	Console.write_line("\\{f(1, 2, 3, 4, 5, 6, 7, 8, "ok") + "!"}")
}
`,
			"funcval_args_overflow_string",
			"ok!\n",
			{ raw: true },
		);
	});
});

describe("for_of_call", () => {
	/**
	 * `for x of <call>()` — iterating an array returned by a CALL — crashed the
	 * C backend: the loop header read the list type's compile-time `length`,
	 * which a call-returned `int[]` doesn't carry (`build_node(undefined)`).
	 * Materializing the call into a heap temp also matters for correctness — a
	 * bare call in the header would re-invoke on every condition check and
	 * element load.
	 *
	 * The fix materializes the call once (`struct Array_<T>* _list_N = <call>();`),
	 * registers the temp in heap_array_vars, and iterates via the existing heap
	 * path; the temp's declaration joins the enclosing scope frame so
	 * break/continue never free it mid-loop while normal/return paths do.
	 */

	const SRC = `
import System

func triple = (out int[]) {
	return [4, 5, 6]
}

pub func main = () {
	var int sum = 0
	for v of triple() {
		if v == 5 {
			continue
		}
		sum = sum + v
	}
	Console.write("\\{sum}\\n")
}
`;

	batch.test(
		"for x of call(): call-returned arrays iterate once, freed at exit",
		SRC,
		"for_of_call",
		"10\n",
		{ raw: true },
	);
});

describe("func_param_shadows_function", () => {
	// A zero-argument func parameter (`func (out int) make`) shadows a free
	// function of the same name. The shadowing check only matched signatures
	// with parameters, so `make()` resolved to the free `make(int)` ("Parameters
	// missing for function: make"), and the C closure call took that
	// function's parameter list. A program with its own `make` broke
	// `Map.get_or_insert`, whose parameter has that name.
	batch.test(
		"func param shadows a same-named function",
		`import System

func make = (int i, out int) {
	return i
}

func run = (func (out int) make, out int) {
	return make()
}

pub func main = () {
	var groups = Map<int, List<int>>()
	ref g = groups.get_or_insert(1, () => List<int>())
	g.push(make(3))
	Console.write_line("\\{run(() => 5)} \\{make(2)} \\{groups.get_or_panic(1).length}")
}
`,
		"func_param_shadows_function",
		"5 2 1\n",
		{ raw: true, js: true },
	);
});

describe("func_value_struct_return", () => {
	// Calling a func value that returns a value struct. The callee writes its
	// result through x8 (AAPCS64 indirect result), but on aarch64 the call
	// loaded the code pointer into x8 and never pointed x8 at a result buffer,
	// so the lambda wrote through a code address (SIGBUS). Covers a fresh
	// result temp, a declaration that presets x8, and a capturing lambda.
	batch.test(
		"func value returning a struct",
		`import System

struct Stat {
	var count = 3
	var total = 4
}

func build = (func (out Stat) make, out int) {
	const s = make()
	return s.count + s.total
}

func twice = (func (out Stat) make, out int) {
	return make().count + make().total
}

pub func main = () {
	var extra = Stat()
	extra.count = 10
	Console.write_line("\\{build(() => Stat())} \\{twice(() => Stat())} \\{build(() => extra)}")
}
`,
		"func_value_struct_return",
		"7 7 14\n",
		{ raw: true, js: true },
	);

	// Structs, traits, payload enums and `ref`s ride as addresses through a
	// func value, whether the argument is a local, a parameter, a temporary,
	// a field or a list element.
	batch.test(
		"func value taking structs, traits, enums and refs",
		`import System

pub struct Star {
	pub var int x
	pub var int y
}

pub mv struct Named {
	pub mv string name
}

pub trait Shape {
	func area = (self, out int)
}

pub struct Square: Shape {
	pub var int side
	pub func area = (self, out int) {
		return self.side * self.side
	}
}

pub struct Holder {
	pub var Star star
}

func with_local = (func (Star, out int) pick, out int) {
	const s = Star(1, 2)
	return pick(s)
}

func with_param = (Star s, func (Star, out int) pick, out int) {
	return pick(s)
}

func with_temp = (func (Star, out int) pick, out int) {
	return pick(Star(3, 4))
}

func with_field = (Holder h, func (Star, out int) pick, out int) {
	return pick(h.star)
}

func with_rows = (List<Star> rows, func (Star, out int) pick, out int) {
	var total = 0
	for row of rows {
		total += pick(row)
	}
	for i of 0..rows.length {
		total += pick(rows.at(i))
	}
	return total
}

func with_named = (Named n, func (Named, out int) pick, out int) {
	const own = Named("abc")
	return pick(n) + pick(own)
}

func with_two = (Star a, func (Star, int, Star, out int) pick, out int) {
	const b = Star(10, 20)
	return pick(a, 5, b)
}

func with_ref = (func (ref Star) change, out int) {
	var s = Star(1, 1)
	change(ref s)
	return s.x
}

func with_ref_param = (ref Star s, func (ref Star) change) {
	change(ref s)
}

func with_shape = (func (Shape, out int) pick, out int) {
	const sq = Square(3)
	return pick(sq)
}

func generic<T> = (T value, func (T, out int) pick, out int) {
	return pick(value)
}

func bump = (func (ref int) change, out int) {
	var n = 1
	change(ref n)
	return n
}

pub enum Res {
	case ok(int n)
	case bad
}
func use_enum = (func (Res, out int) pick, out int) {
	const r = Res.ok(5)
	return pick(r) + pick(Res.ok(6))
}

func fwd = (Shape s, func (Shape, out int) pick, out int) {
	return pick(s)
}

pub mv struct Op {
	pub mv func (Star, out int) run
}

func say = (string n, func (string, Star, out int) pick, out int) {
	const s = Star(2, 3)
	return pick(n, s)
}

func swap = (Star s, func (Star, out Star) f, out Star) {
	const t = f(s)
	return f(t)
}

pub mv struct Change {
	pub mv func (ref Star) run
}

pub func main = () {
	const sum = (Star s, out int) => s.x * 10 + s.y
	Console.write_line("\\{with_local(sum)}")
	Console.write_line("\\{with_param(Star(5, 6), sum)}")
	Console.write_line("\\{with_temp(sum)}")
	Console.write_line("\\{with_field(Holder(Star(7, 8)), sum)}")
	var rows = List<Star>()
	rows.push(Star(1, 1))
	rows.push(Star(2, 2))
	Console.write_line("\\{with_rows(rows, sum)}")
	Console.write_line("\\{with_named(Named("ab"), (Named n, out int) => n.name.length)}")
	Console.write_line("\\{with_two(Star(1, 2), (Star a, int k, Star b, out int) => a.x + k + b.y)}")
	Console.write_line("\\{with_ref(func (ref Star s) { s.x = 42 })}")
	var held = Star(0, 0)
	with_ref_param(ref held, func (ref Star s) { s.x = 9 })
	Console.write_line("\\{held.x}")
	Console.write_line("\\{with_shape((Shape s, out int) => s.area())}")
	Console.write_line("\\{generic(Star(4, 4), (Star s, out int) => s.x)}")
	const f = sum
	const local = Star(6, 1)
	Console.write_line("\\{f(local)}")
	Console.write_line("\\{bump(func (ref int n) { n = 7 })}")
	Console.write_line("\\{use_enum(func (Res r, out int) {
		return match r {
			case .ok(n) -> n
			case .bad -> 0
		}
	})}")
	Console.write_line("\\{fwd(Square(4), (Shape s, out int) => s.area())}")
	const op = Op((Star s, out int) => s.x * 10 + s.y)
	const st = Star(3, 9)
	Console.write_line("\\{op.run(st)}")
	Console.write_line("\\{op.run(Star(1, 5))}")
	Console.write_line("\\{say("four", (string n, Star s, out int) => n.length + s.y)}")
	const r = swap(Star(1, 2), (Star s, out Star) => Star(s.y, s.x + 10))
	Console.write_line("\\{r.x} \\{r.y}")
	const change = Change(func (ref Star s) { s.x = 88 })
	var changed = Star(1, 1)
	change.run(ref changed)
	Console.write_line("\\{changed.x}")
}
`,
		"func_value_struct_args",
		"12\n56\n34\n78\n66\n5\n26\n42\n9\n9\n4\n61\n7\n11\n16\n39\n15\n7\n11 12\n88\n",
		{ raw: true, js: true },
	);

	// A `ref string` is one address, so the argument after it stays in place.
	batch.test(
		"func value taking a ref string before another argument",
		`import System

func rename = (ref string s, int k) {
	s = "\\{s}\\{k}"
}

func apply = (ref string s, func (ref string, int) f) {
	f(ref s, 7)
}

func word = (int n, out string) {
	return "a\\{n}"
}

pub func main = () {
	var s = word(1)
	apply(ref s, rename)
	Console.write_line(s)
}
`,
		"func_value_ref_string",
		"a17\n",
		{ raw: true, js: true },
	);

	// The C call casts the code pointer to a type that has to name the concrete
	// struct: a bare `List` isn't a C type.
	batch.test(
		"func value and field returning a generic struct",
		`import System

struct Dot {
	var int x
	var int y
}

mv struct Maker {
	mv func (int, out List<int>) make
	mv func (int, out Dot) dot
}

func up_to = (int n, out List<int>) {
	var xs = List<int>()
	for i of 0..n {
		xs.push(i)
	}
	return xs
}

func dot_at = (int n, out Dot) => Dot(n, n + 1)

func twice = (Dot d, out List<Dot>) {
	var ds = List<Dot>()
	ds.push(d)
	ds.push(Dot(d.x * 2, d.y * 2))
	return ds
}

func total<T> = (T start, func (T, out List<T>) next, func (T, out int) score, out int) {
	const items = next(start)
	var sum = 0
	for item of items {
		sum += score(item)
	}
	return sum
}

pub func main = () {
	const func (int, out List<int>) f = up_to
	const xs = f(3)
	Console.write_line("\\{xs.length}")
	const m = Maker(up_to, dot_at)
	const ys = m.make(4)
	const d = m.dot(5)
	Console.write_line("\\{ys.length} \\{d.y}")
	Console.write_line("\\{total(Dot(1, 2), twice, (Dot p, out int) => p.x + p.y)}")
}
`,
		"func_value_generic_return",
		"3\n4 6\n9\n",
		{ raw: true, js: true },
	);
});
