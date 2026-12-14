import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";
import build_and_check_output from "./build_and_check_output.ts";
import { parse_program } from "./parse_with_imports.ts";

// Array-typed struct fields, on aarch64, C (audit leak-checked) and JS:
// fixed-length fields seeded from an array literal or an `Array.with`
// default (auto and custom `#init`), and dynamic `Array<T>` fields read and
// written through their methods. A dynamic field owns its buffer, so it
// needs an `mv struct`; the struct frees it (and any displaced buffer).

async function run(name: string, program: string, expected: string): Promise<void> {
	await build_and_check_output(`import System\n${program}`, name, expected, true, {
		js: true,
		audit: true,
	});
}

const system = get_library(path.resolve("core"));

function errors(source: string): string[] {
	return parse(`import System\n${source}`, system, undefined, { allow_internal: true }).errors.map(
		(e) => e.message,
	);
}

describe("fixed-length array fields", () => {
	test("literal and Array.with defaults seed the inline storage", async () => {
		await run(
			"array_field_fixed_defaults",
			`
mv struct Acc {
	var int[4] lit = [1, 2, 3, 4]
	var int[3] filled = Array.with(7, 3)
	var tag = 5

	func bump = (ref self { lit }) {
		for i of 0 .. 4 {
			self.lit.set(i, self.lit.at(i) + 10)
		}
	}

	func sum = (self, out int) {
		var total = self.tag
		for i of 0 .. self.lit.length {
			total += self.lit.at(i)
		}
		for i of 0 .. 3 {
			total += self.filled.at(i)
		}
		return total
	}
}

pub func main = () {
	var a = Acc()
	Console.write_line("\\{a.sum()}")
	a.bump()
	Console.write_line("\\{a.sum()}")
}
`,
			"36\n76\n",
		);
	});

	test("defaults are seeded before a custom #init runs", async () => {
		await run(
			"array_field_fixed_custom_init",
			`
mv struct Hasher {
	var int[8] h = Array.with(0, 8)
	var int[2] pair = [3, 4]

	pub func #init = (ref self { h }) {
		for i of 0 .. 8 {
			self.h.set(i, i * i)
		}
	}

	func total = (self, out int) {
		var t = 0
		for i of 0 .. 8 {
			t += self.h.at(i)
		}
		return t + self.pair.at(0) * self.pair.at(1)
	}
}

pub func main = () {
	const h = Hasher()
	Console.write_line("\\{h.total()}")
}
`,
			"152\n",
		);
	});

	test("string elements seed from a literal", async () => {
		await run(
			"array_field_fixed_strings",
			`
mv struct Names {
	var string[2] names = ["ada", "grace"]

	func joined = (self, mv out string) {
		return self.names.at(0) + "+" + self.names.at(1)
	}
}

pub func main = () {
	const n = Names()
	Console.write_line(n.joined())
}
`,
			"ada+grace\n",
		);
	});
});

describe("dynamic Array<T> fields", () => {
	test("set, at and at_or through the field", async () => {
		await run(
			"array_field_dynamic",
			`
mv struct Blocks {
	var Array<int> block = Array.with(0, 4)

	func fill = (ref self { block }) {
		for i of 0 .. 4 {
			if i < self.block.length {
				self.block.set(i, i * 3)
			}
		}
	}

	func total = (self, out int) {
		var t = 0
		for i of 0 .. 6 {
			t += self.block.at_or(i, 100)
		}
		return t
	}
}

pub func main = () {
	var b = Blocks()
	Console.write_line("\\{b.total()}")
	b.fill()
	Console.write_line("\\{b.total()}")
}
`,
			"200\n218\n",
		);
	});

	test("string elements are set, read and freed", async () => {
		await run(
			"array_field_dynamic_strings",
			`
mv struct Names {
	var Array<string> items = Array.with("x", 2)

	func set_first = (ref self { items }, string v) {
		if self.items.length > 0 {
			self.items.set(0, v)
		}
	}
}

pub func main = () {
	var n = Names()
	n.set_first("hello")
	Console.write_line(n.items.at_or(0, "?") + n.items.at_or(1, "?"))
}
`,
			"hellox\n",
		);
	});

	test("construction takes a fresh or moved buffer", async () => {
		await run(
			"array_field_dynamic_ctor",
			`
mv struct Holder {
	var Array<int> xs
}

func total = (Holder h, out int) {
	var t = 0
	for i of 0 .. h.xs.length {
		t += h.xs.at_or(i, 0)
	}
	return t
}

pub func main = () {
	const a = Holder(Array.with(2, 5))
	Console.write_line("\\{total(a)}")
	const Array<int> src = Array.with(3, 2)
	const b = Holder(mv src)
	Console.write_line("\\{total(b)}")
}
`,
			"10\n6\n",
		);
	});

	test("reassignment frees the displaced buffer", async () => {
		await run(
			"array_field_dynamic_reassign",
			`
mv struct Holder {
	var Array<string> names = Array.with("a", 1)
	var Array<int> nums

	pub func #init = (ref self { nums, names }) {
		self.nums = Array.with(5, 2)
		self.names = Array.with("b", 3)
	}

	func grow = (ref self { nums }) {
		self.nums = Array.with(3, 4)
	}
}

pub func main = () {
	var h = Holder()
	Console.write_line("\\{h.names.length} \\{h.nums.length}")
	h.grow()
	Console.write_line("\\{h.nums.length} \\{h.nums.at_or(0, 0)}")
	const Array<int> more = Array.with(7, 1)
	h.nums = mv more
	h.names = Array.with("c", 2)
	Console.write_line("\\{h.nums.length} \\{h.nums.at_or(0, 0)} \\{h.names.at_or(1, "?")}")
}
`,
			"3 2\n4 3\n1 7 c\n",
		);
	});
});

describe("dynamic Array<T> field rules", () => {
	test("a plain struct cannot hold one", () => {
		expect(
			errors(`
struct Plain {
	var Array<int> xs
}
`),
		).toContain(
			"'Plain' cannot be copyable — field 'xs' owns heap memory --> mark the struct `mv struct Plain`, or remove the field",
		);
	});

	test("storing a variable or field read would share its buffer", () => {
		const found = errors(`
mv struct Holder {
	var Array<int> xs = Array.with(1, 2)
}

pub func main = () {
	var h = Holder()
	var g = Holder()
	const Array<int> a = Array.with(3, 3)
	h.xs = a
	g.xs = h.xs
	Console.write_line("\\{h.xs.length} \\{g.xs.length} \\{a.length}")
}
`);
		expect(found).toContain(
			"Storing 'a' in the Array<T> field 'h.xs' would share its buffer --> transfer it with `mv a`",
		);
		expect(found).toContain(
			"Storing 'h.xs' in the Array<T> field 'g.xs' would share its buffer --> store a fresh array (e.g. `Array.with(…)`)",
		);
	});

	test("constructing from a variable would share its buffer", () => {
		expect(
			errors(`
mv struct Holder {
	var Array<int> xs
}

pub func main = () {
	const Array<int> a = Array.with(3, 3)
	const h = Holder(a)
	Console.write_line("\\{h.xs.length} \\{a.length}")
}
`),
		).toContain(
			"Passing this array to 'xs' would share its buffer with the new struct --> transfer it with `mv a`",
		);
	});

	test("a mv Array<T> parameter is owned by the callee", async () => {
		await run(
			"array_mv_param_owned",
			`

mv struct Leaf {
	var int v
	mv string s
}

mv struct Holder {
	var Array<string> items

	func take = (ref self, mv Array<string> other) {
		self.items = mv other
	}

	func maybe = (ref self, bool b, mv Array<string> other) {
		if b {
			self.items = mv other
		}
	}

	func fwd = (ref self, mv Array<string> other) {
		self.take(mv other)
	}
}

func eat = (mv Array<string> other) {
	Console.write("\\{other.length} ")
}

func eat_ints = (mv Array<int> xs) {
	Console.write("\\{xs.length} ")
}

func eat_leaves = (mv Array<Leaf> ls) {
	Console.write("\\{ls.length} ")
}

func pass = (mv Array<int> xs, out Array<int>) {
	return xs
}

func run = () {
	var h = Holder(Array.with("x", 1))
	const a = Array.with("a" + "b", 4)
	h.take(mv a)
	Console.write("\\{h.items.length} ")
	const b = Array.with("c" + "d", 2)
	h.maybe(false, mv b)
	const c = Array.with("e" + "f", 3)
	h.maybe(true, mv c)
	Console.write("\\{h.items.length} ")
	const d = Array.with("g" + "h", 5)
	h.fwd(mv d)
	Console.write("\\{h.items.length} ")
	eat(Array.with("i" + "j", 2))
	const e = Array.with(1, 6)
	eat_ints(mv e)
	const f = Array.with(Leaf(1, "k" + "l"), 2)
	eat_leaves(mv f)
	const g = pass(Array.with(2, 7))
	Console.write("\\{g.length} ")
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
			"4 3 5 2 6 2 7 \n",
		);
	});

	test("a borrowed Array<T> parameter cannot be moved", () => {
		const errs = errors(`
mv struct Names {
	var Array<string> items = Array.with("x", 2)

	func swap_in = (ref self { items }, Array<string> other) {
		self.items = mv other
	}

	func keep = (ref self, Array<string> other) {
		const x = mv other
		Console.write("\\{x.length}")
	}

	func pass_on = (ref self { items }, Array<string> other) {
		self.take(mv other)
	}

	func take = (ref self { items }, mv Array<string> other) {
		self.items = mv other
	}
}
`);
		expect(errs.filter((e) => e.startsWith("'other' is borrowed from the caller")).length).toBe(3);
	});
});

describe("struct-element Array<T> fields", () => {
	test("are constructed, iterated and reassigned", async () => {
		await run(
			"array_field_struct_elems",
			`
struct Leaf {
	var int v
}

mv struct Node {
	var int v
	var Array<Leaf> kids

	func total = (self, out int) {
		var t = self.v
		for k of self.kids {
			t += k.v
		}
		return t
	}
}

pub func main = () {
	var n = Node(1, Array<Leaf>())
	n.kids = Array.with(Leaf(2), 2)
	if n.kids.length > 1 {
		n.kids.set(1, Leaf(5))
	}
	Console.write_line("\\{n.kids.length} \\{n.total()}")
}
`,
			"2 8\n",
		);
	});

	test("an Array<Self> field builds a tree", async () => {
		await run(
			"array_field_self",
			`
mv struct Node: Copyable {
	var int v
	var Array<Node> kids

	func total = (self, out int) {
		var t = self.v
		for k of self.kids {
			t += k.total()
		}
		return t
	}

	func copy = (self, out Node) {
		return Node(self.v, self.kids.copy())
	}
}

pub func main = () {
	var n = Node(1, Array<Node>())
	n.kids = Array.with(Node(2, Array.with(Node(3, Array<Node>()), 2)), 2)
	Console.write_line("\\{n.kids.length} \\{n.total()}")
}
`,
			"2 17\n",
		);
	});
});

describe("Array.with of owning elements", () => {
	test("every slot gets its own copy", async () => {
		await run(
			"array_with_owning_elems",
			`
mv struct Leaf {
	var int v
	mv string s
}

func total = (Array<Leaf> kids, out int) {
	var t = 0
	for k of kids {
		t += k.v + k.s.length
	}
	return t
}

pub func main = () {
	const kids = Array.with(Leaf(2, "ab"), 3)
	Console.write_line("\\{kids.length} \\{total(kids)}")
}
`,
			"3 12\n",
		);
	});

	test("an element with no copy() is rejected", () => {
		expect(
			errors(`
mv struct Node {
	var int v
	var Array<Node> kids
}

pub func main = () {
	const kids = Array.with(Node(2, Array<Node>()), 2)
	Console.write_line("\\{kids.length}")
}
`),
		).toContain(
			"Array.with() would share the seed's heap memory between slots --> give 'Node' a copy(), or fill the slots with set()",
		);
	});
});

describe("moving an Array<T> into an owner", () => {
	test("a move on one branch still frees the array on the other", async () => {
		await run(
			"array_field_conditional_move",
			`
mv struct Holder {
	var Array<int> xs
}

func big = (int x, out bool) {
	return x > 2
}

func run = (int n) {
	const a = Array.with(1, 3)
	if big(n) {
		const h = Holder(mv a)
		Console.write_line("held \\{h.xs.length}")
	}
	Console.write_line("done")
}

pub func main = () {
	run(1)
	run(5)
}
`,
			"done\nheld 3\ndone\n",
		);
	});
	test("set() on owning elements frees the old slot and copies the value", async () => {
		await run(
			"array_set_owning_elems",
			`
mv struct Node: Copyable {
	var int v
	var Array<int> xs

	func copy = (self, out Node) {
		return Node(self.v, self.xs.copy())
	}
}

mv struct Leaf {
	var int v
	mv string s
}

mv struct Tree {
	var Array<Node> kids
	var Array<Leaf> leaves
}

pub func main = () {
	var t = Tree(Array.with(Node(2, Array.with(0, 2)), 2), Array.with(Leaf(1, "a"), 2))
	if t.kids.length > 1 {
		t.kids.set(1, Node(5, Array.with(0, 3)))
	}
	if t.leaves.length > 1 {
		t.leaves.set(1, Leaf(4, "x" + "yz"))
	}
	var kids = Array.with(Node(2, Array.with(0, 2)), 2)
	const n = Node(5, Array.with(0, 3))
	if kids.length > 1 {
		kids.set(1, n)
		kids.set(0, n.copy())
	}
	var ls = Array.with(Leaf(1, "a"), 2)
	const l = Leaf(4, "x" + "yz")
	if ls.length > 1 {
		ls.set(1, l)
	}
	var total = 0
	for k of t.kids {
		total += k.xs.length
	}
	for x of t.leaves {
		total += x.s.length
	}
	for k of kids {
		total += k.xs.length
	}
	for x of ls {
		total += x.s.length
	}
	Console.write_line("\\{t.kids.length} \\{t.leaves.length} \\{total} \\{n.xs.length}")
}
`,
			"2 2 19 3\n",
		);
	});

	// `#destroy` output is native-only (JS has no destructors).
	test("Array<Self> elements run the user #destroy and the field walk", async () => {
		await build_and_check_output(
			`import System
mv struct Node: Copyable {
	var int v
	mv string tag
	var Array<Node> kids

	func total = (self, out int) {
		var t = self.v
		for k of self.kids {
			t += k.total()
		}
		return t
	}

	func copy = (self, out Node) {
		return Node(self.v, self.tag.copy(), self.kids.copy())
	}

	#destroy = (self) {
		Console.write("~\\{self.v}")
	}
}
func run = () {
	var n = Node(1, "a" + "b", Array<Node>())
	n.kids = Array.with(Node(2, "c" + "d", Array<Node>()), 2)
	Console.write("\\{n.total()} ")
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
			"array_self_user_destroy",
			"5 ~1~2~2~2\n",
			true,
			{ js: false, audit: true },
		);
	});

	test("set() on a user-#destroy element destroys the displaced slot", async () => {
		await build_and_check_output(
			`import System
mv struct Leaf: Copyable {
	var int v
	mv string s

	func copy = (self, out Leaf) {
		return Leaf(self.v, self.s.copy())
	}

	#destroy = (self) {
		Console.write("~\\{self.v}")
	}
}

mv struct Box {
	var Array<Leaf> ls
}

func run = () {
	var b = Box(Array<Leaf>())
	b.ls = Array.with(Leaf(1, "a" + "b"), 2)
	const l = Leaf(4, "x" + "yz")
	if b.ls.length > 1 {
		b.ls.set(1, l)
	}
	for x of b.ls {
		Console.write("\\{x.v}\\{x.s} ")
	}
	Console.write("\\{b.ls.length}| ")
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
			"array_set_user_destroy",
			"~11ab 4xyz 2| ~1~4~1~4\n",
			true,
			{ js: false, audit: true },
		);
	});
});

describe("array_field_literal_default", () => {
	// A `T[]` struct field without a length is the dynamic `Array<T>` (SPEC:
	// `Array<T>` is `T[]`): it can be reassigned an array of any length, so it is
	// a heap buffer the struct owns, never inline storage sized by its default.
	// A literal default builds that buffer, copying string literals in so the
	// field owns every element. The audit runtime flags a leak or a bad free.
	describe("a dynamic array field with a literal default", () => {
		const bag = (spell: string, init: string, methods = "") => `import System

mv struct Bag {
	var ${spell} items = ${init}
${methods}
}
`;

		const read = `const b = Bag()\n\tConsole.write_line("\\{b.items.length} " + b.items.at_or(1, "-"))`;

		const cases: [string, string, string, string][] = [
			["bare literals", bag("string[]", `["a", "b"]`), read, "2 b"],
			["bare copies", bag("string[]", `["a".copy(), "b".copy()]`), read, "2 b"],
			["mixed literal and copy", bag("string[]", `["a", "b".copy()]`), read, "2 b"],
			["Array<string>", bag("Array<string>", `["a", "b"]`), read, "2 b"],
			[
				"ints",
				bag("int[]", `[4, 5, 6]`),
				`const b = Bag()\n\tConsole.write_line("\\{b.items.length} \\{b.items.at_or(2, 0)}")`,
				"3 6",
			],
			[
				"copied out",
				bag("string[]", `["a", "b"]`),
				`const b = Bag()\n\tconst xs = b.items.copy()\n\tConsole.write_line("\\{xs.length} " + xs.at_or(0, "-"))`,
				"2 a",
			],
			[
				"reassigned to another length",
				bag("string[]", `["a", "b".copy()]`),
				`var b = Bag()\n\tb.items = ["x".copy(), "y".copy(), "z".copy()]\n\tConsole.write_line("\\{b.items.length} " + b.items.at_or(2, "-"))`,
				"3 z",
			],
			[
				"returned by a method",
				bag(
					"string[]",
					`["a", "b"]`,
					`\n\tfunc items_copy = (self, out string[]) {\n\t\treturn self.items.copy()\n\t}`,
				),
				`const b = Bag()\n\tconst xs = b.items_copy()\n\tConsole.write_line("\\{xs.length}")`,
				"2",
			],
		];

		for (const [label, prelude, body, out] of cases) {
			const slug = label.replaceAll(/[^a-z]+/gi, "_").toLowerCase();
			for (const arch of ["c", "aarch64"] as const) {
				test(`${label} (${arch})`, async () => {
					await build_and_check_output(
						`${prelude}\npub func main = () {\n\t${body}\n}\n`,
						`array_field_default_${slug}_${arch}`,
						out,
						true,
						{ arches: [arch] },
					);
				});
			}
		}

		test("a plain struct can't hold one", () => {
			const messages = parse_program(
				`import System\n\nstruct Bag {\n\tvar string[] items = ["a", "b"]\n}\n`,
			).errors.map((e) => e.message);
			expect(messages.some((m) => m.includes("mark the struct `mv struct Bag`"))).toBe(true);
		});
	});

	describe("a method returning a fresh array literal", () => {
		for (const [label, literal] of [
			["literals", `["x", "y"]`],
			["copies", `["x".copy(), "y".copy()]`],
		] as const) {
			for (const arch of ["c", "aarch64"] as const) {
				test(`${label} (${arch})`, async () => {
					await build_and_check_output(
						`import System

struct Maker {
	var int seed = 0

	func fresh = (self, out string[]) {
		return ${literal}
	}
}

pub func main = () {
	const m = Maker()
	const xs = m.fresh()
	Console.write_line("\\{xs.length} " + xs.at_or(1, "-"))
}
`,
						`array_method_fresh_${label}_${arch}`,
						"2 y",
						true,
						{ arches: [arch] },
					);
				});
			}
		}
	});
});
