import { expect, describe, test } from "vite-plus/test";

import build from "../src/build";
import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw } from "./parse_with_imports";
import test_error from "./test_error";

describe("trait_generic", () => {
	const batch = output_batch("trait_generic");

	// Generic trait conformance: `trait Foo<T>` + `struct C: Foo<ConcreteType>`.
	// Exercises the parser (TraitNode.type_params, struct conformance with
	// `<Args>`), the checker (type-param scoping on the trait, arity validation),
	// and both backends. Vtable dispatch is keyed by trait name, so type args do
	// not change the vtable layout — a generic trait dispatches exactly like its
	// non-generic counterpart.

	describe("generic trait conformance", () => {
		batch.test(
			"marker generic trait conforms and round-trips through trait type",
			`
trait Greetable<T> {
}

mv struct Users: Greetable<User> {
	func speak = (out string) {
		return "ok"
	}
}

mv struct User {
	mv string name = ""
}

func label = (Greetable v, out string) {
	return "view"
}

Console.write("\\{label(Users())}")
`,
			"generic_trait_marker",
			"view",
		);

		batch.test(
			"generic trait abstract method dispatches through trait type",
			`
trait Greetable<T> {
	func code = (self, out int)
}

mv struct Users: Greetable<User> {
	func code = (self, out int) {
		return 7
	}
}

mv struct User {
	mv string name = ""
}

func describe = (Greetable v, out int) {
	return v.code()
}

Console.write("\\{describe(Users())}")
`,
			"generic_trait_dispatch",
			"7",
		);

		batch.test(
			"generic trait with several type params",
			`
trait Mapper<K, V> {
	func key = (self, out int)
}

mv struct M: Mapper<User, int> {
	func key = (self, out int) {
		return 42
	}
}

mv struct User {
	mv string name = ""
}

func key_of = (Mapper m, out int) {
	return m.key()
}

Console.write("\\{key_of(M())}")
`,
			"generic_trait_multi_param",
			"42",
		);

		// Two classes conform to the generic Greetable<T> with DIFFERENT type
		// args (Bone vs Mouse); both slot into a List<Greetable> and dispatch
		// destroy through the trait vtable. Mirrors cb_trait_multi but with a
		// parameterised trait, proving type args don't affect vtable dispatch.
		batch.test(
			"heterogeneous HandleBuffer<Greetable> dispatches generic-trait conformers",
			`
trait Greetable<T> {
	func code = (self, out int)
}

mv struct Dog: Greetable<Bone> {
	func code = (self, out int) { return 1 }
	func #destroy = (ref self) {
		Console.write("dog")
	}
}

mv struct Cat: Greetable<Mouse> {
	func code = (self, out int) { return 2 }
	func #destroy = (ref self) {
		Console.write("cat")
	}
}

struct Bone {}
struct Mouse {}

if true {
	var List<Greetable> list = List<Greetable>()
	list.push(mv Dog())
	list.push(mv Cat())
}
Console.write(" done")
`,
			"generic_trait_collection",
			"dogcat done",
		);
	});

	describe("generic trait default-method bodies that reference T", () => {
		// A generic trait's default-method body references its type params (e.g.
		// `trait Box<T> { var T item; func get = (self, out T) { return self.item } }`),
		// so the default can't be emitted once at the trait level — `T` is
		// unresolved. Instead each conformer gets a synthesized, monomorphized
		// override (the body cloned with T→concrete, `self` retyped to the struct),
		// and the existing struct-method + vtable machinery emits it. This is the
		// (b) follow-on from the trait-system gap list.

		// The motivating example: the conformer redeclares the field with the
		// concrete type but supplies NO override — the trait's `get` default
		// body is synthesized onto the struct with T→int.
		batch.test(
			"trait Box<T> default getter inherited unmodified by a conformer",
			`
trait Box<T> {
	var T item
	func get = (self, out T) {
		return self.item
	}
}

struct IntBox: Box<int> {
	var int item = 0
}

func go = (out int) {
	var IntBox b = IntBox()
	b.item = 99
	return b.get()
}

Console.write("\\{go()}")
`,
			"generic_trait_default_get",
			"99",
		);

		batch.test(
			"default body with string T",
			`
trait Box<T> {
	var T item
	func get = (self, out T) {
		return self.item
	}
}

mv struct StrBox: Box<string> {
	mv string item = ""
}

func go = (out string) {
	var StrBox b = StrBox()
	b.item = "hi"
	return b.get()
}

Console.write(go())
`,
			"generic_trait_default_string",
			"hi",
		);

		// The doc noted this case depends on the generic-struct-storage fix
		// (now landed): `box.item.field` must return correct values.
		batch.test(
			"default body with struct-typed T (exercises generic-struct field access)",
			`
struct Point {
	var int x
	var int y
}

trait Box<T> {
	var T item
	func get = (self, out T) {
		return self.item
	}
}

struct PtBox: Box<Point> {
	var Point item = Point(0, 0)
}

func go = (out int) {
	var PtBox b = PtBox()
	b.item = Point(31, 42)
	return b.get().x
}

Console.write("\\{go()}")
`,
			"generic_trait_default_struct",
			"31",
		);

		batch.test(
			"two conformers with different type args each synthesize their own override",
			`
trait Box<T> {
	var T item
	func get = (self, out T) {
		return self.item
	}
}

struct IB: Box<int> {
	var int item = 0
}

mv struct SB: Box<string> {
	mv string item = ""
}

func go = (out int) {
	var IB a = IB()
	a.item = 7
	var SB b = SB()
	b.item = "ignored"
	return a.get()
}

Console.write("\\{go()}")
`,
			"generic_trait_default_two_conformers",
			"7",
		);

		// Calling the default through a trait-typed class local must route
		// through the vtable and land on the per-conformer synthesized body.
		batch.test(
			"default method dispatched through a trait-typed receiver (vtable)",
			`
trait Box<T> {
	var T item
	func get = (self, out T) {
		return self.item
	}
}

mv struct IB: Box<int> {
	var int item = 0
}

func fetch = (Box v, out int) {
	return v.get()
}

func go = (out int) {
	var IB b = IB()
	b.item = 55
	return fetch(b)
}

Console.write("\\{go()}")
`,
			"generic_trait_default_dispatch",
			"55",
		);

		// `replace` consumes a T arg and stores it — exercises param-type
		// substitution in the synthesized signature.
		batch.test(
			"default method taking a T-typed parameter (not just returning T)",
			`
trait Box<T> {
	var T item
	func replace = (ref self, T value) {
		self.item = value
		return
	}
	func get = (self, out T) {
		return self.item
	}
}

struct IB: Box<int> {
	var int item = 0
}

func go = (out int) {
	var IB b = IB()
	b.replace(123)
	return b.get()
}

Console.write("\\{go()}")
`,
			"generic_trait_default_param",
			"123",
		);

		// The synthesizer must skip a default when the struct already provides
		// a same-named method (regression for the abstract+override path).
		batch.test(
			"conformer's own override still takes precedence over the trait default",
			`
trait Box<T> {
	var T item
	func get = (self, out T) {
		return self.item
	}
}

struct IB: Box<int> {
	var int item = 0
	func get = (self, out int) {
		return self.item + 1
	}
}

func go = (out int) {
	var IB b = IB()
	b.item = 40
	return b.get()
}

Console.write("\\{go()}")
`,
			"generic_trait_default_override",
			"41",
		);
	});

	describe("nested type arguments (the `>>` tokenizer edge case)", () => {
		// `Greetable<Wrap<int>>` lexes as `Greetable < Wrap < int >>` because the
		// tokenizer greedily matches `>>` (the bitwise-shift operator). The parser
		// must split it back into two closing angles at the generic-close sites.
		batch.test(
			"nested type args in trait conformance: Greetable<Wrap<int>>",
			`
trait Greetable<T> {
	func code = (self, out int)
}

struct Wrap {
	var int inner = 0
}

mv struct W: Greetable<Wrap<int>> {
	func code = (self, out int) {
		return 9
	}
}

func code_of = (Greetable v, out int) {
	return v.code()
}

Console.write("\\{code_of(W())}")
`,
			"generic_trait_nested_args",
			"9",
		);

		// The tokenizer emits `>>` for the two abutting closes; the parser
		// must split it on both the type annotation and the constructor
		// literal. Nested generic instantiation (Box<Box<int>>) is now
		// SUPPORTED (the inner mono is materialized and the substitution
		// carries the flattened name) — the clean compile proves the split
		// worked: an unsplit `>>` would surface as a parse error.
		batch.test(
			"nested type args split `>>` in a value/type context (parse-level)",
			`
struct Box<T> {
	pub var T value
}
var Box<int> inner = Box<int>(7)
var Box<Box<int>> outer = Box<Box<int>>(inner)
Console.write("\\{outer.value.value}")
`,
			"nested_box_box_int",
			"7",
		);

		// `>>>` lexes as `>>` + `>`; three successive close-angle peels must
		// drain both tokens.
		batch.test(
			"triple-nested type args: Tree<Node<Node<int>>>",
			`
trait Greetable<T> {
	func code = (self, out int)
}

struct A {}
struct B {}
struct C {}

mv struct Triple: Greetable<List<List<int>>> {
	func code = (self, out int) {
		return 3
	}
}

func code_of = (Greetable v, out int) {
	return v.code()
}

Console.write("\\{code_of(Triple())}")
`,
			"generic_trait_triple_nested",
			"3",
		);

		// `Buffer<int>` closes with a single `>`, then `>> 1` is a real shift.
		batch.test(
			"genuine shift operator still works after a generic close",
			`
var int v = 8
var int shifted = v >> 1
Console.write("\\{shifted}")
`,
			"shift_after_generic",
			"4",
		);
	});

	describe("generic trait conformance errors", () => {
		test("missing type arguments on a generic trait conformance", () => {
			const input = `
trait Greetable<T> {
}

mv struct Users: Greetable {
}
`;
			const expected = [
				test_error(input, "Trait 'Greetable' expects 1 type argument(s) <T>, got none", 5, 4),
			];
			const parsed = parse(input);
			expect(parsed.errors).toEqual(expected);
		});

		test("too many type arguments on a generic trait conformance", () => {
			const input = `
trait Greetable<T> {
}

mv struct Users: Greetable<User, int> {
}

mv struct User {
	mv string name = ""
}
`;
			const expected = [
				test_error(input, "Trait 'Greetable' expects 1 type argument(s), got 2", 5, 4),
			];
			const parsed = parse(input);
			expect(parsed.errors).toEqual(expected);
		});

		test("type arguments on a non-generic trait conformance", () => {
			const input = `
trait Speaker {
}

mv struct Dog: Speaker<int> {
}
`;
			const expected = [
				test_error(input, "Trait 'Speaker' expects 0 type argument(s), got 1", 5, 4),
			];
			const parsed = parse(input);
			expect(parsed.errors).toEqual(expected);
		});

		test("missing required method on a generic trait", () => {
			const input = `
trait Greetable<T> {
	func code = (self, out T)
}

mv struct G: Greetable<int> {
}
`;
			const expected = [
				test_error(
					input,
					"Type 'G' does not conform to trait 'Greetable': missing required method 'code'",
					6,
					4,
				),
			];
			const parsed = parse(input);
			expect(parsed.errors).toEqual(expected);
		});

		test("override that ignores the substituted type arg does not conform", () => {
			// `trait Box<T> { func get = (self, out T) }` conformed by `Box<int>`
			// must implement `get` returning int, not string.
			const input = `
trait Box<T> {
	func get = (self, out T)
}

struct B: Box<int> {
	func get = (self, out string) {
		return ""
	}
}
`;
			const expected = [
				test_error(
					input,
					"Type 'B' does not conform to trait 'Box': method 'get' does not match the trait signature",
					7,
					2,
				),
			];
			const parsed = parse(input);
			expect(parsed.errors).toEqual(expected);
		});

		test("override matching the substituted type arg conforms", () => {
			const input = `
trait Box<T> {
	func get = (self, out T)
}

struct B: Box<int> {
	func get = (self, out int) {
		return 0
	}
}
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([]);
		});
	});
});

describe("trait_inline_method", () => {
	const batch = output_batch("trait_inline_method");

	// An `inline func` method on a trait-conforming struct must emit a
	// standalone body: the struct's vtable is generated unconditionally and
	// references every method label, so a skipped inline method left a dangling
	// symbol and the program failed to link (aarch64 — the C backend always
	// emitted every method). With the body emitted, vtable dispatch works, and a
	// DEVIRTUALIZED call (a trait-typed local whose conformer is provably known
	// — PERF_PLAN item 11) splices the body at the call site: no call, no
	// vtable walk.

	const PRELUDE = `
trait Shape {
	func area = (self, out int)
}

mv struct Tile: Shape {
	var int side
	pub inline func area = (self, out int) {
		return self.side * self.side
	}
}

mv struct Rect: Shape {
	var int w
	var int h
	pub inline func area = (self, out int) {
		return self.w * self.h
	}
}
`;

	function build_aarch64(input: string): string {
		const parsed = parse_raw(`import System\n${input}`, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		return result.code ?? "";
	}

	describe("inline trait-conforming methods", () => {
		test("links and dispatches through the vtable (aarch64)", () => {
			const code = build_aarch64(
				PRELUDE +
					`
pub func main = (Init init) {
	var Shape t = Tile(7)
	if init.argc > 99 {
		t = Rect(2, 3)
	}
	Console.write("\\{t.area()}")
}`,
			);
			// The standalone bodies exist (the vtables reference them) and the
			// reassignment across conformers keeps one vtable-dispatched site.
			expect(code).toMatch(/Tile_area:/);
			expect(code).toMatch(/Rect_area:/);
			expect(code).toContain("blr x10");
		});

		test("devirtualized call splices the inline body — no call, no vtable walk", () => {
			const code = build_aarch64(
				PRELUDE +
					`
pub func main = (Init init) {
	var Shape t = Tile(7)
	Console.write("\\{t.area()}")
}`,
			);
			// The known-conformer site takes the splice: no bl to the method and
			// no indirect dispatch — the body's multiply is inline in main.
			expect(code).not.toContain("bl Tile_area");
			expect(code).not.toContain("blr x10");
			expect(code.slice(code.indexOf("\n_main:"))).toMatch(/mul\s+x\d+, (x\d+), \1\n/);
		});

		batch.test(
			"runtime: devirtualized and vtable-dispatched inline calls agree",
			PRELUDE +
				`
var Shape t = Tile(7)
var Shape u = Tile(9)
Console.write("\\{t.area()} \\{u.area()}")
var Shape r = Rect(2, 5)
Console.write("\\{r.area()}")
var Shape p = Tile(3)
p = Rect(3, 4)
Console.write("\\{p.area()}")`,
			"trait_inline_runtime",
			"49 811012",
		);

		batch.test(
			"runtime: inline method through a trait param dispatches",
			PRELUDE +
				`
func report = (Shape s, out int) {
	return s.area()
}
Console.write("\\{report(Tile(6))} \\{report(Rect(2, 3))}")`,
			"trait_inline_param",
			"36 6",
		);
	});
});

describe("trait_two_tier", () => {
	const batch = output_batch("trait_two_tier");

	const PRELUDE = `
trait Rule {
	func test = (self, string line, out bool)
}
struct HeadingV : Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '#'
	}
}
struct QuoteV : Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '>'
	}
}
mv struct HeadingC : Rule {
	pub func test = (self, string line, out bool) {
		return line.at_or(0, ' ') == '#'
	}
}
`;

	function expect_error(source: string, fragment: string) {
		const parsed = parse_with_imports(source);
		expect(parsed.errors.some((e) => e.message.includes(fragment))).toBe(true);
	}

	describe("boxed trait conformers — accepted (STRUCT_PLAN_3 B4)", () => {
		batch.test(
			"trait local initialized from a value-struct conformer runs",
			PRELUDE +
				`
func test = () {
	var Rule r = HeadingV()
	if r.test("# h") {
		Console.write_line("heading")
	} else {
		Console.write_line("other")
	}
}
test()
`,
			"two_tier_local_init",
			"heading",
		);

		batch.test(
			"same-conformer reassignment stays legal",
			PRELUDE +
				`
func test = () {
	var Rule r = HeadingV()
	r = HeadingV()
	if r.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
			"two_tier_same_conformer",
			"heading",
		);

		batch.test(
			"cross-conformer reassignment re-boxes",
			PRELUDE +
				`
func test = () {
	var Rule r = HeadingV()
	if r.test("# h") {
		Console.write_line("heading")
	}
	r = QuoteV()
	if r.test("> q") {
		Console.write_line("quote")
	}
}
test()
`,
			"b4_cross_conformer",
			"heading\nquote",
		);

		batch.test(
			"reassignment from an unknown-conformer value stores the handle",
			PRELUDE +
				`
func pick = (out Rule) {
	return HeadingC()
}
func test = () {
	var Rule r = HeadingV()
	r = pick()
	if r.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
			"b4_unknown_conformer",
			"heading",
		);

		batch.test(
			"a class instance stores into a formerly value-struct slot",
			PRELUDE +
				`
func test = () {
	var Rule r = HeadingV()
	r = HeadingC()
	if r.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
			"b4_class_into_box_slot",
			"heading",
		);

		batch.test(
			"a value-struct conformer crosses a call boundary as a bare parameter",
			PRELUDE +
				`
func try_rule = (Rule rule, string line, out bool) => rule.test(line)
func test = () {
	var Rule r = HeadingV()
	const bool b = try_rule(r, "# h")
	if b {
		Console.write_line("heading")
	}
	const bool c = try_rule(HeadingV(), "# h")
	if c {
		Console.write_line("direct")
	}
}
test()
`,
			"b4_bare_param",
			"heading\ndirect",
		);

		batch.test(
			"a moved value-struct local boxes into a trait-typed List",
			PRELUDE +
				`
func test = () {
	var List<Rule> rules = List<Rule>()
	var HeadingV h = HeadingV()
	rules.push(mv h)
	rules.push(QuoteV())
	var int i = 0
	while i < rules.length {
		if rules.at(i).test("# h") {
			Console.write_line("heading")
		}
		if rules.at(i).test("> q") {
			Console.write_line("quote")
		}
		i = i + 1
	}
}
test()
`,
			"b4_list_push",
			"heading\nquote",
		);

		batch.test(
			"a moved value-struct local boxes into a `mv Trait` parameter",
			PRELUDE +
				`
func take = (mv Rule rule) {
	if rule.test("# h") {
		Console.write_line("heading")
	}
}
func test = () {
	var HeadingV h = HeadingV()
	take(mv h)
}
test()
`,
			"b4_move_param",
			"heading",
		);

		batch.test(
			"a value-struct conformer returned from a trait-typed function boxes",
			PRELUDE +
				`
func pick = (out Rule) {
	return HeadingV()
}
func test = () {
	var Rule r = pick()
	if r.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
			"b4_trait_return",
			"heading",
		);
	});

	describe("boxed trait conformers — ownership rules (B4/T2)", () => {
		test("boxing a bare local is an implicit mv — the donor is invalid after", () => {
			expect_error(
				PRELUDE +
					`
func test = () {
	var HeadingV h = HeadingV()
	var Rule r = h
	if h.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
				"used after mv",
			);
		});

		test("boxing a field read is rejected — the box would share its owned state", () => {
			expect_error(
				PRELUDE +
					`
struct Holder {
	var HeadingV rule
}
func test = () {
	var Holder h = Holder(HeadingV())
	var Rule r = h.rule
}
test()
`,
				"boxing owns its instance",
			);
		});

		test("a trait handle cannot be copied — spell the mv", () => {
			expect_error(
				PRELUDE +
					`
func test = () {
	var Rule a = HeadingV()
	var Rule b = a
}
test()
`,
				"cannot copy a trait handle",
			);
		});

		test("a moved handle is invalid in the donor afterwards", () => {
			expect_error(
				PRELUDE +
					`
func test = () {
	var Rule a = HeadingV()
	var Rule b = mv a
	if a.test("# h") {
		Console.write_line("heading")
	}
}
test()
`,
				"used after mv",
			);
		});

		test("a value-struct field cannot box into a `mv Trait` parameter", () => {
			expect_error(
				PRELUDE +
					`
struct Holder {
	var HeadingV rule
}
func take = (mv Rule rule) { }
func test = () {
	var Holder h = Holder(HeadingV())
	take(mv h.rule)
}
test()
`,
				"boxing owns its instance",
			);
		});
	});

	describe("string-field conformers box without leaking", () => {
		const STR_PRELUDE = `
trait Speaker {
	func speak = (self, out string)
}
mv struct Named : Speaker {
	pub mv string name
	pub func speak = (self, out string) {
		return "spoke"
	}
}
`;

		batch.test(
			"trait local declaration (the box owns the transferred string)",
			STR_PRELUDE +
				`
func test = () {
	var Named n = Named("hi")
	var Speaker s = mv n
	if s.speak() == "spoke" {
		Console.write_line("ok")
	}
}
test()
`,
			"two_tier_box_str_local",
			"ok",
		);

		batch.test(
			"`mv Trait` parameter",
			STR_PRELUDE +
				`
func take = (mv Speaker s) {
	if s.speak() == "spoke" {
		Console.write_line("ok")
	}
}
func test = () {
	var Named n = Named("hi")
	take(mv n)
}
test()
`,
			"two_tier_box_str_param",
			"ok",
		);

		batch.test(
			"trait-typed List push",
			STR_PRELUDE +
				`
func test = () {
	var List<Speaker> l = List<Speaker>()
	var Named n = Named("hi")
	l.push(mv n)
	Console.write_line("ok")
}
test()
`,
			"two_tier_box_str_list",
			"ok",
		);

		batch.test(
			"trait-typed return",
			STR_PRELUDE +
				`
func pick = (out Speaker) {
	return Named("hi")
}
func test = () {
	var Speaker s = pick()
	if s.speak() == "spoke" {
		Console.write_line("ok")
	}
}
test()
`,
			"two_tier_box_str_return",
			"ok",
		);
	});
});
