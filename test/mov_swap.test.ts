import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("mov_swap");

describe("mv-swap in function call args", () => {
	batch.test(
		"mv field with swap into struct constructor",
		`
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h1 = Holder(mv Box(42))
var Holder h2 = Holder(mv h1.content swap Box(0))
Console.write("\\{h1.content.value} \\{h2.content.value}")
`,
		"mov_swap_constructor",
		"0 42",
	);

	batch.test(
		"mv field with swap into function call",
		`
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
func take = (mv Box b) {
	Console.write("\\{b.value}")
}
var Holder h = Holder(mv Box(99))
take(mv h.content swap Box(0))
Console.write("\\{h.content.value}")
`,
		"mov_swap_funcall",
		"990",
	);

	// Regression: the swap-back used to copy only one 8-byte word of the
	// replacement because the AccessFieldNode's cached type still named the
	// generic template `Buffer<T>` (not the monomorphized `Buffer_int`), so
	// `cap` kept the swapped-out buffer's value and the two buffers aliased
	// their slab (double free).
	batch.test(
		"swap restores a struct field fully inside a generic method",
		`
mv struct Holder<T> {
	var Buffer<T> buf = Buffer<T>()
	pub func take = (ref self, out Buffer<T>) {
		var Buffer<T> old = mv self.buf swap Buffer<T>()
		return old
	}
}
var Holder<int> h = Holder<int>()
h.buf.grow(8)
var Buffer<int> old = h.take()
Console.write("\\{h.buf.cap} \\{old.cap}")
`,
		"mov_swap_generic_struct_field",
		"0 8",
	);

	test("swap without mv is an error", () => {
		const input = `
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
func take = (mv Box b) {
}
var Holder h = Holder(mv Box(42))
take(h.content swap Box(0))
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors.map((e) => e.message)).toContainEqual(
			expect.stringContaining("swap requires mv"),
		);
	});

	test("swap type mismatch is an error", () => {
		const input = `
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
func take = (mv Box b) {
}
var Holder h = Holder(mv Box(42))
take(mv h.content swap 99)
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	batch.test(
		"mv field with swap no leak",
		`
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h1 = Holder(mv Box(1))
var Holder h2 = Holder(mv Box(2))
h2 = Holder(mv h1.content swap Box(3))
Console.write("done")
`,
		"mov_swap_no_leak",
		"done",
	);
});

// D3: `mv ... swap ""` on a `string` — the source's owned pair transfers to
// the binding and the source is revalidated with the empty replacement. Both
// backends audited clean (previously the C declaration leaked the moved pair
// and the mv struct's destroy freed the rodata replacement).
describe("mv-swap on strings", () => {
	batch.test(
		"plain variable mv+swap transfers and revalidates",
		`
var string a = 42.to_string()
var string b = mv a swap ""
Console.write("\\{b}|\\{a}|end")
`,
		"mov_swap_string_plain",
		"42||end",
	);

	batch.test(
		"mv struct string field mv+swap revalidates the field",
		`
mv struct Person {
	mv string name
	var int age
}
var p = Person("Ada", 30)
var s = mv p.name swap ""
Console.write("\\{s}|\\{p.name}|\\{p.age}")
`,
		"mov_swap_string_field",
		"Ada||30",
	);

	batch.test(
		"mv-destructuring a string field revalidates the source",
		`
mv struct Person {
	mv string name
	var int age
}
var p = Person("Ada", 30)
var [mv name, age] = p
Console.write("\\{name}|\\{p.name}|\\{age}")
`,
		"mov_swap_string_destructure",
		"Ada||30",
	);

	// A `mv`-destructured STRING field off a DESTRUCTURE TEMP (a shallow copy
	// of unknown provenance — a literal-seeded variadic slot) lowers as the
	// borrow copy: an owning binding would free rodata (AUDIT-STALE-FREE).
	// The callee materializes its own copy; the slot's owner reclaims heap
	// bytes. This is the shape Map's variadic pairs init rides.
	batch.test(
		"mv-destructuring a string field off a temp borrows, audit-clean",
		`
func take = (mv string s) {
	Console.write("\\{s}\\n")
}
func f = (...[string, string] pairs) {
	var i = 0
	while i < pairs.length; i += 1 {
		var [mv k, mv v] = pairs.at(i)
		take(mv k)
		take(mv v)
	}
}
f(["a", "b"], ["c", "d"])
`,
		"mov_swap_string_destructure_temp",
		"a\nb\nc\nd\n",
	);
});

describe("mv_swap", () => {
	// Swapping two owners through a `mv` temporary: `const t = mv a` used to
	// drop `a` from scope-exit cleanup, so the following `a = mv b` freed the
	// buffer `t` had just taken (a double free on both backends) and `a`'s new
	// value was never freed. The donor now keeps a run-time moved state instead
	// (a cleared array, a dropped string buffer, a flagged struct), and the
	// audit run checks every buffer is freed exactly once.
	const SOURCE = `

func arrays = (int n, out int) {
	if n < 1 {
		return 0
	}
	var prev = Array<int>.with(1, n)
	var curr = Array<int>.with(2, n)
	for i of 0..5 {
		const t = mv prev
		prev = mv curr
		curr = mv t
	}
	return prev.at_or(0, -1) * 10 + curr.at_or(0, -1)
}

func lists = (out int) {
	var p = List<int>()
	p.push(1)
	var q = List<int>()
	q.push(2)
	const t = mv p
	p = mv q
	q = mv t
	return p.at_or(0, -1) * 10 + q.at_or(0, -1)
}

func strings = (out string) {
	var a = "a".copy()
	var b = "b".copy()
	for i of 0..3 {
		const t = mv a
		a = mv b
		b = mv t
	}
	return a + b
}

func maybe = (bool flip, out int) {
	var prev = Array<int>.with(1, 3)
	var curr = Array<int>.with(2, 3)
	if flip {
		const t = mv prev
		prev = mv curr
		curr = mv t
	}
	return prev.at_or(0, -1) * 10 + curr.at_or(0, -1)
}

Console.write_line("\\{arrays(4)} \\{lists()} \\{strings()} \\{maybe(true)} \\{maybe(false)}")
`;

	batch.test(
		"swapping owners through a mv temporary frees each buffer once",
		SOURCE,
		"mv_swap",
		"21 21 ba 21 12\n",
	);
});

describe("a string taken from a field and put into one", () => {
	// (The text is made at run time: a constant's bytes are nobody's to free.)
	const SOURCE = `
mv struct Page {
	pub mv text = ""
	pub mv notes = ""
}

mv struct Pages {
	pub mv items = List<Box<Page>>()

	pub func edit = (self, int id, ref out Box<Page>) {
		return self.items.at_or_panic(id)
	}
}

// Through a call, where the C backend copied the bytes and leaked the originals.
func swap_in_place = (ref Pages pages, int id) {
	const text = mv pages.edit(id).text swap ""
	const notes = mv pages.edit(id).notes swap ""
	pages.edit(id).text = mv notes
	pages.edit(id).notes = mv text
}

func swap_texts = (ref Page page) {
	const text = mv page.text swap ""
	const notes = mv page.notes swap ""
	page.text = mv notes
	page.notes = mv text
}

// The text is put back on one path only.
func set_aside = (ref Pages pages, int id, bool restore, out int) {
	const saved = mv pages.edit(id).text swap ""
	pages.edit(id).text = "new \\{pages.edit(id).text.length}"
	if restore {
		pages.edit(id).text = mv saved
	}
	return pages.edit(id).text.length
}

// Never put back.
func dropped = (ref Pages pages, int id, out int) {
	const gone = mv pages.edit(id).notes swap "none"
	return gone.length
}

var pages = Pages()
pages.items.push(Box<Page>(Page()))
const count = pages.items.length
pages.edit(0).text = "one \\{count}"
pages.edit(0).notes = "two \\{count + 1} and more"
for i of 0..3 {
	swap_in_place(ref pages, 0)
}
Console.write_line("\\{pages.edit(0).text}|\\{pages.edit(0).notes}")
Console.write_line("\\{set_aside(ref pages, 0, true)} \\{set_aside(ref pages, 0, false)} \\{pages.edit(0).text}")
Console.write_line("\\{dropped(ref pages, 0)} \\{pages.edit(0).notes}")

var page = Page()
page.text = "one \\{count}"
page.notes = "two \\{count + 1} and more"
swap_texts(ref page)
Console.write_line("\\{page.text}|\\{page.notes}")
`;

	batch.test(
		"moves its bytes, and frees them once",
		SOURCE,
		"field_string_moves",
		"two 2 and more|one 1\n14 5 new 0\n5 none\ntwo 2 and more|one 1\n",
	);
});
