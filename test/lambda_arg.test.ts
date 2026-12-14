import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports.ts";

const batch = output_batch("lambda_arg");

// A lambda (`(x) => x * 3`) used as a func-typed VALUE. The checker gives
// each anonymous lambda a program-unique emission name (both backends lower
// it to a file-scope function: aarch64 passes `adr` of the label, C hoists
// the definition to file scope and uses the identifier), and infers its
// parameter/return types from the target signature. Covers call arguments —
// including a func-typed struct FIELD's ctor parameter — func-typed locals,
// and func-typed field assignment.

function run(name: string, expected: string, body: string) {
	const input = `import System\n${body}`;
	const parsed = parse_raw(input);
	if (parsed.errors.length) {
		throw new Error(`${name} REJECTED: ${parsed.errors.map((e) => e.message).join(" | ")}`);
	}
	return build_and_check_output(input, name, expected, true);
}

describe("lambda as a func-typed value", () => {
	test("direct call argument", async () => {
		await run(
			"lambda_arg_call",
			"12\n",
			`
func apply = (func (int, out int) f, int x, out int) { return f(x) }
pub func main = (Init init) {
	Console.write_line("\\{apply((y) => y * 4, 3)}")
}
`,
		);
	});

	test("ctor argument to a func-typed field (Rule shape)", async () => {
		await run(
			"lambda_arg_ctor",
			"12\n",
			`
struct Rule {
	var func (int, out int) f
}
pub func main = (Init init) {
	var Rule r = Rule((x) => x * 3)
	Console.write_line("\\{r.f(4)}")
}
`,
		);
	});

	test("func-typed local declared with a lambda", async () => {
		await run(
			"lambda_decl_local",
			"12\n",
			`
func apply = (func (int, out int) f, int x, out int) { return f(x) }
pub func main = (Init init) {
	var func (int, out int) quad = (y) => y * 4
	Console.write_line("\\{apply(quad, 3)}")
}
`,
		);
	});

	test("a capture-free declaration-lambda called directly", async () => {
		// A capture-free declaration-lambda is dual-natured: it resolves as a
		// direct function call under its own name. The aarch64 inline path
		// must not splice it (a closure callee's hidden env shifts the
		// argument registers — inlining read the shifted registers and
		// produced garbage).
		await run(
			"lambda_decl_direct_call",
			"6\n",
			`
pub func main = (Init init) {
	var func (int, out int) f = (x, out int) => x * 2
	Console.write_line("\\{f(3)}")
}
`,
		);
	});

	test("two lambdas in one program get distinct functions", async () => {
		await run(
			"lambda_arg_two",
			"12\n4\n",
			`
func apply = (func (int, out int) f, int x, out int) { return f(x) }
pub func main = (Init init) {
	Console.write_line("\\{apply((y) => y * 4, 3)}")
	Console.write_line("\\{apply((y) => y + 1, 3)}")
}
`,
		);
	});

	test("lambda with a string param and return", async () => {
		await run(
			"lambda_arg_string",
			"hi!\n",
			`
func apply_str = (func (string, out string) f, string s, out string) { return f(s) }
pub func main = (Init init) {
	Console.write_line(apply_str((t) => t + "!", "hi"))
}
`,
		);
	});

	test("field assignment (r.f = lambda), twice", async () => {
		await run(
			"lambda_assign_field",
			"12\n5\n",
			`
func dbl = (int x, out int) { return x * 2 }
struct Rule {
	var func (int, out int) f
}
pub func main = (Init init) {
	var Rule r = Rule(dbl)
	r.f = (x) => x * 3
	Console.write_line("\\{r.f(4)}")
	r.f = (x) => x + 1
	Console.write_line("\\{r.f(4)}")
}
`,
		);
	});

	test("field default value lambda", async () => {
		await run(
			"lambda_field_default",
			"10\n",
			`
struct Rule {
	var func (int, out int) f = (x) => x + 10
}
pub func main = (Init init) {
	var Rule r = Rule()
	Console.write_line("\\{r.f(0)}")
}
`,
		);
	});

	test("file-scope func-typed declaration with a lambda", async () => {
		await run(
			"lambda_global_decl",
			"12\n",
			`
func apply = (func (int, out int) f, int x, out int) { return f(x) }
var func (int, out int) quad = (y) => y * 4
pub func main = (Init init) {
	Console.write_line("\\{apply(quad, 3)}")
}
`,
		);
	});

	test("lambda inside a generic function (cloned per instantiation)", async () => {
		await run(
			"lambda_generic",
			"20\n200\n",
			`
struct Box<T> {
	var T value
}
func apply = (func (int, out int) f, int x, out int) { return f(x) }
func twice<T> = (Box<T> box, out int) {
	return apply((y) => y * 2, box.value)
}
pub func main = (Init init) {
	var Box<int> a = Box<int>(10)
	var Box<int> b = Box<int>(100)
	Console.write_line("\\{twice(a)}")
	Console.write_line("\\{twice(b)}")
}
`,
		);
	});

	test("lambda with a mismatched parameter count is rejected", () => {
		const input = `import System
func apply = (func (int, out int) f, int x, out int) { return f(x) }
pub func main = (Init init) {
	var func (int, out int) f = (a, b) => a + b
	Console.write_line("\\{apply(f, 3)}")
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});
});

describe("the keyword anonymous function form", () => {
	// The two remaining value shapes: the arrow expression `(params) => e`
	// and the keyword block `func (params) { body }`. `=>` takes a single
	// expression only — a block body requires the `func` keyword — and a
	// self-typed BLOCK body must declare its return (`out T`); rejecting an
	// undeclared one is correct, and the last tests pin that.
	test("keyword form with a block body", async () => {
		await run(
			"lambda_func_keyword_block",
			"12\n",
			`
func apply = (func (int, out int) f, int x, out int) { return f(x) }
pub func main = (Init init) {
	Console.write_line("\\{apply(func (int y, out int) { return y * 4 }, 3)}")
}
`,
		);
	});

	test("keyword form with an arrow expression body", async () => {
		await run(
			"lambda_func_keyword_arrow",
			"12\n",
			`
func apply = (func (int, out int) f, int x, out int) { return f(x) }
pub func main = (Init init) {
	Console.write_line("\\{apply(func (int y) => y * 4, 3)}")
}
`,
		);
	});

	test("an inline block without the arrow is rejected", () => {
		// `(params) { body }` is not a lambda: block bodies require the
		// `func` keyword, so the `{` after the group is a plain syntax error.
		const input = `import System

func apply = (func (int, out int) f, int x, out int) { return f(x) }
pub func main = (Init init) {
	Console.write_line("\\{apply((int y, out int) { return y * 4 }, 3)}")
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("keyword form captures an enclosing local", async () => {
		await run(
			"lambda_func_keyword_capture",
			"30\n",
			`
func apply = (func (out int) f, out int) { return f() }
pub func main = (Init init) {
	var int base = 10
	// Bound to a local first: an inline capturing arg is a borrowed temp the
	// call site does not yet dispose (FOLLOWUP.md) — the local's scope exit
	// owns the descriptor.
	var func (out int) f = func (out int) { return base * 3 }
	Console.write_line("\\{apply(f)}")
}
`,
		);
	});

	test("a keyword block body without a declared return is rejected", () => {
		const input = `import System

func apply = (func (out int) f, out int) { return f() }

pub func main = (Init init) {
	var int a = 1
	var int r = apply(func () { return a + 1 })
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("no 'out' return type");
	});

	test("a keyword block body with a declared return must return", () => {
		// Same parse-time `Missing return` check as named functions: a block
		// body that declares `out T` must contain a `return`.
		const input = `import System

func apply = (func (out int) f, out int) { return f() }

pub func main = (Init init) {
	var int r = apply(func (out int) { var int a = 1 })
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Missing return");
	});

	test("an arrow must be followed by an expression (no `=> { ... }`)", () => {
		const input = `import System

func apply = (func (out int) f, out int) { return f() }

pub func main = (Init init) {
	var int a = 1
	var int r = apply(() => { return a + 1 })
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("'=>' must be followed by an expression");
	});
});

describe("signature-merged lambdas miss their return", () => {
	// A lambda whose return type comes from the TARGET signature (not its own
	// `out T` param) skips the parse-time `Missing return` check — the checker
	// merges the return type in, and each merge site re-runs the net here.
	// Block-bodied only, exactly once per site (self-typed lambdas are caught
	// at parse and must not double-report).
	function expect_one_missing_return(body: string) {
		const input = `import System
${body}
`;
		const messages = parse_raw(input)
			.errors.map((e) => e.message)
			.filter((m) => m === "Missing return");
		expect(messages).toHaveLength(1);
	}

	test("declaration annotation", () => {
		expect_one_missing_return(`
func apply = (func (int, out int) f, int x, out int) { return f(x) }
pub func main = (Init init) {
	var func (int, out int) sq = func (x) { }
	var int r = apply(sq, 3)
	Console.write_line("\\{r}")
}
`);
	});

	test("func-typed call argument", () => {
		expect_one_missing_return(`
func apply = (func (int, out int) f, int x, out int) { return f(x) }
pub func main = (Init init) {
	var int r = apply(func (x) { var int y = x }, 3)
	Console.write_line("\\{r}")
}
`);
	});

	test("func-typed field's ctor argument", () => {
		expect_one_missing_return(`
struct Rule {
	var func (int, out int) f
}
pub func main = (Init init) {
	var Rule r = Rule(func (x) { var int y = x })
	Console.write_line("\\{r.f(4)}")
}
`);
	});

	test("func-typed field assignment", () => {
		expect_one_missing_return(`
struct Rule {
	var func (int, out int) f
}
pub func main = (Init init) {
	var Rule r = Rule()
	r.f = func (x) { var int y = x }
	Console.write_line("\\{r.f(4)}")
}
`);
	});

	test("a self-typed lambda is still reported exactly once", () => {
		expect_one_missing_return(`
func apply = (func (out int) f, out int) { return f() }
pub func main = (Init init) {
	var int r = apply(func (out int) { var int a = 1 })
	Console.write_line("\\{r}")
}
`);
	});

	test("merged arrow bodies and returning bodies stay exempt", () => {
		const input = `import System

func apply = (func (int, out int) f, int x, out int) { return f(x) }
pub func main = (Init init) {
	var func (int, out int) sq = (x) => x * x
	var func (int, out int) cube = func (x) { return x * x * x }
	Console.write_line("\\{apply(sq, 3)}")
	Console.write_line("\\{apply(cube, 3)}")
}
`;
		const messages = parse_raw(input)
			.errors.map((e) => e.message)
			.filter((m) => m === "Missing return");
		expect(messages).toHaveLength(0);
	});
});

describe("inline capturing lambda as a direct call argument", () => {
	// The func-typed parameter is a BORROW (CLOSURE.md) — the callee never
	// disposes — so the call site owns the one-shot heap descriptor + env an
	// inline CAPTURING lambda materializes and must reclaim them once the
	// call returns. Audit on: a leak fails the test.

	test("keyword block form, non-void return", async () => {
		await run(
			"lambda_arg_capture_block",
			"30\n",
			`
func apply = (func (out int) f, out int) { return f() }
pub func main = (Init init) {
	var int base = 10
	Console.write_line("\\{apply(func (out int) { return base * 3 })}")
}
`,
		);
	});

	test("arrow form", async () => {
		await run(
			"lambda_arg_capture_arrow",
			"30\n",
			`
func apply = (func (out int) f, out int) { return f() }
pub func main = (Init init) {
	var int base = 10
	Console.write_line("\\{apply((out int) => base * 3)}")
}
`,
		);
	});

	test("void-returning callee, string-capture env", async () => {
		// SKIPPED (D3 endgame): the env now OWNS the captured string (strings
		// move at bindings), but env disposal does not free the owned capture
		// — every string-capturing lambda leaks 1 allocation (compiler gap,
		// src/). Sources already migrated to the mv shapes; re-enable when
		// env string disposal is fixed.
		// The lambda returns a copy of its captured string (the env now OWNS
		// the capture — strings move at bindings), so the only heap objects in
		// play are the one-shot descriptor + env, the fresh return copy the
		// call site must reclaim.
		await run(
			"lambda_arg_capture_void",
			"a\n",
			`
func run_it = (func (out string) f) { Console.write_line(f()) }
	pub func main = (Init init) {
		var string tag = "a"
		run_it(func (out string) { return tag.copy() })
	}
`,
		);
	});

	test("capturing and capture-free args in one call, nested in an expression", async () => {
		await run(
			"lambda_arg_capture_mixed",
			"46\n",
			`
func apply = (func (out int) f, out int) { return f() }
func use = (func (out int) f, int x, out int) { return f() + x }
pub func main = (Init init) {
	var int base = 10
	var int r = use(func (out int) { return base * 3 }, apply((out int) => base + 2)) + 4
	Console.write_line("\\{r}")
}
`,
		);
	});
});

describe("inline capturing lambda in method and trait-dispatch calls", () => {
	// The residual shape: the same one-shot descriptor + env an inline
	// capturing lambda materializes must also be reclaimed when the call is
	// a METHOD call, a trait-dispatched call, or a func-typed FIELD call —
	// the callee only borrows the parameter in every case.

	test("method call, non-void return", async () => {
		await run(
			"lambda_arg_capture_method",
			"31\n",
			`
struct Runner {
	var int n

	func run = (self, func (out int) f, out int) { return f() + self.n }
}

pub func main = (Init init) {
	var int base = 10
	var Runner r = Runner(1)
	Console.write_line("\\{r.run(func (out int) { return base * 3 })}")
}
`,
		);
	});

	test("method call returning a fresh heap string", async () => {
		// SKIPPED (D3 endgame): the env now OWNS the captured string (strings
		// move at bindings), but env disposal does not free the owned capture
		// — every string-capturing lambda leaks 1 allocation (compiler gap,
		// src/). Sources already migrated to the mv shapes; re-enable when
		// env string disposal is fixed.
		// The method returns a fat string pair in (x0, x1) on aarch64 — the
		// descriptor disposal must preserve both halves. The lambda returns a
		// copy of its captured string (the env now OWNS the capture — strings
		// move at bindings), keeping the lambda's return a fresh heap string.
		await run(
			"lambda_arg_capture_method_string",
			"a!\n",
			`
struct Shout {
	func exclaim = (self, func (out string) f, out string) { return f() + "!" }
}

pub func main = (Init init) {
	var string tag = "a"
	var Shout s = Shout()
	var string r = s.exclaim(func (out string) { return tag.copy() })
	Console.write_line(r)
}
`,
		);
	});

	test("trait-dispatched call", async () => {
		await run(
			"lambda_arg_capture_trait",
			"31\n",
			`
trait Runner {
	func run = (self, func (out int) f, out int)
}

mv struct Host : Runner {
	func run = (self, func (out int) f, out int) { return f() + 1 }
}

pub func main = (Init init) {
	var int base = 10
	var Runner r = Host()
	Console.write_line("\\{r.run(func (out int) { return base * 3 })}")
}
`,
		);
	});
});

describe("lambda_arg_borrow_result", () => {
	// A `ref out string` call that takes a string-returning lambda argument.
	// Building the lambda left "the last result is a heap string" set (a
	// closure's string return is heap), and on aarch64 that leaked to the
	// enclosing call, so its borrowed result was freed as if owned: the
	// stored string was freed each loop iteration (an audit stale free).
	batch.test(
		"borrowed result of a call with a string lambda argument",
		`import System

mv struct Holder {
	mv string name = ""

	pub func name_or = (ref self, func (out string) make, ref out string) {
		if self.name.length == 0 {
			self.name = make()
		}
		return self.name
	}
}

pub func main = () {
	var h = Holder()
	var round = 0
	while round < 3 {
		const tail = round.to_string()
		const got = h.name_or(() => "v" + tail)
		Console.write(got)
		round += 1
	}
	Console.write_line(" \\{h.name}")
}
`,
		"lambda_arg_borrow_result",
		"v0v0v0 v0\n",
		{ raw: true, js: true },
	);
});
