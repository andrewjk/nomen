import path from "node:path";

import { expect, describe, test } from "vite-plus/test";

import build from "../src/build.ts";
import { get_library } from "../src/lib.ts";
import type FunctionNode from "../src/nodes/FunctionNode.ts";
import type RootNode from "../src/nodes/RootNode.ts";
import type StructNode from "../src/nodes/StructNode.ts";
import parse from "../src/parse.ts";
import tokenize from "../src/tokenize";
import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw, parse_program } from "./parse_with_imports";

describe("string_escapes", () => {
	const batch = output_batch("string_escapes");

	// The tokenizer consumes escape pairs left-to-right, so a literal backslash
	// (`\\`) can sit next to braces, brackets, and quotes without mis-tokenizing:
	// `\\{` is NOT an interpolation start and `\\"` does NOT escape the closing
	// quote. Char literals decode escape pairs the same way (`'\\'`, `'\n'`).
	// String.raw is used throughout so expected values need no extra escaping.

	describe("string and char escape pairing", () => {
		test("escaped backslash before a brace is not interpolation", () => {
			// nomen source: "\\{code}" (one escaped backslash, then {code})
			const toks = tokenize(String.raw`"\\{code}"`);
			expect(toks.map((t) => t.value)).toEqual([String.raw`"\\{code}"`]);
			expect(toks.some((t) => t.value === String.raw`\{`)).toBe(false);
		});

		test("escaped backslash before the closing quote ends the string", () => {
			// nomen source: "a\\"
			const toks = tokenize(String.raw`"a\\"`);
			expect(toks.map((t) => t.value)).toEqual([String.raw`"a\\"`]);
		});

		test("escaped quote before an interpolation", () => {
			// nomen source: " start=\"\{n}\"" — the catastrophic case: a string
			// fragment, one interpolation, and a closing fragment.
			const toks = tokenize(String.raw`" start=\"\{n}\""`);
			const values = toks.map((t) => t.value);
			expect(values.filter((v) => v === String.raw`\{`).length).toBe(1);
			expect(values[0].startsWith(String.raw`"`)).toBe(true);
			expect(values[values.length - 1].endsWith(String.raw`"`)).toBe(true);
		});

		test("odd backslash runs interpolate; even runs do not", () => {
			// odd: "\\\{y}" interpolates; even: "\\\\{z}" is one literal token.
			const odd = tokenize(String.raw`"\\\{y}"`);
			expect(odd.some((t) => t.value === String.raw`\{`)).toBe(true);
			const even = tokenize(String.raw`"\\\\{z}"`);
			expect(even.length).toBe(1);
			expect(even.some((t) => t.value === String.raw`\{`)).toBe(false);
		});

		test("char literals consume escape pairs", () => {
			expect(tokenize(String.raw`'\\'`).map((t) => t.value)).toEqual([String.raw`'\\'`]);
			expect(tokenize(String.raw`'\n'`).map((t) => t.value)).toEqual([String.raw`'\n'`]);
			expect(tokenize(String.raw`'h'`).map((t) => t.value)).toEqual([String.raw`'h'`]);
		});

		batch.test(
			"end-to-end: escape runs decode identically on both backends",
			String.raw`
import System

pub func main = (Init init) {
	var string a = "\\{code}"
	var string b = "a\\"
	var string c = "\\[x]"
	var string e = "a\\nb"
	var string f = "line1\nline2"
	var char nl = '\n'
	var char bs = '\\'
	Console.write("a=[" + a + "]\n")
	Console.write("b=[" + b + "]\n")
	Console.write("c=[" + c + "]\n")
	Console.write("e=[" + e + "]\n")
	Console.write("f=[" + f + "]\n")
	Console.write("nl=\{nl as int} bs=\{bs as int}\n")
	Console.write("done\n")
}
`.trimStart(),
			"string_escape_runs",
			"a=[\\{code}]\nb=[a\\]\nc=[\\[x]]\ne=[a\\nb]\nf=[line1\nline2]\nnl=10 bs=92\ndone\n",
			{ raw: true },
		);
	});

	describe("hex escapes do not glue across the following character", () => {
		// The emitters re-encode `\xHH` as 3-digit octal (capped at 3 digits in
		// both C and GAS, so the encoding is self-terminating). Without it,
		// `"\x01AMP"` decoded as `\x01A` + `MP` (0x1A, 'M', 'P') — length 3.
		batch.test(
			"\\x01AMP decodes as 0x01 'A' 'M' 'P' (both backends)",
			String.raw`
import System

pub func main = (Init init) {
	const string blob = "\x01AMP"
	Console.write("\{blob.length} \{blob.at(1) as int} \{blob.at(2) as int} \{blob.at(3) as int}\n")
}
`.trimStart(),
			"string_hex_escape_boundary",
			"4 65 77 80\n",
			{ raw: true },
		);
	});

	// `\a` (bell) and `\v` have no GAS spelling and `\a` none in JS (where it
	// reads as a plain "a"): the emitters re-encode them as byte escapes. An
	// escaped backslash before an `x` (`\\x41`) stays two characters.
	describe("bell and vertical tab escapes", () => {
		batch.test(
			"\\a and \\v reach the program as bytes 7 and 11 (all backends)",
			String.raw`
import System

pub func main = (Init init) {
	const s = "\a\v\\x41"
	Console.write("\{s.length} \{s.at(0) as int} \{s.at(1) as int} \{s.at(3) as int}\n")
}
`.trimStart(),
			"string_bell_escape",
			"6 7 11 120\n",
			{ raw: true, js: true },
		);
	});

	// A string that reaches a line break without its closing quote used to run
	// on silently: inside a call it surfaced as "Expected )" past the end of the
	// file, and as an arrow body it swallowed the next lines' tokens. It's now an
	// error at the opening quote. The multiline form (each following line starts
	// with `"`) is unchanged.
	describe("unterminated strings", () => {
		const unterminated = (source: string) =>
			parse_raw(source)
				.errors.filter((e) => e.message.startsWith("Unterminated string"))
				.map((e) => [e.line, e.column]);

		test("a line break inside a call's string argument", () => {
			expect(unterminated('Console.write_line("a b\n  c d")\n')).toEqual([
				[1, 20],
				[2, 6],
			]);
		});

		test("a line break in an arrow body's string", () => {
			const source = 'func t = (out string) => "line one\nfunc u = () {}\n';
			expect(unterminated(source)).toEqual([[1, 26]]);
		});

		test("end of file inside a string, with or without an interpolation", () => {
			expect(unterminated('const s = "abc')).toEqual([[1, 11]]);
			expect(unterminated('const s = "a\\{1}\nconst t = 2\n')).toEqual([[1, 11]]);
		});

		test("multiline strings still parse", () => {
			const source = 'const m =\n\t"one\n\t"two\n\t"three\nconst n = "a\n\t"b" + "c"\n';
			expect(parse_raw(source).errors).toEqual([]);
		});
	});
});

describe("string_local_ownership", () => {
	const batch = output_batch("string_local_ownership");

	// String-slot bugs the HttpServer library work turned up on aarch64.

	// The `return match` join slot was sized from function_return_type, which
	// a struct method's body builds without — an 8-byte slot took the arms'
	// (ptr, len) pair, and the length half landed in the next slot over.
	batch.test(
		"a static method returning a match of string literals keeps the length",
		`
import System

struct Codes {
	var x = 0

	pub func name = (int code, out string) {
		return match code {
			case 200 -> "OK"
			case 201 -> "Created"
			case _ -> ""
		}
	}
}

pub func main = () {
	const a = Codes.name(201)
	const b = Codes.name(999)
	Console.write_line("[\\{a}] \\{a.length} [\\{b}] \\{b.length}")
}
`,
		"static_method_string_match",
		"[Created] 7 [] 0\n",
		{ raw: true },
	);

	// `b = other.substring(...)` on one branch: the force-heap scan missed
	// the method call (its result type sits on the call node), so `b` kept
	// its rodata initializer and the scope-exit free reclaimed it on the
	// path that skipped the branch — an abort on aarch64.
	batch.test(
		"a literal local a branch reassigns from a method call is freed only when owned",
		`
import System

mv struct One {
	pub var mv string b
}

func show = (bool c, string other) {
	var b = ""
	if c {
		b = other.substring(0, 2)
	}
	Console.write_line("[\\{b}]")
}

func make = (bool c, string other, out One) {
	var b = ""
	if c {
		b = other.substring(0, 2)
	}
	return One(mv b)
}

pub func main = () {
	show(false, "abc")
	show(true, "abc")
	const x = make(false, "abc")
	const y = make(true, "abc")
	Console.write_line("[\\{x.b}][\\{y.b}]")
}
`,
		"branch_reassigned_literal_local",
		"[]\n[ab]\n[][ab]\n",
		{ raw: true },
	);

	// The string owns-flags were name-keyed and never reset per function: the
	// second function's \`b\` reused the first one's frame offset — never
	// zeroed there, and outside its smaller frame (over the saved x29/x30).
	batch.test(
		"two functions with a same-named literal local each get their own owns-flag",
		`
import System

mv struct Pair {
	pub var mv string a
	pub var mv string b
}

func first = (out Pair) {
	var a = "x"
	var b = ""
	var c = "padding"
	var d = "more padding"
	Console.write_line("\\{c}\\{d}")
	return Pair(mv a, mv b)
}

func second = (bool split, out Pair) {
	var b = ""
	if split {
		b = "abc".substring(0, 2)
	}
	return Pair("k", mv b)
}

pub func main = () {
	const p = first()
	const q = second(false)
	const r = second(true)
	Console.write_line("[\\{p.a}][\\{q.b}][\\{r.b}]")
}
`,
		"owns_flag_per_function",
		"paddingmore padding\n[x][][ab]\n",
		{ raw: true },
	);

	// The C backend freed call receivers (`make().to_lowercase()`) but not
	// operator ones: `(name ?? "")` and `(a + b)` each build a fresh string
	// that nobody freed after the method consumed it.
	batch.test(
		"a string operator expression used as a method receiver is freed",
		`
import System

func find = (string name, out string?) {
	if name == "a" {
		return "Close".copy()
	}
	return null
}

pub func main = () {
	const x = "ab"
	const y = "CD"
	const string? name = "Named"
	const a = (find("a") ?? "").to_lowercase()
	const b = (find("b") ?? "").to_lowercase()
	const c = (x + y).to_lowercase()
	const d = (name ?? "none").to_uppercase()
	const e = (find("a") ?? "").contains("los")
	Console.write_line("\\{a}|\\{b}|\\{c}|\\{d}|\\{e}")
}
`,
		"string_operator_receiver",
		"close||abcd|NAMED|true\n",
		{ raw: true },
	);
});

describe("string_repeat", () => {
	const batch = output_batch("string_repeat");

	// Runtime string repetition: "abc" * int.
	// Literal * literal is constant-folded by build_declaration_node, but
	// repeat with a variable count (or computed count) must run at runtime.
	// Currently emits `mul x0, x1, x2` (integer multiply) → garbage pointer.

	describe("string repeat runtime", () => {
		batch.test(
			"repeat variable with int variable count",
			`
var string s = "ab"
var int n = 4
var string r = s * n
Console.write(r)
`,
			"repeat_int_var",
			"abababab",
		);

		batch.test(
			"repeat with computed count",
			`
var string s = "xyz"
var int a = 1
var int b = 2
var string r = s * (a + b)
Console.write(r)
`,
			"repeat_computed",
			"xyzxyzxyz",
		);

		batch.test(
			"repeat reassigned in a loop",
			`
var string s = ""
var int j = 0
while j < 3 {
	var string piece = "x" * (j + 1)
	s = s + piece
	j = j + 1
}
Console.write(s)
`,
			"repeat_loop",
			"xxxxxx",
		);

		batch.test(
			"repeat result used in concat",
			`
var string s = "a"
var int n = 3
var string r = s * n + "!"
Console.write(r)
`,
			"repeat_concat",
			"aaa!",
		);
	});
});

describe("string_replace", () => {
	const batch = output_batch("string_replace");

	describe("string replace_first and replace_all", () => {
		batch.test(
			"replace_all is non-overlapping left to right",
			`
Console.write("aaaa".replace_all("aa", "b") + "\\n")
Console.write("hello".replace_all("l", "L") + "\\n")
Console.write("abc".replace_all("z", "q") + "\\n")
`,
			"replace_all_basic",
			"bb\nheLLo\nabc\n",
		);

		batch.test(
			"replace_first stops after one",
			`
Console.write("aaaa".replace_first("aa", "b") + "\\n")
Console.write("abc".replace_first("z", "q") + "\\n")
`,
			"replace_first_basic",
			"baa\nabc\n",
		);

		batch.test(
			"edge cases: empty needle, empty replacement, empty text",
			`
Console.write("aaa".replace_all("", "b") + "\\n")
Console.write("aaa".replace_first("", "b") + "\\n")
Console.write("hello".replace_all("l", "") + "\\n")
Console.write("hello".replace_first("l", "") + "\\n")
Console.write("hi".replace_all("i", "iii") + "\\n")
Console.write("".replace_all("a", "b") + "E\\n")
Console.write("hi".replace_all("hello", "b") + "\\n")
Console.write("end".replace_all("nd", "ND") + "\\n")
`,
			"replace_edges",
			"aaa\naaa\nheo\nhelo\nhiii\nE\nhi\neND\n",
		);

		batch.test(
			"view needle and replacement pass straight in",
			`
var string csv = "a,b,c"
if csv.length == 5 {
	Console.write(csv.replace_all(csv.slice(1, 2), ";") + "\\n")
	Console.write(csv.replace_all(",", csv.slice(2, 3)) + "\\n")
	Console.write(csv.replace_first(csv.slice(1, 2), csv.slice(2, 3)) + "\\n")
}
`,
			"replace_views",
			"a;b;c\nabbbc\nabb,c\n",
		);
	});
});

describe("string_return_field", () => {
	const batch = output_batch("string_return_field");

	// A plain `out string` body may return a field: the return copies it, and the
	// field keeps its own buffer (SPEC, "Returned Ownership"). The audit runtime
	// flags a double free or a leak.
	const prelude = `import System

mv struct Tag {
	mv text = "t".copy()
}

mv struct Pet {
	mv label = "x".copy()
	mv tag = Tag()

	func name = (self, out string) {
		return self.label
	}

	func tag_text = (self, out string) {
		return self.tag.text
	}

	func label_ref = (self, ref out string) {
		return self.label
	}

	func tag_ref = (self, ref out Tag) {
		return self.tag
	}
}

func pet_name = (Pet p, out string) {
	return p.label
}

func fresh_name = (out string) {
	var p = Pet()
	p.label = "local".copy()
	return p.label
}
`;

	const cases: [string, string, string][] = [
		[
			"method",
			`var p = Pet()\n\tp.label = "rex".copy()\n\tconst n = p.name()\n\tp.label = "max".copy()\n\tConsole.write_line(n + " " + p.label)`,
			"rex max",
		],
		["param", `var p = Pet()\n\tp.label = "rex".copy()\n\tConsole.write_line(pet_name(p))`, "rex"],
		[
			"nested",
			`var p = Pet()\n\tp.tag.text = "nested".copy()\n\tConsole.write_line(p.tag_text())`,
			"nested",
		],
		["local", `Console.write_line(fresh_name())`, "local"],
		[
			"ref_out",
			`var p = Pet()\n\tp.label = "rex".copy()\n\tconst n = p.label_ref()\n\tconst t = p.tag_ref()\n\tConsole.write_line(n + " " + t.text)`,
			"rex t",
		],
		[
			"loop",
			`var p = Pet()\n\tvar i = 0\n\twhile i < 3; i += 1 {\n\t\tConsole.write(p.name())\n\t}\n\tConsole.write_line("")`,
			"xxx",
		],
	];

	for (const [label, body, out] of cases) {
		for (const arch of ["c", "aarch64"] as const) {
			batch.test(
				`${label} (${arch})`,
				`${prelude}\npub func main = () {\n\t${body}\n}\n`,
				`string_return_field_${label}_${arch}`,
				out,
				{ raw: true, arches: [arch] },
			);
		}
	}

	test("an owning return slot still can't take a field", () => {
		const input = `import System

mv struct Pet {
	mv label = "x".copy()

	func take = (self, mv out string) {
		return self.label
	}
}
`;
		const messages = parse_program(input).errors.map((e) => e.message);
		expect(messages.some((m) => m.includes("cannot copy 'string' out of field 'label'"))).toBe(
			true,
		);
	});

	// An owning struct is never copied implicitly — not into a local, not out of
	// a parameter, and not out of a plain `out` either: `.copy()` is spelled.
	test("a plain out struct field return needs .copy()", () => {
		const input = `import System

mv struct Tag {
	mv text = "t".copy()
}

mv struct Pet {
	mv tag = Tag()

	func tag_of = (self, out Tag) {
		return self.tag
	}
}
`;
		const messages = parse_program(input).errors.map((e) => e.message);
		expect(
			messages.some(
				(m) => m.includes("cannot copy 'Tag' out of field 'tag'") && m.includes(".copy()"),
			),
		).toBe(true);
		expect(
			parse_program(input.replace("return self.tag", "return self.tag.copy()")).errors,
		).toEqual([]);
	});

	test("a ref out return lends the field", () => {
		const input = `import System

mv struct Pet {
	mv label = "x".copy()

	func name = (self, ref out string) {
		return self.label
	}
}
`;
		expect(parse_program(input).errors).toEqual([]);
	});

	describe("string_return_literal", () => {
		// A literal returned through a plain `out` is owned by the caller but not
		// copied: its bytes live in the returned-literal section, which every free
		// skips (build.ts C_STATIC_LIT_RUNTIME). The audit runtime flags a free of
		// those bytes (a stale free) and a leak alike.
		describe("a returned string literal", () => {
			const prelude = `import System

func name = (out string) {
	return "rex"
}

func empty = (out string) {
	return ""
}

mv struct Pet {
	mv label = "x".copy()
}
`;

			const cases: [string, string, string][] = [
				["bound and freed", `const n = name()\n\tConsole.write_line(n)`, "rex"],
				[
					"called in a loop",
					`var i = 0\n\twhile i < 3; i += 1 {\n\t\tConsole.write(name())\n\t}\n\tConsole.write_line("")`,
					"rexrexrex",
				],
				["concatenated", `const n = name() + "!"\n\tConsole.write_line(n)`, "rex!"],
				[
					"written with set",
					`var n = name()\n\tif n.length > 0 {\n\t\tn.set(0, 'R')\n\t}\n\tConsole.write_line(n + " " + name())`,
					"Rex rex",
				],
				[
					"stored in a field",
					`var p = Pet()\n\tp.label = name()\n\tConsole.write_line(p.label)`,
					"rex",
				],
				["reassigned", `var n = name()\n\tn = "other".copy()\n\tConsole.write_line(n)`, "other"],
				["empty", `const e = empty()\n\tConsole.write_line("[\\{e}]")`, "[]"],
				[
					"pushed to a list",
					`var xs = List<string>()\n\txs.push(name())\n\txs.push(name())\n\tconst second = xs.at_or(1, "-")\n\tConsole.write_line("\\{xs.length} " + second)`,
					"2 rex",
				],
			];

			for (const [label, body, out] of cases) {
				const slug = label.replaceAll(" ", "_");
				for (const arch of ["c", "aarch64"] as const) {
					batch.test(
						`${label} (${arch})`,
						`${prelude}\npub func main = () {\n\t${body}\n}\n`,
						`string_return_literal_${slug}_${arch}`,
						out,
						{ raw: true, arches: [arch] },
					);
				}
			}
		});
	});
});

describe("string_stdlib", () => {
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

		batch.test(
			"last_index_of and last_index_of_from",
			`import System

pub func main = () {
	const s = "a/b/c/d"
	const path = "dir/sub/file.txt"
	Console.write_line("\\{s.last_index_of("/")} \\{s.last_index_of("x")} \\{s.last_index_of("")} \\{s.last_index_of("a/b/c/d")} \\{s.last_index_of("a/b/c/d/")}")
	Console.write_line("\\{s.last_index_of_from("/", 4)} \\{s.last_index_of_from("/", 3)} \\{s.last_index_of_from("/", 0)} \\{s.last_index_of_from("a", -5)} \\{s.last_index_of_from("d", 99)}")
	Console.write_line("\\{"aaa".last_index_of("aa")} \\{path.substring(path.last_index_of("/") + 1, path.length)}")
}
`,
			"string_last_index_of",
			"5 -1 7 0 -1\n3 3 -1 0 6\n1 file.txt\n",
			{ raw: true, js: true },
		);

		batch.test(
			"split",
			`import System

pub func show = (List<string> parts, out string) {
	var sb = StringBuilder()
	sb.append("\\{parts.length}:")
	for p of parts {
		sb.append("[\\{p}]")
	}
	return sb.to_string()
}

pub func main = () {
	Console.write_line(show("a,b,,c".split(",").to_list()))
	Console.write_line(show("".split(",").to_list()))
	Console.write_line(show("a,".split(",").to_list()))
	Console.write_line(show("one::two::three".split("::").to_list()))
	Console.write_line(show("abc".split("").to_list()))
	const kv = "k=v".split("=").to_list()
	Console.write_line("\\{kv.at_or(0, "")} -> \\{kv.at_or(1, "")}")
	for word of "the quick fox".split(" ") {
		Console.write_line(word.to_string())
	}
}
`,
			"string_split",
			"4:[a][b][][c]\n1:[]\n2:[a][]\n3:[one][two][three]\n1:[abc]\nk -> v\nthe\nquick\nfox\n",
			{ raw: true, js: true },
		);

		batch.test(
			"repeat",
			`import System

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
`,
			"string_repeat",
			"[ababab]\n[]\n[]\n[]\n[=====]\nnananana batman\n",
			{ raw: true, js: true },
		);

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

		// `char_code_at` carries `at`'s constraint: out-of-bounds reads are
		// unrepresentable (literal indexes are compile errors; dynamic ones
		// must be proven by flow facts). In-bounds reads return the byte.
		batch.test(
			"char_code_at is bounds-constrained",
			`
var int a = "Abc".char_code_at(0)
var int b = "Abc".char_code_at(2)
var int e = "Abc".char_code_at(1)
Console.write("\\{a} \\{b} \\{e}\\n")
`,
			"string_char_code_at",
			"65 99 98\n",
		);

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
			batch.test(
				"for-of over a string[] parameter",
				`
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
`,
				"string_array_param_iter",
				"joined=abc\nliteral=xyz\n",
				{ raw: true },
			);

			batch.test(
				"collect string[] elements into a List",
				`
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
`,
				"string_array_param_collect",
				"n=3\nitem=http\nitem=https\nitem=irc\n",
				{ raw: true },
			);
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
			batch.test(
				"items.length on a string[] parameter",
				`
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
`,
				"string_array_param_length",
				"total=5\n",
				{ raw: true },
			);

			batch.test(
				"int[] parameter length drives a for loop",
				`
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
`,
				"int_array_param_length",
				"sum=60\n",
				{ raw: true },
			);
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
				const parsed = parse_with_imports(`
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
				const parsed = parse_with_imports(`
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
				const parsed = parse_with_imports(`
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
		// Every branch yields a literal, so the join variable holds rodata: the
		// return must hand the caller an owned copy (the caller frees it).
		batch.test(
			"an all-literal string join bound and returned is copied out once",
			`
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
`,
			"join_literal_return",
			"zero x\nnone one many\nzero n7\n",
		);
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
		batch.test(
			"char_code_at constrained: constant in-bounds, proven dynamic",
			`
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
`,
			"char_code_at_constrained",
			"97 99 97 98 99",
			{ raw: true },
		);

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
			batch.test(
				"default is dup'd; init reassignment does not free rodata",
				`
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
`,
				"class_string_default_reassign",
				"hello true\ndone\n",
				{ raw: true },
			);

			batch.test(
				"instance that never reassigns the field survives destroy",
				`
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
`,
				"class_string_default_destroy",
				"static-default\ndone\n",
				{ raw: true },
			);
		});
	});

	describe("string_search", () => {
		// String.index_of_from / contains / split / replace_all / replace_first search
		// through `find_bytes` (memchr on the needle's first byte, then memcmp). The
		// edges: a match at the very end, a needle longer than the text, overlapping
		// candidates, `from` clamped from either side, and empty or absent needles.
		batch.test(
			"substring search edges",
			`import System

pub func main = () {
	const s = "abcabcabd"
	Console.write_line("\\{s.index_of("abd")} \\{s.index_of("abc")} \\{s.index_of_from("abc", 1)} \\{s.index_of_from("abc", 7)} \\{s.index_of_from("abc", -5)} \\{s.index_of_from("d", 99)} \\{s.index_of("abcabcabdx")}")
	const a = "aaaa"
	Console.write_line("\\{a.replace_all("aa", "X")} \\{a.replace_first("aa", "Y")} \\{a.index_of_from("aa", 1)} \\{a.split("aa").to_list().length}")
	const t = "x--y--z"
	Console.write_line("\\{t.replace_all("--", "+")} \\{t.replace_first("-", "")} \\{t.replace_all("q", "!")} \\{t.replace_first("", "!")} \\{t.contains("y--z")} \\{t.contains("z--")}")
}
`,
			"string_search_edges",
			"6 0 3 -1 0 -1 -1\nXX Yaa 1 3\nx+y+z x-y--z x--y--z x--y--z true false\n",
			{ raw: true },
		);
	});
});
