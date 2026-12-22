import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";
import build_and_check_output from "./build_and_check_output";
import check_output from "./check_output.ts";
import { output_batch } from "./output_batch.ts";
import { parse_raw } from "./parse_with_imports.ts";
import test_error from "./test_error.ts";

describe("box", () => {
	const batch = output_batch("box");

	const system = get_library(path.resolve("core"));

	function check(source: string) {
		return parse(`import System\n${source}`, system, undefined, { allow_internal: true }).errors;
	}

	// STRUCT_PLAN_3 Phase B B2 — Box<T>: the cycle-breaking, stable-address
	// shape for mv structs. A Box is one pointer at runtime (the wrapper is
	// compiler-generated): `Box<T>?` is the natural null slot, construction
	// moves the value in, destroy reclaims the pointee, and access through the
	// box is transparent (`box.f` → the pointee's `f`, rewritten at check time).

	describe("Box: checker", () => {
		test("an inline containment cycle is rejected, naming the fix", () => {
			const input = `
mv struct Node {
	var int value
	mv Node next
}
`;
			const errors = check(input);
			expect(
				errors.some(
					(e) =>
						e.message.includes("closes an inline containment cycle") &&
						e.message.includes("`Box<Node>`"),
				),
			).toBe(true);
		});

		test("a Box field breaks the cycle (accepted)", () => {
			const input = `
mv struct Node {
	var int value
	mv Box<Node>? next
}
`;
			expect(check(input)).toEqual([]);
		});

		test("a bare Box binding copy is an error (mv)", () => {
			const input = `
mv struct Node {
	var int value
}
var Node n = Node(1, null)
var Box<Node> h = Box<Node>(mv n)
var Box<Node> h2 = h
`;
			const errors = check(input);
			// A class-stamped Box source is ALIASABLE — the precise spelled-alias
			// error wins over the generic box-copy message.
			expect(errors.some((e) => e.message.includes("'h' is aliased"))).toBe(true);
		});

		test("the box-copy rejection names the actual type", () => {
			const input = `import System

mv struct Node {
	var int value
}
var Node n = Node(1)
var Box<Node> h = Box<Node>(mv n)
var Box<Node> h2 = Box<Node>(mv Node(2))
h2 = h
`;
			const errors = check(input.substring("import System\n".length));
			// A bare REASSIGNMENT (not a declaration initializer — that path has
			// its own alias diagnosis) reaches the box-copy rule, whose message
			// must interpolate the source type's name (it used to emit the raw
			// template text `${rhs_type.name}` — an escaped `$`).
			expect(errors).toEqual([
				test_error(input, "cannot copy 'Box' by value — a Box owns its pointee; use mv", 9, 6),
			]);
		});

		test("a bare Box param is an error (mv or ref)", () => {
			const input = `
mv struct Node {
	var int value
}
func take = (Box<Node> h) {
	Console.write_line("take")
}
`;
			const errors = check(input);
			expect(errors.some((e) => e.message.includes("must be declared `mv`"))).toBe(true);
		});

		test("a Box field in a bare struct triggers the Copyable verifier", () => {
			const input = `
struct Wrapper {
	mv Box<Wrapper>? child
}
`;
			expect(check(input).some((e) => e.message.includes("'Wrapper' cannot be copyable"))).toBe(
				true,
			);
		});
	});

	describe("Box: runtime (both backends)", () => {
		test("construction, transparent read, and teardown are audit-clean", async () => {
			const input = `
import System
mv struct Node {
	var int value
	mv Box<Node>? next
}
pub func main = () {
	var Node n = Node(7, null)
	var Box<Node> b = Box<Node>(mv n)
	Console.write_line("\\{b.value}")
}
`;
			const parsed_c = parse_raw(input, { arch: "c" });
			expect(parsed_c.errors).toEqual([]);
			const parsed_a64 = parse_raw(input, { arch: "aarch64" });
			expect(parsed_a64.errors).toEqual([]);
			for (const arch of ["c", "aarch64"] as const) {
				const built = build(arch === "aarch64" ? parsed_a64.root : parsed_c.root, {
					arch,
					audit: true,
				});
				await check_output("box_basic_" + arch, built, "7\n", { arch, audit: true });
			}
		});

		test("a nullable box returned from an accessor reads through transparently", async () => {
			const input = `
import System
mv struct Node {
	var int value
}
mv struct Store {
	mv List<Box<Node>> items = List<Box<Node>>()
	func add = (ref self, mv Box<Node> n) {
		self.items.push(mv n)
	}
	func get = (ref self, int i, out Box<Node>?) {
		if i < self.items.length {
			return self.items.at_or_panic(i)
		}
		return null
	}
}
pub func main = () {
	var Store s = Store()
	var Node a = Node(7)
	s.add(Box<Node>(mv a))
	var Node b = Node(9)
	s.add(Box<Node>(mv b))
	Console.write_line("\\{s.get(1).value}")
}
`;
			const parsed_c = parse_raw(input, { arch: "c" });
			expect(parsed_c.errors).toEqual([]);
			const parsed_a64 = parse_raw(input, { arch: "aarch64" });
			expect(parsed_a64.errors).toEqual([]);
			for (const arch of ["c", "aarch64"] as const) {
				const built = build(arch === "aarch64" ? parsed_a64.root : parsed_c.root, {
					arch,
					audit: true,
				});
				await check_output("box_call_result_" + arch, built, "9\n", { arch, audit: true });
			}
		});

		test("a boxed chain reads through two levels of transparency", async () => {
			const input = `
import System
mv struct Node {
	var int value
	mv Box<Node>? next
}
pub func main = () {
	var Node inner = Node(20, null)
	var Box<Node>? outer_next = Box<Node>(mv inner)
	var Node head_node = Node(10, null)
	var Box<Node> head = Box<Node>(mv head_node)
	head.__value.next = mv outer_next
	Console.write_line("\\{head.value}")
	Console.write_line("\\{head.next.value}")
}
`;
			const parsed_c = parse_raw(input, { arch: "c" });
			expect(parsed_c.errors).toEqual([]);
			const parsed_a64 = parse_raw(input, { arch: "aarch64" });
			expect(parsed_a64.errors).toEqual([]);
			for (const arch of ["c", "aarch64"] as const) {
				const built = build(arch === "aarch64" ? parsed_a64.root : parsed_c.root, {
					arch,
					audit: true,
				});
				await check_output("box_chain_" + arch, built, "10\n20\n", { arch, audit: true });
			}
		});
	});

	// STRUCT_PLAN_3 Box elision: `Box<T>(T(...))` — a direct constructor of the
	// wrapped type — builds the value DIRECTLY into the freshly malloc'd box
	// slot. The intermediate stack temp (`_param_N`) and the `<Box>_init` memcpy
	// of it disappear; the named-donor move (`Box<T>(mv n)`) keeps its byte-wise
	// move. The elided temp never exists, so the destroyed-donor rules are
	// trivially satisfied, and the wrapped struct's string seeds are uniformly
	// heap IN the slot (the box's destroy reclaims them exactly once).
	describe("Box: construct-in-place elision", () => {
		test("a direct-constructor argument runs audit-clean on both backends", async () => {
			const input = `
import System
mv struct Wrap {
	mv string name
	var int value
}
pub func main = () {
	var Box<Wrap> b = Box<Wrap>(Wrap("hi", 7))
	Console.write_line("\\{b.name} \\{b.value}")
	var Box<Wrap> c = Box<Wrap>(mv Wrap("yo", 9))
	Console.write_line("\\{c.name} \\{c.value}")
}
`;
			const parsed_c = parse_raw(input, { arch: "c" });
			expect(parsed_c.errors).toEqual([]);
			const parsed_a64 = parse_raw(input, { arch: "aarch64" });
			expect(parsed_a64.errors).toEqual([]);
			for (const arch of ["c", "aarch64"] as const) {
				const built = build(arch === "aarch64" ? parsed_a64.root : parsed_c.root, {
					arch,
					audit: true,
				});
				await check_output("box_in_place_" + arch, built, "hi 7\nyo 9\n", { arch, audit: true });
			}
		});

		test("a direct-constructor tree shape runs audit-clean on both backends", async () => {
			const input = `
import System
mv struct Node {
	var int value
	mv Box<Node>? next
}
pub func main = () {
	var Node n = Node(1, null)
	var Box<Node> head = Box<Node>(mv n)
	head.next = Box<Node>(Node(2, null))
	Console.write_line("\\{head.next.value}")
}
`;
			const parsed_c = parse_raw(input, { arch: "c" });
			expect(parsed_c.errors).toEqual([]);
			const parsed_a64 = parse_raw(input, { arch: "aarch64" });
			expect(parsed_a64.errors).toEqual([]);
			for (const arch of ["c", "aarch64"] as const) {
				const built = build(arch === "aarch64" ? parsed_a64.root : parsed_c.root, {
					arch,
					audit: true,
				});
				await check_output("box_in_place_tree_" + arch, built, "2\n", { arch, audit: true });
			}
		});

		test("the C backend constructs straight into the box slot", () => {
			const input = `
import System
mv struct Node {
	var int value
	mv Box<Node>? next
}
pub func main = () {
	var Node n = Node(1, null)
	var Box<Node> head = Box<Node>(mv n)
	head.next = Box<Node>(Node(2, null))
	Console.write_line("\\{head.next.value}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const built = build(parsed.root, { arch: "c" });
			// The direct-ctor argument lowers to a statement expression that
			// constructs the wrapped value INTO the box slot — no hoisted
			// `_param_N` stack temp, no `<Box>_init` call for that argument.
			expect(built.code).toContain("_box->__value = Node_init(");
			expect(built.code).not.toMatch(/struct Node _param_\d+ = Node_init\(/);
			// The named-donor move keeps its byte-wise `_init` copy.
			expect(built.code).toContain("Box_Node_init((void *)&n)");
		});

		test("the aarch64 backend constructs straight into the box slot", () => {
			const input = `
import System
mv struct Node {
	var int value
	mv Box<Node>? next
}
pub func main = () {
	var Node n = Node(1, null)
	var Box<Node> head = Box<Node>(mv n)
	head.next = Box<Node>(Node(2, null))
	Console.write_line("\\{head.next.value}")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const built = build(parsed.root, { arch: "aarch64" });
			// At most ONE `Box_Node_init` call remains — the named donor's
			// byte-wise move, which the tiny-leaf pass may splice in place
			// (asm_leaf_call_inline.ts); the direct-ctor construction no longer
			// routes through the wrapper's copy constructor.
			const box_inits = built.code.match(/bl Box_Node_init\b/g) ?? [];
			expect(box_inits.length).toBeLessThanOrEqual(1);
			// The elided temp's hoisted declaration is gone (the direct ctor runs
			// inside the assignment statement, not as a separate allocation).
			expect(built.code).not.toMatch(/_param_\d+:\n/);
		});
	});

	describe("box_call_result_receiver", () => {
		// A `Box<T>` a call hands back and used inline as a receiver — read through
		// (`make_p().name`), called through (`make_p().get()`) or interpolated
		// (`"\{make()}"`, whose `.to_string()` wrap reads through the box) — is freed
		// after the statement, like a bound `const b = make()` (on aarch64, C (audit
		// leak-checked) and JS).

		batch.test(
			"a Box call result used inline is freed",
			`
import System

mv struct P {
	mv string name
	var int k = 3

	func get = (self, out int) {
		return self.k
	}
}

func make = (out Box<int>) {
	return Box<int>(7)
}

func make_p = (out Box<P>) {
	return Box<P>(P("a" + "b"))
}

pub func main = () {
	Console.write("\\{make()} ")
	Console.write(make().to_string())
	Console.write(" \\{make_p().k} \\{make_p().get()} ")
	Console.write(make_p().name)
	Console.write(" \\{make_p().name} \\{Box<int>(9)}")
	for i of 0 .. 3 {
		Console.write(" \\{make_p().name}\\{i}")
	}
	Console.write_line("")
}
`,
			"box_call_result_receiver",
			"7 7 3 3 ab ab 9 ab0 ab1 ab2\n",
			{ raw: true, js: true },
		);
	});

	describe("box_infer_expected_mono", () => {
		// `Box(…)` takes its type argument from the expected type, and that type may
		// be a container's bound element mono (`Box_int` — a `List<Box<int>>`'s
		// `mv T value` parameter), not only a spelled `Box<int>`.

		batch.test(
			"Box(…) infers from a container's element type",
			`
import System

mv struct P {
	mv string name
}

pub func main = (Init init) {
	var l = List<Box<int>>()
	l.push(Box(1))
	l.push(Box(3))
	l.set_or_panic(0, Box(2))
	var ps = List<Box<P>>()
	ps.push(Box(P("p" + "q")))
	const a = Array.with(Box<int>(6), 2)
	const f = a.at_or(5, Box(0))
	Console.write("\\{l.at_or_panic(0)} \\{l.at_or_panic(1)} \\{ps.at_or_panic(0).name} \\{f}\\n")
}
`,
			"box_infer_expected_mono",
			"2 3 pq 0\n",
			{ raw: true, js: true },
		);

		test("Box(…) with no expected type still asks for its type argument", () => {
			const system = get_library(path.resolve("core"));
			const errors = parse(
				`import System
pub func main = () {
	const a = Array.with(Box(6), 2)
}
`,
				system,
				undefined,
				{ allow_internal: true },
			).errors.map((e) => e.message);
			expect(errors).toContain(
				"Cannot infer type arguments for Box — spell them, e.g. 'Box<...>(...)'",
			);
		});
	});

	describe("box_scalar_mismatch", () => {
		// A `Box<int>` is a pointer, not an `int`: it doesn't pass into an `int`
		// parameter, declaration, assignment or return (it used to, and the callee
		// read the box's address as the number). Same rule as a `Box<P>` into a `P`.

		const system = get_library(path.resolve("core"));

		function errors(body: string): string[] {
			return parse(
				`import System

func make = (out Box<int>) {
	return Box<int>(7)
}

func show = (int x) {
	Console.write("\\{x}")
}

${body}
`,
				system,
			).errors.map((e) => e.message);
		}

		test("a Box<int> is not an int argument", () => {
			expect(
				errors(`pub func main = () {
	show(make())
	const m = make()
	show(m)
}`),
			).toEqual([
				"Type mismatch in param: Box<int> (expected int)",
				"Type mismatch in param: Box<int> (expected int)",
			]);
		});

		test("a Box<int> is not an int declaration, assignment or return", () => {
			expect(
				errors(`func ret = (out int) {
	const b = make()
	return b
}

pub func main = () {
	const int x = make()
	var y = 1
	y = make()
}`),
			).toEqual([
				"Type mismatch in return: Box<int> (expected int)",
				"Type mismatch in declaration: Box<int> (expected int)",
				"Type mismatch in assignment: Box<int> (expected int)",
			]);
		});

		test("an int is not a Box<int>", () => {
			expect(
				errors(`func take = (mv Box<int> b) {
	Console.write("\\{b}")
}

pub func main = () {
	take(mv 5)
}`),
			).toEqual(["Type mismatch in param: int (expected Box<int>)"]);
		});
	});

	describe("branching_box_field_join", () => {
		// Assignment-position branching RHS into a `Box<T>`-wrapper FIELD
		// (`holder.node = match …`): the arms join into a temp, the displaced
		// instance is destroyed + freed (the class-field reclamation), then the
		// joined handle stores. A C switch statement cannot ride in expression
		// position, and on aarch64 the match epilogue clobbers the store's registers.

		describe("Box wrapper field reassignment from a match", () => {
			batch.test(
				"stores the joined handle and reclaims the displaced instance",
				`
mv struct Node {
	var int value
}

mv struct Holder {
	mv Box<Node> node
}

func main_test = (out int) {
	var h = Holder(Box<Node>(mv Node(1)))
	h.node = match 1 {
		case 0 -> Box<Node>(mv Node(10))
		case 1 -> Box<Node>(mv Node(20))
		case _ -> Box<Node>(mv Node(0))
	}
	return h.node.value
}

Console.write_line("\\{main_test()}")
`,
				"branch_box_field",
				"20\n",
			);

			batch.test(
				"a loop store reclaims each displaced instance",
				`
mv struct Node {
	var int value
}

mv struct Holder {
	mv Box<Node> node
}

func main_test = (out int) {
	var h = Holder(Box<Node>(mv Node(0)))
	var int i = 0
	while i < 50 {
		h.node = match i % 2 {
			case 0 -> Box<Node>(mv Node(i))
			case 1 -> Box<Node>(mv Node(i + 1))
			case _ -> Box<Node>(mv Node(0))
		}
		i += 1
	}
	return h.node.value
}

Console.write_line("\\{main_test()}")
`,
				"branch_box_field_loop",
				"50\n",
			);

			batch.test(
				"a call-shaped scrutinee survives the match epilogue",
				`
mv struct Node {
	var int value
}

mv struct Holder {
	mv Box<Node> node
}

func pick = (int n, out int) {
	return n
}

func main_test = (out int) {
	var h = Holder(Box<Node>(mv Node(1)))
	h.node = match pick(1) {
		case 0 -> Box<Node>(mv Node(10))
		case 1 -> Box<Node>(mv Node(20))
		case _ -> Box<Node>(mv Node(0))
	}
	return h.node.value
}

Console.write_line("\\{main_test()}")
`,
				"branch_box_field_call_scrutinee",
				"20\n",
			);
		});
	});

	describe("branching_box_local_join", () => {
		// Assignment-position branching RHS into a `Box<T>`-wrapper local. The local
		// is the stamped `is_class` heap-handle storage: the word join stores the
		// handle, and the class reassignment protocol must consume the anchor and
		// reclaim the displaced instance (a plain word store leaked it on aarch64).

		describe("Box wrapper local reassignment from a match", () => {
			batch.test(
				"the displaced instance is reclaimed (audit-clean)",
				`
mv struct Node {
	var int value
}

func main_test = (out int) {
	var b = Box<Node>(mv Node(1))
	b = match 1 {
		case 0 -> Box<Node>(mv Node(10))
		case 1 -> Box<Node>(mv Node(20))
		case _ -> Box<Node>(mv Node(0))
	}
	return b.value
}

Console.write_line("\\{main_test()}")
`,
				"branch_box_local",
				"20\n",
			);

			batch.test(
				"a loop reassignment reclaims each displaced instance",
				`
mv struct Node {
	var int value
}

func main_test = (out int) {
	var b = Box<Node>(mv Node(0))
	var int i = 0
	while i < 50 {
		b = match i % 2 {
			case 0 -> Box<Node>(mv Node(i))
			case 1 -> Box<Node>(mv Node(i + 1))
			case _ -> Box<Node>(mv Node(0))
		}
		i += 1
	}
	return b.value
}

Console.write_line("\\{main_test()}")
`,
				"branch_box_local_loop",
				"50\n",
			);
		});
	});

	describe("map_box_copy", () => {
		// `Map.copy()` with `Box<T>` values clones each wrapper (`HandleBuffer.copy`),
		// so the copy owns its own boxes, like `List.copy()` and `Array.copy()` do.
		// It used to be rejected ("its store is a HandleBuffer with no copy"), and a
		// struct holding such a map had no `copy()`.

		batch.test(
			"copying a map of boxes clones each box",
			`import System

mv struct Tag {
	mv string name
}

mv struct Registry {
	mv Map<string, Box<Tag>> tags
}

pub func main = () {
	var m = Map<string, Box<int>>()
	m.set("a", Box<int>(1))
	m.set("b", Box<int>(2))
	const c = m.copy()
	m.set("a", Box<int>(5))
	Console.write_line("\\{c.length} \\{c.get_or_panic("a")} \\{m.get_or_panic("a")}")

	var r = Registry(Map<string, Box<Tag>>())
	r.tags.set("x", Box<Tag>(Tag("first")))
	const r2 = r.copy()
	r.tags.set("x", Box<Tag>(Tag("second")))
	Console.write_line(r2.tags.get_or_panic("x").name + " " + r.tags.get_or_panic("x").name)
}
`,
			"map_box_copy",
			"2 1 5\nfirst second\n",
			{ raw: true, js: true },
		);

		test("an array of structs holding a map of boxes can be copied", () => {
			const system = get_library(path.resolve("core"));
			const errors = parse(
				`import System

mv struct S {
	mv Map<string, Box<int>> m
}

func dup = (Array<S> a, out int) {
	const c = a.copy()
	return c.length
}

pub func main = () {
}
`,
				system,
			).errors.map((e) => e.message);
			expect(errors).toEqual([]);
		});
	});

	describe("list_box_elements", () => {
		// `List<Box<T>>.copy()` clones every wrapper (and the pointee's owned
		// fields), so the copy and the source share nothing — on aarch64, C (audit
		// leak-checked) and JS. A struct with a `List<Box<T>>` field gets a
		// synthesized `copy()` that does the same.

		batch.test(
			"List<Box<T>>.copy() clones the boxes",
			`
import System

mv struct P {
	mv string name
	var int n
}

pub func main = (Init init) {
	var l = List<Box<P>>()
	l.push(Box<P>(P("a" + "1", 1)))
	l.push(Box<P>(P("b" + "2", 2)))
	var c = l.copy()
	for i of 0..l.length {
		var b = l.at_or_panic(i)
		b.n += 10
		b.name = "z" + "z"
	}
	for b of c {
		Console.write("\\{b.name}:\\{b.n} ")
	}
	for b of l {
		Console.write("\\{b.name}:\\{b.n} ")
	}
	Console.write("\\{c.length}\\n")
}
`,
			"list_box_elements_copy",
			"a1:1 b2:2 zz:11 zz:12 2\n",
			{ raw: true, js: true },
		);

		batch.test(
			"List<Box<int>>.copy() with set on the source",
			`
import System

pub func main = (Init init) {
	var l = List<Box<int>>()
	l.push(Box<int>(1))
	l.push(Box<int>(2))
	l.set_or_panic(0, Box<int>(5))
	const c = l.copy()
	l.set_or_panic(1, Box<int>(7))
	Console.write("\\{l.at_or_panic(0)} \\{l.at_or_panic(1)} \\{c.at_or_panic(0)} \\{c.at_or_panic(1)}\\n")
}
`,
			"list_box_elements_int",
			"5 7 5 2\n",
			{ raw: true, js: true },
		);

		batch.test(
			"a struct with a List<Box<T>> field gets copy()",
			`
import System

mv struct P {
	mv string name
	var int n
}

mv struct S {
	mv List<Box<P>> xs
}

pub func main = (Init init) {
	var l = List<Box<P>>()
	l.push(Box<P>(P("a" + "1", 1)))
	l.push(Box<P>(P("b" + "2", 2)))
	var s = S(mv l)
	const t = s.copy()
	s.xs.set_or_panic(0, Box<P>(P("q", 0)))
	var b = s.xs.at_or_panic(1)
	b.n = 9
	for x of t.xs {
		Console.write("\\{x.name}:\\{x.n} ")
	}
	for x of s.xs {
		Console.write("\\{x.name}:\\{x.n} ")
	}
	Console.write("\\n")
}
`,
			"list_box_elements_struct",
			"a1:1 b2:2 q:0 b2:9 \n",
			{ raw: true, js: true },
		);
	});

	describe("trait_box_no_audit", () => {
		// A trait-typed `mv` parameter boxes the conformer at the call site. The C
		// backend's box emission used to hardcode `nomen_malloc_wrap(` — the audit
		// runtime's wrapper — which is never declared or linked in non-audit builds,
		// so ANY mv-trait parameter failed to compile there (undeclared function).
		// The emission is plain `malloc(` now (wrap_c_allocators rewrites it under
		// audit); this test pins the non-audit shape on the C backend.
		describe("trait-typed mv parameter (C backend, no audit)", () => {
			// build_and_check_output builds both architectures; the audit flag
			// off is the regression's target (the C box previously referenced
			// the audit wrapper with no declaration).
			batch.test(
				"boxes the conformer without the audit runtime",
				`
import System

pub trait Shape {
	func area = (self, out float)
}

mv struct Square : Shape {
	var float side = 0

	pub func area = (self, out float) {
		return self.side * self.side
	}
}

func report = (mv Shape s, out string) {
	var float a = s.area()
	return "area \\{a}"
}

pub func main = (Init init) {
	var Square sq = Square()
	sq.side = 3.0
	Console.write_line(report(mv sq))
}
`,
				"trait_box_no_audit",
				"area 9",
				{ raw: true, audit: false, timeout: 120000 },
			);
		});

		// aarch64 used to yield the ADDRESS of the Result's payload slot for a
		// Box (a pointer), not the pointer stored there.
		batch.test(
			"!! on a fallible Box yields the box itself",
			`import System

pub mv struct Node {
	pub var value = 0
	pub func #init = (ref self, int value) {
		self.value = value
	}
}

error Oops {
	case bad
}

func get = (int i, mv out Box<Node> ! Oops) {
	if i < 0 {
		return Oops.bad
	}
	return Box<Node>(Node(i))
}

pub func main = () {
	const a = get(5) !! Box<Node>(Node(-1))
	const b = get(-1) !! Box<Node>(Node(-2))
	Console.write_line("\\{a.value} \\{b.value}")
}
`,
			"box_result_coalesce",
			"5 -2\n",
			{ raw: true },
		);
	});

	describe("box_call_in_place", () => {
		// `Box<T>(make_t(...))` builds the call's sret result straight into the fresh
		// box slot: no `_param_N` stack temp, no copy into the box.

		const TREE = `
import System

mv struct TreeNode {
	mv Box<TreeNode>? left = null
	mv Box<TreeNode>? right = null
}

func create_tree = (int depth, out TreeNode) {
	var node = TreeNode()
	if depth > 1 {
		node.left = Box<TreeNode>(create_tree(depth - 1))
		node.right = Box<TreeNode>(create_tree(depth - 1))
	}
	return node
}

func count = (ref Box<TreeNode>? node, out int) {
	if node == null {
		return 0
	}
	return 1 + count(ref node.left) + count(ref node.right)
}

pub func main = () {
	var boxed = Box<TreeNode>(create_tree(4))
	Console.write("\\{count(ref boxed)} ")
	var root = create_tree(3)
	root.left = Box<TreeNode>(create_tree(2))
	var other = Box<TreeNode>(mv root)
	Console.write("\\{count(ref other)}")
}
`;

		test("the call's result is built into the box slot (aarch64)", () => {
			const parsed = parse_raw(TREE, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const code = build(parsed.root, { arch: "aarch64" }).code;
			const start = code.indexOf("\ncreate_tree:\n");
			const body = code.slice(start, code.indexOf("\nret", start));
			const lines = body.split("\n").map((l) => l.trim());
			const calls = lines.flatMap((l, i) => (l === "bl create_tree" ? [i] : []));
			expect(calls.length).toBe(2);
			for (const at of calls) {
				// malloc, x8 = box + __value (the headerless wrapper's payload is at
				// offset 0: no vt word to zero, no offset to add), then the call
				const window = lines.slice(at - 8, at);
				expect(window).toContain("bl _malloc");
				expect(window).not.toContain("str xzr, [x0]");
				expect(window.some((l) => /^(mov x8, x0|ldr x8, \[x29, #\d+\])$/.test(l))).toBe(true);
				// no payload copy after the call
				const after = lines.slice(at + 1, at + 8);
				expect(after.some((l) => /^ldr x9, \[x1, #0\]$/.test(l))).toBe(false);
			}
		});

		batch.test(
			"behavioral: in-place boxed calls build the same trees (both backends)",
			TREE,
			"box_call_in_place",
			"15 7",
			{ raw: true },
		);

		batch.test(
			"behavioral: a boxed call result with owned strings frees once",
			`
import System

mv struct Rec {
	mv string name
	var int n
}

func make_rec = (string base, int n, out Rec) {
	return Rec(base + "-\\{n}", n)
}

pub func main = () {
	var a = Box<Rec>(make_rec("a", 1))
	var b = Box<Rec>(make_rec(a.name, 2))
	Console.write("\\{a.name} \\{b.name} \\{a.n + b.n}")
}
`,
			"box_call_in_place_strings",
			"a-1 a-1-2 3",
			{ raw: true },
		);
	});

	describe("frameless_box_destroy", () => {
		// A class whose auto destroy only invalidates weak handles and destroys one
		// embedded value (`Box<T>`) runs frameless: the weak guard first, a frame only
		// around `__nomen_weak_invalidate`, then a tail call into the payload destroy.
		// The wrapper is headerless (the payload sits at offset 0), so self passes
		// through unadjusted and jump threading points the guard straight at the
		// payload destroy.

		const destroy_of = (main: string): string[] => {
			const parsed = parse_raw(
				`
import System

mv struct TreeNode {
	mv Box<TreeNode>? left = null
	mv Box<TreeNode>? right = null
}

pub func main = () {
	var t = TreeNode()
	t.left = Box(TreeNode())
${main}
}
`,
				{ arch: "aarch64" },
			);
			expect(parsed.errors).toEqual([]);
			const code = build(parsed.root, { arch: "aarch64" }).code;
			const start = code.indexOf("\nBox_TreeNode_destroy:\n");
			expect(start).toBeGreaterThan(-1);
			return code.slice(start + 1, code.indexOf("\n.p2align", start + 1)).split("\n");
		};

		test("Box<T> destroy is a frameless tail call into T_destroy", () => {
			const handle = `	var b = Box<TreeNode>(TreeNode())
	var h = WeakHandle<Box<TreeNode>>(b)`;
			expect(destroy_of(handle)).toEqual([
				"Box_TreeNode_destroy:",
				"adrp x9, ___nomen_weak_slots@PAGE",
				"add x9, x9, ___nomen_weak_slots@PAGEOFF",
				"ldr x9, [x9]",
				"cbz x9, TreeNode_destroy",
				"stp x29, x30, [sp, #-16]!",
				"str x0, [sp, #-16]!",
				"bl ___nomen_weak_invalidate",
				"ldr x0, [sp], #16",
				"ldp x29, x30, [sp], #16",
				".Lnoweak_Box_TreeNode_destroy:",
				"b TreeNode_destroy",
			]);
		});

		test("without weak handles it is only the jump", () => {
			expect(destroy_of("")).toEqual(["Box_TreeNode_destroy:", "b TreeNode_destroy"]);
		});
	});
});

describe("box_headerless", () => {
	// The compiler-generated `Box<T>` wrapper is headerless: `__value` sits at
	// offset 0 and the wrapper is exactly as large as `T` (the payload keeps its
	// own header). The wrapper's vtable word was never read — a Box conforms to
	// nothing and is never a trait object — and dropping it keeps a boxed node in
	// its own malloc size class (a 48-byte merkletrees node took 64 bytes).

	const NODE = `
import System

mv struct Node {
	var int hash = 0
	var int value = 0
	mv Box<Node>? left = null
	mv Box<Node>? right = null
	var bool has_hash = false
	var bool has_value = false
}

pub func main = () {
	var n = Box<Node>(Node())
	n.value = 2
	Console.write("\\{n.value}")
}
`;

	test("a boxed node allocates exactly its payload (both backends)", () => {
		const a64 = parse_raw(NODE, { arch: "aarch64" });
		expect(a64.errors).toEqual([]);
		const asm = build(a64.root, { arch: "aarch64" }).code;
		// Node is 48 bytes (header, two ints, two pointers, two flags, padded):
		// the box is malloc(48), not 56.
		expect(asm).toContain("mov x0, #48\nbl _malloc");
		expect(asm).not.toContain("mov x0, #56");
		const c = parse_raw(NODE, { arch: "c" });
		expect(c.errors).toEqual([]);
		const built = build(c.root, { arch: "c" });
		const typedef = /typedef struct Box_Node\n\{\n([^}]*)\}/.exec(built.headers + built.code);
		expect(typedef).not.toBeNull();
		expect(typedef![1]).toBe("struct Node __value;\n");
	});

	// Every shape that reaches into a box: field reads and writes through a
	// `ref` box (the recursive hash), nested boxes, small and string payloads
	// (`Box<bool>`, `Box<string>`), a trait method on a boxed conformer, a List
	// of boxes and its deep copy (each wrapper cloned), a weak handle, and
	// reassigning a box field (the old box is destroyed and freed). The audit
	// build checks every box is freed exactly once.
	test("headerless boxes: access, methods, containers, clones and weak handles", async () => {
		const input = `
import System

trait Shape {
	func area = (self, out int)
}

struct Sq: Shape {
	var int side
	func area = (self, out int) {
		return self.side * self.side
	}
}

mv struct Node {
	var int hash = 0
	var int value = 0
	mv Box<Node>? left = null
	mv Box<Node>? right = null
	var bool has_hash = false
	var bool has_value = false
}

func make = (int depth, out Node) {
	var node = Node()
	if depth > 0 {
		node.left = Box<Node>(make(depth - 1))
		node.right = Box<Node>(make(depth - 1))
	} else {
		node.value = 1
		node.has_value = true
	}
	return node
}

func cal_hash = (ref Box<Node>? node) {
	if node == null {
		return
	}
	if node.has_hash {
		return
	}
	if node.has_value {
		node.hash = node.value
		node.has_hash = true
		return
	}
	cal_hash(ref node.left)
	cal_hash(ref node.right)
	var l = 0
	if node.left != null {
		l = node.left.hash
	}
	var r = 0
	if node.right != null {
		r = node.right.hash
	}
	node.hash = l + r
	node.has_hash = true
}

pub func main = () {
	var tree = Box<Node>(make(4))
	cal_hash(ref tree)
	Console.write("\\{tree.hash} \\{tree.left.hash} ")

	var flag = Box<bool>(true)
	var label = Box<string>("leaf" + 7.to_string())
	Console.write("\\{flag} \\{label} ")

	var sq = Box<Sq>(Sq(5))
	Console.write("\\{sq.area()} \\{sq.side} ")

	var tags = List<Box<string>>()
	tags.push(Box<string>("a"))
	tags.push(Box<string>("b"))
	var twin = tags.copy()
	var k = 0
	while k < tags.length; k += 1 {
		tags.set(k, Box<string>("z"))
	}
	var t = 0
	while t < twin.length && t < tags.length; t += 1 {
		Console.write("\\{tags.at(t)}\\{twin.at(t)}")
	}
	Console.write(" ")

	var boxes = List<Box<Node>>()
	var i = 0
	while i < 3; i += 1 {
		boxes.push(Box<Node>(make(i)))
	}
	var total = 0
	var j = 0
	while j < boxes.length; j += 1 {
		total += boxes.at(j).value
	}
	Console.write("\\{boxes.length} \\{total} ")

	var held = Box<Node>(make(1))
	var h = WeakHandle<Box<Node>>(held)
	var Box<Node>? live = h.get()
	if live != null {
		Console.write("live ")
	}
	held = Box<Node>(make(0))
	var Box<Node>? gone = h.get()
	if gone == null {
		Console.write("dead ")
	}

	tree.left = Box<Node>(make(1))
	tree.has_hash = false
	tree.left.has_hash = false
	cal_hash(ref tree)
	Console.write("\\{tree.hash}")
}
`;
		await build_and_check_output(
			input,
			"box_headerless",
			"16 8 true leaf7 25 5 zazb 3 1 live dead 10",
			true,
		);
	});
});

describe("box_heap_free", () => {
	// A struct's destroy frees each owned Box child with a plain `free`: a Box
	// wrapper is always malloc'd (by its constructor or a clone), never the
	// shared empty-string buffer or a returned literal, so the `nomen_free`
	// checks every other free goes through can't fire for it. Audit builds
	// still count it through the free wrapper.

	const TREE = `
import System

mv struct Node {
	var int value = 0
	mv Box<Node>? left = null
	mv Box<Node>? right = null
}

func make = (int depth, out Node) {
	var node = Node()
	node.value = depth
	if depth > 0 {
		node.left = Box<Node>(make(depth - 1))
		node.right = Box<Node>(make(depth - 1))
	}
	return node
}

func sum = (ref Box<Node>? node, out int) {
	if node == null {
		return 0
	}
	return node.value + sum(ref node.left) + sum(ref node.right)
}

pub func main = () {
	var total = 0
	var i = 0
	while i < 20; i += 1 {
		var root = Box<Node>(make(6))
		total += sum(ref root)
		root.left = Box<Node>(make(2))
		root.right = null
		total += sum(ref root)
	}
	Console.write("\\{total}")
}
`;

	function destroy_body(code: string, label: string): string {
		const start = code.indexOf(`\n${label}:\n`);
		expect(start).toBeGreaterThan(-1);
		return code.slice(start, code.indexOf(".p2align", start));
	}

	test("a Box child is freed directly (aarch64)", () => {
		const parsed = parse_raw(TREE, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const plain = destroy_body(build(parsed.root, { arch: "aarch64" }).code, "Node_destroy");
		expect(plain.match(/bl _free\b/g)?.length).toBe(2);
		expect(plain).not.toContain("_nomen_free");
		expect(plain).not.toContain("_nomen_heap_free");
		const audited = destroy_body(
			build(parse_raw(TREE, { arch: "aarch64" }).root, { arch: "aarch64", audit: true }).code,
			"Node_destroy",
		);
		expect(audited.match(/bl _nomen_free_wrap\b/g)?.length).toBe(2);
	});

	test("a Box child is freed directly (C)", () => {
		const parsed = parse_raw(TREE, { arch: "c" });
		expect(parsed.errors).toEqual([]);
		const plain = build(parsed.root, { arch: "c" }).code;
		const body = plain.slice(plain.indexOf("void Node_destroy("));
		expect(body.slice(0, body.indexOf("\n}\n"))).toContain("(free)(self->left);");
		const audited = build(parse_raw(TREE, { arch: "c" }).root, { arch: "c", audit: true }).code;
		const abody = audited.slice(audited.indexOf("void Node_destroy("));
		expect(abody.slice(0, abody.indexOf("\n}\n"))).toContain("nomen_free_wrap(self->left);");
	});

	// Trees built, walked, partly replaced (the old subtree destroyed and its
	// boxes freed) and dropped, in audit builds (every box freed exactly once)
	// and plain ones (the direct free path itself).
	test("boxed trees free cleanly", async () => {
		await build_and_check_output(TREE, "box_heap_free", "2600", true);
		await build_and_check_output(TREE, "box_heap_free_plain", "2600", true, { audit: false });
	});
});
