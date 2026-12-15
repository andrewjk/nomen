import { expect, describe, test } from "vite-plus/test";

import build from "../src/build";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";
import { compile_main, compile_module } from "./spec/_helpers.ts";
import test_error from "./test_error";

describe("trait_bounds", () => {
	const batch = output_batch("trait_bounds");

	// Trait bounds on struct type params: `struct Container<T: Control>` constrains
	// `T` to conform to a trait. Exercises parsing (`: Bound` after a type param,
	// `+`-separated multiple bounds), checking (each bound is a known trait), and
	// validation at monomorphization (each concrete type arg conforms to the bound).
	// Calling bound methods on `T` inside the struct body is a separate (deeper)
	// feature; these tests cover the syntax + conformance validation.

	describe("trait bounds on struct type params", () => {
		// A field-less bounded struct instantiates with a conforming type
		// arg. The bound is validated at monomorphization (`Marker<Dog>()`
		// triggers the conformance check). Kept field-less to isolate the
		// bound feature from the separate generic-struct-field-storage path.
		batch.test(
			"bounded param accepts a conforming type arg and builds",
			`
trait Named {
	func id = (self, out int)
}

struct Dog: Named {
	func id = (self, out int) {
		return 5
	}
}

struct Marker<T: Named> {
}

var Marker<Dog> m = Marker<Dog>()
Console.write("ok")
`,
			"trait_bound_ok",
			"ok",
		);

		batch.test(
			"multiple bounds (`T: A + B`) accept a type conforming to both",
			`
trait Named {
	func id = (self, out int)
}
trait Counted {
	func count = (self, out int)
}

struct Widget: Named, Counted {
	func id = (self, out int) {
		return 7
	}
	func count = (self, out int) {
		return 3
	}
}

struct Box<T: Named + Counted> {
}

var Box<Widget> b = Box<Widget>()
Console.write("ok")
`,
			"trait_bound_multi",
			"ok",
		);

		test("bound is optional per param (mixed bounded/unbounded)", () => {
			// `Pair<K, V: Named>` — K is free, V must conform. Parsing only here.
			const input = `
trait Named {
	func id = (self, out int)
}

struct Pair<K, V: Named> {
	pub var K key
	pub var V value
}
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([]);
		});
	});

	describe("trait bound errors", () => {
		test("non-conforming type arg violates the bound", () => {
			const input = `
trait Named {
	func id = (self, out int)
}

struct Bone {}

struct Holder<T: Named> {
	pub var T item
}

var Holder<Bone> h = Holder<Bone>(Bone())
`;
			const parsed = parse(input);
			expect(
				parsed.errors.some((e) => e.message.includes("does not conform to bound 'Named'")),
			).toBe(true);
		});

		test("primitive type arg violates the bound", () => {
			const input = `
trait Named {
	func id = (self, out int)
}

struct Holder<T: Named> {
	pub var T item
}

var Holder<int> h = Holder<int>(0)
`;
			const parsed = parse(input);
			const error = parsed.errors.find((e) =>
				e.message.includes("does not conform to bound 'Named'"),
			);
			// Reported at the type argument (the use site), not the declaration.
			expect(error?.line).toBe(10);
		});

		test("unknown trait bound is rejected at the declaration", () => {
			const input = `
struct Holder<T: Contrloo> {
	pub var T item
}
`;
			const expected = [test_error(input, "Unknown trait bound: Contrloo", 2, 1)];
			const parsed = parse(input);
			expect(parsed.errors).toEqual(expected);
		});
	});
});

describe("trait_class_locals_scope", () => {
	const batch = output_batch("trait_class_locals_scope");

	// trait_class_locals is name-keyed per-function state in both backends. A
	// trait-typed local named `v` inside the monomorphized List<Trait>.copy used
	// to leak into EVERY later function body sharing a local name, so their
	// auto-free emitted `Trait_destroy(v)` for string/int elements — invalid C
	// (`passing 'nomen_string' to parameter of incompatible type 'void *'`).
	describe("trait_class_locals scoping", () => {
		batch.test(
			"List<Trait> and List<string> fields coexist (C auto-free)",
			`
import System

trait Rule {
	pub func name = (self, out string)
}

mv struct TextRule : Rule {
	pub func name = (self, out string) {
		return "text"
	}
}

mv struct Holder {
	pub mv List<Rule> rules = List<Rule>()
	pub mv List<string> names = List<string>()

	pub func #init = (ref self) {
	}
}

pub func main = (Init init) {
	var h = Holder()
	h.rules.push(TextRule())
	h.names.push("x")
	Console.write("\\{h.names.at_or_panic(0)}\\n")
	Console.write("done\\n")
}
`,
			"trait_locals_scope_holder",
			"x\ndone\n",
			{ raw: true },
		);

		batch.test(
			"by-value List<string> param after a trait list compiles",
			`
import System

trait Rule {
	pub func name = (self, out string)
}

mv struct TextRule : Rule {
	pub func name = (self, out string) {
		return "text"
	}
}

func count = (List<string> items, out int) {
	return items.length
}

pub func main = (Init init) {
	var rules = List<Rule>()
	rules.push(TextRule())
	var items = List<string>()
	items.push("a")
	items.push("b")
	Console.write("\\{count(items)}\\n")
	Console.write("done\\n")
}
`,
			"trait_locals_scope_param",
			"2\ndone\n",
			{ raw: true },
		);

		// The trait record must be tied to the DECLARATION, not a body-global
		// name map: a trait-typed local's binding used to outlive its scope, so
		// a same-named string local in a SIBLING scope was reclaimed with
		// `Rule_destroy(v)` — invalid C (`passing 'nomen_string' to parameter of
		// incompatible type 'void *'`).
		batch.test(
			"same-named string local in a sibling scope is not poisoned",
			`
import System

trait Rule {
	pub func name = (self, out string)
}

mv struct TextRule : Rule {
	pub func name = (self, out string) {
		return "text"
	}
}

pub func main = (Init init) {
	if true {
		var Rule v = TextRule()
		Console.write("\\{v.name()}\\n")
	}
	if true {
		var string v = "str"
		Console.write("\\{v}\\n")
	}
	Console.write("done\\n")
}
`,
			"trait_locals_sibling_scope",
			"text\nstr\ndone\n",
			{ raw: true },
		);

		// Shadowing: an OUTER trait-typed local live across an inner same-named
		// non-trait declaration. The inner scope's reclaim must not free the
		// outer instance, and the outer local must still be reclaimed (and
		// re-destroyed on reassignment) through its own trait shim.
		batch.test(
			"inner same-named local shadows an outer trait local",
			`
import System

trait Rule {
	pub func name = (self, out string)
}

mv struct TextRule : Rule {
	pub func name = (self, out string) {
		return "text"
	}
}

mv struct BoldRule : Rule {
	pub func name = (self, out string) {
		return "bold"
	}
}

pub func main = (Init init) {
	var Rule v = TextRule()
	if true {
		var string v = "inner"
		Console.write("\\{v}\\n")
	}
	v = BoldRule()
	Console.write("\\{v.name()}\\n")
	Console.write("done\\n")
}
`,
			"trait_locals_shadowing",
			"inner\nbold\ndone\n",
			{ raw: true },
		);

		// A class-backed trait local used to leave name-keyed state behind when
		// its scope ended (C: class_vars, aarch64: trait_class_locals), and a
		// same-named value-struct-backed trait local in a sibling scope then
		// inherited it. C passed the struct by value where the instance pointer
		// was expected (clang type error); aarch64 dereferenced the inline
		// struct's first field as a vtable pointer (SIGSEGV). Both backends now
		// scope their bindings (class_vars_frames / trait_class_frames), so
		// each block dispatches through its own storage form: pointer + deref
		// for the class, &local for the inline struct.
		batch.test(
			"value-struct trait local after a same-named class-backed sibling",
			`
import System

trait Speak {
	pub func speak = (self, out string)
}

mv struct Dog : Speak {
	pub func speak = (self, out string) {
		return "woof"
	}
}

struct Robot : Speak {
	pub var int id = 0
	pub func speak = (self, out string) {
		return "beep"
	}
	pub func #init = (ref self) {
	}
}

pub func main = (Init init) {
	if true {
		var Speak s = Dog()
		Console.write("\\{s.speak()}\\n")
	}
	if true {
		var Speak s = Robot()
		Console.write("\\{s.speak()}\\n")
	}
	Console.write("done\\n")
}
`,
			"trait_locals_value_struct_sibling",
			"woof\nbeep\ndone\n",
			{ raw: true },
		);
	});

	// The Map rehash body declares locals `k`/`v`; before the per-function
	// scoping those names could be poisoned by a trait-typed local in
	// another monomorphized body, emitting `Trait_destroy(v)` for the
	// rehashed strings (invalid C).
	batch.test(
		"Map<string,string> rehash next to a trait list",
		`
import System

trait Rule {
	pub func name = (self, out string)
}

mv struct TextRule : Rule {
	pub func name = (self, out string) {
		return "text"
	}
}

pub func main = (Init init) {
	var rules = List<Rule>()
	rules.push(TextRule())

	var m = Map<string, string>()
	m.set("a", "1")
	m.set("b", "2")
	m.set("c", "3")
	m.set("d", "4")
	m.set("e", "5")
	m.set("f", "6")
	m.set("g", "7")
	var first = m.get_or("g", "")
	Console.write("\\{first}\\n")
}
`,
		"trait_locals_scope_map_rehash",
		"7\n",
		{ raw: true },
	);

	describe("Map with struct values", () => {
		batch.test(
			"Map<string, Struct> stores and loads value structs",
			`
import System

pub mv struct LinkReference {
	pub mv string url = ""
	pub mv string title = ""
}

pub func main = (Init init) {
	var refs = Map<string, LinkReference>()
	var LinkReference r = LinkReference()
	r.url = "http://example"
	r.title = "Example"
	// B1 cutover: LinkReference is mv — Map.set takes a mv TV; the
	// donor transfers (and is not read again).
	refs.set("l1", mv r)
	if refs.has("l1") {
		var LinkReference got = refs.get_or("l1", LinkReference())
		Console.write("\\{got.url} \\{got.title}\\n")
	}
	Console.write("done\\n")
}
`,
			"map_struct_values_roundtrip",
			"http://example Example\ndone\n",
			{ raw: true },
		);
	});
});

describe("trait_collection_destroy", () => {
	const batch = output_batch("trait_collection_destroy");

	// Milestone 1: trait-typed heterogeneous storage works end-to-end. The
	// compiler now (a) routes a trait-T element type to HandleBuffer<Trait>
	// (parallel to the existing class-T routing in monomorphize), and
	// (b) dispatches trait-typed destroy through a per-struct vtable slot so
	// the per-element reclaim in HandleBuffer<T>.#destroy reaches the actual
	// conforming struct's destroy. Together these unblock the storage /
	// destroy half of `Array<Control>`-style heterogeneous trait collections.
	// (Elements must be classes — value structs can no longer be implicitly
	// boxed into trait-typed slots; declare them as classes instead.)

	describe("HandleBuffer<Trait> polymorphic destroy (Milestone 1)", () => {
		test("Buffer<Speaker> field type routes to HandleBuffer_Speaker", async () => {
			const input = `
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker { func speak = (self, out string) { return "woof" } }

if true {
	var List<Speaker> list = List<Speaker>()
	Console.write("ok")
}
`;
			// A List<Speaker> field declares `Buffer<Speaker> items`. With the
			// monomorphize fix that recognises trait-T as class-like, the field
			// rewrites to HandleBuffer_Speaker (not Buffer_Speaker).
			for (const arch of ["c", "aarch64"] as const) {
				const parsed = parse_with_imports(input, { arch });
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch, audit: false });
				expect(result.code).toContain("HandleBuffer_Speaker");
				expect(result.code).not.toMatch(/\bBuffer_Speaker\b/);
			}
		});

		test("List<Speaker> destroys class elements via vtable dispatch", async () => {
			const input = `
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
	func #destroy = (ref self) {
		Console.write("destroying " + self.name)
	}
}

if true {
	var List<Speaker> pets = List<Speaker>()
	pets.push(mv Dog("Rex"))
}
Console.write("\\ndone")
`;
			// When pets goes out of scope, HandleBuffer_Speaker's #destroy loops
			// each slot, calling Speaker_destroy(slot[i]) (substituted from
			// T_destroy). Speaker_destroy dispatches via the destroy slot in the
			// struct's vtable to Dog_destroy, which prints "destroying Rex". Then
			// HandleBuffer frees the slot itself.
			const built = await build_and_check_output(
				input,
				"cb_trait_destroy_class",
				"destroying Rex\ndone",
			);

			// Verify the aarch64 path emits Speaker_destroy as a real symbol.
			expect(built.aarch64.code).toMatch(/Speaker_destroy:/);
		});

		// Dog has no user #destroy, but the class auto-destroy walks its
		// fields (string name) and frees them. With audit on, this would
		// leak without proper destroy dispatch through the vtable.
		batch.test(
			"List<Speaker> without a user #destroy still reclaims class fields",
			`
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
}

if true {
	var List<Speaker> pets = List<Speaker>()
	pets.push(mv Dog("Rex"))
}
Console.write("done")
`,
			"cb_trait_auto_destroy",
			"done",
		);

		// Both Dog_destroy and Cat_destroy dispatch through the Speaker vtable
		// destroy slot. Order matches insertion order (the buffer is walked
		// front-to-back on destroy).
		batch.test(
			"List<Speaker> with multiple conforming classes dispatches each",
			`
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
	func #destroy = (ref self) {
		Console.write("dog " + self.name)
	}
}
mv struct Cat : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
	func #destroy = (ref self) {
		Console.write("cat " + self.name)
	}
}

if true {
	var List<Speaker> pets = List<Speaker>()
	pets.push(mv Dog("Rex"))
	pets.push(mv Cat("Tom"))
}
Console.write(" done")
`,
			"cb_trait_multi",
			"dog Rexcat Tom done",
		);
	});
});

describe("trait_container_dispatch", () => {
	const batch = output_batch("trait_container_dispatch");

	// Trait dispatch through container elements. Two pre-existing holes:
	//  - C emitted `&` of a class-typed receiver EXPRESSION (`.at(i)` already
	//    yields the element pointer): `HeadingC_test(&Array_HeadingC_at(...))` —
	//    clang rejects `&` of an rvalue. build_vtable_target and the direct-call
	//    receiver path now pass a class-typed expression through as-is.
	//  - aarch64 reclaimed a BORROWED trait slot's old value on reassignment
	//    (the container still owns the element) → the next `.at(0)` was
	//    use-after-free. The aarch64 trait-class reassignment now gates on the
	//    anchor (owns_current); the C declaration registers borrowed trait slots
	//    with a runtime owns-flag so a later store of a fresh instance is
	//    reclaimed at scope exit (leak-free, conditional-store-safe).

	const PRELUDE = `trait Rule {
	func test = (self, string line, out bool)
}
mv struct HeadingC : Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '#'
	}
}
struct HeadingV : Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '#'
	}
}
`;

	describe("trait dispatch through container elements", () => {
		batch.test(
			"method call on a container element receiver (both backends)",
			PRELUDE +
				`
func test = () {
	var Array<HeadingC> rules = [HeadingC()]
	if rules.at(0).test("# h") {
		Console.write_line("heading")
	}
}
test()
Console.write_line("done")
`,
			"trait_elem_dispatch",
			"heading\ndone",
		);

		// The class-era shape borrowed a trait slot FROM a container element
		// (`var Rule p = rules.at(0)`); post-B4 boxing takes ownership and a
		// container element read cannot be boxed (its owner stays behind).
		// The surviving shape: an independent boxed slot plus the container
		// element dispatching through its stored vtable.
		batch.test(
			"trait slot alongside a container element, both dispatch (B4 handles)",
			PRELUDE +
				`
func test = () {
	var Array<HeadingC> rules = [HeadingC()]
	var Rule p = HeadingC()
	if p.test("# h") {
		Console.write_line("p-ok")
	}
	if rules.at_or_panic(0).test("# h") {
		Console.write_line("elem-ok")
	}
}
test()
Console.write_line("done")
`,
			"trait_borrow_use",
			"p-ok\nelem-ok\ndone",
		);

		batch.test(
			"reassigning a trait slot keeps the container element alive",
			PRELUDE +
				`
func test = () {
	var Array<HeadingC> rules = [HeadingC()]
	var Rule p = HeadingC()
	p = HeadingC()
	if rules.at_or_panic(0).test("# h") {
		Console.write_line("elem-ok")
	}
	if p.test("# h") {
		Console.write_line("p-ok")
	}
}
test()
Console.write_line("done")
`,
			"trait_borrow_reassign",
			"elem-ok\np-ok\ndone",
		);

		// The re-boxing loop: each iteration reclaims the previous instance
		// eagerly, and the final instance's anchor lives in the declaration
		// frame so it is destroyed+freed exactly once at function exit.
		batch.test(
			"repeated stores into a trait slot reclaim cleanly (audit)",
			PRELUDE +
				`
func test = () {
	var Array<HeadingC> rules = [HeadingC()]
	var Rule p = HeadingC()
	var int i = 0
	while i < 3 {
		p = HeadingC()
		i = i + 1
	}
	if p.test("# h") {
		Console.write_line("p-ok")
	}
	if rules.at_or_panic(0).test("# h") {
		Console.write_line("elem-ok")
	}
}
test()
Console.write_line("done")
`,
			"trait_borrow_loop",
			"p-ok\nelem-ok\ndone",
		);

		batch.test(
			"value-struct-backed trait local dispatch still takes its address",
			PRELUDE +
				`
func test = () {
	var Rule r = HeadingV()
	if r.test("# h") {
		Console.write_line("v-ok")
	}
}
test()
Console.write_line("done")
`,
			"trait_vstruct_dispatch",
			"v-ok\ndone",
		);
	});
});

describe("trait_default_binding", () => {
	const batch = output_batch("trait_default_binding");

	// The derive migration (the Comptime II backlog item): `Stringable` /
	// `Equatable` / `Hashable` carry their derivations as `#for`-based
	// reflection default bodies (`META.info(#self).fields`), and conformance
	// without a hand-written method binds the default per conformer. The
	// hardcoded checker synthesis is gone.

	test("attribute-configured derives: @hash_ignore skips a field", () => {
		const body = `
		@label("point")
		mv struct Pt: Hashable {
			var int x
			@hash_ignore
			var int noise
		}
		func f = () {
			#for field of META.info(Pt).fields {
				if field.has_attr("hash_ignore") {
					Console.write_line(field.name + " skipped")
				}
			}
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("the Hashable default dispatches scalars to uint casts, structs to .hash()", () => {
		const body = `
		mv struct Inner: Hashable {
			var int v
		}
		mv struct Outer: Hashable {
			var int n
			var bool flag
			var char code
			mv string name
			mv Inner inner
		}
		pub func main = () {
			var a = Outer(1, true, 'x', "hi", Inner(7))
			var b = Outer(1, true, 'x', "hi", Inner(7))
			var c = Outer(2, true, 'x', "hi", Inner(7))
			Console.write_line("\\{a.hash() == b.hash()}")
			Console.write_line("\\{a.hash() != c.hash()}")
		}
	`;
		expect(compile_main(body)).toEqual([]);
	});

	batch.test(
		"@hash_ignore keeps an identity-only field out of the hash",
		`
import System

mv struct Token: Hashable {
	var int kind
	@hash_ignore
	mv string scratch
}
pub func main = () {
	var a = Token(3, "first")
	var b = Token(3, "second")
	var c = Token(4, "first")
	Console.write_line("\\{a.hash() == b.hash()}")
	Console.write_line("\\{a.hash() != c.hash()}")
}
`,
		"derive_hash_ignore",
		"true\ntrue\n",
		{ raw: true, js: true },
	);

	test("a non-derivable Stringable field is a per-field error, not a silent skip", () => {
		const errors = compile_module(`
		mv struct Holder: Stringable {
			mv items = StableList<int>()
		}
		func f = () {
			var h = Holder()
			var s = h.to_string()
		}
	`);
		expect(errors.some((e) => e.message.includes("to_string"))).toBe(true);
	});

	test("a non-hashable field errors through the default body", () => {
		const errors = compile_module(`
		mv struct Weak: Hashable {
			var float ratio
		}
		func f = () {
			var w = Weak(1.0)
			var h = w.hash()
		}
	`);
		expect(errors.some((e) => e.message.includes("hash"))).toBe(true);
	});
});
