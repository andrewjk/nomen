import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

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

	test("two-level nested mv value struct", async () => {
		// Outer { Mid mid } where Mid { Inner inner } where Inner { string }:
		// exercises the destroy + deep-copy recursion two levels deep.
		const input = `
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
`;
		await build_and_check_output(input, "list_owning_nested_deep", "ab");
	});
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

	test("at result used in a comparison (borrow not freed)", async () => {
		// Two `.at` calls inside one `==` must each survive until the
		// comparison runs — neither is an owned temporary to free. Uses
		// loop-bounded indices so the access constraint discharges.
		const input = `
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
`;
		await build_and_check_output(input, "list_string_at_compare", "true");
	});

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

	test("copy of a List field (the mv-field escape hatch)", async () => {
		// The ROADBLOCKS "Copying a `mv List` field out by value" scenario:
		// extracting a mv List<T> field by value. `mv ... swap` takes
		// ownership; `.copy()` takes a deep copy and leaves the field intact.
		const input = `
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
`;
		await build_and_check_output(input, "list_copy_field", "3 4 6");
	});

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
mv struct Animal { var char letter }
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

	test("nested generic instantiation compiles and runs", async () => {
		// `Wrapper<List<int>>` — a generic instantiated with a generic type
		// argument. The inner instantiation is materialized (`List_int`) and
		// the mono substitution carries the flattened name, so the mono's
		// fields/params reference a real struct (previously a check-time
		// rejection; before that, a checker hang).
		const input = `
mv struct Wrapper<T> {
	var T item
}
var List<int> xs = List<int>()
xs.push(9)
xs.push(8)
var Wrapper<List<int>> w = Wrapper<List<int>>(mv xs)
Console.write("\\{w.item.length} \\{w.item.pop()}")
`;
		await build_and_check_output(input, "nested_generic_instantiation", "2 8");
	});

	test("nested generic instantiation via a defaulted field", async () => {
		// The defaulted-field construction takes no ctor param; the field's
		// default `List<int>()` is substituted to the flattened mono name.
		const input = `
mv struct Wrapper<T> {
	var T item = List<int>()
}
var Wrapper<List<int>> w = Wrapper<List<int>>()
w.item.push(4)
Console.write("\\{w.item.pop()}")
`;
		await build_and_check_output(input, "nested_generic_defaulted", "4");
	});

	test("doubly nested generic instantiation", async () => {
		// Wrapper<Wrapper<List<int>>> flattens all the way down
		// (Wrapper_Wrapper_List_int).
		const input = `
mv struct Wrapper<T> {
	var T item
}
var List<int> xs = List<int>()
xs.push(3)
var Wrapper<List<int>> inner = Wrapper<List<int>>(mv xs)
var Wrapper<Wrapper<List<int>>> outer = Wrapper<Wrapper<List<int>>>(mv inner)
Console.write("\\{outer.item.item.pop()}")
`;
		await build_and_check_output(input, "nested_generic_doubly", "3");
	});

	test("nested generic as a parameter and return type", async () => {
		// Wrapper<List<int>> crossing function boundaries — instantiate
		// (check) + signature lowering (build) must flatten recursively.
		const input = `
mv struct Wrapper<T> {
	var T item
}
func fill = (out Wrapper<List<int>>) {
	var List<int> xs = List<int>()
	xs.push(6)
	return Wrapper<List<int>>(mv xs)
}
func first_of = (Wrapper<List<int>> w, out int) {
	return w.item.pop()
}
var Wrapper<List<int>> w = fill()
Console.write("\\{first_of(w)}")
`;
		await build_and_check_output(input, "nested_generic_param_return", "6");
	});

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

	test("bare mv out of a field into the constructor is rejected (needs swap)", () => {
		const input = `
mv struct Group {
  mv List<int> items
}
var Group a = Group(List<int>())
var Group b = Group(mv a.items)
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

	test("contains on strings, ints, enums, bitsets and Equatable structs", async () => {
		await build_and_check_output(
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
			true,
			{ audit: true, js: true },
		);
	});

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
