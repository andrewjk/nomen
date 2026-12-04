import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

const lib = get_library(path.resolve(import.meta.dirname, "../core"));

// `view string` across FUNCTION BOUNDARIES, on both backends. A view param
// is a (ptr, len) pair: an owned string argument is wrapped with its strlen
// (implicit owned→view borrow — the caller keeps ownership), a view argument
// (a slice result, a view local/param) passes through unchanged. Inside the
// callee, `.length` is the pair's len (no strlen), `.at` indexes the ptr,
// and materializing (`to_string` / `const string s = v`) copies exactly len
// bytes. View comparisons are len + memcmp (a view is not NUL-terminated).

describe("view string params and returns (runtime, both backends)", () => {
	test("owned string arg gets strlen-wrapped into the pair", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("slice result arg passes through as a pair", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("view param from a class-field read in a loop (aarch64 SIGSEGV regression)", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("view param forwarding to another view param", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("view args shift later args' register slots", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("view pair at the register-arg boundary (8 slots)", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("view pair fully past the register args (overflow area)", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("== on two view params compares len + bytes", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("view vs literal comparison is bounded (no NUL reliance)", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("view string return of an owned string expr (strlen wrap)", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("view return consumed by a view local", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("materializing a view into an owned string copies exactly len bytes", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("interpolating a view materializes a bounded copy", async () => {
		await build_and_check_output(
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
			true,
		);
	});

	test("method with a view param", async () => {
		await build_and_check_output(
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
			true,
		);
	});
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
		test("iterates the view's elements", async () => {
			const input = `import System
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
`;
			await build_and_check_output(input, "view_for_of", "12 9 bcxyell 22", true, {
				audit: true,
				js: true,
			});
		});

		test("a string array's view holds strings", async () => {
			const input = `import System
pub func main = () {
	const w = ["ab", "cd", "ef"]
	view vw = w.slice(1, 3)
	Console.write_line(vw.at(1) + "\\{vw.length}")
}
`;
			await build_and_check_output(input, "view_string_array", "ef2", true, {
				audit: true,
				js: true,
			});
		});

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
	test("view to owned transfers materialize", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "view_owned_transfers", "ABCDEF");
	});

	// A plain call with `view` parameters whose declared result is an owned
	// `string` does not propagate the arguments' borrows: the result owns its
	// storage (a `to_string` materialization), so returning it is sound.
	test("owned result of view-param call is not tainted", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "view_call_owned_result", "hello");
	});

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
		test("char_code_at_or through a view param", async () => {
			await build_and_check_output(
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
				true,
			);
		});

		test("query methods through a view local", async () => {
			await build_and_check_output(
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
				true,
			);
		});

		test("transforming methods through a view receiver", async () => {
			await build_and_check_output(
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
				true,
			);
		});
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
	test("many records over one buffer via (start, length) pairs", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "view_span_records", "3 aabbcc");
	});

	// A guarded slice straight off a `self` field — no length local: bounds
	// must propagate through the `self.` field path.
	test("guarded slice of self field verifies", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "view_guarded_self_field_slice", "hi");
	});
});

describe("view_struct_param", () => {
	const opts = { audit: true, js: true };

	// A `view T` parameter is a borrowed SLICE of T elements (a (ptr, len) pair),
	// whatever T is — a struct element type included.
	describe("view parameters of struct elements", () => {
		test("slices of value and mv structs", async () => {
			const input = `import System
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
`;
			await build_and_check_output(input, "view_struct_param_slices", "5 1", true, opts);
		});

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
