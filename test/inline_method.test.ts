import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_prune_functions_enabled } from "../src/build_aarch64/asm_prune_functions";
import { set_prune_c_functions_enabled } from "../src/build_c/prune_c_functions";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("inline_method");

// These inspect functions the test programs never call.
beforeAll(() => {
	set_prune_functions_enabled(false);
	set_prune_c_functions_enabled(false);
});
afterAll(() => {
	set_prune_functions_enabled(true);
	set_prune_c_functions_enabled(true);
});

// General-path (non-raw) method inlining: `List.at` is `pub inline`, so
// `list.at(i)` splices the accessor body into the caller (on top of the
// naked-inlined Buffer load/store primitives). These tests pin the inline
// machinery's state isolation:
//  - the inline return-label rewrite must only touch asm emitted for the
//    inline body (a whole-buffer rewrite used to corrupt the standalone
//    function's own return branches and prefix-mangle sibling labels such
//    as `.return_List_int_at_or` into undefined `.inline_ret_N_or`);
//  - the inlined body's returns are attributed to the inlined method, not
//    the caller (borrow normalization keys on the caller's name used to
//    strdup an inlined borrow inside `at_or`, leaking one copy);
//  - checker-hoisted receiver temps (`_recv_N`) re-emit per inline site.
//  - the inlined body's cleanup must never destroy the caller's live
//    receiver (the receiver-cleanup landmine: an inlined body's return used
//    to walk the caller's scope frames and emit `Buffer_int_destroy` on
//    `&list.items` inside the caller's loop — next access segfaulted);
//  - naked-inline per-site label suffixes must not collide with sibling
//    methods' mono-renamed labels (`Array.at` inline vs `at_end`'s
//    `.L_at_end_1` width-arm label), and a raw body reading x19 several
//    times gets the standalone x19 prologue emulated at the splice site
//    (class-element `Array.at` receivers travel in x0, not x19).

describe("general-path method inlining", () => {
	test("List.at (generic-callee user-inline) splices", () => {
		// List.at's body calls the generic `Buffer.load`; the nested
		// splice is sound now that each splice owns a fresh name→slot map
		// (the JsonTree receipt), so the call site splices rather than
		// taking the real call.
		const parsed = parse_with_imports(
			`
var List<int> list = List<int>()
list.push(1)
list.push(2)
var int sum = 0
var int j = 0
while j < list.length {
	sum = sum + list.at(j)
	j = j + 1
}
Console.write("\\{sum}\\n")
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64", audit: false }).code;
		expect(code).not.toContain("bl _List_int_at\n");
	});

	test("inline label rewrite spares sibling method labels", () => {
		// `at` (inlined) and `at_or` (a plain call) share a name prefix —
		// the mangled rewrite used to turn `b .return_List_int_at_or` into
		// an undefined `b .inline_ret_N_or`.
		const parsed = parse_with_imports(
			`
var List<int> xs = List<int>()
xs.push(1)
var int j = 0
if j >= 0 && j < xs.length {
	Console.write("\\{xs.at(j)}\\{xs.at_or(5, -1)}\\n")
}
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64", audit: false }).code;
		expect(code).not.toMatch(/\.inline_ret_\d+_or\b/);
		// The return label keeps its own name (jumps to it may be replaced
		// by copies of the epilogue, asm_epilogue_dup.ts).
		expect(code).toMatch(/^\.return_List_int_at_or:$/m);
	});

	// Each inline site must emit and clean up its OWN copy of the
	// checker-hoisted `_recv_N` receiver temp (mv struct returned
	// by a call, consumed by a method chain). The audit run catches a
	// missing/leaked per-site copy.
	batch.test(
		"multi-site inline with hoisted receiver temps",
		`
mv struct Box {
	mv List<int> items = List<int>()
}

func make_box = (int seed, out Box) {
	var Box b = Box()
	b.items.push(seed)
	b.items.push(seed + 1)
	return b
}

struct Reader {
	pub inline func first = (self, int seed, out int) {
		return make_box(seed).items.at_or(0, 0)
	}
	pub inline func second = (self, int seed, out int) {
		return make_box(seed).items.at_or(1, 0)
	}
}

var Reader r = Reader()
var int a = r.first(10)
var int b = r.second(20)
var int c = r.first(30)
Console.write("\\{a} \\{b} \\{c}\\n")
`,
		"inline_recv_temps",
		"10 21 30\n",
	);

	test("inlined borrow-returning method doesn't strdup inside at_or", () => {
		// `at_or` is declared `ref out T`: it lends the element (or the
		// caller's own fallback), so neither the inlined `at`'s borrow nor
		// the fallback return is copied — the emitted body has no strdup.
		const parsed = parse_with_imports(
			`
var List<string> xs = List<string>()
xs.push("real")
Console.write("\\{xs.at_or(0, "fallback")}\\{xs.at_or(5, "fallback")}")
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64", audit: false }).code;
		// Slice from the label definition to the LAST occurrence of the
		// return label (branch targets precede the definition).
		const at_or_body = code.slice(
			code.indexOf("_List_string_at_or:"),
			code.lastIndexOf(".return_List_string_at_or:"),
		);
		const strdups = at_or_body.match(/\/\/ str_copy/g) ?? [];
		expect(strdups.length).toBe(0);
	});

	test("inlined body never destroys the caller's live receiver", () => {
		// The receiver-cleanup landmine: the inline body's return cleanup
		// used to see the caller's scope frames and destroy the caller's
		// live `list` mid-loop (`List_int`'s field destroys emit
		// `bl Buffer_int_destroy` on `&list.items` — the next `at` in the
		// loop segfaulted on the freed buffer).
		const parsed = parse_with_imports(
			`
var List<int> list = List<int>()
list.push(1)
list.push(2)
var int sum = 0
var int j = 0
while j < list.length {
	sum = sum + list.at(j)
	j = j + 1
}
Console.write("\\{sum}\\n")
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64", audit: false }).code;
		const main = code.slice(code.indexOf("_main:"));
		const loop = main.slice(main.indexOf(".while_"), main.indexOf(".end_while_"));
		expect(loop).not.toMatch(/bl \w+_destroy/);
	});

	test("naked-inline site labels never collide with sibling method labels", () => {
		// `Array.at` is `pub inline`; its spliced body defines
		// `.L_Array_int__at_end`. The per-site suffix used to be `_<N>`,
		// which made site 1's label exactly `at_end`'s own mono-renamed
		// width-arm label `.L_Array_int__at_end_1` — a duplicate symbol at
		// assemble time. Pin: every .L label in the whole program is
		// defined at most once, and no internal `bl Array_int_at` remains
		// in the accessor chain.
		const parsed = parse_with_imports(
			`
var Array<int> a = Array.with(0, 4)
a.set(1, 9)
Console.write("\\{a.at_or(1, 0)}\\{a.at_or_panic(1)}\\n")
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64", audit: false }).code;
		expect(code).not.toContain("bl Array_int_at\n");
		const labels: string[] = code.match(/^\.L[A-Za-z0-9_]+:/gm) ?? [];
		const duplicates = labels.filter((l, i) => labels.indexOf(l) !== i);
		expect(duplicates).toEqual([]);
	});

	// A class-element `.at` is a real method call (the aarch64
	// direct-index fast path refuses class elements), so the inlined
	// raw body must not assume x19 holds self: `Array.at`'s body reads
	// x19 in every width arm, and the call site passes the receiver in
	// x0. The naked-inline path emulates the standalone prologue
	// (save x19, mov x19, x0) around the splice — without it the loads
	// read a garbage register ("837" instead of "123").
	batch.test(
		"inline Array.at on class-element arrays runs the x19 prologue",
		`
mv struct Box {
	var int value
}
var items = Array(Box(1), Box(2), Box(3))
Console.write("\\{items.at(0).value}\\{items.at(1).value}\\{items.at(2).value}\\n")
`,
		"inline_array_at_class",
		"123\n",
	);

	// A monomorphized `mv T` param is a `var` param; at a scalar T its
	// value arrives in the ABI register, not an address. The method
	// splice used to park it in a callee-saved register AND mark it
	// mutable, so the read/write emitters dereferenced the integer
	// (`ldr x0, [x23]`, a segfault). It is now homed in a frame slot
	// as the standalone prologue homes it: reads load the slot, writes
	// (including narrow and float T) stay local to the splice.
	batch.test(
		"inline method with an mv T param at a scalar T reads it by value",
		`
mv struct Acc<T: Hashable + Equatable> {
	var total = 0
	var keys = Buffer<T>()

	inline func bump = (ref self { keys }, mv T key, int amount) {
		if self.keys.cap > 0 && self.keys.load(0) == key {
			self.total = self.total + 100 * amount
			return
		}
		self.total = self.total + amount
	}

	inline func bump_shift = (ref self, mv T key, int amount) {
		key = key + amount
		if key > 10 {
			key += 1000
		}
		self.total = self.total + key
	}
}

struct Sum<T> {
	var T total

	inline func add = (ref self, mv T v, T d) {
		v = v + d
		if v > d {
			v = v + d
		}
		self.total = self.total + v
	}
}

var a = Acc<int>()
a.keys.alloc(4)
a.keys.store(0, 3)
var k = 0
while k < 10; k += 1 {
	a.bump(k, 2)
}
var b = Acc<int>()
var j = 0
var x = 5
while j < 5; j += 1 {
	b.bump_shift(j * 3, 2)
	b.bump_shift(x, 1)
}
var s8 = Sum<uint8>(0)
var sf = Sum<float64>(0.0)
var s16 = Sum<int16>(0)
var i = 0
while i < 6; i += 1 {
	s8.add(i as uint8, 3)
	sf.add(i as float64, 0.5)
	s16.add((i - 3) as int16, -2)
}
Console.write("\\{a.total} \\{b.total} \\{x}\\n")
Console.write("\\{s8.total} \\{sf.total} \\{s16.total}\\n")
`,
		"inline_mv_scalar_param",
		"218 2070 5\n48 20.5 -19\n",
	);
});
