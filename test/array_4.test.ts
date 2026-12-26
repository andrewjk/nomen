import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_prune_functions_enabled } from "../src/build_aarch64/asm_prune_functions";
import { set_prune_c_functions_enabled } from "../src/build_c/prune_c_functions";
import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw, parse_program } from "./parse_with_imports";

describe("array_regressions", () => {
	const batch = output_batch("array_regressions");

	// These inspect functions the test programs never call.
	beforeAll(() => {
		set_prune_functions_enabled(false);
		set_prune_c_functions_enabled(false);
	});
	afterAll(() => {
		set_prune_functions_enabled(true);
		set_prune_c_functions_enabled(true);
	});

	describe("array_field_methods", () => {
		// A fixed-size array stored inline in a struct field has no length word in
		// front of it. The Array methods that read the length (`copy`, `at_or`,
		// `at_end`, `+`, `*`) used to get the field's first element as their
		// receiver on aarch64 and a bare element pointer on C; both crashed.

		const holder = `struct Holder {
	var int[3] xs
}

struct Outer {
	var Holder inner
}`;

		batch.test(
			"array methods on an inline array field",
			`import System

${holder}

pub func main = () {
	var h = Holder([1, 2, 3])
	var int[3] b = h.xs.copy()
	b.set(0, 9)
	Console.write_line("\\{h.xs.at(0)} \\{b.at(0)} \\{b.at(2)} \\{b.length}")
	Console.write_line("\\{h.xs.first()} \\{h.xs.at_end()} \\{h.xs.at_or(5, 7)} \\{h.xs.at_or(1, 7)}")
	view v = h.xs.slice(1, 3)
	Console.write_line("\\{v.length} \\{v.at(0)}")
}
`,
			"array_field_methods",
			"1 9 3 3\n1 3 7 2\n2 2\n",
			{ raw: true, js: true },
		);

		batch.test(
			"array operators on an inline array field",
			`import System

${holder}

pub func main = () {
	var o = Outer(Holder([1, 2, 3]))
	var a = [4, 5]
	const c = o.inner.xs + a
	const d = a + o.inner.xs
	const e = o.inner.xs * 2
	Console.write_line("\\{c.length} \\{d.length} \\{e.length}")
	const f = o.inner.xs.copy()
	Console.write_line("\\{f.length}")
}
`,
			"array_field_operators",
			"5 5 6\n3\n",
			{ raw: true, js: true },
		);

		batch.test(
			"binding a long inline array field copies it",
			`import System

struct Grid {
	var int[100] cells
}

pub func main = () {
	var g = Grid(Array.with(0, 100))
	var c = g.cells
	c.set(99, 5)
	Console.write_line("\\{g.cells.at(99)} \\{c.at(99)} \\{c.length}")
}
`,
			"array_field_long_binding",
			"0 5 100\n",
			{ raw: true, js: true },
		);
	});

	describe("array_in_place_set", () => {
		// PERF_PLAN item 17 (minor batch): Array<T>.set for strings did
		// `free(old); strdup(new)` per store, and a producer argument was hoisted into
		// a `_param_N` temp first (strdup into the slot + temp free). The in-place
		// store contract now covers heap Array<T> receivers: `arr.set(i, f(x))`
		// constructs f(x)'s result straight into element i — the displaced element is
		// reclaimed through the slot (string free + pair zero), then the producing
		// call writes the slot; no temp, no second strdup. The element address is
		// computed inline by both backends (a heap array's local holds the block
		// pointer; the elements follow the length word). Pinned at the runtime level
		// (both backends, audit on) and at the emitted-code level.

		function build_aarch64(source: string): string {
			const parsed = parse_with_imports(source, { arch: "aarch64", skip_dead_library: false });
			expect(parsed.errors).toEqual([]);
			return build(parsed.root, { arch: "aarch64", audit: false }).code;
		}

		function build_c(source: string): string {
			const parsed = parse_with_imports(source, { skip_dead_library: false });
			expect(parsed.errors).toEqual([]);
			return build(parsed.root, { arch: "c", audit: false }).code;
		}

		const PROGRAM = `
func make = (int i, out string) {
	return "m\\{i}"
}
var arr = Array.with("seed", 6)
var i = 0
while i < arr.length; i += 1 {
	arr.set(i, make(i))
}
var j = 0
while j < arr.length; j += 1 {
	Console.write(arr.at(j))
	Console.write(" ")
}
Console.write("\\n")
// Non-stamped control: a borrowed local keeps the ordinary set path.
var taken = "taken"
arr.set(2, taken)
Console.write("\\{arr.at(2)} \\{arr.length}\\n")
`;

		describe("Array.set in-place producer store", () => {
			// Six producer stores through the stamped path, then one borrowed
			// local through the ordinary deep-copy path.
			batch.test(
				"a producer call constructs straight into the array slot",
				PROGRAM,
				"array_in_place_set",
				"m0 m1 m2 m3 m4 m5 \ntaken 6\n",
			);

			test("the aarch64 set splice computes the slot inline and calls the producer", () => {
				const code = build_aarch64(PROGRAM);
				// The stamped splice's element address: a 16-byte stride madd (fat
				// string element), no Array slot primitive call exists.
				expect(code).toContain("madd x0, x1, x3, x0");
				expect(code).not.toContain("Array_string_slot_ptr");
				// The producer runs at the store site; the displaced value is
				// reclaimed first (free + zero pair) and the produced pair lands in
				// the slot — no hoisted temp strdup.
				const start = code.indexOf("bl main_make");
				expect(start).toBeGreaterThan(-1);
				// The slot pointer rides a register across the two calls (a
				// callee-saved one: it is a loop local that survives them).
				const before = code.slice(Math.max(0, start - 400), start);
				const slot = /stp xzr, xzr, \[(x\d+)\]/.exec(before)?.[1];
				expect(slot).toBeDefined();
				const after = code.slice(start, start + 120);
				expect(after).toContain(`stp x0, x1, [${slot}]`);
			});

			test("the C set splice assigns the producer result to the slot", () => {
				const code = build_c(PROGRAM);
				expect(code).toContain(
					"nomen_string* _nomen_islot = ((nomen_string*)((char*)arr + sizeof(struct Array_string))) + (i);",
				);
				expect(code).toContain("free(_nomen_islot->ptr);");
				expect(code).toContain("*_nomen_islot = main_make(i);");
			});
		});
	});

	describe("array_param_conflicting_lengths", () => {
		// An unsized `T[]` parameter's compile-time length is stamped from the call
		// site (the raw array ABI carries no runtime length) and the builds bake it
		// into the callee's loops, bounds, and materializations. A second call site
		// passing a DIFFERENT compile-time length ran the callee with the stale
		// bound — silently truncating (sum_lengths returned 6 for a 3-element array
		// whose earlier sibling call stamped 2) or reading past a shorter caller's
		// array (the `_platform_memmove` SIGSEGV in the old followup). The checker
		// now rejects the conflict; runtime-varying lengths need `Array<T>`.

		const FUNC = `
func sum_lengths = (string[] items, out int) {
	var total = 0
	var i = 0
	while i < items.length; i += 1 {
		total += items.at_or_panic(i).length
	}
	return total
}
`;

		test("conflicting compile-time lengths are rejected", () => {
			const parsed = parse_with_imports(`
${FUNC}
var string[2] items = ["abc", "de"]
Console.write("a=\\{sum_lengths(items)}\\n")
var string[3] more = ["ab", "cde", "x"]
Console.write("b=\\{sum_lengths(more)}\\n")
`);
			expect(parsed.errors.some((e) => e.message.includes("whose compile-time length is 2"))).toBe(
				true,
			);
		});

		test("literal conflicting with a stamped variable call is rejected too", () => {
			const parsed = parse_with_imports(`
${FUNC}
var string[2] items = ["abc", "de"]
Console.write("a=\\{sum_lengths(items)}\\n")
Console.write("b=\\{sum_lengths(["zz", "yy", "x"])}\\n")
`);
			expect(parsed.errors.some((e) => e.message.includes("whose compile-time length is 2"))).toBe(
				true,
			);
		});

		test("consistent lengths across call sites still check clean", () => {
			const parsed = parse_with_imports(`
${FUNC}
var string[2] items = ["abc", "de"]
Console.write("a=\\{sum_lengths(items)}\\n")
Console.write("b=\\{sum_lengths(["zz", "yy"])}\\n")
`);
			expect(parsed.errors).toEqual([]);
		});
	});

	describe("array_with_infer_call", () => {
		// `Array.with(call(), n)` with no declared type infers its element from the
		// call's result type. The argument isn't checked yet at that point, so the
		// call used to bind to whichever `Array_*` mono was listed first (here
		// `Array_int`, from the earlier `Array.with(0, 3)`) and failed to link.

		batch.test(
			"Array.with infers its element from a call argument",
			`import System

pub func main = () {
	const xs = Array.with(0, 3)
	const a = 42
	const f = Array.with(a.to_string(), 2)
	Console.write_line("\\{xs.length} \\{f.at_or(1, "none")} \\{f.length}")
}
`,
			"array_with_infer_call",
			"3 42 2\n",
			{ raw: true, js: true },
		);
	});

	describe("dynamic_range_array", () => {
		// A range with runtime bounds used as an array value (`return lo .. hi`,
		// `const b = lo .. 8`, a call argument) used to fail on aarch64 with
		// "asm: unparseable instruction — /* dynamic range */" (and built `{lo..hi}`
		// on C). The checker now builds it with `System::range_array`.

		batch.test(
			"arrays built from runtime-bound ranges",
			`import System

func span = (int lo, int hi, out Array<int>) {
	return lo .. hi
}

func sum = (Array<int> xs, out int) {
	var total = 0
	for v of xs {
		total += v
	}
	return total
}

pub func main = () {
	const a = span(2, 6)
	var total = 0
	for v of a {
		total += v
	}
	const n = a.length
	var lo = 1
	lo += n
	const b = lo .. 8
	Console.write_line("\\{a.length} \\{a.at_or(0, -1)} \\{total} \\{b.length} \\{b.at_or(0, -1)}")
	var c = n .. lo + 3
	if c.length > 0 {
		c.set(0, 9)
	}
	const empty = span(6, 2)
	Console.write_line("\\{sum(lo .. 8)} \\{c.at_or(0, -1)} \\{c.length} \\{empty.length}")
}
`,
			"dynamic_range_array",
			"4 2 14 3 5\n18 9 4 0\n",
			{ raw: true, js: true },
		);
	});

	describe("range_array", () => {
		// An array built from a range (`var a = 0 .. 3`) on every backend. On JS it
		// used to lower to `__skip("expression range")`, so any read threw; on
		// aarch64 a `var` range sat in read-only data, so a write crashed.

		batch.test(
			"arrays built from ranges",
			`import System

pub func main = () {
	const a = 2 .. 5
	var total = 0
	for v of a {
		total += v
	}
	var b = 0 .. 4
	b.set(3, 9)
	Console.write_line("\\{a.length} \\{a.at(0)} \\{total} \\{b.at(3)} \\{b.at_or(2, 0)}")
}
`,
			"range_array",
			"3 2 9 9 2\n",
			{ raw: true, js: true },
		);
	});

	describe("float_array_literal", () => {
		// Float array literals on aarch64: the elements are stored as their IEEE
		// bit patterns (they used to be emitted as raw decimal text, which the
		// assembler rejected), a `for` over an inline literal binds it to a hidden
		// stack array first, and float interpolations no longer share frame slots.

		function program(body: string, prelude = ""): string {
			return `import System

${prelude}

pub func main = () {
	${body}
	Console.write_line("")
}
`;
		}

		const sum_floats = `func sum = (float[] xs, out float) {
	var s = 0.0
	for v of xs {
		s += v
	}
	return s
}`;

		const cases: [string, string, string, string?][] = [
			[
				"var",
				`var a = [1.5, 2.5]
	a.set(0, 9.5)
	Console.write("\\{a.at(0)} \\{a.at(1)}")`,
				"9.5 2.5",
			],
			["const", `const a = [1.5, 2.5]\n\tConsole.write("\\{a.at(0)} \\{a.at(1)}")`, "1.5 2.5"],
			["float32", `var float32[2] a = [1.5, 2.5]\n\tConsole.write("\\{a.at(1)}")`, "2.5"],
			[
				"mixed",
				`const x = 0.25
	var a = [x, 2.5, -1.0]
	Console.write("\\{a.at(0)} \\{a.at(2)}")`,
				"0.25 -1.0",
			],
			[
				"for",
				`var s = 0.0
	for v of [1.5, 2.5] {
		s += v
	}
	var n = 0
	for v of [1, 2, 3] {
		n += v
	}
	Console.write("\\{s} \\{n}")`,
				"4.0 6",
			],
			["arg", `Console.write("\\{sum([1.5, 2.5])}")`, "4.0", sum_floats],
			["interp", `Console.write("\\{1.5} \\{2} \\{2.5} \\{-3}")`, "1.5 2 2.5 -3"],
		];

		for (const [name, body, out, prelude] of cases) {
			batch.test(
				`float array literal: ${name}`,
				program(body, prelude),
				"float_array_literal_" + name,
				out + "\n",
				{ raw: true, js: true, audit: true },
			);
		}
	});

	describe("global_const_array", () => {
		// A module-level `const string[] = [...]` used to emit INVALID code on both
		// backends: the C initializer wrapped every element in `nomen_str_dup(...)` —
		// a function call, which a static initializer cannot contain — and the
		// aarch64 data rows doubled the `.quad` directive (and lacked the length
		// prefix word the Array_* accessors read from `[symbol - 8]`).
		//
		// C now lowers file-scope string-array literals to constant `{ ptr, len }`
		// brace pairs (globals own nothing and have no scope exit to free them), and
		// aarch64 lays out the length-prefixed element storage statically while
		// main's prologue stores the rodata label addresses at runtime (Mach-O arm64
		// forbids pointer relocations in data sections). Primitive-element globals
		// (`const int[]`) gain the same length prefix.
		batch.test(
			"global const string[] and int[] literals",
			`
import System

pub const string[] WORDS = ["alpha", "beta", "gamma"]
pub const int[] NUMS = [10, 20, 30]

pub func main = (Init init) {
	Console.write_line(WORDS.at_or_panic(0))
	Console.write_line(WORDS.at_or_panic(2))
	Console.write_line("\\{WORDS.length} \\{WORDS.at_or_panic(1).length}")
	Console.write_line("\\{NUMS.at_or_panic(2)} \\{NUMS.length}")
}
`,
			"global_const_array_literals",
			"alpha\ngamma\n3 4\n30 3\n",
			// Alone: it reads file-scope globals, which the shared program
			// would make locals of its test function.
			{ raw: true, alone: true },
		);

		// `const Array<T> X = [...]` at file scope took the heap-array path, which
		// needs code to build it: C emitted a malloc outside any function and
		// aarch64 a malformed `ldr x9, [X]`. It is now static data like `T[]`.
		// A local const literal of constants that is only read is static data in
		// the heap-array layout: no allocation per call, nothing to free. One that
		// leaves the function (a return, a move) stays a heap array.
		const STATIC_LITERALS = `
import System

func total = (Array<int> xs, out int) {
	var s = 0
	for v of xs {
		s += v
	}
	return s
}

func keep = (mv Array<int> xs, out int) {
	return xs.length
}

func reads = (int i, out string) {
	const Array<int> t = [5, 6, 7]
	const Array<int> u = [1, 2]
	var s = 0
	for v of t {
		s += v
	}
	const joined = t + u
	var Array<int>? none = null
	const pick = none ?? t
	const n = s + t.at_or(i, 0) + total(t) + t.length + joined.length + pick.length + t.copy().length
	const Array<bool> b = [true, false, true]
	const Array<char> c = ['a', 'b']
	const Array<uint8> d = [1, 255]
	const Array<int32> e = [-3, 0x10]
	return "\\{n} \\{b.at_or(1, true)} \\{c.at_or(1, 'z')} \\{d.at_or(1, 0)} \\{e.at_or(0, 0)} \\{e.at_or(1, 0)}"
}

func escapes = (out Array<int>) {
	const Array<int> ret = [8, 9]
	return ret
}

func moves = (out int) {
	const Array<int> gone = [1, 2, 3]
	return keep(mv gone)
}

pub func main = () {
	Console.write_line(reads(1))
	Console.write_line(reads(2))
	Console.write_line("\\{escapes().length} \\{moves()}")
}
`;

		batch.test(
			"local const Array<T> literals that are only read are static",
			STATIC_LITERALS,
			"local_const_static_literals",
			"56 false b 255 -3 16\n57 false b 255 -3 16\n2 3\n",
			{ raw: true, js: true },
		);

		// Each inline expansion lays the literal out again: its labels must
		// differ (aarch64 failed to assemble: "symbol already defined").
		batch.test(
			"static literals in methods inlined at several calls",
			`
import System

struct Keys {
	var int base = 10

	pub func code = (self, int n, out int) {
		const Array<int> codes = [15, 17, 18, 19]
		return self.base + codes.at_or(n, 0)
	}

	pub func other = (self, int n, out int) {
		const Array<int> codes = [1, 2]
		return codes.at_or(n, 9)
	}
}

pub func main = () {
	const k = Keys()
	Console.write_line("\\{k.code(1)} \\{k.code(9)} \\{k.other(0)} \\{k.other(5)}")
}
`,
			"local_const_static_methods",
			"27 10 1 9\n",
			{ raw: true, js: true },
		);

		test("C static literals: read-only ones only", () => {
			const parsed = parse_raw(STATIC_LITERALS);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			for (const name of ["t", "u", "b", "c", "d", "e"]) {
				expect(result.code).toContain(`_static_${name} = {`);
			}
			expect(result.code).not.toContain("_static_ret");
			expect(result.code).not.toContain("_static_gone");
		});

		// The table is static storage, not a heap array: `??` copies it to a
		// heap temp so the result is one shape whichever side is live.
		batch.test(
			"global const Array<int> as a ?? fallback and in other arrays' places",
			`
import System

const Array<int> G = [9, 8, 7]

func count = (Array<int> xs, out int) {
	return xs.length
}

pub func main = () {
	var Array<int>? a = null
	const Array<int> fb = [7, 8]
	const t1 = a ?? fb
	const t2 = a ?? G
	const alias = fb.copy()
	var pick = G
	if t1.length > 5 {
		pick = fb.copy()
	}
	Console.write_line("\\{t1.length} \\{t2.length} \\{count(fb)} \\{count(G)} \\{alias.length} \\{pick.length} \\{t2.at_or(1, 0)}")
}
`,
			"global_const_array_coalesce",
			"2 3 2 3 2 3 8\n",
			// Alone: it reads file-scope globals, which the shared program
			// would make locals of its test function.
			{ raw: true, js: true, alone: true },
		);

		batch.test(
			"global const Array<int> and Array<string> literals",
			`
import System

const Array<int> TABLE = [3, 1, 4, 1, 5, 9]
pub const Array<string> NAMES = ["ab", "cde"]

func total = (Array<int> xs, out int) {
	var s = 0
	for v of xs {
		s += v
	}
	return s
}

func widths = (out int) {
	var w = 0
	for n of NAMES {
		w += n.length
	}
	return w * 100 + NAMES.length + TABLE.at_or(2, 0) * 1000
}

pub func main = () {
	Console.write_line("\\{total(TABLE)} \\{widths()} \\{NAMES.at_or(1, "")}")
}
`,
			"global_const_heap_array_literals",
			"23 4502 cde\n",
			// Alone: it reads file-scope globals, which the shared program
			// would make locals of its test function.
			{ raw: true, js: true, alone: true },
		);

		// A local `const Array<int> t = [...]` of primitives (or strings) is stack
		// storage like `const t = [...]`, not a heap allocation per call; it still
		// copies where it escapes (a return, an `mv` argument).
		batch.test(
			"local const Array<T> literals of primitives",
			`
import System

func make = (out Array<int>) {
	const Array<int> xs = [3, 1, 4]
	return xs
}

func total = (Array<int> xs, out int) {
	var s = 0
	for v of xs {
		s += v
	}
	return s
}

func uses = (out int) {
	const Array<int> table = [5, 6, 7]
	return total(table) + table.length
}

pub func main = () {
	Console.write_line("\\{total(make())} \\{uses()} \\{names()}")
}

func names = (out int) {
	const Array<string> ws = ["ab", "cde"]
	var n = 0
	for w of ws {
		n += w.length
	}
	return n
}
`,
			"local_const_heap_array_literals",
			"8 21 5\n",
			{ raw: true, js: true },
		);

		// The C emission must be a PURE static initializer: no `nomen_str_dup` calls
		// anywhere in the global's definition (they are what made the file invalid C).
		test("C global string array initializer is static", async () => {
			const input = `
import System

pub const string[] WORDS = ["alpha", "beta"]

pub func main = (Init init) {
	Console.write_line(WORDS.at_or_panic(1))
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c" });
			expect(result.errors ?? []).toEqual([]);
			const decl = result.code.match(/nomen_string WORDS\[[^\n]*/)?.[0] ?? "";
			expect(decl).not.toBe("");
			expect(decl).not.toContain("nomen_str_dup");
			expect(decl).toContain('{ "alpha", 5 }');
			expect(decl).toContain('{ "beta", 4 }');
		});
	});

	describe("uncalled_array_param_loop", () => {
		// A raw `T[]` parameter takes its compile-time length from its callers. A
		// function nobody calls has none, and its `for v of xs` loop used to crash
		// the C build (it read the missing length).

		batch.test(
			"an uncalled function can loop over a raw array param",
			`import System

func sum = (int[] xs, out int) {
	var s = 0
	for v of xs {
		s += v
	}
	return s
}

func total = (float[] xs, out float) {
	var s = 0.0
	for v of xs {
		s += v
	}
	return s
}

pub func main = () {
	Console.write_line("ok")
}
`,
			"uncalled_array_param_loop",
			"ok\n",
			{ raw: true, js: true },
		);
	});
});

describe("array_struct_fields", () => {
	const batch = output_batch("array_struct_fields");

	// Array-typed struct fields, on aarch64, C (audit leak-checked) and JS:
	// fixed-length fields seeded from an array literal or an `Array.with`
	// default (auto and custom `#init`), and dynamic `Array<T>` fields read and
	// written through their methods. A dynamic field owns its buffer, so it
	// needs an `mv struct`; the struct frees it (and any displaced buffer).

	function run(title: string, name: string, program: string, expected: string): void {
		batch.test(title, `import System\n${program}`, name, expected, {
			raw: true,
			js: true,
			audit: true,
		});
	}

	const system = get_library(path.resolve("core"));

	function errors(source: string): string[] {
		return parse(`import System\n${source}`, system, undefined, {
			allow_internal: true,
		}).errors.map((e) => e.message);
	}

	describe("fixed-length array fields", () => {
		run(
			"literal and Array.with defaults seed the inline storage",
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

		run(
			"defaults are seeded before a custom #init runs",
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

		run(
			"string elements seed from a literal",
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

	describe("dynamic Array<T> fields", () => {
		run(
			"set, at and at_or through the field",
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

		run(
			"string elements are set, read and freed",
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

		run(
			"construction takes a fresh or moved buffer",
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

		run(
			"reassignment frees the displaced buffer",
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

		run(
			"a mv Array<T> parameter is owned by the callee",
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
			expect(errs.filter((e) => e.startsWith("'other' is borrowed from the caller")).length).toBe(
				3,
			);
		});
	});

	describe("struct-element Array<T> fields", () => {
		run(
			"are constructed, iterated and reassigned",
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

		run(
			"an Array<Self> field builds a tree",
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

	describe("Array.with of owning elements", () => {
		run(
			"every slot gets its own copy",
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
		run(
			"a move on one branch still frees the array on the other",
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
		run(
			"set() on owning elements frees the old slot and copies the value",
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

		// `#destroy` output is native-only (JS has no destructors).
		batch.test(
			"Array<Self> elements run the user #destroy and the field walk",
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
			{ raw: true },
		);

		batch.test(
			"set() on a user-#destroy element destroys the displaced slot",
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
			{ raw: true },
		);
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
					batch.test(
						`${label} (${arch})`,
						`${prelude}\npub func main = () {\n\t${body}\n}\n`,
						`array_field_default_${slug}_${arch}`,
						out,
						{ raw: true, arches: [arch] },
					);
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
					batch.test(
						`${label} (${arch})`,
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
						{ raw: true, arches: [arch] },
					);
				}
			}
			// A row from a call (`.copy()`) stores both halves: aarch64 kept
			// only the pointer, and the length was whatever the frame held.
			batch.test(
				"rows from calls keep their lengths",
				`import System

struct Maker {
	var int seed = 0

	func fresh = (self, out string[]) {
		return ["abc".copy(), "de".copy(), "f".copy()]
	}
}

pub func main = () {
	const m = Maker()
	const xs = m.fresh()
	Console.write_line("\\{xs.at_or(0, "").length} \\{xs.at_or(1, "").length} \\{xs.at_or(2, "").length}")
}
`,
				"array_method_fresh_row_lengths",
				"3 2 1",
				{ raw: true },
			);
		});
	});
});

describe("array_with_strings", () => {
	const batch = output_batch("array_with_strings");

	// `Array.with` over a string seed copies it into every slot. An empty seed
	// shares the never-freed empty buffer instead of allocating per slot; a
	// later `set` frees the displaced slot (a no-op for the shared buffer).

	function run(title: string, name: string, body: string, expected: string): void {
		batch.test(
			title,
			`import System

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
		"Array.with copies a non-empty string seed into every slot",
		"array_with_str",
		`	var Array<string> a = Array.with("abc", 4)
	a.set(1, "x")
	for s of a {
		Console.write("[\\{s}]")
	}`,
		"[abc][x][abc][abc]\n",
	);

	run(
		"Array.with over an empty seed, then set and read",
		"array_with_empty",
		`	var Array<string> a = Array.with("", 5)
	a.set(2, "mid")
	a.set(4, "")
	var total = 0
	for s of a {
		Console.write("[\\{s}]")
		total += s.length
	}
	Console.write(" \\{total}")`,
		"[][][mid][][] 3\n",
	);

	// No annotation: the element type comes from a concatenated seed, which is
	// typed before the argument itself is checked. Unresolved, the call bound
	// the bare `Array_with` and the aarch64 link failed.
	run(
		"Array.with infers string from a concatenated seed",
		"array_with_concat",
		`	const tail = "c"
	var a = Array.with("ab" + tail, 2)
	var b = Array.with(("x" + "y") + "z", 3)
	var e = Array.with("" + "", 2)
	for s of a {
		Console.write("[\\{s}]")
	}
	for s of b {
		Console.write("[\\{s}]")
	}
	var bytes = 0
	for s of e {
		bytes += s.length
	}
	Console.write(" \\{e.length}:\\{bytes}")`,
		"[abc][abc][xyz][xyz][xyz] 2:0\n",
	);

	// A string array moved out (`mv a` zeroes the local) skips its scope-exit
	// slot walk: the aarch64 walk read slots through the NULL base and crashed.
	batch.test(
		"a moved Array.with string array is not freed at scope exit",
		`import System

mv struct Holder {
	var Array<string> items

	func take = (ref self, mv Array<string> other) {
		self.items = mv other
	}
}

func run = () {
	var h = Holder(Array.with("x", 1))
	const a = Array.with("ab", 4)
	h.take(mv a)
	Console.write("\\{h.items.length}")
}

pub func main = () {
	run()
	Console.write_line("")
}
`,
		"array_with_moved",
		"4\n",
		{ raw: true, js: true },
	);

	// The seed's type comes from the operator's own result type, not a string
	// special case: arithmetic and `??` seeds infer the same way.
	run(
		"Array.with infers from arithmetic and coalescing seeds",
		"array_with_op_seed",
		`	const n = 20
	const f = 1.25
	const int? maybe = null
	var a = Array.with(n * 2 + 2, 2)
	var b = Array.with((f + 0.25) * 2.0, 2)
	var c = Array.with(maybe ?? 7, 3)
	var total = 0
	for x of a {
		total += x
	}
	for x of c {
		total += x
	}
	Console.write("\\{total} \\{b.length}")
	for x of b {
		Console.write(" \\{x}")
	}`,
		"105 2 3.0 3.0\n",
	);

	batch.test(
		"an Array and a List of one name in sibling scopes",
		`
import System
pub func main = () {
	const n = 3
	for i of 0..1 {
		var a = Array.with(0.5, n)
		Console.write("\\{a.length} ")
	}
	for i of 0..1 {
		var a = List<float>()
		a.push(1.5)
		Console.write("\\{a.length} ")
	}
	{
		var a = List<int>()
		a.push(1)
		Console.write("\\{a.length} ")
	}
	{
		var a = Array.with(0, n)
		Console.write("\\{a.length} ")
	}
}
`,
		"sibling_array_and_list",
		"3 1 1 3 ",
		{ js: true, raw: true },
	);
});
