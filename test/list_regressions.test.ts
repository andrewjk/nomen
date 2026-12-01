import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

describe("list_param_integrity", () => {
	// `List<T>` params were reported corrupted (empty) on the C backend. Every
	// shape exercised here — positional params, class/struct/value element types,
	// use after an internal call, and a temporary `out List<T>` argument — passes
	// on both backends with the audit allocator on.

	describe("List<T> parameter integrity", () => {
		test("List params in every position with surrounding scalars", async () => {
			const input = `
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
`;
			await build_and_check_output(
				input,
				"list_param_positions",
				"after_str=5\nbetween=11\ntemp=4\n",
			);
		});

		test("value-struct, class and string element lists", async () => {
			const input = `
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
`;
			await build_and_check_output(
				input,
				"list_param_elements",
				"sum=10\nrules=2\nnames=alice\nuac=3\n",
			);
		});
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
		test("middle/front/last removals round-trip (strings, mv structs, ints)", async () => {
			// "c" out of [a..e] (2 shifted); front removal shifts 3; the last-index
			// removal shifts none; Rec r1 out of [r0..r3] then drain at 0
			// (0+2+3 = 5); three index-1 removals from [0..9] leave [0,4..9], sum 39.
			await build_and_check_output(
				PROGRAM,
				"list_remove_at_bulk",
				"c 4\nabde\na b\ne 2\nr1 1\n3\n5\n39 0\n",
			);
		});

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
		test("push, read back, scope exit", async () => {
			const input = `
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
`;
			await build_and_check_output(
				input,
				"list_struct_heap_members",
				"pushed len=1\nloaded name=href hp=true plen=2\nloaded2 name=href p0=http\nloaded3 name=class pattern-null=false\n",
			);
		});

		test("copy() is deep — the copy's List member is independent", async () => {
			const input = `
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
`;
			await build_and_check_output(input, "list_struct_heap_members_copy", "a=href/1 b=class/2\n");
		});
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
	// FIELD carrier, not a local: an owning Buffer local is auto-destroyed at
	// scope exit and would free the borrowed slab. Pinned here at the runtime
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
		test("strings, mv structs, producers, ints across the chunk boundary", async () => {
			// 300 elements = chunk 0 (256) + one directory chunk (44 filled).
			// "n0" "n299" total 1090 (20 + 270 + 800) len 300; "r256" sum 44850;
			// producer "p299" 300; ints sum 2*(0..299) = 89700.
			await build_and_check_output(
				PROGRAM,
				"stable_list_tail_view",
				"n0 n299 1090 300\nr256 44850 300\np299 300\n89700 300\n",
			);
		});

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
			// The view store is called with the stage field carrier (a field,
			// never a local — a local owning Buffer is auto-destroyed).
			expect(code).toContain("Buffer_string_store_in_slab(&self->stage");
			const start = code.indexOf("void StableList_string_push");
			expect(start).toBeGreaterThan(-1);
			const end = code.indexOf("\nlong StableList_string_reserve", start);
			const body = code.slice(start, end > start ? end : undefined);
			expect(body).toContain("StableList_string_ensure_chunk");
			expect(body).toContain("Buffer_string_store_in_slab");
		});
	});
});
