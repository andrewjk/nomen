import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports, { parse_raw, parse_program } from "./parse_with_imports.ts";

describe("map", () => {
	const batch = output_batch("map");

	describe("Map set and get", () => {
		batch.test(
			"a struct key with a value built in the call",
			`
mv struct Version: Hashable, Equatable {
	mv string label
	var int major
}
mv struct Person {
	mv string name
	mv List<int> scores
}
var people = Map<Version, Person>()
for i of 0..4 {
	people.set(Version("v\\{i % 2}", i % 2), Person("p\\{i}", List<int>()))
}
Console.write("\\{people.length} \\{people.get_or_panic(Version("v1", 1)).name}")
`,
			"map_struct_key_in_place",
			"2 p3",
			{ js: true },
		);

		batch.test(
			"power-of-two strided keys, set, get and remove",
			`
// int keys hash to themselves; Map mixes the hash before taking a slot, so
// keys that share their low bits still spread over the table.
var m = Map<int, int>()
for i of 0..3000 {
	m.set(i * 4096, i)
}
for i of 0..1500 {
	m.remove(i * 8192)
}
var sum = 0
for i of 0..3000 {
	sum += m.get_or(i * 4096, 0)
}
var s = Set<int>()
for i of 0..3000 {
	s.add(i << 20)
}
Console.write("\\{m.length} \\{sum} \\{s.length} \\{m.has(4096)} \\{m.has(0)}")
`,
			"map_strided_keys",
			"1500 2250000 3000 true false",
		);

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

		// cap 8: key 2 -> slot 2, key 3 -> slot 3, key 10 (home 2) collides and
		// lands at slot 4. Removing key 2 opens a gap at slot 2; key 3 is at its
		// home so it must stay, but the gap has to advance past it and pull key 10
		// forward into slot 2. If remove stops at the first non-moveable entry,
		// key 10 gets stranded behind the empty slot and becomes unfindable.
		batch.test(
			"remove shifts a displaced entry past an unmoved neighbor",
			`
var Map<int, int> m = Map<int, int>()
m.set(2, 100)
m.set(3, 200)
m.set(10, 300)
m.remove(2)
const int v3 = m.get(3)
const int v10 = m.get(10)
const bool h2 = m.has(2)
Console.write("\\{v3} \\{v10} \\{h2} \\{m.length}")
`,
			"map_remove_shift_past",
			"200 300 false 2",
		);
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
		{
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
			batch.test(
				"insert/verify/remove across several rehash boundaries",
				input,
				"map_mask_stress",
				`100 ${total} ${kept} false true`,
			);
		}

		// (Removal with string keys leaks moved slots — a pre-existing
		// backward-shift ownership gap, see FOLLOWUP.md — so this stress
		// covers insert/lookup only.)
		batch.test(
			"string keys survive insert/lookup across rehash boundaries",
			`
var Map<string, int> m = Map<string, int>()
var int i = 0
while i < 60 {
	m.set("key-\\{i}", i)
	i += 1
}
const int hit = m.get_or("key-45", -1)
const int miss = m.get_or("missing", -1)
Console.write("\\{m.length} \\{hit} \\{miss}")
`,
			"map_mask_stress_string",
			"60 45 -1",
		);
	});

	describe("Map<string, int> rehash beside trait-typed lists (class fields)", () => {
		// The port's footnote-renderer shape: a class holding a string field, a
		// Map<string, int>, and a trait-typed List, with the map driven through
		// several rehashes while the neighbours keep growing. A mis-compiled
		// rehash smashed the adjacent heap (the string field's buffer); both
		// backends must keep every value readable and the audit clean.
		// Landed with the B1 backend cutover (uniform-heap mv-struct string
		// fields).
		batch.test(
			"rehashing map leaves neighbouring class fields intact",
			`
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

	pub func add = (ref self, mv Render r) {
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
`,
			"map_rehash_trait_lists_class_fields",
			"40 40 40 0",
			{ raw: true },
		);
	});

	describe("map_copy_mv_values", () => {
		// `Map.copy()` deep-copies every slot, empty ones included. A zeroed `mv`
		// struct value whose copy allocated (an empty inner map's zero-size `used` /
		// `hashes` slabs) leaked, since the destroy walk skips empty slots.
		batch.test(
			"copying a map of mv struct values does not leak",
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
			{ raw: true, js: true },
		);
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

			batch.test(
				"class/trait values set, get, and destroy soundly",
				`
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
`,
				"map_reference_values",
				"woof\nmeow\nlen=3\ndone\n",
				{ raw: true },
			);

			// The allmark port's `Map<string, int>` + parallel `List<LinkReference>`
			// pattern collapses back to `Map<string, LinkReference>` — a value
			// struct of strings works as TV via `Map()` + `set()` (no variadic
			// pairs literal; that form stays gated for reference/aggregate TVs).
			batch.test(
				"value-struct values (allmark's LinkReference shape) set/get/overwrite",
				`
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
`,
				"map_reference_values_struct",
				"has=true len=2\n[https://two|Two]\n[]\n",
				{ raw: true },
			);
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
		batch.test(
			"map get_or_insert",
			`import System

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
`,
			"map_get_or_insert",
			"+++ 3 025 2 1\n3 2 1\n4 18 15\none one two 2\nv0v0v0 3 0 20\n",
			{ raw: true, js: true },
		);
	});
});

describe("map_add", () => {
	const batch = output_batch("map_add");

	// Map.add: one probe for the counting shape `m.set(k, m.get_or(k, 0) + 1)`.
	// It inserts `amount` for a new key and adds to the stored number otherwise.
	// The arithmetic is guarded by `TV_IS_NUMBER`, so a map whose values aren't
	// numbers still builds.

	batch.test(
		"Map.add counts string keys",
		`
var counts = Map<string, int>()
counts.add("a", 1)
counts.add("b", 5)
counts.add("a", 1)
counts.add("a", -3)
Console.write("\\{counts.get_or("a", 0)} \\{counts.get_or("b", 0)} \\{counts.length}")
`,
		"map_add_string_keys",
		"-1 5 2",
	);

	// key 5 collects 5, 102, 199, ..., 975: 11 terms summing to 5390.
	batch.test(
		"Map.add grows through rehash",
		`
var counts = Map<int, int>()
var i = 0
while i < 1000; i += 1 {
	counts.add(i % 97, i)
}
var total = 0
var k = 0
while k < 97; k += 1 {
	total += counts.get_or(k, 0)
}
Console.write("\\{counts.length} \\{total} \\{counts.get_or(5, 0)}")
`,
		"map_add_rehash",
		"97 499500 5390",
	);

	// Mostly-new string keys: the miss path inserts at the slot `add` already
	// probed, and re-probes only when the table grows under it.
	batch.test(
		"Map.add inserts new string keys through growth",
		`
var counts = Map<string, int>()
var i = 0
while i < 300; i += 1 {
	counts.add("k" + (i % 150).to_string(), 1)
}
var ok = 0
var k = 0
while k < 150; k += 1 {
	if counts.get_or("k" + k.to_string(), 0) == 2 {
		ok += 1
	}
}
Console.write("\\{counts.length} \\{ok}")
`,
		"map_add_new_string_keys",
		"150 150",
	);

	batch.test(
		"Map.add with float values",
		`
var sums = Map<string, float>()
sums.add("x", 1.5)
sums.add("x", 2.25)
Console.write("\\{sums.get_or("x", 0.0)}")
`,
		"map_add_float",
		"3.75",
	);

	batch.test(
		"Map.add leaves non-number maps buildable",
		`
struct Pt {
	var x = 0
}

var pts = Map<string, Pt>()
pts.set("p", Pt())
var counts = Map<string, int>()
counts.add("p", 2)
Console.write("\\{pts.length} \\{counts.get_or("p", 0)}")
`,
		"map_add_mixed",
		"1 2",
	);
});

describe("map_first_insert", () => {
	// An empty Map/Set allocates its table on the first insert through rehash
	// (the load test `0 >= 0` passes, and rehash on an empty table allocates the
	// same buffers), not through an inlined alloc block. Every insert entry point
	// starts from an empty table here, with owning string keys so the audit
	// catches a leaked or double-freed first table.

	test("Map and Set first inserts allocate through rehash", async () => {
		const input = `
var a = Map<string, string>()
a.set("one", "1")
a.set("one", "uno")
var b = Map<string, int>()
b.add("x", 2)
b.add("x", 3)
var c = Map<int, List<int>>()
ref g = c.get_or_insert(7, () => List<int>())
g.push(4)
var d = Map<string, string>()
d.set("k", 1.to_string())
var s = Set<string>()
s.add("p")
s.add("p")
s.add("q")
var e = Map<int, int>()
var i = 0
while i < 100; i += 1 {
	e.set(i, i * i)
}
Console.write("\\{a.get_or("one", "-")} \\{a.length} \\{b.get_or("x", 0)} ")
Console.write("\\{c.get_or_panic(7).length} \\{d.get_or("k", "-")} \\{s.length} ")
Console.write("\\{e.length} \\{e.get_or(99, 0)}")
`;
		await build_and_check_output(input, "map_first_insert", "uno 1 5 1 1 2 100 9801");
	});
});

describe("map_get_ptr", () => {
	const batch = output_batch("map_get_ptr");

	// `Map.get_ptr` — the VALUE SLOT BORROW (PERF_PLAN item 4, the has+get
	// fusion). One probe returns the mapped slot's address (`Buffer.slot_ptr`
	// for Map values), so the LRU hot loop's `has` + `get` pair (two full
	// probes) and the owning-specialized deep copy on every read of a
	// container-bearing value both collapse into a single aliasing probe.
	//
	// `ptr` returns are library-only and every slot-borrow primitive is
	// `internal`, so safe code reaches the primitive
	// through the ELEMENT BORROW rewrite: `ref TV v = map.get_or_panic(k)`
	// lowers to `get_ptr(k)` — the same lowering `ref T x = list.at(i)` gets
	// from `slot_ptr`. The trap-on-absent contract carries over verbatim, so
	// the rewrite is semantics-preserving. Runtime tests run on BOTH backends
	// with the leak auditor on.

	describe("Map element borrow (runtime, both backends)", () => {
		batch.test(
			"ref binding aliases the slot: a write through it is visible to get",
			`
import System

pub func main = (Init init) {
	var m = Map<string, int>()
	m.set("a", 1)
	m.set("b", 2)
	ref int v = m.get_or_panic("a")
	v = 10
	Console.write("\\{m.get("a")} \\{m.get("b")}")
}
`,
			"map_elem_borrow_alias",
			"10 2",
			{ raw: true },
		);

		batch.test(
			"compound assignment writes through the borrow",
			`
import System

pub func main = (Init init) {
	var m = Map<string, int>()
	m.set("a", 1)
	ref int v = m.get_or_panic("a")
	v += 5
	Console.write("\\{m.get("a")}")
}
`,
			"map_elem_borrow_compound",
			"6",
			{ raw: true },
		);

		// A Map<int, Holder> whose value owns a List: an owning read
		// (`get_or_panic` bound to a var) deep-copies the container on every
		// lookup; the ref binding aliases the slot, so a write through the
		// borrow is the slot's own state and no copy is made. Reads go
		// through `at_or` (contract-free) so the bounds verifier is not the
		// thing under test.
		batch.test(
			"struct value: the borrow skips the per-read deep copy",
			`
import System

mv struct Holder {
	mv vals = List<int>()
}

pub func main = (Init init) {
	var m = Map<int, Holder>()
	var h = Holder()
	h.vals.push(7)
	m.set(5, mv h)
	ref Holder slot = m.get_or_panic(5)
	slot.vals.push(9)
	var Holder copy = m.get_or_panic(5).copy()
	Console.write("\\{copy.vals.at_or(0, -1)} \\{copy.vals.at_or(1, -1)} \\{copy.vals.length}")
}
`,
			"map_elem_borrow_struct_value",
			"7 9 2",
			{ raw: true },
		);

		// sum = 2 * (0+1+...+99) = 9900.
		batch.test(
			"read-only alias: reads see the live slot without copying",
			`
import System

pub func main = (Init init) {
	var m = Map<int, int>()
	var int i = 0
	while i < 100; i += 1 {
		m.set(i, i * 2)
	}
	var int sum = 0
	var int j = 0
	while j < 100; j += 1 {
		ref int v = m.get_or_panic(j)
		sum += v
	}
	Console.write("\\{sum}")
}
`,
			"map_elem_borrow_readonly",
			"9900",
			{ raw: true },
		);

		// The slot-store gap, closed: a `ref string` value borrow binds the
		// Map's own value slot (`get_ptr`), so a write through it replaces the
		// slot's pair (temp-first, displaced pair reclaimed — the slot owns
		// its element). The alias read sees the live value and `get` sees the
		// write.
		batch.test(
			"string value: the borrow aliases the slot, a write through it is visible to get",
			`
import System

pub func main = (Init init) {
	var m = Map<int, string>()
	m.set(1, "one")
	ref string v = m.get_or_panic(1)
	Console.write(v)
	v = v + "-uno"
	Console.write(" ")
	Console.write(v)
	Console.write(" ")
	Console.write(m.get_or(1, "?"))
}
`,
			"map_elem_borrow_string_store",
			"one one-uno one-uno",
			{ raw: true },
		);

		// The literal RHS is non-heap (rodata/adopted bytes), so the store must
		// strdup it into the slot — twice over, to prove the displaced free
		// keeps the slot's ownership invariant (audit on: every pair balances).
		batch.test(
			"string value: a literal store through the borrow stays balanced",
			`
import System

pub func main = (Init init) {
	var m = Map<int, string>()
	m.set(1, "seed")
	ref string v = m.get_or_panic(1)
	v = "first"
	Console.write(v)
	v = "second"
	Console.write(" ")
	Console.write(v)
	Console.write(" ")
	Console.write(m.get_or(1, "?"))
}
`,
			"map_elem_borrow_string_literal",
			"first second second",
			{ raw: true },
		);

		test("a set through the map after the lookup invalidates the borrow", () => {
			const parsed = parse_with_imports(`
var m = Map<string, int>()
m.set("a", 1)
ref int v = m.get_or_panic("a")
m.set("b", 2)
Console.write("\\{v}")
`);
			expect(parsed.errors.some((e) => e.message.includes("invalidated"))).toBe(true);
		});
	});

	// The fusion contract in the emitted code: the get_ptr body probes ONCE
	// (one find_slot call), never routes through the copying `load`, and traps
	// on an absent key; the ref-binding site calls get_ptr directly.
	describe("Map.get_ptr (emitted shape)", () => {
		test("C backend: one probe, no deep-copy load", () => {
			const input = `
import System

pub func main = (Init init) {
	var m = Map<int, int>()
	m.set(1, 2)
	ref int v = m.get_or_panic(1)
	Console.write("\\{v}")
}
`;
			const parsed = parse_program(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c", audit: false });
			expect(result.errors ?? []).toEqual([]);
			// The element-borrow rewrite reached the primitive.
			expect(result.code).toContain("long* Map_int_int_get_ptr(");
			// Slice the definition's body: from its signature (prototypes precede
			// definitions) to the trap tail that closes it.
			const sig_idx = result.code.lastIndexOf("long* Map_int_int_get_ptr(");
			const end_idx = result.code.indexOf("exit(EXIT_FAILURE)", sig_idx);
			const get_ptr_fn = result.code.substring(sig_idx, end_idx);
			expect(get_ptr_fn).toBeDefined();
			// One probe: exactly one find_slot call in the body.
			expect(get_ptr_fn.split("find_slot").length - 1).toBe(1);
			// The trap-on-absent contract travels with the rewrite.
			expect(get_ptr_fn).toContain("key not found");
			// The borrow aliases the slot: no copying `load` in the read path.
			expect(get_ptr_fn).toContain("Buffer_int_slot_ptr");
			expect(get_ptr_fn).not.toContain("Buffer_int_load(");
			// The ref binding aliases: the site calls the primitive, no copy.
			expect(result.code).toContain("Map_int_int_get_ptr(&");
		});
	});
});

describe("map_set_field_deep_copy", () => {
	const batch = output_batch("map_set_field_deep_copy");

	// The `Map`/`Set` half of the container-element field deep copy (FOLLOWUP.md,
	// "Owning container fields in container elements"): a value struct with a
	// `Map`/`Set` member stored in a `List` reads back through `at` as a struct
	// copy, and the binding's container fields are reclaimed unconditionally at
	// scope exit — so the loaded copy must own INDEPENDENT slabs or the caller
	// and the slot double-free. `load_T`'s deep-copy half composes the mono
	// `<Map>_copy`/`<Set>_copy` (each a fresh `Map()`/`Set()` whose members
	// round-trip `Buffer.copy`). Audit ON: the shallow load used to abort at
	// teardown (stale free).

	describe("Map member in a List element", () => {
		batch.test(
			"read back owns an independent Map",
			`
mv struct Holder {
	mv data = Map<string, int>()
}

var list = List<Holder>()
var h = Holder()
h.data.set("k", 7)
list.push(mv h)
var loaded = list.at_or_panic(0)
Console.write("n=\\{loaded.data.length}\\n")
loaded.data.remove("k")
var again = list.at_or_panic(0)
Console.write("still=\\{again.data.get_or_panic("k")}\\n")
`,
			"container_field_map",
			"n=1\nstill=7\n",
		);
	});

	describe("Set member in a List element", () => {
		batch.test(
			"read back owns an independent Set",
			`
mv struct Holder {
	mv data = Set<int>()
}

var list = List<Holder>()
var h = Holder()
h.data.add(7)
list.push(mv h)
var loaded = list.at_or_panic(0)
Console.write("n=\\{loaded.data.length}\\n")
loaded.data.remove(7)
var again = list.at_or_panic(0)
Console.write("still=\\{again.data.length}\\n")
`,
			"container_field_set",
			"n=1\nstill=1\n",
		);
	});

	describe("Map.copy", () => {
		batch.test(
			"is independent from its source",
			`
var m = Map<string, int>()
m.set("a", 1)
m.set("b", 2)
var c = m.copy()
c.set("c", 3)
c.remove("a")
Console.write("c=\\{c.length} m=\\{m.length}\\n")
Console.write("m_a=\\{m.get_or_panic("a")} c_c=\\{c.get_or_panic("c")}\\n")
`,
			"map_copy_independent",
			"c=2 m=2\nm_a=1 c_c=3\n",
		);
	});

	describe("Set.copy", () => {
		batch.test(
			"is independent from its source",
			`
var s = Set<int>()
s.add(1)
s.add(2)
var c = s.copy()
c.add(3)
c.remove(1)
Console.write("c=\\{c.length} s=\\{s.length}\\n")
`,
			"set_copy_independent",
			"c=2 s=2\n",
		);
	});

	// A class/trait key or value routes the member to `HandleBuffer`, which has no
	// `copy` — a cloned body would call a nonexistent `<...>_copy`. The call is
	// rejected with targeted guidance (mirroring the `List.copy` gate); the
	// monomorphizer never clones the body for such an instantiation.
	describe("Map/Set copy rejection for class/trait elements", () => {
		test("Map with trait values rejects copy", () => {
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

pub func main = (Init init) {
	var m = Map<string, Animal>()
	m.set("d", Dog())
	var c = m.copy()
	Console.write("\\{c.length}\\n")
}
`;
			const parsed = parse_raw(input);
			// Follow-on "Unknown value: c" errors from the rejected declaration are
			// expected noise — the rejection is the FIRST error.
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors[0].message).toBe(
				"Map<string, Animal>.copy() would share the stored Animal instances between the source " +
					"and the copy — each frees them on destroy (a double free). Nomen has no auto-clone: " +
					"keep one mv Map and index into it, or rebuild it with fresh instances.",
			);
		});

		// NOTE: no Set twin for this rejection — `Set<T: Hashable + Equatable>`
		// cannot instantiate with a trait element (no trait-conformance syntax),
		// so the shape is unreachable from user code; the gate in check_access_node
		// still covers it defensively.
	});

	// The REJECTION must not poison instantiations that never call copy: a plain
	// `Map<string, Animal>` + set/get program still compiles and runs (the variadic
	// init gating already covers that shape — this pins it alongside the copy skip).
	describe("Map with trait values without copy still works", () => {
		batch.test(
			"set/get/destroy soundly next to the copy skip",
			`
trait Animal {
	pub func speak = (self, out string)
}

mv struct Dog : Animal {
	pub func speak = (self, out string) {
		return "woof"
	}
}

var m = Map<string, Animal>()
m.set("d", Dog())
var Animal a = m.get_or_panic("d")
Console.write("\\{a.speak()} \\{m.length}\\n")
`,
			"map_trait_values_no_copy",
			"woof 1\n",
		);
	});
});

describe("map_set_remove_strand", () => {
	const batch = output_batch("map_set_remove_strand");

	// Map/Set.remove no-shift strand: when a remove's backward-shift scan finds
	// an empty successor slot (no shifts — the common case in sparse tables),
	// the removed entry's owning fields stayed in its slot while `used` dropped
	// to 0. The container destroy still frees them (remove-then-destroy was
	// leak-clean), but a later set()/add() landing in that hole stores over the
	// bytes through store/store_take, which assume a fresh slot — the stranded
	// entry leaked. The fix reclaims (destroy_at: free + zero) in the no-shift
	// case, guarded per element kind so scalar tables fold it away entirely
	// (the emitted Map<int,int>/Set<int> remove is byte-identical to before).

	describe("map/set remove strand (no-shift reclaim)", () => {
		batch.test(
			"owning-struct value survives remove + colliding re-insert",
			`
mv struct Rec {
	mv name = ""
	var n = 0
}

var m = Map<int, Rec>()
var r1 = Rec()
r1.name = "one"
m.set(1, mv r1)
var r9 = Rec()
r9.name = "nine"
m.set(9, mv r9)
// 1 and 9 home to the same slot at cap 8; 9 sits behind 1, and its
// successor slot is empty — remove scans no shifts and strands it.
m.remove(9)
// the colliding re-insert lands in the stranded hole
var r9b = Rec()
r9b.name = "nine-b"
m.set(9, mv r9b)
Console.write("\\{m.has(9)}")
`,
			"strand_map_rec_value",
			"true",
		);

		batch.test(
			"string value survives remove + colliding re-insert",
			`
var m = Map<int, string>()
m.set(1, "one")
m.set(9, "nine")
m.remove(9)
m.set(9, "nine-b")
Console.write("\\{m.has(9)}")
`,
			"strand_map_string_value",
			"true",
		);

		batch.test(
			"shift path still moves owning entries wholesale",
			`
mv struct Rec {
	mv name = ""
	var n = 0
}

var m = Map<int, Rec>()
var r1 = Rec()
r1.name = "one"
m.set(1, mv r1)
var r9 = Rec()
r9.name = "nine-b"
m.set(9, mv r9)
// remove the cluster head: 9 shifts into the vacated slot
m.remove(1)
var got = m.get_or(9, Rec())
Console.write("\\{m.length} \\{got.name}")
`,
			"strand_map_shift_path",
			"1 nine-b",
		);

		batch.test(
			"remove-then-destroy stays leak-clean",
			`
mv struct Rec {
	mv name = ""
	var n = 0
}

var m = Map<int, Rec>()
var r1 = Rec()
r1.name = "one"
m.set(1, mv r1)
var r9 = Rec()
r9.name = "nine"
m.set(9, mv r9)
m.remove(9)
Console.write("\\{m.length}")
`,
			"strand_map_remove_then_destroy",
			"1",
		);

		batch.test(
			"string-key churn (mixed no-shift and shift removes)",
			`
var m = Map<string, int>()
var int i = 0
while i < 64 {
	m.set("k\\{i}", i)
	i += 1
}
var int r = 0
while r < 64 {
	m.remove("k\\{r}")
	r += 2
}
var int i2 = 0
while i2 < 64 {
	m.set("k\\{i2}", i2 + 100)
	i2 += 2
}
Console.write("\\{m.length}")
`,
			"strand_map_string_keys_churn",
			"64",
		);

		batch.test(
			"set string churn reclaims stranded slots",
			`
var s = Set<string>()
var int i = 0
while i < 64 {
	s.add("s\\{i}")
	i += 1
}
var int r = 0
while r < 64 {
	s.remove("s\\{r}")
	r += 2
}
Console.write("\\{s.length}")
`,
			"strand_set_string_churn",
			"32",
		);

		// `find_slot` compares the slot's key with the probe value through the
		// element's `==`. The C backend used to emit `&Buffer_Rec_load(...)` —
		// the address of a BY-VALUE call result, which clang rejects — so a
		// `Set<Rec>` never compiled. The operand is now materialized into a
		// temp before the operator call.
		batch.test(
			"value-struct key churn (Set<Rec>, C address-of-rvalue fix)",
			`
mv struct Rec: Hashable, Equatable {
	var int key
	mv string name
}

var Set<Rec> s = Set<Rec>()
var int i = 0
while i < 16 {
	s.add(Rec(i, "k\\{i}"))
	i += 1
}
var int r = 0
while r < 16 {
	s.remove(Rec(r, "k\\{r}"))
	r += 2
}
Console.write("\\{s.length} \\{s.has(Rec(1, "k\\{1}"))} \\{s.has(Rec(2, "k\\{2}"))}")
`,
			"strand_set_rec_keys_churn",
			"8 true false",
		);

		batch.test(
			"value-struct key churn (Map<Rec, int>)",
			`
mv struct Rec: Hashable, Equatable {
	var int key
	mv string name
}

var m = Map<Rec, int>()
var int i = 0
while i < 8 {
	m.set(Rec(i, "k\\{i}"), i * 10)
	i += 1
}
m.remove(Rec(0, "k0"))
m.set(Rec(8, "k8"), 80)
Console.write("\\{m.length} \\{m.get_or(Rec(3, "k3"), -1)} \\{m.get_or(Rec(8, "k8"), -1)} \\{m.has(Rec(0, "k0"))}")
`,
			"strand_map_rec_keys_churn",
			"8 30 80 false",
		);
	});
});

describe("map_set_stored_hash", () => {
	const batch = output_batch("map_set_stored_hash");

	// PERF_PLAN item 9: Map/Set stored hash. Each slot carries its key's hash
	// (truncated to u32) in a parallel buffer; probes short-circuit the key
	// compare on a hash mismatch, rehash re-inserts hash-free (no self.set/add
	// call), and remove's backward shift moves the hash word with the entry.
	// These tests pin the observable contract through the growth, collision,
	// and copy paths on both backends (audit on — the rehash/copy move paths
	// must not leak or double-free mv elements).

	// sum of i*7 for i in [0, 500) = 7 * 124750
	batch.test(
		"Map<string, int> survives rehash growth with all entries intact",
		`
var Map<string, int> m = Map<string, int>()
var i = 0
while i < 500 {
	m.set("k\\{i}", i * 7)
	i += 1
}
var int sum = 0
i = 0
while i < 500; i += 1 {
	sum += m.get_or("k\\{i}", -1)
}
Console.write("\\{m.length} \\{sum}")
`,
		"map_stored_hash_rehash_growth",
		"500 873250",
	);

	batch.test(
		"Map remove backward-shift moves the stored hash (colliding cluster)",
		`
// Keys 0, 8, 16, 24 all home to slot 0 at cap 8 — one cluster. Removing 8
// shifts 16 and 24 backward; their stored hash words must move with them,
// or the hash short-circuit would skip their slots on lookup.
var Map<int, int> m = Map<int, int>()
m.set(0, 100)
m.set(8, 800)
m.set(16, 1600)
m.set(24, 2400)
m.remove(8)
Console.write("\\{m.length} \\{m.get_or(16, -1)} \\{m.get_or(24, -1)} \\{m.get_or(0, -1)} \\{m.get_or(8, -1)}")
`,
		"map_stored_hash_shift",
		"3 1600 2400 100 -1",
	);

	batch.test(
		"Map negative int keys round-trip u32 hash truncation across rehash",
		`
// hash(-8k) truncates to 0xFFFF... with home slot 7 at cap 8 — all four
// keys collide at the same home, and rehash must re-home them from the
// stored (truncated) words.
var Map<int, int> m = Map<int, int>()
m.set(-1, 1)
m.set(-9, 9)
m.set(-17, 17)
m.set(-25, 25)
m.set(-33, 33)
Console.write("\\{m.length} \\{m.get_or(-1, 0)} \\{m.get_or(-9, 0)} \\{m.get_or(-17, 0)} \\{m.get_or(-25, 0)} \\{m.get_or(-33, 0)}")
`,
		"map_stored_hash_negative_keys",
		"5 1 9 17 25 33",
	);

	batch.test(
		"Map set same key twice keeps one entry with the new value",
		`
var Map<string, int> m = Map<string, int>()
m.set("a", 1)
m.set("b", 2)
m.set("a", 99)
Console.write("\\{m.length} \\{m.get_or("a", 0)} \\{m.get_or("b", 0)}")
`,
		"map_stored_hash_replace",
		"2 99 2",
	);

	batch.test(
		"Map copy carries used and hash words (lookups work on the copy)",
		`
var Map<string, int> m = Map<string, int>()
var i = 0
while i < 100 {
	m.set("k\\{i}", i)
	i += 1
}
var Map<string, int> c = m.copy()
c.remove("k0")
c.set("k1", 111)
Console.write("\\{c.length} \\{m.get_or("k1", 0)} \\{c.get_or("k1", 0)} \\{c.get_or("k50", -1)} \\{c.get_or("k0", -1)} \\{m.get_or("k0", -1)}")
`,
		"map_stored_hash_copy",
		"99 1 111 50 -1 0",
	);

	batch.test(
		"Set<string> survives rehash growth, remove, and re-lookup",
		`
var Set<string> s = Set<string>()
var i = 0
while i < 300 {
	s.add("s\\{i}")
	i += 1
}
i = 0
while i < 300; i += 3 {
	s.remove("s\\{i}")
}
var int hits = 0
i = 0
while i < 300; i += 1 {
	if s.has("s\\{i}") {
		hits += 1
	}
}
Console.write("\\{s.length} \\{hits} \\{s.has("s1")} \\{s.has("s3")}")
`,
		"set_stored_hash_growth_remove",
		"200 200 true false",
	);

	batch.test(
		"Set copy carries used and hash words",
		`
var Set<int> s = Set<int>()
var i = 0
while i < 50 {
	s.add(i)
	i += 1
}
var Set<int> c = s.copy()
c.remove(7)
Console.write("\\{c.length} \\{s.length} \\{c.has(7)} \\{s.has(7)} \\{c.has(49)}")
`,
		"set_stored_hash_copy",
		"49 50 false true true",
	);
});

describe("map_struct_values", () => {
	const batch = output_batch("map_struct_values");

	// A Map whose value type is a user `mv struct` used to poison every
	// `<Struct>(...)` constructor call in the program: Map's variadic-pairs
	// `#init` is cloned + re-checked at monomorphization, its body
	// mv-DESTRUCTURES each pair (`var [mv k, mv v] = pairs.at(i)`), and the
	// revalidating swap was synthesized as a bare zero-argument constructor
	// call — which a struct with REQUIRED parameters does not have
	// ("Parameters missing for function: <Struct>", reported at a bogus
	// position inside the joined library source, even for a ctor call in an
	// uncalled function defined before the Map declaration). The swap now
	// synthesizes the constructor's zero-value arguments (0 / false / '\0' /
	// "" / null / a nested empty), so declaring `Map<K, UserStruct>` is inert
	// and struct-valued Maps work in-source on both backends. A struct whose
	// constructor has a REQUIRED parameter no zero literal can fill (a
	// non-nullable Box, a func/array-typed field without a default) swaps in a
	// ZEROED SLOT instead — the `{0}` compound-literal treatment struct
	// returns have, generalized to the checker-side swap — so every
	// pairs-ctor TV declares.

	describe("Map with user-struct values", () => {
		test("the declaration does not poison ctor calls elsewhere in the program", () => {
			// The ctor call sits in an uncalled function defined BEFORE the Map
			// declaration — the shape the follow-up recorded.
			const input = `
import System

mv struct Point {
	var int x
	var int y
}

func make = (out Point) {
	return Point(1, 2)
}

func untouched = (out int) {
	var Point p = Point(3, 4)
	return p.x + p.y
}

pub func main = (Init init) {
	var m = Map<string, Point>()
	Console.write("\\{untouched()}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
		});

		batch.test(
			"scalar- and string-field values set, get, and destroy soundly",
			`
import System

mv struct Config {
	mv string name
	var int n
}

pub func main = (Init init) {
	var m = Map<string, Config>()
	m.set("k", Config("hello", 7))
	var Config c = m.get_or_panic("k")
	Console.write("\\{c.name},\\{c.n} \\{m.length}")
}
`,
			"map_struct_values_set_get",
			"hello,7 1",
			{ raw: true },
		);

		batch.test(
			"nested struct values (the swap synthesizes nested empties)",
			`
import System

mv struct Point {
	var int x
	var int y
}

mv struct Outer {
	mv Point p
	var int tag
}

pub func main = (Init init) {
	var m = Map<string, Outer>()
	m.set("o", Outer(Point(1, 2), 42))
	var Outer o = m.get_or_panic("o")
	Console.write("\\{o.p.x},\\{o.p.y} \\{o.tag}")
}
`,
			"map_struct_values_nested",
			"1,2 42",
			{ raw: true },
		);

		batch.test(
			"variadic pairs constructor with struct values",
			`
import System

mv struct Point {
	var int x
	var int y
}

pub func main = (Init init) {
	var m = Map<string, Point>(["a", Point(5, 6)])
	var Point pa = m.get_or_panic("a")
	Console.write("\\{pa.x},\\{pa.y} \\{m.length}")
}
`,
			"map_struct_values_pairs_ctor",
			"5,6 1",
			{ raw: true },
		);

		batch.test(
			"mixed field kinds: bool, char, float, nullable Box, enum",
			`
import System

enum Color {
	case red
	case green
}

mv struct Count {
	var int n
}

mv struct Mixed {
	var bool flag
	var char letter
	var float ratio
	mv Box<Count>? extra
	mv string label
	var Color c
}

mv struct Wrap {
	mv Mixed m
}

pub func main = (Init init) {
	var m = Map<string, Mixed>()
	m.set("a", Mixed(true, 'x', 1.5, null, "ok", Color.green))
	ref Mixed a = m.get_or_panic("a")
	Console.write("\\{a.flag} \\{a.letter} \\{a.ratio} \\{a.label} \\{a.c == Color.green}")

	var w = Map<string, Wrap>()
	w.set("b", Wrap(Mixed(false, 'y', 2.25, Box<Count>(Count(3)), "deep", Color.red)))
	ref Wrap b = w.get_or_panic("b")
	Console.write(" \\{b.m.label}")
	var Box<Count>? held = b.m.extra
	if held != null {
		Console.write(" \\{held.n}")
	}
}
`,
			"map_struct_values_mixed_kinds",
			"true x 1.5 ok true deep 3",
			{ raw: true },
		);

		test("a struct with no synthesizable empty value declares inertly", () => {
			// A required non-nullable Box parameter has no zero literal — the
			// synthesized swap cannot fill a constructor call, so it swaps in a
			// zeroed slot instead and the declaration checks clean (it used to
			// error with a dedicated "no empty value" message).
			const input = `
import System

mv struct Holds {
	mv Box<int> b
	var int n
}

pub func main = (Init init) {
	var m = Map<string, Holds>()
	Console.write("\\{m.length}")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
		});

		// The zeroed-slot swap must leave every moved-from pair slot holding
		// NULL heap words — the audit run catches a leak, double-free, or
		// stale free of the boxes on both backends.
		batch.test(
			"required-Box struct values set, get, and destroy soundly",
			`
import System

mv struct Holds {
	mv Box<int> b
	var int n
}

pub func main = (Init init) {
	var m = Map<string, Holds>()
	m.set("a", Holds(Box<int>(7), 5))
	m.set("b", Holds(Box<int>(9), 2))
	ref Holds ha = m.get_or_panic("a")
	ref Holds hb = m.get_or_panic("b")
	Console.write("\\{ha.b},\\{ha.n} \\{hb.b},\\{hb.n} \\{m.length}")
}
`,
			"map_struct_values_required_box",
			"7,5 9,2 2",
			{ raw: true },
		);

		// Wrap's required Holds parameter is itself unconstructible-empty, so
		// BOTH levels swap in zeroed slots (a zeroed Wrap zero-fills its
		// Holds field, whose zeroed Box word is NULL).
		batch.test(
			"nested struct whose field struct itself has no empty value",
			`
import System

mv struct Holds {
	mv Box<int> b
	var int n
}

mv struct Wrap {
	mv Holds h
	mv string tag
}

pub func main = (Init init) {
	var w = Map<string, Wrap>()
	w.set("k", Wrap(Holds(Box<int>(4), 1), "t"))
	ref Wrap v = w.get_or_panic("k")
	Console.write("\\{v.h.b},\\{v.h.n},\\{v.tag}")
}
`,
			"map_struct_values_nested_required_box",
			"4,1,t",
			{ raw: true },
		);

		// `get` sat outside the borrow-accessor family, so a `map.get(k)`
		// receiver carrier took the generic owning-struct teardown and freed
		// the slot's aliased string fields (stale frees at the map's
		// teardown), and a `var v = m.get(k)` binding missed the B1 strdup
		// repair its get_or sibling got. Audit on: every load's deep-copied
		// container and strdup'd binding string released exactly once.
		// 0 + 2 + 14 + 20 = 36 (pop is LIFO); r.name = r2; the SLOT's tags
		// still own [0, 0] (the carrier's pop hit its own deep copy) → 0.
		batch.test(
			"plain get owning reads are sound: carrier and binding (both backends)",
			`
import System

mv struct Rec {
	mv name = ""
	var n = 0
	mv tags = List<int>()
}

pub func main = (Init init) {
	var m = Map<int, Rec>()
	var int i = 0
	while i < 3 {
		var src = Rec()
		src.name = "r\\{i}"
		src.n = i * 7
		src.tags.push(i)
		src.tags.push(i * 10)
		m.set(i, src.copy())
		i += 1
	}
	var acc = m.get(0).n + m.get(1).name.length
	var Rec r = m.get(2)
	acc = acc + r.n + r.tags.pop()
	Console.write("\\{acc},\\{r.name},\\{m.get(0).tags.at_or(1, -1)}")
}
`,
			"map_struct_values_plain_get",
			"36,r2,0",
			{ raw: true },
		);
	});
});
