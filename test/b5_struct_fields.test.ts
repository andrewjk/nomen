import { describe, expect, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";
import test_error from "./test_error";

const batch = output_batch("b5_struct_fields");

// STRUCT_PLAN_3 Phase B tranche 4 — B5 field-restriction collapse. A bare
// `struct` claiming Copyable is verified: a class-typed field (like a
// declared-`mv` or Box field) owns heap state, so the verifier error
// names the fix. A `mv struct` is the contract — its class-typed fields
// are OWNED SLOTS (transfer-on-store; ownership follows the field's type, so
// `var` is the spelling, not `mv`).

describe("B5: mv struct class fields", () => {
	batch.test(
		"construct, read, and scope-exit destroy (runtime, both backends)",
		`
mv struct Dog {
	mv string name
}
mv struct Holder {
	mv Dog d
}
func probe = () {
	var Holder h = Holder(Dog("Rex"))
	Console.write_line(h.d.name)
}
probe()
Console.write_line("done")
`,
		"b5_class_field_basic",
		"Rex\ndone\n",
	);

	// Landed with the B1 backend cutover: the ctor strdups string params on
	// both backends and the displaced-store reclaim frees the instance.
	batch.test(
		"field store reclaims the displaced instance",
		`
mv struct Dog {
	mv string name
}
mv struct Holder {
	mv Dog d
}
func probe = () {
	var Holder h = Holder(Dog("Rex"))
	h.d = Dog("Fido")
	Console.write_line(h.d.name)
}
probe()
Console.write_line("done")
`,
		"b5_class_field_store",
		"Fido\ndone\n",
	);

	batch.test(
		"mv binding transfers the field (donor not destroyed)",
		`
mv struct Dog {
	mv string name
}
mv struct Holder {
	mv Dog d
}
func probe = () {
	var Holder h = Holder(Dog("Rex"))
	mv Holder h2 = h
	Console.write_line(h2.d.name)
}
probe()
Console.write_line("done")
`,
		"b5_class_field_move",
		"Rex\ndone\n",
	);

	batch.test(
		"nullable class field",
		`
mv struct Dog {
	mv string name
}
mv struct Holder {
	mv Dog? d
}
func probe = () {
	var Holder h = Holder(Dog("Rex"))
	Console.write_line(h.d.name)
	h.d = Dog("Fido")
	Console.write_line(h.d.name)
}
probe()
Console.write_line("done")
`,
		"b5_class_field_nullable",
		"Rex\nFido\ndone\n",
	);

	batch.test(
		"class field with a user #destroy runs it",
		`
mv struct Dog {
	mv string name
	func #destroy = (ref self) {
		Console.write_line("destroyed a dog")
	}
}
mv struct Holder {
	mv Dog d
}
func probe = () {
	var Holder h = Holder(Dog("Rex"))
	Console.write_line("alive")
}
probe()
Console.write_line("done")
`,
		"b5_class_field_user_destroy",
		"alive\ndestroyed a dog\ndone\n",
	);

	batch.test(
		"a method on the mv struct mutates the class field",
		`
mv struct Dog {
	mv string name
}
mv struct Holder {
	mv Dog d
	func rename = (ref self, string n) {
		self.d.name = n.copy()
	}
}
func probe = () {
	var Holder h = Holder(Dog("Rex"))
	h.rename("Fido")
	Console.write_line(h.d.name)
}
probe()
Console.write_line("done")
`,
		"b5_class_field_method",
		"Fido\ndone\n",
	);

	batch.test(
		"nested mv structs with class fields",
		`
mv struct Dog {
	mv string name
}
mv struct Inner {
	mv Dog d
}
mv struct Outer {
	mv Inner inner
}
func probe = () {
	var Outer o = Outer(Inner(Dog("Rex")))
	Console.write_line(o.inner.d.name)
}
probe()
Console.write_line("done")
`,
		"b5_class_field_nested",
		"Rex\ndone\n",
	);

	batch.test(
		"List push(mv)/pop of mv structs with class fields",
		`
mv struct Dog {
	mv string name
}
mv struct Holder {
	mv Dog d
}
func probe = () {
	var List<Holder> ls = List<Holder>()
	var Holder h = Holder(Dog("Rex"))
	ls.push(mv h)
	var Holder h2 = ls.pop()
	Console.write_line(h2.d.name)
}
probe()
Console.write_line("done")
`,
		"b5_class_field_list",
		"Rex\ndone\n",
	);

	batch.test(
		"return a mv struct with a class field",
		`
mv struct Dog {
	mv string name
}
mv struct Holder {
	mv Dog d
}
func make = (string n, out Holder) {
	return Holder(Dog(n.copy()))
}
func probe = () {
	var Holder h = make("Rex")
	Console.write_line(h.d.name)
}
probe()
Console.write_line("done")
`,
		"b5_class_field_return",
		"Rex\ndone\n",
	);

	batch.test(
		"mv param of a mv struct with a class field",
		`
mv struct Dog {
	mv string name
}
mv struct Holder {
	mv Dog d
}
func use = (mv Holder h) {
	Console.write_line(h.d.name)
}
func probe = () {
	var Holder h = Holder(Dog("Rex"))
	use(mv h)
	Console.write_line("moved")
}
probe()
Console.write_line("done")
`,
		"b5_class_field_move_param",
		"Rex\nmoved\ndone\n",
	);

	// The method path registered the mv param's save slot but never
	// seeded its heap-string records (and missed the string-only owning
	// gate), so the free-function shape reclaimed the param's fields
	// while the method shape leaked them on aarch64. Audit on: the
	// callee's teardown releases the param's string exactly once on both
	// backends.
	batch.test(
		"a METHOD taking a mv struct param reclaims it (runtime, both backends)",
		`
import System

mv struct Rec {
	mv name = ""
	var n = 0
}

mv struct Util {
	var tag = 0
	func eat = (ref self, mv Rec r, out int) {
		return r.n + self.tag
	}
}

pub func main = (Init init) {
	var u = Util()
	u.tag = 100
	var acc = 0
	var int i = 0
	while i < 4 {
		var src = Rec()
		src.name = "r\\{i}"
		src.n = i
		acc = acc + u.eat(mv src)
		i += 1
	}
	Console.write("\\{acc}")
}
`,
		"b5_method_move_param",
		"406",
		{ raw: true },
	);
});

describe("B5: verifier errors", () => {
	test("bare struct + class field is the Copyable verifier error", () => {
		const input = `
mv struct Dog {
	var int age
}
struct Holder {
	mv Dog d
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"'Holder' cannot be copyable — field 'd' owns heap memory --> mark the struct `mv struct Holder`, or remove the field",
				6,
				2,
			),
		]);
	});

	// A trait-typed field is a boxed handle (the trait local/parameter shape);
	// the runtime behaviour is pinned in trait_fields.test.ts.
	test("trait-typed fields on an mv struct are accepted", () => {
		const input = `
trait Speaker {
	func say = (self, out string)
}
mv struct Holder {
	mv Speaker s
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("mv out of a trait field requires a swap", () => {
		const input = `
trait Speaker {
	func say = (self, out string)
}
struct Cat: Speaker {
	var n = 1
	func say = (self, out string) {
		return "meow"
	}
}
mv struct Holder {
	mv Speaker s
}
var h = Holder(Cat())
var Speaker taken = mv h.s
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(input, "mv out of a field requires a swap to revalidate it", 15, 24),
		]);
	});

	// A trait field already IS the pointer-shaped owner, so `Box<Trait>`
	// (a box around that box) names the plain spelling instead.
	test("Box<Trait> fields name the trait-field spelling", () => {
		const input = `
import System

trait Speaker {
	func say = (self, out string)
}
struct Dog: Speaker {
	var n = 1
	func say = (self, out string) {
		return "woof"
	}
}
mv struct Holder {
	mv Box<Speaker> t
}
`;
		const parsed = parse_program(input);
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"a trait-typed field is already a boxed handle — declare 't' as `mv Speaker t` instead of `Box<Speaker>`",
				14,
				2,
			),
		]);
	});

	test("Box<Trait> construction says the same", () => {
		const input = `
import System

trait Speaker {
	func say = (self, out string)
}
mv struct Dog: Speaker {
	mv name = ""
	func say = (self, out string) {
		return "woof"
	}
}
var d = Dog()
const b = Box<Speaker>(mv d)
`;
		const parsed = parse_program(input);
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"`Box<Speaker>` is not supported yet — box the concrete type that conforms to 'Speaker' (`Box<Concrete>`)",
				14,
				11,
			),
		]);
	});

	test("mv struct + class field declared `var` is accepted (no `mv` spelling)", () => {
		const input = `
mv struct Dog {
	var int age
}
mv struct Holder {
	mv Dog d
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});
});
