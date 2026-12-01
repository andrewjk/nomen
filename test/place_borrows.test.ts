import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_program, parse_raw } from "./parse_with_imports";

// Place-scoped element borrows: the slot-borrow rewrite stamps the place an
// element borrow points into (`ref Ship s = ships.at(0)` → `[0]`,
// `f.ships.at(2)` → `ships[2]`), and List's modeled single-slot mutators
// (`set` / `set_or_panic` — the exact-length model's sibling) invalidate
// only the places they actually displace. A slot write provably disjoint
// from the borrow's place — literal vs literal, or two names under a
// recorded `i != j` guard — leaves the borrow live. Everything else
// (push/pop/reassign: realloc, shift, slab free) keeps the declared-set
// wholesale behavior, as does any unprovable stamp.

const PROGRAM = `
import System

mv struct Ship {
	var int fuel
}

pub func main = (int i, int j) {
	var ships = List<Ship>()
	ships.push(mv Ship(10))
	ships.push(mv Ship(20))
BODY
}
`;

function check(body: string) {
	return parse_program(PROGRAM.replace("BODY", body));
}

function invalidated(parsed: { errors: { message: string }[] }): boolean {
	return parsed.errors.some((e) => e.message.includes("invalidated"));
}

describe("place-scoped element borrows (List slot writes)", () => {
	test("a sibling-slot set survives the borrow", () => {
		const parsed = check(`
		ref Ship first = ships.at(0)
		ships.set(1, mv Ship(99))
		Console.write("\\{first.fuel}")`);
		expect(parsed.errors).toEqual([]);
	});

	test("a same-slot set is still rejected", () => {
		const parsed = check(`
		ref Ship first = ships.at(0)
		ships.set(0, mv Ship(99))
		Console.write("\\{first.fuel}")`);
		expect(invalidated(parsed)).toBe(true);
	});

	test("push still invalidates (realloc — declared-set path)", () => {
		const parsed = check(`
		ref Ship first = ships.at(0)
		ships.push(mv Ship(3))
		Console.write("\\{first.fuel}")`);
		expect(invalidated(parsed)).toBe(true);
	});

	test("pop still invalidates (tail displacement — declared-set path)", () => {
		const parsed = check(`
		ref Ship first = ships.at(0)
		ships.pop()
		Console.write("\\{first.fuel}")`);
		expect(invalidated(parsed)).toBe(true);
	});

	test("field-path receivers stamp and match places", () => {
		// The field-path `at` bounds contract does not discharge yet (the
		// documented guards-only residual — no exact length tracking on field
		// paths), so the contract error is expected in every variant; what
		// this test asserts is the INVALIDATION channel: set_or_panic on a
		// disjoint slot spares the borrow, a same-slot write and a push do
		// not.
		const mk = (body: string) =>
			parse_program(`
import System

mv struct Ship {
	var int fuel
}

mv struct Fleet {
	mv List<Ship> ships = List<Ship>()
}

pub func main = () {
	var f = Fleet()
	f.ships.push(mv Ship(1))
	f.ships.push(mv Ship(2))
	ref Ship first = f.ships.at(0)
	${body}
}`);
		const survive = mk(`f.ships.set_or_panic(1, mv Ship(9))
		Console.write("\\{first.fuel}")`);
		expect(survive.errors.some((e) => e.message.includes("invalidated"))).toBe(false);

		expect(
			invalidated(
				mk(`f.ships.set_or_panic(0, mv Ship(9))
		Console.write("\\{first.fuel}")`),
			),
		).toBe(true);

		expect(
			invalidated(
				mk(`f.ships.push(mv Ship(3))
		Console.write("\\{first.fuel}")`),
			),
		).toBe(true);
	});

	test("an `i != j` guard lets set(j) spare an at(i) borrow", () => {
		const parsed = check(`
		if i >= 0 && i < ships.length && j >= 0 && j < ships.length {
			ref Ship first = ships.at(i)
			if i != j {
				ships.set(j, mv Ship(7))
				Console.write("\\{first.fuel}")
			}
		}`);
		expect(parsed.errors).toEqual([]);
	});

	test("without the guard the name-vs-name set poisons the borrow", () => {
		const parsed = check(`
		if i >= 0 && i < ships.length && j >= 0 && j < ships.length {
			ref Ship first = ships.at(i)
			ships.set(j, mv Ship(7))
			Console.write("\\{first.fuel}")
		}`);
		expect(invalidated(parsed)).toBe(true);
	});

	test("a same-name set is the same slot", () => {
		const parsed = check(`
		var int idx = 1
		if idx >= 0 && idx < ships.length {
			ref Ship first = ships.at(idx)
			ships.set(idx, mv Ship(7))
			Console.write("\\{first.fuel}")
		}`);
		expect(invalidated(parsed)).toBe(true);
	});

	test("reassigning the index variable downgrades the stamp", () => {
		// `first` was taken at slot `idx` (0 at the time); once `idx` is
		// reassigned the stamp no longer describes the slot, so the later
		// set(idx) poisons conservatively.
		const parsed = check(`
		var int idx = 0
		if idx >= 0 && idx < ships.length {
			ref Ship first = ships.at(idx)
			idx = 1
			if idx >= 0 && idx < ships.length {
				ships.set(idx, mv Ship(5))
				Console.write("\\{first.fuel}")
			}
		}`);
		expect(invalidated(parsed)).toBe(true);
	});

	test("set_or_panic gets the same place precision", () => {
		const parsed = check(`
		ref Ship first = ships.at(0)
		ships.set_or_panic(1, mv Ship(99))
		Console.write("\\{first.fuel}")`);
		expect(parsed.errors).toEqual([]);
	});
});

describe("borrow_accessor_carrier", () => {
	// STRUCT_PLAN_3 B1 residual: the checker-hoisted `_recv_N` carrier of a
	// container borrow accessor (`xs.at(i).tags.length`) is an expression-temp
	// consumer — it keeps the slot's alias so its destroy must NOT free the
	// aliased string fields. But `load_T` deep-copies the element's `List`/`Buffer`
	// fields into the carrier (so a BINDING's destroy can reclaim them), so the
	// carrier previously leaked exactly those copies once per expression use. The
	// carrier now reclaims the deep-copied containers while leaving the aliased
	// strings/structs alone. Both backends, audit on.
	describe("borrow-accessor expression-temp carriers", () => {
		test("reclaims a deep-copied container field of the loaded element", async () => {
			const input = `
mv struct Group {
  mv List<int> items = List<int>()
}
var groups = List<Group>()
var g = Group()
g.items.push(1)
g.items.push(2)
groups.push(mv g)
for i of 0 .. groups.length {
  Console.write("\\{groups.at(i).items.length}")
}
`;
			await build_and_check_output(input, "borrow_accessor_carrier_container", "2");
		});

		test("reclaims the container while leaving the aliased string field alone", async () => {
			const input = `
mv struct Person {
  mv string name
  mv List<int> items = List<int>()
}
var people = List<Person>()
var p = Person("Ada")
p.items.push(1)
p.items.push(2)
people.push(mv p)
for i of 0 .. people.length {
  Console.write("\\{people.at(i).name}:\\{people.at(i).items.length} ")
}
`;
			await build_and_check_output(input, "borrow_accessor_carrier_mixed", "Ada:2 ");
		});

		test("a bound borrow-accessor result still owns (and frees) its containers", async () => {
			// Counterpoint: a real BINDING (`var g = groups.at(i)`) keeps the
			// mv path — its destroy reclaims the containers recursively.
			const input = `
mv struct Group {
  mv List<int> items = List<int>()
}
var groups = List<Group>()
var g = Group()
g.items.push(1)
g.items.push(2)
groups.push(mv g)
var int total = 0
for i of 0 .. groups.length {
  var Group copy = groups.at(i).copy()
  total = total + copy.items.length
}
Console.write("\\{total}")
`;
			await build_and_check_output(input, "borrow_accessor_carrier_binding", "2");
		});
	});
});

describe("borrowed_accessor_return", () => {
	// A method may return a CLASS borrow rooted at `self` — the call site re-roots
	// the result at the receiver argument (the same convention as `view T`
	// returns), so accessor methods like `state.nodes.at_or_panic(i)` are sound
	// and no longer need the "cannot return a borrowed reference" workaround.

	describe("self-rooted borrowed returns", () => {
		// residual (FOLLOWUP). C runs the same program green ("first second").
		test("accessor returns a boxed element handle (mutation through it lands)", async () => {
			const input = `
import System

mv struct Node {
	pub mv string name

	pub func #init = (ref self) {
		self.name = "" + ""
	}
}

mv struct Nodes {
	pub mv List<Box<Node>> items = List<Box<Node>>()

	pub func #init = (ref self) {
	}

	pub func node = (self, int i, out Box<Node>) {
		return self.items.at_or_panic(i)
	}
}

pub func main = (Init init) {
	var ns = Nodes()
	ns.items.push(Box<Node>(Node()))
	ns.items.push(Box<Node>(Node()))
	var Box<Node> first = ns.node(0)
	first.name = "first"
	var Box<Node> second = ns.node(1)
	second.name = "second"
	Console.write("\\{ns.node(0).name} \\{ns.node(1).name}\\n")
	Console.write("done\\n")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			await build_and_check_output(input, "borrowed_accessor_return", "first second\ndone\n", true);
		});

		test("accessor reads through the boxed field", async () => {
			// The class-era "return the field borrow" accessor has no R shape (a
			// box-by-value return shares the pointee — rejected); the surviving
			// form reads through the handle.
			const input = `
import System

mv struct Cell {
	pub var int v
}

mv struct Holder {
	pub mv Box<Cell> b

	pub func get = (self, out int) {
		return self.b.v
	}
}

pub func main = (Init init) {
	var h = Holder(mv Box<Cell>(Cell(9)))
	var int got = h.get()
	Console.write("v=\\{got}\\n")
	Console.write("done\\n")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			await build_and_check_output(input, "borrowed_field_return", "v=9\ndone\n", true);
		});

		test("a mv-field read is still rejected as a return", async () => {
			const input = `
import System

mv struct Node {
	pub mv string name

	pub func #init = (ref self) {
		self.name = "" + ""
	}
}

mv struct Host {
	pub mv Box<Node> first

	pub func leak = (self, out Box<Node>) {
		return self.first_inner()
	}

	pub func first_inner = (self, out Box<Node>) {
		return self.first
	}
}

pub func main = (Init init) {
	var h = Host(Box<Node>(Node()))
	var Box<Node> n = h.leak()
	Console.write("\\{n.name}\\n")
}
`;
			const parsed = parse_raw(input);
			// `return self.first` reads an OWNING field by value — the box copy
			// shares the pointee with the field (both destroy it). Rejected like
			// the declaration side's copy rule.
			expect(parsed.errors.some((e) => e.message.includes("cannot copy 'Box' out of field"))).toBe(
				true,
			);
		});
	});
});

describe("borrowed_param_struct_field", () => {
	// A borrowed string parameter stored directly into a struct/class field used
	// to trip a codegen bug (freeing a non-heap pointer). The assignment now
	// takes the ownership it needs: a CLASS string field is always heap (strdup'd
	// on store), and a value-struct field stays a borrow that destroy does not
	// free. Covered with the audit allocator on so an invalid free/leak fails.

	describe("borrowed string param stored into a field", () => {
		test("value struct and class fields from borrowed params", async () => {
			const input = `
mv struct Attr {
	mv string name = ""
	mv string value = ""
}

mv struct CAttr {
	pub mv string name = ""
	pub mv string value = ""
}

func make_attr = (string name, string value, out Attr) {
	var a = Attr()
	a.name = name.copy()
	a.value = value.copy()
	return a
}

func make_cattr = (string name, string value, out CAttr) {
	var a = CAttr()
	a.name = name.copy()
	a.value = value.copy()
	return a
}

var a = make_attr("n", "borrowed")
Console.write("s=\\{a.name}:\\{a.value}\\n")
var c = make_cattr("cn", "cborrowed")
Console.write("c=\\{c.name}:\\{c.value}\\n")
`;
			await build_and_check_output(
				input,
				"borrowed_param_fields",
				"s=n:borrowed\nc=cn:cborrowed\n",
			);
		});

		test("ref class and ref value struct fields from borrowed params", async () => {
			const input = `
mv struct C {
	pub mv string v = ""
}

mv struct S {
	mv string v = ""
}

func set_c = (ref C c, string v) {
	c.v = v.copy()
}

func set_s = (ref S s, string v) {
	s.v = v.copy()
}

var c = C()
set_c(ref c, "literal-c")
Console.write("c=\\{c.v}\\n")

var s = S()
set_s(ref s, "literal-s")
Console.write("s=\\{s.v}\\n")
`;
			await build_and_check_output(
				input,
				"borrowed_param_ref_fields",
				"c=literal-c\ns=literal-s\n",
			);
		});
	});
});

describe("field_borrow_local", () => {
	// C auto-free mistook a `var string t = obj.field` local for an owned heap
	// string: `return t` handed the caller the struct's borrowed buffer, which the
	// caller then freed ("free of a non-heap pointer"). A field-read local is now
	// borrow-only (never freed), and a string return of it is strdup'd. The
	// tuple-destructure binding (`a = _tuple_dst._0`, a transfer) is excluded.

	describe("borrowed field-read string locals", () => {
		test("kept across continue and returned", async () => {
			const input = `
mv struct Attr {
	mv string value = ""
}

func read_kept = (ref Attr a, out string) {
	var kept = a.value.copy()
	var i = 0
	while i < 3 {
		i = i + 1
		if i == 1 {
			continue
		}
		return kept
	}
	return kept
}

func read_only = (ref Attr a, out int) {
	var t = a.value.copy()
	return t.length
}

var a = Attr()
a.value = "hello"
Console.write("kept=\\{read_kept(ref a)}\\n")
Console.write("after=\\{a.value}\\n")
Console.write("len=\\{read_only(ref a)}\\n")
Console.write("still=\\{a.value}\\n")
`;
			await build_and_check_output(
				input,
				"field_borrow_local",
				"kept=hello\nafter=hello\nlen=5\nstill=hello\n",
			);
		});
	});
});

describe("force_heap_decl_borrow", () => {
	// A FORCE-HEAP variable (`stored` receives a heap value on one branch, so the
	// scan proves its reassign/scope-exit frees are emitted unconditionally) must
	// own heap on EVERY path — including its birth. A `var stored = <borrow>`
	// declaration (a field read kept in a local, a param, a view-derived pair)
	// used to store the raw ALIAS: the unconditional scope-exit free then
	// reclaimed the SOURCE's bytes while the mv container still held them,
	// and the container's teardown freed them a second time (the allmark sanitize
	// crash — `sanitize_filter_attributes`'s `var string stored = attr.value`).
	// The variable-init declaration branch now strdups + records when the target
	// is force-heap and the source is not itself recorded heap — the same
	// contract the literal-init branch already enforced, and the C backend's
	// `nomen_str_dup` at build_c/build_declaration_node.ts. The assignment-path
	// twin: `x = <unrecorded var>` is a borrow reception too — the stale
	// `last_result_is_heap` flag must never mark the target (mirrors the
	// field-read fix it sits beside).
	//
	// The shipped double free only fired when the conditional heap reassignment
	// was NOT taken (`title` is not a clobbered attribute name) — `stored` then
	// still held the borrow while the force-heap contract disciplined its
	// scope-exit free. The shape below mirrors that: the value already has the
	// "keep-" prefix, so the reassignment branch exists for the scan but never
	// executes. Run without --audit: the invalid free aborts libmalloc (the
	// regression), and the surrounding shape carries unrelated bounded leaks.
	describe("force-heap string declarations own their storage", () => {
		test("borrow-initialized force-heap local is not freed as a borrow", async () => {
			const input = `
mv struct Attr {
	mv string value = ""
}

mv struct Box {
	mv List<Attr> items
}

var box = Box(List<Attr>())
var a = Attr()
a.value = "keep-hello"
box.items.push(mv a)
var filtered = List<Attr>()
var kept = Attr()
filtered.push(mv kept)
var i = 0
while i < box.items.length; i += 1 {
	var it = box.items.at_or_panic(i)
	var string value = it.value.copy()
	var string stored = value.copy()
	if !stored.starts_with("keep-") {
		stored = "keep-" + value
	}
	Console.write("saw=\\{stored}\\n")
}
box.items = mv filtered
Console.write("count=\\{box.items.length} kept=\\{box.items.at_or_panic(0).value}\\n")
`;
			await build_and_check_output(
				input,
				"force_heap_decl_borrow",
				"saw=keep-hello\ncount=1 kept=\n",
				false,
				{ audit: false },
			);
		});

		test("the assignment-path twin: an unrecorded source never marks the target", async () => {
			const input = `
mv struct Attr {
	mv string value = ""
}

mv struct Box {
	mv List<Attr> items
}

var box = Box(List<Attr>())
var a = Attr()
a.value = "hello"
box.items.push(mv a)
var it = box.items.at_or_panic(0)
var string borrow = it.value.copy()
mv target = borrow
Console.write("target=\\{target} field=\\{box.items.at_or_panic(0).value}\\n")
`;
			await build_and_check_output(
				input,
				"force_heap_decl_borrow_assign",
				"target=hello field=hello\n",
			);
		});
	});
});
