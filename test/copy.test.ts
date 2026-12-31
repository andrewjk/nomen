import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import {
	coalesce_copies,
	copy_coalescing_enabled,
	set_copy_coalescing_enabled,
} from "../src/build_aarch64/asm_coalesce";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import check_output from "./check_output.ts";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_program } from "./parse_with_imports";

describe("copy_blocking", () => {
	const batch = output_batch("copy_blocking");

	// A container can't copy when one of its type arguments can't be copied: an
	// owning class or trait instance (not a `Box`), or an owning struct with no
	// deep copy. The rule reads the type arguments, not the container's name, so
	// Map, Set and List are rejected alike, and such an instantiation isn't
	// Copyable — an outer container can't copy it either.

	function errors_of(src: string): string[] {
		return parse_with_imports(src).errors.map((e) => e.message.split("\n")[0]);
	}

	const ANIMAL = `
trait Animal {
	pub func speak = (self, out string)
}

mv struct Dog: Animal {
	pub func speak = (self, out string) {
		return "woof"
	}
}
`;

	describe("copy blocked by a type argument", () => {
		test("a Map with class or trait values rejects copy", () => {
			expect(
				errors_of(`${ANIMAL}
pub func main = () {
	var m = Map<string, Animal>()
	m.set("d", Dog())
	var c = m.copy()
}
`)[0],
			).toBe(
				"Map<string, Animal>.copy() would share the stored Animal instances between the source and the copy — each frees them on destroy (a double free). Nomen has no auto-clone: keep one mv Map and index into it, or rebuild it with fresh instances.",
			);
		});

		test("a List of such maps rejects copy too", () => {
			const errors = errors_of(`${ANIMAL}
pub func main = () {
	var l = List<Map<string, Animal>>()
	var c = l.copy()
}
`);
			expect(errors.some((e) => e.includes("would share the stored"))).toBe(true);
		});

		test("a struct with no deep copy (a Box field) blocks a Map copy", () => {
			const errors = errors_of(`
mv struct Handle {
	mv Box<int> b
}
pub func main = () {
	var m = Map<string, Handle>()
	var c = m.copy()
}
`);
			expect(errors[0]).toContain(
				"Map<string, Handle>.copy() would share the stored Handle instances",
			);
		});
	});

	for (const arch of ["c", "aarch64"] as const) {
		batch.test(
			`a Map of copyable values still copies (${arch})`,
			`
import System
mv struct Tag {
	mv string name
}
pub func main = () {
	var m = Map<string, Tag>()
	m.set("a".copy(), Tag("x".copy()))
	var c = m.copy()
	m.set("a".copy(), Tag("y".copy()))
	Console.write(c.get_or_panic("a").name + m.get_or_panic("a").name)
}
`,
			`copy_blocking_${arch}`,
			"xy",
			{ raw: true, arches: [arch], audit: true },
		);
	}
});

describe("copy_coalesce", () => {
	const batch = output_batch("copy_coalesce");

	/**
	 * Copy coalescing + derivation memoization (ASM_PLAN_4 item 2, tranche 1):
	 * within a straight-line region, `mov xD, xS` copies propagate into read
	 * operands and the flagged moves die; the receiver-path derivation
	 * `mov xA, xB; add xA, xA, #o1; ldr xA, [xA, #o2]` is memoized and a later
	 * identical sequence is deleted outright — the flag-form carry `if` between
	 * two accessor statements emits no branch, so the accessor pair shares one
	 * straight-line region the statement-level staging pins cannot span.
	 */

	function coalesce(asm: string[]): string[] {
		const out = coalesce_copies(asm.join("\n"));
		expect(validate_asm(out)).toEqual([]);
		return out.split("\n").filter((l) => l.trim() !== "");
	}

	test("copy propagates into a read and the dead mv is deleted", () => {
		const out = coalesce(["_f:", "mov x15, x0", "adds x12, x15, x3", "ret"]);
		expect(out).toContain("adds x12, x0, x3");
		expect(out).not.toContain("mov x15, x0");
	});

	test("a source redefinition kills the alias — the physical home still reads", () => {
		const out = coalesce(["_f:", "mov x15, x0", "mul x0, x25, x12", "adds x12, x15, x0", "ret"]);
		// x0 was redefined by the mul, so the adds must keep reading the
		// physical x15 (the mv already executed) — no substitution, no delete.
		expect(out).toContain("mov x15, x0");
		expect(out).toContain("adds x12, x15, x0");
	});

	test("receiver-path derivation is deleted at the second access", () => {
		const out = coalesce([
			"_f:",
			"mov x9, x22",
			"add x9, x9, #24",
			"ldr x9, [x9, #8]",
			"mov x11, x9",
			"ldr x0, [x11, x10, lsl #3]",
			"mov x9, x22",
			"add x9, x9, #24",
			"ldr x9, [x9, #8]",
			"mov x11, x9",
			"str x2, [x11, x10, lsl #3]",
			"ret",
		]);
		// The second derivation is redundant: x9/x11 still hold the pointer.
		expect(out.filter((l) => l.startsWith("add x9, ") && l.endsWith(", #24")).length).toBe(1);
		// Both accesses read the first derivation's register.
		expect(out).toContain("ldr x0, [x9, x10, lsl #3]");
		expect(out).toContain("str x2, [x9, x10, lsl #3]");
	});

	test("a store through a register kills the memo — the re-derivation stays", () => {
		const out = coalesce([
			"_f:",
			"mov x9, x22",
			"add x9, x9, #24",
			"ldr x9, [x9, #8]",
			"mov x11, x9",
			"str x5, [x11, x10, lsl #3]",
			"mov x9, x22",
			"add x9, x9, #24",
			"ldr x9, [x9, #8]",
			"mov x11, x9",
			"ret",
		]);
		// The store may alias the loaded cell: both derivations survive.
		expect(out.filter((l) => l.startsWith("add x9, ") && l.endsWith(", #24")).length).toBe(2);
	});

	test("a label between derivations kills the memo", () => {
		const out = coalesce([
			"_f:",
			"mov x9, x22",
			"add x9, x9, #24",
			"ldr x9, [x9, #8]",
			".join_1:",
			"mov x11, x9",
			"mov x9, x22",
			"add x9, x9, #24",
			"ldr x9, [x9, #8]",
			"mov x11, x9",
			"ret",
		]);
		expect(out.filter((l) => l.startsWith("add x9, ") && l.endsWith(", #24")).length).toBe(2);
	});

	test("a call between derivations kills the memo", () => {
		const out = coalesce([
			"_f:",
			"mov x9, x22",
			"add x9, x9, #24",
			"ldr x9, [x9, #8]",
			"bl _ensure",
			"mov x9, x22",
			"add x9, x9, #24",
			"ldr x9, [x9, #8]",
			"mov x11, x9",
			"ret",
		]);
		expect(out.filter((l) => l.startsWith("add x9, ") && l.endsWith(", #24")).length).toBe(2);
	});

	test("shifted ALU operands are never rewritten (round-trip guard)", () => {
		const out = coalesce(["_f:", "mov x23, x1", "add x25, x9, x1, lsl #6", "ret"]);
		// The lift loses the shift qualifier — the round-trip guard must keep
		// the original text, or the stride scaling would silently vanish.
		expect(out).toContain("add x25, x9, x1, lsl #6");
		expect(out).toContain("mov x23, x1");
	});

	test("kill-switch restores the text byte-identically", () => {
		const asm = [
			"_f:",
			"mov x9, x22",
			"add x9, x9, #24",
			"ldr x9, [x9, #8]",
			"mov x11, x9",
			"ldr x0, [x11, x10, lsl #3]",
			"mov x9, x22",
			"add x9, x9, #24",
			"ldr x9, [x9, #8]",
			"mov x11, x9",
			"str x2, [x11, x10, lsl #3]",
			"ret",
		].join("\n");
		const saved = copy_coalescing_enabled();
		set_copy_coalescing_enabled(false);
		try {
			expect(coalesce_copies(asm)).toBe(asm);
		} finally {
			set_copy_coalescing_enabled(saved);
		}
	});

	batch.test(
		"behavioral: limb loop with carry ifs prints exact results on both backends",
		`
import System

pub func main = () {
	var buf = Buffer<uint64>()
	buf.alloc_int(8)
	var carry = 0
	var i = 0
	while i < 6; i += 1 {
		const uint64 v = buf.load_int(i) as uint64
		const uint64 sum = v + (5 as uint64)
		if sum < v {
			carry += 1
		}
		buf.store_int(i, sum as int)
	}
	Console.write("\\{buf.load_int(0)} \\{buf.load_int(5)} \\{carry}")
}
`,
		"copy_coalesce_limbs",
		"5 5 0",
		{ raw: true },
	);
});

describe("copy_init_params", () => {
	const batch = output_batch("copy_init_params");

	// A struct whose written `#init`s all take other parameters still gets a
	// synthesized `copy()` (on aarch64, C (audit leak-checked) and JS): the copy
	// builds its value with a private field-wise constructor instead of re-running
	// the user's `#init`, so `Array.copy()`, `Array.with`, `set`, `+` and `*`
	// work on it too.

	const prelude = `import System

mv struct S {
	mv string s
	var int k
	var Array<int> xs = Array.with(0, 2)

	#init = (ref self, int n) {
		self.s = "x" + "y"
		self.k = n
	}
}

mv struct Outer {
	mv S inner
	mv string name
}

func show = (Array<S> a) {
	for e of a {
		Console.write("\\{e.s}\\{e.k}\\{e.xs.length} ")
	}
}
`;

	function run(title: string, name: string, body: string, expected: string): void {
		batch.test(
			title,
			`${prelude}
func run = () {
${body}
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
			name,
			expected,
			{ raw: true, js: true, audit: true },
		);
	}

	run(
		"copy() skips the user's #init",
		"copy_init_params_copy",
		`	var a = S(3)
	var b = a.copy()
	b.k = 4
	b.s = "q" + "r"
	Console.write("\\{a.s}\\{a.k} \\{b.s}\\{b.k} ")`,
		"xy3 qr4 \n",
	);

	run(
		"a nested struct field copies through it",
		"copy_init_params_nested",
		`	var t = Outer(S(4), "n" + "m")
	const u = t.copy()
	t.inner.k = 6
	Console.write("\\{u.inner.k}\\{u.inner.s}\\{u.name} \\{t.inner.k} ")`,
		"4xynm 6 \n",
	);

	run(
		"Array.copy, with and set copy the elements",
		"copy_init_params_array",
		`	var a = Array.with(S(1), 2)
	const b = a.copy()
	a.set(0, S(5))
	show(a)
	show(b)`,
		"xy52 xy12 xy12 xy12 \n",
	);

	run(
		"+ and * copy the elements",
		"copy_init_params_ops",
		`	var a = Array.with(S(1), 1)
	show(a + a)
	show(a * 2)`,
		"xy12 xy12 xy12 xy12 \n",
	);

	batch.test(
		"an #init with the fields' own parameter types",
		`import System

mv struct N {
	mv string s

	#init = (ref self, string name) {
		self.s = name + "!"
	}
}

func run = () {
	var a = N("a" + "b")
	const b = a.copy()
	var xs = Array.with(N("c"), 2)
	const ys = xs.copy()
	xs.set(0, N("d"))
	Console.write("\\{a.s} \\{b.s} ")
	for y of ys {
		Console.write("\\{y.s} ")
	}
	Console.write("\\{xs.at(0).s}")
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
		"copy_init_params_matching",
		"ab! ab! c! c! d!\n",
		{ raw: true, js: true },
	);

	test("the field-wise constructor is not callable", () => {
		const system = get_library(path.resolve("core"));
		const errors = parse(
			`${prelude}
pub func main = () {
	const a = S("a", 1)
}
`,
			system,
			undefined,
			{ allow_internal: true },
		).errors.map((e) => e.message);
		expect(errors).toEqual(["Too many parameters for function: S"]);
	});
});

describe("copy_semantics", () => {
	const batch = output_batch("copy_semantics");

	describe("mv value struct copy()", () => {
		batch.test(
			"copy is independent — writes to the copy don't escape",
			`
mv struct Info { mv string name = ""  var int n = 0 }
var Info a = Info()
a.name = "x"
var Info b = a.copy()
b.name = "y"
b.n = 2
Console.write_line(a.name)
Console.write_line(b.name)
Console.write_line(a.n.to_string())
Console.write_line(b.n.to_string())
`,
			"copy_independent",
			"x\ny\n0\n2\n",
		);

		test("ref argument: callee writes DO escape", async () => {
			// The in-place write strdups into the caller's storage and records in
			// the callee scope, whose exit drops the record — the documented
			// ref-param leak (bounded per write), so audit is off. The assertion
			// is about WRITE-THROUGH visibility, which pass-by-value must not
			// have.
			const input = `
mv struct Info { mv string name = "" }
func mutate = (ref Info p) {
	p.name = "changed"
}
var Info a = Info()
a.name = "original"
mutate(ref a)
Console.write_line(a.name)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c", audit: false });
			await check_output("pbv_ref_write_through", result, "changed\n", {
				audit: false,
				arch: "c",
			});
		});

		batch.test(
			"copy argument is legal and equals the plain by-value form",
			`
mv struct Info { mv string name = "" }
func show = (Info p) {
	Console.write_line(p.name)
}
var Info a = Info()
a.name = "kept"
show(a.copy())
Console.write_line(a.name)
`,
			"pbv_copy_arg",
			"kept\nkept\n",
		);
	});

	describe("pass-by-value ownership table", () => {
		test("mv keyword pairing rules are kept for pbv params", () => {
			// The ref/mv keyword pairing rules survive pass-by-value: a `mv`
			// keyword on a non-mv parameter is rejected (a pbv struct's byte
			// copy is sound, so transfer semantics are unnecessary), and the
			// stray keyword still invalidates the source.
			const input = `
mv struct Info { mv string name = "" }
func take = (Info p) {
	Console.write_line(p.name)
}
var Info a = Info()
a.name = "moved-in"
take(mv a)
Console.write_line(a.name)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([
				expect.objectContaining({ message: expect.stringContaining("Unexpected 'mv' keyword") }),
			]);
		});

		batch.test(
			"fresh values (construction, call results) pass copy-free",
			`
mv struct Info { mv string name = "" }
func make = (string s, out Info) {
	var i = Info()
	i.name = s + "!"
	return i
}
func show = (Info p) {
	Console.write_line("got: " + p.name)
}
show(Info())
show(make("built"))
`,
			"pbv_fresh_args",
			"got: \ngot: built!\n",
		);
	});

	describe("mv transfer of mv value structs", () => {
		batch.test(
			"transfer: callee owns and frees the strings, no copy at the boundary",
			`
mv struct Info { mv string name = "" }
func consume = (mv Info p) {
	p.name = "consumed"
	Console.write_line(p.name)
}
var Info a = Info()
a.name = "mine"
consume(mv a)
Console.write_line("done")
`,
			"pbv_move_transfer",
			"consumed\ndone\n",
		);

		test("transfer param requires the mv keyword for owned variables", () => {
			const input = `
mv struct Info { mv string name = "" }
func consume = (mv Info p) {
	Console.write_line(p.name)
}
var Info a = Info()
a.name = "mine"
consume(a)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([
				expect.objectContaining({
					message: expect.stringContaining("Missing 'mv' keyword for mv parameter 'p'"),
				}),
			]);
		});

		test("an owned array into a mv Array<T> parameter requires the mv keyword", () => {
			// The callee frees the buffer and so does the caller's scope exit: a
			// bare argument was a double free.
			const input = `
func keep = (mv Array<int> xs, out int) {
	return xs.length
}
var Array<int> v = [1, 2]
const c = Array<int>.with(0, 4)
Console.write_line("\\{keep(v)} \\{keep(c)}")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([
				expect.objectContaining({
					message: expect.stringContaining("pass 'mv v' to move the array in, or 'v.copy()'"),
				}),
				expect.objectContaining({
					message: expect.stringContaining("pass 'mv c' to move the array in, or 'c.copy()'"),
				}),
			]);
		});

		batch.test(
			"mv Array<T> arguments: moved, copied, fresh or fixed-size",
			`
func keep = (mv Array<int> xs, out int) {
	return xs.length
}
func make = (out Array<int>) {
	return [4, 5, 6]
}
var Array<int> v = [1, 2]
const c = Array<int>.with(0, 4)
const Array<int> t = [7, 8, 9]
const fixed = [1, 2, 3, 4, 5]
Console.write_line("\\{keep(mv v)} \\{keep(mv c)} \\{keep(t.copy())} \\{keep([1])} \\{keep(make())} \\{keep(fixed)} \\{fixed.length} \\{t.length}")
`,
			"mv_array_param_arguments",
			"2 4 3 1 3 5 5 3\n",
			{ js: true },
		);

		test("transferred source is invalidated", () => {
			const input = `
mv struct Info { mv string name = "" }
func consume = (mv Info p) {
	Console.write_line(p.name)
}
var Info a = Info()
a.name = "mine"
consume(mv a)
Console.write_line(a.name)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("used after mv"))).toBe(true);
		});

		// A borrowed holder can't give its field away (an owned local could:
		// that is a partial move — test/consuming_methods.test.ts).
		test("moving a pbv struct out of a borrowed field requires swap", () => {
			const input = `
mv struct Info { mv string name = "" }
struct Holder { mv Info info = Info() }
func consume = (mv Info p) {
	Console.write_line(p.name)
}
func give = (Holder h) {
	consume(mv h.info)
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("use 'mv ... swap <replacement>'"))).toBe(
				true,
			);
		});
	});

	describe("copy_synthesis", () => {
		describe("copy() synthesis coverage", () => {
			batch.test(
				"mono struct copy is independent and leak-free",
				`
mv struct Box<T> { var T value }
var Box<string> b = Box<string>("x")
var Box<string> c = b.copy()
c.value = "y"
Console.write_line(b.value)
Console.write_line(c.value)
`,
				"copy_mono_struct",
				"x\ny\n",
			);

			batch.test(
				"struct with a required (non-defaulted) string field gets copy()",
				`
mv struct Info { mv string name }
var Info a = Info("n")
var Info b = a.copy()
b.name = "m"
Console.write_line(a.name)
Console.write_line(b.name)
`,
				"copy_required_field",
				"n\nm\n",
			);
		});
	});
});

describe("copyable", () => {
	const batch = output_batch("copyable");

	// `Copyable` names the deep-copy method the compiler calls when it copies a
	// struct's values (`Array.copy()` copying each element, container loads,
	// payload copies). An eligible `mv struct` gets a synthesized `copy()` and
	// counts without declaring it; one that writes its own declares
	// `: Copyable`.

	function errors_of(src: string): string[] {
		return parse_with_imports(src).errors.map((e) => e.message.split("\n")[0]);
	}

	describe("Copyable", () => {
		test("an mv struct that writes its own copy must declare Copyable", () => {
			expect(
				errors_of(`
mv struct Tag {
	mv string name
	func copy = (self, out Tag) {
		return Tag(self.name.copy())
	}
}
`),
			).toEqual([
				"'Tag' writes its own copy() but doesn't declare 'Copyable', so copies the compiler makes (like Array.copy()) wouldn't call it --> declare it 'mv struct Tag: Copyable'",
			]);
		});

		test("a synthesized copy satisfies a declared Copyable", () => {
			expect(
				errors_of(`
mv struct Name: Copyable {
	mv string text
}
pub func main = () {
	const a = Name("x".copy())
	const b = a.copy()
	Console.write(b.text)
}
`),
			).toEqual([]);
		});

		test("a copy with the wrong signature doesn't conform", () => {
			expect(
				errors_of(`
mv struct Tag: Copyable {
	mv string name
	func copy = (self, int times, out Tag) {
		return Tag(self.name.copy())
	}
}
`),
			).toContain(
				"Type 'Tag' does not conform to trait 'Copyable': method 'copy' does not match the trait signature",
			);
		});

		test("a plain struct's copy method is an ordinary method", () => {
			expect(
				errors_of(`
struct Point {
	var int x
	func copy = (self, out Point) {
		return Point(self.x + 1)
	}
}
pub func main = () {
	const p = Point(1).copy()
	Console.write("\\{p.x}")
}
`),
			).toEqual([]);
		});
	});

	for (const arch of ["c", "aarch64"] as const) {
		batch.test(
			`Array.copy() calls a Copyable element's own copy (${arch})`,
			`
import System
mv struct Tag: Copyable {
	mv string name
	func copy = (self, out Tag) {
		Console.write("copy ")
		return Tag(self.name.copy())
	}
}
pub func main = () {
	var a = [Tag("x".copy()), Tag("y".copy())]
	var b = a.copy()
	a.set(0, Tag("z".copy()))
	Console.write(b.at(0).name + b.at(1).name + a.at(0).name)
}
`,
			`copyable_${arch}`,
			"copy copy xyz",
			{ raw: true, arches: [arch], audit: true },
		);
	}
});

describe("mv structs with only plain fields", () => {
	const batch = output_batch("mv_plain_copy");

	batch.test(
		"they copy, alone and in containers, and JSON decodes arrays of them",
		`
import System
import System::Text

mv struct Item {
	var n = 0
	var on = false
}

mv struct Point {
	var int x
	var float y
}

mv struct Outer {
	mv Point p
	mv item = Item()
	var k = 0
}

mv struct Cell<T> {
	mv T value
}

mv struct Order {
	pub mv Array<Item> items = []
	pub mv rows = List<Array<Item>>()
	pub mv grid = StableList<Array<Item>>()
	pub mv Array<Array<Item>> deep = []
	pub mv list = List<Item>()
	pub mv one = Item()
}

func twice<T: Copyable> = (T v, out List<T>) {
	var l = List<T>()
	l.push(v.copy())
	l.push(v.copy())
	return l
}

pub func main = () {
	var a = Item()
	a.n = 3
	a.on = true
	const b = a.copy()
	a.n = 4
	Console.write_line("\\{a.n} \\{b.n} \\{b.on}")
	const p = Point(1, 2.5)
	const q = p.copy()
	Console.write_line("\\{q.x} \\{q.y} \\{p.x}")
	var o = Outer(Point(7, 1.5))
	o.item.n = 5
	o.k = 2
	const o2 = o.copy()
	o.item.n = 6
	Console.write_line("\\{o2.p.x} \\{o2.item.n} \\{o2.k}")
	const c = Cell<int>(8)
	const c2 = c.copy()
	Console.write_line("\\{c.value + c2.value}")
	var l = List<Point>()
	l.push(Point(1, 0.5))
	l.push(Point(2, 1.5))
	const m = l.copy()
	const arr = l.to_array()
	const arr2 = arr.copy()
	l.clear()
	Console.write_line("\\{l.length} \\{m.length} \\{arr.length} \\{arr2.length}")
	for i of arr2 {
		Console.write_line("\\{i.x} \\{i.y}")
	}
	var mp = Map<string, Point>()
	mp.set("k", Point(9, 9.5))
	const mp2 = mp.copy()
	Console.write_line("\\{mp2.length} \\{twice(p).length}")
	var d = Order()
	const text = "{\\"items\\":[{\\"n\\":1,\\"on\\":true},{\\"n\\":2}],\\"rows\\":[[{\\"n\\":3}],[]],\\"grid\\":[[{\\"n\\":4},{\\"on\\":true}]],\\"deep\\":[[],[{\\"n\\":5}]],\\"list\\":[{\\"n\\":6}],\\"one\\":{\\"n\\":7}}"
	json_decode_into(text, ref d)
	json_decode_into(text, ref d)
	Console.write_line(json_encode(ref d))
}
`,
		"mv_plain_copy",
		[
			"4 3 true",
			"1 2.5 1",
			"7 5 2",
			"16",
			"0 2 2 2",
			"1 0.5",
			"2 1.5",
			"1 2",
			'{"items":[{"n":1,"on":true},{"n":2,"on":false}],"rows":[[{"n":3,"on":false}],[]],"grid":[[{"n":4,"on":false},{"n":0,"on":true}]],"deep":[[],[{"n":5,"on":false}]],"list":[{"n":6,"on":false}],"one":{"n":7,"on":false}}',
		].join("\n") + "\n",
		{ raw: true, js: true, audit: true },
	);

	batch.test(
		"a struct copies when it holds a plain struct, alone or in a list",
		`
import System
enum Kind {
	case a
	case b
}
struct Point {
	var int x
	var int y
}
mv struct Item {
	var Point p
	var kind = Kind.a
	var char c = 'z'
}
mv struct Mixed {
	mv string s
	var Point p
	mv ps = List<Point>()
	mv items = List<Item>()
}
pub func main = () {
	var i = Item(Point(1, 2))
	i.kind = Kind.b
	const j = i.copy()
	i.p.x = 9
	Console.write_line("\\{j.p.x} \\{j.p.y} \\{j.kind == Kind.b} \\{j.c} \\{i.p.x}")
	var m = Mixed("a", Point(3, 4))
	m.ps.push(Point(5, 6))
	m.items.push(mv i)
	const n = m.copy()
	m.p.y = 0
	m.ps.clear()
	m.items.clear()
	Console.write("\\{n.s} \\{n.p.y} \\{m.ps.length}")
	for p of n.ps {
		Console.write(" \\{p.x}")
	}
	for k of n.items {
		Console.write(" \\{k.p.x}")
	}
}
`,
		"mv_plain_nested",
		"1 2 true z 9\na 4 0 5 9",
		{ raw: true, js: true, audit: true },
	);

	// Copying one would end the same handle twice, or leave two values to finish.
	test("one with a #destroy or a finisher has no copy", () => {
		const errors = parse_program(`
import System
mv struct Handle {
	var int fd
	func #destroy = (self) {
		Console.write_line("close \\{self.fd}")
	}
}
mv struct Holder {
	mv Handle h
}
mv struct Order {
	var int id
	final func commit = (self) {
	}
}
pub func main = () {
	const a = Handle(1)
	const _b = a.copy()
	const c = Holder(Handle(2))
	const _d = c.copy()
	const e = Order(3)
	const _f = e.copy()
	e.commit()
	var l = List<Handle>()
	l.push(Handle(4))
	const _m = l.to_array()
}
`).errors.map((e) => e.message.split(" would ")[0]);
		expect(errors).toEqual([
			"Function not found: Handle.copy",
			"Function not found: Holder.copy",
			"Function not found: Order.copy",
			"List<Handle>.to_array()",
		]);
	});
});
