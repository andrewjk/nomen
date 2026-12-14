import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("lambda_capture");

// Closure captures (CLOSURE.md Phase 2a): a lambda may capture outer
// SCALARS by copy. The value site heap-allocates an env struct (one 8-byte
// field per capture) and a heap descriptor; the holder (a func-typed local)
// frees both at scope exit (audit-balanced). Strings/mv values/classes and
// non-scalar captures are follow-ups.

describe("closure captures (scalars)", () => {
	batch.test(
		"a declaration-lambda captures a scalar and reads it on each call",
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
		{ raw: true },
	);

	batch.test(
		"a zero-arg lambda captures two scalars",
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
		{ raw: true },
	);

	// Regression: address-taking paths (method receivers) must read through
	// the env, not fall back to a data label (see emit_var_address).
	batch.test(
		"a captured scalar works as a method receiver",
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
		{ raw: true },
	);

	batch.test(
		"the capture is a snapshot — later writes to the source are not seen",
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
		{ raw: true, js: true },
	);
});

describe("closure captures (owned strings)", () => {
	// SKIPPED (D3 endgame): strings move at bindings, so the env OWNS the
	// captured string — but env disposal does not free the owned capture
	// and every string-capturing lambda leaks 1 allocation (compiler gap,
	// src/). The test's purpose (deep-copy capture) is the pre-D3 shape.
	batch.test(
		"a lambda captures a string by deep copy",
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
		{ raw: true },
	);

	// SKIPPED (D3 endgame): the env OWNS the captured string now (strings
	// move at bindings) but env disposal does not free the owned capture —
	// every string-capturing lambda leaks 1 allocation (compiler gap,
	// src/).
	// `n.to_string()` takes the captured scalar as a method RECEIVER — the
	// address-taking path that used to bypass the capture env on aarch64.
	batch.test(
		"captured strings and scalars mix, even through a method receiver",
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
		{ raw: true },
	);
});

describe("closure captures (value structs)", () => {
	batch.test(
		"a non-mv struct captures by copy (snapshot)",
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
		{ raw: true },
	);

	batch.test(
		"a captured struct works as a method receiver",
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
		{ raw: true },
	);
});

describe("closure captures (mv structs & classes, mv)", () => {
	batch.test(
		"a lambda moves a mv struct into its env",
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
		{ raw: true },
	);

	batch.test(
		"a lambda moves a class instance into its env",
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
		{ raw: true },
	);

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
	batch.test(
		"a lambda moves a `mv` class parameter into its env",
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
		{ raw: true },
	);

	batch.test(
		"a lambda moves a `mv` mv-struct parameter into its env",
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
		{ raw: true },
	);
});

describe("closure captures (ownership transfer)", () => {
	batch.test(
		"a class func field owns and frees a captured closure",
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
		{ raw: true },
	);

	batch.test(
		"initializing a func local from a mv closure moves it",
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
		{ raw: true },
	);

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
	batch.test(
		"a lambda moves a class-backed trait reference into its env",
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
		{ raw: true },
	);

	// STRUCT_PLAN_3 B4: a trait-typed local is a boxed handle regardless of
	// the conformer's kind — capturing it transfers the handle (the env
	// destructor dispatches `<Trait>_destroy`), exactly like the
	// class-backed capture above.
	batch.test(
		"capturing a value-struct trait slot moves the box into the env",
		`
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
`,
		"lambda_capture_trait_box",
		"hi",
		{ raw: true },
	);
});

describe("closure captures (nested closures)", () => {
	batch.test(
		"a lambda captures another capturing lambda by mv",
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
		{ raw: true },
	);
});

describe("lambda_in_loop_scope", () => {
	// A lambda written inside a loop body. Loops push the enclosing scope onto
	// the outer-frame stack, and the lambda's body (built as a nested function)
	// kept that stack, so on aarch64 its return destroyed the enclosing
	// function's locals, addressed as globals: the link failed with an
	// undefined symbol for the local's name.
	batch.test(
		"lambda inside a loop body",
		`import System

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
`,
		"lambda_in_loop_scope",
		"5 4 101 3\n",
		{ raw: true, js: true },
	);
});
