import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_leaf_call_inline_enabled } from "../src/build_aarch64/asm_leaf_call_inline";
import { set_auto_method_inline_enabled } from "../src/build_aarch64/utils/scan_inline_candidates";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw, parse_program } from "./parse_with_imports";

describe("field_effects", () => {
	/**
	 * Declared field sets (docs/FIELD_EFFECTS.md): a `ref` parameter may declare
	 * the fields it may displace — `ref Item item { name }`, `{}` for none. The
	 * declaration is verified locally (three rules) and drives field-scoped
	 * borrow invalidation at call sites; un-annotated parameters stay wildcards.
	 */

	function run(source: string): { errors: string[]; warnings: string[] } {
		const parsed = parse_with_imports(source);
		return {
			errors: parsed.errors.map((e) => e.message),
			warnings: parsed.warnings.map((e) => e.message),
		};
	}

	const INVALIDATED = (borrow: string, owner: string) =>
		`Borrow '${borrow}' was invalidated by a mutation of its owner of '${owner}'; re-fetch it after the mutation`;

	describe("parse: field sets", () => {
		test("brace sets parse on ref params and ref self", () => {
			const r = run(`
mv struct Box2 {
	var int a = 0
	var int b = 0
	var int c = 0

	func s = (ref self { a }) {
		self.a = self.a + 1
	}
}

func f = (ref Box2 x { a, b }) {
	x.a = x.a + 1
	x.b = x.b + 1
}
func g = (ref Box2 x {}) {
	x.a = x.a + 1
}

pub func main = (Init init) {
	var Box2 v = Box2()
	f(ref v)
	g(ref v)
	v.s()
}
`);
			expect(r.errors).toEqual([]);
		});

		test("duplicate fields in the set are rejected", () => {
			const r = run(`
mv struct Box2 {
	var int a = 0
}

func f = (ref Box2 x { a, a }) {
	x.a = x.a + 1
}

pub func main = (Init init) {
	var Box2 v = Box2()
	f(ref v)
}
`);
			expect(r.errors.some((m) => m.includes("Duplicate field 'a' in the field set"))).toBe(true);
		});

		test("a field set on a non-ref parameter is rejected", () => {
			const r = run(`
mv struct Box2 {
	var int a = 0
}

func f = (Box2 x { a }) {
	x.a = x.a + 1
}

pub func main = (Init init) {
	var Box2 v = Box2()
	f(v)
}
`);
			expect(
				r.errors.some((m) => m.includes("a field set is only allowed on a 'ref' parameter")),
			).toBe(true);
		});

		test("a field set on a bare self is rejected", () => {
			const r = run(`
mv struct Box2 {
	var int a = 0

	func read = (self { a }, out int) {
		return self.a
	}
}

pub func main = (Init init) {
	var Box2 v = Box2()
	Console.write("\\{v.read()}")
}
`);
			expect(r.errors.some((m) => m.includes("bare 'self' is a read-only receiver"))).toBe(true);
		});

		test("a field set requires a struct-typed ref parameter", () => {
			const r = run(`
func f = (ref int x {}) {
	x = x + 1
}

pub func main = (Init init) {
	var int n = 1
	f(ref n)
}
`);
			expect(
				r.errors.some((m) => m.includes("a field set requires a struct-typed ref parameter")),
			).toBe(true);
		});

		test("unknown field names are rejected", () => {
			const r = run(`
mv struct Box2 {
	var int a = 0
}

func f = (ref Box2 x { nope }) {
	x.a = x.a + 1
}

pub func main = (Init init) {
	var Box2 v = Box2()
	f(ref v)
}
`);
			expect(r.errors.some((m) => m.includes("'Box2' has no field 'nope'"))).toBe(true);
		});
	});

	describe("self receivers", () => {
		const PROGRAM = `
mv struct Data {
	var int value
}

mv struct Holder {
	var int scratch
	mv Box<Data> data

	func poke = (ref self {}) {
		self.scratch = self.scratch + 1
	}

	func replace = (ref self { data }) {
		self.data = mv Box<Data>(mv Data(0))
	}
}

pub func main = (Init init) {
	var Holder h = Holder(0, mv Box<Data>(Data(1)))
	var Box<Data> b = h.data
	h.poke()
	Console.write("\\{b.value}")
}
`;

		test("the empty set keeps a sibling-field borrow alive", () => {
			const r = run(PROGRAM);
			expect(r.errors).toEqual([]);
		});

		test("un-annotated ref self stays a wildcard (whole-owner invalidation)", () => {
			const r = run(PROGRAM.replace(" {}", "").replace(" { data }", ""));
			expect(r.errors).toEqual([INVALIDATED("b", "h")]);
		});

		test("a declared field invalidates exactly the borrows through it", () => {
			const r = run(PROGRAM.replace("h.poke()", "h.replace()"));
			expect(r.errors).toEqual([INVALIDATED("b", "h")]);
		});

		test("value-type writes never need declaring", () => {
			const r = run(`
mv struct Counter {
	var int n
	mv Box<Data> data

	func bump = (ref self {}) {
		self.n = self.n + 1
	}
}

mv struct Data {
	var int value
}

pub func main = (Init init) {
	var Counter c = Counter(0, mv Box<Data>(mv Data(1)))
	c.bump()
	Console.write("\\{c.n}")
}
`);
			expect(r.errors).toEqual([]);
		});

		test("rule 1: writing an undeclared heap field is an error", () => {
			const r = run(
				PROGRAM.replace("self.scratch = self.scratch + 1", "self.data = mv Box<Data>(mv Data(9))"),
			);
			expect(
				r.errors.some((m) =>
					m.includes("'poke' declares an empty field set, but the body writes self.data"),
				),
			).toBe(true);
		});

		test("rule 3: calling a wider mutator on self is an error", () => {
			const r = run(
				PROGRAM.replace(
					`	func replace = (ref self { data }) {
		self.data = mv Box<Data>(mv Data(0))
	}`,
					`	func replace = (ref self { data, scratch }) {
		self.data = mv Box<Data>(mv Data(0))
		self.scratch = 0
	}

	func indirect = (ref self {}) {
		self.replace()
	}`,
				),
			);
			expect(
				r.errors.some(
					(m) => m.includes("'replace' may change") && m.includes("'indirect' does not declare"),
				),
			).toBe(true);
		});

		test("idle receiver lint: ref self {} never mutated", () => {
			const r = run(`
mv struct Counter {
	var int n
}

mv struct Holder {
	mv Counter c

	func peek = (ref self {}, out int) {
		return self.c.n
	}
}

pub func main = (Init init) {
	var Holder h = Holder(Counter(1))
	Console.write("\\{h.peek()}")
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings).toContain(
				"Method receiver 'self' is never mutated — use bare 'self' instead of 'ref self'",
			);
		});

		test("un-annotated ref self reader suggests bare self", () => {
			const r = run(`
mv struct Holder {
	var int n

	func peek = (ref self, out int) {
		return self.n
	}
}

pub func main = (Init init) {
	var Holder h = Holder(1)
	Console.write("\\{h.peek()}")
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings).toContain(
				"Method receiver 'self' is never mutated — use bare 'self' instead of 'ref self'",
			);
		});

		test("un-annotated ref self scalar mutator suggests {}", () => {
			const r = run(`
mv struct Counter {
	var int n

	func bump = (ref self) {
		self.n = self.n + 1
	}
}

pub func main = (Init init) {
	var Counter c = Counter(0)
	c.bump()
	Console.write("\\{c.n}")
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings).toContain(
				"Method receiver 'self' mutates only value-type storage — declare an empty field set ('ref self {}') so calls keep callers' borrows alive",
			);
		});

		test("a plain (value) struct receiver derives {} — no lint, composes with narrowed ref params", () => {
			// Every field of a Copyable struct is value storage, so a wildcard
			// `ref self` provably displaces nothing — the checker derives the
			// empty set instead of asking for it: no lint, and the method is
			// callable through a caller's `{}`-narrowed `ref` parameter.
			const r = run(`
struct Pixel {
	var int x
	var int y

	func set_x = (ref self, int v) {
		self.x = v
	}
}

func paint = (ref Pixel p {}) {
	p.set_x(9)
}

pub func main = (Init init) {
	var px = Pixel(1, 2)
	paint(ref px)
	Console.write("\\{px.x}")
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings).not.toContain(
				"Method receiver 'self' mutates only value-type storage — declare an empty field set ('ref self {}') so calls keep callers' borrows alive",
			);
		});

		test("a view-field value struct keeps its wildcard — the field is displace-capable", () => {
			// Views count as displace-capable (`field_can_displace`), so a value
			// struct carrying one does NOT derive `{}`: the receiver stays a
			// silent wildcard, and forwarding it through a `{}`-narrowed `ref`
			// parameter is still rejected (the derivation must not make this
			// compile).
			const r = run(`
struct Cursor {
	var view string text
	var int pos = 0

	func rebind = (ref self, view string t) {
		self.text = t
	}
}

pub func main = (Init init) {
	var c = Cursor("abc")
	c.rebind("xy")
	Console.write("\\{c.text}")
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings).not.toContain(
				"Method receiver 'self' mutates only value-type storage — declare an empty field set ('ref self {}') so calls keep callers' borrows alive",
			);

			const forwarded = run(`
struct Cursor {
	var view string text
	var int pos = 0

	func rebind = (ref self, view string t) {
		self.text = t
	}
}

func replot = (ref Cursor c {}) {
	c.rebind("xy")
}

pub func main = (Init init) {
	var c = Cursor("abc")
	replot(ref c)
	Console.write("\\{c.text}")
}
`);
			expect(forwarded.errors).toContain(
				"calling 'rebind' may change any field of 'c' — the receiver declares no field set, but 'replot' narrows 'c' to an empty field set; declare a set on the receiver's parameter or widen this one",
			);
		});
	});

	describe("free ref parameters", () => {
		const PROGRAM = `
mv struct Inner {
	var int n = 0
}

mv struct Item {
	mv Box<Inner> inner
	mv Box<Inner> spare
}

func touch = (ref Item item { inner }) {
	item.inner = mv Box<Inner>(mv Inner())
}

pub func main = (Init init) {
	var Item item = Item(mv Box<Inner>(mv Inner()), mv Box<Inner>(mv Inner()))
	var Box<Inner> b = item.spare
	touch(ref item)
	item.spare = mv Box<Inner>(mv Inner())
	Console.write("\\{b.n}")
}
`;

		test("a declared set keeps sibling-field borrows alive", () => {
			const r = run(PROGRAM);
			expect(r.errors).toEqual([]);
		});

		test("an un-annotated parameter still invalidates whole-owner", () => {
			const r = run(PROGRAM.replace(" { inner }", ""));
			expect(r.errors).toEqual([INVALIDATED("b", "item")]);
		});

		test("rule 1: an undeclared heap-field write is an error", () => {
			const r = run(PROGRAM.replace("{ inner }", "{}"));
			expect(r.errors).toEqual([
				"'touch' declares an empty field set, but the body writes item.inner",
			]);
		});

		test("rule 1 quick fix payload is attached to the error", () => {
			const parsed = parse_with_imports(PROGRAM.replace("{ inner }", "{}"));
			const fix = parsed.errors.find((e) =>
				e.message.includes("declares an empty field set"),
			)?.quick_fix;
			expect(fix?.title).toContain("'inner'");
		});

		test("rule 1: a whole-value reassignment through a set-bound parameter is an error", () => {
			const r = run(`
mv struct Inner {
	var int n = 0
}

mv struct Item {
	mv Box<Inner> inner
}

func reset = (ref Item item {}) {
	item = mv Item(mv Box<Inner>(mv Inner()))
}

pub func main = (Init init) {
	var Item item = Item(mv Box<Inner>(mv Inner()))
	reset(ref item)
}
`);
			expect(r.errors.some((m) => m.includes("the body reassigns 'item'"))).toBe(true);
		});

		test("rule 2: a mutator on an undeclared field is an error", () => {
			const r = run(`
mv struct Inner {
	var int n = 0

	func bump = (ref self) {
		self.n = self.n + 1
	}
}

mv struct Item {
	mv Box<Inner> inner
	mv Box<Inner> other
}

func touch = (ref Item item {}) {
	item.inner.bump()
}

pub func main = (Init init) {
	var Item item = Item(mv Box<Inner>(mv Inner()), mv Box<Inner>(mv Inner()))
	touch(ref item)
}
`);
			expect(
				r.errors.some((m) => m.includes("the body calls a mutating method on item.inner")),
			).toBe(true);
		});

		test("rule 2: a declared field passes and kills exactly those borrows", () => {
			const r = run(`
mv struct Inner {
	var int n = 0

	func bump = (ref self) {
		self.n = self.n + 1
	}
}

mv struct Item {
	mv Box<Inner> inner
	mv Box<Inner> other
}

func touch = (ref Item item { inner }) {
	item.inner.bump()
}

pub func main = (Init init) {
	var Item item = Item(mv Box<Inner>(mv Inner()), mv Box<Inner>(mv Inner()))
	var Box<Inner> o = item.other
	touch(ref item)
	item.other = mv Box<Inner>(mv Inner())
	Console.write("\\{o.n}")
}
`);
			expect(r.errors).toEqual([]);
		});

		test("rule 3: forwarding to a wider ref parameter is an error", () => {
			const r = run(
				PROGRAM.replace(
					`func touch = (ref Item item { inner }) {
	item.inner = mv Box<Inner>(mv Inner())
}`,
					`func widen = (ref Item item { inner, spare }) {
	item.spare = mv Box<Inner>(mv Inner())
}

func touch = (ref Item item { inner }) {
	widen(ref item)
}`,
				),
			);
			expect(r.errors.some((m) => m.includes("'spare'") && m.includes("does not declare"))).toBe(
				true,
			);
		});

		test("rule 3: a wildcard callee is an error for a set-bound parameter", () => {
			const r = run(
				PROGRAM.replace(
					`func touch = (ref Item item { inner }) {
	item.inner = mv Box<Inner>(mv Inner())
}`,
					`func consume = (ref Item item) {
	item.inner = mv Box<Inner>(mv Inner())
}

func touch = (ref Item item { inner }) {
	consume(ref item)
}`,
				),
			);
			expect(
				r.errors.some(
					(m) =>
						m.includes("the callee declares no field set") && m.includes("may change any field"),
				),
			).toBe(true);
		});

		test("rule 3: a subset callee passes", () => {
			const r = run(`
mv struct Inner {
	var int n = 0
}

mv struct Item {
	mv Box<Inner> inner
	mv Box<Inner> spare
}

func narrow = (ref Item item { inner }) {
	item.inner = mv Box<Inner>(mv Inner())
}

func touch = (ref Item item { inner, spare }) {
	item.spare = mv Box<Inner>(mv Inner())
	narrow(ref item)
}

pub func main = (Init init) {
	var Item item = Item(mv Box<Inner>(mv Inner()), mv Box<Inner>(mv Inner()))
	touch(ref item)
}
`);
			expect(r.errors).toEqual([]);
		});

		test("wildcard hint: a body that mutates a heap field without a set warns", () => {
			const r = run(
				PROGRAM.replace(" { inner }", "").replace(
					`	var Box<Inner> b = item.spare
	touch(ref item)
	item.spare = mv Box<Inner>(mv Inner())
	Console.write("\\{b.n}")`,
					`	touch(ref item)
	item.spare = mv Box<Inner>(mv Inner())
	Console.write("\\{item.spare.n}")`,
				),
			);
			expect(r.errors).toEqual([]);
			expect(r.warnings).toContain(
				"Ref parameter 'item' changes 'inner' through the alias without declaring it — add '{ inner }' to narrow invalidation for callers",
			);
		});

		test("idle-ref lint: a ref parameter with {} that is never written through warns", () => {
			const r = run(`
struct Item {
	var int n
}

func read = (ref Item item {}, out int) {
	return item.n
}

pub func main = (Init init) {
	var Item item = Item(7)
	Console.write("\\{read(ref item)}")
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings).toContain(
				"Ref parameter 'item' is only read — drop 'ref' and the field set here, and 'ref' where it is passed",
			);
		});

		test("idle-ref lint: an owning reader with {} suggests a plain parameter", () => {
			const r = run(`
mv struct Inner {
	var int n = 0
}

mv struct Item {
	mv Box<Inner> inner
}

func read = (ref Item item {}, out int) {
	return item.inner.n
}

pub func main = (Init init) {
	var Item item = Item(mv Box<Inner>(mv Inner()))
	Console.write("\\{read(ref item)}")
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings).toContain(
				"Ref parameter 'item' is only read — drop 'ref' and the field set here, and 'ref' where it is passed",
			);
		});

		test("un-annotated owning reader suggests a plain parameter", () => {
			const r = run(`
mv struct Inner {
	var int n = 0
}

mv struct Item {
	mv Box<Inner> inner
}

func read = (ref Item item, out int) {
	return item.inner.n
}

pub func main = (Init init) {
	var Item item = Item(mv Box<Inner>(mv Inner()))
	Console.write("\\{read(ref item)}")
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings).toContain(
				"Ref parameter 'item' is only read — drop 'ref' here and where it is passed",
			);
		});

		test("un-annotated copyable reader suggests a plain parameter", () => {
			const r = run(`
struct Item {
	var int n
}

func read = (ref Item item, out int) {
	return item.n
}

pub func main = (Init init) {
	var Item item = Item(7)
	Console.write("\\{read(ref item)}")
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings).toContain(
				"Ref parameter 'item' is only read — drop 'ref' here and where it is passed",
			);
		});

		test("un-annotated scalar mutator suggests {}", () => {
			const r = run(`
mv struct Item {
	var int n
}

func bump = (ref Item item) {
	item.n = item.n + 1
}

pub func main = (Init init) {
	var Item item = Item(0)
	bump(ref item)
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings).toContain(
				"Ref parameter 'item' displaces no heap field — declare an empty field set ('ref Item item {}') so calls keep callers' borrows alive",
			);
		});

		test("a ref string forwarded to a ref callee gets no field-set advice", () => {
			const r = run(`
func set_it = (ref string target, int code) {
	target = "code \\{code}"
}

func fail = (ref string failure, int code) {
	set_it(ref failure, code)
}

pub func main = (Init init) {
	var s = "ok"
	fail(ref s, 3)
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings.filter((w) => w.includes("field"))).toEqual([]);
		});

		test("forwarding to a wildcard callee keeps the param unknown (no {} advice)", () => {
			const r = run(`
mv struct Item {
	var int n
	mv Box<Inner> inner
}

mv struct Inner {
	var int x = 0
}

func reset = (ref Item item) {
	item.inner = mv Box<Inner>(mv Inner())
}

func forward = (ref Item item) {
	reset(ref item)
}

pub func main = (Init init) {
	var Item item = Item(0, mv Box<Inner>(mv Inner()))
	forward(ref item)
}
`);
			expect(r.errors).toEqual([]);
			const forward_warning = r.warnings.find(
				(m) =>
					m.includes("'forward'") ||
					(m.includes("Ref parameter 'item'") && m.includes("any field")),
			);
			expect(forward_warning).toBeDefined();
			expect(r.warnings.some((m) => m.includes("displaces no heap field"))).toBe(false);
		});

		test("forwarding the parameter as a ref argument counts as use", () => {
			const r = run(`
struct Item {
	var int count
	var int total
}

func nudge = (ref Item item {}) {
	item.count = item.count + 1
}

func forward = (ref Item item {}) {
	nudge(ref item)
}

pub func main = (Init init) {
	var Item item = Item(0, 0)
	forward(ref item)
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings.some((m) => m.includes("is only read"))).toBe(false);
		});
	});

	describe("the plain-parameter suggestion", () => {
		const ONLY_READ = "is only read";
		const NODES = `
mv struct Node {
	var int n = 0

	pub func bump = (ref self) {
		self.n += 1
	}
}

mv struct Tree {
	mv nodes = List<Box<Node>>()
	var int size = 0
}
`;
		const suggested = (functions: string, call: string, setup = "var tree = Tree()") => {
			const r = run(`${NODES}${functions}

pub func main = (Init init) {
	${setup}
	${call}
}
`);
			expect(r.errors).toEqual([]);
			return r.warnings.some((m) => m.includes(ONLY_READ));
		};

		test("made for a function that only reads, and valid once followed", () => {
			const reader = (ref: string) => `func show = (${ref}Tree tree) {
	var total = 0
	for node of tree.nodes {
		total += node.n
	}
	total += tree.size
	Console.write("\\{total}")
}`;
			expect(suggested(reader("ref "), "show(ref tree)")).toBe(true);
			expect(suggested(reader(""), "show(tree)")).toBe(false);
		});

		test("not made when something borrowed from the parameter is changed", () => {
			for (const body of [
				"const node = tree.nodes.at_or_panic(0)\n\tnode.bump()",
				"var node = tree.nodes.at_or_panic(0)\n\tnode.n = 3",
				"tree.nodes.at_or_panic(0).bump()",
				"for node of tree.nodes {\n\t\tnode.bump()\n\t}",
			]) {
				const func = `func touch = (ref Tree tree) {\n\t${body}\n}`;
				expect(suggested(func, "touch(ref tree)"), body).toBe(false);
			}
		});

		test("made when the only changes are to locals of its own", () => {
			const func = `func copy_sizes = (ref Tree tree, out int) {
	var sizes = List<int>()
	sizes.push(tree.size)
	return sizes.length
}`;
			expect(suggested(func, 'Console.write("\\{copy_sizes(ref tree)}")')).toBe(true);
		});

		test("not made for a trait method or a function used as a value", () => {
			const trait_method = `trait Visitor {
	func visit = (self, ref Tree tree {})
}

struct Printer: Visitor {
	pub func visit = (self, ref Tree tree {}) {
		Console.write("\\{tree.size}")
	}
}`;
			expect(suggested(trait_method, "Printer().visit(ref tree)")).toBe(false);
			const value = `func show = (ref Tree tree) {
	Console.write("\\{tree.size}")
}

func each = (func(ref Tree) visit, ref Tree tree) {
	visit(ref tree)
}`;
			expect(suggested(value, "each(show, ref tree)")).toBe(false);
		});

		test("not made for a Box parameter, which can't be plain", () => {
			const func = `func show = (ref Box<Node> node) {
	Console.write("\\{node.n}")
}`;
			expect(suggested(func, "show(ref node)", "var node = Box<Node>(mv Node())")).toBe(false);
		});

		test("replacing the whole value gets no field-set advice", () => {
			const r = run(`${NODES}func reset = (ref Tree tree) {
	tree = mv Tree()
}

pub func main = (Init init) {
	var tree = Tree()
	reset(ref tree)
}
`);
			expect(r.errors).toEqual([]);
			expect(r.warnings.filter((m) => m.includes("Ref parameter"))).toEqual([]);
		});
	});

	describe("generic structs", () => {
		test("scalar field writes in a generic template need no declaration", () => {
			// Regression: the checker used to fail to resolve a generic template's
			// field types, so `self.started = true` looked heap-displacing and an
			// exact `{}` set was rejected.
			const r = run(`
pub struct Launcher<T> {
	var T job
	var bool started = false

	func mark = (ref self {}) {
		self.started = true
	}
}

pub func main = (Init init) {
}
`);
			expect(r.errors).toEqual([]);
		});

		test("generic template field sets are validated against the template's fields", () => {
			const r = run(`
pub struct Wrapper<T> {
	var T value
	var int hits = 0

	func take = (ref self { value }) {
		self.hits = self.hits + 1
	}

	func typo = (ref self { nope }) {
		self.hits = self.hits + 1
	}
}

pub func main = (Init init) {
}
`);
			expect(r.errors.some((m) => m.includes("'Wrapper' has no field 'nope'"))).toBe(true);
		});
	});

	describe("traits", () => {
		const TRAIT = `
mv struct Data {
	var int value
}

trait Holder {
	func poke = (ref self {})
	func replace = (ref self { data })
}

mv struct H: Holder {
	var int scratch
	mv Box<Data> data

	func poke = (ref self {}) {
		self.scratch = self.scratch + 1
	}

	func replace = (ref self { data }) {
		self.data = mv Box<Data>(mv Data(0))
	}
}
`;

		test("conformer may declare the same (subset) set", () => {
			const r = run(`${TRAIT}

pub func main = (Init init) {
	var H h = H(0, mv Box<Data>(Data(1)))
	h.poke()
	h.replace()
}
`);
			expect(r.errors).toEqual([]);
		});

		test("a conformer without the set is rejected (widens to wildcard)", () => {
			const r = run(
				TRAIT.replace(
					`	func poke = (ref self {}) {
		self.scratch = self.scratch + 1
	}`,
					`	func poke = (ref self) {
		self.scratch = self.scratch + 1
	}`,
				),
			);
			expect(r.errors.some((m) => m.includes("the override must declare a subset"))).toBe(true);
		});

		test("a conformer may not name fields outside the trait's set", () => {
			const r = run(
				TRAIT.replace(
					`	func replace = (ref self { data }) {
		self.data = mv Box<Data>(mv Data(0))
	}`,
					`	func replace = (ref self { data, scratch }) {
		self.data = mv Box<Data>(mv Data(0))
		self.scratch = 0
	}`,
				),
			);
			expect(r.errors.some((m) => m.includes("widens the trait's field set"))).toBe(true);
		});

		test("calls through the trait type invalidate per the trait's set", () => {
			const r = run(`${TRAIT}

pub func main = (Init init) {
	var H h = H(0, mv Box<Data>(Data(1)))
	var Box<Data> b = h.data
	h.poke()
	Console.write("\\{b.value}")
}
`);
			expect(r.errors).toEqual([]);
		});

		test("un-annotated trait methods stay wildcards through the trait call", () => {
			const r = run(`${TRAIT.replace(/ \{\}/g, "").replace(" { data }", "")}

pub func main = (Init init) {
	var H h = H(0, mv Box<Data>(Data(1)))
	var Box<Data> b = h.data
	h.poke()
	Console.write("\\{b.value}")
}
`);
			expect(r.errors).toEqual([INVALIDATED("b", "h")]);
		});
	});
});

describe("field_effects_quickfix", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	/**
	 * The structured quick-fix payloads the checker attaches to declared-effect
	 * diagnostics (FIELD_EFFECTS.md). The VSCode extension applies them verbatim:
	 * insert a new field set, extend an existing one, or
	 * extend an existing set. Every shape must re-parse cleanly with the
	 * diagnostic gone.
	 */

	const PROGRAM = (param: string, body: string) => `import System

mv struct Inner {
	var n = 0
}

mv struct Item {
	mv Box<Inner> inner
	mv Box<Inner> spare
}

func touch = (${param}) {
	${body}
}

pub func main = (Init init) {
	var item = Item(mv Box<Inner>(mv Inner()), mv Box<Inner>(mv Inner()))
	touch(ref item)
}
`;

	function apply_quick_fix(
		param: string,
		body: string,
	): { signature?: string; errors: string[]; warning_gone: boolean } {
		const source = PROGRAM(param, body);
		const first = parse(source, system, "/tmp/probe.nomen", { allow_internal: true });
		// Same family selector as the inline tests below: this file's fixes edit
		// parameter field sets (the lint warnings), and the checker's own
		// declared-set errors carry the same kind of fix.
		const diag = [...first.errors, ...first.warnings].find(
			(d) =>
				!!d.quick_fix &&
				(d.message.startsWith("Ref parameter") ||
					d.message.startsWith("Method receiver") ||
					d.message.includes("but the body writes")),
		);
		expect(diag, "expected a diagnostic carrying a quick fix").toBeDefined();
		const fix = diag!.quick_fix!;
		const edited =
			fix.insert_offset !== undefined
				? source.slice(0, fix.insert_offset) + fix.insert_text + source.slice(fix.insert_offset)
				: source.slice(0, fix.replace_start!) + fix.replace_text! + source.slice(fix.replace_end!);
		const second = parse(edited, system, "/tmp/probe.nomen", { allow_internal: true });
		return {
			signature: edited.split("\n").find((l) => l.includes("func touch")),
			errors: second.errors.map((e) => e.message),
			warning_gone: !second.warnings.some((w) => w.quick_fix),
		};
	}

	describe("declared-effect quick fixes", () => {
		test("un-annotated parameter: insert a new clause", () => {
			const result = apply_quick_fix("ref Item item", "item.inner = mv Box<Inner>(mv Inner())");
			expect(result.signature).toBe("func touch = (ref Item item { inner }) {");
			expect(result.errors).toEqual([]);
			expect(result.warning_gone).toBe(true);
		});

		test("ref self: the quick fix edits the receiver's set", () => {
			const source = `import System

mv struct Inner {
	var n = 0
}

mv struct Item {
	mv Box<Inner> inner

	func touch = (ref self {}) {
		self.inner = mv Box<Inner>(mv Inner())
	}
}

pub func main = (Init init) {
	var item = Item(mv Box<Inner>(mv Inner()))
	item.touch()
}
`;
			const first = parse(source, system, "/tmp/probe.nomen", { allow_internal: true });
			// The declared-effect diagnostics this file tests: their quick fixes
			// edit parameter field sets. Quick-fix-carrying lints with earlier
			// source positions exist (the redundant-type-annotation lint), so the
			// selector names the family instead of taking the first fix.
			const diag = [...first.errors, ...first.warnings].find(
				(d) =>
					!!d.quick_fix &&
					(d.message.startsWith("Ref parameter") ||
						d.message.startsWith("Method receiver") ||
						d.message.includes("but the body writes")),
			);
			expect(diag).toBeDefined();
			const fix = diag!.quick_fix!;
			const edited =
				fix.insert_offset !== undefined
					? source.slice(0, fix.insert_offset) + fix.insert_text + source.slice(fix.insert_offset)
					: source.slice(0, fix.replace_start!) +
						fix.replace_text! +
						source.slice(fix.replace_end!);
			expect(edited.split("\n").find((l) => l.includes("func touch"))).toBe(
				"	func touch = (ref self { inner }) {",
			);
			expect(parse(edited, system, "/tmp/probe.nomen", { allow_internal: true }).errors).toEqual(
				[],
			);
		});

		test("existing set: extend it inside the braces", () => {
			const result = apply_quick_fix(
				"ref Item item { spare }",
				"item.inner = mv Box<Inner>(mv Inner())",
			);
			expect(result.signature).toBe("func touch = (ref Item item { spare, inner }) {");
			expect(result.errors).toEqual([]);
		});

		test("empty braces: insert the fields inside them", () => {
			const result = apply_quick_fix("ref Item item {}", "item.inner = mv Box<Inner>(mv Inner())");
			expect(result.signature).toBe("func touch = (ref Item item { inner }) {");
			expect(result.errors).toEqual([]);
		});

		test("multi-field sets render comma-separated", () => {
			const source = PROGRAM(
				"ref Item item",
				`	item.inner = mv Box<Inner>(mv Inner())
	item.spare = mv Box<Inner>(mv Inner())`,
			).replace("pub func main = (Init init) {", "pub func main = (Init init) {");
			const first = parse(source, system, "/tmp/probe.nomen", { allow_internal: true });
			// The declared-effect diagnostics this file tests: their quick fixes
			// edit parameter field sets. Quick-fix-carrying lints with earlier
			// source positions exist (the redundant-type-annotation lint), so the
			// selector names the family instead of taking the first fix.
			const diag = [...first.errors, ...first.warnings].find(
				(d) =>
					!!d.quick_fix &&
					(d.message.startsWith("Ref parameter") ||
						d.message.startsWith("Method receiver") ||
						d.message.includes("but the body writes")),
			);
			// Two undeclared writes accumulate into one set with sorted fields.
			expect(diag?.quick_fix?.insert_text).toBe(" { inner, spare }");
		});

		test("un-annotated scalar mutator: declare `{}`", () => {
			const source = `import System

mv struct Item {
	var int n
}

func touch = (ref Item item) {
	item.n = item.n + 1
}

pub func main = (Init init) {
	var Item item = Item(0)
	touch(ref item)
}
`;
			const first = parse(source, system, "/tmp/probe.nomen", { allow_internal: true });
			// The declared-effect diagnostics this file tests: their quick fixes
			// edit parameter field sets. Quick-fix-carrying lints with earlier
			// source positions exist (the redundant-type-annotation lint), so the
			// selector names the family instead of taking the first fix.
			const diag = [...first.errors, ...first.warnings].find(
				(d) =>
					!!d.quick_fix &&
					(d.message.startsWith("Ref parameter") ||
						d.message.startsWith("Method receiver") ||
						d.message.includes("but the body writes")),
			);
			expect(diag).toBeDefined();
			const fix = diag!.quick_fix!;
			expect(fix.insert_text).toBe(" {}");
			const edited =
				source.slice(0, fix.insert_offset!) + fix.insert_text + source.slice(fix.insert_offset!);
			expect(edited.split("\n").find((l) => l.includes("func touch"))).toBe(
				"func touch = (ref Item item {}) {",
			);
			const second = parse(edited, system, "/tmp/probe.nomen", { allow_internal: true });
			expect(second.errors).toEqual([]);
			expect(second.warnings.filter((w) => w.message.startsWith("Ref parameter"))).toEqual([]);
		});

		test("un-annotated ref self reader: quick fix uses bare self", () => {
			const source = `import System

mv struct Item {
	var int n

	func peek = (ref self, out int) {
		return self.n
	}
}

pub func main = (Init init) {
	var Item item = Item(1)
	Console.write("\\{item.peek()}")
}
`;
			const first = parse(source, system, "/tmp/probe.nomen", { allow_internal: true });
			// The declared-effect diagnostics this file tests: their quick fixes
			// edit parameter field sets. Quick-fix-carrying lints with earlier
			// source positions exist (the redundant-type-annotation lint), so the
			// selector names the family instead of taking the first fix.
			const diag = [...first.errors, ...first.warnings].find(
				(d) =>
					!!d.quick_fix &&
					(d.message.startsWith("Ref parameter") ||
						d.message.startsWith("Method receiver") ||
						d.message.includes("but the body writes")),
			);
			expect(diag).toBeDefined();
			const fix = diag!.quick_fix!;
			const edited =
				source.slice(0, fix.replace_start!) + fix.replace_text! + source.slice(fix.replace_end!);
			expect(edited.split("\n").find((l) => l.includes("func peek"))).toBe(
				"	func peek = (self, out int) {",
			);
			const second = parse(edited, system, "/tmp/probe.nomen", { allow_internal: true });
			expect(second.errors).toEqual([]);
			expect(
				second.warnings.filter(
					(w) => w.message.startsWith("Method receiver") || w.message.startsWith("Ref parameter"),
				),
			).toEqual([]);
		});
	});
});

describe("field_marshal", () => {
	const batch = output_batch("field_marshal");

	/**
	 * Field-home marshalling (ASM_PLAN_2 tranche H follow-up slice — the
	 * remaining field-read shuffles and the field-WRITE self push). The
	 * receipt that named it: BigInt limb loops still pushed/popped the
	 * receiver around every `self.len = …` write (`mov x0, x19; str x0,
	 * [sp, #-16]!; …; ldr x0, [sp], #16`) and multi-hop reads (`o.inner.v`)
	 * still built each hop through x0 with a caller-side shuffle. Both homes
	 * already exist: a callee-saved param register survives the RHS build
	 * (ABI + inline-expansion save/restore), and a chain of inline value-struct
	 * hops is base + Σoffset — one load, no round-trip.
	 */

	function compile(source: string): string {
		const parsed = parse_raw(source, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		return result.code;
	}

	function fn_body(code: string, label: string): string {
		const start = code.indexOf(`${label}:`);
		expect(start).toBeGreaterThan(-1);
		const end = code.indexOf(".return_", start);
		return code.slice(start, end > start ? end : start + 3000);
	}

	const WRITE_SHAPE = `
import System

struct Counter {
  var int len
  pub func set_len = (ref self, int n) {
    self.len = n
  }
  pub func len_from_call = (ref self, Inner i) {
    self.len = i.doubled()
  }
  pub func #init = (ref self) {
    self.len = 0
  }
}

struct Inner {
  var int v
  pub func doubled = (self, out int) {
    return self.v * 2
  }
  pub func #init = (ref self, int v) {
    self.v = v
  }
}

pub func main = () {
  var Counter c = Counter()
  c.set_len(5)
  c.len_from_call(Inner(21))
  Console.write("\\{c.len}")
}
`;

	test("scalar field write with a callee-saved receiver skips the push/pop", () => {
		const code = compile(WRITE_SHAPE);
		const body = fn_body(code, "Counter_set_len");
		// The store goes straight through the receiver's register (x19, or the
		// spare a frameless leaf renames it to). Copy coalescing may substitute
		// the stored value's register (the arg's arrival register read
		// directly), so only a register base is pinned.
		expect(body).toMatch(/str x\d+, \[x\d+, #\d+\]\n/);
		// No base push/pop pair around the RHS.
		expect(body).not.toMatch(/str x0, \[sp, #-16\]!\n[\s\S]*ldr x0, \[sp\], #16\n/);
	});

	test("field write with a call in the RHS stores after the call through the register", () => {
		// This test pins the REAL-CALL marshaling shape; auto method inlining
		// (ASM_PLAN_7 tranche 7) removes the call for small methods, so it is
		// disabled here.
		set_auto_method_inline_enabled(false);
		set_leaf_call_inline_enabled(false);
		const code = compile(WRITE_SHAPE);
		set_leaf_call_inline_enabled(true);
		set_auto_method_inline_enabled(true);
		const body = fn_body(code, "Counter_len_from_call");
		const bl_at = body.indexOf("bl Inner_doubled");
		expect(bl_at).toBeGreaterThan(-1);
		// Copy coalescing substitutes the store's value register (the RHS
		// result stays in its arrival register — the mov x2 shuffle folds).
		const store_at = body.indexOf("str x0, [x19,");
		expect(store_at).toBeGreaterThan(bl_at);
		expect(body).not.toMatch(/str x0, \[sp, #-16\]!/);
	});

	const CHAIN_SHAPE = `
import System

struct Inner {
  var int v
  pub func #init = (ref self, int v) {
    self.v = v
  }
}

struct Mid {
  var Inner inner
  pub func #init = (ref self, int v) {
    self.inner = Inner(v)
  }
}

struct Outer {
  var Mid mid
  pub func #init = (ref self, int v) {
    self.mid = Mid(v)
  }
}

pub func scale = (Outer o, out int) {
  return o.mid.inner.v * 2
}

pub func main = () {
  var Outer o = Outer(21)
  Console.write("\\{scale(o)}")
}
`;

	test("multi-hop chain operand loads direct from the receiver home", () => {
		const code = compile(CHAIN_SHAPE);
		const body = fn_body(code, "scale");
		// The 3-hop chain is ONE summed-offset load from the callee-saved param
		// register — no per-hop x0 builds and no `mov x1, x0` shuffle.
		// Copy coalescing may read the receiver from its arrival register
		// (the park mv folded away) — the summed-offset one-load shape is
		// the property under test.
		expect(body).toMatch(/ldr x1, \[x\d+, #\d+\]\n/);
		expect(body).not.toMatch(/mov x1, x0\n/);
	});

	batch.test(
		"multi-hop chain behavioral: three nested value structs, both backends",
		`
struct Inner {
  var int v
  pub func #init = (ref self, int v) {
    self.v = v
  }
}
struct Mid {
  var Inner inner
  pub func #init = (ref self, int v) {
    self.inner = Inner(v)
  }
}
struct Outer {
  var Mid mid
  pub func #init = (ref self, int v) {
    self.mid = Mid(v)
  }
}
var Outer o = Outer(7)
var int a = o.mid.inner.v
Console.write("\\{a}")
Console.write("\\{o.mid.inner.v * 2 + 1}")
`,
		"field_marshal_chain_read",
		"715",
	);

	// The call-RHS shape pins the deferred ordering: the RHS call runs and
	// completes before the store re-reads the receiver register; the
	// compound shape exercises the operator path beside it.
	batch.test(
		"field-write behavioral: plain, call-RHS, and compound writes keep values",
		`
struct Counter {
  var int len
  pub func set_len = (ref self, int n) {
    self.len = n
  }
  pub func grow = (ref self, int n) {
    self.len = self.triple(n)
    self.len += 1
  }
  func triple = (self, int k, out int) {
    return k * 3
  }
  pub func #init = (ref self) {
    self.len = 0
  }
}
var Counter c = Counter()
c.set_len(5)
Console.write("\\{c.len}")
c.grow(4)
Console.write("\\{c.len}")
`,
		"field_marshal_deferred_write",
		"513",
	);

	// Landed with the B1 backend cutover (uniform-heap mv-struct string
	// fields): the write strdups through the receiver register.
	test("string-field write defers its base past the strdup/free dance", () => {
		const code = compile(`
import System

pub mv struct Panel {
  mv string title = ""
  pub func set_title = (ref self, string t) {
    self.title = t.copy()
  }
  pub func #init = (ref self) {}
}

pub func main = () {
  var Panel f = Panel()
  f.set_title("hello")
  Console.write("\\{f.title}")
}
`);
		const body = fn_body(code, "Panel_set_title");
		// The old value is freed THROUGH the receiver register and the new pair
		// stores through it — no base push/pop, no [sp, #16] reload of the base.
		expect(body).toMatch(/ldr x0, \[x19, #\d+\]\nbl _nomen_free\n/);
		expect(body).toMatch(/stp x2, x3, \[x19, #\d+\]\n/);
		expect(body).not.toMatch(/str x0, \[sp, #-16\]![\s\S]*ldr x0, \[sp\], #16\n/);
	});

	test("view-field write stores the pair through the receiver register", () => {
		const code = compile(`
import System

pub mv struct Panel {
  view string text
  pub func set_text = (ref self, string doc) {
    if doc.length == 8 {
      self.text = doc.slice(1, 4)
    }
  }
  pub func #init = (ref self) {
    self.text = ""
  }
}

pub func main = () {
  var Panel f = Panel()
  f.set_text("document")
  Console.write("\\{f.text}")
}
`);
		const body = fn_body(code, "Panel_set_text");
		expect(body).toMatch(/stp x\d+, x\d+, \[x(?!29)\d+, #\d+\]\n/);
		expect(body).not.toMatch(/str x0, \[sp, #-16\]![\s\S]*ldr x0, \[sp\], #16\n/);
	});

	// Landed with the B1 backend cutover (uniform-heap mv-struct string
	// fields): each overwrite frees the displaced heap value exactly once —
	// a mistake is an abort or an audit LEAK.
	batch.test(
		"string-field ownership behavioral: literal, heap, literal overwrites",
		`
pub mv struct Panel {
  mv string title = ""
  pub func set_title = (ref self, mv string t) {
    self.title = mv t
  }
  pub func set_title_heap = (ref self) {
    self.title = 42.to_string()
  }
  pub func #init = (ref self) {}
}
var Panel f = Panel()
f.set_title(mv "hello")
Console.write("\\{f.title}")
f.set_title_heap()
Console.write("\\{f.title}")
f.set_title(mv "again")
Console.write("\\{f.title}")
`,
		"field_marshal_string_ownership",
		"hello42again",
	);
});

describe("field_path_contracts", () => {
	// Field-path contract discharge: `f.ships.at(idx)` verifies `at`'s bounds
	// contract (`i >= 0 && i < self.length`) against the field-path GUARD facts
	// (`if f.ships.length > 1` records path_bounds under the full path key on
	// the base variable; the substituted contract consults them under the
	// synthetic self's own keys). A field path of unknown provenance has no
	// exact length, so an UNGUARDED read is still rejected, and the modeled
	// shrinking mutators narrow
	// the guard facts exactly like the bare branch (a pop erodes every lower
	// bound by one).

	const PRE = `
import System

mv struct Ship {
	var int fuel
}

mv struct Fleet {
	mv List<Ship> ships = List<Ship>()
}

pub func main = () {
	var f = Fleet()
	f.ships.push(mv Ship(10))
	f.ships.push(mv Ship(20))
	PROBE
}
`;

	function errs(probe: string) {
		return parse_program(PRE.replace("PROBE", probe)).errors.map((e) => e.message);
	}

	describe("field-path bounds-contract discharge", () => {
		test("owning read under a length guard", () => {
			expect(
				errs(`if f.ships.length > 1 {
			var Ship s = f.ships.at(0)
			Console.write("\\{s.fuel}")
		}`),
			).toEqual([]);
		});

		test("inline method call under a length guard", () => {
			expect(
				errs(`if f.ships.length > 1 {
			Console.write("\\{f.ships.at(0).fuel}")
		}`),
			).toEqual([]);
		});

		test("ref binding under a length guard", () => {
			expect(
				errs(`if f.ships.length > 1 {
			ref Ship s = f.ships.at(0)
			Console.write("\\{s.fuel}")
		}`),
			).toEqual([]);
		});

		test("guard on the literal side (`0 < f.ships.length`)", () => {
			expect(
				errs(`if 0 < f.ships.length {
			var Ship s = f.ships.at(0)
			Console.write("\\{s.fuel}")
		}`),
			).toEqual([]);
		});

		test("variable index under guarded bounds", () => {
			// The sanctioned spelling: the guard proves BOTH halves of at's
			// contract (idx >= 0 via the inclusive lower, idx < length via the
			// upper-bound expr).
			expect(
				errs(`var int idx = 0
		if idx >= 0 && idx < f.ships.length {
			var Ship s = f.ships.at(idx)
			Console.write("\\{s.fuel}")
		}`),
			).toEqual([]);
		});

		test("unguarded read stays rejected (unknown provenance)", () => {
			expect(
				errs(`var Ship s = f.ships.at(0)
		Console.write("\\{s.fuel}")`).some((m) => m.includes("cannot be verified")),
			).toBe(true);
		});

		test("a pop narrows the guard facts (soundness of the erosion)", () => {
			// length > 1 (>= 2) then pop -> length >= 1: at(0) stays provable;
			// at(1) is rejected -- the eroded path bound no longer proves
			// 1 < length, and the base variable's shared bound arrays must NOT
			// leak the path fact back in (2026-11-09 fix).
			const reject = (body: string) =>
				errs(body).some((m) => m.includes("cannot be verified") || m.includes("not satisfied"));

			expect(
				reject(`if f.ships.length > 1 {
			f.ships.pop()
			var Ship s = f.ships.at(0)
			Console.write("\\{s.fuel}")
		}`),
			).toBe(false);

			expect(
				reject(`if f.ships.length > 1 {
			f.ships.pop()
			var Ship s = f.ships.at(1)
			Console.write("\\{s.fuel}")
		}`),
			).toBe(true);
		});
	});
});
