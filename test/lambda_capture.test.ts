import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import parse_with_imports from "./parse_with_imports.ts";

// Closure captures (CLOSURE.md Phase 2a): a lambda may capture outer
// SCALARS by copy. The value site heap-allocates an env struct (one 8-byte
// field per capture) and a heap descriptor; the holder (a func-typed local)
// frees both at scope exit (audit-balanced). Strings/mv values/classes and
// non-scalar captures are follow-ups.

describe("closure captures (scalars)", () => {
	test("a declaration-lambda captures a scalar and reads it on each call", async () => {
		await build_and_check_output(
			`
import System

pub func main = () {
	var int base = 10
	var func (int, out int) add_base = (x, out int) => x + base
	Console.write("\\{add_base(1)} \\{add_base(2)}")
}
`,
			"lambda_capture_scalar",
			"11 12",
			true,
		);
	});

	test("a zero-arg lambda captures two scalars", async () => {
		await build_and_check_output(
			`
import System

pub func main = () {
	var int a = 1
	var int b = 2
	var func (out int) sum = (out int) => a + b
	Console.write("\\{sum()} \\{sum()}")
}
`,
			"lambda_capture_two",
			"3 3",
			true,
		);
	});

	test("a captured scalar works as a method receiver", async () => {
		// Regression: address-taking paths (method receivers) must read through
		// the env, not fall back to a data label (see emit_var_address).
		await build_and_check_output(
			`
import System

pub func main = () {
	var int n = 7
	var func (out string) show = (out string) => n.to_string()
	Console.write("\\{show()}")
}
`,
			"lambda_capture_receiver",
			"7",
			true,
		);
	});

	test("the capture is a snapshot — later writes to the source are not seen", async () => {
		await build_and_check_output(
			`
import System

pub func main = () {
	var int n = 5
	var bool on = true
	var func (out int) get = (out int) => n
	var func (out bool) seen = (out bool) => on
	n = 99
	on = false
	Console.write("\\{get()} \\{seen()}")
}
`,
			"lambda_capture_snapshot",
			"5 true",
			true,
			{ audit: true, js: true },
		);
	});
});

describe("closure captures (owned strings)", () => {
	test("a lambda captures a string by deep copy", async () => {
		// SKIPPED (D3 endgame): strings move at bindings, so the env OWNS the
		// captured string — but env disposal does not free the owned capture
		// and every string-capturing lambda leaks 1 allocation (compiler gap,
		// src/). The test's purpose (deep-copy capture) is the pre-D3 shape.
		await build_and_check_output(
			`
import System

pub func main = () {
	var string greeting = "hi"
	var func (string, out string) decorate = (s, out string) => s + " " + greeting
	var string r = decorate("yo")
	Console.write("\\{r}")
}
`,
			"lambda_capture_string",
			"yo hi",
			true,
		);
	});

	test("captured strings and scalars mix, even through a method receiver", async () => {
		// SKIPPED (D3 endgame): the env OWNS the captured string now (strings
		// move at bindings) but env disposal does not free the owned capture —
		// every string-capturing lambda leaks 1 allocation (compiler gap,
		// src/).
		// `n.to_string()` takes the captured scalar as a method RECEIVER — the
		// address-taking path that used to bypass the capture env on aarch64.
		await build_and_check_output(
			`
import System

pub func main = () {
	var int n = 1
	var string tag = "a"
	var func (out string) show = (out string) => tag + n.to_string()
	n = 9
	tag = "z"
	Console.write("\\{show()} \\{show()}")
}
`,
			"lambda_capture_string_mix",
			"a1 a1",
			true,
		);
	});
});

describe("closure captures (value structs)", () => {
	test("a non-mv struct captures by copy (snapshot)", async () => {
		await build_and_check_output(
			`
import System

struct Point {
	var int x
	var int y
}

pub func main = () {
	var Point p = Point(1, 2)
	var func (out int) total = (out int) => p.x + p.y
	p.x = 99
	Console.write("\\{total()} \\{total()}")
}
`,
			"lambda_capture_struct",
			"3 3",
			true,
		);
	});

	test("a captured struct works as a method receiver", async () => {
		await build_and_check_output(
			`
import System

struct Point {
	var int x
	var int y

	func sum = (self, out int) => self.x + self.y
}

pub func main = () {
	var Point p = Point(4, 5)
	var func (out int) total = (out int) => p.sum()
	Console.write("\\{total()}")
}
`,
			"lambda_capture_struct_method",
			"9",
			true,
		);
	});
});

describe("closure captures (mv structs & classes, mv)", () => {
	test("a lambda moves a mv struct into its env", async () => {
		await build_and_check_output(
			`
import System

mv struct Owned {
	mv List<int> data
}

pub func main = () {
	var Owned o = Owned(List<int>())
	o.data.push(7)
	var func (out int) first = (out int) => o.data.at_or(0, -1)
	Console.write("\\{first()} \\{first()}")
}
`,
			"lambda_capture_owning_struct",
			"7 7",
			true,
		);
	});

	test("a lambda moves a class instance into its env", async () => {
		await build_and_check_output(
			`
import System

mv struct Box {
	var int v = 0
}

pub func main = () {
	var Box b = Box()
	b.v = 5
	var func (out int) get = (out int) => b.v
	Console.write("\\{get()}")
}
`,
			"lambda_capture_class",
			"5",
			true,
		);
	});

	test("mv-capturing a mv struct invalidates the donor", () => {
		expect(
			parse_with_imports(`
mv struct Owned {
	mv List<int> data
}

var Owned o = Owned(List<int>())
var func (out int) first = (out int) => o.data.at(0)
Console.write("\\{o.data.length} \\{first()}")
`).errors.some((m) => m.message.includes("used after mv")),
		).toBe(true);
	});
});

describe("closure captures (mv parameters)", () => {
	test("a lambda moves a `mv` class parameter into its env", async () => {
		await build_and_check_output(
			`
import System

mv struct Box {
	var int v
}

func use_box = (mv Box b, out int) {
	var func (out int) get = (out int) => b.v
	return get()
}

pub func main = () {
	Console.write("\\{use_box(Box(5))}")
}`,
			"lambda_capture_move_param_class",
			"5",
			true,
		);
	});

	test("a lambda moves a `mv` mv-struct parameter into its env", async () => {
		await build_and_check_output(
			`
import System

mv struct Owned {
	mv List<int> data
}

func use_owned = (mv Owned o, out int) {
	var func (out int) first = (out int) => o.data.at_or(0, -1)
	return first()
}

pub func main = () {
	var Owned o = Owned(List<int>())
	o.data.push(9)
	Console.write("\\{use_owned(mv o)}")
}
`,
			"lambda_capture_move_param_struct",
			"9",
			true,
		);
	});
});

describe("closure captures (ownership transfer)", () => {
	test("a class func field owns and frees a captured closure", async () => {
		await build_and_check_output(
			`
import System

mv struct Rule {
	var func (out int) f
}

func make_rule = (int base, out Rule) {
	return Rule((out int) => base + 1)
}

pub func main = () {
	var Rule r = make_rule(7)
	Console.write("\\{r.f()}")
}
`,
			"lambda_class_func_field",
			"8",
			true,
		);
	});

	test("initializing a func local from a mv closure moves it", async () => {
		await build_and_check_output(
			`
import System

pub func main = () {
	var int base = 3
	var func (out int) a = (out int) => base + 1
	var func (out int) b = a
	Console.write("\\{b()}")
}
`,
			"lambda_move_local_to_local",
			"4",
			true,
		);
	});

	test("storing a capturing closure in a value-struct func field is rejected", () => {
		expect(
			parse_with_imports(`
struct Rule {
	var func (out int) f
}

var int base = 3
var Rule r = Rule((out int) => base)
Console.write("\\{r.f()}")
`).errors.some((m) => m.message.includes("cannot store a capturing closure")),
		).toBe(true);
	});
});

describe("closure captures (traits)", () => {
	test("a lambda moves a class-backed trait reference into its env", async () => {
		await build_and_check_output(
			`
import System

trait Show {
	func show = (self, out string)
}

	mv struct Dog : Show {
	mv string name

	func show = (self, out string) => self.name.copy()
}

pub func main = () {
	var Show s = Dog("Rex")
	var func (out string) get = (out string) => s.show()
	Console.write("\\{get()}")
}
`,
			"lambda_capture_trait_class",
			"Rex",
			true,
		);
	});

	test("capturing a value-struct trait slot moves the box into the env", async () => {
		// STRUCT_PLAN_3 B4: a trait-typed local is a boxed handle regardless of
		// the conformer's kind — capturing it transfers the handle (the env
		// destructor dispatches `<Trait>_destroy`), exactly like the
		// class-backed capture above.
		const input = `
import System

trait Show {
	func show = (self, out string)
}

mv struct Note : Show {
	mv string text

	func show = (self, out string) => self.text.copy()
}

pub func main = () {
	var Show n = Note("hi")
	var func (out string) get = (out string) => n.show()
	Console.write("\\{get()}")
}
`;
		await build_and_check_output(input, "lambda_capture_trait_box", "hi", true);
	});
});

describe("closure captures (nested closures)", () => {
	test("a lambda captures another capturing lambda by mv", async () => {
		await build_and_check_output(
			`
import System

pub func main = () {
	var int base = 3
	var func (out int) inner = (out int) => base + 1
	var func (out int) outer = (out int) => inner() + 1
	Console.write("\\{outer()} \\{outer()}")
}
`,
			"lambda_capture_nested_closure",
			"5 5",
			true,
		);
	});
});

describe("lambda_in_loop_scope", () => {
	// A lambda written inside a loop body. Loops push the enclosing scope onto
	// the outer-frame stack, and the lambda's body (built as a nested function)
	// kept that stack, so on aarch64 its return destroyed the enclosing
	// function's locals, addressed as globals: the link failed with an
	// undefined symbol for the local's name.
	test("lambda inside a loop body", async () => {
		const input = `import System

func pick = (func (out int) make, out int) {
	return make()
}

pub func main = () {
	var counts = List<int>()
	var names = List<string>()
	var i = 0
	while i < 3 {
		const n = pick(() => i * 2)
		counts.push(n)
		names.push(n.to_string())
		i += 1
	}
	for j of [0, 1] {
		counts.push(pick(() => j + 100))
	}
	Console.write_line("\\{counts.length} \\{counts.at_or(2, -1)} \\{counts.at_or(4, -1)} \\{names.length}")
}
`;
		await build_and_check_output(input, "lambda_in_loop_scope", "5 4 101 3\n", true, {
			audit: true,
			js: true,
		});
	});
});
