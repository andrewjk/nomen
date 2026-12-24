import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_loop_unrolling_enabled } from "../src/build_aarch64/unroll";
import check from "../src/check";
import { collect_rebound_names } from "../src/check/utils/devirtualize";
import { get_library } from "../src/lib";
import type FunctionNode from "../src/nodes/FunctionNode";
import parse, { parse_only } from "../src/parse";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

describe("trait_devirtualization", () => {
	const batch = output_batch("trait_devirtualization");

	// These pin the rolled loop's shape; literal-bound loops would unroll.
	beforeAll(() => set_loop_unrolling_enabled(false));
	afterAll(() => set_loop_unrolling_enabled(true));

	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	// Devirtualization of trait calls (PERF_PLAN item 11): a trait-typed local
	// whose binding provably holds ONE known conformer (a direct constructor
	// initializer, never rebound anywhere in the function) lowers its method
	// calls as direct `<Class>_<method>` calls — no `_get_trait_func` on C, no
	// vtable loads + `blr` on aarch64. Every shape that could change the
	// conformer (assignment, swap, a `ref` argument pass — including inside a
	// loop body or a branch, where statement-order tracking would be unsound)
	// keeps the vtable dispatch.

	const PRELUDE = `
import System
trait Speaker {
	func speak = (self, out string)
}

mv struct Dog: Speaker {
	mv string name
	func speak = (self, out string) {
		return "woof"
	}
}

mv struct Cat: Speaker {
	func speak = (self, out string) {
		return "meow"
	}
}
`;

	function build_code(input: string, arch: "c" | "aarch64"): string {
		const parsed = parse_raw(input, { arch });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch });
		expect(result.errors ?? []).toEqual([]);
		return result.code ?? "";
	}

	function trait_call_counts(
		code: string,
		arch: "c" | "aarch64",
	): { direct: number; virtual: number } {
		if (arch === "c") {
			return {
				// The resolver DEFINITION is always emitted; only call sites count.
				virtual: code.match(/\)_get_trait_func\(/g)?.length ?? 0,
				direct: code.match(/= (Dog|Cat)_speak\(/g)?.length ?? 0,
			};
		}
		return {
			virtual: code.match(/blr x10/g)?.length ?? 0,
			direct: code.match(/bl (Dog|Cat)_speak\n/g)?.length ?? 0,
		};
	}

	describe("devirtualization: lowering shape", () => {
		const cases: Record<string, string> = {
			known_conformer: `
pub func main = (Init init) {
	var Speaker s = Dog("Rex")
	Console.write(s.speak())
}`,
			known_value_struct_conformer: `
trait Rule {
	func test = (self, string line, out bool)
}
struct HeadingV: Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '#'
	}
}
pub func main = (Init init) {
	var Rule r = HeadingV()
	if r.test("# h") {
		Console.write("heading")
	} else {
		Console.write("other")
	}
}`,
			mv_propagates_concrete: `
pub func main = (Init init) {
	var Speaker s = Dog("Rex")
	var Speaker t = mv s
	Console.write(t.speak())
}`,
			reassigned_across_conformers: `
pub func main = (Init init) {
	var Speaker s = Dog("Rex")
	s = Cat()
	Console.write(s.speak())
}`,
			reassigned_in_loop_body: `
pub func main = (Init init) {
	var Speaker s = Dog("Rex")
	var int i = 0
	while i < 3 {
		Console.write(s.speak())
		s = Cat()
		i += 1
	}
}`,
			reassigned_in_if_branch: `
pub func main = (Init init) {
	var Speaker s = Dog("Rex")
	if init.argc > 99 {
		s = Cat()
	}
	Console.write(s.speak())
}`,
			passed_as_ref_argument: `
func retype = (ref Speaker sp) {
	sp = Cat()
}
pub func main = (Init init) {
	var Speaker s = Dog("Rex")
	retype(ref s)
	Console.write(s.speak())
}`,
			trait_default_only: `
trait Greeter {
	func greet = (self, out string) {
		return "hello"
	}
}
struct Shy: Greeter {
}
pub func main = (Init init) {
	var Greeter g = Shy()
	Console.write(g.greet())
}`,
		};

		test("known conformer lowers to a direct call on both backends", () => {
			for (const arch of ["c", "aarch64"] as const) {
				const counts = trait_call_counts(build_code(PRELUDE + cases.known_conformer, arch), arch);
				expect(counts.direct).toBe(1);
				expect(counts.virtual).toBe(0);
			}
		});

		test("boxed value-struct conformer lowers to a direct call", () => {
			for (const arch of ["c", "aarch64"] as const) {
				const code = build_code(PRELUDE + cases.known_value_struct_conformer, arch);
				if (arch === "c") {
					expect(code).toContain("HeadingV_test(");
					expect(code.match(/\)_get_trait_func\(/g)?.length ?? 0).toBe(0);
				} else {
					expect(code).toContain("bl HeadingV_test\n");
					expect(code.match(/blr x10/g)?.length ?? 0).toBe(0);
				}
			}
		});

		test("mv propagation keeps the concrete known", () => {
			for (const arch of ["c", "aarch64"] as const) {
				const counts = trait_call_counts(
					build_code(PRELUDE + cases.mv_propagates_concrete, arch),
					arch,
				);
				expect(counts.direct).toBe(1);
				expect(counts.virtual).toBe(0);
			}
		});

		test("reassignment across conformers keeps the vtable dispatch", () => {
			for (const arch of ["c", "aarch64"] as const) {
				const counts = trait_call_counts(
					build_code(PRELUDE + cases.reassigned_across_conformers, arch),
					arch,
				);
				expect(counts.direct).toBe(0);
				expect(counts.virtual).toBe(1);
			}
		});

		test("a rebinding inside a loop body keeps the dispatch (back-edge retypes earlier sites)", () => {
			for (const arch of ["c", "aarch64"] as const) {
				const counts = trait_call_counts(
					build_code(PRELUDE + cases.reassigned_in_loop_body, arch),
					arch,
				);
				expect(counts.direct).toBe(0);
				expect(counts.virtual).toBe(1);
			}
		});

		test("a rebinding inside a branch keeps the dispatch", () => {
			for (const arch of ["c", "aarch64"] as const) {
				const counts = trait_call_counts(
					build_code(PRELUDE + cases.reassigned_in_if_branch, arch),
					arch,
				);
				expect(counts.direct).toBe(0);
				expect(counts.virtual).toBe(1);
			}
		});

		test("a ref-argument pass (callee may rebind the slot) keeps the dispatch", () => {
			for (const arch of ["c", "aarch64"] as const) {
				const counts = trait_call_counts(
					build_code(PRELUDE + cases.passed_as_ref_argument, arch),
					arch,
				);
				expect(counts.direct).toBe(0);
				expect(counts.virtual).toBe(1);
			}
		});

		test("a trait-default-only conformer calls the inherited default directly", () => {
			for (const arch of ["c", "aarch64"] as const) {
				const code = build_code(PRELUDE + cases.trait_default_only, arch);
				// The conformer inherits `greet`, so the vtable slot holds the
				// trait's default body — the devirtualized call targets that same
				// label (no dispatch, and not a per-conformer stub).
				if (arch === "c") {
					expect(code).toContain("Greeter_greet(g)");
					expect(code.match(/\)_get_trait_func\(/g)?.length ?? 0).toBe(0);
					expect(code).not.toContain("Shy_greet(");
				} else {
					expect(code).toContain("bl Greeter_greet\n");
					expect(code).not.toContain("blr x10");
				}
			}
		});

		test("a bodiless trait signature keeps the dispatch", () => {
			const input = `
trait Named {
	func name = (self, out string)
}
struct Tagged: Named {
	func name = (self, out string) {
		return "tag"
	}
}
pub func main = (Init init) {
	var Named n = Tagged()
	Console.write(n.name())
}`;
			// The conformer defines the method — still devirtualized (control for
			// the bodyless-trait case below).
			const direct = build_code(`import System\n${input}`, "c");
			expect(direct).toContain("Tagged_name(n)");
			expect(direct.match(/\)_get_trait_func\(/g)?.length ?? 0).toBe(0);

			// A trait function with no body and no conformer override has no
			// symbol to call — the stamp must not fire (the shape keeps the
			// vtable dispatch; the missing implementation is a checker error).
			const bodyless = `
trait Named {
	func name = (self, out string)
}
struct Tagged: Named {
}
func probe = () {
	var Named n = Tagged()
	Console.write(n.name())
}`;
			const parsed = parse_raw(`import System\n${bodyless}`);
			check(parsed.root);
			// Find the trait-method AccessFunctionCallNode and assert no stamp.
			let stamped: string | undefined;
			const visit = (node: unknown): void => {
				if (!node || typeof node !== "object") return;
				if (Array.isArray(node)) {
					for (const item of node) visit(item);
					return;
				}
				const n = node as Record<string, unknown> & {
					node_type?: string;
					devirtualized_class?: string;
					name?: string;
				};
				if (n.node_type === "access_func" && n.name === "name" && n.devirtualized_class) {
					stamped = n.devirtualized_class;
				}
				for (const [key, value] of Object.entries(n)) {
					if (key === "scope" || key === "resolved_function") continue;
					visit(value);
				}
			};
			visit(parsed.root);
			expect(stamped).toBeUndefined();
		});
	});

	describe("devirtualization: runtime", () => {
		batch.test(
			"devirtualized call computes the same result",
			`
trait Speaker {
	func speak = (self, out string)
}
mv struct Dog: Speaker {
	mv string name
	func speak = (self, out string) {
		return "woof"
	}
}
var Speaker s = Dog("Rex")
var Speaker d = Dog("Fido")
Console.write("\\{s.speak()} \\{d.speak()}")`,
			"devirt_known_runtime",
			"woof woof",
		);

		batch.test(
			"devirtualized boxed value-struct conformer computes the same result",
			`
trait Rule {
	func test = (self, string line, out bool)
}
struct HeadingV: Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '#'
	}
}
var Rule r = HeadingV()
if r.test("# h") {
	Console.write("heading")
} else {
	Console.write("other")
}`,
			"devirt_value_struct_runtime",
			"heading",
		);

		batch.test(
			"polymorphic sites (reassigned, ref-rebound) still dispatch correctly",
			`
trait Speaker {
	func speak = (self, out string)
}
mv struct Dog: Speaker {
	mv string name
	func speak = (self, out string) {
		return "woof"
	}
}
mv struct Cat: Speaker {
	func speak = (self, out string) {
		return "meow"
	}
}
var Speaker s = Dog("Rex")
s = Cat()
Console.write(s.speak())
var Speaker t = Dog("Fido")
Console.write(t.speak())`,
			"devirt_polymorphic_runtime",
			"meowwoof",
		);

		batch.test(
			"loop-body rebinding retypes later iterations correctly",
			`
trait Speaker {
	func speak = (self, out string)
}
mv struct Dog: Speaker {
	mv string name
	func speak = (self, out string) {
		return "woof"
	}
}
mv struct Cat: Speaker {
	func speak = (self, out string) {
		return "meow"
	}
}
var Speaker s = Dog("Rex")
var int i = 0
while i < 3 {
	Console.write(s.speak())
	s = Cat()
	i += 1
}`,
			"devirt_loop_rebind_runtime",
			"woofmeowmeow",
		);

		batch.test(
			"devirtualized trait-default call computes the same result",
			`
trait Greeter {
	func greet = (self, out string) {
		return "hello"
	}
}
struct Shy: Greeter {
}
struct Polite: Greeter {
	func greet = (self, out string) {
		return "good day"
	}
}
var Greeter g = Shy()
Console.write(g.greet())
var Greeter p = Polite()
Console.write(p.greet())
p = Shy()
Console.write(p.greet())`,
			"devirt_trait_default_runtime",
			"hellogood dayhello",
		);
	});

	describe("devirtualization: rebind scan", () => {
		function rebound(src: string): Set<string> {
			// (The checker scans a function before it rewrites the body.)
			const parsed = parse_only(src);
			expect(parsed.errors).toEqual([]);
			for (const stmt of parsed.root.statements) {
				if (stmt.node_type === "func" && (stmt as { name?: string }).name === "f") {
					return collect_rebound_names((stmt as FunctionNode).statements);
				}
			}
			return new Set();
		}

		test("assignment targets, swap operands, and ref args are collected", () => {
			const names = rebound(`
mv struct P {
	var int v = 0
}
func take = (mv P p) {
	return
}
func g = (ref int x) {
	return
}
func f = (int n) {
	var P a = P()
	var P b = P()
	var int c = 3
	a = P()
	take(mv a swap b)
	g(ref c)
}`);
			expect(names.has("a")).toBe(true); // assignment target + swap donor
			expect(names.has("b")).toBe(true); // swap replacement
			expect(names.has("c")).toBe(true); // ref arg
		});

		test("reads and declarations alone collect nothing", () => {
			const names = rebound(`
func f = (int n) {
	var int a = n + 1
	f(a)
}`);
			expect(names.size).toBe(0);
		});
	});
});

describe("trait_dispatch", () => {
	const batch = output_batch("trait_dispatch");

	// These tests exercise *polymorphic dispatch* — calling a method or accessing a
	// field through a trait-typed receiver (a variable or parameter declared as the
	// trait), which routes through the runtime vtable (`_get_trait_func` on C; the
	// per-struct function-pointer table + resolver on aarch64). The rest of
	// test/traits.test.ts only ever calls methods on *concrete* receivers, which
	// lower to direct calls and never touch the vtable, so this file is the only
	// runtime coverage of that path on either backend.

	describe("trait dispatch (polymorphic)", () => {
		batch.test(
			"method call through trait-typed variable",
			`
trait Speaker {
  func speak = (self, out string)
}

struct Dog: Speaker {
  func speak = (self, out string) {
    return "woof"
  }
}

struct Cat: Speaker {
  func speak = (self, out string) {
    return "meow"
  }
}

const Speaker a = Dog()
const Speaker b = Cat()
Console.write(a.speak())
Console.write("\\n")
Console.write(b.speak())
`,
			"trait_dispatch_var",
			"woof\nmeow",
		);

		batch.test(
			"method with parameters dispatched through trait type",
			`
trait Adder {
  func add = (self, int n, out int)
}

mv struct Count: Adder {
  var int value = 10
  func add = (self, int n, out int) {
    return self.value + n
  }
}

func combine = (Adder a, int n, out int) {
  return a.add(n)
}

Console.write("\\{combine(Count(), 5)}")
`,
			"trait_dispatch_params",
			"15",
		);

		batch.test(
			"default method dispatched through trait type",
			`
trait Counter {
  var int count
  func value = (self, out int) {
    return self.count
  }
}

struct MyCounter: Counter {
  var int count = 42
}

const Counter c = MyCounter()
Console.write("\\{c.value()}")
`,
			"trait_dispatch_default",
			"42",
		);

		batch.test(
			"trait field access through trait-typed variable",
			`
trait Named {
  mv string name
}

mv struct Alice: Named {
  mv string name = "Alice"
}

const Named n = Alice()
Console.write(n.name)
`,
			"trait_dispatch_field",
			"Alice",
		);

		batch.test(
			"two structs dispatch correctly through one trait parameter",
			`
trait Speaker {
  func speak = (self, out int)
}

mv struct Dog: Speaker {
  func speak = (self, out int) { return 1 }
}

mv struct Cat: Speaker {
  func speak = (self, out int) { return 2 }
}

func code = (Speaker s, out int) {
  return s.speak()
}

Console.write("\\{code(Dog())}\\{code(Cat())}")
`,
			"trait_dispatch_two",
			"12",
		);

		// A class conforming to a trait whose `self` method returns a string,
		// routed through a trait-typed parameter, must not abort at cleanup.
		// The dispatched method returns a borrow of a mv field (self.name),
		// so the caller must NOT free the result — doing so frees the field's
		// storage (or a static literal) and crashes on aarch64 / leaks on C.
		batch.test(
			"self method returning string, dispatched through trait type, cleans up",
			`
trait Speaker {
  func speak = (self, out string)
}

mv struct Dog: Speaker {
  mv string name
  func speak = (self, out string) {
    return self.name.copy()
  }
  func #destroy = (ref self) {
    Console.write("destroying " + self.name)
  }
}

func describe = (Speaker s, out string) {
  return s.speak()
}

if true {
  var Dog d = Dog("Rex")
  Console.write(describe(d))
}
Console.write("\\ndone")
`,
			"trait_dispatch_string_return",
			"Rexdestroying Rex\ndone",
		);

		// Non-trait analogue: a free function wrapping a concrete class method
		// that returns a string field. Same borrow-vs-own classification issue
		// — the wrapper's caller must not free the borrowed field pointer.
		batch.test(
			"self method returning string field, dispatched through concrete type, cleans up",
			`
mv struct Dog {
  mv string name
  func speak = (self, out string) {
    return self.name.copy()
  }
  func #destroy = (ref self) {
    Console.write("destroying " + self.name)
  }
}

func describe = (Dog d, out string) {
  return d.speak()
}

if true {
  var Dog d = Dog("Rex")
  Console.write(describe(d))
}
Console.write("\\ndone")
`,
			"concrete_dispatch_string_return",
			"Rexdestroying Rex\ndone",
		);
	});
});

describe("trait_dispatch_gaps", () => {
	const batch = output_batch("trait_dispatch_gaps");

	// These tests cover the two former "remaining dispatch limitations":
	//
	// 1. Trait-typed local reassignment to a different concrete type
	//    (`var Speaker s = Dog(); s = Cat()`). Reassignment between two different
	//    conformers requires pointer (reference) storage, since the concrete
	//    layouts differ. The supported polymorphic path is `class` conformers
	//    (value structs are stack-stored and can't be reassigned across types
	//    without boxing, which was removed).
	//
	// 2. Multi-word struct trait field access through dispatch. A trait field
	//    whose type is a struct wider than one word must be copied in full by the
	//    generated get/set accessors, not just the first 8 bytes.

	describe("trait dispatch limitations (now fixed)", () => {
		batch.test(
			"reassign trait-typed local to a different concrete class",
			`
trait Speaker {
	func speak = (self, out string)
}

mv struct Dog: Speaker {
	func speak = (self, out string) {
		return "woof"
	}
}

mv struct Cat: Speaker {
	func speak = (self, out string) {
		return "meow"
	}
}

var Speaker s = Dog()
Console.write(s.speak())
Console.write("\\n")
s = Cat()
Console.write(s.speak())
`,
			"trait_local_reassign",
			"woof\nmeow",
		);

		// A trait-typed local handed to a free function, then reassigned to a
		// second conformer and handed again. Exercises both dispatch and the
		// pointer-stored local surviving across reassignment.
		batch.test(
			"reassign trait-typed local through a function that takes the trait",
			`
trait Speaker {
	func speak = (self, out string)
}

mv struct Dog: Speaker {
	func speak = (self, out string) { return "woof" }
}

mv struct Cat: Speaker {
	func speak = (self, out string) { return "meow" }
}

func describe = (Speaker s, out string) {
	return s.speak()
}

var Speaker s = Dog()
Console.write(describe(s))
Console.write("\\n")
s = Cat()
Console.write(describe(s))
`,
			"trait_local_reassign_fn",
			"woof\nmeow",
		);

		// `Point` is a two-word struct (x + y), used as a trait field. Reading
		// `p.pos` through a trait-typed receiver must copy both words. Mirrors
		// the single-word `Named.name` case but with a multi-word field type.
		batch.test(
			"multi-word struct trait field read through trait-typed variable",
			`
struct Point {
	var int x
	var int y
}

trait Located {
	var Point pos
}

struct Marker: Located {
	var Point pos = Point(7, 9)
}

const Located p = Marker()
var Point where = p.pos
Console.write("\\{where.x},\\{where.y}")
`,
			"trait_field_multiword_read",
			"7,9",
		);

		// Writing a multi-word struct field through a trait-typed receiver
		// must copy the full value via the generated set accessor (not just
		// the first word).
		batch.test(
			"multi-word struct trait field written through trait-typed variable",
			`
struct Point {
	var int x
	var int y
}

trait Located {
	var Point pos
}

struct Marker: Located {
	var Point pos = Point(0, 0)
}

var Located p = Marker()
p.pos = Point(9, 8)
var Point where = p.pos
Console.write("\\{where.x},\\{where.y}")
`,
			"trait_field_multiword_write",
			"9,8",
		);
	});
});

describe("trait_dispatch_leaks", () => {
	const batch = output_batch("trait_dispatch_leaks");

	// Regression test for an aarch64 leak surfaced by making `Container` a `class`.
	//
	// `VStack`/`HStack`/`Grid`/`ZStack` are free functions in the trusted core
	// library that return a fresh `Container` instance (a class). `main` is built
	// BEFORE the library, so at the call site the callee was not yet registered in
	// `heap_returning_functions`, `last_result_is_heap` stayed false, and the
	// aarch64 declaration builder never anchored the returned instance — the
	// field destroys ran at scope exit (the 25 Buffer_int_destroy calls) but the
	// instance `malloc` itself was never freed. (The C backend was always clean;
	// it derives cleanup from the declared type, not the heap-return set.)
	//
	// Fix: `build_aarch64/build_declaration_node.ts` — a non-constructor free
	// function returning a class always hands the caller an owned instance, so the
	// heap flag is forced before `check_heap` anchors it. These tests hold a
	// `Container` from each factory under `audit` on both backends.

	batch.test(
		"VStack result is freed (no leak) on both backends",
		`
var Container v = VStack(0)
v.add(0, 0, 30, 1)
Console.write("ok\\n")
`,
		"factory_vstack_leak",
		"ok",
	);

	batch.test(
		"HStack result is freed (no leak) on both backends",
		`
var Container v = HStack(0)
v.add(0, 30, 0, 1)
Console.write("ok\\n")
`,
		"factory_hstack_leak",
		"ok",
	);

	batch.test(
		"Grid result is freed (no leak) on both backends",
		`
var Container v = Grid(2, 8)
v.add(0, 0, 30, 2)
Console.write("ok\\n")
`,
		"factory_grid_leak",
		"ok",
	);

	batch.test(
		"ZStack result is freed (no leak) on both backends",
		`
var Container v = ZStack()
v.add(0, 100, 50, 1)
Console.write("ok\\n")
`,
		"factory_zstack_leak",
		"ok",
	);

	// A trait-dispatched `measure` on the class conformer also stays leak-free once
	// the factory result is anchored (this is the path the original report came in
	// on — calling Container.measure through the Control vtable).
	batch.test(
		"Container driven through the Control trait is freed (no leak)",
		`
import System
import System::Controls
func height_of = (Control c, out int) {
	var BoxConstraints bc = BoxConstraints()
	bc.max_width = 800
	bc.max_height = 600
	var Size s = c.measure(bc)
	return s.height
}
pub func main = () {
	var Container v = VStack(0)
	v.add(0, 0, 30, 1)
	v.add(0, 0, 40, 1)
	Console.write(height_of(v).to_string() + "\\n")
}
`,
		"factory_trait_dispatch_leak",
		"70",
		{ raw: true },
	);
});

describe("trait_field_defaults", () => {
	const batch = output_batch("trait_field_defaults");

	// Trait-declared default fields must be laid out and initialized on the
	// conforming struct: the C backend emits them into the typedef (the C
	// compiler sizes them), but the aarch64 layout/size model and ctors omitted
	// them — a trait `string` default lived past the malloc'd instance, so reads
	// returned garbage (SIGSEGV) and the default was never applied.

	describe("trait field defaults", () => {
		batch.test(
			"class and value struct inherit trait default fields",
			`
trait Tagged {
	mv string tag = "trait-default"
	var int count = 7
}

mv struct G : Tagged {
	pub mv string own = "own-default"
}

struct V : Tagged {
	var int x = 1
}

var g = G()
Console.write("\\{g.tag} \\{g.count} \\{g.own}\\n")
var v = V()
Console.write("\\{v.tag} \\{v.count} \\{v.x}\\n")
`,
			"trait_field_defaults",
			"trait-default 7 own-default\ntrait-default 7 1\n",
		);

		// A write to a trait-declared string field through a TRAIT-typed receiver
		// must be uniform-heap for a mv/class conformer: the trait-target
		// write path must dup the incoming value and reclaim the displaced one, or
		// the field holds rodata that the conformer's destroy later frees
		// (AUDIT-STALE-FREE).
		batch.test(
			"trait-typed receiver string-field write is uniform-heap",
			`
trait Tagged {
	mv string tag = "init"
}

mv struct G : Tagged {
	func #destroy = (ref self) {
	}
}

	var g = G()
var Tagged t = mv g
t.tag = "reset"
Console.write("\\{t.tag}\\n")
`,
			"trait_field_write",
			"reset\n",
		);

		// A trait-DEFAULT body (shared across conformers — not a struct override)
		// that reads or writes `self.<trait-field>` — or reads ANY parameter —
		// used to reference them as GLOBAL SYMBOLS (`adr x0, self` / `adr x0, n`)
		// on aarch64, so the generated assembly failed to link (undefined
		// `self`/`n`). The default body's params now bind to their ABI homes:
		// by-value self parks in x19, a `ref`/`var` self and every other param
		// spill to stack homes (fat string pairs as 16-byte slots).
		batch.test(
			"trait-default body reads a field and takes a string param",
			`
trait Named {
	mv string name = "anon"
	func greet = (self, out string) {
		return "hi " + self.name
	}
}

struct Alice : Named {
}

var Alice a = Alice()
Console.write(a.greet())
`,
			"trait_default_read",
			"hi anon",
		);

		batch.test(
			"trait-default body writes a field through ref self with a param",
			`
trait Named {
	mv string name = "anon"
	func rename = (ref self, string n) {
		self.name = n.copy()
	}
	func greet = (self, out string) {
		return "hi " + self.name
	}
}

mv struct Alice : Named {
}

var Alice a = Alice()
a.rename("rex")
Console.write(a.greet())
`,
			"trait_default_write",
			"hi rex",
		);

		batch.test(
			"trait-default body takes scalar and struct params",
			`
trait Scored {
	var int score = 0
	func bump = (ref self, int by) {
		self.score = self.score + by
	}
	func report = (self, string prefix, out string) {
		return "\\{prefix}\\{self.score}"
	}
}

struct S : Scored {
}

var S s = S()
s.bump(4)
s.bump(3)
Console.write(s.report("score:"))
`,
			"trait_default_params",
			"score:7",
		);

		// A MIXED conformer set (an mv/class conformer next to a plain value
		// struct) used to free the displaced value on EVERY trait-field reassign
		// — but a non-mv conformer seeds the field with rodata, so the runtime
		// conformer being the non-mv one meant free(rodata) (AUDIT-STALE-FREE).
		// The displaced free now fires only when every conformer owns; mixed
		// sets skip it (bounded: rodata is not an audit allocation, and a
		// heap-displaced seed on the owning conformer leaks by the documented
		// non-mv-corner posture). Output-only run: a fresh-RHS write into the
		// non-owning conformer's field also leaks by that same posture.
		batch.test(
			"mixed conformer set: trait-field reassign never frees rodata",
			`
trait Tagged {
	mv string tag = "seed"
}

mv struct G : Tagged {
}

struct V : Tagged {
}

var V v = V()
var Tagged t = mv v
t.tag = "fresh"
Console.write(t.tag)
`,
			"trait_field_mixed_reassign",
			"fresh",
			{ audit: false },
		);

		// A trait-declared field on a conformer NESTED inside another struct:
		// (1) a custom `#init` left the trait default UNINITIALIZED (stack
		// garbage — the first write "reclaimed" it, freeing garbage), and (2)
		// the enclosing struct's destroy walk skipped the nested conformer
		// entirely (the field predicates missed trait-declared state), so the
		// written value leaked. The custom-init path now seeds trait defaults
		// (both backends) and the destroy predicate treats a nested conformer's
		// trait-declared fields as destroy-worthy.
		batch.test(
			"trait string field on a nested conformer",
			`
trait Holds {
	mv string label = "inner-seed"
}
mv struct Inner : Holds {
	pub func #init = (ref self) {
	}
}
mv struct Outer {
	mv Inner a
	pub func #init = (ref self) {
		self.a = Inner()
	}
}
var Outer o = Outer()
o.a.label = "set".to_string()
Console.write(o.a.label)
`,
			"trait_field_nested",
			"set",
		);

		// A fixed-size array LOCAL of conformer elements: the scope-exit walk
		// resolved the ELEMENT struct by name (array-ness is a Type flag) and
		// destroyed element 0 only — every later element's owned trait-declared
		// label leaked. The walk now iterates elements in place (element field
		// writes need `unsafe` indexing, so the ctor-seeded labels are the owned
		// state the audit exercises).
		batch.test(
			"fixed array local of trait conformers destroys every element",
			`
trait Holds {
	mv string label = "seed"
}
mv struct Elem : Holds {
}
var Elem[2] elems = [Elem(), Elem()]
Console.write_line("ok")
`,
			"trait_array_local",
			"ok\n",
		);

		// A fixed-size array FIELD of conformer elements (an array-literal ctor
		// arg): the aarch64 ctor copied the field at a pointer-width stride
		// (8 bytes — corrupting element 1 and leaving the tail unwritten), the C
		// ctor memcpy'd the row SHALLOW (sharing the donor labels its cleanup
		// frees), and both destroy walks treated the array as one element
		// (`o.elems.label` is not even valid C). The ctor now word-copies at the
		// element stride and detaches owning elements' string fields; the destroy
		// walks iterate elements. The donor row (a moved-stamped hoisted temp)
		// still reclaims its own originals.
		batch.test(
			"fixed array field of trait conformers destroys every element",
			`
trait Holds {
	mv string label = "seed"
}
mv struct Elem : Holds {
}
mv struct Outer {
	var Elem[2] elems
}
var Outer o = Outer([Elem(), Elem()])
Console.write_line("ok")
`,
			"trait_array_field",
			"ok\n",
		);
	});
});
