import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";

const lib = get_library(path.resolve(import.meta.dirname, "../core"));

function errors(src: string) {
	return parse(src, lib).errors.map((e) => `${e.message}`);
}

/**
 * `StableList<T>` — the grow-only list whose element borrows SURVIVE `push`
 * (the stable-address contract). The list appends (`push`) and, for refill
 * callers, overwrites existing slots in place (`set`) or shrinks while
 * retaining its slabs (`truncate`) — no `pop`/`remove_at`/`slot_ptr` — so
 * growth reallocs the slot directory but displaces no element resources: a
 * borrow from `.at` holds the slot's bytes (value tier) or an instance
 * pointer (class tier), and the checker exempts `push` from borrow
 * invalidation for this type only.
 */

describe("StableList basics", () => {
	test("push, at under a loop range, length", async () => {
		const input = `
var StableList<int> xs = StableList<int>()
xs.push(10)
xs.push(20)
xs.push(30)
var int sum = 0
for i of 0 .. xs.length {
	sum = sum + xs.at(i)
}
Console.write("\\{sum} \\{xs.length}")
`;
		await build_and_check_output(input, "stable_list_ints", "60 3");
	});

	test("string elements survive growth and iterate", async () => {
		const input = `
var StableList<string> names = StableList<string>()
var int i = 0
while i < 40; i += 1 {
	names.push("xy")
}
var string first = names.at_or_panic(0)
var int total = 0
for s of names {
	total = total + s.length
}
Console.write("\\{first} \\{total} \\{names.length}")
`;
		await build_and_check_output(input, "stable_list_strings", "xy 80 40");
	});

	test("copy is independent of the source", async () => {
		const input = `
var StableList<int> a = StableList<int>()
a.push(1)
a.push(2)
var StableList<int> b = a.copy()
b.push(3)
Console.write("\\{a.length} \\{b.length}")
`;
		await build_and_check_output(input, "stable_list_copy", "2 3");
	});
});

describe("StableList borrows survive push", () => {
	test("a #destroy-over-handle element read survives 40 pushes, destroyed once", async () => {
		const input = `
mv struct Res {
	var uint64 handle

	func #destroy = (ref self) {
		Console.write("D")
	}
}

var StableList<Res> items = StableList<Res>()
items.push(Res(7))
var Res r = items.at_or_panic(0)
var int k = 0
while k < 40; k += 1 {
	items.push(Res(k + 1))
}
Console.write("\\{r.handle}!")
`;
		// The read is a pure borrow (the slot keeps sole ownership). Growth
		// reallocs the slot array mid-loop; the borrow holds the slot's bytes,
		// so it stays valid. At scope exit the list destroys every slot once —
		// 41 D's, and none for `r` itself.
		await build_and_check_output(input, "stable_list_own_survives_push", "7!" + "D".repeat(41));
	});

	test("a Box element mutated through a borrow keeps the mutation after pushes", async () => {
		const input = `
mv struct Widget {
	var int weight = 0
}

var StableList<Box<Widget>> ws = StableList<Box<Widget>>()
ws.push(Box<Widget>(Widget()))
var Box<Widget> first = ws.at_or_panic(0)
var int i = 1
while i < 100; i += 1 {
	ws.push(Box<Widget>(Widget()))
}
first.weight = 99
Console.write("\\{first.weight}!")
`;
		// The Goose demo shape: the borrow holds the heap instance's pointer,
		// so the write lands in the instance even after 99 pushes.
		await build_and_check_output(input, "stable_list_box_mutate_after_pushes", "99!");
	});

	test("push while an element borrow is live checks clean", () => {
		const errs = errors(`
import System

mv struct Res {
	var uint64 handle

	func #destroy = (ref self) {
		Console.write("D")
	}
}

pub func main = () {
	var StableList<Res> items = StableList<Res>()
	items.push(Res(7))
	var Res r = items.at_or_panic(0)
	var int k = 0
	while k < 40; k += 1 {
		items.push(Res(k))
	}
	Console.write("\\{r.handle}")
}`);
		expect(errs).toEqual([]);
	});
});

describe("StableList v2 — chunked storage, interior addresses", () => {
	test("a slot alias (ref T x = sl.at(i)) survives pushes and writes through", async () => {
		const input = `
mv struct Cell {
	var int value
}

var StableList<Cell> cells = StableList<Cell>()
cells.push(Cell(1))
if cells.length > 0 {
	ref Cell c = cells.at(0)
	var int k = 0
	while k < 40; k += 1 {
		cells.push(Cell(k))
	}
	c.value = 99
}
Console.write("\\{cells.at_or_panic(0).value}!")
`;
		// The interior-address borrow: `ref Cell c` binds the SLOT itself,
		// the push exemption keeps it alive across 40 pushes, and the write
		// lands in the list (the slot address never moves).
		await build_and_check_output(input, "stable_list_slot_alias_write", "99!");
	});

	test("300 elements across a chunk boundary destroy exactly once", async () => {
		const input = `
mv struct Res {
	var uint64 handle

	func #destroy = (ref self) {
		Console.write("D")
	}
}

var StableList<Res> items = StableList<Res>()
items.push(Res(7))
var Res r = items.at_or_panic(0)
var int k = 0
while k < 299; k += 1 {
	items.push(Res(k + 1))
}
Console.write("\\{r.handle}!")
`;
		// 300 elements = chunk 0 (256) + one directory chunk (44 filled).
		// Chunk 0 is reclaimed by the field destroy (constructed-slot guard),
		// the directory chunk through the cap=filled view — every element
		// destroyed exactly once, no uninitialized-slot walks.
		await build_and_check_output(input, "stable_list_multichunk_destroy", "7!" + "D".repeat(300));
	});

	test("strings across a chunk boundary iterate and read", async () => {
		const input = `
var StableList<string> names = StableList<string>()
var int i = 0
while i < 300; i += 1 {
	names.push("xy")
}
var string first = names.at_or_panic(0)
var int total = 0
for s of names {
	total = total + s.length
}
Console.write("\\{first} \\{total} \\{names.length}")
`;
		await build_and_check_output(input, "stable_list_strings_300", "xy 600 300");
	});

	// Past chunk 0 (index >= 256) the element load is a raw tail path: a
	// float element must come back in d0 (it used to land in x0 only, so
	// aarch64 read garbage), and a 3-word struct through the sret buffer.
	test("floats and structs past chunk 0 read back", async () => {
		const input = `
struct Q {
	pub var int a
	pub var int b
	pub var int c
}

var fl = StableList<float>()
var qs = StableList<Q>()
var i = 0
while i < 300; i += 1 {
	fl.push((i as float) * 0.5)
	qs.push(Q(i, i * 2, i * 3))
}
var fs = 0.0
var qt = 0
for f of fl {
	fs += f
}
for q of qs {
	qt += q.a + q.b + q.c
}
Console.write("\\{fs} \\{fl.at_or(290, 0.0)} \\{qt} \\{qs.at_or(299, Q(0, 0, 0)).c}")
`;
		await build_and_check_output(
			input,
			"stable_list_floats_structs_300",
			"22425.0 145.0 269100 897",
		);
	});
});

describe("StableList borrow rules that still apply", () => {
	test("plain List.push still invalidates element borrows (exemption is type-scoped)", () => {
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
	items.push(Res(1))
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
	var StableList<Res> items = StableList<Res>()
	items.push(Res(7))
	var Res r = items.at_or_panic(0)
	var int n = take(mv r)
	Console.write("\\{n}")
}`);
		expect(errs.some((m) => m.includes("borrowed"))).toBe(true);
	});

	test("a borrow cannot escape by being returned", () => {
		const errs = errors(`
import System

mv struct Res {
	var uint64 handle

	func #destroy = (ref self) {
		Console.write("D")
	}
}

func steal = (ref StableList<Res> items, out Res) {
	var Res r = items.at_or_panic(0)
	return r
}

pub func main = () {
	var StableList<Res> items = StableList<Res>()
	items.push(Res(7))
	var Res stolen = steal(ref items)
	Console.write("\\{stolen.handle}")
}`);
		expect(errs.some((m) => m.includes("cannot return a borrowed"))).toBe(true);
	});

	test("'ref' over the copying at_or_panic read is a compile error naming .at(i)", () => {
		// `at_or_panic` returns a copy of the slot, so a `ref` binding over it
		// is rejected; StableList exposes `slot_ptr` (its slots live in
		// stable chunks), so the error points at the borrowing `.at(i)`.
		const errs = errors(`
import System

mv struct Res {
	var uint64 handle
}

pub func main = () {
	var StableList<Res> items = StableList<Res>()
	items.push(Res(7))
	ref Res r = items.at_or_panic(0)
	Console.write("\\{r.handle}")
}`);
		expect(errs.some((m) => m.includes("'ref' can't alias the copy 'at_or_panic'"))).toBe(true);
	});

	test("'ref' iteration is rejected, naming StableList", () => {
		const errs = errors(`
import System

pub func main = () {
	var StableList<int> xs = StableList<int>()
	xs.push(1)
	for ref x of xs {
		Console.write("\\{x}")
	}
}`);
		expect(errs.some((m) => m.includes("'ref' iteration is not supported for StableList<T>"))).toBe(
			true,
		);
	});
});

describe("StableList refill: set + truncate (retained slabs)", () => {
	test("truncate destroys the tail and push reuses the zeroed slot", async () => {
		const input = `
var StableList<string> xs = StableList<string>()
xs.push("a")
xs.push("b")
xs.push("c")
if xs.length > 1 {
	xs.truncate(1)
}
Console.write("len=\\{xs.length} first=\\{xs.at_or_panic(0)}")
xs.push("z")
Console.write(" len=\\{xs.length} tail=\\{xs.at_or_panic(1)}")
if xs.length > 0 {
	xs.set(0, "q")
}
Console.write(" first=\\{xs.at_or_panic(0)}")
`;
		await build_and_check_output(
			input,
			"stable_list_truncate_set",
			"len=1 first=a len=2 tail=z first=q",
		);
	});

	test("truncate and set cross the chunk boundary (tail slab retained)", async () => {
		// 300 elements = chunk 0 (256 slots) + one tail slab. Truncating to
		// 260 destroys the 40 tail slots but keeps the slab, the next push
		// lands in the retained slab's slot 4 (fresh-slot store over the
		// zeroed slot), and set(260, …) is the tail replace path.
		const input = `
var StableList<int> ys = StableList<int>()
var int i = 0
while i < 300; i += 1 {
	ys.push(i)
}
if ys.length > 260 {
	ys.truncate(260)
}
Console.write("len=\\{ys.length} at259=\\{ys.at_or_panic(259)}")
ys.push(999)
if ys.length > 260 {
	ys.set(260, 777)
}
Console.write(" at260=\\{ys.at_or_panic(260)} at259=\\{ys.at_or_panic(259)}")
`;
		await build_and_check_output(
			input,
			"stable_list_truncate_tail",
			"len=260 at259=259 at260=777 at259=259",
		);
	});
});

// `copy()` copies each element by value, so an element with no copy story
// would be shared between the two lists and freed by both — the same check
// `List.copy()` has.
describe("StableList copy and element copyability", () => {
	const PEN = `
trait Animal {
	pub func speak = (self, out string)
}

mv struct Dog : Animal {
	pub func speak = (self, out string) {
		return "woof"
	}
}

mv struct Pen {
	mv pets = Map<string, Animal>()
}
`;

	test("an element with no copy story is rejected", () => {
		const errs = errors(`import System
${PEN}
pub func main = () {
	var p = StableList<Pen>()
	var q = p.copy()
}
`);
		expect(errs[0]).toBe(
			"StableList<Pen>.copy() would share the stored Pen instances between the source and " +
				"the copy — each list frees them on destroy (a double free). Nomen has no auto-clone: " +
				"keep one mv list and index into it, or clone the elements into fresh instances.",
		);
	});

	for (const arch of ["c", "aarch64"] as const) {
		test(`copyable elements get their own copies (${arch})`, async () => {
			await build_and_check_output(
				`import System
mv struct Tag {
	mv name = "x".copy()
	mv xs = List<string>()
}

pub func main = () {
	var p = StableList<Tag>()
	var t = Tag()
	t.name = "hello".copy()
	t.xs.push("a".copy())
	p.push(mv t)
	var q = p.copy()
	if q.length > 0 {
		Console.write("\\{q.length} \\{q.at(0).name} \\{q.at(0).xs.length}")
	}
}
`,
				`stable_list_copy_owned_${arch}`,
				"1 hello 1",
				true,
				{ arches: [arch], audit: true },
			);
		});
	}
});
