import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { get_library } from "../src/lib.ts";
import type FunctionNode from "../src/nodes/FunctionNode.ts";
import type RootNode from "../src/nodes/RootNode.ts";
import type StructNode from "../src/nodes/StructNode.ts";
import parse from "../src/parse.ts";
import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";
import parse_program, { parse_raw } from "./parse_with_imports.ts";

const batch = output_batch("string_stdlib");

describe("string stdlib query methods", () => {
	batch.test(
		"index_of and index_of_from",
		`
var int a = "hello".index_of("l")
var int b = "hello".index_of("z")
var int c = "hello".index_of("")
var int d = "hello".index_of_from("l", 3)
var int e = "hello".index_of_from("l", 4)
var int f = "hello".index_of_from("h", -2)
var int g = "hello".index_of_from("", 9)
var int h = "hello".index_of_from("hello", 1)
Console.write("\\{a} \\{b} \\{c} \\{d}\\n")
Console.write("\\{e} \\{f} \\{g} \\{h}\\n")
`,
		"string_index_of",
		"2 -1 0 3\n-1 0 5 -1\n",
	);

	test("last_index_of and last_index_of_from", async () => {
		const input = `import System

pub func main = () {
	const s = "a/b/c/d"
	const path = "dir/sub/file.txt"
	Console.write_line("\\{s.last_index_of("/")} \\{s.last_index_of("x")} \\{s.last_index_of("")} \\{s.last_index_of("a/b/c/d")} \\{s.last_index_of("a/b/c/d/")}")
	Console.write_line("\\{s.last_index_of_from("/", 4)} \\{s.last_index_of_from("/", 3)} \\{s.last_index_of_from("/", 0)} \\{s.last_index_of_from("a", -5)} \\{s.last_index_of_from("d", 99)}")
	Console.write_line("\\{"aaa".last_index_of("aa")} \\{path.substring(path.last_index_of("/") + 1, path.length)}")
}
`;
		await build_and_check_output(
			input,
			"string_last_index_of",
			"5 -1 7 0 -1\n3 3 -1 0 6\n1 file.txt\n",
			true,
			{ audit: true, js: true },
		);
	});

	test("split", async () => {
		const input = `import System

pub func show = (List<string> parts, out string) {
	var sb = StringBuilder()
	sb.append("\\{parts.length}:")
	for p of parts {
		sb.append("[\\{p}]")
	}
	return sb.to_string()
}

pub func main = () {
	Console.write_line(show("a,b,,c".split(",")))
	Console.write_line(show("".split(",")))
	Console.write_line(show("a,".split(",")))
	Console.write_line(show("one::two::three".split("::")))
	Console.write_line(show("abc".split("")))
	const kv = "k=v".split("=")
	Console.write_line("\\{kv.at_or(0, "")} -> \\{kv.at_or(1, "")}")
	for word of "the quick fox".split(" ") {
		Console.write_line(word)
	}
}
`;
		await build_and_check_output(
			input,
			"string_split",
			"4:[a][b][][c]\n1:[]\n2:[a][]\n3:[one][two][three]\n1:[abc]\nk -> v\nthe\nquick\nfox\n",
			true,
			{ audit: true, js: true },
		);
	});

	test("repeat", async () => {
		const input = `import System

func bar = (int n, out string) {
	return "=".repeat(n)
}

pub func main = () {
	Console.write_line("[\\{"ab".repeat(3)}]")
	Console.write_line("[\\{"ab".repeat(0)}]")
	Console.write_line("[\\{"".repeat(4)}]")
	Console.write_line("[\\{"x".repeat(-2)}]")
	Console.write_line("[\\{bar(5)}]")
	const word = "na"
	Console.write_line(word.repeat(4) + " batman")
}
`;
		await build_and_check_output(
			input,
			"string_repeat",
			"[ababab]\n[]\n[]\n[]\n[=====]\nnananana batman\n",
			true,
			{ audit: true, js: true },
		);
	});

	batch.test(
		"contains, starts_with, ends_with",
		`
var bool a = "hello".contains("ell")
var bool b = "hello".contains("z")
var bool c = "".contains("")
var bool d = "hello".starts_with("he")
var bool e = "hello".starts_with("hello")
var bool f = "hello".starts_with("hellox")
var bool g = "hello".ends_with("lo")
var bool h = "hello".ends_with("hello")
var bool i = "hello".ends_with("xhello")
var bool j = "".starts_with("")
Console.write("\\{a} \\{b} \\{c} \\{d} \\{e}\\n")
Console.write("\\{f} \\{g} \\{h} \\{i} \\{j}\\n")
`,
		"string_prefix_suffix",
		"true false true true true\nfalse true true false true\n",
	);

	test("char_code_at is bounds-constrained", async () => {
		// `char_code_at` carries `at`'s constraint: out-of-bounds reads are
		// unrepresentable (literal indexes are compile errors; dynamic ones
		// must be proven by flow facts). In-bounds reads return the byte.
		const input = `
var int a = "Abc".char_code_at(0)
var int b = "Abc".char_code_at(2)
var int e = "Abc".char_code_at(1)
Console.write("\\{a} \\{b} \\{e}\\n")
`;
		await build_and_check_output(input, "string_char_code_at", "65 99 98\n");
	});

	batch.test(
		"char_code_at_or falls back, char_code_at_or_panic reads",
		`
var int a = "Abc".char_code_at_or(0, -1)
var int b = "Abc".char_code_at_or(3, -1)
var int c = "Abc".char_code_at_or(-2, -1)
var int d = "Abc".char_code_at_or_panic(1)
Console.write("\\{a} \\{b} \\{c} \\{d}\\n")
`,
		"string_char_code_at_or",
		"65 -1 -1 98\n",
	);

	batch.test(
		"substring clamps its bounds",
		`
Console.write("[" + "hello".substring(1, 3) + "]\\n")
Console.write("[" + "hello".substring(0, 99) + "]\\n")
Console.write("[" + "hello".substring(99, 100) + "]\\n")
Console.write("[" + "hello".substring(-5, 2) + "]\\n")
Console.write("[" + "hello".substring(3, 1) + "]\\n")
Console.write("[" + "hello".substring(2, 2) + "]\\n")
`,
		"string_substring",
		"[el]\n[hello]\n[]\n[he]\n[]\n[]\n",
	);

	batch.test(
		"trim, trim_start, trim_end",
		`
Console.write("[" + "  hi  ".trim() + "]\\n")
Console.write("[" + "\\t\\n hi \\n\\t".trim() + "]\\n")
Console.write("[" + "   ".trim() + "]\\n")
Console.write("[" + "hi".trim() + "]\\n")
Console.write("[" + "  hi".trim_start() + "]\\n")
Console.write("[" + "hi  ".trim_end() + "]\\n")
Console.write("[" + "  hi  ".trim_start() + "]\\n")
Console.write("[" + "  hi  ".trim_end() + "]\\n")
`,
		"string_trim",
		"[hi]\n[hi]\n[]\n[hi]\n[hi]\n[hi]\n[hi  ]\n[  hi]\n",
	);

	batch.test(
		"to_lowercase and to_uppercase are ASCII-only",
		`
Console.write("MiXeD 123!".to_lowercase() + "\\n")
Console.write("MiXeD 123!".to_uppercase() + "\\n")
Console.write("caf\\xC3\\xA9".to_uppercase() + "\\n")
Console.write("caf\\xC3\\xA9".to_lowercase() + "\\n")
`,
		"string_case_map",
		"mixed 123!\nMIXED 123!\nCAFé\ncafé\n",
	);
});

describe("string_array_for_of", () => {
	// Fixed-array (`string[]`) params: `for w of words` on aarch64 loaded only the
	// element's ptr half — the loop index leaked into the len half, so an owned
	// string array yielded only one element's bytes (and the 8-byte item slot
	// overlapped the index slot). Fat-string elements now pair-load into a
	// 16-byte slot.

	describe("string[] element iteration", () => {
		test("for-of over a string[] parameter", async () => {
			const input = `
import System

func join_words = (string[] words, out string) {
	var acc = ""
	for w of words {
		acc = acc + w
	}
	return acc
}

pub func main = (Init init) {
	var string[3] items = ["a", "b", "c"]
	Console.write("joined=\\{join_words(items)}\\n")
	Console.write("literal=\\{join_words(["x", "y", "z"])}\\n")
}
`;
			await build_and_check_output(
				input,
				"string_array_param_iter",
				"joined=abc\nliteral=xyz\n",
				true,
			);
		});

		test("collect string[] elements into a List", async () => {
			const input = `
import System

func collect = (string[] protocols, out List<string>) {
	var list = List<string>()
	for p of protocols {
		list.push(mv p)
	}
	return list
}

pub func main = (Init init) {
	var string[3] ps = ["http", "https", "irc"]
	var res = collect(ps)
	Console.write("n=\\{res.length}\\n")
	for i of 0 .. res.length {
		Console.write("item=\\{res.at(i)}\\n")
	}
}
`;
			await build_and_check_output(
				input,
				"string_array_param_collect",
				"n=3\nitem=http\nitem=https\nitem=irc\n",
				true,
			);
		});
	});
});

describe("string_array_param_length", () => {
	// A fixed-array (`string[]`) parameter decays to a pointer in the C
	// signature, so `items.length` compiled to
	// `sizeof(items) / sizeof(nomen_string)` — pointer-size / elem-size, i.e. 0
	// for fat strings — and the callee saw an empty array (aarch64 was correct;
	// it uses the checker-stamped compile-time length). `.length` on a
	// length-bearing array param now emits that stamped length directly.

	describe("string[] parameter .length", () => {
		test("items.length on a string[] parameter", async () => {
			const input = `
import System

func sum_lengths = (string[] items, out int) {
	var total = 0
	var i = 0
	while i < items.length; i += 1 {
		total += items.at_or_panic(i).length
	}
	return total
}

pub func main = (Init init) {
	var total = sum_lengths(["abc", "de"])
	Console.write("total=\\{total}\\n")
}
`;
			await build_and_check_output(input, "string_array_param_length", "total=5\n", true);
		});

		test("int[] parameter length drives a for loop", async () => {
			const input = `
import System

func sum = (int[] values, out int) {
	var total = 0
	for v of values {
		total += v
	}
	return total
}

pub func main = (Init init) {
	Console.write("sum=\\{sum([10, 20, 30])}\\n")
}
`;
			await build_and_check_output(input, "int_array_param_length", "sum=60\n", true);
		});
	});
});

describe("string_field_first_check", () => {
	/**
	 * Regression: the FIRST check of a module whose structs carry direct `string`
	 * fields used to report hidden `start: -1` errors — the auto-derived `copy`
	 * body's shell-constructor call (`var c = Person(self.name)`) tripped the
	 * "cannot copy field X into parameter Y by value" rule, and the offset-less
	 * error made parse report `ok: false` with an EMPTY user-facing error list
	 * (format_errors filters start < 0) while suppressing the warning pass. The
	 * shell ctor is now stamped (`synthesized_copy_ctor`) and exempt: it seeds a
	 * FRESH instance, so there is no displaced value to double-free (string ctor
	 * params strdup; container/struct params alias only until the per-field
	 * stores of the copy body overwrite them).
	 */
	describe("first check with direct string fields", () => {
		test("mv struct with a string field checks clean and lints", () => {
			const parsed = parse_program(`
mv struct Person {
	pub mv string name
}

pub func main = () {
	var p = Person("alice")
	var q = p.copy()
	Console.write_line(q.name)
}
`);
			expect(parsed.errors).toEqual([]);
			expect(parsed.ok).toBe(true);
			// The warning pass must run on the first check — it used to be
			// suppressed by the hidden error.
			expect(parsed.warnings.length).toBeGreaterThan(0);
		});

		test("string + defaulted fields check clean", () => {
			const parsed = parse_program(`
mv struct Item {
	mv string label
	mv string tag = "none"
	var int weight
}

pub func main = () {
	var i = Item("bolt", 5)
	var j = i.copy()
	Console.write_line(j.label)
}
`);
			expect(parsed.errors).toEqual([]);
			expect(parsed.ok).toBe(true);
		});

		test("a genuine field-copy into an mv parameter is still rejected", () => {
			const parsed = parse_program(`
mv struct Group {
	mv List<int> items
}

pub func main = () {
	var a = Group(List<int>())
	var b = Group(a.items)
}
`);
			const err = parsed.errors.find((e) =>
				e.message.includes("cannot copy field 'items' into parameter 'items' by value"),
			);
			expect(err).toBeDefined();
			expect(parsed.ok).toBe(false);
		});
	});
});

describe("string_join_return", () => {
	test("an all-literal string join bound and returned is copied out once", async () => {
		// Every branch yields a literal, so the join variable holds rodata: the
		// return must hand the caller an owned copy (the caller frees it).
		const input = `
func label = (int n, out string) {
	const label = if n == 0 -> "zero" else -> "x"
	return label
}

func kind = (int n, out string) {
	const kind = match n {
		case 0 -> "none"
		case 1 -> "one"
		case _ -> "many"
	}
	return kind
}

func mixed = (int n, out string) {
	const text = if n == 0 -> "zero" else -> "n\\{n}"
	return text
}

Console.write_line(label(0) + " " + label(1))
Console.write_line(kind(0) + " " + kind(1) + " " + kind(5))
Console.write_line(mixed(0) + " " + mixed(7))
`;
		await build_and_check_output(
			input,
			"join_literal_return",
			"zero x\nnone one many\nzero n7\n",
			false,
			{
				audit: true,
			},
		);
	});
});

describe("string_nul_bytes", () => {
	// Strings are byte arrays: a 0x00 byte is ordinary data and must survive
	// every owned copy (copies are length-based, never strdup), on aarch64, C
	// and JS alike.

	const HELPERS = `
func show = (view string s) {
	var codes = ""
	for i of 0 .. s.length {
		codes = codes + "\\{s.char_code_at_or(i, -1)} "
	}
	Console.write_line(codes)
}

mv struct Box {
	mv string s
}

mv enum Tagged {
	case some(string value)
	case empty
}

error ParseError {
	case bad
}

func make = (mv out string) {
	return "a\\x00b"
}

func parse = (view string s, mv out string ! ParseError) {
	return s.to_string()
}
`;

	async function run(name: string, body: string, expected: string): Promise<void> {
		const input = `
import System
${HELPERS}
pub func main = () {
${body}
}
`;
		await build_and_check_output(input, name, expected, true, { js: true });
	}

	describe("strings holding NUL bytes", () => {
		test("copies, returns, fields and concatenation keep every byte", async () => {
			await run(
				"string_nul_copies",
				`
const a = "a\\x00b"
show(a)
const b = a.copy()
show(b)
show(make())
const box = Box(a.to_string())
show(box.s)
show(a + "c")
const tagged = Tagged.some(a.to_string())
match tagged {
	case .some(v) -> show(v)
	case .empty -> Console.write_line("empty")
}
match parse(a) {
	case .ok(v) -> show(v)
	case .fail(e) -> Console.write_line("fail")
}
`,
				"97 0 98 \n".repeat(4) + "97 0 98 99 \n" + "97 0 98 \n".repeat(2),
			);
		});

		test("containers and channels keep every byte", async () => {
			await run(
				"string_nul_containers",
				`
const a = "a\\x00b"
var list = ["x", "y"]
list.set(1, a.to_string())
for x of list {
	show(x)
}
var Array<string> filled = Array.with(a.to_string(), 2)
for x of filled {
	show(x)
}
var ch = Channel<string>()
ch.send(a.to_string())
show(ch.receive() !! "")
`,
				"120 \n" + "97 0 98 \n".repeat(4),
			);
		});
	});
});

describe("string_return_analysis", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	function top_level_functions(root: RootNode): FunctionNode[] {
		return root.statements.filter((s) => s.node_type === "func") as unknown as FunctionNode[];
	}

	function struct_method(root: RootNode, struct_name: string, method: string): FunctionNode {
		const struct = root.statements.find(
			(s) => s.node_type === "struct" && (s as StructNode).name === struct_name,
		) as StructNode;
		return struct.functions.find((f) => f.name === method) as FunctionNode;
	}

	test("returns_string_borrow stamps borrow vs owned string returns (aarch64 gather)", () => {
		const input = `
import System

pub func echo = (string s, out string) { return s }

pub func shout = (string s, out string) { return s + "!" }

pub func pick = (int c, out string) {
	if c > 0 {
		return "yes"
	}
	return "no"
}

mv struct Named {
	mv string name
	pub func get = (self, out string) { return self.name.copy() }
	pub func render = (self, out string) { return "<" + self.name + ">" }
}

pub func main = () {
	Console.write("\\{echo("hi")}")
}
`;
		const parsed = parse(input, system, undefined, { arch: "aarch64", allow_internal: true });
		expect(parsed.errors).toEqual([]);
		// The gather runs inside build (per-block pre-pass); build mutates but
		// the AST stamps survive on the nodes.
		build(parsed.root, { arch: "aarch64" });

		const by_name = new Map(top_level_functions(parsed.root).map((f) => [f.name, f]));
		// The signature decides, not the body: a plain `out string` is owned,
		// even for a parameter pass-through (the return site copies it).
		expect(by_name.get("echo")!.returns_string_borrow).toBe(false);
		// A concatenation produces a fresh heap string (owned).
		expect(by_name.get("shout")!.returns_string_borrow).toBe(false);
		// Literal-only returns are copied out too (plain `out`).
		expect(by_name.get("pick")!.returns_string_borrow).toBe(false);
		// A field access return is a borrow, so D3 requires `.copy()` — the
		// returned value is a fresh heap string (owned). Building via
		// concatenation is likewise owned.
		expect(struct_method(parsed.root, "Named", "get").returns_string_borrow).toBe(false);
		expect(struct_method(parsed.root, "Named", "render").returns_string_borrow).toBe(false);
		// A non-string-returning function carries no stamp.
		expect(by_name.get("main")!.returns_string_borrow).toBeUndefined();
	});

	test("the C gather stamps every string-returning function as owned", () => {
		// C normalizes at the return site (boundary strdup), so its gather marks
		// even borrow-shaped returns owned — the stamp records the backend's
		// contract, not the body analysis.
		const input = `
import System

pub func echo = (string s, out string) { return s }

pub func main = () {
	Console.write("\\{echo("hi")}")
}
`;
		const parsed = parse(input, system, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([]);
		build(parsed.root, { arch: "c" });
		const echo = top_level_functions(parsed.root).find((f) => f.name === "echo");
		expect(echo!.returns_string_borrow).toBe(false);
	});

	test("container borrow returns are owned (normalized at the return site), ref out accessors stay borrows", () => {
		// Backend parity for returning a container borrow: a plain `out string`
		// function returning `xs.at(i)` hands the caller an independent copy
		// (the return site strdup's it), so it classifies as OWNED. An accessor
		// declared `ref out` (`List.at`, `Map.get`) stays a borrow — its call
		// sites treat the result as non-owned.
		const input = `
import System

pub func pick = (List<string> xs, out string) {
	var int i = 0
	if i >= 0 && i < xs.length {
		return xs.at(i)
	}
	return "none"
}

pub func pick_via_local = (List<string> xs, out string) {
	var int i = 0
	if i >= 0 && i < xs.length {
		const string t = xs.at(i)
		return t
	}
	return "none"
}

pub func main = () {
	var List<string> names = List<string>()
	names.push("zebra")
	var Map<int, string> m = Map<int, string>()
	Console.write("\\{pick(names)}")
}
`;
		const parsed = parse(input, system, undefined, { arch: "aarch64", allow_internal: true });
		expect(parsed.errors).toEqual([]);
		build(parsed.root, { arch: "aarch64" });

		const by_name = new Map(top_level_functions(parsed.root).map((f) => [f.name, f]));
		// A direct container-borrow return is normalized → owned.
		expect(by_name.get("pick")!.returns_string_borrow).toBe(false);
		// A borrow-initialized local returned is normalized → owned.
		expect(by_name.get("pick_via_local")!.returns_string_borrow).toBe(false);
		// The accessor's own body stays a borrow (call sites of `.at` don't free).
		expect(struct_method(parsed.root, "List_string", "at").returns_string_borrow).toBe(true);
		// `Map.get` is declared `ref out` too: a borrow.
		expect(struct_method(parsed.root, "Map_int_string", "get").returns_string_borrow).toBe(true);
	});
});

describe("char_code_at", () => {
	test("char_code_at constrained: constant in-bounds, proven dynamic", async () => {
		const input = `
import System

pub func main = () {
    var string s = "abc"
    Console.write("\\{s.char_code_at(0)} \\{s.char_code_at(2)}")
    var int i = 0
    while i < s.length {
        Console.write(" \\{s.char_code_at(i)}")
        i += 1
    }
}
`;
		await build_and_check_output(input, "char_code_at_constrained", "97 99 97 98 99", true);
	});

	test("char_code_at constraint rejects bad indexes at compile time", () => {
		const base = `
import System

pub func main = () {
    var string s = "abc"
`;
		// constant out-of-bounds
		let parsed = parse_raw(`${base}
    Console.write(s.char_code_at(3))
}
`);
		expect(
			parsed.errors.some((e) => e.message.includes("Parameter constraint not satisfied")),
			JSON.stringify(parsed.errors),
		).toBe(true);

		// negative constant
		parsed = parse_raw(`${base}
    Console.write(s.char_code_at(-1))
}
`);
		expect(
			parsed.errors.some((e) => e.message.includes("Parameter constraint not satisfied")),
			JSON.stringify(parsed.errors),
		).toBe(true);

		// dynamic but unproven
		parsed = parse_raw(`${base}
    var int i = caller_supplied()
    Console.write(s.char_code_at(i))
}

func caller_supplied = (out int) {
    return 0
}
`);
		expect(
			parsed.errors.some((e) => e.message.includes("Parameter constraint cannot be verified")),
			JSON.stringify(parsed.errors),
		).toBe(true);
	});
});

describe("char_unsigned", () => {
	// Char is an unsigned 8-bit code point (built_in_types.ts: signed=false).
	// Loads and casts must ZERO-extend it on both backends — values >= 0x80 used
	// to come back sign-extended (negative) from aarch64 element loads (`ldrsb`)
	// and cast widening (`sxtb`), and from the C backend's signed `char`.
	// High-byte char literals are emitted as hex escapes (`'\xe9'`) in C sources
	// and as immediates on aarch64, so they work on both backends.

	describe("char is unsigned", () => {
		batch.test(
			"high-byte char casts round-trip zero-extended",
			`
var char c = 233 as char
var int code = c as int
Console.write("\\{code}\\n")
`,
			"char_cast_unsigned",
			"233\n",
		);

		batch.test(
			"high-byte chars compare as positive",
			`
var char lo = 97 as char
var char hi = 233 as char
if hi > lo {
	Console.write("positive\\n")
} else {
	Console.write("negative\\n")
}
`,
			"char_compare_unsigned",
			"positive\n",
		);

		batch.test(
			"high-byte char literals work on both backends",
			`
var char c = 'é'
var int code = c as int
Console.write("\\{code}\\n")
`,
			"char_literal_high_byte",
			"233\n",
		);
	});
});

describe("class_string_default", () => {
	// A class's plain string fields are heap-owned (freed by reassignment's
	// `free(self->field.ptr)` and by <Class>_destroy). A LITERAL default stored
	// raw into the field is static rodata — freeing it aborts. The init must dup
	// the default (both backends).

	describe("class string field literal defaults", () => {
		test("default is dup'd; init reassignment does not free rodata", async () => {
			const input = `
import System

mv struct Buffer2 {
	pub mv string content = ""
	pub var bool ready = false

	pub func #init = (ref self) {
		self.ready = true
	}

	pub func set = (ref self, string s) {
		self.content = s.copy()
	}
}

pub func main = (Init init) {
	var b = Buffer2()
	b.set("hello")
	Console.write("\\{b.content} \\{b.ready}\\n")
	Console.write("done\\n")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			await build_and_check_output(
				input,
				"class_string_default_reassign",
				"hello true\ndone\n",
				true,
			);
		});

		test("instance that never reassigns the field survives destroy", async () => {
			const input = `
import System

mv struct LitOnly {
	pub mv string tag = "static-default"

	pub func #init = (ref self) {
	}
}

pub func main = (Init init) {
	var l = LitOnly()
	Console.write("\\{l.tag}\\n")
	Console.write("done\\n")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			await build_and_check_output(
				input,
				"class_string_default_destroy",
				"static-default\ndone\n",
				true,
			);
		});
	});
});

describe("string_search", () => {
	// String.index_of_from / contains / split / replace_all / replace_first search
	// through `find_bytes` (memchr on the needle's first byte, then memcmp). The
	// edges: a match at the very end, a needle longer than the text, overlapping
	// candidates, `from` clamped from either side, and empty or absent needles.
	test("substring search edges", async () => {
		const input = `import System

pub func main = () {
	const s = "abcabcabd"
	Console.write_line("\\{s.index_of("abd")} \\{s.index_of("abc")} \\{s.index_of_from("abc", 1)} \\{s.index_of_from("abc", 7)} \\{s.index_of_from("abc", -5)} \\{s.index_of_from("d", 99)} \\{s.index_of("abcabcabdx")}")
	const a = "aaaa"
	Console.write_line("\\{a.replace_all("aa", "X")} \\{a.replace_first("aa", "Y")} \\{a.index_of_from("aa", 1)} \\{a.split("aa").length}")
	const t = "x--y--z"
	Console.write_line("\\{t.replace_all("--", "+")} \\{t.replace_first("-", "")} \\{t.replace_all("q", "!")} \\{t.replace_first("", "!")} \\{t.contains("y--z")} \\{t.contains("z--")}")
}
`;
		await build_and_check_output(
			input,
			"string_search_edges",
			"6 0 3 -1 0 -1 -1\nXX Yaa 1 3\nx+y+z x-y--z x--y--z x--y--z true false\n",
			true,
			{ audit: true },
		);
	});
});
