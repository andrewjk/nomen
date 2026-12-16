import fs from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_prune_functions_enabled } from "../src/build_aarch64/asm_prune_functions";
import { set_prune_c_functions_enabled } from "../src/build_c/prune_c_functions";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_raw__c_trait_forward_declaration from "./parse_with_imports";
import test_error from "./test_error";

const batch = output_batch("traits");

// BUILD
describe("trait build", () => {
	batch.test(
		"trait with struct field access",
		`
trait Person {
  mv string name
}

mv struct Frank: Person {
  mv string name = "Frank"
}

const f = Frank()
Console.write(f.name)
`,
		"trait_field_access",
		"Frank",
	);

	batch.test(
		"trait with struct method override",
		`
trait Person {
  func greet = (self, out string) {
    return "hi"
  }
}

mv struct Frank: Person {
  func greet = (self, out string) {
    return "hello from Frank"
  }
}

const f = Frank()
Console.write(f.greet())
`,
		"trait_method_override",
		"hello from Frank",
	);

	batch.test(
		"trait with default method implementation",
		`
trait Person {
  mv string name
  func greet = (self, out string) {
    return "hi"
  }
}

mv struct Frank: Person {
  mv string name = "Frank"
}

const f = Frank()
Console.write(f.greet())
`,
		"trait_default_method",
		"hi",
	);

	batch.test(
		"trait with int field and default",
		`
trait Counter {
  var int count = 0
}

struct MyCounter: Counter {
  var int count = 5
}

const c = MyCounter()
Console.write("\\{c.count}")
`,
		"trait_int_field",
		"5",
	);

	batch.test(
		"struct with multiple traits",
		`
trait Greeter {
  func greet = (self, out string) {
    return "hi"
  }
}

trait Dancer {
  func dance = (self, out string) {
    return "dance"
  }
}

mv struct Frank: Greeter, Dancer {
  func greet = (self, out string) {
    return "hello"
  }
}

const f = Frank()
Console.write("\\{f.greet()} \\{f.dance()}")
`,
		"trait_multiple",
		"hello dance",
	);

	batch.test(
		"trait method using struct fields",
		`
trait Person {
  mv string name
  func greet = (self, out string) {
    return self.name
  }
}

mv struct Frank: Person {
  mv string name = "Frank"
}

const f = Frank()
Console.write(f.greet())
`,
		"trait_method_using_fields",
		"Frank",
	);

	batch.test(
		"trait with int field and method",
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

const c = MyCounter()
Console.write("\\{c.value()}")
`,
		"trait_int_field_method",
		"42",
	);

	batch.test(
		"multiple struct instances from same trait",
		`
trait Person {
  mv string name
}

mv struct Alice: Person {
  mv string name = "Alice"
}

mv struct Bob: Person {
  mv string name = "Bob"
}

const a = Alice()
const b = Bob()
Console.write("\\{a.name} \\{b.name}")
`,
		"trait_multi_instances",
		"Alice Bob",
	);

	batch.test(
		"trait with multiple fields",
		`
trait Person {
  mv string name
  var int age
}

mv struct Frank: Person {
  mv string name = "Frank"
  var int age = 30
}

const f = Frank()
Console.write("\\{f.name} \\{f.age}")
`,
		"trait_multi_fields",
		"Frank 30",
	);

	batch.test(
		"empty trait",
		`
trait Empty {}

struct Foo: Empty {}
`,
		"trait_empty",
		"",
	);
});

batch.test(
	"trait struct in function",
	`
trait Named {
  mv string name
}

mv struct Alice: Named {
  mv string name = "Alice"
}

func get_name = (Alice a, out string) {
  return a.name.copy()
}
Console.write(get_name(Alice()))
`,
	"trait_struct_in_func",
	"Alice",
);

test("trait struct method without self", () => {
	// A trait method must declare `self` — a method with no receiver is
	// static, and a static cannot dispatch through a trait vtable.
	const input = `
trait Person {
  func hello = (out string) {
    return "hello"
  }
}
`;
	const expected = [
		test_error(
			input,
			"trait method 'hello' must declare 'self' — instance methods take a receiver ('func hello = (self, …)')",
			3,
			3,
		),
	];
	const parsed = parse(input);
	expect(parsed.errors).toEqual(expected);
});

test("static method is not an override of a trait method", () => {
	// The receiver is part of the signature: a static (no-self) method does
	// not satisfy a trait's instance-method declaration.
	const input = `
trait Person {
  func hello = (self, out string) {
    return "hello"
  }
}

mv struct Frank: Person {
  func hello = (out string) {
    return "hello from Frank"
  }
}
`;
	const expected = [
		test_error(
			input,
			"Type 'Frank' does not conform to trait 'Person': method 'hello' does not match the trait signature",
			9,
			3,
		),
	];
	const parsed = parse(input);
	expect(parsed.errors).toEqual(expected);
});

batch.test(
	"trait struct field update",
	`
trait Counter {
  var int count
}

struct MyCounter: Counter {
  var int count = 0
}

var c = MyCounter()
c.count = 10
Console.write("\\{c.count}")
`,
	"trait_field_update",
	"10",
);

batch.test(
	"trait with bool field",
	`
trait Status {
  var bool active
}

struct MyStatus: Status {
  var bool active = true
}

const s = MyStatus()
Console.write("\\{s.active}")
`,
	"trait_bool_field",
	"true",
);

batch.test(
	"trait struct with method using fields",
	`
trait Person {
  mv string name
  var int age
}

mv struct Frank: Person {
  mv string name = "Frank"
  var int age = 30
  func describe = (self, out string) {
    return "hello"
  }
}

const f = Frank()
Console.write(f.describe())
`,
	"trait_struct_method_fields",
	"hello",
);

// ERRORS
describe("trait errors", () => {
	test("invalid syntax", () => {
		const input = `
trait Person People {}
`;
		const expected = [test_error(input, "Expected {", 2, 14)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("child trait", () => {
		const input = `
trait Person {
  trait People {}
}
`;
		const expected = [test_error(input, "Trait cannot appear here", 3, 3)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("child assignment", () => {
		const input = `
trait Person {
  var int x
  x = 5
}
`;
		const expected = [test_error(input, "Assignment cannot appear here", 4, 3)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("unknown trait", () => {
		const input = `
mv struct Frank: Person {
}
`;
		const expected = [test_error(input, "Unknown trait: Person", 2, 4)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});

// CONFORMANCE
describe("trait conformance", () => {
	test("missing required (bodyless) method", () => {
		const input = `
trait Drawable {
  func draw = (self)
}

struct Circle: Drawable {
}
`;
		const expected = [
			test_error(
				input,
				"Type 'Circle' does not conform to trait 'Drawable': missing required method 'draw'",
				6,
				1,
			),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("override with wrong parameter type does not conform", () => {
		const input = `
trait Speaker {
  func say = (self, int n)
}

struct Parrot: Speaker {
  func say = (self, string n) {
    return
  }
}
`;
		const expected = [
			test_error(
				input,
				"Type 'Parrot' does not conform to trait 'Speaker': method 'say' does not match the trait signature",
				7,
				3,
			),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("override with wrong return type does not conform", () => {
		const input = `
trait Counter {
  func value = (self, out int)
}

struct C: Counter {
  func value = (self, out string) {
    return ""
  }
}
`;
		const expected = [
			test_error(
				input,
				"Type 'C' does not conform to trait 'Counter': method 'value' does not match the trait signature",
				7,
				3,
			),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("override with wrong parameter count does not conform", () => {
		const input = `
trait Adder {
  func add = (self, int a, int b)
}

struct A: Adder {
  func add = (self, int a) {
    return
  }
}
`;
		const expected = [
			test_error(
				input,
				"Type 'A' does not conform to trait 'Adder': method 'add' does not match the trait signature",
				7,
				3,
			),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("an overload matching the trait signature satisfies conformance", () => {
		const input = `
trait Speaker {
  func say = (self, int n)
}

struct Parrot: Speaker {
  func say = (self, int n) {
    return
  }
  func say = (self, string n) {
    return
  }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("inheriting a default body without overriding is allowed", () => {
		const input = `
trait Greeter {
  func hello = (self, out string) {
    return "hi"
  }
}

struct G: Greeter {
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});
});

describe("trait_collection_retrieve", () => {
	// Trait-typed retrieval from a `HandleBuffer<Trait>`: a trait-typed local
	// whose initializer is a method-call return (e.g. `var Speaker p =
	// pets.at(i)`), not a constructor. The HandleBuffer<Trait> slot already
	// stores a correct vtable-bearing class pointer; the gap was that the
	// trait-typed-local storage path only recognised constructor
	// initializers, so a method-call return fell through and got no usable
	// storage. Now the local holds the returned pointer, dispatches through
	// the trait vtable, and follows the callee's ownership convention:
	// `.at` borrows (not freed — the container owns the element), while a
	// `mv out T` method like `pop` transfers ownership (freed at scope
	// exit).

	describe("Trait-typed retrieval from HandleBuffer<Trait>", () => {
		// p borrows the element from pets, so it must NOT be freed at
		// scope exit — pets owns it and frees it once on its own destroy
		// (no double-free, audit balances). Dispatch routes p.speak()
		// through the Speaker vtable to Dog.speak → "Rex".
		batch.test(
			"retrieve via .at and dispatch (borrow — not freed)",
			`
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
	for i of 0 .. pets.length {
		var Speaker p = pets.at(i)
		Console.write(p.speak())
	}
}
Console.write("\\ndone")
`,
			"cb_trait_retrieve_at",
			"Rexdestroying Rex\ndone",
		);

		// pop() is `mv out T`, so ownership transfers to p. p is freed
		// at scope exit via the trait's Speaker_destroy shim (→
		// Dog_destroy → "destroying Rex"). pets' slot was nulled by
		// move_int, so no double-free.
		batch.test(
			"retrieve via pop (mv out — owned, freed at scope exit)",
			`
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
	var Speaker p = pets.pop()
	Console.write(p.speak())
}
Console.write("\\ndone")
`,
			"cb_trait_retrieve_pop",
			"Rexdestroying Rex\ndone",
		);

		// Both conformers share an identical speak (return self.name); the
		// point is that each retrieval dispatches through the Speaker
		// vtable to the correct concrete type (Dog vs Cat) — verified by
		// the distinct names stuffed in at construction.
		batch.test(
			"heterogeneous retrieval dispatches each concrete type",
			`
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
}
mv struct Cat : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
}

if true {
	var List<Speaker> pets = List<Speaker>()
	pets.push(mv Dog("dog Rex"))
	pets.push(mv Cat("cat Tom"))
	for i of 0 .. pets.length {
		var Speaker p = pets.at(i)
		Console.write(p.speak())
	}
}
Console.write("\\ndone")
`,
			"cb_trait_retrieve_hetero",
			"dog Rexcat Tom\ndone",
		);
	});
});

describe("trait_join_box", () => {
	// `return <join expression>` from a trait-returning function: the join's
	// branches produce a CONCRETE value struct, so the generic join path handed
	// the caller either a C type error (C: struct value assigned to the trait
	// pointer slot) or a pointer into the dying callee frame (aarch64: the
	// branch temp's stack address stored as the "handle" — EXC_BAD_ACCESS on
	// the first dispatched call). Both backends now box the winner at the join
	// point (same malloc + strdup contract as the direct-expression box branch).

	batch.test(
		"switch, if, and match joins box the concrete conformer",
		`
trait Shape {
	func area = (self, out int)
}
struct Square : Shape {
	var int side
	func area = (self, out int) {
		return self.side * self.side
	}
	pub func #init = (ref self, int s) {
		self.side = s
	}
}
func scaled = (int s, out Square) {
	return Square(s * 2)
}
func make_switch = (int k, out Shape) {
	return switch {
		case k == 0 -> Square(2)
		case _ -> Square(3)
	}
}
func make_if = (int k, out Shape) {
	return if k == 0 -> Square(4) else -> Square(5)
}
func make_match = (int k, out Shape) {
	return match k {
		case 0 -> scaled(3)
		case _ -> scaled(4)
	}
}
mv struct Label : Shape {
	mv string text = ""
	func area = (self, out int) {
		return self.text.length
	}
	pub func #init = (ref self) {}
}
func make_label = (int k, out Shape) {
	return switch {
		case k == 0 -> Label()
		case _ -> Label()
	}
}
var Shape a = make_switch(0)
Console.write("\\{a.area()}")
var Shape b = make_switch(1)
Console.write("\\{b.area()}")
var Shape c = make_if(0)
Console.write("\\{c.area()}")
var Shape d = make_if(1)
Console.write("\\{d.area()}")
var Shape e = make_match(0)
Console.write("\\{e.area()}")
var Shape f = make_match(1)
Console.write("\\{f.area()}")
var Shape g = make_label(0)
Console.write("\\{g.area()}")
Console.write("|")
`,
		"trait_join_box",
		"49162536640|",
	);
});

describe("trait_list_annotation", () => {
	// An explicit `List<SomeTrait>` local annotation used to trip "struct fields
	// cannot be trait types" (the annotated-declaration path skipped the
	// HandleBuffer rewrite). Pin the annotated form on both backends.

	describe("explicit trait-typed container annotations", () => {
		batch.test(
			"annotated List<Animal> local pushes, dispatches, and frees",
			`
import System

trait Animal {
	pub func speak = (self, out string)
}

mv struct Dog : Animal {
	pub func speak = (self, out string) {
		return "woof"
	}
}

mv struct Cat : Animal {
	pub func speak = (self, out string) {
		return "meow"
	}
}

pub func main = (Init init) {
	var List<Animal> animals = List<Animal>()
	animals.push(Dog())
	animals.push(Cat())
	var Animal first = animals.at_or_panic(0)
	var Animal second = animals.at_or_panic(1)
	Console.write("\\{first.speak()} \\{second.speak()}\\n")
	Console.write("done\\n")
}
`,
			"trait_list_annotation_local",
			"woof meow\ndone\n",
			{ raw: true },
		);
	});
});

describe("trait_local_destroy", () => {
	// Milestone: trait-typed destroy propagation for LOCAL variables. A local
	// declared with a trait type but concrete storage (e.g. `var Speaker s =
	// Dog("Rex")`) must run the concrete struct's #destroy (and reclaim owned
	// fields) at scope exit. Previously the auto-free pass looked up
	// `dec.type.name` (the trait) in `status.structs`, found nothing, and
	// silently skipped the local — leaking owned heap data and dropping #destroy
	// side effects.

	describe("trait-typed local destroy (scope-exit propagation)", () => {
		// The trait-typed local `s` has concrete `struct Dog` storage. At
		// scope exit, Dog_destroy(&s) must run (printing "destroying Rex")
		// before the frame is popped. Note: s.speak() has no trailing
		// newline, so "destroying" follows immediately after "Rex".
		batch.test(
			"struct #destroy runs when trait-typed local goes out of scope",
			`
trait Speaker { func speak = (self, out string) }

mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
	func #destroy = (ref self) {
		Console.write("destroying " + self.name)
	}
}

if true {
	var Speaker s = Dog("Rex")
	Console.write(s.speak())
}
Console.write("\\ndone")
`,
			"trait_local_destroy",
			"Rexdestroying Rex\ndone",
		);

		// Dog has no user #destroy, but its `string name` field is owned heap
		// data. With audit on, this would leak without destroy propagation
		// through the trait view.
		batch.test(
			"trait-typed local without user #destroy still reclaims owned fields",
			`
trait Speaker { func speak = (self, out string) }

mv struct Dog : Speaker {
	mv string name
	func speak = (self, out string) { return self.name.copy() }
}

if true {
	var Speaker s = Dog("Rex")
	Console.write(s.speak())
}
Console.write("\\ndone")
`,
			"trait_local_auto_destroy",
			"Rex\ndone",
		);

		// Dog owns two string fields. Both must be reclaimed at scope exit
		// (audit on) — the trait view must walk the concrete struct's fields.
		batch.test(
			"trait-typed local of struct with multiple mv fields",
			`
trait Speaker { func speak = (self, out string) }

mv struct Dog : Speaker {
	mv string name
	mv string title
	func speak = (self, out string) { return self.title.copy() }
}

if true {
	var Speaker s = Dog("Rex", "Good")
	Console.write(s.speak())
}
Console.write("\\ndone")
`,
			"trait_local_multi_field",
			"Good\ndone",
		);
	});
});

describe("trait_rvalue_receiver", () => {
	// Calling a trait method directly on a call result used to emit
	// `&<call>()` in C ("cannot take the address of an rvalue"). The receiver
	// is materialized once into a statement-expression temp (C) / dedicated
	// slot (aarch64) and reused for both the vtable lookup and the self
	// argument — so side-effecting receivers (e.g. pop) also evaluate exactly
	// once, and owned receivers are reclaimed.

	describe("trait method calls on rvalue receivers", () => {
		batch.test(
			"dispatch on a call result",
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
	Console.write("\\{rules.at_or_panic(0).name()}\\n")
	Console.write("done\\n")
}
`,
			"trait_rvalue_receiver",
			"text\ndone\n",
			{ raw: true },
		);

		// len=1 proves pop() ran exactly once (twice would leave 0).
		batch.test(
			"args through an rvalue receiver, and single-evaluation of pop",
			`
import System

trait Greeter {
	pub func tag = (self, out string)
	pub func tag_len = (self, out int)
}

mv struct Hello : Greeter {
	pub func tag = (self, out string) {
		return "H"
	}
	pub func tag_len = (self, out int) {
		return 1
	}
}

pub func main = (Init init) {
	var gs = List<Greeter>()
	gs.push(Hello())
	gs.push(Hello())
	Console.write("\\{gs.at_or_panic(0).tag_len()}\\n")
	Console.write("\\{gs.pop().tag()}\\n")
	Console.write("len=\\{gs.length}\\n")
	Console.write("done\\n")
}
`,
			"trait_rvalue_receiver_args",
			"1\nH\nlen=1\ndone\n",
			{ raw: true },
		);
		// A trait method returning owned heap must get the concrete-call
		// treatment (dup + free the original) on every conformer path.
		batch.test(
			"owned string results through trait dispatch do not leak",
			`
import System

trait Greeter {
	pub func greet = (self, string suffix, out string)
}

mv struct Hello : Greeter {
	pub func greet = (self, string suffix, out string) {
		return "hello" + suffix
	}
}

pub func main = (Init init) {
	var gs = List<Greeter>()
	gs.push(Hello())
	var Greeter g = gs.at_or_panic(0)
	Console.write("\\{g.greet("!")}\\n")
	Console.write("done\\n")
}
`,
			"trait_owned_string_result",
			"hello!\ndone\n",
			{ raw: true },
		);
	});
});

describe("tsize_trait_fields", () => {
	// These inspect functions the test programs never call. (Scoped here,
	// not file-wide: the file's batch program is built pruned.)
	beforeAll(() => {
		set_prune_functions_enabled(false);
		set_prune_c_functions_enabled(false);
	});
	afterAll(() => {
		set_prune_functions_enabled(true);
		set_prune_c_functions_enabled(true);
	});

	// Regression (FOLLOWUP, "raw_type_size doesn't ride the shared layout
	// model"): the check-side T_SIZE mirror for raw/unsafe T-generic bodies
	// walked only a struct's OWN fields, so an element carrying a
	// trait-declared field (the trait tail the C typedef and the aarch64
	// `get_struct_size` both emit) substituted a short stride — every slab slot
	// past the first misreads. raw_type_size now delegates to the shared
	// layout model (src/build_common/layout.ts), the same walk the aarch64
	// backend lays out with. TaggedItem: vt(8) + id(8) + trait tag(16) = 32;
	// the old mirror answered 16.

	const trait_lib = get_library(path.resolve(import.meta.dirname, "fixtures/tsize_trait_lib"));

	function compiled_aarch64_fn(element: string): string {
		const input = `import System
pub func main = () {
	var TSizeTraitBox<${element}> b = TSizeTraitBox<${element}>()
	b.alloc_direct(4)
}
`;
		const parsed = parse(input, trait_lib, undefined, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		const label = `TSizeTraitBox_${element}_alloc_direct:`;
		const end = `.return_${label.slice(0, -1)}:`;
		return result.code.slice(result.code.indexOf(label), result.code.indexOf(end));
	}

	test("a trait-field element's stride includes the trait tail", () => {
		const fn = compiled_aarch64_fn("TaggedItem");
		expect(fn).toContain("mov x1, #32");
		expect(fn).not.toContain("mov x1, #16");
		// The pass-through foreign adapter is skipped: calloc is called directly.
		expect(fn).toMatch(/bl (foreign_calloc|_calloc)\b/);
		expect(fn).not.toContain("T_SIZE");
	});

	test("a string element keeps the fat-pair stride", () => {
		const fn = compiled_aarch64_fn("string");
		expect(fn).toContain("mov x1, #16");
		expect(fn).not.toContain("T_SIZE");
	});

	// The fixture file must not drift from what these pins rely on.
	test("fixture declares the shapes the pins compile", () => {
		const source = fs.readFileSync(
			path.resolve(import.meta.dirname, "fixtures/tsize_trait_lib/TSizeTraitBox.nm"),
			"utf8",
		);
		expect(source).toContain("calloc(count, T_SIZE)");
		expect(source).toContain("trait Tagged");
	});
});

describe("control_trait", () => {
	const system = get_library(path.resolve("core"));

	// Phase 6 (GUI.md): Window/Text conform to the `Control` trait. This exercises
	// the trait-dispatch path with the trait's real signatures — `measure`/`intrinsic_size`
	// return a `Size` via `out`, `set_frame` is a `ref self` method, and `measure` takes a
	// `BoxConstraints` struct argument — which is exactly what `Window`/`Text` implement.
	describe("Control trait (Phase 6)", () => {
		test(
			"measure / intrinsic_size / set_frame dispatch through a Control receiver",
			{ timeout: 60000 },
			async () => {
				const input = `
import System
import System::Controls

struct Leaf: Control {
	var int w = 30
	var int h = 12
	func measure = (self, BoxConstraints constraints, out Size) {
		var Size s = Size()
		s.width = self.w
		s.height = self.h
		return s
	}
	func intrinsic_size = (self, out Size) {
		var Size s = Size()
		s.width = self.w
		s.height = self.h
		return s
	}
	func set_frame = (ref self, int x, int y, int width, int height) {
		self.w = width
		self.h = height
	}
}

pub func main = () {
	var Control c = Leaf()
	var Size m = c.measure(BoxConstraints())
	Console.write("\\{m.width} \\{m.height} ")
	var Size i = c.intrinsic_size()
	Console.write("\\{i.width} \\{i.height} ")
	c.set_frame(0, 0, 99, 88)
  var Size m2 = c.measure(BoxConstraints())
  Console.write("\\{m2.width} \\{m2.height}\\n")
}
`;
				const parsed = parse(input, system);
				expect(parsed.errors).toEqual([]);
				await build_and_check_output(input, "control_runtime", "30 12 30 12 99 88", true);
			},
		);

		// A `Container` is now itself a `Control`. Passing one to a `Control`-typed
		// parameter and calling `measure` dispatches through the trait vtable into
		// `Container.measure` (which delegates to the SoA engine). The caller owns
		// the `Container`; the `Control` param is a borrow, so there's no
		// double-free. The result (800×70) is the VStack's fill width and summed
		// child height — proving the SoA engine ran through the vtable.
		//
		// Run with `audit: false` (like the layout_container suite): a single
		// trait-dispatched call on the C backend is leak-free, but the aarch64
		// backend leaks one allocation when a *class* `Control` conformer is
		// dispatched through the vtable. That's a pre-existing aarch64 codegen bug
		// (no class `Control` conformer was dispatched via trait on aarch64 before,
		// so it was latent), surfaced by making `Container` a class — not caused by
		// the library change, and the app is unaffected (it calls `grid.layout`
		// directly, never through the trait). Tracked as a compiler follow-up.
		{
			const input = `
import System
import System::Controls

func measured = (Control c, out string) {
	var BoxConstraints bc = BoxConstraints()
	bc.max_width = 800
	bc.max_height = 600
	var Size s = c.measure(bc)
	return "\\{s.width}x\\{s.height}"
}

pub func main = () {
	var Container v = VStack(0)
	v.add(0, 0, 30, 1)
	v.add(0, 0, 40, 1)
	Console.write(measured(v) + "\\n")
}
`;
			batch.test(
				"Container dispatches measure through a Control receiver",
				input,
				"container_control_runtime",
				"800x70",
				// Alone: Controls' classes need the GUI System object (an ObjC build).
				{ raw: true, timeout: 60000, alone: true },
			);
			test("Container dispatches measure through a Control receiver (checks)", () => {
				const parsed = parse(input, system);
				expect(parsed.errors).toEqual([]);
			});
		}
		// Trait vtable slots are keyed by trait name, not link order: linking
		// StableList (StableIndexable, SlotStorable, …) shifted `Control`'s
		// slot in this program but not in the prebuilt GUI System object that
		// built the Container's vtable, so the dispatch called a null slot.
		batch.test(
			"Control dispatch agrees with the System object when more traits link",
			`
import System
import System::Controls

func measured = (Control c, out string) {
	var BoxConstraints bc = BoxConstraints()
	bc.max_width = 800
	bc.max_height = 600
	var Size s = c.measure(bc)
	return "\\{s.width}x\\{s.height}"
}

pub func main = () {
	var items = StableList<int>()
	items.push(5)
	var Container v = VStack(0)
	v.add(0, 0, 30, 1)
	Console.write(measured(v) + " \\{items.length}\\n")
}
`,
			"control_slot_by_name",
			"800x30 1",
			// Alone: Controls' classes need the GUI System object (an ObjC build).
			{ raw: true, timeout: 60000, alone: true },
		);
	});
});

describe("c_trait_forward_declaration", () => {
	// These inspect functions the test programs never call. (Scoped here,
	// not file-wide: the file's batch program is built pruned.)
	beforeAll(() => {
		set_prune_functions_enabled(false);
		set_prune_c_functions_enabled(false);
	});
	afterAll(() => {
		set_prune_functions_enabled(true);
		set_prune_c_functions_enabled(true);
	});

	const parse_raw = parse_raw__c_trait_forward_declaration;
	// A trait declared inside a switch/match case body lives under the case list
	// (plain `{ condition, branch }` wrapper objects). It must still be gathered
	// and built like any other trait — its opaque-struct forward declaration
	// (`struct Speaker;`) lands in the C headers and the emitted C compiles.

	test("a trait declared inside a switch case still gets a C forward declaration", () => {
		const parsed = parse_raw(`
pub func main = () {
	switch {
		case true {
			trait Speaker { func speak = (self, out string) }
		}
	}
}
`);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.headers).toContain("struct Speaker;");
	});

	test("a trait declared inside a match case still gets a C forward declaration", () => {
		const parsed = parse_raw(`
pub func main = () {
	const x = 1
	match x {
		case 1 {
			trait Speaker { func speak = (self, out string) }
		}
		case _ {}
	}
}
`);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c" });
		expect(result.headers).toContain("struct Speaker;");
	});
});
