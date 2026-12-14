import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { parse_program, parse_raw } from "./parse_with_imports.ts";

// Func-typed locals are callable for any signature, including `out` returns
// (previously only no-return signatures initialized from library functions
// worked). Reassignment is signature-checked. Both backends materialize the
// call as an indirect load + call through the stored function pointer.

describe("func-typed local values", () => {
	test("no-return signature from a user function", async () => {
		const input = `
import System

func shout = (string s) {
	Console.write(s)
}

pub func main = (Init init) {
	var func (string,) f1 = shout
	f1("hey\\n")
	Console.write("done\\n")
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		await build_and_check_output(input, "funcval_no_return", "hey\ndone\n", true);
	});

	test("out-returning signature dispatches with the result", async () => {
		const input = `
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
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
		await build_and_check_output(input, "funcval_out_return", "big=true\nn=4\ndone\n", true);
	});

	test("reassignment swaps the target; mismatched signature rejected", async () => {
		// valid reassignment runs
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
		expect(parse_raw(ok_input).errors).toEqual([]);
		await build_and_check_output(ok_input, "funcval_reassign", "a=true b=false\ndone\n", true);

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

	test("an inline lambda's inferred parameter type is stamped", async () => {
		// SKIPPED (D3 endgame): strings move at bindings, so the lambda env
		// OWNS the captured `prefix` — but env disposal does not free the
		// owned capture: every string-capturing lambda leaks 1 allocation
		// (compiler gap, src/). Re-enable when env string disposal is fixed.
		await build_and_check_output(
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
			true,
		);
	});
});

describe("func_ref", () => {
	test("bare func ref -- Console.write with explicit type", async () => {
		const input = `
import System

pub func main = () {
    var func (string,) print = Console.write
    print("hello world\\n")
}
`;
		const parsed = parse_program(input);
		expect(parsed.errors).toEqual([]);
		await build_and_check_output(input, "ziglings_func_ref1", "hello world\n", true);
	});

	test("bare func ref -- Console.write inferred type", async () => {
		const input = `
import System

pub func main = () {
    var f = Console.write
    f("inferred!\\n")
}
`;
		const parsed = parse_program(input);
		expect(parsed.errors).toEqual([]);
		await build_and_check_output(input, "ziglings_func_ref2", "inferred!\n", true);
	});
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
		test("a func value called through its descriptor gets positional args", async () => {
			await build_and_check_output(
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
				true,
			);
		});

		test("a named function value with more than 8 int args is callable", async () => {
			await build_and_check_output(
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
				true,
			);
		});

		test("a named function value with a string arg past the registers is callable", async () => {
			await build_and_check_output(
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
				true,
			);
		});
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

	test("for x of call(): call-returned arrays iterate once, freed at exit", async () => {
		await build_and_check_output(SRC, "for_of_call", "10\n", true);
	});
});

describe("func_param_shadows_function", () => {
	// A zero-argument func parameter (`func (out int) make`) shadows a free
	// function of the same name. The shadowing check only matched signatures
	// with parameters, so `make()` resolved to the free `make(int)` ("Parameters
	// missing for function: make"), and the C closure call took that
	// function's parameter list. A program with its own `make` broke
	// `Map.get_or_insert`, whose parameter has that name.
	test("func param shadows a same-named function", async () => {
		const input = `import System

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
`;
		await build_and_check_output(input, "func_param_shadows_function", "5 2 1\n", true, {
			audit: true,
			js: true,
		});
	});
});

describe("func_value_struct_return", () => {
	// Calling a func value that returns a value struct. The callee writes its
	// result through x8 (AAPCS64 indirect result), but on aarch64 the call
	// loaded the code pointer into x8 and never pointed x8 at a result buffer,
	// so the lambda wrote through a code address (SIGBUS). Covers a fresh
	// result temp, a declaration that presets x8, and a capturing lambda.
	test("func value returning a struct", async () => {
		const input = `import System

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
`;
		await build_and_check_output(input, "func_value_struct_return", "7 7 14\n", true, {
			audit: true,
			js: true,
		});
	});
});
