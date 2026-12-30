import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build, { default_platform } from "../src/build";
import { set_leaf_call_inline_enabled } from "../src/build_aarch64/asm_leaf_call_inline";
import { bumped_count_field } from "../src/check/utils/indexable";
import { get_library } from "../src/lib";
import type FunctionNode from "../src/nodes/FunctionNode";
import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw } from "./parse_with_imports.ts";

describe("list-own-at", () => {
	const batch = output_batch("list_own_at");

	const lib = get_library(path.resolve(import.meta.dirname, "../core"));

	function errors(src: string) {
		return parse(src, lib).errors.map((e) => `${e.message}`);
	}

	/**
	 * The `List<Own>.at()` owning-copy read (the FOLLOWUP.md entry): a bitwise
	 * element load of a heap-owning struct aliases the slot's non-privatizable
	 * resources — a `#destroy` over a non-string field (an AppKit-style handle)
	 * cannot be cloned, so the binding is a PURE BORROW: its scope-exit destroy
	 * is suppressed and the slot's destroy remains the only one. Before the fix,
	 * the borrowed copy was destroy-tracked too, so the handle released twice
	 * (`7 D D!` shapes below printed the destroy for the local AND the slot).
	 */

	describe("List<Own>.at() element-load borrows", () => {
		// The slot's destroy fires at main's scope exit — after the "!". A
		// second D before it would be the borrowed local's (the bug).
		batch.test(
			"a #destroy-over-handle element read destroys exactly once",
			`
mv struct Res {
	var uint64 handle

	func #destroy = (ref self) {
		Console.write("D")
	}
}

var List<Res> items = List<Res>()
items.push(Res(7))
for i of 0 .. items.length {
	var Res r = items.at(i)
	Console.write("\\{r.handle} ")
}
Console.write("!")
`,
			"list_own_at_handle",
			"7 !D",
		);

		batch.test(
			"at_or_panic reads destroy exactly once",
			`
mv struct Res {
	var uint64 handle

	func #destroy = (ref self) {
		Console.write("D")
	}
}

var List<Res> items = List<Res>()
items.push(Res(7))
var Res r = items.at_or_panic(0)
Console.write("\\{r.handle}!")
`,
			"list_own_at_or_panic_handle",
			"7!D",
		);

		batch.test(
			"a nested #destroy struct without a copy destroys exactly once",
			`
mv struct Inner {
	var uint64 handle

	func #destroy = (ref self) {
		Console.write("I")
	}
}

mv struct Outer {
	mv Inner inner
}

var List<Outer> items = List<Outer>()
items.push(Outer(Inner(7)))
for i of 0 .. items.length {
	var Outer o = items.at(i)
	Console.write("\\{o.inner.handle} ")
}
Console.write("!")
`,
			"list_own_at_nested",
			"7 !I",
		);

		test("holding the read across a container mutation is rejected", () => {
			// The read is a borrow rooted at the container: the ordinary
			// invalidation-on-mutation rule guards it (the residual sharp edge
			// the FOLLOWUP entry names).
			const errs = errors(`
import System

mv struct Res {
	var uint64 handle

	func #destroy = (ref self) {
		Console.write("D")
	}
}

pub func main = () {
	var List<Res> items = List<Res>()
	items.push(Res(7))
	var Res r = items.at_or_panic(0)
	items.remove_at_or_panic(0)
	Console.write("\\{r.handle}")
}`);
			expect(errs.some((m) => m.includes("invalidated"))).toBe(true);
		});

		test("moving the read into an mv parameter is rejected", () => {
			const errs = errors(`
import System

mv struct Res {
	var uint64 handle

	func #destroy = (ref self) {
		Console.write("D")
	}
}

func take = (mv Res t, out int) {
	return 0
}

pub func main = () {
	var List<Res> items = List<Res>()
	items.push(Res(7))
	var Res r = items.at_or_panic(0)
	var int n = take(mv r)
	Console.write("\\{n}")
}`);
			expect(errs.some((m) => m.includes("borrowed"))).toBe(true);
		});

		test("the borrow survives reads and non-mutating calls", () => {
			const errs = errors(`
import System

mv struct Res {
	var uint64 handle

	func value = (self, out int) {
		return 1
	}
}

pub func main = () {
	var List<Res> items = List<Res>()
	items.push(Res(7))
	var Res r = items.at_or_panic(0)
	var int n = r.value()
	Console.write("\\{r.handle} \\{n}")
}`);
			expect(errs).toEqual([]);
		});
	});
});

describe("list", () => {
	const batch = output_batch("list");

	describe("List push", () => {
		batch.test(
			"push and read back via pop",
			`
var List<int> list = List<int>()
list.push(10)
list.push(20)
list.push(30)
const int a = list.pop()
const int b = list.pop()
Console.write("\\{a} \\{b}")
`,
			"list_push_pop",
			"30 20",
		);

		batch.test(
			"push multiple and pop all",
			`
var List<int> list = List<int>()
list.push(1)
list.push(2)
list.push(3)
list.push(4)
list.push(5)
const int a = list.pop()
const int b = list.pop()
const int c = list.pop()
const int d = list.pop()
const int e = list.pop()
Console.write("\\{a}\\{b}\\{c}\\{d}\\{e}")
`,
			"list_push_pop_all",
			"54321",
		);

		batch.test(
			"push triggers resize",
			`
var List<int> list = List<int>()
list.push(1)
list.push(2)
list.push(3)
list.push(4)
list.push(5)
list.push(6)
list.push(7)
list.push(8)
list.push(9)
Console.write("\\{list.length}")
`,
			"list_resize",
			"9",
		);

		batch.test(
			"push and pop interleaved",
			`
var List<int> list = List<int>()
list.push(10)
const int a = list.pop()
list.push(20)
list.push(30)
const int b = list.pop()
Console.write("\\{a} \\{b}")
`,
			"list_interleaved",
			"10 30",
		);
	});

	describe("List length", () => {
		batch.test(
			"length tracks pushes and pops",
			`
var List<int> list = List<int>()
list.push(1)
list.push(2)
list.push(3)
Console.write("\\{list.length}")
const int x = list.pop()
Console.write("\\{list.length}")
`,
			"list_length",
			"32",
		);
	});

	describe("List of value structs", () => {
		// Regression: List<T> used the 8-byte Buffer `_int` primitives, so a
		// multi-field value struct read back as garbage / crashed. It now uses the
		// size-aware primitives (memcpy-based), backed by the monomorphizer
		// retyping `self`/param/body value nodes and the C backend emitting the
		// element struct's typedef to the header for by-value returns.
		const PT = `struct Pt {
  var int x
  var int y
}`;

		batch.test(
			"push and read back via at",
			`
${PT}
var List<Pt> pts = List<Pt>()
var Pt a = Pt(1, 2)
pts.push(a)
var Pt b = Pt(3, 4)
pts.push(b)
for i of 0 .. pts.length {
  var Pt p = pts.at(i)
  Console.write("\\{p.x},\\{p.y} ")
}
`,
			"list_struct_push_at",
			"1,2 3,4 ",
		);

		batch.test(
			"set replaces an element",
			`
${PT}
var List<Pt> pts = List<Pt>()
var Pt a = Pt(1, 1)
pts.push(a)
var Pt b = Pt(2, 2)
pts.push(b)
var Pt c = Pt(3, 3)
pts.push(c)
var Pt d = Pt(9, 9)
var int i = 1
if i >= 0 && i < pts.length {
  pts.set(i, d)
}
for i of 0 .. pts.length {
  var Pt p = pts.at(i)
  Console.write("\\{p.x},\\{p.y} ")
}
`,
			"list_struct_set",
			"1,1 9,9 3,3 ",
		);

		batch.test(
			"pop returns and removes the last element",
			`
${PT}
var List<Pt> pts = List<Pt>()
var Pt a = Pt(1, 1)
pts.push(a)
var Pt b = Pt(2, 2)
pts.push(b)
var Pt p = pts.pop()
Console.write("\\{p.x},\\{p.y} \\{pts.length}")
`,
			"list_struct_pop",
			"2,2 1",
		);

		// The PERF.md Part 5 idiom: an emit-style loop that builds an element,
		// mutates its fields, and pushes it. With a value-struct element this is
		// flat storage — no per-element malloc/free (codegen shape asserted in
		// test/perf_codegen.test.ts); this locks the behavior + leak-freedom on
		// both backends.
		batch.test(
			"construct/mutate/push in a hot loop (the PERF 2.5 idiom)",
			`
struct Op {
	var int kind = 0
	var int line = 0
}
var List<Op> ops = List<Op>()
var int line = 0
var int sum = 0
while line < 50 {
	var op = Op()
	op.kind = line % 4
	op.line = line
	ops.push(mv op)
	line += 1
}
for i of 0 .. ops.length {
	var Op op = ops.at(i)
	sum += op.kind + op.line
}
Console.write("\\{ops.length} \\{sum}")
`,
			"list_struct_perf_idiom",
			"50 1298",
		);
	});

	describe("List of mv value structs", () => {
		// Regression: Buffer<T> for a value struct T that owns heap data (e.g. a
		// string field) used to shallow-copy the struct into the slot, so the slot
		// and the source shared the string pointer. Buffer.#destroy freed only the
		// slab (not per-element), so the string leaked; and when the list was
		// returned from a function, the hoisted temps that owned the strings were
		// freed at the function's scope exit, leaving the caller reading freed
		// memory (use-after-free). The fix: the constructor strdup's string args
		// (so the struct field is always a heap copy), store deep-copies string
		// fields into the slot (independent copy), replace destroys the old slot
		// value before overwriting, and #destroy calls T_destroy per element. A
		// T_destroy is auto-generated for value structs with mv fields; struct
		// locals read from `.at()`/`.first()` are borrows (not destroyed, since the
		// slot owns the strings).
		const OWNING = `mv struct Person {
  mv string name
  var int age
}`;

		batch.test(
			"push/at with string fields",
			`
${OWNING}
var List<Person> people = List<Person>()
people.push(Person("Alice", 30))
people.push(Person("Bob", 25))
for i of 0 .. people.length {
  var Person p = people.at(i)
  Console.write("\\{p.name} \\{p.age} ")
}
`,
			"list_owning_push_at",
			"Alice 30 Bob 25 ",
		);

		batch.test(
			"returned from function (no use-after-free)",
			`
${OWNING}
func make_people = (out List<Person>) {
  var List<Person> people = List<Person>()
  people.push(Person("Alice", 30))
  people.push(Person("Bob", 25))
  return people
}
var List<Person> everyone = make_people()
for i of 0 .. everyone.length {
  var Person p = everyone.at(i)
  Console.write("\\{p.name} \\{p.age} ")
}
`,
			"list_owning_return",
			"Alice 30 Bob 25 ",
		);

		batch.test(
			"set replaces element (old value freed)",
			`
${OWNING}
var List<Person> people = List<Person>()
people.push(Person("Alice", 30))
people.push(Person("Bob", 25))
people.push(Person("Carol", 40))
var int i = 1
if i >= 0 && i < people.length {
  people.set(i, Person("Dave", 50))
}
for i of 0 .. people.length {
  var Person p = people.at(i)
  Console.write("\\{p.name} \\{p.age} ")
}
`,
			"list_owning_set",
			"Alice 30 Dave 50 Carol 40 ",
		);

		batch.test(
			"heap-allocated strings from concatenation",
			`
${OWNING}
func make_name = (string first, string last, out string) {
  return first + " " + last
}
var List<Person> people = List<Person>()
people.push(Person(make_name("Alice", "Smith"), 30))
people.push(Person(make_name("Bob", "Jones"), 25))
for i of 0 .. people.length {
  var Person p = people.at(i)
  Console.write("\\{p.name} ")
}
`,
			"list_owning_heap_strings",
			"Alice Smith Bob Jones ",
		);

		// Nested mv value struct: a value struct whose field is ANOTHER value
		// struct that owns a string. Previously this LEAKED on aarch64 (the outer
		// auto-destroy never called the inner struct's auto-generated _destroy) and
		// failed to compile on C (the inner struct's full typedef wasn't pulled
		// into the header, so `mv struct Outer { struct Inner inner; }` was an
		// incomplete type). Both fixed.
		batch.test(
			"nested mv value struct (push/at)",
			`
mv struct Inner {
  mv string text
}
mv struct Outer {
  var int n
  mv Inner inner
}
var List<Outer> xs = List<Outer>()
xs.push(Outer(1, Inner("a")))
xs.push(Outer(2, Inner("b")))
for i of 0 .. xs.length {
  var Outer o = xs.at(i)
  Console.write(o.inner.text)
}
`,
			"list_owning_nested",
			"ab",
		);

		batch.test(
			"nested mv value struct (set replaces — old freed)",
			`
mv struct Inner {
  mv string text
}
mv struct Outer {
  var int n
  mv Inner inner
}
var List<Outer> xs = List<Outer>()
xs.push(Outer(1, Inner("a")))
xs.push(Outer(2, Inner("b")))
xs.push(Outer(3, Inner("c")))
var int i = 1
if i >= 0 && i < xs.length {
  xs.set(i, Outer(9, Inner("X")))
}
for i of 0 .. xs.length {
  var Outer o = xs.at(i)
  Console.write(o.inner.text)
}
`,
			"list_owning_nested_set",
			"aXc",
		);

		// Outer { Mid mid } where Mid { Inner inner } where Inner { string }:
		// exercises the destroy + deep-copy recursion two levels deep.
		batch.test(
			"two-level nested mv value struct",
			`
mv struct Inner {
  mv string text
}
mv struct Mid {
  mv Inner inner
}
mv struct Outer {
  var int n
  mv Mid mid
}
var List<Outer> xs = List<Outer>()
xs.push(Outer(1, Mid(Inner("a"))))
xs.push(Outer(2, Mid(Inner("b"))))
for i of 0 .. xs.length {
  var Outer o = xs.at(i)
  Console.write(o.mid.inner.text)
}
`,
			"list_owning_nested_deep",
			"ab",
		);
	});

	describe("List<string>", () => {
		// Regression: a `List<string>` compiled but crashed at runtime on the
		// aarch64 backend (SIGABRT) and on cleanup. The monomorphized
		// `List<string>.at`/`.slice` bodies call `self.items.load(i)`, and
		// because the monomorphized body's `self.items` access node carries no
		// type, `value_is_owned_string` could not resolve `load` and fell back
		// to the conservative "owned heap string" classification. That marked
		// `.at`/`.slice` as heap-returning, so every call site freed the returned
		// `char*` — a borrow of the buffer's slot (or a static literal address) —
		// crashing on the free. The fix treats `.at`/`.first`/`.slice`/`load`
		// (without `owned_return`) as borrows in `value_is_owned_string`, mirroring
		// the C backend's `is_string_borrow`. `pop` (mv out T) stays owned.

		batch.test(
			"push and read back via at",
			`
var List<string> xs = List<string>()
xs.push("hello")
xs.push("world")
for i of 0 .. xs.length {
  Console.write(xs.at(i))
}
`,
			"list_string_push_at",
			"helloworld",
		);

		batch.test(
			"set replaces an element",
			`
var List<string> xs = List<string>()
xs.push("a")
xs.push("b")
var int i = 0
if i >= 0 && i < xs.length {
  xs.set(i, "X")
}
for i of 0 .. xs.length {
  Console.write(xs.at(i))
}
`,
			"list_string_set",
			"Xb",
		);

		// Two `.at` calls inside one `==` must each survive until the
		// comparison runs — neither is an owned temporary to free. Uses
		// loop-bounded indices so the access constraint discharges.
		batch.test(
			"at result used in a comparison (borrow not freed)",
			`
var List<string> xs = List<string>()
xs.push("x")
xs.push("x")
var bool same = false
for i of 0 .. xs.length {
  for j of 0 .. xs.length {
    if xs.at(i) == xs.at(j) {
      same = true
    }
  }
}
Console.write("\\{same}")
`,
			"list_string_at_compare",
			"true",
		);

		// Regression: `List<string>.pop` of an element that was `push`'d as a
		// bare literal previously crashed on the aarch64 backend (SIGABRT). `pop`
		// is `mv out T` (owned_return), so the caller anchors and frees the
		// result — but the Buffer<string> slot held a shallow copy of the literal
		// (a `char*` into rodata), so the free aborted. The aarch64 backend now
		// strdup's the `mv` result at the `pop` return (mirroring the C
		// backend), so the caller frees a fresh heap copy. Push/at/set/iterate
		// (the borrow paths) were always unaffected.

		batch.test(
			"pop a literal element",
			`
var List<string> xs = List<string>()
xs.push("hello")
xs.push("world")
const string a = xs.pop()
const string b = xs.pop()
Console.write(a)
Console.write(b)
`,
			"list_string_pop_literal",
			"worldhello",
		);

		batch.test(
			"pop a heap-string variable pushed by value",
			`
var string h = "ab" + "cd"
var List<string> xs = List<string>()
xs.push(mv h)
const string a = xs.pop()
Console.write(a)
`,
			"list_string_pop_heap",
			"abcd",
		);

		batch.test(
			"pop returned across a function boundary",
			`
func drain_last = (ref List<string> xs, out string) {
  return xs.pop()
}
var List<string> xs = List<string>()
xs.push("one")
xs.push("two")
const string r = drain_last(ref xs)
Console.write(r)
Console.write("\\{xs.length}")
`,
			"list_string_pop_across",
			"two1",
		);

		batch.test(
			"set then pop",
			`
var List<string> xs = List<string>()
xs.push("a")
xs.push("b")
var int i = 1
if i >= 0 && i < xs.length {
  xs.set(i, "B")
}
const string x = xs.pop()
Console.write(x)
`,
			"list_string_set_pop",
			"B",
		);

		// Regression: a heap-string element (from concatenation) that stays in the
		// list until it is destroyed must not leak. The slot owns an independent
		// heap copy (store strdup's), freed by #destroy (per-slot free + slab).
		// Previously #destroy freed only the slab, so the heap copy leaked.
		batch.test(
			"heap concat elements destroyed with the list (no leak)",
			`
var List<string> xs = List<string>()
xs.push("ab" + "cd")
xs.push("ef" + "gh")
xs.push("ij" + "kl")
for i of 0 .. xs.length {
  Console.write(xs.at(i))
}
`,
			"list_string_heap_destroy",
			"abcdefghijkl",
		);

		// Regression: a heap-string expression passed to `push` (a `mv T value`
		// param) must not leak the original. The buffer strdup's its own copy and
		// the caller retains + frees the original — ownership transfer of a string
		// arg would orphan it. Covered by the leak detector on both backends.
		batch.test(
			"heap concat pushed via expression (no leak)",
			`
func fill = (ref List<string> xs) {
  xs.push("xx" + "yy")
  xs.push("zz" + "ww")
}
var List<string> xs = List<string>()
fill(ref xs)
const string a = xs.pop()
Console.write(a)
`,
			"list_string_heap_push_expr",
			"zzww",
		);
	});

	describe("List<T> as a parameter / return type only", () => {
		// Regression: a generic container that appeared ONLY as a parameter or
		// return type — with no `List<T>()` construction elsewhere to trigger
		// monomorphization — lowered to a bare incomplete `struct List` in the
		// signature instead of `struct List_T`. Parameter/return/local-declaration
		// types now materialize their monomorphized form at check time.

		batch.test(
			"List<int> parameter type monomorphizes",
			`
func sum_list = (List<int> xs, out int) {
  var int total = 0
  var int i = 0
  while i < xs.length {
    total = total + xs.at(i)
    i = i + 1
  }
  return total
}

var List<int> nums = List<int>()
nums.push(10)
nums.push(20)
nums.push(30)
const int s = sum_list(nums)
Console.write("\\{s}")
`,
			"list_int_param_only",
			"60",
		);

		batch.test(
			"List<string> parameter type monomorphizes",
			`
func first_or = (List<string> xs, string fallback, out string) {
  if xs.length > 0 {
    const string t = xs.at(0)
    return t
  }
  return fallback
}

var List<string> names = List<string>()
names.push("alice")
names.push("bob")
const string r = first_or(names, "none")
Console.write(r)
`,
			"list_string_param_only",
			"alice",
		);

		batch.test(
			"out List<int> return type monomorphizes",
			`
func make_nums = (out List<int>) {
  var List<int> xs = List<int>()
  xs.push(7)
  xs.push(8)
  return xs
}

var List<int> r = make_nums()
Console.write("\\{r.length}")
`,
			"list_int_return_only",
			"2",
		);
	});

	describe("List copy", () => {
		// MEMORY.md names `.copy()` as the deep-copy escape hatch when a mv
		// struct (e.g. a `List<T>` field) must be extracted by value. The method
		// rebuilds the list element-by-element into a fresh `List<T>`: mv
		// element types (strings, mv value structs) get independent heap
		// copies (Buffer deep-copies on store). Class/trait element types are
		// rejected at check time — the copy would share the stored instances
		// (each list frees them on destroy — a double free); Nomen has no
		// auto-clone.

		batch.test(
			"int list copy is independent",
			`
var List<int> a = List<int>()
a.push(1)
a.push(2)
var List<int> b = a.copy()
a.push(3)
b.push(4)
Console.write("\\{a.length}")
Console.write("\\{b.length}")
for i of 0 .. a.length {
  Console.write("\\{a.at(i)}")
}
for i of 0 .. b.length {
  Console.write("\\{b.at(i)}")
}
`,
			"list_copy_int",
			"33123124",
		);

		batch.test(
			"string list copy deep-copies elements",
			`
var List<string> a = List<string>()
a.push("hello")
a.push("world")
// Each slot of the copy owns its own bytes: changing the source leaves it alone.
var b = a.copy()
if a.length > 0 {
  a.set(0, "changed")
}
for i of 0 .. b.length {
  Console.write("\\{b.at(i)} ")
}
for i of 0 .. a.length {
  Console.write("\\{a.at(i)} ")
}
`,
			"list_copy_string",
			"hello world changed world ",
			{ js: true },
		);

		batch.test(
			"mv value struct list copy deep-copies elements",
			`
mv struct Person {
  mv string name
  var int age
}
var List<Person> a = List<Person>()
a.push(Person("Alice", 30))
a.push(Person("Bob", 25))
// Person has a (synthesized) copy(), so each slot is rebuilt through it:
// the copy owns its own names.
var b = a.copy()
if a.length > 1 {
  a.set(1, Person("Carol", 40))
}
for i of 0 .. b.length {
  var Person p = b.at(i)
  Console.write("\\{p.name} ")
}
for i of 0 .. a.length {
  var Person p = a.at(i)
  Console.write("\\{p.name} ")
}
`,
			"list_copy_owning_struct",
			"Alice Bob Alice Carol ",
			{ js: true },
		);

		batch.test(
			"copy of nullable and array elements copies each value",
			`
var a = List<string?>()
a.push("x")
a.push(null)
a.push("y")
var b = a.copy()
a.set(0, "z")
for i of 0 .. b.length {
  Console.write("\\{b.at(i) ?? "-"} ")
}
var d = List<int[]>()
d.push([1, 2])
d.push([3])
var e = d.copy()
d.set(0, [9, 9, 9])
for r of e {
  Console.write("\\{r.length}.")
}
`,
			"list_copy_wrapped",
			"x - y 2.1.",
			{ js: true },
		);

		// The ROADBLOCKS "Copying a `mv List` field out by value" scenario:
		// extracting a mv List<T> field by value. `mv ... swap` takes
		// ownership; `.copy()` takes a deep copy and leaves the field intact.
		batch.test(
			"copy of a List field (the mv-field escape hatch)",
			`
mv struct Group {
  mv List<int> items = List<int>()
}
var Group g = Group()
g.items.push(1)
g.items.push(2)
g.items.push(3)
var List<int> run = g.items.copy()
g.items.push(4)
var int total = 0
for i of 0 .. run.length {
  total = total + run.at(i)
}
Console.write("\\{run.length} \\{g.items.length} \\{total}")
`,
			"list_copy_field",
			"3 4 6",
		);

		batch.test(
			"copy of an empty list",
			`
var List<int> a = List<int>()
var List<int> b = a.copy()
a.push(1)
Console.write("\\{a.length} \\{b.length}")
`,
			"list_copy_empty",
			"1 0",
		);

		test("List<class>.copy is rejected (would share instances)", () => {
			const input = `
mv struct Animal {
	var char letter
	func #destroy = (self) { Console.write(self.letter) }
}
var List<Animal> l = List<Animal>()
l.push(mv Animal('X'))
var List<Animal> c = l.copy()
`;
			const parsed = parse_with_imports(input);
			const err = parsed.errors.find((e) => e.message.includes("List<Animal>.copy()"));
			expect(err).toBeDefined();
			expect(err!.message).toContain("double free");
		});

		test("List<trait>.copy is rejected", () => {
			const input = `
trait Speaker { func speak = (self, out string) }
mv struct Dog : Speaker { func speak = (self, out string) { return "woof" } }
var List<Speaker> l = List<Speaker>()
l.push(mv Dog())
var List<Speaker> c = l.copy()
`;
			const parsed = parse_with_imports(input);
			const err = parsed.errors.find((e) => e.message.includes("List<Speaker>.copy()"));
			expect(err).toBeDefined();
		});
	});

	describe("List<T> as an explicit struct-field type", () => {
		// Regression: a generic container as an explicit struct-field type
		// (`mv struct Group { var List<int> items }`) used to emit the BARE generic
		// (`struct List *items`) in the synthesized `Group_init` signature on C —
		// an incomplete type the field assignment conflicted with. The ctor
		// signature now lowers to the monomorphized `struct List_int *`, and the
		// auto-init param for a non-defaulted mv-struct field is a `mv`
		// param (the init byte-copies the arg into the field, so ownership must
		// transfer — a plain by-value pass would leave the caller's variable and
		// the field co-mv the backing slab).

		batch.test(
			"construct with mv — field reads back on both backends",
			`
mv struct Group {
  mv List<int> items
}
var List<int> xs = List<int>()
xs.push(1)
xs.push(2)
var Group g = Group(mv xs)
var int total = 0
for i of 0 .. g.items.length {
  total = total + g.items.at(i)
}
Console.write("\\{g.items.length} \\{total}")
`,
			"list_field_mov_ctor",
			"2 3",
		);

		batch.test(
			"construct with a fresh list argument (implicit mv)",
			`
mv struct Group {
  mv List<int> items
}
var Group g = Group(List<int>())
g.items.push(7)
g.items.push(8)
Console.write("\\{g.items.length} \\{g.items.pop()}")
`,
			"list_field_fresh_ctor",
			"2 8",
		);

		batch.test(
			"mv-declared field still works with mv",
			`
mv struct Group {
  mv List<int> items
}
var List<int> xs = List<int>()
xs.push(5)
var Group g = Group(mv xs)
Console.write("\\{g.items.pop()}")
`,
			"list_field_mov_field",
			"5",
		);

		batch.test(
			"mv out of the field with swap revalidates it",
			`
mv struct Group {
  mv List<int> items = List<int>()
}
var Group g = Group()
g.items.push(1)
g.items.push(2)
var List<int> run = mv g.items swap List<int>()
run.push(3)
Console.write("\\{run.length} \\{g.items.length}")
`,
			"list_field_mov_swap",
			"3 0",
		);

		// `Wrapper<List<int>>` — a generic instantiated with a generic type
		// argument. The inner instantiation is materialized (`List_int`) and
		// the mono substitution carries the flattened name, so the mono's
		// fields/params reference a real struct (previously a check-time
		// rejection; before that, a checker hang).
		batch.test(
			"nested generic instantiation compiles and runs",
			`
mv struct Wrapper<T> {
	var T item
}
var List<int> xs = List<int>()
xs.push(9)
xs.push(8)
var Wrapper<List<int>> w = Wrapper<List<int>>(mv xs)
Console.write("\\{w.item.length} \\{w.item.pop()}")
`,
			"nested_generic_instantiation",
			"2 8",
		);

		// The defaulted-field construction takes no ctor param; the field's
		// default `List<int>()` is substituted to the flattened mono name.
		batch.test(
			"nested generic instantiation via a defaulted field",
			`
mv struct Wrapper<T> {
	var T item = List<int>()
}
var Wrapper<List<int>> w = Wrapper<List<int>>()
w.item.push(4)
Console.write("\\{w.item.pop()}")
`,
			"nested_generic_defaulted",
			"4",
		);

		// Wrapper<Wrapper<List<int>>> flattens all the way down
		// (Wrapper_Wrapper_List_int).
		batch.test(
			"doubly nested generic instantiation",
			`
mv struct Wrapper<T> {
	var T item
}
var List<int> xs = List<int>()
xs.push(3)
var Wrapper<List<int>> inner = Wrapper<List<int>>(mv xs)
var Wrapper<Wrapper<List<int>>> outer = Wrapper<Wrapper<List<int>>>(mv inner)
Console.write("\\{outer.item.item.pop()}")
`,
			"nested_generic_doubly",
			"3",
		);

		// Wrapper<List<int>> crossing function boundaries — instantiate
		// (check) + signature lowering (build) must flatten recursively.
		batch.test(
			"nested generic as a parameter and return type",
			`
mv struct Wrapper<T> {
	var T item
}
func fill = (out Wrapper<List<int>>) {
	var List<int> xs = List<int>()
	xs.push(6)
	return Wrapper<List<int>>(mv xs)
}
func first_of = (ref Wrapper<List<int>> w, out int) {
	return w.item.pop()
}
var Wrapper<List<int>> w = fill()
Console.write("\\{first_of(ref w)}")
`,
			"nested_generic_param_return",
			"6",
		);

		test("plain by-value constructor arg is rejected (missing mv)", () => {
			const input = `
mv struct Group {
  mv List<int> items
}
var List<int> xs = List<int>()
var Group g = Group(xs)
`;
			const parsed = parse_with_imports(input);
			const err = parsed.errors.find((e) => e.message.includes("Missing 'mv' keyword"));
			expect(err).toBeDefined();
			expect(err!.message).toContain("items");
		});

		test("copying a field into the constructor by value is rejected", () => {
			const input = `
mv struct Group {
  mv List<int> items
}
var Group a = Group(List<int>())
var Group b = Group(a.items)
`;
			const parsed = parse_with_imports(input);
			const err = parsed.errors.find((e) =>
				e.message.includes("cannot copy field 'items' into parameter 'items' by value"),
			);
			expect(err).toBeDefined();
		});

		// From a borrowed value (an owned local could: that is a partial move).
		test("bare mv out of a borrowed field into the constructor is rejected (needs swap)", () => {
			const input = `
mv struct Group {
  mv List<int> items
}
func regroup = (Group a) {
  var Group b = Group(mv a.items)
}
`;
			const parsed = parse_with_imports(input);
			const err = parsed.errors.find((e) =>
				e.message.includes("cannot mv 'items' out of struct by value"),
			);
			expect(err).toBeDefined();
		});
	});

	describe("list_contains", () => {
		// `List<T>.contains(v)` searches with the element's `==`: built-ins, enums,
		// and structs that define it (`#op_eq`, `Equatable`). An element type
		// without `==` is rejected at the call; its instantiation still compiles
		// (the body's `T_HAS_EQ` guard folds the search away).

		batch.test(
			"contains on strings, ints, enums, bitsets and Equatable structs",
			`import System

enum Color {
	case red
	case green
}

bitset Perm {
	case read
	case write
}

struct Pt: Equatable {
	var int x
	var int y
}

struct Plain {
	var int n
}

pub func main = () {
	var names = List<string>()
	names.push("a" + "1")
	names.push("b")
	var nums = List<int>()
	nums.push(3)
	nums.push(5)
	var colors = List<Color>()
	colors.push(Color.green)
	colors.set(0, Color.red)
	var perms = List<Perm>()
	perms.push(Perm.write)
	var pts = List<Pt>()
	pts.push(Pt(1, 2))
	var plains = List<Plain>()
	plains.push(Plain(1))
	Console.write_line("\\{names.contains("b")} \\{names.contains("a1")} \\{names.contains("z")}")
	Console.write_line("\\{nums.contains(5)} \\{nums.contains(4)}")
	Console.write_line("\\{colors.contains(Color.red)} \\{colors.contains(Color.green)} \\{perms.contains(Perm.write)}")
	Console.write_line("\\{pts.contains(Pt(1, 2))} \\{pts.contains(Pt(2, 1))} \\{plains.length}")
}
`,
			"list_contains",
			"true true false\ntrue false\ntrue false true\ntrue false 1\n",
			{ raw: true, js: true },
		);

		test("contains needs == on the element", () => {
			const parsed = parse_with_imports(`struct Plain {
	var int n
}
var plains = List<Plain>()
plains.push(Plain(1))
const has = plains.contains(Plain(1))`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"List<Plain>.contains() compares elements with '==', which 'Plain' doesn't define — declare '#op_eq' on it or conform it to 'Equatable'",
			]);
		});

		// The rule follows the `T_HAS_EQ` guard, not the name `contains` or `List`:
		// any generic method whose body guards a search with it needs `==` on that
		// type argument.
		test("a user generic guarding with T_HAS_EQ needs == too", () => {
			const parsed = parse_with_imports(`struct Plain {
	var int n
}
struct Box2<T> {
	var T a
	func holds = (self, T v, out bool) {
		if T_HAS_EQ {
			return self.a == v
		}
		return false
	}
}
const b = Box2<Plain>(Plain(1))
const has = b.holds(Plain(1))
const c = Box2<int>(3)
const yes = c.holds(3)`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Box2<Plain>.holds() compares elements with '==', which 'Plain' doesn't define — declare '#op_eq' on it or conform it to 'Equatable'",
			]);
		});
	});
});

describe("list_box_field", () => {
	const batch = output_batch("list_box_field");

	describe("List element Box fields", () => {
		// FOLLOWUP repro (2026-10-12): a List<Ship> whose element holds a
		// Box<Engine> field — load_T's deep-copy covered List/Buffer fields only,
		// so the element's Box came back shallow; the copy's scope-exit destroy
		// freed the slot's shared wrapper and the next use crashed (SIGTRAP, both
		// backends).
		batch.test(
			"at_or_panic loads an independent Box field",
			`
mv struct Engine {
  var int rpm
}

mv struct Ship {
  mv Box<Engine> engine
  mv string name
}

var List<Ship> ships = List<Ship>()
ships.push(Ship(Box<Engine>(Engine(42)), "Ada"))
var Ship s = ships.at_or_panic(0)
Console.write("\\{s.engine.rpm} \\{s.name}")
var Ship again = ships.at_or_panic(0)
Console.write("\\{again.engine.rpm} \\{again.name}")
`,
			"list_box_field_load",
			"42 Ada42 Ada",
		);

		batch.test(
			"storing a loaded element keeps both wrappers alive",
			`
mv struct Engine {
  var int rpm
}

mv struct Ship {
  mv Box<Engine> engine
  mv string name
}

var List<Ship> ships = List<Ship>()
ships.push(Ship(Box<Engine>(Engine(7)), "Bee"))
var Ship s = ships.at_or_panic(0)
s.engine.rpm = 99
var int i = 0
if i >= 0 && i < ships.length {
  ships.set(i, mv s)
}
var Ship check = ships.at_or_panic(0)
Console.write("\\{check.engine.rpm} \\{check.name}")
`,
			"list_box_field_roundtrip",
			"99 Bee",
		);

		// A `Box<string>` pointee: the wrapper owns its string bytes (the ctor
		// strdup'd them; the destroy frees them), so the clone must strdup too.
		batch.test(
			"Box<string> element field",
			`
mv struct Config {
  mv Box<string> label
  var int weight
}

var List<Config> configs = List<Config>()
configs.push(Config(Box<string>("alpha"), 1))
var Config c = configs.at_or_panic(0)
Console.write("\\{c.label} \\{c.weight}")
var Config again = configs.at_or_panic(0)
Console.write("\\{again.label} \\{again.weight}")
`,
			"list_box_string_pointee",
			"alpha 1alpha 1",
		);

		// A nested box (the pointee itself holds a `Box<T>` field): the clone
		// recurses through its own helper.
		batch.test(
			"nested Box pointee field",
			`
mv struct Inner {
  var int depth
}

mv struct Middle {
  mv Box<Inner> inner
}

mv struct Outer {
  mv Box<Middle> middle
  mv string tag
}

var List<Outer> outers = List<Outer>()
outers.push(Outer(Box<Middle>(Middle(Box<Inner>(Inner(3)))), "root"))
var Outer o = outers.at_or_panic(0)
Console.write("\\{o.middle.inner.depth} \\{o.tag}")
var Outer again = outers.at_or_panic(0)
Console.write("\\{again.middle.inner.depth} \\{again.tag}")
`,
			"list_box_nested_pointee",
			"3 root3 root",
		);
	});
});

describe("list_in_place_push", () => {
	const batch = output_batch("list_in_place_push");

	// The in-place construction guarantee, container-push tranche:
	// `items.push(parse(line))` constructs the parsed record directly into the
	// new slot (List.reserve, sret/pair-store into items.data[length], length
	// bump) — no `_param_N` temp home, no callee-side slot copy, no temp free.
	// The named-donor form (`const p = parse(line); items.push(p)`) keeps the
	// hoisted lowering; both spellings converge on the same semantics.

	describe("in-place push: string elements", () => {
		batch.test(
			"push of a call result reads back",
			`
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	items.push(fake_parse("x"))
	items.push(fake_parse("y"))
	Console.write("\\{items.pop()}\\{items.pop()}")
}
`,
			"inplace_push_string_readback",
			"yx",
			{ raw: true },
		);

		// LIFO pops appended: 11, 10, …, 0.
		batch.test(
			"push across the growth boundary",
			`
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	var int i = 0
	while i < 12; i += 1 {
		items.push(fake_parse("\\{i}"))
	}
	var string s = ""
	while items.length > 0 {
		s = s + items.pop()
	}
	Console.write(s)
}
`,
			"inplace_push_growth",
			"11109876543210",
			{ raw: true },
		);

		// The donor form with a single adjacent use gets the SAME in-place
		// lowering as the direct form: the declaration constructs into the
		// slot and the push is just the length bump.
		batch.test(
			"named donor converges on the in-place lowering",
			`
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	var p = fake_parse("k")
	items.push(mv p)
	Console.write("\\{items.pop()}")
}
`,
			"inplace_push_named_donor",
			"k",
			{ raw: true },
		);

		batch.test(
			"donor with a struct element lands in the slot",
			`
import System

mv struct Vec {
	var int x
	var int y
}

func make_vec = (int x, int y, out Vec) {
	return Vec(x, y)
}

pub func main = (Init init) {
	var List<Vec> vs = List<Vec>()
	var v = make_vec(3, 9)
	vs.push(mv v)
	mv Vec w = vs.pop()
	Console.write("\\{w.x},\\{w.y}")
}
`,
			"inplace_push_donor_struct",
			"3,9",
			{ raw: true },
		);

		// `fake_int(i)` is a nested call (a `bl` mid-argument-build — the
		// preset sret destination must be re-established) and `i * 10` an op
		// tree. The construct lands in the slot: 6, 30.
		batch.test(
			"op-tree and nested-call arguments under a struct sret",
			`
import System

func fake_int = (int k, out int) {
	return k * 2
}

mv struct Vec {
	var int x
	var int y
}

func make_vec = (int x, int y, out Vec) {
	return Vec(x, y)
}

pub func main = (Init init) {
	var List<Vec> vs = List<Vec>()
	var int i = 3
	vs.push(make_vec(fake_int(i), i * 10))
	mv Vec v = vs.at_or_panic(0)
	Console.write("\\{v.x},\\{v.y}")
}
`,
			"inplace_push_op_args",
			"6,30",
			{ raw: true },
		);

		batch.test(
			"string concat argument constructs in place",
			`
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	items.push(fake_parse("ab" + "cd"))
	Console.write("\\{items.at_or_panic(0)}")
}
`,
			"inplace_push_concat_arg",
			"abcd",
			{ raw: true },
		);
	});

	describe("in-place push: checker gating", () => {
		test("donor with a second use keeps the ordinary lowering", async () => {
			const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	var List<string> echo = List<string>()
	var p = fake_parse("k")
	items.push(mv p)
	echo.push(mv p)
	Console.write("\\{items.length}\\{echo.length}")
}
`;
			// A second `mv p` is a use-after-move — the ordinary ownership rules
			// reject the shape, so this asserts the diagnosis rather than output.
			const parsed = parse_raw(input);
			expect(parsed.errors.length).toBeGreaterThan(0);
		});

		batch.test(
			"method-call argument (pop) keeps the hoisted lowering",
			`
import System

pub func main = (Init init) {
	var List<string> items = List<string>()
	items.push("a")
	items.push("b")
	items.push(items.pop())
	const c = items.pop()
	const d = items.pop()
	Console.write("\\{c}\\{d}\\{items.length}")
}
`,
			"inplace_push_pop_arg",
			"ba0",
			{ raw: true },
		);

		// Scalar elements are excluded from the in-place shape (nothing to
		// elide) — the ordinary hoisted lowering must keep working.
		batch.test(
			"scalar pushes keep the ordinary lowering",
			`
import System

func fake_int = (int k, out int) {
	return k * 2
}

pub func main = (Init init) {
	var List<int> nums = List<int>()
	nums.push(fake_int(21))
	const n = nums.pop()
	Console.write("\\{n}")
}
`,
			"inplace_push_scalar_excluded",
			"42",
			{ raw: true },
		);
	});

	describe("in-place push: value-struct elements (sret into the slot)", () => {
		batch.test(
			"struct with a string field lands in the slot and survives",
			`
import System

mv struct Rec {
	mv string name
	var int n
}

func make_rec = (string s, int k, out Rec) {
	return Rec(mv s.copy(), k)
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	recs.push(make_rec("a", 1))
	recs.push(make_rec("b", 2))
	recs.push(make_rec("c", 3))
	mv Rec r3 = recs.pop()
	mv Rec r2 = recs.pop()
	mv Rec r1 = recs.pop()
	Console.write("\\{r1.name}\\{r2.n}\\{r3.name}\\{r1.n}")
}
`,
			"inplace_push_struct_slot",
			"a2c1",
			{ raw: true },
		);

		// Two pops: v = (8, 64) is the last push, w = (7, 49) precedes it;
		// seven elements remain.
		batch.test(
			"plain int-field struct grows across the boundary",
			`
import System

mv struct Vec {
	var int x
	var int y
}

func make_vec = (int x, int y, out Vec) {
	return Vec(x, y)
}

pub func main = (Init init) {
	var List<Vec> vs = List<Vec>()
	var int i = 0
	while i < 9; i += 1 {
		vs.push(make_vec(i, i * i))
	}
	mv Vec v = vs.pop()
	mv Vec w = vs.pop()
	Console.write("\\{vs.length}:\\{v.x},\\{v.y},\\{w.x}")
}
`,
			"inplace_push_vec_growth",
			"7:8,64,7",
			{ raw: true },
		);
	});

	describe("in-place push: lowering shape", () => {
		test("the bumped count is the field push's declared effect names", () => {
			// The lowering bumps whatever field `out: self.<field> += 1` names,
			// not a field assumed to be called `length`.
			const input = `
struct Bag {
	var int count = 0
	func push = (ref self, int v, out: self.count += 1) {
		self.count += 1
	}
	func pop = (ref self, out: self.count -= 1) {
		self.count -= 1
	}
}
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([]);
			const bag = parsed.root.statements.find(
				(n) => (n as unknown as { name?: string }).name === "Bag",
			) as unknown as { functions: FunctionNode[] };
			const push = bag.functions.find((f) => f.name === "push")!;
			const pop = bag.functions.find((f) => f.name === "pop")!;
			expect(bumped_count_field(push)).toBe("count");
			expect(bumped_count_field(pop)).toBeUndefined();
		});

		test("a struct that holds a function is made in the slot", () => {
			const parsed = parse_raw(`
import System
func dbl = (int n, out int) {
	return n * 2
}
struct Rule {
	var func (int, out int) f
}
pub func main = () {
	var rules = List<Rule>()
	rules.push(Rule(dbl))
}
`);
			expect(parsed.errors).toEqual([]);
			const { code } = build(parsed.root, { arch: "c" });
			expect(code).toMatch(/List_Rule_append_slot_ptr\(&rules\) = Rule_init\(/);
		});

		test("C backend reserves and constructs into the slot, no temp", async () => {
			const input = `
import System
func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	items.push(fake_parse("x"))
	Console.write("\\{items.pop()}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const at = code.indexOf("List_string_reserve(&items");
			expect(at).toBeGreaterThan(0);
			// The push statement is reserve → construct-into-slot → length bump.
			expect(code).toContain(
				"*( nomen_string*)(unsigned long long)List_string_append_slot_ptr(&items)",
			);
			expect(code).toMatch(/append_slot_ptr\(&items\) = \w*fake_parse\(/);
			expect(code).toContain("items.length += 1L");
			// No call site takes the hoisted push: the mono'd push body label may
			// be emitted, but nothing calls it.
			expect(code).not.toContain("List_string_push(&items");
			// The in-place sequence carries no temp home and no temp free.
			const seq = code.slice(at, code.indexOf("items.length += 1L", at) + 18);
			expect(seq).not.toContain("_param_");
			expect(seq).not.toContain("List_string_push");
		});

		test("C backend elides the donor binding entirely", async () => {
			const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	var p = fake_parse("x")
	items.push(mv p)
	Console.write("\\{items.pop()}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const at = code.indexOf("List_string_reserve(&items");
			expect(at).toBeGreaterThan(0);
			// The declaration constructs into the slot; the binding itself never
			// materializes (no declaration, no temp, no auto-free), and the push
			// statement is the length bump alone.
			expect(code).toMatch(/append_slot_ptr\(&items\) = \w*fake_parse\(/);
			expect(code).not.toMatch(/nomen_string p =/);
			expect(code).not.toContain("List_string_push(&items");
			const seq = code.slice(at, code.indexOf("items.length += 1L", at) + 18);
			expect(seq).not.toContain("_param_");
		});

		test("aarch64 backend reserves, spills the slot, stores the pair", async () => {
			const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	items.push(fake_parse("x"))
	Console.write("\\{items.pop()}")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			// The mono'd push body also calls reserve (its own reserve(1)); the
			// in-place site is the occurrence whose sequence stores the result
			// pair through the spilled slot address.
			let at = -1;
			let seq = "";
			for (
				let pos = code.indexOf("bl _List_string_reserve");
				pos >= 0;
				pos = code.indexOf("bl _List_string_reserve", pos + 1)
			) {
				const window = code.slice(pos, pos + 420);
				if (window.includes("stp x0, x1, [x10]")) {
					at = pos;
					seq = window;
					break;
				}
			}
			expect(at).toBeGreaterThan(0);
			// The in-place sequence: slot address from the container's
			// append_slot_ptr, spilled, the result pair stored through it, the
			// length bumped.
			expect(seq).toContain("str x0, [x29, #");
			expect(seq).not.toContain("bl _List_string_push");
			expect(seq).not.toContain("_param_");
		});

		test("aarch64 backend elides the donor binding entirely", async () => {
			const input = `
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var List<string> items = List<string>()
	var p = fake_parse("x")
	items.push(mv p)
	Console.write("\\{items.pop()}")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			// The donor declaration's construct sequence exists (reserve, spill,
			// pair store); the mono'd push is never called, and the length bump
			// re-derives the receiver afterwards. The mono'd push body's own
			// reserve(1) also appears — the donor site is the occurrence whose
			// window stores the result pair through the spilled slot address.
			let at = -1;
			for (
				let pos = code.indexOf("bl _List_string_reserve");
				pos >= 0;
				pos = code.indexOf("bl _List_string_reserve", pos + 1)
			) {
				const window = code.slice(pos, pos + 400);
				if (window.includes("stp x0, x1, [x10]")) {
					at = pos;
					break;
				}
			}
			expect(at).toBeGreaterThan(0);
			const donor_seq = code.slice(at, at + 400);
			expect(donor_seq).toContain("stp x0, x1, [x10]");
			const bump = code.indexOf("add x10, x10, #1", at);
			expect(bump).toBeGreaterThan(at);
			expect(code.slice(bump, bump + 40)).toMatch(/str x10, \[x(0|9), #/);
			// Scope the negatives to main's own body: the mono'd List_string_copy
			// body legitimately calls the mono'd push elsewhere in the TU.
			const main_start = code.indexOf("\n_main:\n");
			const main_body = code.slice(main_start, code.indexOf(".p2align", main_start));
			expect(main_body).not.toContain("bl _List_string_push");
			expect(main_body).not.toMatch(/_param_\d+ = main_fake_parse/);
		});
	});

	describe("in-place push: constructor arguments (the dominant excluded shape)", () => {
		// The constructor writes straight into the container's fresh slot: no
		// `_param_N` temp, no push-callee copy, no temp teardown. Every slot
		// owns its own heap string (each ctor strdups its seed).
		batch.test(
			"ctor push with a string field lands in the slot and survives",
			`
import System

mv struct Rec {
	mv string name
	var int n
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	recs.push(Rec("a", 1))
	recs.push(Rec("b", 2))
	recs.push(Rec("c", 3))
	mv Rec r3 = recs.pop()
	mv Rec r1 = recs.at_or_panic(0)
	Console.write("\\{r1.name}\\{r1.n}\\{r3.name}\\{r3.n}")
}
`,
			"inplace_push_ctor_slot",
			"a1c3",
			{ raw: true },
		);

		// 40 zero-arg ctor pushes cross the growth boundary; every slot owns
		// fresh ctor defaults, and the popped node reads them back.
		batch.test(
			"zero-arg ctor pushes (the JsonNode pool shape)",
			`
import System

mv struct Node {
	var kind = 0
	mv text = ""
	var int child = -1
}

pub func main = (Init init) {
	var List<Node> pool = List<Node>()
	var int i = 0
	while i < 40; i += 1 {
		pool.push(Node())
	}
	mv Node m = pool.pop()
	Console.write("\\{pool.length}:\\{m.kind}:\\{m.child}:\\{pool.at_or_panic(0).kind}")
}
`,
			"inplace_push_ctor_zero_arg",
			"39:0:-1:0",
			{ raw: true },
		);

		// A nested scalar call (`bl` mid-argument-build) and an op tree —
		// the preset destination must survive both: 6, 30.
		batch.test(
			"computed ctor arguments construct in place",
			`
import System

func fake_int = (int k, out int) {
	return k * 2
}

mv struct Vec {
	var int x
	var int y
}

pub func main = (Init init) {
	var List<Vec> vs = List<Vec>()
	var int i = 3
	vs.push(Vec(fake_int(i), i * 10))
	mv Vec v = vs.at_or_panic(0)
	Console.write("\\{v.x},\\{v.y}")
}
`,
			"inplace_push_ctor_computed",
			"6,30",
			{ raw: true },
		);

		batch.test(
			"plain-field ctor pushes across the growth boundary",
			`
import System

mv struct Vec {
	var int x
	var int y
}

pub func main = (Init init) {
	var List<Vec> vs = List<Vec>()
	var int i = 0
	while i < 9; i += 1 {
		vs.push(Vec(i, i * i))
	}
	mv Vec v = vs.pop()
	mv Vec w = vs.pop()
	Console.write("\\{vs.length}:\\{v.x},\\{v.y},\\{w.x}")
}
`,
			"inplace_push_ctor_growth",
			"7:8,64,7",
			{ raw: true },
		);

		batch.test(
			"donor form with a ctor initializer converges on the in-place lowering",
			`
import System

mv struct Rec {
	mv string name
	var int n
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	var p = Rec("k", 5)
	recs.push(mv p)
	recs.push(Rec("j", 6))
	Console.write("\\{recs.at_or_panic(0).name}\\{recs.at_or_panic(0).n}\\{recs.at_or_panic(1).name}")
}
`,
			"inplace_push_ctor_donor",
			"k5j",
			{ raw: true },
		);

		// `src.copy()` is an access (a method call) — the argument tree gate
		// rejects the in-place shape and the ordinary hoisted lowering runs.
		// Both pushes must still read back exactly.
		batch.test(
			"a ctor argument that fails the arg-tree gate keeps the hoisted lowering",
			`
import System

mv struct Rec {
	mv string name
	var int n
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	const src = "a"
	recs.push(Rec(src.copy(), 1))
	recs.push(Rec("b", 2))
	mv Rec r1 = recs.pop()
	mv Rec r0 = recs.pop()
	Console.write("\\{r0.name}\\{r0.n}\\{r1.name}\\{r1.n}")
}
`,
			"inplace_push_ctor_fallback",
			"a1b2",
			{ raw: true },
		);

		batch.test(
			"a custom #init constructor constructs in place",
			`
import System

mv struct Tagged {
	mv string label
	var int n

	func #init = (ref self, mv string l, int k) {
		self.label = mv l
		self.n = k * 2
	}
}

pub func main = (Init init) {
	var List<Tagged> tags = List<Tagged>()
	tags.push(Tagged("t", 21))
	mv Tagged t = tags.pop()
	Console.write("\\{t.label}:\\{t.n}")
}
`,
			"inplace_push_ctor_custom_init",
			"t:42",
			{ raw: true },
		);

		test("C backend constructs the ctor into the slot, no temp and no push call", async () => {
			const input = `
import System

mv struct Rec {
	mv string name
	var int n
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	recs.push(Rec("a", 1))
	Console.write("\\{recs.pop().name}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const at = code.indexOf("List_Rec_reserve(&recs");
			expect(at).toBeGreaterThan(0);
			// The push statement is reserve → ctor-into-slot → length bump.
			expect(code).toMatch(
				/\*\( struct Rec\*\)\(unsigned long long\)List_Rec_append_slot_ptr\(&recs\) = Rec_init\(/,
			);
			expect(code).toContain("recs.length += 1L");
			// The hoisted lowering is gone: no temp home, no push-callee call.
			const seq = code.slice(at, code.indexOf("recs.length += 1L", at) + 18);
			expect(seq).not.toContain("_param_");
			expect(seq).not.toContain("List_Rec_push");
		});

		test("aarch64 backend constructs into the slot address", async () => {
			const input = `
import System

mv struct Rec {
	mv string name
	var int n
}

pub func main = (Init init) {
	var List<Rec> recs = List<Rec>()
	recs.push(Rec("a", 1))
	Console.write("\\{recs.pop().name}")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			// Pins the real calls: tiny leaf inlining would splice them.
			set_leaf_call_inline_enabled(false);
			const result = build(parsed.root, { arch: "aarch64" });
			set_leaf_call_inline_enabled(true);
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const main_start = code.indexOf("\n_main:\n");
			const main_body = code.slice(main_start, code.indexOf(".p2align", main_start));
			// The in-place sequence: reserve, the slot address kept in a spare
			// register, the ctor called on it, the length bump.
			expect(main_body).toContain("bl _List_Rec_reserve");
			expect(main_body).toContain("bl _List_Rec_append_slot_ptr");
			expect(main_body).toMatch(/mov (x\d+), x0\n[\s\S]*?mov x0, \1\nbl Rec_init/);
			expect(main_body).toContain("add x10, x10, #1");
			// The hoisted lowering is gone.
			expect(main_body).not.toContain("bl _List_Rec_push");
			expect(main_body).not.toContain("_param_");
		});
	});

	describe("in-place push: StableList (chunked storage)", () => {
		// 300 pushes cross chunk 0 (256 slots) into the directory slabs —
		// the append_slot_ptr path — and audit mode polices every slot.
		batch.test(
			"string pushes read back across the chunk-0 boundary",
			`
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var StableList<string> items = StableList<string>()
	var int i = 0
	while i < 300; i += 1 {
		items.push(fake_parse("\\{i}"))
	}
	Console.write("\\{items.at_or_panic(0)}\\{items.at_or_panic(299)}\\{items.length}")
}
`,
			"inplace_slist_growth",
			"0299300",
			{ raw: true },
		);

		// Slot 0 was pushed before the directory ever grew; slot 257 lives in
		// a directory slab — both must read back exactly.
		batch.test(
			"first and middle slots survive directory growth",
			`
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var StableList<string> items = StableList<string>()
	items.push(fake_parse("first"))
	var int i = 1
	while i < 300; i += 1 {
		items.push(fake_parse("x"))
	}
	Console.write("\\{items.at_or_panic(0)}\\{items.at_or_panic(257)}\\{items.length}")
}
`,
			"inplace_slist_slots",
			"firstx300",
			{ raw: true },
		);

		batch.test(
			"named donor on a StableList lands in the slot",
			`
import System

func fake_parse = (string line, out string) {
	return line.copy()
}

pub func main = (Init init) {
	var StableList<string> items = StableList<string>()
	var p = fake_parse("s")
	items.push(mv p)
	items.push(fake_parse("t"))
	Console.write("\\{items.at_or_panic(0)}\\{items.at_or_panic(1)}")
}
`,
			"inplace_slist_donor",
			"st",
			{ raw: true },
		);

		batch.test(
			"struct elements land in chunk slots",
			`
import System

mv struct Vec {
	var int x
	var int y
}

func make_vec = (int x, int y, out Vec) {
	return Vec(x, y)
}

pub func main = (Init init) {
	var StableList<Vec> vs = StableList<Vec>()
	var int i = 0
	while i < 260; i += 1 {
		vs.push(make_vec(i, i + 1))
	}
	mv Vec v = vs.at_or_panic(259)
	Console.write("\\{vs.length}:\\{v.x},\\{v.y}")
}
`,
			"inplace_slist_struct",
			"260:259,260",
			{ raw: true },
		);
	});

	describe("in-place push: return-side NRVO (container returns)", () => {
		{
			const input = `
import System

func make_two = (out List<string>) {
	var items = List<string>()
	items.push("first")
	items.push("second")
	return items
}

func build = (out List<string>) {
	var items = make_two()
	return items
}

pub func main = (Init init) {
	var result = build()
	Console.write("\\{result.at_or_panic(0)}\\{result.at_or_panic(1)}\\{result.length}")
}
`;
			batch.test(
				"a returned binding constructs in the caller's variable",
				input,
				"nrvo_return_list",
				"firstsecond2",
				{ raw: true },
			);
			test("a returned binding constructs in the caller's variable (checks)", () => {
				// Every return of `build` is a bare `return items` and items is read
				// nowhere else — the pure-transfer shape: the binding constructs in
				// the caller's variable and the returns copy nothing.
				default_platform;
				// C shape: the binding IS `_return_val` (constructed once, no local
				// `items`, no copy at the return).
				const parsed = parse_raw(input);
				const result = build(parsed.root, { arch: "c" });
				expect(result.errors ?? []).toEqual([]);
				const code = result.code ?? "";
				expect(code).toContain("struct List_string _return_val = make_two();");
				const fn_start = code.indexOf("struct List_string build()");
				const fn = code.slice(fn_start, code.indexOf("\n}\n", fn_start));
				expect(fn).toContain("struct List_string _return_val = make_two();");
				expect(fn).not.toContain("_return_val = items;");
				expect(fn).not.toContain("items");
			});
		}

		batch.test(
			"multiple returns of the same binding stay NRVO'd",
			`
import System

func build = (int n, out List<int>) {
	var items = List<int>()
	if n > 0 {
		items.push(n)
		return items
	}
	items.push(0)
	return items
}

pub func main = (Init init) {
	var a = build(5)
	var b = build(0)
	Console.write("\\{a.at_or_panic(0)}\\{b.at_or_panic(0)}")
}
`,
			"nrvo_return_multi",
			"50",
			{ raw: true },
		);

		// items is READ inside build (the length print) — the return copies;
		// both behaviors are identical, so this pins the fallback's runtime.
		batch.test(
			"a binding with other reads keeps the ordinary lowering",
			`
import System

func build = (out List<int>) {
	var items = List<int>()
	items.push(7)
	Console.write("\\{items.length}")
	return items
}

pub func main = (Init init) {
	var result = build()
	Console.write("\\{result.at_or_panic(0)}")
}
`,
			"nrvo_return_other_reads",
			"17",
			{ raw: true },
		);
	});

	describe("in-place push: checker gating", () => {
		test("a program with no push-of-call sites checks clean", async () => {
			const parsed = parse_with_imports(`
func main = () {
	var List<string> items = List<string>()
	items.push("x")
	const s = items.pop()
	Console.write(s)
}
`);
			expect(parsed.errors).toEqual([]);
		});
	});

	describe("in-place push: field-path receivers (the JsonTree.alloc_node shape)", () => {
		// The method receiver's field is the container: the ctor constructs
		// straight into `self.nodes`' fresh slot (the JsonTree.alloc_node
		// pool shape), audit-clean — every slot owns its ctor seed.
		batch.test(
			"self-list ctor push lands in the slot and survives",
			`
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()

	func add = (ref self, out int) {
		self.nodes.push(Node())
		self.nodes.push(Node())
		return self.nodes.length - 1
	}
}

pub func main = (Init init) {
	var Tree t = Tree()
	var int i = t.add()
	Console.write("\\{i}:\\{t.nodes.at_or_panic(1).kind}:\\{t.nodes.at_or_panic(0).text}")
}
`,
			"inplace_push_field_path_ctor",
			"1:0:",
			{ raw: true },
		);

		// 12 pushes cross List's growth boundary through the field-path
		// receiver; LIFO pops read every slot's own buffer back.
		batch.test(
			"field-path string push through a producer reads back across growth",
			`
import System

func dup_str = (string s, out string) {
	return s.copy()
}

mv struct Log {
	mv lines = List<string>()

	func record = (ref self, string s) {
		self.lines.push(dup_str(s))
	}
}

pub func main = (Init init) {
	var Log log = Log()
	var int i = 0
	while i < 12; i += 1 {
		log.record("\\{i}")
	}
	var string all = ""
	while log.lines.length > 0 {
		all = all + log.lines.pop()
	}
	Console.write(all)
}
`,
			"inplace_push_field_path_growth",
			"11109876543210",
			{ raw: true },
		);

		// The donor stamps carry the field path: the declaration constructs
		// into the field container's slot and the push is the length bump —
		// the same convergence the bare-local donor form got. The moved
		// donor is destroyed exactly once and the slots read back.
		batch.test(
			"field-path donor form converges on the in-place lowering",
			`
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()

	func add = (ref self, out int) {
		var Node p = Node()
		self.nodes.push(mv p)
		self.nodes.push(Node())
		return self.nodes.length - 1
	}
}

pub func main = (Init init) {
	var Tree t = Tree()
	var int i = t.add()
	Console.write("\\{i}:\\{t.nodes.at_or_panic(0).kind}:\\{t.nodes.at_or_panic(1).text}")
}
`,
			"inplace_push_field_path_donor",
			"1:0:",
			{ raw: true },
		);

		// The root need not be `self`: a local value-struct holder's field
		// is the container, and nothing the splice runs can rebind it.
		batch.test(
			"a local field path pushes in place",
			`
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()
}

pub func main = (Init init) {
	var Tree t = Tree()
	t.nodes.push(Node())
	t.nodes.push(Node())
	Console.write("\\{t.nodes.length}:\\{t.nodes.at_or_panic(1).kind}:\\{t.nodes.at_or_panic(0).text}")
}
`,
			"inplace_push_field_path_local",
			"2:0:",
			{ raw: true },
		);

		// The transparent Box rewrite spells the chain `engine.__value.events`:
		// the wrapper pointer loads (class hop), `__value` is inline in the
		// pointee (add hop), and the ctor constructs into the shared list's
		// fresh slot. Audit on: the shared engine's slots are freed once.
		batch.test(
			"a Box field hop pushes in place (the shared-container shape)",
			`
import System

func dup_str = (string s, out string) {
	return s.copy()
}

mv struct Engine {
	mv events = List<string>()
}

mv struct App {
	mv engine = Box<Engine>(Engine())

	func run = (ref self) {
		self.engine.events.push(dup_str("e1"))
		self.engine.events.push(dup_str("e2"))
	}
}

pub func main = (Init init) {
	var App a = App()
	a.run()
	Console.write("\\{a.engine.events.at_or_panic(0)}\\{a.engine.events.at_or_panic(1)}\\{a.engine.events.length}")
}
`,
			"inplace_push_field_path_box",
			"e1e22",
			{ raw: true },
		);

		// The intermediate hop is a MATERIALIZED generic instance
		// (`Holder_string`): the walk resolves the mono's layout, so the
		// ctor-pushed string lands in the inner list's slot directly.
		batch.test(
			"a generic-owner field hop pushes in place",
			`
import System

func dup_str = (string s, out string) {
	return s.copy()
}

mv struct Holder<T> {
	var items = List<T>()
}

mv struct Bag {
	mv hold = Holder<string>()

	func add = (ref self, string s) {
		self.hold.items.push(dup_str(s))
	}
}

pub func main = (Init init) {
	var Bag b = Bag()
	b.add("a")
	b.add("b")
	Console.write("\\{b.hold.items.at_or_panic(0)}\\{b.hold.items.at_or_panic(1)}")
}
`,
			"inplace_push_field_path_generic",
			"ab",
			{ raw: true },
		);

		test("C backend constructs the field-path donor into the slot", async () => {
			const input = `
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()

	func add = (ref self, out int) {
		var Node p = Node()
		self.nodes.push(mv p)
		return self.nodes.length - 1
	}
}

pub func main = (Init init) {
	var Tree t = Tree()
	var int i = t.add()
	Console.write("\\{i}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const at = code.indexOf("Tree_add(");
			expect(at).toBeGreaterThan(0);
			const end = code.indexOf("\n}\n", at);
			const seq = code.slice(at, end);
			// The declaration constructs into the field container's slot; the
			// binding never materializes and the push is the length bump alone.
			expect(seq).toContain("List_Node_reserve(&self->nodes, 1L)");
			expect(seq).toContain(
				"*( struct Node*)(unsigned long long)List_Node_append_slot_ptr(&self->nodes) = Node_init()",
			);
			expect(seq).toContain("self->nodes.length += 1L");
			expect(seq).not.toMatch(/struct Node p =/);
			expect(seq).not.toContain("List_Node_push(&self->nodes");
		});

		test("C backend spells the Box hop receiver", async () => {
			const input = `
import System

func dup_str = (string s, out string) {
	return s.copy()
}

mv struct Engine {
	mv events = List<string>()
}

mv struct App {
	mv engine = Box<Engine>(Engine())

	func run = (ref self) {
		self.engine.events.push(dup_str("e1"))
	}
}

pub func main = (Init init) {
	var App a = App()
	a.run()
	Console.write("\\{a.engine.events.at_or_panic(0)}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const at = code.indexOf("App_run(");
			expect(at).toBeGreaterThan(0);
			const end = code.indexOf("\n}\n", at);
			const seq = code.slice(at, end);
			// Wrapper pointer (`->`) then inline pointee storage (`.`).
			expect(seq).toContain("List_string_reserve(&self->engine->__value.events, 1L)");
			expect(seq).toContain("List_string_append_slot_ptr(&self->engine->__value.events) = ");
			expect(seq).toContain("self->engine->__value.events.length += 1L");
			expect(seq).not.toContain("List_string_push(&self->engine");
			expect(seq).not.toContain("_param_");
		});

		test("aarch64 backend loads the Box hop's wrapper pointer", async () => {
			const input = `
import System

func dup_str = (string s, out string) {
	return s.copy()
}

mv struct Engine {
	mv events = List<string>()
}

mv struct App {
	mv engine = Box<Engine>(Engine())

	func run = (ref self) {
		self.engine.events.push(dup_str("e1"))
	}
}

pub func main = (Init init) {
	var App a = App()
	a.run()
	Console.write("\\{a.engine.events.at_or_panic(0)}")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			// Pins the real calls: tiny leaf inlining would splice them.
			set_leaf_call_inline_enabled(false);
			const result = build(parsed.root, { arch: "aarch64" });
			set_leaf_call_inline_enabled(true);
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const start = code.indexOf("\nApp_run:\n");
			const end = code.indexOf(".return_App_run:", start);
			const seq = code.slice(start, end);
			// The class hop LOADS the wrapper pointer the engine field holds
			// (offset 8); the inline hops sum (`__value` at 0 — the Box wrapper
			// is headerless — + `events` at 8). The first hop may read self
			// from x0, the register x19 was copied from.
			expect(seq).toMatch(
				/ldr x0, \[x(?:19|0), #8\]\nadd x0, x0, #8\nmov x1, #1\nbl _List_string_reserve/,
			);
			expect(seq).toContain("ldr x0, [x19, #8]\nadd x0, x0, #8\nbl _List_string_append_slot_ptr");
			expect(seq).toContain("ldr x9, [x19, #8]\nadd x9, x9, #8");
			expect(seq).toContain("str x10, [x9, #8]");
			expect(seq).not.toContain("bl _List_string_push");
			expect(seq).not.toContain("_param_");
		});

		// The store tranche shares the receiver gate: `self.slots.set(i,
		// make(i))` constructs the producer's result straight into the field
		// container's slot (the displaced seed reclaimed first).
		batch.test(
			"field-path store lands in the slot (the set sibling)",
			`
import System

func make = (int k, out string) {
	return "v\\{k}"
}

mv struct Store {
	mv slots = List<string>()

	func fill = (ref self) {
		var int i = 0
		while i < self.slots.length; i += 1 {
			self.slots.set(i, make(i))
		}
	}
}

pub func main = (Init init) {
	var Store s = Store()
	s.slots.push("a")
	s.slots.push("b")
	s.slots.push("c")
	s.fill()
	Console.write("\\{s.slots.at_or_panic(0)}\\{s.slots.at_or_panic(2)}\\{s.slots.length}")
}
`,
			"inplace_store_field_path",
			"v0v23",
			{ raw: true },
		);

		test("C backend spells the field-path receiver through self", async () => {
			const input = `
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()

	func add = (ref self, out int) {
		self.nodes.push(Node())
		return self.nodes.length - 1
	}
}

pub func main = (Init init) {
	var Tree t = Tree()
	var int i = t.add()
	Console.write("\\{i}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const at = code.indexOf("Tree_add(");
			expect(at).toBeGreaterThan(0);
			const end = code.indexOf("\n}\n", at);
			const seq = code.slice(at, end);
			// The splice addresses the receiver as `self->nodes` end to end.
			expect(seq).toContain("List_Node_reserve(&self->nodes, 1L)");
			expect(seq).toContain(
				"*( struct Node*)(unsigned long long)List_Node_append_slot_ptr(&self->nodes) = Node_init()",
			);
			expect(seq).toContain("self->nodes.length += 1L");
			// No hoisted push call at the site (the mono'd push body may exist
			// elsewhere in the TU for List's internals).
			expect(seq).not.toContain("List_Node_push(&self->nodes");
			expect(seq).not.toContain("_param_");
		});

		test("aarch64 backend addresses the receiver as base plus field offset", async () => {
			const input = `
import System

mv struct Node {
	var kind = 0
	mv text = ""
}

mv struct Tree {
	mv nodes = List<Node>()

	func add = (ref self, out int) {
		self.nodes.push(Node())
		return self.nodes.length - 1
	}
}

pub func main = (Init init) {
	var Tree t = Tree()
	var int i = t.add()
	Console.write("\\{i}")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			// Pins the real calls: tiny leaf inlining would splice them.
			set_leaf_call_inline_enabled(false);
			const result = build(parsed.root, { arch: "aarch64" });
			set_leaf_call_inline_enabled(true);
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const start = code.indexOf("\nTree_add:\n");
			const end = code.indexOf(".return_Tree_add:", start);
			const seq = code.slice(start, end);
			// `nodes` sits at offset 8 (the VT word precedes it): the receiver
			// address is x19 (the method receiver) plus the static offset, both
			// for the reserve/append calls and for the re-derived length bump.
			// The capacity check leaves that address in x0, so the slow path
			// calls reserve without working it out again.
			expect(seq).toMatch(/add x0, (x19|x0), #8\n+ldr x\d+, \[x0, #8\]/);
			expect(seq).toMatch(/\.Lipp_slow_\d+:\n+mov x1, #1\nbl _List_Node_reserve/);
			expect(seq).toContain("add x0, x19, #8\nbl _List_Node_append_slot_ptr");
			// The slot pointer stays in x0, where the init takes it: the frame
			// spill and its reload are dead and dropped, and so is the copy to x8,
			// which Node_init never reads.
			expect(seq).toMatch(/bl _List_Node_append_slot_ptr\n+\.Lipp_slot_\d+:\n+bl Node_init/);
			expect(seq).toContain("add x9, x19, #8");
			expect(seq).toContain("str x10, [x9, #8]");
			expect(seq).toContain("bl Node_init");
			expect(seq).not.toContain("bl _List_Node_push");
			expect(seq).not.toContain("_param_");
		});

		test("C backend stores through the field-path receiver", async () => {
			const input = `
import System

func make = (int k, out string) {
	return "v\\{k}"
}

mv struct Store {
	mv slots = List<string>()

	func fill = (ref self) {
		var int i = 0
		while i < self.slots.length; i += 1 {
			self.slots.set(i, make(i))
		}
	}
}

pub func main = (Init init) {
	var Store s = Store()
	s.slots.push("a")
	s.slots.push("b")
	s.slots.push("c")
	s.fill()
	Console.write("\\{s.slots.at_or_panic(2)}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			const code = result.code ?? "";
			const at = code.indexOf("Store_fill(");
			expect(at).toBeGreaterThan(0);
			const end = code.indexOf("\n}\n", at);
			const seq = code.slice(at, end);
			// The store splice addresses the slot primitive through the field
			// path and constructs the producer into it.
			expect(seq).toContain("List_string_slot_ptr(&self->slots");
			expect(seq).toMatch(/_nomen_islot = \w*make\(/);
			expect(seq).not.toContain("List_string_set(&self->slots");
			expect(seq).not.toContain("_param_");
		});
	});
});

describe("list_regressions", () => {
	const batch = output_batch("list_regressions");

	describe("list_param_integrity", () => {
		// `List<T>` params were reported corrupted (empty) on the C backend. Every
		// shape exercised here — positional params, class/struct/value element types,
		// use after an internal call, and a temporary `out List<T>` argument — passes
		// on both backends with the audit allocator on.

		describe("List<T> parameter integrity", () => {
			batch.test(
				"List params in every position with surrounding scalars",
				`
func after_str = (string tag, List<int> xs, out int) {
	return xs.length + tag.length
}

func between = (int a, List<int> xs, string b, out int) {
	return xs.length + a + b.length
}

func temp_arg = (List<int> xs, out int) {
	return xs.length
}

func caller_len = (out List<int>) {
	var l = List<int>()
	l.push(1)
	l.push(2)
	l.push(3)
	l.push(4)
	return l
}

var l = List<int>()
l.push(1)
l.push(2)
l.push(3)
Console.write("after_str=\\{after_str("hi", l)}\\n")
Console.write("between=\\{between(5, l, "xyz")}\\n")
Console.write("temp=\\{temp_arg(caller_len())}\\n")
`,
				"list_param_positions",
				"after_str=5\nbetween=11\ntemp=4\n",
			);

			batch.test(
				"value-struct, class and string element lists",
				`
struct Pt {
	var int x
	var int y
}

mv struct Rule {
	pub mv string name = "r"
}

func sum_pts = (List<Pt> pts, out int) {
	var t = 0
	for p of pts {
		t = t + p.x + p.y
	}
	return t
}

func count_rules = (List<Rule> rules, out int) {
	var n = 0
	for r of rules {
		n = n + 1
	}
	return n
}

func join_names = (List<string> names, out string) {
	var acc = ""
	for n of names {
		acc = acc + n
	}
	return acc
}

func dec = (int x, out int) {
	return x - 1
}

func use_after_call = (List<int> xs, out int) {
	var a = dec(xs.length)
	return xs.length + a
}

var pts = List<Pt>()
pts.push(Pt(1, 2))
pts.push(Pt(3, 4))
Console.write("sum=\\{sum_pts(pts)}\\n")

var rules = List<Rule>()
rules.push(Rule())
rules.push(Rule())
Console.write("rules=\\{count_rules(rules)}\\n")

var names = List<string>()
names.push("al")
names.push("ice")
Console.write("names=\\{join_names(names)}\\n")

var xs = List<int>()
xs.push(1)
xs.push(2)
Console.write("uac=\\{use_after_call(xs)}\\n")
`,
				"list_param_elements",
				"sum=10\nrules=2\nnames=alice\nuac=3\n",
			);
		});
	});

	describe("list_remove_at", () => {
		// PERF_PLAN item 17 (minor batch): List.remove_at_or_panic's backward shift
		// was a per-element Buffer.shift loop — one memcpy + one memset call per
		// shifted element (the mv specializations add a displaced reclaim/free per
		// element on top). The loop is now ONE Buffer.move_range call: a single
		// memmove over the whole tail plus one memset of the slot the destination
		// never covers (the contiguous deletion shape's tail slot is the only
		// source slot the move leaves behind). Pinned here at the runtime level
		// (both backends, audit on — every removed element must be released exactly
		// once) and at the emitted-code level (the bulk primitive, not a shift loop).

		function build_aarch64(source: string): string {
			const parsed = parse_with_imports(source, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			return build(parsed.root, { arch: "aarch64", audit: false }).code;
		}

		function build_c(source: string): string {
			const parsed = parse_with_imports(source);
			expect(parsed.errors).toEqual([]);
			return build(parsed.root, { arch: "c", audit: false }).code;
		}

		const PROGRAM = `
mv struct Rec {
	mv string s
	var int x
}
var lst = List<string>()
lst.push("a")
lst.push("b")
lst.push("c")
lst.push("d")
lst.push("e")
var mid = lst.remove_at_or_panic(2)
Console.write("\\{mid} \\{lst.length}\\n")
var i = 0
while i < lst.length; i += 1 {
	Console.write(lst.at_or_panic(i))
}
Console.write("\\n")
var first = lst.remove_at_or_panic(0)
Console.write("\\{first} \\{lst.at_or_panic(0)}\\n")
var last = lst.remove_at_or_panic(lst.length - 1)
Console.write("\\{last} \\{lst.length}\\n")

var recs = List<Rec>()
var k = 0
while k < 4; k += 1 {
	recs.push(Rec("r\\{k}", k))
}
var taken = recs.remove_at_or_panic(1)
Console.write("\\{taken.s} \\{taken.x}\\n")
Console.write("\\{recs.length}\\n")
var acc = 0
while recs.length > 0 {
	var t = recs.remove_at_or_panic(0)
	acc += t.x
}
Console.write("\\{acc}\\n")

var nums = List<int>()
var j = 0
while j < 10; j += 1 {
	nums.push(j)
}
var m = 0
while m < 3; m += 1 {
	var dead = nums.remove_at_or_panic(1)
	if dead == 100 {
		Console.write("unreachable")
	}
}
var sum = 0
j = 0
while j < nums.length; j += 1 {
	sum += nums.at_or_panic(j)
}
Console.write("\\{sum} \\{nums.at_or_panic(0)}\\n")
`;

		describe("list remove_at bulk tail move", () => {
			// "c" out of [a..e] (2 shifted); front removal shifts 3; the last-index
			// removal shifts none; Rec r1 out of [r0..r3] then drain at 0
			// (0+2+3 = 5); three index-1 removals from [0..9] leave [0,4..9], sum 39.
			batch.test(
				"middle/front/last removals round-trip (strings, mv structs, ints)",
				PROGRAM,
				"list_remove_at_bulk",
				"c 4\nabde\na b\ne 2\nr1 1\n3\n5\n39 0\n",
			);

			test("the aarch64 removal lowers to the bulk memmove + memset splice", () => {
				const code = build_aarch64(PROGRAM);
				const start = code.indexOf("List_string_remove_at_or_panic");
				expect(start).toBeGreaterThan(-1);
				const end = code.indexOf("\n_int_List_string_remove_at_or_panic", start);
				const body = code.slice(start, end > start ? end : undefined);
				// The bulk primitive's splice: the count guard, one memmove, one memset.
				expect(body).toContain("bl _memmove");
				expect(body).toContain("bl _memset");
				// The whole-tail splice is linear — no per-element shift loop remains
				// (a backward shift loop would carry its own branch-back label).
				expect(body).not.toContain("Buffer_shift_string");
			});

			test("the C removal calls the bulk move_range helper", () => {
				const code = build_c(PROGRAM);
				expect(code).toContain("Buffer_string_move_range");
				const start = code.indexOf("List_string_remove_at_or_panic");
				expect(start).toBeGreaterThan(-1);
				const body = code.slice(start, code.indexOf("move_range", start) + 200);
				expect(body).toContain("move_range");
			});
		});
	});

	describe("list_struct_heap_members", () => {
		// A value struct whose member is a heap-mv container (`List<string>`)
		// pushed into a `List<that-struct>`: every read prints correctly, then
		// scope exit aborts at teardown (exit 134; C reports "free of object 0x4 —
		// pointer being freed was not allocated"). Found porting allmark's
		// sanitizer (its attribute-rule types stayed classes because of this).

		describe("struct with heap-mv members in a List", () => {
			batch.test(
				"push, read back, scope exit",
				`
mv struct Rule {
	mv name = ""
	mv string? pattern = null
	mv protocols = List<string>()
	var has_protocols = false
}

var rules = List<Rule>()
var href = Rule()
href.name = "href"
href.protocols.push("http")
href.protocols.push("https")
href.has_protocols = true
rules.push(mv href)
Console.write("pushed len=\\{rules.length}\\n")
var loaded = rules.at_or_panic(0)
Console.write("loaded name=\\{loaded.name} hp=\\{loaded.has_protocols} plen=\\{loaded.protocols.length}\\n")
var loaded2 = rules.at_or_panic(0)
var p0 = loaded2.protocols.at_or_panic(0)
Console.write("loaded2 name=\\{loaded2.name} p0=\\{p0}\\n")
var pattern_rule = Rule()
pattern_rule.name = "class"
pattern_rule.pattern = "^language-."
rules.push(mv pattern_rule)
var loaded3 = rules.at_or_panic(1)
var pn = loaded3.pattern == null
Console.write("loaded3 name=\\{loaded3.name} pattern-null=\\{pn}\\n")
`,
				"list_struct_heap_members",
				"pushed len=1\nloaded name=href hp=true plen=2\nloaded2 name=href p0=http\nloaded3 name=class pattern-null=false\n",
			);

			batch.test(
				"copy() is deep — the copy's List member is independent",
				`
mv struct Rule {
	mv name = ""
	mv string? pattern = null
	mv protocols = List<string>()
	var has_protocols = false
}

var a = Rule()
a.name = "href"
a.protocols.push("http")
a.has_protocols = true
var b = a.copy()
b.name = "class"
b.protocols.push("ftp")
Console.write("a=\\{a.name}/\\{a.protocols.length} b=\\{b.name}/\\{b.protocols.length}\\n")
`,
				"list_struct_heap_members_copy",
				"a=href/1 b=class/2\n",
			);
		});
	});

	describe("stable_list_tail_push", () => {
		// PERF_PLAN item 17 (minor batch): StableList's non-in-place tail push used to
		// relay through a one-slot `stage` buffer — the typed store landed in the
		// stage (deep-copy semantics), then a raw push_tail byte-moved stage → chunk
		// (memcpy) and zeroed the stage (memset). The tail push now stores the value
		// DIRECTLY into the chunk slot through a transient Buffer view
		// (`Buffer.store_in_slab`: init_view → the mono'd `store` → clear_view), so
		// the staging slot, the byte relay, and its call pair are gone. The view is a
		// local, cleared before its scope ends: a list carries no field for it, and
		// its own destroy frees nothing. Pinned here at the runtime
		// level (both backends, audit on — strings and mv structs across the chunk
		// boundary) and at the emitted-code level (the direct view store, no relay).

		function build_aarch64(source: string): string {
			const parsed = parse_with_imports(source, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			return build(parsed.root, { arch: "aarch64", audit: false }).code;
		}

		function build_c(source: string): string {
			const parsed = parse_with_imports(source);
			expect(parsed.errors).toEqual([]);
			return build(parsed.root, { arch: "c", audit: false }).code;
		}

		const PROGRAM = `
mv struct Rec {
	mv string tag
	var int x
}
// Strings across the chunk boundary, donor spelling (the non-producer path).
var StableList<string> names = StableList<string>()
var i = 0
while i < 300; i += 1 {
	var s = "n\\{i}"
	names.push(mv s)
}
var first = names.at_or_panic(0)
var last = names.at_or_panic(299)
var total = 0
var j = 0
while j < names.length; j += 1 {
	total += names.at_or_panic(j).length
}
Console.write("\\{first} \\{last} \\{total} \\{names.length}\\n")

// mv structs with string fields across the boundary, donor spelling.
var StableList<Rec> recs = StableList<Rec>()
i = 0
while i < 300; i += 1 {
	var r = Rec("r\\{i}", i)
	recs.push(mv r)
}
var sum = 0
j = 0
while j < recs.length; j += 1 {
	sum += recs.at_or_panic(j).x
}
Console.write("\\{recs.at_or_panic(256).tag} \\{sum} \\{recs.length}\\n")

// Producer spelling (in-place path) still reaches directory chunks.
var StableList<string> prods = StableList<string>()
i = 0
while i < 300; i += 1 {
	prods.push("p\\{i}")
}
Console.write("\\{prods.at_or_panic(299)} \\{prods.length}\\n")

// Int elements (trivially destructible).
var StableList<int> nums = StableList<int>()
i = 0
while i < 300; i += 1 {
	var v = i * 2
	nums.push(mv v)
}
var nsum = 0
j = 0
while j < nums.length; j += 1 {
	nsum += nums.at_or_panic(j)
}
Console.write("\\{nsum} \\{nums.length}\\n")
`;

		describe("StableList tail push stores through the view", () => {
			// 300 elements = chunk 0 (256) + one directory chunk (44 filled).
			// "n0" "n299" total 1090 (20 + 270 + 800) len 300; "r256" sum 44850;
			// producer "p299" 300; ints sum 2*(0..299) = 89700.
			batch.test(
				"strings, mv structs, producers, ints across the chunk boundary",
				PROGRAM,
				"stable_list_tail_view",
				"n0 n299 1090 300\nr256 44850 300\np299 300\n89700 300\n",
			);

			test("the aarch64 tail push calls the view store, not a stage relay", () => {
				const code = build_aarch64(PROGRAM);
				// The only caller of the view store is push's tail branch.
				expect(code).toContain("bl StableList_string_ensure_chunk");
				expect(code).toContain("bl Buffer_string_store_in_slab");
				// No per-push byte relay: the old flat-tail push_tail did
				// memcpy + memset against the stage slot.
				expect(code).not.toContain("push_tail");
				// The view store's body holds the specialized string store (an
				// owned string copy, marked `// str_copy`), not a raw stage byte move.
				const view_start = code.indexOf("Buffer_string_store_in_slab:");
				expect(view_start).toBeGreaterThan(-1);
				const next_fn = code.indexOf("\n.p2align", view_start);
				const view_body = code.slice(view_start, next_fn > view_start ? next_fn : undefined);
				expect(view_body).not.toMatch(/bl _memcpy(?! \/\/ str_copy)/);
			});

			test("the C tail push calls the view store, not a stage relay", () => {
				const code = build_c(PROGRAM);
				expect(code).not.toContain("push_tail");
				// The view is a local: every list would carry a field for it.
				expect(code).not.toContain("self->stage");
				const start = code.indexOf("void StableList_string_push");
				expect(start).toBeGreaterThan(-1);
				const end = code.indexOf("\nlong StableList_string_reserve", start);
				const body = code.slice(start, end > start ? end : undefined);
				expect(body).toContain("StableList_string_ensure_chunk");
				expect(body).toContain("Buffer_string_store_in_slab");
			});
		});
	});
});

describe("list_to_array", () => {
	const batch = output_batch("list_to_array");

	// `List<T>.to_array()` copies the elements into a new `Array<T>`, like
	// `copy()`: strings get their own bytes, so the list and the array are
	// independent.

	batch.test(
		"to_array copies strings, ints, enums and value structs",
		`import System

enum Color {
	case red
	case green
}

struct P {
	var int n
}

func join_all = (Array<string> xs, out string) {
	var acc = ""
	for x of xs {
		acc = acc + x + ","
	}
	return acc
}

pub func main = () {
	var names = List<string>()
	names.push("a" + "1")
	names.push("b")
	var nums = List<int>()
	nums.push(3)
	nums.push(5)
	var colors = List<Color>()
	colors.push(Color.green)
	var ps = List<P>()
	ps.push(P(7))
	const arr = names.to_array()
	const narr = nums.to_array()
	const carr = colors.to_array()
	const parr = ps.to_array()
	const empty = List<string>().to_array()
	names.set(0, "changed")
	Console.write_line(join_all(arr))
	Console.write_line("\\{narr.length} \\{narr.at_or(1, -1)} \\{parr.at_or(0, P(0)).n} \\{empty.length}")
	Console.write_line("\\{carr.at_or(0, Color.red) == Color.green} \\{names.at_or(0, "")}")
}
`,
		"list_to_array",
		"a1,b,\n2 5 7 0\ntrue changed\n",
		{ raw: true, js: true },
	);

	batch.test(
		"to_array copies struct elements through their copy()",
		`mv struct Person {
	mv string name
	var int age
}
var a = List<Person>()
a.push(Person("Alice", 30))
a.push(Person("Bob", 25))
var arr = a.to_array()
a.set(0, Person("Carol", 40))
for p of arr {
	Console.write("\\{p.name} ")
}
`,
		"list_to_array_struct",
		"Alice Bob ",
		{ js: true },
	);

	test("to_array rejects elements the array would share", () => {
		const parsed = parse_with_imports(`mv struct Named {
	mv Box<int> b
}
var ns = List<Named>()
ns.push(Named(Box(1)))
const arr = ns.to_array()`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"List<Named>.to_array() would share the stored Named instances between the source and the array — both free them on destroy (a double free). Nomen has no auto-clone: keep one mv list and index into it, or clone the elements into fresh instances.",
		]);
	});

	batch.test(
		"to_array of array elements gives a nested array",
		`var b = List<int[]>()
b.push([1, 2])
b.push([3])
var rows = b.to_array()
b.set(0, [9, 9, 9])
for r of rows {
	Console.write("\\{r.length}:\\{r.at_or(0, -1)} ")
}
var names = List<string[]>()
names.push(["p", "q"])
const grid = names.to_array()
for r of grid {
	Console.write(r.at_or(1, "?"))
}
`,
		"list_to_array_wrapped",
		"2:1 1:3 q",
		{ js: true },
	);

	batch.test(
		"to_array of nullable owning structs",
		`import System
mv struct Named {
	mv string name
}
pub func main = () {
	var b = List<Named?>()
	b.push(Named("a" + "b"))
	b.push(null)
	const ys = b.to_array()
	for y of ys {
		Console.write("\\{y?.name ?? "-"} ")
	}
}
`,
		"list_to_array_nullable_owning",
		"ab - ",
		{ raw: true, js: true },
	);
});
