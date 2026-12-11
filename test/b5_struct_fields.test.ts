import { describe, expect, test } from "vite-plus/test";

import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import { parse_program } from "./parse_with_imports";
import test_error from "./test_error";

// STRUCT_PLAN_3 Phase B tranche 4 — B5 field-restriction collapse. A bare
// `struct` claiming Copyable is verified: a class-typed field (like a
// declared-`mv` or Box field) owns heap state, so the verifier error
// names the fix. A `mv struct` is the contract — its class-typed fields
// are OWNED SLOTS (transfer-on-store; ownership follows the field's type, so
// `var` is the spelling, not `mv`).

describe("B5: mv struct class fields", () => {
	test("construct, read, and scope-exit destroy (runtime, both backends)", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "b5_class_field_basic", "Rex\ndone\n");
	});

	// Landed with the B1 backend cutover: the ctor strdups string params on
	// both backends and the displaced-store reclaim frees the instance.
	test("field store reclaims the displaced instance", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "b5_class_field_store", "Fido\ndone\n");
	});

	test("mv binding transfers the field (donor not destroyed)", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "b5_class_field_move", "Rex\ndone\n");
	});

	test("nullable class field", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "b5_class_field_nullable", "Rex\nFido\ndone\n");
	});

	test("class field with a user #destroy runs it", async () => {
		const input = `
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
`;
		await build_and_check_output(
			input,
			"b5_class_field_user_destroy",
			"alive\ndestroyed a dog\ndone\n",
		);
	});

	test("a method on the mv struct mutates the class field", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "b5_class_field_method", "Fido\ndone\n");
	});

	test("nested mv structs with class fields", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "b5_class_field_nested", "Rex\ndone\n");
	});

	test("List push(mv)/pop of mv structs with class fields", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "b5_class_field_list", "Rex\ndone\n");
	});

	test("return a mv struct with a class field", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "b5_class_field_return", "Rex\ndone\n");
	});

	test("mv param of a mv struct with a class field", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "b5_class_field_move_param", "Rex\nmoved\ndone\n");
	});

	test("a METHOD taking a mv struct param reclaims it (runtime, both backends)", async () => {
		// The method path registered the mv param's save slot but never
		// seeded its heap-string records (and missed the string-only owning
		// gate), so the free-function shape reclaimed the param's fields
		// while the method shape leaked them on aarch64. Audit on: the
		// callee's teardown releases the param's string exactly once on both
		// backends.
		const input = `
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
`;
		await build_and_check_output(input, "b5_method_move_param", "406", true);
	});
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

	test("trait-typed fields are not supported yet (fix named)", () => {
		const input = `
trait Speaker {
	func say = (self, out string)
}
mv struct Holder {
	mv Speaker s
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"a trait-typed field is not supported yet — declare 's' with the concrete type that conforms to 'Speaker', or `Box<Concrete>`",
				6,
				2,
			),
		]);
	});

	// `Box<Trait>` is the same pending lowering: it used to be accepted and
	// then miscompiled (undefined `_param_0` in the owner's init on aarch64,
	// an incomplete struct in C).
	test("Box<Trait> fields are not supported yet either", () => {
		const input = `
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
		const parsed = parse(input);
		expect(parsed.errors).toEqual([
			test_error(
				input,
				"a trait-typed field is not supported yet — declare 't' with the concrete type that conforms to 'Speaker', or `Box<Concrete>`",
				12,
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

	test("mv-typed fields take the `var` spelling (B5: no mv field form)", () => {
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
