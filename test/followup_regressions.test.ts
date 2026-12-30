import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { C_SEMANTICS_FLAGS_STR } from "../src/c_flags";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_program, { parse_raw } from "./parse_with_imports";
import { postprocess_macos } from "./postprocess";

const batch = output_batch("followup_regressions");

// Compiler bugs found while adding System.Process and building the Machine
// shell (FOLLOWUP.md), each reduced to a small program.

describe("constructors", () => {
	batch.test(
		"overloads with array parameters resolve",
		`
mv struct Cmd {
	mv name = ""
	var n = 0

	func #init = (ref self, string name, Array<string> args) {
		self.name = name.copy()
		self.n = args.length
	}

	func #init = (ref self, string name, int[] nums) {
		self.name = name.copy()
		self.n = 100 + nums.length * 10 + nums.at_or(2, 0)
	}

	func #init = (ref self, string name) {
		self.name = name.copy()
	}
}

const a = Cmd("x", ["a", "b"])
const b = Cmd("y")
const c = Cmd("z", [1, 2, 3])
Console.write("\\{a.name} \\{a.n} \\{b.name} \\{b.n} \\{c.name} \\{c.n}")
`,
		"ctor_overload_arrays",
		"x 2 y 0 z 133",
		{ js: true },
	);

	batch.test(
		"reassigning from a constructor with an array argument",
		`
mv struct Cmd {
	mv args = List<string>()
	var k = 0

	func #init = (ref self, Array<string> args, int k) {
		for a of args {
			self.args.push(a.copy())
		}
		self.k = k
	}
}

var c = Cmd(["a"], 3)
c = Cmd(["q", "r"], 7)
Console.write("\\{c.args.length} \\{c.args.at_or(0, "?")} \\{c.k}")
`,
		"ctor_reassign_array",
		"2 q 7",
		{ js: true },
	);
});

describe("match on a string", () => {
	batch.test(
		"string literal patterns",
		`
func kind = (string name, out string) {
	return match name {
		case "pwd", "cd" -> "builtin"
		case "ls" -> "list"
		case _ -> "other"
	}
}

const name = "pwd".copy()
const r = match name {
	case "pwd" -> "ok"
	case _ -> "failed"
}
match "ls".copy() {
	case "cd" -> Console.write("cd ")
	case "ls" -> Console.write("ls ")
}
Console.write("\\{r} \\{kind("cd")} \\{kind("ls")} \\{kind("x".copy())}")
`,
		"match_string_literals",
		"ls ok builtin list other",
		{ js: true },
	);

	// The lowered match yields through a nested if whose arms store the
	// join slot themselves; the interpolation's temp free must not leave
	// clobbered registers to be stored over it (aarch64).
	batch.test(
		"an interpolated arm after a string test",
		`
func page = (string path, out string) {
	return match path {
		case "/", "/index.html" -> "home"
		case _ && path.starts_with("/hello/") -> "hi \\{path.substring(7, path.length)}"
		case _ -> "not found"
	}
}

const q = "zz"
const n = 3
const s = match n {
	case _ && q == "/" -> "home"
	case _ -> "n \\{q}"
}
Console.write("\\{page("/")}, \\{page("/hello/ann")}, \\{page("/x")}, \\{s}")
`,
		"match_string_interpolated_arm",
		"home, hi ann, not found, n zz",
		{ js: true },
	);
});

describe("List.at_or_null", () => {
	batch.test(
		"elements that own strings",
		`
mv struct Word {
	mv text = ""
	var is_op = false
}

struct Pt {
	var int x
}

var words = List<Word>()
var w = Word()
w.text = "hello".copy()
words.push(mv w)
var i = 0
while i < 3; i += 1 {
	const found = words.at_or_null(i)
	if found != null {
		Console.write(found.text)
	}
	if found == null {
		Console.write(" none")
	}
}
var pts = List<Pt>()
pts.push(Pt(3))
const q = pts.at_or_null(7)
if q == null {
	Console.write(" none2")
}
`,
		"at_or_null_owning",
		"hello none none none2",
		{ js: true },
	);
});

batch.test(
	"a function returning string[]",
	`
func layout_dirs = (out string[]) {
	return ["/bin", "/etc"]
}

const d = layout_dirs()
for s of d {
	Console.write(s)
}
Console.write(" \\{d.length}")
`,
	"return_string_array",
	"/bin/etc 2",
	{ js: true },
);

batch.test(
	"postfix ! propagation",
	`
error ParseError {
	case empty
	case bad(int at)
}

error IoError {
	case missing
}

func parse = (string s, out int ! ParseError) {
	if s.length == 0 {
		return ParseError.empty
	}
	if s == "x" {
		return ParseError.bad(3)
	}
	return s.length
}

func twice = (string s, out int ! ParseError) {
	const n = parse(s)!
	return n * 2
}

func check = (string s, out ! ParseError) {
	var _ = parse(s)!
}

func load = (string s, out int ! ParseError, IoError) {
	if s == "?" {
		return IoError.missing
	}
	return parse(s)! + 1
}

func show = (int ! ParseError r, out string) {
	return match r {
		case .ok(v) -> "ok \\{v}"
		case .fail(e) -> "fail"
	}
}

Console.write("\\{show(twice("abc"))} \\{show(twice(""))} ")
match check("") {
	case .ok -> Console.write("ok ")
	case .fail(e) -> Console.write("checkfail ")
}
match load("x") {
	case .ok(v) -> Console.write("ok \\{v}")
	case .fail(e) {
		match e {
			case .ParseError(pe) -> Console.write("parse")
			case .IoError(ie) -> Console.write("io")
		}
	}
}
match load("ab") {
	case .ok(v) -> Console.write(" ok \\{v}")
	case .fail(e) -> Console.write(" fail")
}
`,
	"postfix_propagate",
	"ok 6 fail checkfail parse ok 3",
	{ js: true },
);

batch.test(
	"a copy of a string parameter in an array literal",
	`
func arr = (string command, out int) {
	const a = ["-c", command.copy()]
	return a.length
}

const s = "echo".copy()
Console.write("\\{arr(s)} \\{s}")
`,
	"array_literal_mv_param",
	"2 echo",
	{ js: true },
);

// aarch64: the range loop's bound lived in a caller-saved register the loop
// body's inlined call (StringBuilder's grow → realloc) clobbered.
batch.test(
	"a range loop bound survives a call in the body",
	`
func tail = (List<string> lines, ref StringBuilder output, int count, out int) {
	var start = 0
	const len = lines.length
	if len > count {
		start = len - count
	}
	for n of start .. len {
		output.append_string_view(lines.at_or(n, ""))
		output.append('\\n')
	}
	return 0
}

var l = List<string>()
l.push("a".copy())
l.push("b".copy())
l.push("c".copy())
var res = StringBuilder()
var _ = tail(l, ref res, 2)
Console.write(res.to_string())
`,
	"range_bound_across_call",
	"b\nc\n",
	{ js: true },
);

test("a scalar ref parameter gets no field-set advice", () => {
	const parsed = parse_program(`
func flip = (ref bool in_word) {
	in_word = !in_word
}
var b = false
flip(ref b)
Console.write("\\{b}")
`);
	expect(parsed.errors).toEqual([]);
	expect(parsed.warnings.map((w) => w.message)).toEqual([]);
});

// C: a List's slab teardown called `<T>_destroy`, which for a struct with a
// user `#destroy` is that body alone, so the element's fields leaked.
batch.test(
	"list elements with a user #destroy free their fields",
	`
mv struct Res {
	mv name = ""

	func #destroy = (self) {
		Console.write("d")
	}
}

var l = List<Res>()
var r = Res()
r.name = "one".copy()
l.push(mv r)
Console.write("\\{l.length}")
`,
	"list_user_destroy_fields",
	"1d",
);

// aarch64: `bl b1` read the callee as the register b1.
batch.test(
	"functions named like registers",
	`
func b1 = (out int) {
	return 1
}

func x2 = (int a, out int) {
	return a + 2
}

Console.write("\\{b1()} \\{x2(3)}")
`,
	"register_named_functions",
	"1 5",
	{ js: true },
);

// JS: the constructor factory took every field in order, so `Pt(3)` set the
// defaulted `x` instead of the required `y`.
batch.test(
	"positional constructor arguments skip defaulted fields",
	`
struct Pt {
	var x = 0
	var int y
}

const p = Pt(3)
Console.write("\\{p.x} \\{p.y}")
`,
	"ctor_skips_defaults",
	"0 3",
	{ js: true },
);

batch.test(
	"a copy of a string parameter into a mv string parameter",
	`
func sink = (mv string s, out int) {
	return s.length
}

func pass = (string s, out int) {
	return sink(s.copy())
}

const p = "ls".copy()
Console.write("\\{pass(p)} \\{p}")
`,
	"mv_param_into_mv_param",
	"2 ls",
	{ js: true },
);

// `const f = one` typed the binding as a bare `func`: calls through it
// returned `func` (C called an undeclared `func_to_string`) and `g(2, 3)`
// was "too many parameters". It now takes the function's signature, as the
// annotated `func (out int) f = one` does.
batch.test(
	"an inferred binding of a named function",
	`
func one = (out int) {
	return 1
}

func add = (int a, int b, out int) {
	return a + b
}

func twice = (func (out int) f, out int) {
	return f() + f()
}

const f = one
const g = add
const v = f()
Console.write("\\{v} \\{f()} \\{g(2, 3)} \\{twice(f)}")
`,
	"inferred_func_binding",
	"1 1 5 2",
	{ js: true },
);

// JS: a func binding's stamped type is its return type, so `h = two`
// int-wrapped the function (`BigInt.asIntN(64, two)`) and threw.
batch.test(
	"reassigning a func binding to another function",
	`
func one = (out int) {
	return 1
}

func two = (out int) {
	return 2
}

var func (out int) h = one
var k = one
h = two
k = two
Console.write("\\{h()} \\{k()}")
`,
	"func_binding_reassign",
	"2 2",
	{ js: true },
);

describe("builtin_int_stringable_gaps", () => {
	/**
	 * Stringable gaps (same class as the uint32 split-link gap): core defined
	 * primitive structs for `int8`/`uint8`/`int64`/`uint64`/`uint32` (etc.) with
	 * raw `to_string` bodies, but had no `int16.nm`, `uint16.nm`, or `int32.nm` —
	 * so interpolation of those types emitted a call to `int16_to_string` (etc.)
	 * that existed nowhere and failed to link. Fixed by adding the three `.nm`
	 * files (Stringable/Hashable/Equatable with snprintf bodies), following the
	 * `int8.nm`/`uint8.nm`/`uint32.nm` templates.
	 */

	batch.test(
		"int16/uint16/int32 interpolate via Stringable (both backends)",
		`
import System

pub func main = () {
	var int16 a = -12345
	var uint16 b = 65535
	var int32 c = -2000000000
	Console.write("\\{a} \\{b} \\{c}\\n")
}
`,
		"builtin_int16_uint16_int32_to_string",
		"-12345 65535 -2000000000\n",
		{ raw: true },
	);
});

describe("const_local_collision_gaps", () => {
	// A `const <name> = <literal>` local inside a function is lowered by the
	// aarch64 backend as a FILE-SCOPE `.quad` label named after the variable —
	// not as a stack slot. Two functions that each declare a same-named const
	// local therefore collide at assembly time ("symbol 'z' is already
	// defined"), and even a single such function can collide with a user global
	// of the same name. The C backend lowers the same program correctly.
	//
	// Found by the differator port: `span_of_group` and `group_first_moved`
	// both used `const z = 0` as a literal-0 stand-in for a bounds-guarded
	// `.at(z)` (the bounds checker rejects `.at(0)` on a runtime-length list),
	// and `nomen test --arch aarch64` failed to assemble the test binary.

	describe("const local with literal initializer: remaining gaps", () => {
		batch.test(
			"same-named const locals in two functions must not collide at assembly",
			`import System

func first_zero = (int n, out int) {
	const z = 0
	if z < n {
		return 100 + z
	}
	return z
}

func second_zero = (int n, out int) {
	const z = 0
	if z < n {
		return 200 + z
	}
	return z
}

pub func main = () {
	Console.write_line("\\{first_zero(1)} \\{second_zero(1)}")
}
`,
			"gap_const_local_collision",
			"100 200\n",
			{ raw: true },
		);
	});
});

describe("objc_keyword_identifier_gaps", () => {
	// On macOS the C backend emits Objective-C (`.m`) and compiles with
	// `-framework ... -lobjc`. A user local named `id` — a perfectly ordinary
	// identifier in Nomen — collides with ObjC's `id` type: the generated
	// auto-free emits `free(id);`, and clang rejects it with
	// `error: unexpected type name 'id': expected expression`. The aarch64
	// backend (`.s`, assembled) is unaffected.
	//
	// Found by the differator port's benchmark harness (`src/bench.nm` used a
	// `const string id` for the fixture id): the build failed at link with the
	// clang error above. The compiler should either reserve ObjC keywords for
	// the darwin/.m target or mangle emitted identifiers that collide with them
	// (the same treatment C compilers give, say, `bool` in C89 interop).

	describe("ObjC keyword identifiers in .m output: remaining gaps", () => {
		batch.test(
			"a local named 'id' must build and run on the C (ObjC) backend",
			`import System

pub func main = () {
	var string id = "fixture-42"
	Console.write_line(id)
}
`,
			"gap_objc_id_local",
			"fixture-42\n",
			{ raw: true },
		);
	});
});

describe("wide_struct_list_param_gaps", () => {
	// A multi-field value struct with a `string` field, stored in a List and
	// passed to a function as a PARAMETER, is unsound when the callee loops
	// `.at(i)` → copies the struct → reads the string field → passes it to
	// another function:
	//
	// - under the audit leak detector BOTH backends LEAK one allocation per
	//   element (the Buffer slot's own copy is never freed — `units 15` leaks
	//   16 allocations),
	// - in a plain (non-audit) build the C backend SIGSEGVs outright on
	//   real-world-sized inputs.
	//
	// A ONE-field struct (`struct { var string text }`) does NOT reproduce —
	// the multi-field (T_SIZE > 8, memcpy'd element) shape is required.
	//
	// Found by the differator port: `combined`'s mv detection builds a
	// `List<LineUnit>` (7 fields incl. a string), passes it by ref, and its
	// first phase copies each unit out and normalizes `u.text` — every
	// real-world-sized input crashed on the C backend while the tiny unit tests
	// (single-line changes) passed. Bisected to this shape via a phase-gated
	// build; see differator/nomen/FINDINGS 4.md.

	describe("multi-field struct element list as a parameter: remaining gaps", () => {
		batch.test(
			"callee looping at() over a param List<wide struct> keeps memory sound",
			`import System

func part_of = (string text, int start, int end, out string) {
	var sb = StringBuilder()
	var int i = start
	if i < 0 {
		i = 0
	}
	while i < end && i < text.length {
		sb.append_char(text.at(i))
		i += 1
	}
	return sb.to_string()
}

func normalize2 = (string text, out string) {
	if text.length > 18 {
		return part_of(text, 0, 18)
	}
	return text
}

pub mv struct NS {
	var side = 0
	mv text = ""
	var index = 0
	var length = 0
	var line = 0
	var diff_index = 0
	var moved = false
}

func build_norm = (List<NS> units, out List<string>) {
	var List<string> norm = List<string>()
	var k = 0
	while k < units.length {
		var NS u0 = units.at(k)
		var string t0 = u0.text.copy()
		norm.push(normalize2(t0))
		k += 1
	}
	return norm
}

pub func main = () {
	var string src = ""
	var int q = 0
	while q < 300 {
		src = src + "abcdefghijklmnopqrst"
		q += 1
	}
	var List<NS> units = List<NS>()
	var int i = 0
	var int next = 0
	while i < 300 {
		next = i + 20
		var u = NS()
		u.text = part_of(src, i, next)
		u.side = i
		units.push(mv u)
		i = next
	}
	Console.write_line("units \\{units.length} norm \\{build_norm(units).length}")
}
`,
			"gap_wide_struct_list_param",
			"units 15 norm 15\n",
			{ raw: true },
		);
	});
});

describe("method_string_field_gaps", () => {
	// A free function assigning a string parameter to a class field through a
	// `ref` param gets the ownership-normalized lowering (`_nomen_strfield`:
	// strdup the incoming value, free the displaced one). The same assignment
	// written as a STRUCT METHOD on `self` does not — the C backend emits a bare
	// `self->current = name;`, so the mv field ends up holding a borrow: a
	// rodata literal at the call site, or a caller-owned heap string. The
	// auto-generated #destroy then frees it — an invalid free (SIGABRT) for the
	// literal, a double free (SIGTRAP) for the heap string.
	//
	// This is the bug behind every `nomen test --arch c` run reporting
	// "test binary exited abnormally (signal SIGABRT)" AFTER all tests pass:
	// Tester.begin_test does `self.current = name` (core/System/Test.nm), the
	// generated harness main destroys the Tester at exit, and Tester_destroy
	// frees the borrowed test name. The aarch64 backend lowers the same method
	// correctly (exit 0), so these tests fail on the c arch only.

	describe("struct-method string-field assignment: remaining gaps", () => {
		// The Tester done record's trailing field is a wall-clock nanoseconds
		// measurement — nondeterministic across runs, which flapped the TRACKED
		// cache artifact (test/out/**/output.txt) on every codegen change.
		// Canonicalize it to 0 for the cache; the fresh-run assertion still sees
		// raw stdout, and the prefix expectation is unaffected by the rewrite.
		const stabilize_tester_timing = (stdout: string): string =>
			stdout.replace(
				/^((?:\\nomen\|done\|(?:[^|\n]*\|){3}))\d+(\n)/gm,
				(_m, p1, p2) => `${p1}0${p2}`,
			);

		// #1 — a literal argument: the field holds a pointer into rodata, and
		// Holder_destroy's free() aborts at scope exit.
		batch.test(
			"method assigning a string parameter to a self field must not free the borrow on destroy",
			`import System

pub mv struct Holder {
	mv string current = ""

	pub func set_it = (ref self, string name) {
		self.current = name.copy()
	}
}

pub func main = () {
	var Holder h = Holder()
	h.set_it("hello")
	Console.write_line(h.current)
}
`,
			"gap_method_string_field_literal",
			"hello\n",
			{ raw: true },
		);

		// #2 — a heap-string argument (a function-call result the caller also
		// frees): destroy's free() collides with the call-site cleanup.
		batch.test(
			"method assigning a heap string parameter to a self field must not double-free",
			`import System

pub mv struct Holder {
	mv string current = ""

	pub func set_it = (ref self, string name) {
		self.current = name.copy()
	}
}

pub func main = () {
	var Holder h = Holder()
	h.set_it(42.to_string())
	Console.write_line(h.current)
}
`,
			"gap_method_string_field_heap",
			"42\n",
			{ raw: true },
		);

		// #3 — the end-to-end Tester shape: exactly what the `nomen test`
		// harness generates (begin_test with a literal name, expect, end_test,
		// destroy at main exit). Expected output is the record prefix up to the
		// nondeterministic ns field of the done record.
		test("the Tester harness (begin_test/expect/end_test + destroy) exits cleanly", async () => {
			const input = `import System
import System::Test

pub func main = () {
	var Tester t = Tester()
	t.begin_test("demo")
	t.expect(1 == 1, "ok")
	t.end_test()
	Console.write_line("done")
}
`;
			await build_and_check_output(
				input,
				"gap_tester_begin_test_destroy",
				"\\nomen|start|demo\n\\nomen|done|demo|1|0|",
				true,
				{},
				{ normalize_output: stabilize_tester_timing },
			);
		});
	});
});

describe("op_overload_literal_operand_bug", () => {
	// BUG: on the C backend, calling an overloaded operator with a freshly-
	// constructed struct (a literal / rvalue) as an operand emits invalid C:
	// `a = M_add(&a, &M_init(5));` — "cannot take the address of an rvalue".
	//
	// Passing a *variable* operand (`a + b`) works fine on both backends; only a
	// struct-literal operand breaks C codegen. aarch64 is unaffected. The fix is
	// to spill the rvalue operand to a temporary before taking its address.

	describe("operator overload struct-literal operand (C backend) bug", () => {
		batch.test(
			"overload with struct literal right operand compiles and runs",
			`
struct M {
	var int c
	func #op_add = (self, M other, out M) {
		return M(self.c + other.c)
	}
	func to_string = (self, out string) {
		return "\\{self.c}"
	}
}
var M a = M(1)
a = a + M(5)
Console.write("\\{a}")
`,
			"op_overload_literal_operand_bug",
			"6",
		);
	});
});

describe("forward_reference_bug", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	// Regression test for the forward-reference bug.
	//
	// A struct's method return type is declared with `out`. Previously,
	// check_block_node checked statements in source order, so a struct defined
	// textually AFTER a function that calls it (which is always the case for
	// library structs, since library source is appended after user code) had its
	// methods checked after the caller -- leaving the return type unknown and
	// producing "unknown value ..." errors.
	//
	// The fix: check type definitions (struct/trait/enum/bitset) before functions
	// in each block, so method return types are resolved before any caller is
	// checked. Both orderings below now compile and run identically.

	describe("forward references", () => {
		const MAIN = `
pub func main = () {
    var Thing t = Thing()
    var int x = t.make(7)
    Console.write("\\{x}\\n")
}
`;
		const STRUCT = `
struct Thing {
    var int n = 0
    func make = (ref self, int v, out int) {
        self.n = v
        return self.n
    }
}
`;

		test("struct defined before use compiles and runs", async () => {
			const parsed = parse(`import System\n${STRUCT}${MAIN}`, system, undefined, {
				arch: "aarch64",
			});
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64", audit: true });
			await check_output("forward_ref_before", result, "7\n", { arch: "aarch64", audit: true });
		});

		test("struct defined after use (forward reference) compiles and runs", async () => {
			const parsed = parse(`import System\n${MAIN}${STRUCT}`, system, undefined, {
				arch: "aarch64",
			});
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64", audit: true });
			await check_output("forward_ref_after", result, "7\n", { arch: "aarch64", audit: true });
		});
	});
});

describe("tuple_computed_elements_bug", () => {
	// Regression coverage for a fixed bug: a tuple literal whose elements are
	// computed expressions (not simple parameter references or literals) used to
	// produce the wrong value for every element after the first
	// (`return [a + 1, a + 2]` for a = 10 yielded t._1 == 1 instead of 12).
	// Fixed at some point before Sep 2026 (all shapes below pass on both
	// backends); these tests pin the correct behavior.

	describe("tuple computed elements", () => {
		batch.test(
			"tuple of computed expressions keeps correct values",
			`
func make = (int a, out [int, int]) {
	return [a + 1, a + 2]
}
const t = make(10)
Console.write("\\{t._0} \\{t._1}")
`,
			"tuple_computed_elems_bug",
			"11 12",
		);

		batch.test(
			"tuple of division/modulo expressions keeps correct values",
			`
func split = (int total, out [int, int]) {
	return [total / 100, total % 100]
}
const t = split(500)
Console.write("\\{t._0} \\{t._1}")
`,
			"tuple_divmod_elems_bug",
			"5 0",
		);
	});
});

describe("struct_return_call_corruption", () => {
	// Struct-returning functions corrupted params/locals after calls:
	//   - `return R(a, b)` (a struct constructor) stored its string arguments raw,
	//     but the callee's scope-exit reclaim freed a heap local whose bytes the
	//     returned field still borrowed — a use-after-free ("read back
	//     corrupted"). The return boundary now normalizes constructor returns.
	//   - C freed a `var string t = param` local without dup'ing it, releasing the
	//     caller's storage. Such a borrow-initialized local is now borrow-only.
	// Covered on both backends with the audit allocator on.

	describe("struct-returning functions and string params/locals", () => {
		batch.test(
			"constructor return with a heap local string",
			`
mv struct R {
	var int a
	mv string b
}

func no_loop = (string s, out R) {
	var out_s = s.copy()
	return R(1, mv out_s)
}

func with_call = (string s, out R) {
	var out_s = s.to_string()
	return R(1, mv out_s)
}

var a = no_loop("xy")
Console.write("no_loop a=\\{a.a} b=\\{a.b}\\n")
var b = with_call("xy")
Console.write("with_call a=\\{b.a} b=\\{b.b}\\n")
`,
			"struct_return_string_local",
			"no_loop a=1 b=xy\nwith_call a=1 b=xy\n",
		);

		batch.test(
			"string local initialized from a parameter survives scope exit",
			`
func f = (string s, out int) {
	var t = s.copy()
	var u = t.copy()
	Console.write("t=\\{t} u=\\{u}\\n")
	return t.length
}

Console.write("r=\\{f("hi")}\\n")
`,
			"string_local_from_param",
			"t=hi u=hi\nr=2\n",
		);
	});
});

describe("string compound assignment", () => {
	batch.test(
		"+= concatenates and frees the displaced string",
		`
mv struct Log {
	mv text = ""

	func add = (ref self {text}, string s) {
		self.text += s
		self.text += "|"
	}
}

var s = ""
s += "a"
s += "b\\{1}"
var i = 0
while i < 3; i += 1 {
	s += "-"
}
var r = "ab"
r *= 2
var l = Log()
l.add("x")
l.add("y")
Console.write(s + l.text + r)
`,
		"string_plus_assign",
		"ab1---x|y|abab",
		{ js: true },
	);

	test("operators a string doesn't have are errors", () => {
		for (const body of ['s -= "a"', 's = s - "a"', "s = s % 2"]) {
			const parsed = parse_program(`
var s = "ab"
${body}
Console.write_line(s)
`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				`No operator ${body.includes("%") ? "%" : "-"} defined for type string`,
			]);
		}
	});
});

describe("leaving a loop early", () => {
	batch.test(
		"break and continue free an enum local's payload",
		`
mv error ReqError {
	case closed
	case bad(string why)
}

func next = (int n, out string ! ReqError) {
	if n == 3 {
		return .bad("odd \\{n}")
	}
	if n > 6 {
		return .closed
	}
	return "/p\\{n}"
}

var i = 0
while i < 8; i += 1 {
	const r = next(i)
	if i == 3 {
		continue
	}
	if i == 5 {
		break
	}
}
var seen = 0
var j = 0
while j < 8; j += 1 {
	const v = next(j) !! continue
	seen += v.length
}
var k = 3
while k < 8; k += 1 {
	const v = next(k) !! break
	seen += 100
}
Console.write("\\{seen}")
`,
		"loop_exit_enum_payload",
		"18",
		{ js: true },
	);

	// A user function named like an unexported System helper (`hex_digit`
	// in Text/Hex.nm, `json_skip_value` in Text/Json.nm) was rejected as
	// "Can't access private function" / "Function already declared". Each
	// side now resolves its own, and the library one gets its own symbol.
	batch.test(
		"user names can reuse System's private helper names",
		`
mv struct Cfg {
	mv name = ""
}

func hex_digit = (char c, out int) {
	return c as int - 48
}

func json_skip_value = (string s, out int) {
	return s.length
}

var cfg = Cfg()
json_decode_into("{\\"extra\\": [1, 2], \\"name\\": \\"x\\"}", ref cfg)
Console.write("\\{hex_digit('7')} \\{json_skip_value("abc")} \\{Hex.encode("\\xAB")} \\{cfg.name}")
`,
		"user_shadows_library_private",
		"7 3 ab x",
		{ js: true },
	);

	// An escaped quote right before an interpolation (`"a\"\{app}"`) left a
	// head fragment ending in `"`, which the parser took for a whole string
	// literal ("Expected )"). Same for a `\"` between two interpolations.
	batch.test(
		"escaped quote directly before an interpolation",
		`
const app = "x"
Console.write("a\\"\\{app}|\\{app}\\"\\{app}\\"|\\\\\\"\\{app}\\\\")
`,
		"escaped_quote_before_interp",
		'a"x|x"x"|\\"x\\',
		{ audit: true, js: true },
	);

	// The first `Process.run` sat inside an `if`: its Result mono was made in
	// the branch's cloned scope (kept only in the root), and the method's
	// return type now named it, so a later `!!` / `match` couldn't find it
	// ("'Result_ProcessOutput_ProcessError' is not a result type").
	batch.test(
		"a result mono first made inside a branch",
		`
func first = (bool go) {
	if go {
		var _ = Process.run("true", [])
	}
}

func said = (out string) {
	const r = Process.run("echo", ["hi"]) !! ProcessOutput()
	return r.stdout.trim()
}

func code = (out int) {
	const c = match Process.run("true", []) {
		case .ok(o) -> o.exit_code
		case .fail(_) -> -1
	}
	return c
}

first(true)
Console.write("\\{said()} \\{code()}")
`,
		"result_mono_from_branch",
		"hi 0",
		{ js: true },
	);

	// A `ref def` bound inside a loop left `def` in the per-function ref
	// sets, so a later plain `def` was treated as a pointer: `def->tag` on a
	// struct value in C, a garbage deref on aarch64.
	batch.test(
		"a ref binding's name reused by a later plain declaration",
		`
mv struct ErrorDef {
	mv tag = ""
	var status = 0
}

func pick = (ref List<ErrorDef> defs, int status, out string) {
	var best = -1
	var d = 0
	while d < defs.length; d += 1 {
		ref def = defs.at(d)
		if def.status == status {
			best = d
		}
	}
	var def = ErrorDef()
	def.tag = "Err\\{best}"
	return def.tag.copy()
}

var defs = List<ErrorDef>()
var i = 0
while i < 3; i += 1 {
	var e = ErrorDef()
	e.status = 400 + i
	defs.push(mv e)
}
Console.write(pick(ref defs, 401) + " " + pick(ref defs, 500))
`,
		"ref_name_reused_by_value",
		"Err1 Err-1",
		{ js: true },
	);

	// A function's `out List<ErrorDef>` return type was specialized while the
	// structs were still being gathered, before ErrorDef's inferred
	// `List<Matcher>` field had a type: Buffer<ErrorDef>'s raw strides used a
	// 32-byte slot for a 64-byte struct.
	batch.test(
		"copy an mv struct with a nested list out of a list",
		`
mv struct Matcher {
	var status = 0
	mv body_values = List<string>()
}

mv struct ErrorDef {
	mv tag = ""
	mv matchers = List<Matcher>()
}

func make_defs = (out List<ErrorDef>) {
	var ds = List<ErrorDef>()
	var i = 0
	while i < 3; i += 1 {
		var d = ErrorDef()
		d.tag = "t\\{i}"
		var m = Matcher()
		m.body_values.push("v\\{i}")
		d.matchers.push(mv m)
		ds.push(mv d)
	}
	return ds
}

var ds = make_defs()
const def = ds.at_or_panic(1)
const m = def.matchers.at_or_panic(0)
Console.write(def.tag.copy() + " " + m.body_values.at_or_panic(0))
`,
		"nested_list_copy_out",
		"t1 v1",
	);

	// Overload resolution saw an unchecked `a.b` / `a.f()` argument as
	// untyped and fell to the last overload, `append(char)`.
	batch.test(
		"append picks the overload for a field or call-result argument",
		`
mv struct V {
	mv text = ""

	func shout = (self, out string) {
		return self.text + "!"
	}
}

var v = V()
v.text = "abc".copy()
const s = "hello world"
const n = s.length
var sb = StringBuilder()
sb.append(v.text)
sb.append(s.substring(0, 5))
sb.append(v.shout())
sb.append(v.text.length)
sb.append(n)
Console.write(sb.to_string())
`,
		"append_access_overload",
		"abchelloabc!311",
		{ js: true },
	);

	// An unchecked operation argument (`i - k`) was untyped too, and fell to
	// `append(char)`: "Type mismatch in param: int (expected char)".
	batch.test(
		"append picks the int overload for an arithmetic argument",
		`
const i = 3
const k = 2
var sb = StringBuilder()
sb.append(i * 7919 - k * 104729)
sb.append(",")
sb.append(-9223372036854775807 - 1)
sb.append(",")
sb.append((i + k) * 2)
Console.write(sb.to_string())
`,
		"append_operation_overload",
		"-185701,-9223372036854775808,10",
		{ js: true },
	);

	// A generic struct's method checked per instantiation: `ref out T`
	// returns lend (no element copy, no parameter transfer).
	batch.test(
		"ref out returns in a generic struct over an owning type",
		`
mv struct Name {
	mv text = ""
}

mv struct Holder<T> {
	mv items = List<T>()

	func first = (self, ref out T) {
		return self.items.at_or_panic(0)
	}

	func pick = (self, T fallback, ref out T) {
		if self.items.length > 0 {
			return self.items.at_or_panic(0)
		}
		return fallback
	}
}

var h = Holder<Name>()
var n = Name()
n.text = "a".copy()
h.items.push(mv n)
var other = Name()
other.text = "b".copy()
Console.write(h.first().text + h.pick(other).text)
`,
		"generic_ref_out",
		"aa",
	);

	// A var assigned in a loop body kept its pre-loop facts after the loop
	// (the body is checked in a clone), so `best` stayed pinned at -1 and the
	// guarded `defs.at(best)` was "not satisfied".
	batch.test(
		"a loop-updated index proves through a guard after the loop",
		`
func pick = (ref List<int> codes, int want, out int) {
	var best = -1
	var d = 0
	while d < codes.length; d += 1 {
		if codes.at(d) == want {
			best = d
		}
	}
	if best < 0 || best >= codes.length {
		return -1
	}
	return codes.at(best)
}

var codes = List<int>()
codes.push(400)
codes.push(404)
var last = -1
for c of codes {
	last = c - 403
}
Console.write("\\{pick(ref codes, 404)} \\{pick(ref codes, 500)}")
if last >= 0 && last < codes.length {
	Console.write(" \\{codes.at(last)}")
}
`,
		"loop_updated_guard",
		"404 -1 404",
		{ js: true },
	);

	test("a loop-updated index is not proven without a guard", () => {
		const parsed = parse_program(`
var codes = List<int>()
codes.push(1)
var best = -1
var d = 0
while d < codes.length; d += 1 {
	best = d
}
Console.write("\\{codes.at(best)}")
`);
		// (`best` is known to be at least -1, which isn't enough.)
		expect(parsed.errors.map((e) => e.message.split("\n")[0])).toEqual([
			"Parameter constraint not satisfied: i",
		]);
	});

	batch.test(
		"a recursive mv struct holding a List of itself compiles",
		`
mv struct Value {
	var n = 0
	mv items = List<Value>()
}

var v = Value()
var c = Value()
c.n = 2
v.items.push(mv c)
for x of v.items {
	Console.write("\\{v.items.length} \\{x.n}")
}
`,
		"recursive_mv_list",
		"1 2",
		{ js: true },
	);

	batch.test(
		"a field typed by a static factory call is known before the struct",
		`
func show = (ref Page pages, out int) {
	return pages.input.n
}

var pages = Page()
Console.write("\\{show(ref pages)}")

mv struct Page {
	pub mv input = Value.object()
}

mv struct Value {
	var n = 0

	pub func object = (mv out Value) {
		var v = Value()
		v.n = 7
		return v
	}
}
`,
		"factory_field_type",
		"7",
		// Alone: it reads a file-scope global from a function declared above it, and a
		// shared program would wrap the global in a function.
		{ js: true, alone: true },
	);

	batch.test(
		"a custom #init with mv and ref params reads the ref param",
		`
mv struct Value {
	mv text = ""
	mv kids = List<string>()
}

mv struct Operation {
	mv name = ""
}

mv struct Step {
	mv op = Operation()
	var count = 0
	mv label = "x"

	pub func #init = (ref self, mv Operation op, ref Value input) {
		self.op = mv op
		self.count = input.kids.length
		self.label = input.text.copy()
	}
}

var op = Operation()
op.name = "get".copy()
var v = Value()
v.text = "hello".copy()
v.kids.push("k".copy())
const s = Step(mv op, ref v)
Console.write(s.op.name + " " + s.label + " \\{s.count}")
`,
		"init_mv_ref_params",
		"get hello 1",
		{ js: true },
	);

	batch.test(
		"an enum field of an embedded struct is typedef'd before a hoisted header body",
		`
struct Outer {
	var inner = Inner()
	var n = 1
}

func make = (out Outer) {
	return Outer()
}

struct Inner {
	var kind = Kind.b
}

enum Kind {
	case a
	case b
}

const o = make()
if o.inner.kind == Kind.b {
	Console.write("b \\{o.n}")
}
`,
		"enum_field_header_order",
		"b 1",
		{ js: true },
	);

	batch.test(
		"returning a nullable struct call forwards its null-ness",
		`
mv struct V {
	var n = 0
	mv text = ""

	pub func a = (self, view string p, int k, out V?) {
		if k > 0 {
			var v = V()
			v.n = k + p.length
			return v
		}
		return null
	}

	pub func b = (self, view string d, int k, out V?) {
		const p = "/" + d.to_string()
		return self.a(p, k)
	}
}

func c = (int k, out V?) {
	const v = V()
	return v.b("x", k)
}

const v = V()
const hit = v.b("x", 1)
if hit != null {
	Console.write("hit \\{hit.n} ")
}
const miss = c(0)
if miss == null {
	Console.write("miss ")
}
const hit2 = c(2)
if hit2 != null {
	Console.write("hit \\{hit2.n}")
}
`,
		"nullable_call_return",
		"hit 3 miss hit 4",
		{ js: true },
	);

	batch.test(
		"a generic global read from a method is a file-scope global",
		`
import System

pub var events = List<string>()

struct Tracker {
	var n = 0

	pub func add = (self) {
		events.push("x")
	}
}

pub func main = () {
	const t = Tracker()
	t.add()
	t.add()
	Console.write("\\{events.length}")
}
`,
		"generic_global_from_method",
		"2",
		// Alone: file-scope globals, which a shared program wraps in a function.
		{ raw: true, alone: true },
	);

	batch.test(
		"string ordering compares bytes, not pointers",
		`
const b = "banana".copy()
const a = "apple".copy()
const c = "app".copy()
var seen = ""
if a < b {
	seen = seen + "1"
}
if !(b < a) {
	seen = seen + "2"
}
if c < a && a > c {
	seen = seen + "3"
}
if b >= b && a <= a && !(a < a) {
	seen = seen + "4"
}
if "ab" < "b" {
	seen = seen + "5"
}
Console.write(seen)
`,
		"string_ordering",
		"12345",
		{ js: true },
	);

	test("mv of a case binding over a named scrutinee is refused", () => {
		const parsed = parse_program(`
mv struct Res {
	mv text = ""
}

error RunError {
	case failed
}

func run = (int n, out Res ! RunError) {
	if n < 0 {
		return RunError.failed
	}
	var r = Res()
	r.text = "hi".copy()
	return r
}

func take = (mv Res r, out int) {
	return r.text.length
}

func go = (int n, out int) {
	const x = run(n)
	match x {
		case .ok(res) {
			return take(mv res)
		}
		case .fail(e) {
			return -1
		}
	}
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"'res' borrows its payload from 'x', which still owns it, so it cannot be moved --> pass 'res.copy()'",
		]);
	});

	batch.test(
		"a copied case binding moves into a call without a double free",
		`
mv struct Res {
	mv text = ""
}

error RunError {
	case failed
}

func run = (int n, out Res ! RunError) {
	if n < 0 {
		return RunError.failed
	}
	var r = Res()
	r.text = "hi".copy()
	return r
}

func take = (mv Res r, out int) {
	return r.text.length
}

func go = (int n, out int) {
	const x = run(n)
	match x {
		case .ok(res) {
			return take(res.copy())
		}
		case .fail(e) {
			return -1
		}
	}
}

Console.write("\\{go(1)} \\{go(-1)}")
`,
		"case_binding_copy_arg",
		"2 -1",
		{ js: true },
	);

	// self + 3 fat strings + 2 bools: the arguments spill past x7.
	batch.test(
		"a nine-register auto-init builds in every call shape",
		`
pub mv struct OptionDef {
	pub mv string name
	pub mv string default_value
	pub mv string env
	pub var bool required
	pub var bool secret
}

func env_of = (view string n, out string) {
	return "E_" + n.to_string()
}

func make = (view string name, view string d, view string env, bool r, bool s, mv out OptionDef) {
	return OptionDef(name.to_string(), d.to_string(), env.to_string(), r, s)
}

pub mv struct Spec {
	pub mv options = List<OptionDef>()

	pub func add = (ref self, view string name, int k) {
		if k > 0 {
			self.options.push(OptionDef(name.to_string(), "", env_of(name), k > 1, k > 2))
		}
		var i = 0
		while i < k; i += 1 {
			self.options.push(OptionDef("\\{name}\\{i}", "d".copy(), env_of(name), i == 0, false))
		}
		const d = OptionDef(name.to_string(), "\\{name}-default", "U".copy(), false, true)
		self.options.push(mv d)
	}
}

var s = Spec()
s.add("api", 2)
s.options.push(make("m", "d", "e", false, true))
for o of s.options {
	Console.write(o.name + "=" + o.default_value + "/" + o.env + " ")
}
`,
		"nine_register_auto_init",
		"api=/E_api api0=d/E_api api1=d/E_api api=api-default/U m=d/e ",
		{ js: true },
	);

	batch.test(
		"rebinding an mv local while walking a boxed tree",
		`
mv struct Node {
	mv text = ""
	mv items = List<Box<Node>>()
	mv keys = List<string>()

	pub func set = (ref self, view string key, mv Node v) {
		self.keys.push(key.to_string())
		self.items.push(Box<Node>(mv v))
	}

	pub func index_of = (self, view string key, out int) {
		var i = 0
		while i < self.keys.length; i += 1 {
			if self.keys.at(i) == key {
				return i
			}
		}
		return -1
	}

	pub func deep_copy = (self, out Node) {
		var v = Node()
		v.text = self.text.copy()
		var i = 0
		while i < self.keys.length; i += 1 {
			v.keys.push(self.keys.at_or_panic(i).copy())
		}
		i = 0
		while i < self.items.length; i += 1 {
			ref b = self.items.at_or_panic(i)
			v.items.push(Box<Node>(b.deep_copy()))
		}
		return v
	}

	pub func get = (self, view string key, out Node?) {
		const at = self.index_of(key)
		if at < 0 || at >= self.items.length {
			return null
		}
		ref b = self.items.at_or_panic(at)
		return b.deep_copy()
	}
}

func at_pointer = (Node v, view string pointer, out Node?) {
	const p = pointer.to_string()
	if !p.starts_with("/") {
		return null
	}
	var cur = v.deep_copy()
	var start = 1
	while start <= p.length {
		var end = p.index_of_from("/", start)
		if end < 0 {
			end = p.length
		}
		const step = p.substring(start, end)
		const next = cur.get(step) ?? return null
		cur = mv next
		start = end + 1
	}
	return cur
}

func first_text = (ref Node v, ref List<string> ptrs, out string) {
	for ptr of ptrs {
		const x = at_pointer(v, ptr)
		if x != null {
			return x.text.copy()
		}
	}
	return "none".copy()
}

var leaf = Node()
leaf.text = "deep".copy()
var inner = Node()
inner.set("c", mv leaf)
var mid = Node()
mid.set("b", mv inner)
var root = Node()
root.set("a", mv mid)
var ptrs = List<string>()
ptrs.push("/a/zz".copy())
ptrs.push("q".copy())
ptrs.push("/a/b/c".copy())
Console.write(first_text(ref root, ref ptrs) + " ")
var none = List<string>()
none.push("/x/y".copy())
Console.write(first_text(ref root, ref none))
`,
		"rebind_mv_tree_walk",
		"deep none",
		{ js: true },
	);

	// Crashed (free 0x1) on aarch64 when `find` forwarded a null `lookup`
	// as a value (fixed with the nullable-call-return forwarding).
	batch.test(
		"a recursive walk with early returns over a forwarded nullable lookup",
		`
mv struct Shape {
	var list = false
	mv names = List<string>()
	mv targets = List<string>()
	mv sensitive = List<bool>()
}

mv struct Model {
	mv ids = List<string>()
	mv shapes = List<Shape>()

	pub func find = (self, view string id, out Shape?) {
		return self.lookup(id)
	}

	pub func lookup = (self, view string id, out Shape?) {
		var i = 0
		while i < self.ids.length; i += 1 {
			if self.ids.at(i) == id && i < self.shapes.length {
				ref s = self.shapes.at(i)
				var c = Shape()
				c.list = s.list
				var k = 0
				while k < s.names.length; k += 1 {
					c.names.push(s.names.at_or_panic(k).copy())
					c.targets.push(s.targets.at_or_panic(k).copy())
					c.sensitive.push(s.sensitive.at_or_panic(k))
				}
				return c
			}
		}
		return null
	}
}

func join_path = (view string prefix, view string name, out string) {
	if prefix.length == 0 {
		return name.to_string()
	}
	return prefix.to_string() + "." + name.to_string()
}

func sensitive_paths = (ref Model model, view string shape_id, view string prefix, int depth, ref List<string> found) {
	if depth > 8 {
		return
	}
	const shape = model.find(shape_id)
	if shape == null {
		return
	}
	var i = 0
	while i < shape.names.length; i += 1 {
		var wire = "".copy()
		wire = shape.names.at_or_panic(i).copy()
		var path = prefix.to_string()
		if !shape.list {
			path = join_path(prefix, wire)
		}
		if shape.sensitive.at_or_panic(i) {
			found.push(path.copy())
		} else {
			sensitive_paths(ref model, shape.targets.at_or_panic(i), path, depth + 1, ref found)
		}
	}
}

func add = (ref Model m, view string id, bool list, view string a, view string ta, bool sa, view string b, view string tb, bool sb) {
	var s = Shape()
	s.list = list
	s.names.push(a.to_string())
	s.targets.push(ta.to_string())
	s.sensitive.push(sa)
	s.names.push(b.to_string())
	s.targets.push(tb.to_string())
	s.sensitive.push(sb)
	m.ids.push(id.to_string())
	m.shapes.push(mv s)
}

var m = Model()
add(ref m, "Root", false, "user", "User", false, "token", "Str", true)
add(ref m, "User", false, "name", "Str", false, "keys", "Keys", false)
add(ref m, "Keys", true, "member", "Key", false, "x", "Nope", false)
add(ref m, "Key", false, "secret", "Str", true, "id", "Str", false)
var found = List<string>()
sensitive_paths(ref m, "Root", "", 0, ref found)
for f of found {
	Console.write(f + " ")
}
`,
		"recursive_early_return_walk",
		"user.keys.secret token ",
		{ js: true },
	);

	// "Unknown value: counter": root vars weren't hoisted like consts, so
	// a function above the declaration (or in a child-namespace file,
	// joined at its import line) couldn't see the global.
	batch.test(
		"a function above a root var reads and writes it",
		`
import System

func bump = (int by, out int) {
	counter += by
	if verbose {
		return counter + 1
	}
	return counter
}

pub func main = () {
	const a = bump(5)
	Console.write_line("\\{a} \\{counter}")
}

pub var counter = 10
var verbose = true
`,
		"root_var_hoisted",
		"16 15\n",
		// Alone: file-scope globals, which a shared program wraps in a function.
		{ raw: true, js: true, alone: true },
	);

	// List's type parameter `T` resolved to the program's struct, so
	// List, Array and Result failed to check.
	batch.test(
		"a program type named T leaves System's generics alone",
		`
import System

mv struct T {
	mv string s
}

pub func main = () {
	var list = List<T>()
	list.push(T("a"))
	var names = List<string>()
	names.push("b")
	Console.write_line("\\{list.at_or_panic(0).s} \\{names.length}")
}
`,
		"type_named_t",
		"a 1\n",
		{ raw: true, js: true },
	);

	batch.test(
		"a nested type named T leaves System's generics alone",
		`
mv struct T {
	mv string s
}
var list = List<T>()
list.push(T("a"))
Console.write_line(list.at_or_panic(0).s)
`,
		"type_named_t_nested",
		"a\n",
	);

	// aarch64 emitted the global as a read-only .asciz label (bus error on
	// use), and C initialized it at file scope with a call (a clang
	// error).
	batch.test(
		"a root var string is read and reassigned from functions",
		`
import System

var label = "ab"
var other = 5.to_string()

func grow = () {
	label = label + "cd"
	label = label + "e"
}

pub func main = () {
	Console.write_line("\\{label.length} \\{label} \\{other}")
	grow()
	Console.write_line("\\{label.length} \\{label}")
	label = "lit"
	Console.write_line(label)
}
`,
		"root_var_string",
		"2 ab 5\n5 abcde\nlit\n",
		// Alone: file-scope globals, which a shared program wraps in a function.
		{ raw: true, js: true, alone: true },
	);

	// A program method named \`first\` was taken for the container borrow
	// accessor (the caller duplicated the returned name and leaked the
	// original), and aarch64 returns skipped the borrowed element's
	// deep-copied list.
	batch.test(
		"returning a copy of a nested list element frees everything",
		`
import System

mv struct Value {
	mv string name
	mv List<Value> kids

	pub func first = (self, out Value) {
		const c = self.kids.at_or_panic(0).copy()
		return c
	}

	pub func head = (self, out Value) {
		return self.kids.at_or_panic(0).copy()
	}
}

func first_of = (Value v, out Value) {
	return v.kids.at_or_panic(0).copy()
}

pub func main = () {
	var leaf = Value("leaf", List<Value>())
	var data = Value("data", List<Value>())
	data.kids.push(mv leaf)
	var root = Value("root", List<Value>())
	root.kids.push(mv data)
	const a = root.first()
	const b = root.head()
	const c = first_of(root)
	Console.write_line("\\{a.name} \\{b.name} \\{c.name} \\{a.first().name}")
}
`,
		"nested_copy_return",
		"data data data leaf\n",
		{ raw: true, js: true },
	);

	// C passed the \`nomen_view\` operand straight to \`string_add\`
	// (a clang error).
	batch.test(
		"a view string concatenates on C",
		`
import System

mv struct Holder {
	mv string msg
}

func mk = (view string name, out Holder) {
	return Holder("unknown message " + name)
}

func joined = (view string a, view string b, out string) {
	const s = a + "-" + b
	return s + a
}

pub func main = () {
	const h = mk("abc")
	Console.write_line(h.msg)
	Console.write_line(joined("x", "yz"))
}
`,
		"view_string_concat",
		"unknown message abc\nx-yzx\n",
		{ raw: true, js: true },
	);

	// aarch64 emitted \`mov x0, #1e300\` (an assembler error), and a
	// signed exponent with no decimal point (\`1e-1\`) didn't tokenize.
	batch.test(
		"exponent float literals build on every backend",
		`
import System

func half = (float x, out float) {
	return x / 2e0
}

pub func main = () {
	var f = 1e3
	f = f * 2e2 + -1e-1
	Console.write_line("\\{f:.1} \\{half(5e1):.1} \\{1e300 > 1e299} \\{2.5e-3:.4}")
}
`,
		"exponent_float_literals",
		"199999.9 25.0 true 0.0025\n",
		{ raw: true, js: true },
	);

	// serialize left control bytes raw (invalid JSON), the parsers dropped
	// the backslash of u/b/f escapes, and stringify wrote string nodes and
	// keys without any escaping.
	batch.test(
		"JSON escapes control characters and decodes \\u escapes",
		String.raw`
import System
import System::Text

pub func main = () {
	const esc = (27 as char).to_string()
	const raw = "a\"b\x5c" + esc + "[1m\tcafé"
	const s = Json.serialize(raw)
	Console.write_line(s)
	Console.write_line((Json.deserialize(s) == raw).to_string())
	const d = Json.deserialize("\"caf\x5cu00e9 \x5cud83d\x5cude00 \x5cb\x5cf\x5c/ \x5cu00 \x5cud83d!\"")
	Console.write_line(Json.serialize(d))
	var tree = JsonTree()
	const root = Json.parse("{\"k\": \"x\x5cu00e9\x5cud83d\x5cude00y\", \"c\": \"\x5cu001b\"}", ref tree)
	Console.write_line(Json.stringify(ref tree, root))
	const r2 = Json.parse("{\"q\x5c\"k\": \"a\x5c\"b\x5c\x5cc\x5cnd\"}", ref tree)
	Console.write_line(Json.stringify(ref tree, r2))
}
`,
		"json_control_escapes",
		String.raw`"a\"b\\\u001b[1m\tcafé"
true
"café 😀 \b\f/ u00 �!"
{"k":"xé😀y","c":"\u001b"}
{"q\"k":"a\"b\\c\nd"}
`,
		{ raw: true, audit: true, js: true },
	);

	// aarch64 returned a non-null garbage value when \`glue\` forwarded
	// \`classify\`'s null (fixed with the nullable-call-return forwarding).
	batch.test(
		"forwarding a null nullable struct keeps the null",
		`
import System

mv struct ApiError {
	mv string code
	mv string message
	var int status
}

func classify = (int status, view string body, out ApiError?) {
	if status >= 400 {
		return ApiError(body.to_string(), "bad", status)
	}
	return null
}

func glue = (int status, view string body, bool stripe, out ApiError?) {
	if stripe {
		return classify(status, body)
	}
	return null
}

pub func main = () {
	var i = 0
	while i < 2; i += 1 {
		const a = glue(200, "ok", true)
		const b = glue(404, "nf", true)
		const c = glue(500, "x", false)
		Console.write_line("\\{a == null} \\{b == null} \\{c == null}")
		if b != null {
			Console.write_line(b.code + " \\{b.status}")
		}
	}
}
`,
		"forward_null_nullable",
		"true false true\nnf 404\ntrue false true\nnf 404\n",
		{ raw: true, js: true },
	);

	// C destroyed \`*body\` before evaluating \`body.wrap(...)\`, which then
	// read freed fields (segfault).
	batch.test(
		"a ref struct param reassigned from its own method",
		`
import System

mv struct Value {
	mv string name
	mv List<string> tags

	pub func wrap = (self, view string tag, out Value) {
		var tags = List<string>()
		tags.push(self.name.copy())
		return Value(tag.to_string() + "(" + self.name + ")", mv tags)
	}
}

func unwrap = (ref Value body) {
	body = body.wrap("response")
	body = body.wrap("data")
}

pub func main = () {
	var root = Value("root", List<string>())
	unwrap(ref root)
	Console.write_line(root.name + " " + root.tags.at_or_panic(0))
}
`,
		"ref_param_self_reassign",
		"data(response(root)) response(root)\n",
		{ raw: true, js: true },
	);

	// \`self.keys.at_or_panic(i) == key\` leaked the copied string on every
	// iteration (the view-comparison path never freed an owned operand).
	batch.test(
		"an owned string temp compared with a view is freed",
		`
import System

mv struct Obj {
	mv keys = List<string>()

	pub func has = (self, view string key, out bool) {
		var i = 0
		while i < self.keys.length; i += 1 {
			if self.keys.at_or_panic(i) == key {
				return true
			}
		}
		return false
	}

	pub func misses = (self, view string key, out int) {
		var n = 0
		var i = 0
		while i < self.keys.length; i += 1 {
			if key != self.keys.at_or_panic(i).to_uppercase() {
				n += 1
			}
		}
		return n
	}
}

pub func main = () {
	var o = Obj()
	o.keys.push("alpha")
	o.keys.push("beta")
	Console.write_line("\\{o.has("beta")} \\{o.has("zeta")} \\{o.misses("BETA")}")
}
`,
		"view_cmp_owned_temp",
		"true false 1\n",
		{ raw: true, js: true },
	);

	// \`import System::Net\` linked System's HttpConnection, whose
	// \`HttpRequest\` uses then resolved to the program's own HttpRequest
	// ("Too many parameters for function: HttpRequest" inside System).
	batch.test(
		"a program's own type named like a System::Net type",
		`
import System
import System::Net

mv struct HttpRequest {
	mv string path
	var int tries
}

pub func main = () {
	const r = HttpRequest("/v1/x", 2)
	Console.write_line(r.path + " \\{r.tries}")
}
`,
		"user_type_shadows_net",
		"/v1/x 2\n",
		// Alone: a type shadowing one of System's needs a whole-program build.
		{ raw: true, js: true, alone: true },
	);

	// \`s.input = v.deep_copy()\` skipped the displaced-value destroy (only
	// free functions were classed as returning a fresh owned value).
	batch.test(
		"a method result stored into an mv field reclaims the old value",
		`
import System

mv struct Holder {
	mv input = Value()
}

mv struct Wrapper {
	mv input = Value()

	pub func #init = (ref self, Value input) {
		self.input = input.deep_copy()
	}
}

func run = (out int) {
	var s = Holder()
	var v = Value()
	v.text = "abc".copy()
	s.input = v.deep_copy()
	const w = Wrapper(v)
	return s.input.text.length + w.input.text.length
}

pub func main = () {
	Console.write_line("\\{run()}")
}

mv struct Value {
	mv text = ""

	pub func deep_copy = (self, out Value) {
		var r = Value()
		r.text = self.text.copy()
		return r
	}
}
`,
		"method_result_into_field",
		"6\n",
		{ raw: true, js: true },
	);

	// C: a global \`log\` / \`exp\` or a function \`dup\` was a
	// "redefinition of 'log' as different kind of symbol".
	batch.test(
		"user names that collide with libc symbols",
		`
import System

pub var log = List<string>()
var exp = 3

func note = (view string s) {
	log.push(s.to_string())
	exp += 1
}

func dup = (int x, out int) {
	return x * 2
}

func scan = (int time, view string open, out int) {
	var select = time * 2
	for random of 0 .. 3 {
		select += random
	}
	return select + open.length
}

pub func main = () {
	note("a")
	note("b")
	Console.write_line("\\{log.length} \\{exp} \\{dup(4)} \\{scan(1, "abc")}")
}
`,
		"libc_named_globals",
		"2 5 8 8\n",
		// Alone: file-scope globals named like libc symbols, which a shared program
		// wraps in a function.
		{ raw: true, js: true, alone: true },
	);

	batch.test(
		"an inlined float-returning call keeps its result",
		`import System

func two = (int e, out float) {
	var f = 1.0
	var i = 0
	while i < e; i += 1 {
		f = f * 2.0
	}
	return f
}

func lit = (out float) {
	return 2.0
}

pub func main = () {
	var f = 1.0
	f = f + two(1)
	var g = 1.0
	g = g + lit()
	const h = two(3) * 2.0
	Console.write_line("\\{f} \\{g} \\{h}")
}
`,
		"inline_float_result",
		"3.0 3.0 16.0\n",
		{ raw: true },
	);

	batch.test(
		"a ref binding followed by a same-named var",
		`import System

mv struct Item {
	pub mv name = ""
}

func find = (ref List<Box<Item>> items, view string want, out int) {
	if items.length > 100 {
		ref last = items.at_or_panic(items.length - 1)
		Console.write_line(last.name)
	}
	var last = -1
	var j = 0
	while j < items.length; j += 1 {
		ref b = items.at_or_panic(j)
		if b.name == want {
			last = j
		}
	}
	return last
}

pub func main = () {
	var items = List<Box<Item>>()
	var a = Item()
	a.name = "a".copy()
	items.push(Box<Item>(mv a))
	Console.write_line("\\{find(ref items, "a")} \\{find(ref items, "z")}")
}
`,
		"ref_then_same_named_var",
		"0 -1\n",
		{ raw: true },
	);

	{
		const dir = "/virtual/proj";
		const input = `// file://${dir}/main.nm
import System
import System::Text

func b64 = (view string text, out Decoded) {
	var d = Decoded()
	const result = Base64.decode(text)
	match result {
		case .ok(bytes) {
			d.ok = true
			d.text = bytes.copy()
		}
		case .fail(err) {
			d.ok = false
		}
	}
	return d
}

pub func main = () {
	const d = b64("aGk=")
	Console.write_line("\\{d.ok} \\{d.text}")
}
// file://${dir}/types.nm
pub mv struct Decoded {
	pub var ok = false
	pub mv text = ""
}
`;
		batch.test(
			"a match-arm field assign of another file's mv struct",
			input,
			"match_arm_field_other_file",
			"true hi\n",
			{ raw: true, audit: true, file_path: `${dir}/main.nm` },
		);
	}

	{
		const input = `import System

pub func main = () {
	const vals = [0.1, 3.0, 1.0 / 3.0, 1e-9, 1e20, 123456.789, 0.0001, 0.00001, 1e16, 2.5, -0.0, -1.5, 100.0, 1.0 / 0.0, -1.0 / 0.0, 0.0 / 0.0, 5e-324]
	var sb = StringBuilder()
	for v of vals {
		Console.write("\\{v} ")
		sb.append_float(v)
		sb.append(" ")
	}
	Console.write_line("")
	Console.write_line(sb.to_string())
	const f = 2.25
	Console.write_line(f.to_string() + " \\{f:.3}")
}
`;
		const line =
			"0.1 3.0 0.3333333333333333 1e-09 1e+20 123456.789 0.0001 1e-05 1e+16 2.5 -0.0 -1.5 100.0 inf -inf nan 5e-324 ";
		batch.test(
			"floats print as their shortest round-trip text",
			input,
			"float_shortest_text",
			`${line}\n${line}\n2.25 2.250\n`,
			{ raw: true, audit: true, js: true },
		);
	}

	// A fresh nullable string compared with null (`find(x) != null`) used to
	// leak: the call's string was tested and never freed.
	batch.test(
		"fresh nullable string compared with null is freed",
		`import System

func find = (string name, out string?) {
	if name == "x" {
		return "found \\{name}"
	}
	return null
}

pub func main = () {
	Console.write_line("\\{find("x") != null}")
	Console.write_line("\\{find("y") == null} \\{find("x") == null} \\{null != find("x")}")
	const ok = find("x") != null
	if find("q") != null {
		Console.write_line("no")
	}
	if find("x") != null {
		Console.write_line("yes")
	}
	if find("x") == null || find("x") != null {
		Console.write_line("or")
	}
	var n = 0
	while find("x") != null && n < 2 {
		n += 1
	}
	Console.write_line("\\{n}")
	Console.write_line("\\{ok}")
}
`,
		"nullable_string_null_cmp",
		"true\ntrue false true\nyes\nor\n2\ntrue\n",
		{ raw: true, js: true },
	);

	// Machine's tabs: `push(f())` builds the call's result straight into the
	// list slot; a callee returning a string literal handed the list rodata
	// bytes it then freed (aarch64 double free at exit).
	batch.test(
		"pushing a call that returns a string literal",
		`import System
func main_name = (out string) => "main"
func block_name = (out string) {
	return "block"
}
func shout = (string s, out string) => s + "!"

pub func main = () {
	var names = List<string>()
	names.push(main_name())
	names.push(block_name())
	names.push(shout("hey"))
	names.set(0, main_name())
	names.set(1, shout("yo"))
	for n of names {
		Console.write("\\{n} ")
	}
}
`,
		"push_literal_returning_call",
		"main yo! hey! ",
		{ raw: true, js: true },
	);

	// `h?.p` with `p` a nullable inline struct field: aarch64 read the field
	// as a pointer word and copied through it (segfault).
	batch.test(
		"chained read of a nullable struct field",
		`import System
struct P {
	var int x
	var int y
}
struct H {
	var P? p
}
func get = (bool b, P? p, out H?) {
	if b {
		return H(p)
	}
	return null
}
pub func main = () {
	const h = get(true, P(3, 4))
	const q = h?.p
	const e = get(true, null)?.p
	const n = get(false, P(1, 2))?.p
	var l = List<P?>()
	l.push(P(5, 6))
	const f = l.at_or_null(0)
	Console.write("\\{q?.y ?? -1} \\{e?.y ?? -1} \\{n?.y ?? -1} \\{f?.y ?? -1}")
}
`,
		"null_chain_nullable_struct_field",
		"4 -1 -1 6",
		{ raw: true, js: true },
	);

	// `.set` on a stack array of owning structs overwrote the slot without
	// destroying the displaced element (C leak).
	batch.test(
		"set on a stack array of owning structs",
		`import System
mv struct Named {
	mv string name
}
pub func main = () {
	var ns = [Named("a" + "b"), Named("cd")]
	ns.set(0, Named("ef"))
	Console.write("\\{ns.at(0).name} \\{ns.at(1).name}")
}
`,
		"stack_array_set_owning_struct",
		"ef cd",
		{ raw: true, js: true },
	);

	// `h?.p` on an owning field copied its bytes out (the plain `h.p` is
	// rejected), so both the copy and `h` freed them. It must be spelled.
	describe("null chain through an owning field", () => {
		const decls = `mv struct Named {
	mv string name
}
mv struct H {
	mv Named? p
	mv Named q
	mv string s
}
func get = (bool b, out H?) {
	if b {
		return H(Named("a" + "b"), Named("c" + "d"), "e" + "f")
	}
	return null
}
`;
		test("the copy is rejected", () => {
			const parsed = parse_program(`${decls}func f = () {
	const h = get(true)
	const p = h?.p
	var r = Named("x")
	r = h?.q
}`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"cannot copy 'Named' out of field 'p' by value — it owns heap resources; use ?.copy()",
				"cannot copy 'Named' out of field 'q' by value — it owns heap resources; use ?.copy()",
			]);
		});

		batch.test(
			"?.copy() reads it out",
			`import System
${decls}
pub func main = () {
	const h = get(true)
	const p = h?.p?.copy()
	const q = h?.q?.copy()
	const s = h?.s
	const g = get(false)
	const n = g?.p?.copy()
	Console.write("\\{p?.name ?? "-"} \\{q?.name ?? "-"} \\{s ?? "-"} \\{n?.name ?? "-"}")
}
`,
			"null_chain_owning_field_copy",
			"ab cd ef -",
			{ raw: true, js: true },
		);
	});
});

// A string payload returned straight out of a match on a call (no binding
// first) used to leak one allocation under --audit on both backends.
describe("match on a call", () => {
	batch.test(
		"returning its string payload doesn't leak",
		`
import System

error A {
	case bad
}

error B {
	case worse
}

func name = (int n, out string ! A, B) {
	if n < 0 {
		return A.bad
	}
	if n > 100 {
		return B.worse
	}
	return "n\\{n}"
}

func pass = (int n, out string ! A, B) {
	match name(n) {
		case .ok(v) {
			return v
		}
		case .fail(e) {
			match e {
				case .A(x) {
					return x
				}
				case .B(x) {
					return x
				}
			}
		}
	}
}

pub func main = () {
	Console.write((pass(3) !! "f") + " " + (pass(-1) !! "f") + " " + (pass(200) !! "f") + "\\n")
}
`,
		"match_call_string_payload",
		"n3 f f",
		{ raw: true },
	);
});

describe("nested structs", () => {
	// Building a nested struct's methods cleared the enclosing function's
	// return state on aarch64: its string return then parked only x0 across
	// the exit cleanup, and the length in x1 came back clobbered.
	batch.test(
		"a function nesting a struct returns its string whole",
		`
import System

func setup = (out string) {
	mv struct Node {
		mv name = ""
		var n = 0
	}
	const a = [ .. Node(), name = "hello" ]
	return a.name.copy()
}

pub func main = () {
	Console.write(setup() + "\\n")
}
`,
		"nested_struct_string_return",
		"hello",
		{ raw: true },
	);
	// The C backend read any `_`-prefixed type name as compiler-internal, so
	// `_setup`'s relabelled `_setup_Node` skipped the return-boundary string
	// copy and the caller freed a borrowed string.
	batch.test(
		"an underscore function's nested struct returns owned strings",
		`
import System

func _setup = (out string) {
	mv struct Node {
		mv name = ""
		var n = 0
	}
	func make = (string t, out Node) {
		return [ .. Node(), name = t ]
	}
	const a = make("hel" + "lo")
	return a.name.copy()
}

func other = (out int) {
	struct Node {
		var n = 0
	}
	var b = Node()
	b.n = 3
	return b.n
}

pub func main = () {
	Console.write(_setup() + " \\{other()}\\n")
}
`,
		"underscore_nested_struct_return",
		"hello 3",
		{ raw: true },
	);
});

// `r !! fallback()` built the fallback (and the wrapper ctor an array
// success rides) ahead of the statement, so it ran even when `r` was ok —
// and on C the unused array leaked. A call fallback now lowers to
// `try r catch { case _ -> fallback() }`.
describe("!! fallbacks", () => {
	batch.test(
		"a call fallback runs only on the fail path",
		`
import System

error E {
	case bad
}

func get = (bool ok, out int[] ! E) {
	if ok {
		return [1, 2]
	}
	return .bad
}

func noisy = (int n, out int[]) {
	Console.write("[fallback ran]")
	return [n, n]
}

func plain = (int n, out int) {
	Console.write("[plain ran]")
	return n
}

func one = (bool ok, out int ! E) {
	if ok {
		return 1
	}
	return .bad
}

pub func main = () {
	const a = get(true) !! noisy(9)
	const b = get(false) !! noisy(9)
	const c = one(true) !! plain(5)
	Console.write(" \\{a.length} \\{b.at_or(0, -1)} \\{c}\\n")
}
`,
		"coalesce_lazy_fallback",
		"[fallback ran] 2 9 1",
		{ raw: true },
	);
	test("a lowered fallback keeps the operator's diagnostics", () => {
		const parsed = parse_program(`
error E {
	case bad
}
func one = (out int ! E) {
	return 1
}
func five = (out int) {
	return 5
}
func word = (out string) {
	return "w"
}
func maybe = (out int?) {
	return null
}
pub func main = () {
	const a = maybe() !! five()
	const b = five() !! five()
	const d = one() !! word()
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"'!!' coalesces results — use '??' for a nullable ('int?')",
			"'!!' needs a 'T ! E' result on the left — 'int' is not a result type",
			"the '!!' fallback must be the result's success type ('int') — got 'string'",
		]);
	});
});

// aarch64: a Box (pointer) local joined from match arms stored the match
// epilogue's scratch x0 — the scrutinee's address — instead of the arm's
// value, and leaked the box.
describe("match joins", () => {
	batch.test(
		"a Box local from match or try arms",
		`
import System

pub mv struct Node {
	pub var value = 0
	pub func #init = (ref self, int value) {
		self.value = value
	}
}

error Oops {
	case bad
}

func get = (int i, mv out Box<Node> ! Oops) {
	if i < 0 {
		return Oops.bad
	}
	return Box<Node>(Node(i))
}

pub func main = () {
	const a = match get(5) {
		case .ok(v) -> v
		case .fail(e) -> Box<Node>(Node(-1))
	}
	const b = try get(-1) catch {
		case .bad -> Box<Node>(Node(-2))
	}
	const c = try get(-1) catch {
		case _ -> Box<Node>(Node(-3))
	}
	Console.write_line("\\{a.value} \\{b.value} \\{c.value}")
}
`,
		"box_match_join",
		"5 -2 -3\n",
		{ raw: true },
	);
	// `"\{try … catch { … }}"` emitted the match inline inside a call
	// argument (both backends failed to compile it).
	batch.test(
		"an interpolated try or call-fallback !!",
		`
import System

error E {
	case bad
}

func fetch = (string s, out string ! E) {
	if s == "" {
		return .bad
	}
	return s + "!"
}

func other = (out string) {
	return "o" + "x"
}

pub func main = () {
	Console.write("\\{fetch("") !! other()} \\{fetch("v") !! other()}\\n")
	Console.write("\\{try fetch("") catch { case .bad -> other() }}\\n")
}
`,
		"interpolated_try",
		"ox v!\nox\n",
		{ raw: true },
	);
});

// C: `(a || b(y - 9)) || c(…)` lowers to an `if` expression whose condition
// is another one; the condition inherited the outer join target and built
// as a statement — `if (if (…`.
describe("chained short-circuit with call arguments", () => {
	batch.test(
		"a chained || or && whose operands compute call arguments",
		`
import System

func near = (int a, int b, out bool) {
	Console.write("[\\{b}]")
	return a == b
}

pub func main = () {
	var n = 0
	var y = 10
	while n < 3 {
		if near(n, y) || near(n, y - 9) || near(n, y - 8) {
			Console.write(" hit \\{n}\\n")
		}
		if near(n, 0) && near(n, y - 10) {
			Console.write(" both \\{n}\\n")
		}
		n += 1
	}
	Console.write("\\n")
}
`,
		"chained_short_circuit_calls",
		"[10][1][2][0][0] both 0\n[10][1] hit 1\n[0][10][1][2] hit 2\n[0]\n",
		{ raw: true },
	);
});

// C backend bugs found while changing System.Text.Json (FOLLOWUP.md).
describe("C short-circuit and view operands", () => {
	batch.test(
		"a guarded || inside && builds as C",
		`
func is_dot = (int code, out bool) => code == 46

func check = (string s, int i, out bool) {
	const ok = i > 0 && (i >= s.length || is_dot(s.at(i) as int) == false)
	return ok
}

Console.write("\\{check("12.5", 2)} \\{check("12.5", 4)} \\{check("12.5", 0)}\\n")
`,
		"c_guarded_or_in_and",
		"false true false\n",
	);

	batch.test(
		"comparing a view-returning call is not freed",
		`
func same = (view string s, out view string) => s

func check = (string text, string key, out bool) {
	if same(text) == key {
		return true
	}
	return false
}

Console.write("\\{check("alpha", "alpha")} \\{check("alpha", "beta")}\\n")
`,
		"c_view_call_compare",
		"true false\n",
	);
});

describe("function-local types", () => {
	// Two scopes each declaring a `Def` relabel them apart (`first_Def`,
	// `second_Def`), but a local function's `out List<Def>` kept the bare
	// name and specialized a stray `List_Def` over a type C never declared.
	batch.test(
		"same-named local structs in two functions",
		`
func first = () {
	mv struct Def {
		mv tag = ""
		var status = 0
	}

	func count = (ref List<Def> defs, out int) => defs.length

	var defs = List<Def>()
	defs.push(Def())
	Console.write("\\{count(ref defs)} ")
}

func second = () {
	mv struct Def {
		mv tag = ""
		mv more = List<string>()
	}

	func make_defs = (out List<Def>) {
		var ds = List<Def>()
		ds.push(Def())
		ds.push(Def())
		return ds
	}

	var ds = make_defs()
	Console.write("\\{ds.length}")
}

first()
second()
`,
		"local_structs_same_name",
		"1 2",
		{ js: true },
	);
});

describe("per-function C build state", () => {
	// The C backend kept the names of owned string joins across functions,
	// so `second`'s all-literal `m` was freed at scope exit like `first`'s.
	batch.test(
		"a string join's ownership doesn't leak to the next function",
		`
func first = (int n) {
	const m = match n {
		case 1 -> "one \\{n}"
		case _ -> "other"
	}
	Console.write(m + " ")
}

func second = () {
	const m = match 2 {
		case 1 -> "N"
		case _ -> "S"
	}
	Console.write(m)
}

first(1)
second()
`,
		"join_owned_name_per_function",
		"one 1 S",
	);
});

describe("small gaps", () => {
	batch.test(
		"a compound assignment takes a branch value",
		`
mv struct P {
	var int n = 0
}
var p = P()
var v = 1
const c = p.n == 0
p.n += if c -> 3 else -> 4
v += if c -> 3 else -> 4
v *= switch {
	case v > 3 -> 10
	case _ -> 20
}
Console.write("\\{p.n} \\{v}")
`,
		"compound_branch_value",
		"3 40",
		{ js: true },
	);

	batch.test(
		"a branch picks the overload its arms' type fits",
		`
const am = "x".length == 1
var sb = StringBuilder()
sb.append(if am -> "AM" else -> "PM")
sb.append(if am -> 5 else -> 6)
sb.append(if am -> 'c' else -> 'd')
Console.write(sb.to_string())
`,
		"branch_overload_argument",
		"AM5c",
		{ js: true },
	);

	batch.test(
		"a loop over a result with a fallback",
		`
error Oops {
	case bad
}
func names = (bool ok, mv out List<string> ! Oops) {
	if !ok {
		return Oops.bad
	}
	var out_names = List<string>()
	out_names.push("a")
	out_names.push("b")
	return out_names
}
for n of names(true) !! List<string>() {
	Console.write(n)
}
for n of names(false) !! List<string>() {
	Console.write(n)
}
Console.write(".")
`,
		"loop_over_result_fallback",
		"ab.",
		{ js: true },
	);

	batch.test(
		"a lambda in a lambda captures from outside both",
		`
struct Pt {
	var int v
}
func call = (func (int, out int) f, out int) {
	return f(1)
}
func run = (int p, out int) {
	const k = 10
	const pt = Pt(3)
	return call((x) => call((y) => y + k + p + pt.v) + call((z) => call((w) => w + x + k)))
}
Console.write("\\{run(100)}")
`,
		"nested_lambda_capture",
		"126",
		{ js: true },
	);

	batch.test(
		"a lambda's own ref parameter writes to the caller's variable",
		`
mv struct P {
	var int n = 0
}
func apply = (func (ref P p, ref int n) g, out int) {
	var p = P()
	var n = 1
	g(ref p, ref n)
	return p.n * 10 + n
}
Console.write("\\{apply(func (ref P p, ref int n) {
	p.n = 4
	n += 2
})}")
`,
		"lambda_ref_parameter",
		"43",
		{ js: true },
	);

	/** Build `source` as its own program, and return a way to run it. */
	function build_panic_program(source: string, name: string, arch: "aarch64" | "c") {
		const parsed = parse_raw(source, { arch });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch, audit: false });
		const folder = path.resolve("test", "out", arch, name);
		fs.mkdirSync(folder, { recursive: true });
		const ext = process.platform === "darwin" ? ".m" : ".c";
		const files = [path.join(folder, arch === "aarch64" ? "main.s" : `main${ext}`)];
		fs.writeFileSync(files[0], postprocess_macos(result.code, false, arch));
		if (result.headers) fs.writeFileSync(path.join(folder, "main.h"), result.headers);
		if (result.companion) {
			files.push(path.join(folder, `main_companion${ext}`));
			fs.writeFileSync(files[1], result.companion);
		}
		const out = path.join(folder, "main.out");
		execSync(`clang${C_SEMANTICS_FLAGS_STR} -o ${out} ${files.join(" ")}`);
		return (...args: string[]) => spawnSync(out, args, { encoding: "utf-8", timeout: 30_000 });
	}

	test("a panic keeps the output written before it", () => {
		for (const arch of ["aarch64", "c"] as const) {
			const run = build_panic_program(
				`import System
pub func main = () {
	Console.write_line("before")
	const xs = List<int>()
	Console.write_line("\\{xs.at_or_panic(3)}")
}`,
				"panic_keeps_output",
				arch,
			)();
			expect(run.status, arch).toBe(1);
			expect(run.stdout, arch).toBe("before\n");
			expect(run.stderr.replace(/ {2}at main\.nm:\d+\n$/, ""), arch).toBe("index out of range\n");
		}
	});

	// C used the message as `printf`'s format, so a `%` in it could crash the
	// program, and printed it to stdout.
	test("every kind of panic prints its message as it is, to stderr", () => {
		const source = `import System

mv enum Res {
	case err(string message)
	case ok(int value)
}

func fail = (int kind) {
	if kind == 1 {
		panic("50%s done %d%% %n")
	}
	if kind == 2 {
		todo("100%s later %n")
	}
	if kind == 3 {
		var Res r = Res.err("boom".copy())
		var Res.ok narrow = r as Res.ok
	}
	if kind == 4 {
		const int[3] numbers = [1, 2, 3]
		Console.write_line("\\{numbers.at_or_panic(kind)}")
	}
}

pub func main = (Init init) {
	Console.write_line("before")
	fail(init.argv.length)
}`;
		const messages = [
			"50%s done %d%% %n",
			"100%s later %n",
			"base to case conversion: the value carries a different variant",
			"index out of range",
		];
		for (const arch of ["aarch64", "c"] as const) {
			const run_program = build_panic_program(source, "panic_messages", arch);
			// `argv` starts with the program, so its length is one more.
			messages.forEach((message, i) => {
				const run = run_program(...Array<string>(i).fill("x"));
				const label = `${arch}: ${message}`;
				expect(run.status, label).toBe(1);
				expect(run.stdout, label).toBe("before\n");
				expect(run.stderr.replace(/ {2}at main\.nm:\d+\n$/, ""), label).toBe(`${message}\n`);
			});
		}
	});

	// arm64 gave messages that differ only in punctuation one label, so both
	// printed the last, and counted an escape as two bytes and `é` as one.
	test("a panic prints its own message, whole, whatever characters it has", () => {
		const source = `import System

func fail = (int kind) {
	if kind == 1 { panic("same a!") }
	if kind == 2 { panic("same a?") }
	if kind == 3 { todo("same a_") }
	if kind == 4 { panic("same a ") }
	if kind == 5 { panic("tab\\t, \\"quotes\\", \\\\ and \\x41B") }
	if kind == 6 { panic("café 日本 🎉") }
	if kind == 7 { panic("") }
}

pub func main = (Init init) {
	fail(init.argv.length)
}`;
		const messages = [
			"same a!",
			"same a?",
			"same a_",
			"same a ",
			'tab\t, "quotes", \\ and AB',
			"café 日本 🎉",
			"",
		];
		for (const arch of ["aarch64", "c"] as const) {
			const run_program = build_panic_program(source, "panic_characters", arch);
			messages.forEach((message, i) => {
				const run = run_program(...Array<string>(i).fill("x"));
				const label = `${arch}: ${message}`;
				expect(run.status, label).toBe(1);
				expect(run.stderr.replace(/ {2}at main\.nm:\d+\n$/, ""), label).toBe(`${message}\n`);
			});
		}
	});
});
