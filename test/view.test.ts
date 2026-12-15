import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

describe("view_elements_param", () => {
	const batch = output_batch("view_elements_param");

	const opts = { audit: true, js: true };

	// `view string[]` / `view Array<string>` spell a view of string ELEMENTS
	// (what `words.slice(a, b)` yields); plain `view string` stays a view of one
	// string's chars.
	describe("view parameters of string elements", () => {
		batch.test(
			"view string[] and view Array<string>",
			`import System
func count = (view string[] words, out int) {
	var t = 0
	for w of words {
		t = t + w.length
	}
	return t + words.length
}
func first = (view Array<string> words, out string) {
	var r = ""
	for w of words {
		r = w.copy()
	}
	return r
}
pub func main = () {
	const words = ["a", "bb", "ccc"]
	var Array<string> heap = Array<string>("x" + "yz", "w")
	Console.write_line("\\{count(words.slice(0, 2))} \\{first(words.slice(1, 3))} \\{count(heap.slice(0, 2))}")
}
`,
			"view_elements_param",
			"5 ccc 6",
			{ raw: true, ...opts },
		);

		test("a view of chars is not a view string[]", () => {
			const parsed = parse_with_imports(`func f = (view string[] v, out int) {
	return v.length
}
const s = "abc"
const n = f(s.slice(0, 2))`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Type mismatch in param: a view of a string's chars (expected a view of string elements)",
			]);
		});

		test("a string is not a view string[]", () => {
			const parsed = parse_with_imports(`func f = (view string[] v, out int) {
	return v.length
}
const n = f("abc")`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Type mismatch in param: a string (expected a view of string elements)",
			]);
		});

		test("a view has no fixed length", () => {
			const parsed = parse_with_imports(`func f = (view string[3] v, out int) {
	return v.length
}`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"a view cannot have a fixed length or be nullable — spell 'view string[]'",
			]);
		});

		batch.test(
			"view int[] is view int, and view int[][] views rows",
			`import System
func g = (view int[] v, out int) {
	var t = 0
	for x of v {
		t = t + x
	}
	return t
}
func h = (view int v, out int) {
	return g(v)
}
func k = (view int[][] rows, out int) {
	var t = 0
	for r of rows {
		t = t + r.length
	}
	return t
}
pub func main = () {
	const ints = [1, 2, 3]
	const grid = [[1, 2], [3], [4, 5, 6]]
	Console.write_line("\\{g(ints.slice(0, 2))} \\{h(ints.slice(1, 3))} \\{k(grid.slice(0, 2))}")
}
`,
			"view_elements_param_ints",
			"3 5 3",
			{ raw: true, ...opts },
		);
	});
});

describe("view_fields", () => {
	const batch = output_batch("view_fields");

	const lib = get_library(path.resolve(import.meta.dirname, "../core"));

	// `view T` struct fields — non-mv (ptr, len) slices stored inside struct
	// instances. The field is a plain 16-byte pair: byte-copying a struct copies
	// the borrow (sound), and nothing is freed on destroy (the field owns
	// nothing). A struct with `view` fields is a SCOPE-LOCAL bundle: its escape
	// routes are closed structurally — it cannot be passed as an argument
	// (container stores included), cannot be returned (self-rooted included),
	// and cannot be assigned to an outer scope. Mutating a borrow source
	// invalidates the fields until they are re-pointed.
	//
	// Runtime tests build and execute on BOTH backends (C and aarch64), with the
	// leak auditor on — a view field must never be freed.

	const LINE = `
struct Line {
	var view string text
	var int start = 0
}
`;

	describe("view struct fields (runtime, both backends)", () => {
		batch.test(
			"constructor stores a borrowed slice",
			`
${LINE}
var string doc = "hello world"
if doc.length == 11 {
	var Line line = Line(doc.slice(0, 5))
	Console.write("\\{line.text.length}")
	Console.write(line.text.to_string())
	Console.write(line.text.at(1).to_string())
}
`,
			"view_field_ctor",
			"5helloe",
		);

		batch.test(
			"defaulted view field (empty literal)",
			`
struct Span {
	var view string text = ""
	var int start = 0
	var int len = 0
}
var string doc = "hello"
if doc.length == 5 {
	var Span s = Span()
	s.text = doc.slice(1, 4)
	Console.write(s.text.to_string())
}
`,
			"view_field_default",
			"ell",
		);

		batch.test(
			"field reassignment re-points the borrow",
			`
${LINE}
var string doc = "hello world"
if doc.length == 11 {
	var Line line = Line(doc.slice(0, 5))
	line.text = doc.slice(6, 11)
	Console.write(line.text.to_string())
	Console.write("\\{line.text.length}")
}
`,
			"view_field_reassign",
			"world5",
		);

		batch.test(
			"length on a view field",
			`
${LINE}
var string doc = "abcdef"
if doc.length == 6 {
	var Line line = Line(doc.slice(2, 6))
	Console.write("\\{line.text.length}")
}
`,
			"view_field_length",
			"4",
		);

		batch.test(
			"struct copy copies the borrow",
			`
${LINE}
var string doc = "hello"
if doc.length == 5 {
	var Line a = Line(doc.slice(1, 4))
	var Line b = a
	b.text = a.text
	Console.write(b.text.to_string())
	Console.write("\\{b.start}")
}
`,
			"view_field_copy",
			"ell0",
		);

		test("pushing a view-carrying struct into a container is rejected", () => {
			// The container outlives the borrow source; struct stores are call
			// boundaries, and view-carrying structs cannot cross one.
			expect(
				errors(`
import System
${LINE}
pub func main = () {
	var string doc = "aa bb"
	var List<Line> lines = List<Line>()
	lines.push(Line(doc.slice(0, 2)))
	Console.write("x")
}`).some((m) => m.includes("scope-local")),
			).toBe(true);
		});

		batch.test(
			"view field alongside an owned string field",
			`
mv struct Mixed {
	var view string borrowed
	mv string owned
}
var string doc = "source"
if doc.length == 6 {
	var Mixed m = Mixed(doc.slice(0, 3), doc.to_string())
	Console.write(m.borrowed.to_string())
	Console.write(m.owned.to_string())
}
`,
			"view_field_mixed",
			"sousource",
		);

		batch.test(
			"method returning a self-rooted view field",
			`
struct Token {
	var view string src

	pub func head = (self, out view string) {
		return self.src
	}
}
var string doc = "xyz"
if doc.length == 3 {
	var Token t = Token(doc.slice(1, 3))
	Console.write(t.src.to_string())
	Console.write(t.head().to_string())
}
`,
			"view_field_method",
			"yzyz",
		);

		batch.test(
			"view int field over an int array",
			`
struct Window {
	var view int values
}
var int[] nums = [10, 20, 30, 40]
if nums.length == 4 {
	var Window w = Window(nums.slice(1, 3))
	Console.write("\\{w.values.length}")
	Console.write("\\{w.values.at(0)}")
}
`,
			"view_field_int",
			"220",
		);
	});

	// Check-only tests for the borrow semantics (backend-independent): a struct
	// with `view` fields is a scope-local bundle — it may not escape via return,
	// outer-scope assignment, OR a call argument (container stores included).
	// Mutating the source invalidates the fields until they are re-pointed.
	// `ref` fields stay rejected.
	function errors(src: string) {
		return parse(src, lib).errors.map((e) => `${e.message}`);
	}

	describe("view struct field borrow semantics", () => {
		test("declaring the TODO's Line struct is accepted", () => {
			expect(
				errors(`
import System
pub struct Line {
	var view string text = ""
	var start = 0
	var len = 0
}
pub func main = () { Console.write("x") }`),
			).toEqual([]);
		});

		test("returning a struct whose view field borrows a local is rejected", () => {
			expect(
				errors(`
import System
struct Line {
	var view string text
}
func make_line = (out Line) {
	var string doc = "hello"
	return Line(doc.slice(0, 2))
}
pub func main = () { Console.write("x") }`).some((m) => m.includes("'view' field")),
			).toBe(true);
		});

		test("returning a pre-built struct with a local borrow is rejected", () => {
			expect(
				errors(`
import System
struct Line {
	var view string text
}
func make_line = (out Line) {
	var string doc = "hello"
	var Line l = Line(doc.slice(0, 2))
	return l
}
pub func main = () { Console.write("x") }`).some((m) => m.includes("'view' field")),
			).toBe(true);
		});

		test("returning a view-carrying struct is rejected, self-rooted included", () => {
			// The re-rooting convention cannot help a whole struct: the caller's
			// binding cannot be pinned to the bundle's sources across the call
			// boundary, so a struct with `view` fields is scope-local — return
			// the fields (the views) instead, which re-root at the receiver.
			expect(
				errors(`
import System
struct Holder {
	var view string s
}
struct Token {
	var view string src

	pub func holder = (self, out Holder) {
		return Holder(self.src)
	}
}
pub func main = () {
	var string doc = "hello"
	if doc.length == 5 {
		var Token t = Token(doc.slice(1, 3))
		Console.write(t.holder().s.to_string())
	}
}`).some((m) => m.includes("scope-local")),
			).toBe(true);
		});

		test("reading a view field after reassigning its source is rejected", () => {
			expect(
				errors(`
import System
struct L2 {
	var view string text
}
pub func main = (int n) {
	var string doc = "hello"
	var L2 l = L2(doc.slice(0, 2))
	if n > 0 {
		doc = "other"
		Console.write(l.text.to_string())
	}
	Console.write("x")
}`).some((m) => m.includes("invalidated")),
			).toBe(true);
		});

		test("re-pointing the field after source mutation is accepted", () => {
			expect(
				errors(`
import System
struct L2 {
	var view string text
}
pub func main = (int n) {
	var string doc = "hello"
	var L2 l = L2(doc.slice(0, 2))
	if n > 0 {
		doc = "other"
		l.text = doc.slice(0, 3)
		Console.write(l.text.to_string())
	}
	Console.write("x")
}`).some((m) => m.includes("invalidated")),
			).toBe(false);
		});

		test("a sibling field sourced from another variable survives a mutation", () => {
			// GROUP_BORROWING.md shortfall 2, narrowed: mutating `a` poisons only
			// the field recorded with `a`; the `b`-sourced sibling stays readable.
			expect(
				errors(`
import System
struct Pair {
	var view string first
	var view string second
}
pub func main = (int n) {
	var string a = "aaaa"
	var string b = "bbbb"
	var Pair p = Pair(a.slice(0, 2), b.slice(0, 2))
	if n > 0 {
		a = "XXXX"
		Console.write(p.second.to_string())
	}
	Console.write("x")
}`).some((m) => m.includes("invalidated")),
			).toBe(false);
		});

		test("the mutated source's own field is still rejected", () => {
			expect(
				errors(`
import System
struct Pair {
	var view string first
	var view string second
}
pub func main = (int n) {
	var string a = "aaaa"
	var string b = "bbbb"
	var Pair p = Pair(a.slice(0, 2), b.slice(0, 2))
	if n > 0 {
		a = "XXXX"
		Console.write(p.first.to_string())
	}
	Console.write("x")
}`).some((m) => m.includes("invalidated")),
			).toBe(true);
		});

		test("re-pointing one field does not revive a sibling's staleness", () => {
			// The old whole-instance refresh cleared every field's staleness on
			// ANY store, so this shape (read `first` after re-pointing `second`)
			// was accepted while `first` dangled. Now rejected.
			expect(
				errors(`
import System
struct Pair {
	var view string first
	var view string second
}
pub func main = (int n) {
	var string a = "aaaa"
	var string b = "bbbb"
	var Pair p = Pair(a.slice(0, 2), b.slice(0, 2))
	if n > 0 {
		a = "XXXX"
		p.second = b.slice(0, 1)
		Console.write(p.first.to_string())
	}
	Console.write("x")
}`).some((m) => m.includes("invalidated")),
			).toBe(true);
		});

		test("a copy carries the per-field sources and the staleness", () => {
			// The sibling survives on the copy; the stale field stays rejected —
			// and a copy made AFTER the mutation inherits the poison (it must
			// not read as fresh).
			expect(
				errors(`
import System
struct Pair {
	var view string first
	var view string second
}
pub func main = (int n) {
	var string a = "aaaa"
	var string b = "bbbb"
	var Pair p = Pair(a.slice(0, 2), b.slice(0, 2))
	if n > 0 {
		a = "XXXX"
		var Pair q = p
		Console.write(q.second.to_string())
	}
	Console.write("x")
}`).some((m) => m.includes("invalidated")),
			).toBe(false);

			expect(
				errors(`
import System
struct Pair {
	var view string first
	var view string second
}
pub func main = (int n) {
	var string a = "aaaa"
	var string b = "bbbb"
	var Pair p = Pair(a.slice(0, 2), b.slice(0, 2))
	if n > 0 {
		a = "XXXX"
		var Pair q = p
		Console.write(q.first.to_string())
	}
	Console.write("x")
}`).some((m) => m.includes("invalidated")),
			).toBe(true);
		});

		test("rebuilding the value clears the fields' staleness", () => {
			expect(
				errors(`
import System
struct Pair {
	var view string first
	var view string second
}
pub func main = (int n) {
	var string a = "aaaa"
	var string b = "bbbb"
	var Pair p = Pair(a.slice(0, 2), b.slice(0, 2))
	if n > 0 {
		a = "XXXX"
		p = Pair(a.slice(0, 1), b.slice(0, 2))
		Console.write(p.first.to_string())
	}
	Console.write("x")
}`).some((m) => m.includes("invalidated")),
			).toBe(false);
		});

		test("an unattributable embedded merge keeps the wholesale poison", () => {
			// `o.inner = inner` folds `inner`'s owners into `o` without field
			// attribution: mutating `inner`'s source poisons `o` wholesale —
			// even `o`'s direct view fields (today's behavior, kept as the
			// conservative fallback).
			expect(
				errors(`
import System
struct Inner {
	var view string text
}
struct Outer {
	var view string first
	var Inner inner
}
pub func main = (int n) {
	var string a = "aaaa"
	var string doc = "dddd"
	var Inner inner = Inner(doc.slice(0, 2))
	var Outer o = Outer(a.slice(0, 2), Inner(""))
	if n > 0 {
		o.inner = inner
		doc = "XXXX"
		Console.write(o.first.to_string())
	}
	Console.write("x")
}`).some((m) => m.includes("invalidated")),
			).toBe(true);
		});

		test("escaping a view-carrying struct to an outer scope is rejected", () => {
			expect(
				errors(`
import System
struct L2 {
	var view string text
}
pub func main = (int n) {
	var L2 outer
	var string doc = "hello"
	if n > 0 {
		outer = L2(doc.slice(0, 2))
	}
	Console.write(outer.text.to_string())
}`).length,
			).toBeGreaterThan(0);
		});

		test("passing a view-carrying struct to a function is rejected", () => {
			expect(
				errors(`
import System
struct Line {
	var view string text
}
func render = (Line l) {
	Console.write(l.text.to_string())
}
pub func main = () {
	var string doc = "hello"
	var Line l = Line(doc.slice(0, 2))
	render(l)
}`).some((m) => m.includes("scope-local")),
			).toBe(true);
		});

		test("enum case payloads cannot carry view borrows", () => {
			// A payload is stored inside the tagged union — the enum wrapper
			// would ferry the scope-local bundle past every boundary ban.
			expect(
				errors(`
import System
struct Line {
	var view string text
}
enum Holder {
	case line(Line value)
	case empty
}
pub func main = () {
	var string doc = "hello"
	var Line l = Line(doc.slice(0, 2))
	var Holder h = Holder.line(l)
	Console.write("x")
}`).some((m) => m.includes("scope-local")),
			).toBe(true);

			expect(
				errors(`
import System
struct Line {
	var view string text
}
pub func main = () {
	var string doc = "hello"
	var [.carries(Line)] h = .carries(Line(doc.slice(0, 2)))
	Console.write("x")
}`).some((m) => m.includes("scope-local")),
			).toBe(true);
		});

		test("a declared view-carrying return type is rejected, even with no return statement", () => {
			// The declaration-level ban: a `todo`-only body has no return
			// statement to reject, so the signature itself is the error.
			expect(
				errors(`
import System
struct Line {
	var view string text
}
func make = (out Line) {
	todo("unimplemented")
}
pub func main = () {
	Console.write("x")
}`).some((m) => m.includes("scope-local")),
			).toBe(true);
		});

		test("'ref' fields are still rejected", () => {
			expect(
				errors(`
import System
struct R {
	var ref string t
}
pub func main = () { Console.write("x") }`).some((m) => m.includes("cannot be 'ref'")),
			).toBe(true);
		});
	});

	describe("view struct fields on plain (Copyable) structs", () => {
		test("a `view T name` member (the declaration keyword spelling) is accepted", () => {
			// The `view` keyword normalizes the field's type inside
			// check_declaration_node — the Copyable verifier used to read the
			// plain `T` before that and wrongly reject the struct as owning.
			// A view member is a (ptr, len) borrow, never an owner: plain
			// structs keep them.
			const input = `
import System
struct Slice {
	view string text
	pub func #init = (ref self, view string t) {
		self.text = t
	}
}
pub func main = () {
	var s = Slice("abc")
	Console.write(s.text.to_string())
}
`;
			expect(errors(input)).toEqual([]);
		});

		test("a view member still keeps the wildcard receiver — no derived {}", () => {
			// The view field is displace-capable (field_can_displace), so the
			// struct does not derive `{}` for its receivers: repointing the view
			// is a real displacement. (Forwarding itself is moot — view-field
			// structs cannot cross a call boundary — so this pins the
			// declaration-level fact the derivation reads.)
			const parsed = parse(
				`
import System
struct Cursor {
	view string text
	var int pos = 0
	pub func rebind = (ref self, view string t) {
		self.text = t
	}
	pub func advance = (ref self) {
		self.pos = self.pos + 1
	}
}
pub func main = () {
	var c = Cursor("abc")
	Console.write("\\{c.pos}")
}
`,
				lib,
			);
			expect(parsed.errors).toEqual([]);
			const cursor = parsed.root.statements.find(
				(s) => (s as unknown as { name?: string }).name === "Cursor",
			) as unknown as { functions: { name: string; params: { field_set?: string[] }[] }[] };
			for (const method of cursor.functions) {
				expect(method.params[0].field_set).toBeUndefined();
			}
		});
	});
});

describe("view_materialize", () => {
	const batch = output_batch("view_materialize");

	const lib = get_library(path.resolve(import.meta.dirname, "../core"));

	// Regression tests for the aarch64 view-materialization miscompile
	// (NOMEN_TODO 2026-08-22, since fixed):
	//  (a) a named `view string` local returned as owned via `.to_string()`:
	//      the shared string-return analysis mis-classified the materialization
	//      as a borrow, so the function's literal `return ""` branch skipped the
	//      boundary strdup while the caller freed every result — SIGABRT at
	//      scope-destroy (freeing rodata);
	//  (b) an inline `text.slice(...).to_string()` chain resolved to the
	//      `string_to_string` identity (`mov x0, x19`), handing consumers the raw
	//      slice pointer — not NUL-terminated at len — so strlen-based readers
	//      ran past the slice and produced wrong contents.
	// Both shapes run on the C and aarch64 backends; a non-zero exit (SIGABRT)
	// or a LEAK report fails the test.

	function errors(src: string) {
		return parse(src, lib).errors.map((e) => `${e.message}`);
	}

	describe("view materialization (runtime, both backends)", () => {
		{
			const input = `
import System

func extract = (string text, int start: start >= 0 && start <= text.length, int end: end >= start && end <= text.length, out string) {
	if end == start {
		return ""
	}
	const view string v = text.slice(start, end)
	return v.to_string()
}

pub func main = () {
	var string text = "alpha bravo charlie delta"
	const string a = extract(text, 0, 5)
	const string empty = extract(text, 3, 3)
	const string b = extract(text, 6, 11)
	Console.write("[\\{a}][\\{empty}][\\{b}]")
}
`;
			batch.test(
				"named view returned as owned alongside a literal branch",
				input,
				"view_mat_owned_return",
				"[alpha][][bravo]",
				{ raw: true },
			);
			test("named view returned as owned alongside a literal branch (checks)", () => {
				expect(errors(input)).toEqual([]);
			});
		}

		{
			const input = `
import System

pub func main = () {
	var string text = "alpha bravo charlie delta"
	var int n = 0
	while n < 4 {
		if n == 0 {
			var string part = text.slice(0, 5).to_string()
			Console.write("[\\{part}]")
		}
		if n == 1 {
			var string part = text.slice(6, 11).to_string()
			Console.write("[\\{part}]")
		}
		if n == 2 {
			var string part = text.slice(12, 19).to_string()
			Console.write("[\\{part}]")
		}
		if n == 3 {
			var string part = text.slice(20, 25).to_string()
			Console.write("[\\{part}]")
		}
		n = n + 1
	}
}
`;
			batch.test(
				"inline slice to_string chain in a loop",
				input,
				"view_mat_inline_loop",
				"[alpha][bravo][charlie][delta]",
				{ raw: true },
			);
			test("inline slice to_string chain in a loop (checks)", () => {
				expect(errors(input)).toEqual([]);
			});
		}

		{
			const input = `
import System

pub func main = () {
	var string text = "alpha"
	var char c = text.slice(1, 4).at(0)
	Console.write(c.to_string())
}
`;
			batch.test("at on an inline slice", input, "view_mat_inline_at", "l", { raw: true });
			test("at on an inline slice (checks)", () => {
				expect(errors(input)).toEqual([]);
			});
		}

		{
			const input = `
import System

pub func main = () {
	var string text = "alpha bravo"
	var string joined = text.slice(0, 5).to_string() + "-" + text.slice(6, 11).to_string()
	Console.write("\\{joined}")
}
`;
			batch.test(
				"materialized slices as concat operands",
				input,
				"view_mat_concat",
				"alpha-bravo",
				{
					raw: true,
				},
			);
			test("materialized slices as concat operands (checks)", () => {
				expect(errors(input)).toEqual([]);
			});
		}

		{
			const input = `
import System

func materialize = (view string v, out string) {
	return v.to_string()
}

pub func main = () {
	var string text = "charlie"
	const string s = materialize(text.slice(0, 7))
	Console.write("[\\{s}]")
}
`;
			batch.test("view param materialized and returned", input, "view_mat_param", "[charlie]", {
				raw: true,
			});
			test("view param materialized and returned (checks)", () => {
				expect(errors(input)).toEqual([]);
			});
		}
	});
});

describe("view_params", () => {
	const batch = output_batch("view_params");

	const lib = get_library(path.resolve(import.meta.dirname, "../core"));

	// `view string` across FUNCTION BOUNDARIES, on both backends. A view param
	// is a (ptr, len) pair: an owned string argument is wrapped with its strlen
	// (implicit owned→view borrow — the caller keeps ownership), a view argument
	// (a slice result, a view local/param) passes through unchanged. Inside the
	// callee, `.length` is the pair's len (no strlen), `.at` indexes the ptr,
	// and materializing (`to_string` / `const string s = v`) copies exactly len
	// bytes. View comparisons are len + memcmp (a view is not NUL-terminated).

	describe("view string params and returns (runtime, both backends)", () => {
		batch.test(
			"owned string arg gets strlen-wrapped into the pair",
			`
import System

func view_len = (view string text, out int) {
	return text.length
}

pub func main = (Init init) {
	const string a = "one\\ntwo\\n"
	Console.write("len \\{view_len(a)}")
}
`,
			"view_param_owned_len",
			"len 8",
			{ raw: true },
		);

		batch.test(
			"slice result arg passes through as a pair",
			`
import System

func view_len = (view string text, out int) {
	return text.length
}

pub func main = (Init init) {
	const string a = "one\\ntwo\\n"
	if a.length == 8 {
		Console.write("len \\{view_len(a.slice(0, 3))}")
	}
}
`,
			"view_param_slice_len",
			"len 3",
			{ raw: true },
		);

		batch.test(
			"view param from a class-field read in a loop (aarch64 SIGSEGV regression)",
			`
import System

func hash_it = (view string text, out int) {
	var h = 5
	var i = 0
	while i < text.length {
		h = h * 31 + (text.at(i) as int)
		i += 1
	}
	return h
}

pub mv struct Item {
	mv text = ""
}

pub func main = (Init init) {
	var List<Item> xs = List<Item>()
	var i0 = Item()
	i0.text = "one"
	xs.push(mv i0)
	var total = 0
	var i = 0
	while i < xs.length {
		total += hash_it(xs.at(i).text)
		i += 1
	}
	Console.write("h \\{hash_it("one")} \\{total}")
}
`,
			"view_param_field_loop",
			"h ",
			{ raw: true },
		);

		batch.test(
			"view param forwarding to another view param",
			`
import System

func inner = (view string text, out int) {
	return text.length
}

func outer = (view string text, out int) {
	return inner(text) + 100
}

pub func main = (Init init) {
	const string a = "hello"
	Console.write("r \\{outer(a)}")
}
`,
			"view_param_forward",
			"r 105",
			{ raw: true },
		);

		batch.test(
			"view args shift later args' register slots",
			`
import System

func pick = (int a, view string text, int b, out int) {
	return a * 1000 + text.length * 10 + b
}

pub func main = (Init init) {
	const string s = "abcd"
	Console.write("p \\{pick(7, s, 9)}")
}
`,
			"view_param_shift",
			"p 7049",
			{ raw: true },
		);

		batch.test(
			"view pair at the register-arg boundary (8 slots)",
			`
import System

func far = (int a, int b, int c, int d, int e, int f, view string t, int g, out int) {
	return a + b + c + d + e + f + t.length + g
}

pub func main = (Init init) {
	const string s = "abcd"
	Console.write("far \\{far(1, 2, 3, 4, 5, 6, s, 7)}")
}
`,
			"view_param_register_boundary",
			"far 32",
			{ raw: true },
		);

		batch.test(
			"view pair fully past the register args (overflow area)",
			`
import System

func far = (int a, int b, int c, int d, int e, int f, int g, view string t, int h, out int) {
	return a + b + c + d + e + f + g + t.length + h
}

pub func main = (Init init) {
	const string s = "abcd"
	Console.write("far \\{far(1, 2, 3, 4, 5, 6, 7, s, 8)}")
}
`,
			"view_param_overflow",
			"far 40",
			{ raw: true },
		);

		batch.test(
			"== on two view params compares len + bytes",
			`
import System

func same = (view string x, view string y, out bool) {
	return x == y
}

pub func main = (Init init) {
	const string a = "one\\ntwo\\nthree"
	if a.length == 13 {
		if same(a.slice(0, 3), a.slice(0, 3)) {
			Console.write("eq")
		}
		if same(a.slice(0, 3), a.slice(4, 7)) {
			Console.write("BAD")
		} else {
			Console.write("ne")
		}
	}
}
`,
			"view_param_eq",
			"eqne",
			{ raw: true },
		);

		batch.test(
			"view vs literal comparison is bounded (no NUL reliance)",
			`
import System

pub func main = (Init init) {
	const string a = "oneXXtwo"
	if a.length == 8 {
		const view string v = a.slice(0, 3)
		if v == "one" {
			Console.write("hit")
		}
		if v == "oneX" {
			Console.write("BAD")
		}
	}
}
`,
			"view_eq_literal",
			"hit",
			{ raw: true },
		);

		batch.test(
			"view string return of an owned string expr (strlen wrap)",
			`
import System

pub mv struct Item {
	mv text = ""
}

func text_at = (List<Item> xs, int i, out view string) {
	if i >= 0 && i < xs.length {
		return xs.at(i).text
	}
	return ""
}

pub func main = (Init init) {
	var List<Item> xs = List<Item>()
	var i0 = Item()
	i0.text = "hello"
	xs.push(mv i0)
	if xs.length == 1 {
		Console.write("r \\{text_at(xs, 0)}")
	}
}
`,
			"view_return_owned",
			"r hello",
			{ raw: true },
		);

		batch.test(
			"view return consumed by a view local",
			`
import System

pub mv struct Item {
	mv text = "hello world"
}

func text_at = (List<Item> xs, int i, out view string) {
	if i >= 0 && i < xs.length {
		return xs.at(i).text
	}
	return ""
}

pub func main = (Init init) {
	var List<Item> xs = List<Item>()
	var i0 = Item()
	xs.push(mv i0)
	const view string v = text_at(xs, 0)
	Console.write("l\\{v.length} \\{v.to_string()}")
}
`,
			"view_return_local",
			"l11 hello world",
			{ raw: true },
		);

		batch.test(
			"materializing a view into an owned string copies exactly len bytes",
			`
import System

pub func main = (Init init) {
	const string a = "one\\ntwo\\nthree\\nfour\\n"
	if a.length == 19 {
		const view string v = a.slice(4, 7)
		const string s = v
		Console.write("owned \\{s} len \\{s.length}")
	}
}
`,
			"view_materialize_decl",
			"owned two len 3",
			{ raw: true },
		);

		batch.test(
			"interpolating a view materializes a bounded copy",
			`
import System

pub func main = (Init init) {
	const string a = "oneXXtwoXXthree"
	if a.length == 15 {
		const view string v = a.slice(0, 3)
		Console.write("[\\{v}]")
	}
}
`,
			"view_interpolate",
			"[one]",
			{ raw: true },
		);

		batch.test(
			"method with a view param",
			`
import System

pub mv struct Scanner {
	var seed = 0

	pub func fold = (self, view string text, out int) {
		var h = self.seed
		var i = 0
		while i < text.length {
			h = h * 31 + (text.at(i) as int)
			i += 1
		}
		return h
	}
}

pub func main = (Init init) {
	const Scanner s = Scanner()
	const string a = "abc"
	Console.write("m \\{s.fold(a)}")
}
`,
			"view_param_method",
			"m ",
			{ raw: true },
		);
	});

	// The checker must annotate view params on both call shapes (free functions
	// and method calls) — exercised by the runtime tests above. This check-only
	// test pins the borrow rule: an owned string may be lent to a view param,
	// and the call still typechecks.
	describe("view param checking", () => {
		test("owned→view param calls typecheck", () => {
			const parsed = parse(
				`
import System

func take = (view string text, out int) {
	return text.length
}

pub func main = (Init init) {
	const string a = "hello"
	Console.write("\\{take(a)}")
}
`,
				lib,
			);
			expect(parsed.errors).toEqual([]);
		});
	});

	describe("view_for_of", () => {
		// `for x of v` over a `view T`: an index loop over the view's `.length` /
		// `.at` (check_for_loop_node), for named views, inline slices and `view`
		// params.
		describe("for ... of over a view", () => {
			batch.test(
				"iterates the view's elements",
				`import System
mv struct Rec {
	mv string name
}
func total = (view int v, out int) {
	var n = 0
	for x of v {
		n = n + x
	}
	return n
}
pub func main = () {
	const g = [1, 2, 3, 4]
	view v = g.slice(1, 3)
	var n = 0
	for x of v {
		n = n + x
	}
	for x of g.slice(2, 4) {
		n = n + x
	}
	for x of g.slice(0, 0) {
		n = n + 100
	}
	const w = ["a", "b", "c"]
	const r = [Rec("x"), Rec("y")]
	view vr = r.slice(0, 2)
	var o = ""
	for s of w.slice(1, 3) {
		o = o + s
	}
	for q of vr {
		o = o + q.name
	}
	const t = "hello"
	view h = t.slice(1, 4)
	for c of h {
		o = o + "\\{c}"
	}
	const nested = [[1, 2], [3], [4, 5, 6]]
	var m = 0
	for row of nested.slice(1, 3) {
		m = m + row.length
		for x of row {
			m = m + x
		}
	}
	Console.write_line("\\{n} \\{total(g.slice(1, 4))} " + o + " \\{m}")
}
`,
				"view_for_of",
				"12 9 bcxyell 22",
				{ raw: true, js: true },
			);

			batch.test(
				"a string array's view holds strings",
				`import System
pub func main = () {
	const w = ["ab", "cd", "ef"]
	view vw = w.slice(1, 3)
	Console.write_line(vw.at(1) + "\\{vw.length}")
}
`,
				"view_string_array",
				"ef2",
				{ raw: true, js: true },
			);

			test("ref iteration over a view is rejected", () => {
				const parsed = parse_with_imports(`const g = [1, 2, 3]
view v = g.slice(0, 2)
for ref x of v {
}`);
				expect(parsed.errors.map((e) => e.message)).toContain(
					"'ref' iteration is not supported for a view — views are read-only",
				);
			});
		});
	});

	describe("view_owned_transfers", () => {
		const core = path.resolve(import.meta.dirname, "../core");

		// A `view string` stored into an owned `string` slot materializes a
		// length-bounded owned copy (value semantics) — never an alias of the
		// source buffer, on either backend. Covers bare-variable, call-result,
		// declaration, and `mv` return shapes; assertions use length-aware `==`
		// (Console.write is NUL-terminated and would over-read a mid-buffer view).
		batch.test(
			"view to owned transfers materialize",
			`
pub func moveme = (out string) {
	var string h = "ab" + "cd"
	if h.length >= 1 {
		view v = h.slice(0, 1)
		return mv v
	}
	return ""
}

var string doc = "hello world"
view v = doc.slice(0, 5)
var string s = "........"
s = v
if s == "hello" {
	Console.write("A")
} else {
	Console.write("a")
}
if s.length == 5 {
	Console.write("B")
} else {
	Console.write("b")
}
var string t = v
if t == "hello" {
	Console.write("C")
} else {
	Console.write("c")
}
var string u = "........"
u = doc.slice(6, 11)
if u == "world" {
	Console.write("D")
} else {
	Console.write("d")
}
if moveme() == "a" {
	Console.write("E")
} else {
	Console.write("e")
}
var string w = "........"
w = mv v
if w == "hello" {
	Console.write("F")
} else {
	Console.write("f")
}
`,
			"view_owned_transfers",
			"ABCDEF",
		);

		// A plain call with `view` parameters whose declared result is an owned
		// `string` does not propagate the arguments' borrows: the result owns its
		// storage (a `to_string` materialization), so returning it is sound.
		batch.test(
			"owned result of view-param call is not tainted",
			`
pub func snip = (view string text, int start, int end, out string) {
	if start < 0 || start > text.length || end < start || end > text.length {
		return ""
	}
	const string r = text.slice(start, end).to_string()
	return r
}
pub func wrap = (string text, int start, int end, out string) {
	return snip(text, start, end)
}

var string doc = "hello world"
Console.write(wrap(doc, 0, 5))
`,
			"view_call_owned_result",
			"hello",
		);

		describe("view taint soundness", () => {
			test("struct result with view fields is still tainted", () => {
				const input = `
import System
pub struct VLine {
	var view string text
}
pub func make = (string doc, out VLine) {
	view v = doc.slice(0, 1)
	return VLine(v)
}
pub func main = (Init init) {
	Console.write("ok")
}
`;
				const parsed = parse(input, get_library(core));
				expect(parsed.errors.length).toBeGreaterThanOrEqual(1);
				expect(parsed.errors.some((e) => e.message.includes("borrow from this scope"))).toBe(true);
			});
		});
	});

	describe("view_string_methods", () => {
		// Method calls on a `view string` receiver. The view and the owned string
		// share the same 16-byte (ptr, len) ABI, so the callee's by-value `self`
		// aliases the view's pair — no materialization. The C backend wraps the
		// receiver in a statement-expression (nomen_view → nomen_string); aarch64
		// passes the pair straight through. Sound because by-value self params are
		// caller-owned: no string method frees self.

		describe("string methods on view string receivers (runtime, both backends)", () => {
			batch.test(
				"char_code_at_or through a view param",
				`
import System

func first_or_neg1 = (view string text, out int) {
	return text.char_code_at_or(0, -1)
}

pub func main = (Init init) {
	const string a = "hello"
	Console.write("\\{first_or_neg1(a)} \\{first_or_neg1(a.slice(1, 3))}")
}
`,
				"view_recv_char_code_at_or",
				"104 101",
				{ raw: true },
			);

			batch.test(
				"query methods through a view local",
				`
import System

pub func main = (Init init) {
	const string a = "hello world"
	const view string v = a.slice(6, 11)
	var bool c = v.contains("wor")
	var int i = v.index_of("r")
	var bool s = v.starts_with("wor")
	var bool e = v.ends_with("rld")
	Console.write("\\{c} \\{i} \\{s} \\{e}")
}
`,
				"view_recv_query_methods",
				"true 2 true true",
				{ raw: true },
			);

			batch.test(
				"transforming methods through a view receiver",
				`
import System

pub func main = (Init init) {
	const string a = "  MiXeD  "
	const view string v = a.slice(0, a.length)
	Console.write("[" + v.trim() + "] [" + v.to_lowercase() + "] [" + v.to_uppercase() + "]")
}
`,
				"view_recv_transform_methods",
				"[MiXeD] [  mixed  ] [  MIXED  ]",
				{ raw: true },
			);
		});
	});

	describe("view_struct_list", () => {
		const lib = get_library(path.resolve(import.meta.dirname, "../core"));

		// A struct with a `view string` field is a scope-local bundle: it cannot be
		// stored into a generic container (a push/set is a call boundary, and the
		// container outlives the borrow source). These encode the rejection; the
		// zero-copy record pattern over a long-lived buffer is expressed with
		// (start, length) integers + re-slicing instead.

		function errors(src: string) {
			return parse(src, lib).errors.map((e) => `${e.message}`);
		}

		test("pushing a view-carrying struct into a List is rejected", () => {
			const input = `
import System

pub struct VLine {
	var view string text
	var start = 0
}

pub mv struct Doc {
	mv text = ""
	pub func lines = (ref self, out List<VLine>) {
		var List<VLine> result = List<VLine>()
		view txt = self.text.slice(0, self.text.length)
		if txt.length >= 2 {
			view first = txt.slice(0, 2)
			var l = VLine(first)
			l.start = 0
			result.push(mv l)
		}
		return result
	}
}

var d = Doc()
`;
			expect(errors(input).some((m) => m.includes("scope-local"))).toBe(true);
		});

		// The sanctioned zero-copy record pattern: store (start, length) integers
		// over a long-lived buffer and re-slice on use. Under the boundary rules the
		// records provably cannot outlive the source, so this needs no runtime
		// identity check — the scope is the guarantee.
		batch.test(
			"many records over one buffer via (start, length) pairs",
			`
pub struct Span {
	var int start
	var int length
}

pub mv struct Doc {
	mv text = ""
	pub func words = (ref self, out List<Span>) {
		var List<Span> result = List<Span>()
		var int i = 0
		var int start = -1
		while i < self.text.length; i += 1 {
			switch {
				case self.text.at(i) == ' ' {
					if start >= 0 {
						result.push(Span(start, i - start))
						start = -1
					}
				}
				case start < 0 {
					start = i
				}
			}
		}
		if start >= 0 {
			result.push(Span(start, self.text.length - start))
		}
		return result
	}
	pub func slice_of = (ref self, Span s, out view string) {
		var int start = s.start
		var int end = s.start + s.length
		if start >= 0 && start <= self.text.length && end >= start && end <= self.text.length {
			return self.text.slice(start, end)
		}
		panic("span out of range")
	}
}

var d = Doc()
d.text = "aa bb cc"
const spans = d.words()
Console.write("\\{spans.length} ")
var int i = 0
while i < spans.length {
	Console.write(d.slice_of(spans.at(i)).to_string())
	i += 1
}
`,
			"view_span_records",
			"3 aabbcc",
		);

		// A guarded slice straight off a `self` field — no length local: bounds
		// must propagate through the `self.` field path.
		batch.test(
			"guarded slice of self field verifies",
			`
pub mv struct Doc {
	mv text = ""
	pub func first_two = (ref self, out string) {
		if self.text.length >= 2 {
			view first = self.text.slice(0, 2)
			return first.to_string()
		}
		return ""
	}
}

var d = Doc()
d.text = "hi\\n"
Console.write(d.first_two())
`,
			"view_guarded_self_field_slice",
			"hi",
		);
	});

	describe("view_struct_param", () => {
		const opts = { audit: true, js: true };

		// A `view T` parameter is a borrowed SLICE of T elements (a (ptr, len) pair),
		// whatever T is — a struct element type included.
		describe("view parameters of struct elements", () => {
			batch.test(
				"slices of value and mv structs",
				`import System
struct P {
	var int n
}
mv struct Holder {
	mv string s
}
func total = (view P ps, out int) {
	var t = 0
	for p of ps {
		t = t + p.n
	}
	return t + ps.length
}
func first = (view Holder hs, out int) {
	return hs.length
}
pub func main = () {
	const arr = [P(1), P(2), P(3)]
	const hs = [Holder("a" + "1"), Holder("b" + "2")]
	Console.write_line("\\{total(arr.slice(0, 2))} \\{first(hs.slice(1, 2))}")
}
`,
				"view_struct_param_slices",
				"5 1",
				{ raw: true, ...opts },
			);

			test("a view is not a single struct", () => {
				const parsed = parse_with_imports(`struct P {
	var int n
}
func get = (view P ps, out int) {
	return ps.n
}
const p = P(1)
const t = get(p)`);
				expect(parsed.errors.map((e) => e.message)).toEqual([
					"'ps' is a view of P elements, not a P --> read an element first ('ps.at(i).n'), or take a plain 'P' parameter",
					"Type mismatch in param: P (expected view P) --> a 'view P' is a slice of P elements: pass a slice ('xs.slice(a, b)'), or take a plain 'P' to borrow one P",
				]);
			});

			test("a view of string elements is not a view string", () => {
				const parsed = parse_with_imports(`func f = (view string v, out int) {
	return v.length
}
const words = ["a", "bb", "ccc"]
const n = f(words.slice(0, 2))`);
				expect(parsed.errors.map((e) => e.message)).toEqual([
					"Type mismatch in param: a view of string elements (expected a view of a string's chars)",
				]);
			});
		});
	});
});

describe("view_slice", () => {
	const batch = output_batch("view_slice");

	const lib = get_library(path.resolve(import.meta.dirname, "../core"));

	// `view string` — a non-mv (ptr, len) slice returned by string.slice().
	// It borrows from its source: it may not outlive the source's scope and is
	// invalidated when the source is reassigned. These runtime tests run on both
	// backends (C and aarch64).

	describe("view string slice (runtime, both backends)", () => {
		batch.test(
			"slice length",
			`
var string s = "hello world"
var view string v = s.slice(0, 5)
Console.write("\\{v.length}")
`,
			"view_slice_length",
			"5",
		);

		batch.test(
			"slice to_string materializes an owned copy",
			`
var string s = "hello world"
if s.length == 11 {
	var view string v = s.slice(6, 11)
	Console.write(v.to_string())
}`,
			"view_slice_to_string",
			"world",
		);

		batch.test(
			"slice at reads a char",
			`
var string s = "hello"
if s.length == 5 {
	var view string v = s.slice(0, 5)
	Console.write(v.at(1).to_string())
}`,
			"view_slice_at",
			"e",
		);
	});

	// Check-only tests for the borrow semantics (backend-independent): a view may
	// not be returned, may not escape to an outer scope, and is invalidated when
	// its source is reassigned.
	function errors(src: string) {
		return parse(src, lib).errors.map((e) => `${e.message}`);
	}

	describe("view string borrow semantics", () => {
		test("slice + length typecheck", () => {
			expect(
				errors(`
import System
pub func main = () {
	var string s = "hello"
	if s.length == 5 {
		var view string v = s.slice(0, 3)
		Console.write("\\{v.length}")
	}
}`),
			).toEqual([]);
		});

		test("returning a view is rejected", () => {
			expect(
				errors(`
import System
func bad = (string s: s.length >= 3, out view string) {
	return s.slice(0, 3)
}
pub func main = () { Console.write("x") }`).some((m) => m.includes("borrowed reference")),
			).toBe(true);
		});

		test("escaping a view to an outer scope is rejected", () => {
			expect(
				errors(`
import System
pub func main = (int n) {
	var view string outer
	var string s = "hello"
	if n > 0 {
		outer = s.slice(0, 3)
	}
	Console.write("\\{outer.length}")
}`).length,
			).toBeGreaterThan(0);
		});

		test("using a view after reassigning its source is rejected", () => {
			expect(
				errors(`
import System
pub func main = () {
	var string s = "hello"
	if s.length == 5 {
		var view string v = s.slice(0, 3)
		s = "world"
		Console.write("\\{v.length}")
	}
}`).some((m) => m.includes("invalidat")),
			).toBe(true);
		});

		test("var string length tracks literal reassignment", () => {
			// Reassigning to a shorter literal updates the known length.
			expect(
				errors(`
import System
pub func main = () {
	var string s = "hello"
	s = "hi"
	var view string v = s.slice(0, 2)
	Console.write("\\{v.length}")
}`).length,
			).toEqual(0);
		});

		test("var string length rejects slice beyond new length after reassignment", () => {
			// After reassigning to "hi" (length 2), slicing to 5 should fail.
			expect(
				errors(`
import System
pub func main = () {
	var string s = "hello"
	s = "hi"
	var view string v = s.slice(0, 5)
	Console.write("\\{v.length}")
}`).length,
			).toBeGreaterThan(0);
		});

		test("var string length is unknown after compound assignment", () => {
			// s += y makes the length unknowable at compile time.
			expect(
				errors(`
import System
pub func main = (string y) {
	var string s = "hello"
	s += y
	var view string v = s.slice(0, 2)
	Console.write("\\{v.length}")
}`).some((m) => m.includes("cannot be verified")),
			).toBe(true);
		});
	});
});

describe("view_slice_array", () => {
	const batch = output_batch("view_slice_array");

	const lib = get_library(path.resolve(import.meta.dirname, "../core"));

	// `view T` slicing — a non-mv (ptr, len) borrow of a container's [start,
	// end) range. Array<T>.slice and Buffer<T>.slice are #arch primitives in core;
	// List<T>.slice and user containers delegate to their backing Buffer's slice in
	// pure Nomen. Runs on both backends (C and aarch64).

	describe("array/list slice (runtime, both backends)", () => {
		batch.test(
			"int array slice length + at",
			`
			var int[] arr = [10, 20, 30, 40, 50]
			var view int v = arr.slice(1, 4)
			Console.write("\\{v.length}")
			Console.write("\\{v.at(0)}")
			Console.write("\\{v.at(2)}")`,
			"array_slice_int",
			"32040",
		);

		batch.test(
			"char array slice",
			`
			var char[] arr = ['a', 'b', 'c', 'd']
			var view char v = arr.slice(0, 3)
			Console.write(v.at(0).to_string())
			Console.write(v.at(2).to_string())`,
			"array_slice_char",
			"ac",
		);

		batch.test(
			"List slice delegates to items.slice",
			`
			var List<int> nums = List<int>()
			nums.push(1)
			nums.push(2)
			nums.push(3)
			nums.push(4)
			var view int v = nums.slice(1, 3)
			Console.write("\\{v.length}")
			Console.write("\\{v.at(0)}")
			Console.write("\\{v.at(1)}")`,
			"list_slice",
			"223",
		);

		batch.test(
			"user container slice via Buffer delegation",
			`
			// A user-defined container owns a Buffer and delegates slice to it in
			// pure Nomen (no #arch). Its slice returns a view over its elements,
			// fully borrow-checked. (alloc_int records cap so the literal-index
			// stores verify; push/grow flow-bounds are a separate concern.)
			pub mv struct Store: Viewable {
				mv Buffer<int> items = Buffer<int>()
				pub func fill = (ref self) {
					self.items.alloc_int(4)
					self.items.store_int(0, 5)
					self.items.store_int(1, 6)
					self.items.store_int(2, 7)
					self.items.store_int(3, 8)
				}
				pub func slice = (self, int start: start >= 0, int end: end >= start && end <= self.items.cap, out view int) {
					return self.items.slice(start, end)
				}
			}
			var Store p = Store()
			p.fill()
			if 3 <= p.items.cap {
				var view int v = p.slice(1, 3)
				Console.write("\\{v.length}")
				Console.write("\\{v.at(0)}")
				Console.write("\\{v.at(1)}")
			}`,
			"user_slice",
			"267",
		);
	});

	// Check-only tests for borrow semantics on non-string views.
	function errors(src: string) {
		return parse(src, lib, undefined, { allow_internal: true }).errors.map((e) => `${e.message}`);
	}

	describe("view T borrow semantics", () => {
		test("int-array slice + length + at typecheck", () => {
			expect(
				errors(`
			import System
			pub func main = () {
				var int[] arr = [1, 2, 3]
				var view int v = arr.slice(0, 2)
				Console.write("\\{v.length}")
				Console.write("\\{v.at(0)}")
			}`),
			).toEqual([]);
		});

		test("returning an array view is rejected", () => {
			expect(
				errors(`
			import System
			func bad = (int[] a: a.length >= 2, out view int) {
				return a.slice(0, 2)
			}
			pub func main = () { Console.write("x") }`).some((m) => m.includes("borrowed reference")),
			).toBe(true);
		});

		test("using an array view after reassigning its source is rejected", () => {
			expect(
				errors(`
			import System
			pub func main = () {
				var int[] arr = [1, 2, 3]
				if arr.length == 3 {
					var view int v = arr.slice(0, 2)
					arr = [9, 9, 9]
					Console.write("\\{v.length}")
				}
			}`).some((m) => m.includes("invalidat")),
			).toBe(true);
		});
	});
});

describe("view_to_owned_string", () => {
	const batch = output_batch("view_to_owned_string");

	const ERR =
		"cannot pass a 'view string' to string parameter 's' — call .to_string() to materialize an owned copy";

	// A `view string` (a (ptr, len) borrow) cannot cross into an owned `string`
	// parameter: the callee expects a heap-owned pair it may free or return. The
	// backends used to diverge (aarch64 silently aliased the borrow; C failed to
	// compile — `passing 'nomen_view' to parameter of incompatible type
	// 'nomen_string'`). The checker now rejects the call and points at
	// `.to_string()`, the explicit materialization used at the other boundaries
	// (assignment / declaration / return).

	function errors(source: string) {
		return parse_with_imports(source).errors.map((e) => e.message);
	}

	describe("view string -> owned string parameter", () => {
		test("named view local is rejected", () => {
			const input = `
func use_owned = (string s, out string) {
	return s
}
func test = () {
	var string text = "alpha bravo"
	const view string v = text.slice(0, 5)
	Console.write_line(use_owned(v))
}
test()
`;
			expect(errors(input)).toEqual([ERR]);
		});

		test("inline slice expression is rejected", () => {
			const input = `
func use_owned = (string s, out string) {
	return s
}
func test = () {
	var string text = "alpha bravo"
	Console.write_line(use_owned(text.slice(0, 5)))
}
test()
`;
			expect(errors(input)).toEqual([ERR]);
		});

		test("method parameter is rejected", () => {
			const input = `
mv struct Echo {
	func echo = (self, string s, out string) {
		return s
	}
}
func test = () {
	var string text = "alpha bravo"
	const view string v = text.slice(0, 5)
	const e = Echo()
	Console.write_line(e.echo(v))
}
test()
`;
			expect(errors(input)).toEqual([ERR]);
		});

		test("constructor field argument is rejected", () => {
			const input = `
mv struct Holder {
	mv string text
}
func test = () {
	var string text = "alpha bravo"
	const view string v = text.slice(0, 5)
	const h = Holder(v)
	Console.write_line(h.text)
}
test()
`;
			expect(errors(input)).toEqual([
				"cannot pass a 'view string' to string parameter 'text' — call .to_string() to materialize an owned copy",
			]);
		});

		batch.test(
			"materialized view runs on both backends",
			`
func use_owned = (string s, out string) {
	return s
}
func test = () {
	var string text = "alpha bravo"
	const view string v = text.slice(0, 5)
	Console.write_line(use_owned(v.to_string()))
	Console.write_line(use_owned(text.slice(6, 11).to_string()))
}
test()
`,
			"view_to_owned_materialized",
			"alpha\nbravo",
		);

		batch.test(
			"owned string -> view string parameter stays the implicit borrow",
			`
func show_view = (view string v, out string) {
	return v.to_string()
}
func test = () {
	var string text = "alpha bravo"
	Console.write_line(show_view(text))
	Console.write_line(show_view(text.slice(6, 11)))
}
test()
`,
			"view_to_owned_reverse_ok",
			"alpha bravo\nbravo",
		);
	});
});
