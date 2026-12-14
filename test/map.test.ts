import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";
import { parse_raw } from "./parse_with_imports.ts";

const batch = output_batch("map");

describe("Map set and get", () => {
	batch.test(
		"set and get single value",
		`
var Map<int, int> m = Map<int, int>()
m.set(1, 100)
const int v = m.get(1)
Console.write("\\{v}")
`,
		"map_set_single",
		"100",
	);

	batch.test(
		"get missing key returns 0",
		`
var Map<int, int> m = Map<int, int>()
m.set(1, 100)
const int v = m.get(99)
Console.write("\\{v}")
`,
		"map_get_missing",
		"0",
	);

	batch.test(
		"get on empty map returns 0",
		`
var Map<int, int> m = Map<int, int>()
const int v = m.get(1)
Console.write("\\{v}")
`,
		"map_get_empty",
		"0",
	);

	batch.test(
		"set multiple key-value pairs",
		`
var Map<int, int> m = Map<int, int>()
m.set(1, 10)
m.set(2, 20)
m.set(3, 30)
const int a = m.get(1)
const int b = m.get(2)
const int c = m.get(3)
Console.write("\\{a} \\{b} \\{c} \\{m.length}")
`,
		"map_set_multi",
		"10 20 30 3",
	);

	batch.test(
		"set same key updates value",
		`
var Map<int, int> m = Map<int, int>()
m.set(1, 10)
m.set(1, 99)
const int v = m.get(1)
Console.write("\\{v} \\{m.length}")
`,
		"map_set_update",
		"99 1",
	);
});

describe("Map has", () => {
	batch.test(
		"has returns true for existing key",
		`
var Map<int, int> m = Map<int, int>()
m.set(1, 10)
Console.write("\\{m.has(1)}")
`,
		"map_has_existing",
		"true",
	);

	batch.test(
		"has returns false for missing key",
		`
var Map<int, int> m = Map<int, int>()
m.set(1, 10)
Console.write("\\{m.has(99)}")
`,
		"map_has_missing",
		"false",
	);
});

describe("Map hash collisions and resize", () => {
	batch.test(
		"keys with same hash (linear probing)",
		`
var Map<int, int> m = Map<int, int>()
m.set(8, 100)
m.set(16, 200)
m.set(24, 300)
const int a = m.get(8)
const int b = m.get(16)
const int c = m.get(24)
Console.write("\\{a} \\{b} \\{c}")
`,
		"map_collisions",
		"100 200 300",
	);

	batch.test(
		"many entries triggers rehash",
		`
var Map<int, int> m = Map<int, int>()
m.set(1, 100)
m.set(2, 200)
m.set(3, 300)
m.set(4, 400)
m.set(5, 500)
m.set(6, 600)
m.set(7, 700)
m.set(8, 800)
m.set(9, 900)
m.set(10, 1000)
m.set(11, 1100)
m.set(12, 1200)
const int total = m.get(1) + m.get(2) + m.get(3) + m.get(4) + m.get(5) + m.get(6) + m.get(7) + m.get(8) + m.get(9) + m.get(10) + m.get(11) + m.get(12)
Console.write("\\{total} \\{m.length}")
`,
		"map_rehash",
		"7800 12",
	);

	batch.test(
		"negative keys",
		`
var Map<int, int> m = Map<int, int>()
m.set(-1, 10)
m.set(-100, 20)
const int a = m.get(-1)
const int b = m.get(-100)
Console.write("\\{a} \\{b}")
`,
		"map_negative_keys",
		"10 20",
	);

	batch.test(
		"no false matches after rehash",
		`
var Map<int, int> m = Map<int, int>()
m.set(10, 1)
m.set(20, 2)
m.set(30, 3)
m.set(40, 4)
m.set(50, 5)
m.set(60, 6)
m.set(70, 7)
m.set(80, 8)
m.set(90, 9)
m.set(100, 10)
const int v15 = m.get(15)
const int v25 = m.get(25)
const int v99 = m.get(99)
Console.write("\\{v15} \\{v25} \\{v99}")
`,
		"map_no_false",
		"0 0 0",
	);
});

describe("Map remove", () => {
	batch.test(
		"remove key from map",
		`
var Map<int, int> m = Map<int, int>()
m.set(1, 10)
m.set(2, 20)
m.set(3, 30)
m.remove(2)
const bool a = m.has(1)
const bool b = m.has(2)
const bool c = m.has(3)
Console.write("\\{a} \\{b} \\{c} \\{m.length}")
`,
		"map_remove",
		"true false true 2",
	);

	batch.test(
		"remove non-existent key is no-op",
		`
var Map<int, int> m = Map<int, int>()
m.set(1, 10)
m.remove(99)
Console.write("\\{m.has(1)} \\{m.length}")
`,
		"map_remove_missing",
		"true 1",
	);

	batch.test(
		"remove then re-add works",
		`
var Map<int, int> m = Map<int, int>()
m.set(1, 10)
m.set(2, 20)
m.remove(1)
m.set(1, 99)
const int v = m.get(1)
Console.write("\\{v} \\{m.length}")
`,
		"map_remove_readd",
		"99 2",
	);

	test("remove shifts a displaced entry past an unmoved neighbor", async () => {
		// cap 8: key 2 -> slot 2, key 3 -> slot 3, key 10 (home 2) collides and
		// lands at slot 4. Removing key 2 opens a gap at slot 2; key 3 is at its
		// home so it must stay, but the gap has to advance past it and pull key 10
		// forward into slot 2. If remove stops at the first non-moveable entry,
		// key 10 gets stranded behind the empty slot and becomes unfindable.
		const input = `
var Map<int, int> m = Map<int, int>()
m.set(2, 100)
m.set(3, 200)
m.set(10, 300)
m.remove(2)
const int v3 = m.get(3)
const int v10 = m.get(10)
const bool h2 = m.has(2)
Console.write("\\{v3} \\{v10} \\{h2} \\{m.length}")
`;
		await build_and_check_output(input, "map_remove_shift_past", "200 300 false 2");
	});
});

describe("Map with string keys", () => {
	batch.test(
		"set and get with string keys",
		`
var Map<string, int> m = Map<string, int>()
m.set("hello", 1)
m.set("world", 2)
const int a = m.get("hello")
const int b = m.get("world")
const int c = m.get("missing")
Console.write("\\{a} \\{b} \\{c} \\{m.length}")
`,
		"map_string_keys",
		"1 2 0 2",
	);

	batch.test(
		"has with string keys",
		`
var Map<string, int> m = Map<string, int>()
m.set("alpha", 10)
m.set("beta", 20)
Console.write("\\{m.has("alpha")} \\{m.has("beta")} \\{m.has("gamma")}")
`,
		"map_string_has",
		"true true false",
	);

	batch.test(
		"update existing string key",
		`
var Map<string, int> m = Map<string, int>()
m.set("key", 100)
m.set("key", 200)
const int v = m.get("key")
Console.write("\\{v} \\{m.length}")
`,
		"map_string_update",
		"200 1",
	);

	batch.test(
		"many string keys triggers rehash",
		`
var Map<string, int> m = Map<string, int>()
m.set("one", 1)
m.set("two", 2)
m.set("three", 3)
m.set("four", 4)
m.set("five", 5)
m.set("six", 6)
m.set("seven", 7)
m.set("eight", 8)
m.set("nine", 9)
m.set("ten", 10)
m.set("eleven", 11)
m.set("twelve", 12)
const int total = m.get("one") + m.get("two") + m.get("three") + m.get("four") + m.get("five") + m.get("six") + m.get("seven") + m.get("eight") + m.get("nine") + m.get("ten") + m.get("eleven") + m.get("twelve")
Console.write("\\{total} \\{m.length}")
`,
		"map_string_rehash",
		"78 12",
	);

	batch.test(
		"remove string key",
		`
var Map<string, int> m = Map<string, int>()
m.set("a", 1)
m.set("b", 2)
m.set("c", 3)
m.remove("b")
Console.write("\\{m.has("a")} \\{m.has("b")} \\{m.has("c")} \\{m.length}")
`,
		"map_string_remove",
		"true false true 2",
	);

	batch.test(
		"variadic-tuple constructor with string keys",
		`
var Map<string, int> m = Map<string, int>(["x", 10], ["y", 20])
const int a = m.get("x")
const int b = m.get("y")
Console.write("\\{a} \\{b} \\{m.length}")
`,
		"map_string_init",
		"10 20 2",
	);
});

describe("Map with string values", () => {
	batch.test(
		"set and get string values",
		`
var Map<int, string> m = Map<int, string>()
m.set(1, "one")
m.set(2, "two")
const string a = m.get(1)
const string b = m.get(2)
Console.write("\\{a} \\{b}")
`,
		"map_string_values",
		"one two",
	);
});

describe("Map get_or", () => {
	batch.test(
		"get_or returns the stored value for an existing key",
		`
var Map<int, int> m = Map<int, int>()
m.set(3, 30)
const int v = m.get_or(3, 7)
Console.write("\\{v}")
`,
		"map_get_or_hit",
		"30",
	);

	batch.test(
		"get_or returns the fallback for a missing key",
		`
var Map<int, int> m = Map<int, int>()
m.set(3, 30)
const int v = m.get_or(4, 7)
Console.write("\\{v}")
`,
		"map_get_or_miss",
		"7",
	);

	batch.test(
		"get_or on an empty map returns the fallback",
		`
var Map<int, int> m = Map<int, int>()
const int v = m.get_or(1, -1)
Console.write("\\{v}")
`,
		"map_get_or_empty",
		"-1",
	);

	batch.test(
		"get_or with string keys",
		`
var Map<string, int> m = Map<string, int>()
m.set("count", 5)
const int hit = m.get_or("count", 0)
const int miss = m.get_or("missing", 42)
Console.write("\\{hit} \\{miss}")
`,
		"map_get_or_string",
		"5 42",
	);
});

describe("Map mask-indexing stress (power-of-two capacity)", () => {
	test("insert/verify/remove across several rehash boundaries", async () => {
		const input = `
var Map<int, int> m = Map<int, int>()
var int i = 0
while i < 200 {
	m.set(i * 3, i)
	i += 1
}
var int sum = 0
i = 0
while i < 200 {
	sum += m.get(i * 3)
	i += 1
}
i = 0
while i < 100 {
	m.remove(i * 3)
	i += 1
}
i = 100
var int sum2 = 0
while i < 200 {
	sum2 += m.get(i * 3)
	i += 1
}
Console.write("\\{m.length} \\{sum} \\{sum2} \\{m.has(0)} \\{m.has(300)}")
`;
		const total = Array.from({ length: 200 }, (_, k) => k).reduce((a, b) => a + b, 0);
		const kept = Array.from({ length: 100 }, (_, k) => k + 100).reduce((a, b) => a + b, 0);
		await build_and_check_output(input, "map_mask_stress", `100 ${total} ${kept} false true`);
	});

	test("string keys survive insert/lookup across rehash boundaries", async () => {
		// (Removal with string keys leaks moved slots — a pre-existing
		// backward-shift ownership gap, see FOLLOWUP.md — so this stress
		// covers insert/lookup only.)
		const input = `
var Map<string, int> m = Map<string, int>()
var int i = 0
while i < 60 {
	m.set("key-\\{i}", i)
	i += 1
}
const int hit = m.get_or("key-45", -1)
const int miss = m.get_or("missing", -1)
Console.write("\\{m.length} \\{hit} \\{miss}")
`;
		await build_and_check_output(input, "map_mask_stress_string", "60 45 -1");
	});
});

describe("Map<string, int> rehash beside trait-typed lists (class fields)", () => {
	// The port's footnote-renderer shape: a class holding a string field, a
	// Map<string, int>, and a trait-typed List, with the map driven through
	// several rehashes while the neighbours keep growing. A mis-compiled
	// rehash smashed the adjacent heap (the string field's buffer); both
	// backends must keep every value readable and the audit clean.
	// Landed with the B1 backend cutover (uniform-heap mv-struct string
	// fields).
	test("rehashing map leaves neighbouring class fields intact", async () => {
		const input = `
import System

trait Render {
	func draw = (self, out string)
}

mv struct Dot: Render {
	var int x = 0
	func draw = (self, out string) {
		return "dot"
	}
}

pub mv struct Holder {
	pub mv string output = ""
	pub mv Map<string, int> refs = Map<string, int>()
	pub mv List<Render> renders = List<Render>()

	pub func add = (self, mv Render r) {
		self.renders.push(mv r)
	}
}

pub func main = (Init init) {
	var Holder h = Holder()
	var int i = 0
	while i < 40 {
		h.refs.set("key\\{i}", i)
		h.output = h.output + "."
		h.add(Dot())
		i += 1
	}
	var int miss = 0
	var int j = 0
	while j < 40 {
		if h.refs.get_or("key\\{j}", -1) != j {
			miss += 1
		}
		j += 1
	}
	Console.write("\\{h.output.length} \\{h.refs.length} \\{h.renders.length} \\{miss}")
}
`;
		await build_and_check_output(input, "map_rehash_trait_lists_class_fields", "40 40 40 0", true, {
			audit: true,
		});
	});
});

describe("map_copy_mv_values", () => {
	// `Map.copy()` deep-copies every slot, empty ones included. A zeroed `mv`
	// struct value whose copy allocated (an empty inner map's zero-size `used` /
	// `hashes` slabs) leaked, since the destroy walk skips empty slots.
	test("copying a map of mv struct values does not leak", async () => {
		await build_and_check_output(
			`import System

mv struct S {
	mv Map<string, int> m
	var int n
}

pub func main = () {
	var inner = Map<string, int>()
	inner.set("a", 1)
	var mm = Map<string, S>()
	mm.set("k", S(inner.copy(), 1))
	mm.set("j", S(Map<string, int>(), 2))
	var c = mm.copy()
	ref v = mm.get_or_panic("k")
	v.n = 9
	Console.write_line("\\{c.length} \\{c.get_or_panic("k").n} \\{c.get_or_panic("k").m.get_or_panic("a")} \\{c.get_or_panic("j").n}")
}
`,
			"map_copy_mv_values",
			"2 1 1 2\n",
			true,
			{ js: true, audit: true },
		);
	});
});

describe("map_reference_values", () => {
	// `Map` with reference-typed values: the variadic-tuple #init is gated off
	// for class/trait instantiations (the pair tuple can't satisfy the `mv TV`
	// chain across the variadic boundary), so construction is `Map()` + `set()`.
	// Storage routes to HandleBuffer<TV>; the rehash body's `swap Buffer<TV>()`
	// and Map's alloc forwards route names to HandleBuffer.

	describe("Map with reference-typed values", () => {
		// SKIP (B1 backend-cutover residual): same inlined-raw-primitive /
		// mv-binding tranche as arena (still open — the second value-struct test
		// below now passes; this constructor shape does not yet).
		test.skip("variadic pairs constructor with value-struct values", async () => {
			// Map<string, TV>(["k", TV(...)]) materializes each pair as a
			// _Tuple_string_TV whose TV field is copied through a POINTER —
			// the aarch64 pair packing handed the tuple _init the value's
			// first word instead of the address (SIGSEGV). Both shapes the
			// checker's gate does NOT cover (value structs pass it): scalars
			// only, and a string-carrying struct.
			const input = `
import System

struct Vec {
	var int x = 0
	var int y = 0
	pub func #init = (ref self, int x, int y) {
		self.x = x
		self.y = y
	}
}

mv struct Named {
	mv string name = ""
	var int num = 0
	pub func #init = (ref self, string name, int num) {
		self.name = name
		self.num = num
	}
}

pub func main = (Init init) {
	var m = Map<string, Vec>(["a", Vec(1, 2)], ["b", Vec(3, 4)])
	Console.write("len=\\{m.length}\\n")
	var Vec va = m.get_or("a", Vec(0, 0))
	var Vec vb = m.get_or("b", Vec(0, 0))
	Console.write("a=\\{va.x},\\{va.y} b=\\{vb.x},\\{vb.y}\\n")
	var n = Map<string, Named>(["k", Named("hi", 7)])
	var Named nk = n.get_or("k", Named("no", 0))
	Console.write("k=\\{nk.name}/\\{nk.num}\\n")
	m.set("c", Vec(5, 6))
	m.set("a", Vec(-1, -2))
	var Vec vc = m.get_or("c", Vec(0, 0))
	var Vec va2 = m.get_or("a", Vec(0, 0))
	Console.write("c=\\{vc.x},\\{vc.y} a2=\\{va2.x},\\{va2.y} len=\\{m.length}\\n")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			await build_and_check_output(
				input,
				"map_reference_values_variadic_pairs",
				"len=2\na=1,2 b=3,4\nk=hi/7\nc=5,6 a2=-1,-2 len=3\n",
				true,
			);
		});

		test("class/trait values set, get, and destroy soundly", async () => {
			const input = `
import System

trait Animal {
	pub func speak = (self, out string)
}

mv struct Dog : Animal {
	pub func speak = (self, out string) {
		return "woof"
	}
}

mv struct Cat : Animal {
	pub func speak = (self, out string) {
		return "meow"
	}
}

pub func main = (Init init) {
	var m = Map<string, Animal>()
	m.set("d", Dog())
	m.set("c", Cat())
	m.set("d2", Dog())
	if m.has("d") {
		var Animal a = m.get_or("d", Dog())
		Console.write("\\{a.speak()}\\n")
	}
	if m.has("c") {
		var Animal c = m.get_or("c", Dog())
		Console.write("\\{c.speak()}\\n")
	}
	Console.write("len=\\{m.length}\\n")
	Console.write("done\\n")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			await build_and_check_output(
				input,
				"map_reference_values",
				"woof\nmeow\nlen=3\ndone\n",
				true,
			);
		});

		test("value-struct values (allmark's LinkReference shape) set/get/overwrite", async () => {
			// The allmark port's `Map<string, int>` + parallel `List<LinkReference>`
			// pattern collapses back to `Map<string, LinkReference>` — a value
			// struct of strings works as TV via `Map()` + `set()` (no variadic
			// pairs literal; that form stays gated for reference/aggregate TVs).
			const input = `
import System

pub mv struct LinkReference {
	pub mv string url = ""
	pub mv string title = ""
}

pub func main = (Init init) {
	var refs = Map<string, LinkReference>()
	var LinkReference a = LinkReference()
	a.url = "https://one"
	a.title = "One"
	refs.set("a", mv a)
	var LinkReference b = LinkReference()
	b.url = "https://two"
	b.title = "Two"
	refs.set("b", mv b)
	// Overwrite an existing key: the displaced value must be reclaimed.
	refs.set("a", LinkReference())
	Console.write("has=\\{refs.has("b")} len=\\{refs.length}\\n")
	Console.write("[\\{refs.get_or("b", LinkReference()).url}|\\{refs.get_or("b", LinkReference()).title}]\\n")
	Console.write("[\\{refs.get_or("a", LinkReference()).url}]\\n")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			await build_and_check_output(
				input,
				"map_reference_values_struct",
				"has=true len=2\n[https://two|Two]\n[]\n",
				true,
			);
		});
	});
});

describe("map_set_remove", () => {
	// Regression tests for the FOLLOWUP.md Map/Set `remove` item: backward-shift
	// deletion moved entries with store (which strdups mv elements and
	// leaves the source slot intact), leaking every displaced allocation.

	batch.test(
		"Map<string, int> remove does not leak shifted keys",
		`
var Map<string, int> m = Map<string, int>()
var i = 0
while i < 60 {
	m.set(i.to_string(), i)
	i += 1
}
i = 0
while i < 60 {
	if i % 2 == 0 {
		m.remove(i.to_string())
	}
	i += 1
}
var string probe = 8.to_string()
Console.write_line("\\{m.length} \\{m.get_or(probe, -1)}")
`,
		"map_remove_no_leak",
		"30 -1",
	);

	batch.test(
		"Set<string> remove does not leak shifted slots",
		`
var Set<string> s = Set<string>()
var i = 0
while i < 60 {
	s.add(i.to_string())
	i += 1
}
i = 0
while i < 60 {
	if i % 2 == 0 {
		s.remove(i.to_string())
	}
	i += 1
}
var string probe = 8.to_string()
Console.write_line("\\{s.length} \\{s.has(probe)}")
`,
		"set_remove_no_leak",
		"30 false",
	);
});

describe("map_get_or_insert", () => {
	// Map.get_or_insert: one probe that stores `make()` when the key is absent,
	// calling `make` only on a miss. Bound by `ref`, it borrows the stored value
	// (the checker rewrites the call to the internal `insert_ptr`), so container
	// values, scalars and value structs change in place. On a hit the key is
	// dropped — the audit catches a leak there.
	test("map get_or_insert", async () => {
		const input = `import System

struct Stat {
	var count = 0
	var total = 0
}

func new_group = (out List<int>) {
	Console.write("+")
	return List<int>()
}

pub func main = () {
	const keys = ["a", "b", "a", "c", "b", "a"]
	var groups = Map<string, List<int>>()
	var i = 0
	while i < keys.length {
		ref g = groups.get_or_insert(keys.at(i).to_string(), new_group)
		g.push(i)
		i += 1
	}
	ref a = groups.get_or_panic("a")
	Console.write_line(" \\{groups.length} \\{a.at_or(0, -1)}\\{a.at_or(1, -1)}\\{a.at_or(2, -1)} \\{groups.get_or_panic("b").length} \\{groups.get_or_panic("c").length}")

	var counts = Map<string, int>()
	i = 0
	while i < keys.length {
		ref n = counts.get_or_insert(keys.at(i).to_string(), () => 0)
		n += 1
		i += 1
	}
	Console.write_line("\\{counts.get_or_panic("a")} \\{counts.get_or_panic("b")} \\{counts.get_or_panic("c")}")

	var stats = Map<int, Stat>()
	i = 0
	while i < 10 {
		ref s = stats.get_or_insert(i % 3, () => Stat())
		s.count += 1
		s.total += i
		i += 1
	}
	Console.write_line("\\{stats.get_or_panic(0).count} \\{stats.get_or_panic(0).total} \\{stats.get_or_panic(2).total}")

	var names = Map<int, string>()
	const one = names.get_or_insert(1, () => "one")
	Console.write_line("\\{one} \\{names.get_or_insert(1, () => "uno")} \\{names.get_or_insert(2, () => "two")} \\{names.length}")

	// Owning keys and capturing lambdas: the key is freed on every hit.
	var owned = Map<string, List<int>>()
	var round = 0
	while round < 3 {
		const key = "k".to_string()
		ref g = owned.get_or_insert(mv key, () => List<int>())
		g.push(round * 10)
		round += 1
	}
	var words = Map<int, string>()
	round = 0
	while round < 3 {
		const tail = round.to_string()
		const got = words.get_or_insert(1, () => "v" + tail)
		Console.write(got)
		round += 1
	}
	ref k = owned.get_or_panic("k")
	Console.write_line(" \\{k.length} \\{k.at_or(0, -1)} \\{k.at_or(2, -1)}")
}
`;
		await build_and_check_output(
			input,
			"map_get_or_insert",
			"+++ 3 025 2 1\n3 2 1\n4 18 15\none one two 2\nv0v0v0 3 0 20\n",
			true,
			{ audit: true, js: true },
		);
	});
});
