import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import parse from "../src/parse";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw } from "./parse_with_imports";
import test_error from "./test_error";

describe("struct_regressions", () => {
	const batch = output_batch("struct_regressions");

	describe("struct_copy_snapshot", () => {
		// STRUCT COPY WORD-COUNT: a struct whose body carries a 2-word field (a
		// nested two-uint64 struct, a Buffer payload, a {handle, func} binding)
		// must copy FULLY on every path — assignment, field store, container
		// storage, teardown. Guards the aarch64 struct-copy word count (a copy
		// loop that counts FIELDS instead of WORDS under-copies a 2-word field,
		// leaving the tail words garbage: huge `length` reads, teardown freeing
		// garbage slots, SIGBUS through views).
		//
		// (The original repro here used `.copy()` on a flat-scalars struct — but a
		// struct with nothing to deep-copy soundly byte-copies and gets no
		// synthesized `copy` method, so that spelling never compiled. The paths
		// below cover the same contract through the copies that DO exist.)
		describe("struct copy word count", () => {
			{
				const input = `
import System

struct Inner {
	var uint64 a = 0
	var uint64 b = 0
}

struct Outer {
	var Inner inner = Inner()
	var int n = 0
}

pub func main = (Init init) {
	var Outer o1 = Outer()
	o1.inner.a = 5
	var Outer o2 = o1
	o2.inner.a = 9
	Console.write_line("\\{o1.inner.a}")
	Console.write_line("\\{o2.inner.a}")
}
`;
				batch.test(
					"value copy of a struct with a 2-word nested field is independent",
					input,
					"struct_copy_independent",
					"5\n9",
					{ raw: true, audit: false, timeout: 300000 },
				);
				test("value copy of a struct with a 2-word nested field is independent (checks)", () => {
					const parsed = parse_raw(input);
					expect(parsed.errors).toEqual([]);
					// o1 untouched → 5; the copy mutated → 9 (a shared-tail under-copy
					// reads 9 for both).
				});
			}

			// The on_click storage shape: a mono List whose element is a 2-word mv
			// struct { uint64 handle, func () action }, assigned in a custom #init,
			// pushed, drained, popped, and torn down under the auditor (a fields-
			// counted copy leaves the cap/count word garbage → SIGABRT in the
			// element-destroy walk).
			{
				const input = `
import System

mv struct Binding {
	var uint64 handle = 0
	var func () action = Console.write_line

	pub func #init = (ref self) {
	}
}

pub mv struct Store {
	mv List<Binding> list = List<Binding>()
	var int ran = 0

	pub func #init = (ref self) {
		self.list = List<Binding>()
	}

	pub func add = (ref self, uint64 h, func () a) {
		var Binding b = Binding()
		b.handle = h
		b.action = a
		self.list.push(mv b)
	}

	pub func run_all = (ref self) {
		var int i = 0
		while i < self.list.length {
			var Binding b = self.list.at_or_panic(i)
			b.action()
			self.ran += 1
			i += 1
		}
	}

	pub func pop_one = (ref self) {
		var Binding b = self.list.pop()
		b.action()
	}
}

pub func main = (Init init) {
	var Store s = Store()
	s.add(1, func () { Console.write_line("one") })
	s.add(2, func () { Console.write_line("two") })
	s.run_all()
	Console.write_line("\\{s.ran}")
	s.pop_one()
	Console.write_line("\\{s.list.length}")
}
`;
				batch.test(
					"mono List of 2-word mv elements survives assign/push/drain/pop/teardown",
					input,
					"struct_copy_binding_list",
					"one\ntwo\n2\ntwo\n1",
					{ raw: true, audit: true, timeout: 300000 },
				);
				test("mono List of 2-word mv elements survives assign/push/drain/pop/teardown (checks)", () => {
					const parsed = parse_raw(input);
					expect(parsed.errors).toEqual([]);
				});
			}
		});
	});

	describe("nested_field_deep_copy", () => {
		// The nested-mv-user-struct half of the container-element field deep copy
		// (FOLLOWUP.md, "Owning container fields in container elements"): a value
		// struct whose member is ANOTHER mv struct that owns heap data (a `Map`/
		// `Buffer`/`string` field) stored in a `List` reads back through `at` as a
		// struct copy — and the binding's teardown reclaims owning nested-struct
		// fields, so the loaded copy must own an INDEPENDENT inner value or the
		// caller and the slot double-free. `load_T` composes the inner struct's
		// (auto-derived) `copy` for this; audit ON: the shallow load used to abort
		// at teardown (stale free).

		describe("nested mv struct field in a List element", () => {
			batch.test(
				"read back owns an independent Map-carrying inner struct",
				`
mv struct Inner {
	mv Map<string, int> data = Map<string, int>()
}

mv struct Outer {
	mv Inner inner = Inner()
}

var list = List<Outer>()
var o = Outer()
o.inner.data.set("k", 7)
list.push(mv o)
var loaded = list.at_or_panic(0)
Console.write("n=\\{loaded.inner.data.length}\\n")
loaded.inner.data.remove("k")
var again = list.at_or_panic(0)
Console.write("still=\\{again.inner.data.get_or_panic("k")}\\n")
`,
				"nested_field_map",
				"n=1\nstill=7\n",
			);

			// No indexed store here: a two-level field path (`o.inner.buf`) has no
			// tracked cap fact, so `store_int`'s `i < self.cap` constraint cannot
			// verify. The slab from `alloc` is ownership-relevant on its own — the
			// audit runtime catches the shallow load's double-free at teardown.
			batch.test(
				"read back owns an independent Buffer-carrying inner struct",
				`
mv struct Inner {
	mv Buffer<int> buf = Buffer<int>()
}

mv struct Outer {
	mv Inner inner = Inner()
}

var list = List<Outer>()
var o = Outer()
var _ = o.inner.buf.alloc(4)
list.push(mv o)
var loaded = list.at_or_panic(0)
Console.write("cap=\\{loaded.inner.buf.cap}\\n")
`,
				"nested_field_buffer",
				"cap=4\n",
			);

			batch.test(
				"read back owns an independent string-carrying inner struct",
				`
mv struct Inner {
	mv string name = ""
}

mv struct Outer {
	mv Inner inner = Inner()
}

var list = List<Outer>()
var o = Outer()
o.inner.name = "alpha"
list.push(mv o)
var loaded = list.at_or_panic(0)
Console.write("n=\\{loaded.inner.name}\\n")
loaded.inner.name = "changed"
var again = list.at_or_panic(0)
Console.write("still=\\{again.inner.name}\\n")
`,
				"nested_field_string",
				"n=alpha\nstill=alpha\n",
			);
		});
	});

	describe("rvalue_receiver", () => {
		// A method call on a struct RVALUE receiver — a constructor or a call
		// result, generic or not — needs an addressable self on C (a one-element
		// compound literal); `mv` struct results are hoisted by the checker.
		batch.test(
			"a method call on a struct rvalue",
			`
mv struct Pair<T> {
	var T first
	var T second

	pub func larger = (self, out T) {
		if self.first > self.second {
			return self.first
		}
		return self.second
	}
}
struct Point {
	var int x
	var int y

	pub func sum = (self, out int) {
		return self.x + self.y
	}
}
Console.write_line("\\{Pair<int>(7, 3).larger()}")
struct Duo<T> {
	var T a
	var T b

	pub func first_of = (self, out T) {
		return self.a
	}
}
func mk = (out Point) {
	return Point(1, 2)
}
Console.write_line("\\{Point(2, 5).sum()}")
Console.write_line("\\{mk().sum()}")
Console.write_line("\\{Duo<int>(8, 9).first_of()}")
`,
			"rvalue_receiver",
			"7\n7\n3\n8\n",
			{ js: true },
		);
	});

	describe("owned_receiver", () => {
		// An OWNED class result used inline as a method receiver
		// (`Thread(fn()).start().result()`) must be anchored: the `mv out T`
		// method handed the caller a fresh instance, and an unanchored receiver
		// never reaches `#destroy` — for a `Task<T>` handle that destroy IS the
		// future release. The checker hoists the receiver into a scoped `var`
		// declaration so the scope-exit cleanup runs, exactly like the stored
		// handle form. Borrowed (shared-reference) returns must NOT be hoisted —
		// destroying one would double-free an instance someone else owns.

		describe("owned class result as receiver", () => {
			batch.test(
				"chained Coroutine(...).start().result() runs clean under audit",
				`import System

func get_user = (uint64 id, out string) {
	Time.sleep_ms(20)
	return "ada"
}

pub func main = () {
	async {
		const user = Coroutine(get_user(1)).start().result() !! return
		Console.write_line(user)
	}
}
`,
				"owned_recv_chained",
				"ada\n",
				{ raw: true },
			);

			batch.test(
				"chained Thread(...).start().result_uint64() runs clean under audit",
				`import System

func work = (uint64 n, out uint64) {
	return n * 2
}

pub func main = () {
	async {
		var uint64 r = Thread(work(21)).start().result_uint64()
		Console.write_line(r.to_string())
	}
}
`,
				"owned_recv_chained_u64",
				"42\n",
				{ raw: true },
			);

			batch.test(
				"a field receiver drives ref-self methods without hoisting",
				`import System

mv struct Engine {
	pub var int hp = 0

	pub func set_hp = (ref self, int hp) {
		self.hp = hp
	}
}

mv struct Car {
	mv Engine engine

	pub func #init = (ref self, mv Engine e) {
		self.engine = mv e
	}
}

pub func main = () {
	var car = Car(Engine())
	car.engine.set_hp(200)
	Console.write_line(car.engine.hp.to_string())
}
`,
				"owned_recv_shared",
				"200\n",
				{ raw: true },
			);
		});
	});
});

describe("struct_return_normalization", () => {
	const opts = { audit: true } as const;

	async function run(name: string, input: string, expected: string) {
		for (const arch of ["c", "aarch64"] as const) {
			const parsed = parse_with_imports(input, { arch });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: true });
			await check_output(name, result, expected, { ...opts, arch });
		}
	}

	// Return-boundary normalization: when a function returns a value struct
	// with string fields, the boundary makes the value uniformly heap-owned —
	// recorded (heap) fields transfer raw, unrecorded fields (rodata/borrows)
	// are strdup'd into the return slot — and the caller records every string
	// field of a call-initialized binding so scope exit frees them. Forwarded
	// call results skip the copy (already normalized by the callee). This
	// closes the "returned value structs leak their heap string fields" hole.
	describe("struct return normalization", () => {
		test("return + field reassignment", async () => {
			await run(
				"rb_basic",
				`
mv struct Info { mv markup = "" }

func make = (out Info) {
	var i = Info()
	var string suffix = "def"
	i.markup = "abc" + suffix
	return i
}

var a = make()
Console.write_line(a.markup)
var string y = "y"
a.markup = "x" + y
Console.write_line(a.markup)
`,
				"abcdef\nxy\n",
			);
		});

		test("forwarded call result", async () => {
			await run(
				"rb_forward",
				`
mv struct Info { mv markup = "" }

func make = (out Info) {
	var i = Info()
	var string suffix = "def"
	i.markup = "abc" + suffix
	return i
}

func forward = (out Info) {
	return make()
}

var a = forward()
Console.write_line(a.markup)
`,
				"abcdef\n",
			);
		});

		test("list pop transfers a mv struct", async () => {
			// `pop`'s generic body (`List<T>`) cannot be classified by the
			// whole-program pre-pass (its return type is the type parameter), so
			// the binding is unrecorded and the moved-out slot buffer leaks —
			// the documented pre-existing status quo. Run with audit off.
			for (const arch of ["c", "aarch64"] as const) {
				const input = `
mv struct Info { mv markup = "" }
var List<Info> xs = List<Info>()
xs.push(Info())
var Info a = xs.pop()
a.markup = "popped"
Console.write_line(a.markup)
`;
				const parsed = parse_with_imports(input, { arch });
				expect(parsed.errors).toEqual([]);
				const { default: build } = await import("../src/build");
				const { default: check_output } = await import("./check_output");
				const result = build(parsed.root, { arch, audit: false });
				await check_output("rb_pop", result, "popped\n", { audit: false, arch });
			}
		});

		test("two returned structs are independent", async () => {
			await run(
				"rb_independent",
				`
mv struct Info { mv markup = "" }

func make = (string m, out Info) {
	var i = Info()
	i.markup = m + "!"
	return i
}

var a = make("a")
var b = make("b")
Console.write_line(a.markup)
Console.write_line(b.markup)
`,
				"a!\nb!\n",
			);
		});

		test("struct with scalar + string fields through a call chain", async () => {
			await run(
				"rb_chain",
				`
mv struct Pair {
	var int n = 0
	mv string tag = ""
}

func build = (int n, string t, out Pair) {
	var p = Pair()
	p.n = n
	p.tag = t + "-tag"
	return p
}

func next = (Pair p, out Pair) {
	var q = Pair()
	q.n = p.n + 1
	q.tag = p.tag.copy()
	return q
}

var p = next(build(1, "one"))
Console.write_line(p.n.to_string())
Console.write_line(p.tag)
p.tag = "changed"
Console.write_line(p.tag)
`,
				"2\none-tag\nchanged\n",
			);
		});
	});
});

describe("structs", () => {
	const batch = output_batch("structs");

	// BUILD
	describe("struct build", () => {
		batch.test(
			"struct with int field",
			`
mv struct Person {
  var int age = 0
}
var p = Person()
p.age = 25
Console.write("\\{p.age}")
`,
			"struct_int_field",
			"25",
		);

		batch.test(
			"struct with string field",
			`
mv struct Person {
  mv string name
  var int age = 0
}
var Person p = Person("Alice")
Console.write("\\{p.name}")
`,
			"struct_string_field",
			"Alice",
		);

		batch.test(
			"struct with string array field",
			`
mv struct Container {
  var string[] items
}
var c = Container(["hello", "world"])
Console.write("\\{c.items.at(0)}\\{c.items.at(1)}")
`,
			"struct_string_array_field",
			"helloworld",
		);

		batch.test(
			"struct with string array field and explicit type",
			`
mv struct Container {
  var string[] items
}
var Container c = Container(["hello", "world"])
Console.write("\\{c.items.at(0)}\\{c.items.at(1)}")
`,
			"struct_string_array_field_explicit",
			"helloworld",
		);

		// BROKEN: constructor stores a pointer instead of copying elements inline
		batch.test(
			"struct with fixed-size string array field",
			`
mv struct Holder {
  var int argc
  var string[2] args
}
var Holder h = Holder(0, ["first", "second"])
Console.write("\\{h.args.at(0)}\\{h.args.at(1)}")
`,
			"struct_fixed_size_string_array_field",
			"firstsecond",
		);

		// BROKEN: same issue with int arrays
		batch.test(
			"struct with fixed-size int array field",
			`
struct Nums {
  var int[3] values
}
var Nums n = Nums([10, 20, 30])
Console.write("\\{n.values.at(0)} \\{n.values.at(1)} \\{n.values.at(2)}")
`,
			"struct_fixed_size_int_array_field",
			"10 20 30",
		);

		// Regression: inlined .at() on a fixed-size array field of a struct *parameter*
		// must not corrupt the struct's home register (x19). Reading the array field
		// shifts x19 by the field offset; without preserving x19, the subsequent scalar
		// field read returns the wrong value (e.g. reads values[1] instead of `total`).
		batch.test(
			"struct param array field access preserves struct register",
			`
struct Nums {
  var int total
  var int[3] values
}

func first_then_total = (Nums n, out int) {
  var int first = n.values.at(0)
  return n.total
}

var Nums n = Nums(7, [10, 20, 30])
var int result = first_then_total(n)
Console.write("\\{result}")
`,
			"struct_param_array_field_register",
			"7",
		);

		batch.test(
			"struct with default field value",
			`
struct Counter {
  var int count = 0
}
var Counter c = Counter()
Console.write("\\{c.count}")
`,
			"struct_default_field",
			"0",
		);

		// The auto-generated #init named its local after the struct's first
		// letter (`Big` → `b`). Since params are derived from field names, a
		// struct whose first letter matches a field name (e.g. `Big { var int b }`)
		// had the local shadow the param and self-assign garbage (`b.b = b`).
		batch.test(
			"auto-init local does not collide with field name",
			`
struct Big {
  var int b
  var int c
}
var Big s = Big(42, 99)
Console.write("\\{s.b} \\{s.c}")
`,
			"struct_auto_init_name_collision",
			"42 99",
		);

		// `[ .. T(), field = val, … ]` runs #init (no args — every field has a
		// default), then applies the named fields as post-construction
		// overrides. Mirrors the GUI geometry `DEFAULT_PARAMS` form.
		batch.test(
			"named-field struct literal overrides defaults",
			`
struct LP {
  var int grow = 0
  var int shrink = 0
}
const LP DEF = [ .. LP(), grow = 2, shrink = 3 ]
const LP ONE = [ .. LP(), grow = 7 ]
Console.write("\\{DEF.grow} \\{DEF.shrink} \\{ONE.grow} \\{ONE.shrink}")
`,
			"struct_named_field_literal_defaults",
			"2 3 7 0",
		);

		batch.test(
			"named-field struct literal with required and defaulted fields",
			`
struct Mixed {
  var int a
  var int b = 5
}
const Mixed M = [ .. Mixed(1), b = 9 ]
const Mixed N = Mixed(4)
Console.write("\\{M.a} \\{M.b} \\{N.a} \\{N.b}")
`,
			"struct_named_field_literal_mixed",
			"1 9 4 5",
		);

		// The geometry types need `[ .. LayoutParams(), width = .auto, grow = 1 ]`-style
		// overlays whose override values are enum shorthands. These must resolve to the
		// mangled enum case (with is_enum_shorthand) at check time, else the
		// aarch64 build emits an illegal text relocation (`adr x0, .auto`).
		batch.test(
			"named-field struct literal with enum shorthand values",
			`
enum Len {
  case auto
  case fixed(int pixels)
}
struct LP {
  var Len width = .auto
  var int grow = 0
}
const LP DEF = [ .. LP(), width = .fixed(50), grow = 1 ]
match DEF.width {
  case .auto -> Console.write("auto \\{DEF.grow}")
  case .fixed(n) -> Console.write("fixed \\{n} \\{DEF.grow}")
}
`,
			"struct_named_field_literal_enum",
			"fixed 50 1",
		);

		// `[ .. T(...), ... ]` must work as a general expression, not only as
		// the value of a declaration: reassignment, a return value, and an
		// inline call argument all need to apply the overrides after
		// construction.
		batch.test(
			"named-field overrides in assignment, return, and call-arg positions",
			`
struct Mixed {
  var int a
  var int b = 5
}

func show = (Mixed m) {
  Console.write("\\{m.a} \\{m.b}\\n")
}

func make = (int a, out Mixed) {
  return [ .. Mixed(a), b = a + 100 ]
}

var Mixed m = [ .. Mixed(1), b = 9 ]
m = [ .. Mixed(2), b = 7 ]
show(m)
var Mixed n = make(3)
show(n)
show([ .. Mixed(5), b = 50 ])
`,
			"struct_named_field_literal_positions",
			"2 7\n3 103\n5 50\n",
		);

		// A `[ field = value, ... ]` literal used as a value is materialized
		// into an auto-generated struct (`_Anon_...`), so its fields can be
		// read like any struct. Both backends.
		batch.test(
			"standalone anonymous struct: field access",
			`
const p = [ name = "bob", age = 5 ]
Console.write("\\{p.name} \\{p.age}")
`,
			"anon_struct_field_access",
			"bob 5",
		);

		// Two literals with the same field names and types share one generated
		// type (order-independent), so an inferred variable can be reassigned a
		// differently-ordered literal and then destructured by field name.
		batch.test(
			"standalone anonymous struct: structural identity, reassignment, destructuring",
			`
var p = [ name = "a", age = 1 ]
p = [ age = 2, name = "b" ]
var [mv name, age] = p
Console.write("\\{name} \\{age}")
`,
			"anon_struct_reassign_destructure",
			"b 2",
		);

		// An anon struct containing another anon struct. Both backends.
		batch.test(
			"nested anonymous struct: field access",
			`
const p = [ name = "bob", info = [age = 5, active = true] ]
Console.write("\\{p.name} \\{p.info.age} \\{p.info.active}")
`,
			"nested_anon_struct_access",
			"bob 5 true",
		);

		batch.test(
			"nested anonymous struct: reassign inner field",
			`
var p = [ name = "bob", info = [age = 5, active = true] ]
p.info.age = 99
Console.write("\\{p.name} \\{p.info.age}")
`,
			"nested_anon_struct_reassign",
			"bob 99",
		);

		batch.test(
			"struct field get and set",
			`
struct Point {
  var int x
  var int y
}
var Point p = Point(10, 20)
Console.write("\\{p.x} \\{p.y}")
`,
			"struct_field_get_set",
			"10 20",
		);

		batch.test(
			"struct method returning value",
			`
mv struct Person {
  var int age = 0
  func get_age = (self, out int) {
    return self.age
  }
}
var Person p = Person()
p.age = 42
const age = p.get_age()
Console.write("\\{age}")
`,
			"struct_method_return",
			"42",
		);

		// Regression: a monomorphised generic method returning `T` (a value
		// struct) lowered the field as a pointer on aarch64 because the cloned
		// body kept the generic `self`/`T` types. retype_self_references +
		// substitute_node_types + the resolve_field_type struct-def fallback
		// fix it.
		batch.test(
			"generic struct method returns a struct field by value",
			`
struct Pt {
  var int x
  var int y
}
struct Box<T> {
  var T item
  func get = (self, out T) {
    return self.item
  }
}
var Pt seed = Pt(3, 4)
var Box<Pt> b = Box<Pt>(seed)
var Pt p = b.get()
Console.write("\\{p.x}\\{p.y}")
`,
			"generic_struct_field_return",
			"34",
		);

		// `var Inner child = Inner()` must run the inner's constructor and
		// copy the result into the field, so the inner's declared defaults
		// (x=5, y=7) survive (regression test for the GUI geometry
		// `LayoutParams`-style nested struct defaults, which previously
		// zeroed the field on aarch64 instead of calling the constructor).
		batch.test(
			"nested struct field defaults propagate",
			`
struct Inner {
  var int x = 5
  var int y = 7
}
struct Outer {
  var Inner child = Inner()
}
var Outer o = Outer()
Console.write("\\{o.child.x} \\{o.child.y}")
`,
			"struct_nested_field_defaults",
			"5 7",
		);

		batch.test(
			"nested struct field defaults with constructor args",
			`
struct Point {
  var int x
  var int y
}
struct Box {
  var Point p = Point(3, 4)
  var int z = 9
}
var Box b = Box()
Console.write("\\{b.p.x} \\{b.p.y} \\{b.z}")
`,
			"struct_nested_field_defaults_args",
			"3 4 9",
		);

		batch.test(
			"deeply nested struct field defaults",
			`
struct Leaf {
  var int v = 1
}
struct Mid {
  var Leaf a = Leaf()
  var Leaf b = Leaf()
}
struct Top {
  var Mid m = Mid()
}
var Top t = Top()
Console.write("\\{t.m.a.v} \\{t.m.b.v}")
`,
			"struct_nested_field_defaults_deep",
			"1 1",
		);

		// `var int hi = INF` (with `const int INF = …` at module scope) must
		// resolve the const's value at compile time on aarch64 — `ldr xN, =SYM`
		// would load the symbol's ADDRESS and create an illegal text-relocation
		// in __TEXT on macOS arm64. Uses parse_raw so the const is truly
		// module-level (not a local inside main).
		batch.test(
			"module-level const int as struct field default",
			`
import System
const int INF = 2147483647
struct Box {
  var int hi = INF
}
pub func main = () {
  var Box b = Box()
  Console.write("\\{b.hi}")
}
`,
			"struct_const_field_default",
			"2147483647",
			{ raw: true },
		);

		// `var T c = self` in a by-value method must dereference the self
		// pointer and copy the struct (regression test for the GUI geometry
		// `tighten_*` helpers, which use exactly this pattern).
		batch.test(
			"value method copies self into a local",
			`
struct Box {
  var int x
  var int y
  pub func copy = (self, out Box) {
    var Box c = self
    return c
  }
}
var Box b = Box(1, 2)
var Box c = b.copy()
Console.write("\\{c.x} \\{c.y}")
`,
			"struct_value_method_copy_self",
			"1 2",
		);

		batch.test(
			"struct method with default param",
			`
struct Adder {
  var int base = 0
  pub func add = (self, int n = 3, out int) {
    return self.base + n
  }
}
var Adder a = Adder()
Console.write("\\{a.add()} \\{a.add(10)}")
`,
			"struct_method_default_param",
			"3 10",
		);

		batch.test(
			"struct static function",
			`
struct Calc {
  func add = (int a, int b, out int) {
    return a + b
  }
}
const result = Calc.add(3, 7)
Console.write("\\{result}")
`,
			"struct_static_func",
			"10",
		);

		batch.test(
			"struct field update and read",
			`
struct Point {
  var int x
  var int y
}
var Point p = Point(3, 4)
p.x = 10
Console.write("\\{p.x} \\{p.y}")
`,
			"struct_field_update",
			"10 4",
		);

		batch.test(
			"struct with method using field arithmetic",
			`
struct Rect {
  var int width = 0
  var int height = 0
  func area = (self, out int) {
    return self.width * self.height
  }
}
var Rect r = Rect()
r.width = 6
r.height = 7
Console.write("\\{r.area()}")
`,
			"struct_method_arithmetic",
			"42",
		);

		batch.test(
			"multiple struct instances",
			`
struct Point {
  var int x
  var int y
}
var Point a = Point(10, 30)
var Point b = Point(20, 40)
Console.write("\\{a.x} \\{b.x}")
`,
			"struct_multiple_instances",
			"10 20",
		);

		batch.test(
			"struct constructed with required fields",
			`
struct Point {
  var int x
  var int y
}
var Point p = Point(3, 4)
Console.write("\\{p.x} \\{p.y}")
`,
			"struct_constructed_params",
			"3 4",
		);
	});

	// ERRORS
	describe("struct errors", () => {
		test("invalid syntax", () => {
			const input = `
mv struct Person People {}
`;
			const expected = [test_error(input, "Expected {", 2, 18)];
			const parsed = parse(input);
			expect(parsed.errors).toEqual(expected);
		});

		test("child struct", () => {
			const input = `
mv struct Person {
  struct People {}
}
`;
			const expected = [test_error(input, "Struct cannot appear here", 3, 3)];
			const parsed = parse(input);
			expect(parsed.errors).toEqual(expected);
		});

		test("child assignment", () => {
			const input = `
mv struct Person {
  var int x
  x = 5
}
`;
			const expected = [test_error(input, "Assignment cannot appear here", 4, 3)];
			const parsed = parse(input);
			expect(parsed.errors).toEqual(expected);
		});

		test("self used in method body without being declared as a parameter", () => {
			// `read`'s body references `self.x` but its param list has no `self`.
			// This must surface as a clean error (not a hang/crash) — `self` is
			// not an implicit receiver; methods that use it must declare it.
			const input = `
struct P {
	var int x
	pub func read = (out int) {
		return self.x
	}
}
`;
			const parsed = parse(input);
			const messages = parsed.errors.map((e) => e.message);
			expect(messages).toContain("Unknown value: self");
		});

		test("self used in generic #init body without being declared as a parameter", () => {
			// Same contract on a generic struct's custom #init: `#init` must
			// declare its receiver — the parse error fires and a read-only
			// `self` is injected so the body still checks (the field write then
			// asks for `ref self`).
			const input = `
struct Bag<T> {
	var T item
	pub func #init = (...T items) {
		self.item = items.at(0)
	}
}
func main = () {
	var Bag<int> b = Bag<int>(1)
}
`;
			const parsed = parse(input);
			const messages = parsed.errors.map((e) => e.message);
			expect(messages).toContain(
				"'#init' must declare its receiver — spell it 'func #init = (self)' ('ref self' when it writes fields)",
			);
		});

		test("immutable self param cannot be mutated", () => {
			// A bare `self` (not `var self`/`ref self`) is an immutable borrow.
			// Assigning to one of its fields must be rejected.
			const input = `
struct P {
	var int x
	pub func set_x = (self, int v) {
		self.x = v
	}
}
`;
			const parsed = parse(input);
			const messages = parsed.errors.map((e) => e.message);
			expect(messages.some((m) => m.includes("self") && m.includes("mutat"))).toBe(true);
		});

		test("#destroy must declare its receiver", () => {
			// A method with no `self` parameter is static — a lifecycle hook that
			// never received its instance is meaningless. The parse error fires
			// and a read-only `self` is injected so the body still checks.
			const input = `
mv struct R {
	var int handle
	func #destroy = () {
		Console.write(handle)
	}
}
`;
			const parsed = parse(input);
			const messages = parsed.errors.map((e) => e.message);
			expect(messages).toContain(
				"'#destroy' must declare its receiver — spell it 'func #destroy = (self)' ('ref self' when it writes fields)",
			);
		});

		test("#init that writes fields requires a ref self receiver", () => {
			// `ref self` is the mutability spelling — including in `#init`.
			// Bare `self` is a read-only receiver in every method.
			const input = `
struct Counter {
	var int count
	pub func #init = (self, int start) {
		self.count = start
	}
}
`;
			const parsed = parse(input);
			const messages = parsed.errors.map((e) => e.message);
			expect(messages).toContain(
				"Cannot mutate 'self' — it is immutable; declare as 'ref self' to allow mutation",
			);
		});

		test("static method cannot be called on an instance", () => {
			// Whether a member is static must not depend on the call's context:
			// a no-receiver method is called on the type, never on a value.
			const input = `
struct Counter {
	var int count
	pub func make = (int n, out Counter) {
		return Counter(n)
	}
}
pub func main = () {
	var c = Counter(1)
	var d = c.make(2)
}
`;
			const parsed = parse(input);
			const messages = parsed.errors.map((e) => e.message);
			expect(messages).toContain(
				"'make' is a static method of 'Counter' — call it on the type ('Counter.make(…)')",
			);
		});

		test("instance method cannot be called on the type", () => {
			// An instance method requires an instance receiver — calling it
			// through the type leaves no receiver to dispatch on.
			const input = `
struct Counter {
	var int count
	pub func get = (self, out int) {
		return self.count
	}
}
pub func main = () {
	var c = Counter(1)
	var int x = Counter.get()
}
`;
			const parsed = parse(input);
			const messages = parsed.errors.map((e) => e.message);
			expect(messages).toContain(
				"'Counter.get' is an instance method — call it on an instance ('value.get(…)')",
			);
		});

		test("a field cannot be read from the type", () => {
			const input = `
struct Counter {
	pub const step = 2
	var count = 0
}
struct Slot<T> {
	pub var size = 1
	var T? value = null
}
pub func main = () {
	const a = Counter.step
	const b = Counter.count
	const c = Slot<int>.size
	const Counter = Counter()
	const d = Counter.step
}
`;
			const field = (name: string, type: string) =>
				`'${name}' is a field of each '${type}' value — read it from one ('value.${name}'), or declare a function without 'self' to call on the type`;
			expect(parse(input).errors.map((e) => e.message)).toEqual([
				field("step", "Counter"),
				field("count", "Counter"),
				field("size", "Slot"),
			]);
		});

		test("capital-S 'Self' is not a type — spell '#self'", () => {
			// `Self` is reserved (and undocumented). The struct's own type in
			// trait signatures spells the `#self` placeholder — including in a
			// trait declaration, whose body-less signatures the checker never
			// resolves, so the rejection must happen at parse.
			const input = `
pub trait Addable {
	func add = (self, #self other, out Self)
}
`;
			const parsed = parse(input);
			const messages = parsed.errors.map((e) => e.message);
			expect(messages).toContain("'Self' is not a type — spell the struct's own type as '#self'");
		});
	});
});
