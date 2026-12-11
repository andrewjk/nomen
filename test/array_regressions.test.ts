import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_prune_functions_enabled } from "../src/build_aarch64/asm_prune_functions";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports, { parse_raw } from "./parse_with_imports";

// These inspect functions the test programs never call.
beforeAll(() => set_prune_functions_enabled(false));
afterAll(() => set_prune_functions_enabled(true));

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

	test("array methods on an inline array field", async () => {
		await build_and_check_output(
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
			true,
			{ js: true, audit: true },
		);
	});

	test("array operators on an inline array field", async () => {
		await build_and_check_output(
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
			true,
			{ js: true, audit: true },
		);
	});

	test("binding a long inline array field copies it", async () => {
		await build_and_check_output(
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
			true,
			{ js: true, audit: true },
		);
	});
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
		test("a producer call constructs straight into the array slot", async () => {
			// Six producer stores through the stamped path, then one borrowed
			// local through the ordinary deep-copy path.
			await build_and_check_output(PROGRAM, "array_in_place_set", "m0 m1 m2 m3 m4 m5 \ntaken 6\n");
		});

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
			expect(after).toContain(`str x0, [${slot}]`);
			expect(after).toContain(`str x1, [${slot}, #8]`);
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

	test("Array.with infers its element from a call argument", async () => {
		await build_and_check_output(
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
			true,
			{ js: true, audit: true },
		);
	});
});

describe("dynamic_range_array", () => {
	// A range with runtime bounds used as an array value (`return lo .. hi`,
	// `const b = lo .. 8`, a call argument) used to fail on aarch64 with
	// "asm: unparseable instruction — /* dynamic range */" (and built `{lo..hi}`
	// on C). The checker now builds it with `System::range_array`.

	test("arrays built from runtime-bound ranges", async () => {
		await build_and_check_output(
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
			true,
			{ js: true, audit: true },
		);
	});
});

describe("range_array", () => {
	// An array built from a range (`var a = 0 .. 3`) on every backend. On JS it
	// used to lower to `__skip("expression range")`, so any read threw; on
	// aarch64 a `var` range sat in read-only data, so a write crashed.

	test("arrays built from ranges", async () => {
		await build_and_check_output(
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
			true,
			{ js: true, audit: true },
		);
	});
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
		test(`float array literal: ${name}`, async () => {
			await build_and_check_output(
				program(body, prelude),
				"float_array_literal_" + name,
				out + "\n",
				true,
				{ js: true, audit: true },
			);
		});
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
	test("global const string[] and int[] literals", async () => {
		const input = `
import System

pub const string[] WORDS = ["alpha", "beta", "gamma"]
pub const int[] NUMS = [10, 20, 30]

pub func main = (Init init) {
	Console.write_line(WORDS.at_or_panic(0))
	Console.write_line(WORDS.at_or_panic(2))
	Console.write_line("\\{WORDS.length} \\{WORDS.at_or_panic(1).length}")
	Console.write_line("\\{NUMS.at_or_panic(2)} \\{NUMS.length}")
}
`;
		await build_and_check_output(
			input,
			"global_const_array_literals",
			"alpha\ngamma\n3 4\n30 3\n",
			true,
		);
	});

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

	test("local const Array<T> literals that are only read are static", async () => {
		await build_and_check_output(
			STATIC_LITERALS,
			"local_const_static_literals",
			"56 false b 255 -3 16\n57 false b 255 -3 16\n2 3\n",
			true,
			{ js: true },
		);
	});

	test("static literals in methods inlined at several calls", async () => {
		// Each inline expansion lays the literal out again: its labels must
		// differ (aarch64 failed to assemble: "symbol already defined").
		const input = `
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
`;
		await build_and_check_output(input, "local_const_static_methods", "27 10 1 9\n", true, {
			js: true,
		});
	});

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

	test("global const Array<int> as a ?? fallback and in other arrays' places", async () => {
		// The table is static storage, not a heap array: `??` copies it to a
		// heap temp so the result is one shape whichever side is live.
		const input = `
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
`;
		await build_and_check_output(input, "global_const_array_coalesce", "2 3 2 3 2 3 8\n", true, {
			js: true,
		});
	});

	test("global const Array<int> and Array<string> literals", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "global_const_heap_array_literals", "23 4502 cde\n", true, {
			js: true,
		});
	});

	// A local `const Array<int> t = [...]` of primitives (or strings) is stack
	// storage like `const t = [...]`, not a heap allocation per call; it still
	// copies where it escapes (a return, an `mv` argument).
	test("local const Array<T> literals of primitives", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "local_const_heap_array_literals", "8 21 5\n", true, {
			js: true,
		});
	});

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

	test("an uncalled function can loop over a raw array param", async () => {
		await build_and_check_output(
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
			true,
			{ js: true, audit: true },
		);
	});
});
