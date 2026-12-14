import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_prune_functions_enabled } from "../src/build_aarch64/asm_prune_functions";
import { set_prune_c_functions_enabled } from "../src/build_c/prune_c_functions";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw } from "./parse_with_imports";

const batch = output_batch("element_borrow_reads");

// These inspect functions the test programs never call.
beforeAll(() => {
	set_prune_functions_enabled(false);
	set_prune_c_functions_enabled(false);
});
afterAll(() => {
	set_prune_functions_enabled(true);
	set_prune_c_functions_enabled(true);
});

// The element-borrow READ positions (PERF_PLAN item 4, the remainder beyond
// the explicit `ref` binding): the for-of desugar and the hoisted receiver
// temp both take the ELEMENT BORROW when the shape admits it, so a
// container-bearing struct element stops paying the owning load's deep copy
// (fresh container init + slab memcpy per container field) per read.
//
// for x of list      →  ref-shaped binding over list.slot_ptr(i)
// list.at(i).field   →  a _recv_N slot alias, reads dereference the slot
//
// Both are policed to be semantics-invisible: any mutation the alias could
// observe (a nested function, a ref-self call on its container) keeps or
// reverts to the owning copy, so the elision never changes behavior. A
// ref-self call rooted at the temp itself (`rs.at(0).tags.push(x)`) is a
// chained mutation of the element: it keeps the alias and writes the slot in
// place, like `ref r = rs.at(0); r.tags.push(x)`. A for-of body can't change the container it iterates at all. Runtime tests run
// on BOTH backends with the leak auditor on.

function build_aarch64(source: string): string {
	const parsed = parse_raw(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	return build(parsed.root, { arch: "aarch64", audit: false }).code;
}

function build_c(source: string): string {
	const parsed = parse_raw(source);
	expect(parsed.errors).toEqual([]);
	return build(parsed.root, { arch: "c", audit: false }).code;
}

const STRUCTS = `
mv struct Rec {
	mv tags = List<string>()
	var int id = 0
}

mv struct Outer {
	mv items = List<string>()
	var int n = 0
}
`;

describe("for-of element borrow (runtime, both backends)", () => {
	batch.test(
		"reads see every element without the per-iteration copy",
		`
import System
${STRUCTS}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	for i of 0..4 {
		var Rec r = Rec()
		r.id = i * 11
		r.tags.push("t\\{i}")
		rs.push(mv r)
	}
	var int total = 0
	var string names = ""
	for x of rs {
		total += x.id
		names = names + x.tags.at_or(0, "?")
	}
	Console.write("\\{total} \\{names}")
}
`,
		"for_of_borrow_reads",
		"66 t0t1t2t3",
		{ raw: true },
	);

	{
		// The body can't change the iterated container, so a body that only
		// READS it (`rs.length`) still takes the slot borrow.
		batch.test(
			"a body that reads the container borrows; changing it is an error",
			`
import System
${STRUCTS}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	for i of 0..4 {
		var Rec r = Rec()
		r.id = i
		rs.push(mv r)
	}
	var int n = 0
	for x of rs {
		n += x.id + rs.length
	}
	Console.write("\\{n} \\{rs.length}")
}
`,
			"for_of_borrow_reads_container",
			"22 4",
			{ raw: true },
		);
		test("a body that reads the container borrows; changing it is an error (checks)", () => {
			const parsed = parse_raw(`
import System
${STRUCTS}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	rs.push(Rec())
	for x of rs {
		rs.pop()
	}
}
`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"cannot change 'rs' while a for-of loop iterates it — loop over its indices instead (for i of 0..rs.length)",
			]);
		});
	}

	batch.test(
		"StableList elements borrow too (stable-address container)",
		`
import System
${STRUCTS}
pub func main = (Init init) {
	var StableList<Rec> rs = StableList<Rec>()
	for i of 0..299 {
		var Rec r = Rec()
		r.id = i % 7
		rs.push(mv r)
	}
	var int total = 0
	for x of rs {
		total += x.id
	}
	Console.write("\\{total}")
}
`,
		"for_of_borrow_stable_list",
		"892",
		{ raw: true },
	);

	batch.test(
		"element reads through a container param borrow the param's slots",
		`
import System
${STRUCTS}
func sum_ids = (List<Rec> rs, out int) {
	var int total = 0
	for x of rs {
		total += x.id
	}
	return total
}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	for i of 0..5 {
		var Rec r = Rec()
		r.id = i * 3
		rs.push(mv r)
	}
	Console.write("\\{sum_ids(rs)}")
}
`,
		"for_of_borrow_param_container",
		"30",
		{ raw: true },
	);

	// The string half of the elision: the loop binding aliases the
	// container's slot (strings join the element borrow once the slot
	// store landed), so reads see every element without the strdup per
	// iteration. A mutating body keeps the owning copy (the reference
	// gate below), so the alias is safe in the shapes it fires.
	batch.test(
		"string elements read through the slot alias without a per-iteration copy",
		`
import System
pub func main = (Init init) {
	var List<string> ss = List<string>()
	for i of 0..5 {
		ss.push("w\\{i}")
	}
	var string acc = ""
	var int n = 0
	for s of ss {
		acc = acc + s + "|"
		n += s.length
	}
	Console.write("\\{n} \\{acc}")
}
`,
		"for_of_borrow_string_reads",
		"10 w0|w1|w2|w3|w4|",
		{ raw: true },
	);
});

describe("for-of element borrow (emitted shape)", () => {
	const SRC = `
import System
${STRUCTS}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	rs.push(Rec())
	var int total = 0
	for x of rs {
		total += x.id
	}
	Console.write("\\{total}")
}
`;

	test("the binding is the slot primitive inside the loop, not the copying load", () => {
		const c = build_c(SRC);
		expect(c).toContain("List_Rec_slot_ptr(&rs, __for_idx_x)");
		expect(c).not.toContain("List_Rec_at(&rs, __for_idx_x)");
		const a = build_aarch64(SRC);
		expect(a).toContain("List_Rec_slot_ptr");
		expect(a).not.toContain("bl _List_Rec_at");
	});

	test("string elements borrow the slot too (the store convention landed)", () => {
		const c = build_c(`
import System
pub func main = (Init init) {
	var List<string> ss = List<string>()
	ss.push("a")
	var string acc = ""
	for s of ss {
		acc = acc + s
	}
	Console.write(acc)
}
`);
		expect(c).toContain("nomen_string *s = List_string_slot_ptr(&ss, __for_idx_s)");
		expect(c).not.toContain("List_string_at(&ss, __for_idx_s");
		const a = build_aarch64(`
import System
pub func main = (Init init) {
	var List<string> ss = List<string>()
	ss.push("a")
	var string acc = ""
	for s of ss {
		acc = acc + s
	}
	Console.write(acc)
}
`);
		// The borrow takes the slot address (List.slot_ptr → Buffer.slot_ptr
		// now splice inline on aarch64), never the copying `at`.
		expect(a).not.toContain("bl _List_string_at");
		expect(a).not.toContain("bl _List_string_slot_ptr");
	});

	test("a body that reads the container still borrows", () => {
		const c = build_c(`
import System
${STRUCTS}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	rs.push(Rec())
	var int n = 0
	for x of rs {
		n += x.id + rs.length
	}
	Console.write("\\{n}")
}
`);
		expect(c).toContain("List_Rec_slot_ptr(&rs, __for_idx_x");
		expect(c).not.toContain("List_Rec_at(&rs, __for_idx_x");
	});
});

describe("receiver-temp element borrow (runtime, both backends)", () => {
	batch.test(
		"field reads through an element read see the slot",
		`
import System
${STRUCTS}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	for i of 0..2 {
		var Rec r = Rec()
		r.id = 10 + i
		r.tags.push("s\\{i}")
		rs.push(mv r)
	}
	var string acc = ""
	for i of 0..3 {
		acc = acc + "\\{rs.at_or(i, Rec()).id}:"
	}
	var int via_temp = rs.at_or(1, Rec()).id
	Console.write("\\{acc} \\{via_temp}")
}
`,
		"temp_borrow_field_reads",
		"10:11:0: 11",
		{ raw: true },
	);

	// The chained push mutates through the hoisted alias, which keeps it:
	// the write lands in the element itself.
	batch.test(
		"a mutation through the temp writes the element in place",
		`
import System
${STRUCTS}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	var Rec r0 = Rec()
	r0.tags.push("only")
	rs.push(mv r0)
	rs.at(0).tags.push("kept")
	Console.write("\\{rs.at_or(0, Rec()).tags.length} \\{rs.at_or(0, Rec()).tags.at_or(0, "?")}")
}
`,
		"temp_borrow_revert_mutation",
		"2 only",
		{ raw: true },
	);

	batch.test(
		"a Map value read through get_or_panic aliases the slot",
		`
import System
${STRUCTS}
pub func main = (Init init) {
	var Map<int, Rec> m = Map<int, Rec>()
	var Rec r = Rec()
	r.id = 5
	m.set(1, mv r)
	Console.write("\\{m.get_or_panic(1).id}")
}
`,
		"temp_borrow_map_value",
		"5",
		{ raw: true },
	);

	// A chained mutation of a Map value or a List element changes the stored
	// value (it used to push onto a copy and drop the write on C/aarch64).
	batch.test(
		"chained mutation of a Map value or List element is kept",
		`
import System

pub func main = () {
	var m = Map<string, List<int>>()
	m.add("a", List<int>())
	m.get_or_panic("a").push(1)
	m.get_or_panic("a").push(2)
	m.get_or_insert("b", () => List<int>()).push(9)
	var l = List<List<int>>()
	l.push(List<int>())
	l.at(0).push(7)
	l.push(List<int>())
	l.at(0).push(8)
	Console.write("\\{m.get_or_panic("a").length} \\{m.get_or_panic("b").length} \\{l.at(0).length} \\{l.at(1).length}")
}
`,
		"chained_value_mutation",
		"2 1 2 0",
		{ raw: true, js: true },
	);

	test("a chained mutation through Map.get's copy is rejected", () => {
		const parsed = parse_with_imports(`
pub func main = () {
	var m = Map<string, List<int>>()
	m.add("a", List<int>())
	m.get("a").push(1)
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Cannot call mutating method 'push' here: '.get(...)' returns a copy, so the change would be lost; use '.get_or_panic(k)' or '.get_or_insert(k, f)', which change the stored value",
		]);
	});
});

describe("receiver-temp element borrow (emitted shape)", () => {
	test("the temp is the slot alias; reads dereference it", () => {
		const c = build_c(`
import System
${STRUCTS}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	rs.push(Rec())
	var int v = rs.at(0).id
	Console.write("\\{v}")
}
`);
		expect(c).toContain("struct Rec *_recv_0 = List_Rec_slot_ptr(&rs, 0L)");
		expect(c).toContain("_recv_0->id");
		expect(c).not.toContain("List_Rec_at(&rs, 0L)");
	});

	test("a ref-self call through the temp keeps the slot alias", () => {
		const c = build_c(`
import System
${STRUCTS}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	rs.push(Rec())
	rs.at(0).tags.push("x")
	Console.write("\\{rs.length}")
}
`);
		expect(c).toContain("struct Rec *_recv_0 = List_Rec_slot_ptr(&rs, 0L)");
		expect(c).not.toContain("List_Rec_at(&rs, 0L)");
	});

	test("a ref-self call on the container later in the statement reverts it", () => {
		const c = build_c(`
import System
${STRUCTS}
pub func main = (Init init) {
	var List<Rec> rs = List<Rec>()
	rs.push(Rec())
	rs.push(Rec())
	var int v = rs.at(0).id + rs.pop().id
	Console.write("\\{v}")
}
`);
		expect(c).toContain("List_Rec_at(&rs, 0L)");
		expect(c).not.toContain("List_Rec_slot_ptr(&rs, 0L)");
	});
});

describe("element-borrow checker guards (unchanged shapes)", () => {
	test("writes through the loop binding stay rejected (deep-const, both worlds)", () => {
		const parsed = parse_with_imports(`
${STRUCTS}
var List<Rec> rs = List<Rec>()
rs.push(Rec())
for x of rs {
	x.id = 5
}
`);
		expect(parsed.errors.some((e) => e.message.includes("Assignment to const"))).toBe(true);
	});
});

describe("element borrows through generic specialization (runtime, both backends)", () => {
	// The regression family behind the typed-JSON zero-copy encode: a `ref
	// elem = list.at(i)` inside a GENERIC function used to lose its alias
	// semantics in the specialized clone — clone_node dropped
	// `is_ref_binding` (the C build value-initialized from the slot_ptr
	// call; aarch64 kept a scope-exit destroy on the aliased slot), the
	// loop-promotion/NIR-site allocators promoted the alias slot like a
	// value (stale-register reads), and a `ptr float` return was bit-cast
	// through d0 by the float-return marshals. Every shape here ran as
	// owning copies (or crashed) before those fixes; each must now produce
	// byte-identical output on both backends with the leak auditor on.
	batch.test(
		"a borrow passed on to a generic element fn reads through the slot",
		`
import System
func get_len<E> = (E elem, out int) {
	var int n = 0
	#for field of META.info(E).fields {
		if field.name == "length" {
			n = field.get(elem)
		}
	}
	return n
}
func sum_rows<E> = (StableList<E> rows, out int) {
	var int total = 0
	var int i = 0
	while i < rows.length; i += 1 {
		ref row = rows.at(i)
		total = total + get_len(row)
		i += 1
	}
	return total
}
pub func main = (Init init) {
	var rows = StableList<StableList<float>>()
	var r0 = StableList<float>()
	r0.push(1.5)
	r0.push(2.5)
	rows.push(mv r0)
	var r1 = StableList<float>()
	r1.push(3.5)
	rows.push(mv r1)
	Console.write_line(sum_rows(rows).to_string())
}
`,
		"generic_element_borrow",
		"2",
		{ raw: true },
	);

	// The ptr-float return path: StableList.slot_ptr dispatches through
	// Buffer.slot_ptr, both `out ptr T` over a float pointee — the
	// float-return marshals used to bit-cast the slot address through
	// d0 at three sites (the call builders, the return join). The read
	// here is the library's shape: the borrowed element feeds a CALL
	// argument (json_encode_element(elem, …) in Json.nm's encode walk).
	// (A borrowed scalar read inside an OPERATION — `total = total + f`
	// — still misreads under the induction promotion; recorded in
	// FOLLOWUP.md with a repro.)
	batch.test(
		"float element borrows keep the slot address through the dispatcher",
		`
import System
func take = (float f, out float) {
	return f
}
pub func main = (Init init) {
	var xs = StableList<float>()
	xs.push(1.5)
	xs.push(2.25)
	var float all = 0.0
	var int i = 0
	while i < xs.length; i += 1 {
		ref f = xs.at(i)
		all = all + take(f)
	}
	Console.write_line(all.to_string())
}
`,
		"generic_float_element_borrow",
		"3.75",
		{ raw: true },
	);
});
