import { describe, test, expect } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";
import test_error from "./test_error";

describe("class", () => {
	const batch = output_batch("class");

	describe("class build", () => {
		batch.test(
			"class basic construction and field access",
			`
mv struct Point {
    var int x
    var int y
}

var p = Point(1, 2)
Console.write("\\{p.x},\\{p.y}")
`,
			"class_basic",
			"1,2",
		);

		batch.test(
			"class method call",
			`
mv struct Counter {
    var int count

    func increment = (ref self) {
        self.count = self.count + 1
    }
}

var c = Counter(0)
c.increment()
c.increment()
c.increment()
Console.write("\\{c.count}")
`,
			"class_method",
			"3",
		);

		batch.test(
			"class assignment shares reference",
			`
mv struct Cell {
    var int x
    var int y
}

var p = Box<Cell>(Cell(10, 20))
ref q = p
q.x = 99
Console.write("\\{p.x}")
`,
			"class_shared",
			"99",
		);

		batch.test(
			"class as function parameter",
			`
mv struct Point {
    var int x
    var int y
}

func getX = (Point p, out int) {
    return p.x
}

var p = Point(42, 7)
var result = getX(p)
Console.write("\\{result}")
`,
			"class_param",
			"42",
		);

		batch.test(
			"class with destroy",
			`
mv struct Resource {
    var int value

    func #destroy = (ref self) {
        self.value = 999
    }
}

func getValue = (Resource r, out int) {
    return r.value
}

var r = Resource(42)
var v = getValue(r)
Console.write("\\{v}")
`,
			"class_destroy",
			"42",
		);

		batch.test(
			"class field assignment",
			`
mv struct Point {
    var int x
    var int y
}

var p = Point(1, 2)
p.x = 10
p.y = 20
Console.write("\\{p.x},\\{p.y}\\n")
`,
			"class_field_assign",
			"10,20",
		);
	});
});

describe("class_aliasing-gaps", () => {
	const batch = output_batch("class_aliasing_gaps");

	// Classes are reference types: an object-level alias (`ref Box q = p`,
	// STRUCT_PLAN_3 Phase A) must NOT be destroyed/freed at scope exit — the
	// original declaration is the sole owner — but it must also stay valid across
	// mutations of the owner (p and q are the same object). The build classifies a
	// spelled class-variable alias as a non-mv alias (like a field borrow) so
	// #destroy/free runs exactly once, without tripping the child-group
	// borrow-invalidation machinery. Reassignment of a class instance is reclaimed
	// eagerly when no live reference (field/method borrow or object alias) keeps
	// the old value alive — which is what makes constructor reassignment sound
	// inside a loop (the emitted code frees the current instance each iteration
	// instead of deferring to a single scope-exit slot that gets overwritten). When
	// a reference does exist, the old value is deferred as before. Rebinding an
	// ALIAS is rejected at check time (§A3.2) — see the describes below.

	describe("class aliasing: double destroy / double free", () => {
		// #1 — `ref R q = p` aliases the same instance. At scope exit the compiler
		// emits a `R_destroy` call for *both* p and q, so a user `#destroy`'s side
		// effects run twice (here "DD" instead of "D"). The underlying `free()`
		// runs only once, so the audit count stays balanced — the bug is purely the
		// duplicated destructor, which the prefix-mismatch catches.
		batch.test(
			"aliased local runs #destroy twice",
			`
mv struct R {
	var int v
	func #destroy = (ref self) {
		Console.write("D")
	}
}
if true {
	var Box<R> p = Box<R>(R(1))
	ref Box<R> q = p
}
Console.write("done\\n")
`,
			"alias_double_destroy",
			"Ddone\n",
		);

		// #2 — A class that owns another class (`mv Inner c`) is aliased. Both
		// aliases' destroy paths `free()` the inner instance, so the inner is freed
		// twice → double free → the process aborts. Correct behaviour is to print
		// the value with no crash and a balanced audit.
		batch.test(
			"aliased class with a class field double-frees the inner",
			`
mv struct Inner {
	var int v
}
mv struct Outer {
	mv Inner c
}
var Box<Outer> p = Box<Outer>(Outer(mv Inner(7)))
ref Box<Outer> q = p
Console.write("\\{p.c.v}\\n")
`,
			"alias_double_free_inner",
			"7\n",
		);

		// #3 — The double-destroy compounds across loop iterations: each iteration
		// allocates one instance but the alias causes #destroy to fire twice per
		// iteration, so two iterations print "DDDD" instead of "DD". On a workload
		// that allocates in a loop this silently doubles every destructor side effect.
		batch.test(
			"aliased class in a loop double-destroys each iteration",
			`
mv struct R {
	var int v
	func #destroy = (ref self) {
		Console.write("D")
	}
}
var int i = 0
while i < 2 {
	var Box<R> p = Box<R>(R(i))
	ref Box<R> q = p
	i = i + 1
}
Console.write("done\\n")
`,
			"alias_loop_double_destroy",
			"DDdone\n",
		);
	});

	// Reassigning an object-level alias ADOPTS the assignment into the alias's
	// own slot (the checker clears the alias link; the slot becomes an owning
	// var). The previously-aliased instance stays owned by its owner; the
	// adopted instance is anchored and freed at scope exit. (Pre-Phase-A this
	// shape rode the runtime `alias_owns` flag machinery; Phase A blocked it as
	// "incoherent"; the instance-alias reading — owner reassignment already
	// leaves the alias on the old instance — makes adoption sound without that
	// machinery.)
	describe("class aliasing: alias reassignment adopts (§A3.2, amended)", () => {
		batch.test(
			"reassigning a ref alias adopts the fresh instance",
			`
mv struct R {
	var int v
}
var Box<R> p = Box<R>(R(1))
ref Box<R> q = p
q = Box<R>(R(3))
Console.write("\\{p.v} \\{q.v}")
`,
			"alias_adopt_single",
			"1 3",
		);

		batch.test(
			"every alias reassignment re-points; the owner keeps its instance",
			`
mv struct R {
	var int v
}
var Box<R> p = Box<R>(R(1))
ref Box<R> q = p
q = Box<R>(R(3))
q = Box<R>(R(4))
Console.write("\\{p.v} \\{q.v}")
`,
			"alias_adopt_double",
			"1 4",
		);

		// Post-adoption, `q` is an ordinary owning var — a `mv` transfer out of it
		// is expressible and must move the adopted instance (leaving `q` moved-out,
		// the owner untouched, and the audit balanced).
		batch.test(
			"a transferred adopted instance moves with mv (both backends)",
			`
mv struct R {
	var int v
}
var Box<R> p = Box<R>(R(1))
ref Box<R> q = p
q = Box<R>(R(3))
mv Box<R> x = mv q
Console.write("\\{p.v} \\{x.v}")
`,
			"alias_adopt_mv_transfer",
			"1 3",
		);
	});

	// Loop reclamation. Constructor reassignment with no live reference reclaims
	// the old instance eagerly each iteration (the owner test above PASSES).
	// An *alias* reassigned in a loop adopts each fresh instance; displaced
	// adoptions are reclaimed (with their `#destroy`) at scope exit.
	describe("class reassignment in a loop", () => {
		batch.test(
			"owner reassigned in a loop reclaims every former instance",
			`
mv struct R {
	var int v
	func #destroy = (ref self) {
		self.v = 0
	}
}
var R p = R(0)
var int i = 0
while i < 3 {
	p = R(i)
	i = i + 1
}
Console.write("\\{p.v}\\n")
`,
			"loop_reassign_owner",
			"2\n",
		);

		batch.test(
			"alias reassignment in a loop adopts and reclaims (§A3.2, amended)",
			`
mv struct R {
	var int v
	func #destroy = (ref self) {
		self.v = 0
	}
}
var Box<R> p = Box<R>(R(0))
ref Box<R> q = p
var int i = 0
while i < 3 {
	q = Box<R>(R(i))
	i = i + 1
}
Console.write("\\{q.v}\\n")
`,
			"alias_adopt_loop_destroy",
			"2\n",
		);
	});

	describe("borrowed alias reassigned from another borrow stays a borrow", () => {
		// `var Node n = store.at(i)` re-roots as a borrow of the container's
		// element. Re-assigning from ANOTHER borrow (`n = store.at(j)`) must not
		// flip the alias to owned — the scope-exit destroy/free would reclaim
		// the container's live element (use-after-free at the next read).
		batch.test(
			"re-borrow keeps the alias non-mv (C + aarch64)",
			`
import System

pub mv struct Node {
	pub var int v
}

pub mv struct Store {
	mv List<Box<Node>> items = List<Box<Node>>()

	pub func add = (ref self, mv Box<Node> n) {
		self.items.push(mv n)
	}

	pub func at = (self, int i, out Box<Node>) {
		return self.items.at_or_panic(i)
	}
}

pub func main = (Init init) {
	var Store s = Store()
	s.add(Box<Node>(Node(7)))
	s.add(Box<Node>(Node(9)))
	var Box<Node> n = s.at(0)
	Console.write("\\{n.v}")
	n = s.at(1)
	Console.write(" \\{n.v}")
	Console.write_line("")
}
`,
			"alias_reborrow_stays_borrow",
			"7 9\n",
			{ raw: true },
		);
	});
});

describe("class_move", () => {
	const batch = output_batch("class_move");

	describe("class ownership transfer (mv keyword)", () => {
		batch.test(
			"returning mv class param transfers ownership",
			`
mv struct Box {
  var int value
}

func identity = (mv Box b, out Box) {
  return b
}

var Box a = Box(42)
var Box b = identity(mv a)
Console.write("\\{b.value}")
`,
			"own_return_param",
			"42",
		);

		batch.test(
			"returning one of two class params only moves the returned one",
			`
mv struct Box {
  var int value
}

func pick = (Box a, mv Box b, out Box) {
  return b
}

var Box x = Box(1)
var Box y = Box(2)
var Box z = pick(x, mv y)
Console.write("\\{x.value}")
Console.write("\\{z.value}")
`,
			"own_return_one_of_two",
			"12",
		);

		batch.test(
			"class param returned through nested function with mv",
			`
mv struct Box {
  var int value
}

func inner = (mv Box b, out Box) {
  return b
}

func outer = (mv Box b, out Box) {
  return inner(mv b)
}

var Box a = Box(42)
var Box result = outer(mv a)
Console.write("\\{result.value}")
`,
			"own_nested_return",
			"42",
		);

		batch.test(
			"class param stored in returned array with mv",
			`
mv struct Cell {
  var int value
}

func store = (mv Box<Cell> b, out Box<Cell>[]) {
  var arr = Array(b)
  return arr
}

var Box<Cell> a = Box<Cell>(Cell(42))
var Box<Cell>[] result = store(mv a)
if result.length > 0 {
  Console.write("\\{result.first().value}")
}
`,
			"own_param_in_array",
			"42",
		);

		batch.test(
			"class in struct field returned from function with mv",
			`
mv struct Box {
  var int value
}

mv struct Holder {
  mv Box content
}

func wrap = (mv Box b, out Holder) {
  return Holder(mv b)
}

var Box a = Box(42)
var Holder h = wrap(mv a)
Console.write("\\{h.content.value}")
`,
			"own_class_in_struct_field",
			"42",
		);

		batch.test(
			"class elements in heap-allocated returned arrays (make_arr)",
			`
mv struct Cell {
  var int value
}

func make_arr = (out Box<Cell>[]) {
  var arr = Array(Box<Cell>(Cell(42)))
  return arr
}

var Box<Cell>[] result = make_arr()
if result.length > 0 {
  Console.write("\\{result.first().value}")
}
`,
			"own_stack_array_return",
			"42",
		);

		test("mv at call site requires mv in definition", async () => {
			const input = `
mv struct Box {
  var int value
}

func identity = (Box b, out Box) {
  return b
}

var Box a = Box(42)
var Box b = identity(mv a)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.length).toBe(1);
			expect(parsed.errors.map((e) => e.message)).toContain(
				"Unexpected 'mv' keyword for non-mv parameter 'b'",
			);
		});

		batch.test(
			"class reassigned to new instance frees old instance",
			`
mv struct Box {
  var int value
}

var Box a = Box(1)
a = Box(2)
Console.write("\\{a.value}")
`,
			"class_reassign",
			"2",
		);

		batch.test(
			"class field mutation through shared reference",
			`
mv struct Cell {
  var int value
}

var Box<Cell> a = Box<Cell>(Cell(1))
ref Box<Cell> b = a
b.value = 42
Console.write("\\{a.value}")
`,
			"class_shared_mutate",
			"42",
		);

		batch.test(
			"class in if-scope freed on scope exit",
			`
mv struct Box {
  var int value
}

if 1 == 1 {
  var Box a = Box(42)
  Console.write("\\{a.value}")
}
Console.write("done")
`,
			"class_if_scope",
			"42done",
		);

		batch.test(
			"destroy block runs on class going out of scope",
			`
mv struct Resource {
  var int handle

  func #destroy = (ref self) {
    self.handle = -1
  }
}

func use = () {
  var Resource r = Resource(42)
  Console.write("\\{r.handle}")
}
use()
Console.write("done")
`,
			"class_destroy_scope",
			"42done",
		);

		batch.test(
			"class returned from function and reassigned",
			`
mv struct Box {
  var int value
}

func make = (out Box) {
  return Box(42)
}

var Box a = make()
Console.write("\\{a.value}")
a = make()
Console.write("\\{a.value}")
`,
			"class_return_reassign",
			"4242",
		);

		batch.test(
			"class element in array freed when array goes out of scope",
			`
mv struct Box {
  var int value
}

if 1 == 1 {
  var items = Array(Box(1), Box(2))
  Console.write("\\{items.at(0).value}\\{items.at(1).value}")
}
Console.write("done")
`,
			"class_array_scope_free",
			"12done",
		);

		batch.test(
			"class assigned in inner scope freed after scope",
			`
mv struct Box {
  var int value
}

var Box a = Box(1)
if 1 == 1 {
  var Box inner = Box(2)
  a = mv inner
}
Console.write("\\{a.value}")
`,
			"class_inner_assign",
			"2",
		);

		batch.test(
			"heap-returned array of classes freed at scope exit",
			`
mv struct Cell {
  var int value
}

func make_arr = (out Box<Cell>[]) {
  var arr = Array(Box<Cell>(Cell(1)), Box<Cell>(Cell(2)), Box<Cell>(Cell(3)))
  return arr
}

if 1 == 1 {
  var Box<Cell>[] result = make_arr()
  for i of 0 .. result.length {
    Console.write("\\{result.at(i).value}")
  }
}
Console.write("done")
`,
			"heap_arr_class_scope",
			"123done",
		);

		batch.test(
			"class used after assignment to another variable shares reference",
			`
mv struct Cell {
  var int value
}

var Box<Cell> a = Box<Cell>(Cell(10))
ref Box<Cell> b = a
Console.write("\\{a.value}\\{b.value}")
`,
			"class_shared_ref",
			"1010",
		);

		batch.test(
			"for-each over class array frees elements after loop",
			`
mv struct Box {
  var int value
}

var items = Array(Box(1), Box(2), Box(3))
for b of items {
  Console.write("\\{b.value}")
}
`,
			"foreach_class_free",
			"123",
		);

		batch.test(
			"break in while loop frees class elements in array",
			`
mv struct Box {
  var int value
}

var int i = 0
while i < 3 {
  var items = Array(Box(i))
  if i == 1 {
    i += 1
    break
  }
  Console.write("\\{items.at(0).value}")
  i += 1
}
Console.write("done")
`,
			"break_class_array",
			"0done",
		);

		batch.test(
			"continue in while loop frees class elements in array",
			`
mv struct Box {
  var int value
}

var int i = 0
while i < 3 {
  var items = Array(Box(i))
  i += 1
  if i == 2 {
    continue
  }
  Console.write("\\{items.at(0).value}")
}
Console.write("done")
`,
			"continue_class_array",
			"02done",
		);

		test("mv with struct (non-class) parameter", () => {
			const input = `
struct Point {
  var int x
  var int y
}

func identity = (mv Point p, out Point) {
  return p
}

var Point a = Point(1, 2)
var Point b = identity(mv a)
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([
				test_error(
					input,
					"mv is only allowed for class, trait, mv struct or mv enum types, not 'Point'",
					7,
					18,
				),
			]);
		});

		batch.test(
			"multiple mv parameters",
			`
mv struct Box {
  var int value
}

func pick = (mv Box a, mv Box b, out Box) {
  return b
}

var Box x = Box(1)
var Box y = Box(2)
var Box z = pick(mv x, mv y)
Console.write("\\{z.value}")
`,
			"mov_multiple",
			"2",
		);

		batch.test(
			"returning a mv-struct param by value is sound (pass-by-value boundary)",
			`
mv struct Box {
  var int value
}

func share = (Box b, out Box) {
  return b
}

var Box a = Box(42)
var Box b = share(a)
Console.write("\\{a.value},\\{b.value}")
`,
			"return_owning_param_by_value",
			"42,42",
		);

		batch.test(
			"returning class local var is allowed",
			`
mv struct Box {
  var int value
}

func make = (out Box) {
  var Box a = Box(42)
  return a
}

var Box b = make()
Console.write("\\{b.value}")
`,
			"return_class_local",
			"42",
		);

		batch.test(
			"returning a mv-struct param through a grouped expression",
			`
mv struct Box {
  var int value
}

func share = (Box b, out Box) {
  return (b)
}

var Box a = Box(42)
var Box b = share(a)
Console.write("\\{b.value}")
`,
			"return_owning_param_grouped",
			"42",
		);

		batch.test(
			"returning non-class struct param without mv is allowed",
			`
struct Point {
  var int x
  var int y
}

func identity = (Point p, out Point) {
  return p
}

var Point a = Point(1, 2)
var Point b = identity(a)
Console.write("\\{b.x}")
`,
			"return_struct_param",
			"1",
		);

		batch.test(
			"returning class param via function call is allowed",
			`
mv struct Box {
  var int value
}

func identity = (mv Box x, out Box) {
  return x
}

func wrap = (mv Box b, out Box) {
  return identity(mv b)
}

var Box a = Box(42)
var Box b = wrap(mv a)
Console.write("\\{b.value}")
`,
			"return_class_via_call",
			"42",
		);

		batch.test(
			"returning a mv class param that owns a class field",
			`
mv struct Box {
  var int v
}
mv struct Holder {
  mv Box c
}

func id = (mv Holder h, out Holder) {
  return h
}

var Holder a = Holder(mv Box(5))
var Holder b = id(mv a)
Console.write("\\{b.c.v}")
`,
			"return_mov_param_with_field",
			"5",
		);

		batch.test(
			"moved param is reclaimed when a called method only reads the receiver",
			`
mv struct Box {
  var int v
  pub func #init = (ref self, int v) {
    self.v = v
  }
  pub func get = (self, out int) {
    return self.v
  }
}
pub func use_it = (mv Box b) {
  Console.write_line("\\{b.get()}")
}
pub func take = (mv Box b) {
  use_it(mv b)
}
var Box box = Box(5)
take(mv box)
Console.write_line("done")
`,
			"move_param_method_read",
			"5\ndone",
		);
	});
});

describe("class_retired", () => {
	// STRUCT_PLAN_3 Phase R — the flip: `class` has retired. Each declaration
	// site (bare, visibility-prefixed, `extend class`) emits the one retirement
	// error and continues parsing as a `mv struct` — one clear error per
	// declaration, no cascade.

	const RETIRED =
		"'class' has retired — declare `mv struct` (single-owner, move-only) and spell sharing where it happens (`ref`, `Box<T>`, `Locked<T>`, `WeakHandle<T>`)";

	describe("class retirement", () => {
		test("bare class declaration: one retirement error, no cascade", () => {
			const input = `
class Point {
	var int x
	var int y
}
var Point p = Point(1, 2)
Console.write_line(p.x)
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([test_error(input, RETIRED, 2, 1)]);
		});

		test("the declaration continues as a mv struct (mv fields accepted)", () => {
			const input = `
class Holder {
	var List<int> items
}
var Holder h = Holder()
`;
			const parsed = parse(input);
			// A bare-struct continuation would cascade with the Copyable
			// verifier ("'Holder' cannot be copyable — field 'items' owns heap
			// memory"); the mv continuation yields only the retirement
			// error.
			expect(parsed.errors).toEqual([test_error(input, RETIRED, 2, 1)]);
		});

		test("visibility-prefixed class declaration", () => {
			const input = `
pub class Widget {
	var int id
}
var Widget w = Widget()
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([test_error(input, RETIRED, 2, 5)]);
		});

		test("extend class: one retirement error, no 'Expected struct' cascade", () => {
			const input = `
struct Counter {
	var int count
	func get = (self, out int) {
		return self.count
	}
}
extend class Counter {
	func bump = (ref self) {
		self.count = self.count + 1
	}
}
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([test_error(input, RETIRED, 8, 8)]);
		});
	});
});
