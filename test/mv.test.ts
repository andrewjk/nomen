import path from "node:path";

import { describe, test, expect } from "vite-plus/test";

import build from "../src/build";
import type QuickFix from "../src/check/utils/QuickFix.ts";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_program } from "./parse_with_imports";

describe("mv_conditional_move_leak", () => {
	const batch = output_batch("mv_conditional_move_leak");

	/*
	 * A conditionally-moved owning `mv` value struct used to leak its
	 * `#init`-strdup'd string-field default on the not-moved path: the
	 * build-time `moved` set suppressed the scope-exit destroy unconditionally.
	 * The local now carries a runtime "moved" flag; the destroy is guarded on
	 * it so the not-moved path still frees the struct's fields.
	 */

	const STRUCT = `
pub mv struct D {
	pub mv markup = ""
}

func take = (mv D d, out bool) {
	return d.markup.length == 0
}
`;

	describe("conditional move of an mv struct with a string-field default", () => {
		batch.test(
			"returning branch: not-moved path frees the default",
			`${STRUCT}
func probe = (bool b, out bool) {
	var d = D()
	if b {
		return take(mv d)
	}
	return false
}

const bool b = (Time.now_ms() % 2) == 3
var r = probe(b)
Console.write_line("r=\\{r}")
`,
			"mv_cond_move_return",
			"r=false\n",
		);

		batch.test(
			"fall-through branch: not-moved path frees the default",
			`${STRUCT}
func probe = (bool b, out bool) {
	var d = D()
	if b {
		take(mv d)
	}
	return !b
}

const bool b = (Time.now_ms() % 2) == 3
var r = probe(b)
Console.write_line("r=\\{r}")
`,
			"mv_cond_move_fallthrough",
			"r=true\n",
		);

		batch.test(
			"taken branch: no double-free when the move happens",
			`${STRUCT}
func probe = (bool b, out bool) {
	var d = D()
	if b {
		return take(mv d)
	}
	return false
}

const bool b = (Time.now_ms() % 2) != 3
var r = probe(b)
Console.write_line("r=\\{r}")
`,
			"mv_cond_move_taken",
			"r=true\n",
		);

		batch.test(
			"unconditional move still frees exactly once",
			`${STRUCT}
func probe = (out bool) {
	var d = D()
	return take(mv d)
}

var r = probe()
Console.write_line("r=\\{r}")
`,
			"mv_uncond_move",
			"r=true\n",
		);

		batch.test(
			"no move: default freed at scope exit",
			`${STRUCT}
func probe = (out bool) {
	var d = D()
	return d.markup.length == 0
}

var r = probe()
Console.write_line("r=\\{r}")
`,
			"mv_no_move",
			"r=true\n",
		);
	});
});

describe("mv_element_read_copy", () => {
	const batch = output_batch("mv_element_read_copy");

	// Reading an element of an array of `mv` structs (`const s = a.at(0)`, a
	// chained `a.at(0).m.get_or(...)`, `s = a.at(1)`, `return xs.at(0)`) used
	// to bind a bitwise image of the slot: the new owner shared the element's
	// Map and freed it a second time at scope exit (AUDIT-STALE-FREE), and a
	// write through it showed in the array. Binding one as an owner is now an
	// error that asks for `.copy()`; the chained read's internal temp still
	// takes a deep copy.
	// On JS a `List`/`Map` read handed back the container's own object, and a
	// chained `map.get_or_panic(k).field` read hit an unsupported `get_ptr`.

	const S = `mv struct S {
	mv Map<string, int> m
}`;

	batch.test(
		"binding an array element .copy()",
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	var s = a.at(0).copy()
	s.m.set("b", 2)
	Console.write_line("\\{s.m.get_or("b", 0)} \\{a.at(0).m.get_or("b", 0)} \\{a.at(1).m.get_or("a", 0)}")
}
`,
		"mv_element_read_stack",
		"2 0 1\n",
		{ raw: true, js: true },
	);

	batch.test(
		"binding a heap Array element .copy()",
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	var b = Array<S>.with(S(m.copy()), 2)
	const s = b.at(1).copy()
	Console.write_line("\\{s.m.get_or("a", 0)} \\{b.at(0).m.get_or("a", 0)}")
}
`,
		"mv_element_read_heap",
		"1 1\n",
		{ raw: true, js: true },
	);

	batch.test(
		"binding a List element .copy() before a later push",
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	var l = List<S>()
	l.push(S(m.copy()))
	const s = l.at(0).copy()
	l.push(S(m.copy()))
	Console.write_line("\\{s.m.get_or("a", 0)} \\{l.length}")
}
`,
		"mv_element_read_list",
		"1 2\n",
		{ raw: true, js: true },
	);

	batch.test(
		"assigning an array element .copy()",
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	var s = S(Map<string, int>())
	s = a.at(1).copy()
	Console.write_line("\\{s.m.get_or("a", 0)}")
}
`,
		"mv_element_read_assign",
		"1\n",
		{ raw: true, js: true },
	);

	batch.test(
		"returning an array element .copy()",
		`import System

${S}

func pick = (S[] xs: xs.length == 2, mv out S) {
	return xs.at(0).copy()
}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	const s = pick(a)
	Console.write_line("\\{s.m.get_or("a", 0)}")
}
`,
		"mv_element_read_return",
		"1\n",
		{ raw: true, js: true },
	);

	batch.test(
		"List and Map element .copy() reads on every target",
		`import System

mv struct S {
	mv Map<string, int> m
	var int n
}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	var l = List<S>()
	l.push(S(m.copy(), 1))
	var s = l.at(0).copy()
	s.m.set("b", 2)
	s.n = 5
	var t = l.at_or(0, S(Map<string, int>(), 0))
	t.n = 7
	var mm = Map<string, S>()
	mm.set("k", S(m.copy(), 1))
	var u = mm.get_or_panic("k").copy()
	u.n = 9
	Console.write_line("\\{s.m.get_or("b", 0)} \\{l.at(0).m.get_or("b", 0)} \\{l.at(0).n} \\{mm.get_or_panic("k").n}")
}
`,
		"mv_element_read_containers",
		"2 0 1 1\n",
		{ raw: true, js: true },
	);

	const COPY_ERROR =
		"cannot copy 'S' out of an array by value — it owns heap resources; use .copy()";

	test("binding, assigning or returning an array element without .copy() is an error", () => {
		for (const body of ["const s = a.at(0)", "var s = S(Map<string, int>())\n\ts = a.at(1)"]) {
			const parsed = parse_program(`import System

${S}

pub func main = () {
	const a = [S(Map<string, int>()), S(Map<string, int>())]
	${body}
}
`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				body.startsWith("const")
					? COPY_ERROR.replace("use .copy()", "read its fields in place, or use .copy()")
					: COPY_ERROR,
			]);
		}
		const parsed = parse_program(`import System

${S}

func pick = (S[] xs: xs.length == 2, mv out S) {
	return xs.at(0)
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([COPY_ERROR]);
	});

	test("binding, assigning or returning a List or Map element without .copy() is an error", () => {
		const message = (container: string, binding: boolean) =>
			`cannot copy 'S' out of a ${container} by value — it owns heap resources; ` +
			(binding ? "bind the element in place with 'ref', or use .copy()" : "use .copy()");
		const cases: [string, string[]][] = [
			["const s = l.at(0)", [message("List", true)]],
			["var s = S(Map<string, int>())\n\ts = l.at(0)", [message("List", false)]],
			['const s = mm.get_or_panic("k")', [message("Map", true)]],
			// The spelled forms: a copy, or the slot itself.
			["const s = l.at(0).copy()\n\tref r = l.at(0)", []],
		];
		for (const [body, errors] of cases) {
			const parsed = parse_program(`import System

${S}

pub func main = () {
	var l = List<S>()
	l.push(S(Map<string, int>()))
	var mm = Map<string, S>()
	${body}
}
`);
			expect(parsed.errors.map((e) => e.message)).toEqual(errors);
		}
	});

	// A chained read through an element borrows the slot: `a.at(0).m.copy()`
	// copies only the Map, `a.at(0).m.get_or(...)` copies nothing, and a write
	// through the chain lands in the array.
	batch.test(
		"chained reads through an array element borrow it",
		`import System

mv struct S {
	mv Map<string, int> m
	var int n
}

func sum = (S[] xs: xs.length == 2, out int) {
	return xs.at(0).m.get_or("a", 0) + xs.at(1).m.copy().length
}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	var a = [S(m.copy(), 1), S(m.copy(), 2)]
	const x = a.at(0).m.get_or("a", 0)
	const c = a.at(1).m.copy()
	a.at(0).m.set("b", 2)
	Console.write_line("\\{x} \\{c.get_or("a", 0)} \\{a.at(0).m.get_or("b", 0)} \\{a.at(1).n} \\{sum(a)}")
	const h = Array<S>.with(S(m.copy(), 3), 2)
	Console.write_line("\\{h.at(1).m.get_or("a", 0)} \\{h.at(1).m.copy().length} \\{h.at(0).copy().n}")
}
`,
		"mv_element_chain_borrow",
		"1 1 2 2 2\n1 1 3\n",
		{ raw: true, js: true },
	);

	// An `Array<S>` FIELD read (`h.items` passed as an argument):
	// aarch64 took the field's ADDRESS as if it were an embedded `S` (the
	// array type is named by its element), so the callee read garbage. C and
	// JS were right; a local `Array<S>` always worked.
	batch.test(
		"an Array<S> field passed as an argument",
		`import System

mv struct S {
	mv Map<string, int> m
	var int n
}

mv struct Holder {
	mv Array<S> items
}

func whole = (Array<S> xs: xs.length == 2, out int) {
	return xs.at(1).n
}

func count = (Array<S> xs, out int) {
	return xs.length
}

func through = (Holder h, out int) {
	return count(h.items)
}

func through_ref = (ref Holder h, out int) {
	return count(h.items)
}

pub func main = () {
	var h = Holder(Array<S>.with(S(Map<string, int>(), 3), 2))
	Console.write_line("\\{whole(h.items)} \\{through(h)} \\{through_ref(ref h)}")
}
`,
		"mv_array_field_argument",
		"3 2 2\n",
		{ raw: true, js: true },
	);
});

describe("mv_quickfix", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	/** Parse `source`, find the first diagnostic carrying a quick fix, apply its
	 *  edit, and re-parse. Mirrors the extension's consumption (match by
	 *  message + start, apply insert or replace) — test/field_effects_quickfix.ts
	 *  pins the same contract for the declared-effect fixes. `needle` selects the
	 *  edited line to assert on. */
	function apply_first_quick_fix(
		source: string,
		needle: string,
	): {
		fix: QuickFix;
		signature: string;
		errors: string[];
	} {
		const first = parse(source, system, "/tmp/probe.nomen", {
			allow_internal: true,
			allow_user_raw: true,
		});
		const diag = [...first.errors, ...first.warnings].find((d) => !!d.quick_fix);
		expect(diag, "expected a diagnostic carrying a quick fix").toBeDefined();
		const fix = diag!.quick_fix!;
		const edited =
			fix.insert_offset !== undefined
				? source.slice(0, fix.insert_offset) + fix.insert_text + source.slice(fix.insert_offset)
				: source.slice(0, fix.replace_start!) + fix.replace_text! + source.slice(fix.replace_end!);
		const second = parse(edited, system, "/tmp/probe.nomen", {
			allow_internal: true,
			allow_user_raw: true,
		});
		const signature = edited
			.split("\n")
			.find((l) => l.includes(needle))
			?.trim();
		expect(signature, `the edited source lost the line containing ${needle}`).toBeDefined();
		return {
			fix,
			signature: signature!,
			errors: second.errors.map((e) => e.message),
		};
	}

	describe("ownership-spelling quick fixes", () => {
		test("field requirement: `var` rewrites to `mv`", () => {
			const result = apply_first_quick_fix(
				`
mv struct Holder {
	var string name
}
`,
				"string name",
			);
			expect(result.fix.title).toBe("Declare it 'mv string name'");
			expect(result.signature).toBe("mv string name");
			expect(result.errors).toEqual([]);
		});

		test("field requirement behind a visibility prefix", () => {
			const result = apply_first_quick_fix(
				`
mv struct Holder {
	pub var string name
}
`,
				"pub mv string name",
			);
			// keyword_start is stamped after the visibility prefix, so the
			// replace lands on `var`, not `pub`.
			expect(result.signature).toBe("pub mv string name");
			expect(result.errors).toEqual([]);
		});

		test("store requirement: `mv ` inserted before the donor", () => {
			const result = apply_first_quick_fix(
				`
import System
mv struct Holder {
	mv string name
}
var h = Holder("x")
var n = "alice"
h.name = n
`,
				"h.name = mv n",
			);
			expect(result.fix.title).toBe("Insert 'mv' — write 'name = mv n'");
			expect(result.signature).toBe("h.name = mv n");
			expect(result.errors).toEqual([]);
		});

		test("fresh initializer: `mv` rewrites to `var`", () => {
			const result = apply_first_quick_fix(
				`
mv n = "bob"
`,
				"var n = ",
			);
			expect(result.fix.title).toBe("Use `var`");
			expect(result.signature).toBe('var n = "bob"');
			expect(result.errors).toEqual([]);
		});

		test("fresh initializer through the `var mv` canonical rewrite", () => {
			const result = apply_first_quick_fix(
				`
var mv n = "bob"
`,
				"var n = ",
			);
			// The parser rewrites this shape to `mv n = …` with keyword_text
			// "var" — the replace span must cover both keywords, or the edit
			// leaves `mv n = …` and the error survives.
			expect(result.signature).toBe('var n = "bob"');
			expect(result.errors).toEqual([]);
		});
	});
});

describe("mv_string_transfer", () => {
	const batch = output_batch("mv_string_transfer");

	describe("mv string transfer (the D3 argument convention)", () => {
		// `f(mv s)` into a `mv string` parameter hands the buffer to the callee:
		// the callee owns and frees the pair at its exit, a consuming
		// `field = mv p` store takes it raw (no strdup), and the donor is
		// invalidated. The set_text shape below is the motivating consumer: the
		// pool takes the caller's buffer with no copy anywhere. Audit on, both
		// backends — every shape must stay exactly-once balanced.
		batch.test(
			"set_text installs the transferred buffer; the pool frees it once",
			`
var JsonTree tree = JsonTree()
var int n = tree.alloc_node()
tree.set_kind(n, 3)
var string s = "transferred"
tree.set_text(n, mv s)
Console.write(tree.get_text(n))
Console.write("|")
Console.write(Json.stringify(ref tree, n))
Console.write("\\n")
`,
			"mv_string_set_text",
			'transferred|"transferred"\n',
		);

		batch.test(
			"a literal argument is materialized — the callee frees its copy, not rodata",
			`
var JsonTree tree = JsonTree()
var int n = tree.alloc_node()
tree.set_kind(n, 3)
tree.set_text(n, "fresh literal")
Console.write(tree.get_text(n))
Console.write("|")
tree.set_text(n, "second")
Console.write(tree.get_text(n))
Console.write("\\n")
`,
			"mv_string_literal_arg",
			"fresh literal|second\n",
		);

		batch.test(
			"an unconsumed mv string param is freed at the callee's exit",
			`
import System

func consume_len = (mv string s, out int) {
	return s.length
}
pub func main = (Init init) {
	var string s = "fleeting"
	var int n = consume_len(mv s)
	Console.write(n.to_string())
	Console.write("|")
	var int m = consume_len(mv "again")
	Console.write(m.to_string())
	Console.write("\\n")
}
`,
			"mv_string_unconsumed",
			"8|5\n",
			{ raw: true },
		);

		batch.test(
			"a conditional transfer keeps the not-taken path's free (the owns-flag)",
			`
import System

pub func main = (Init init) {
	var JsonTree tree = JsonTree()
	var int a = tree.alloc_node()
	tree.set_kind(a, 3)
	var int b = tree.alloc_node()
	tree.set_kind(b, 3)
	var string s = "maybe"
	if init.argc > 99 {
		tree.set_text(a, mv s)
	}
	tree.set_text(b, "fallback")
	Console.write(tree.get_text(a))
	Console.write("|")
	Console.write(tree.get_text(b))
	Console.write("\\n")
}
`,
			"mv_string_conditional",
			"|fallback\n",
			{ raw: true },
		);

		batch.test(
			"forwarding a mv string param through another mv string param",
			`
import System

func inner = (mv string s, out int) {
	return s.length
}
func outer = (mv string s, out int) {
	return inner(mv s)
}
pub func main = (Init init) {
	var string s = "forwarded"
	Console.write(outer(mv s).to_string())
	Console.write("\\n")
}
`,
			"mv_string_forwarded",
			"9\n",
			{ raw: true },
		);

		batch.test(
			"plain reads of a mv string param keep the copy semantics",
			`
import System

func store_twice = (ref JsonTree t, mv string s, out int) {
	var int a = t.alloc_node()
	t.set_kind(a, 3)
	t.set_text(a, s.copy())
	var int b = t.alloc_node()
	t.set_kind(b, 3)
	t.set_text(b, s.copy())
	return a + b
}
pub func main = (Init init) {
	var JsonTree tree = JsonTree()
	var string s = "twice"
	var int total = store_twice(ref tree, mv s)
	Console.write(tree.get_text(0))
	Console.write("|")
	Console.write(tree.get_text(1))
	Console.write("|")
	Console.write(total.to_string())
	Console.write("\\n")
}
`,
			"mv_string_plain_reads",
			"twice|twice|1\n",
			{ raw: true },
		);

		batch.test(
			"the keep-the-original spelling still works: set_text(n, s.copy())",
			`
var JsonTree tree = JsonTree()
var int n = tree.alloc_node()
tree.set_kind(n, 3)
var string s = "kept"
tree.set_text(n, s.copy())
Console.write(tree.get_text(n))
Console.write("|")
Console.write(s)
Console.write("\\n")
`,
			"mv_string_keep_copy",
			"kept|kept\n",
		);

		test("the donor is invalidated: reading after mv is a check error", async () => {
			const parsed = parse_with_imports(`
func consume = (mv string s, out int) {
	return s.length
}
pub func main = (Init init) {
	var string s = "gone"
	var int n = consume(mv s)
	Console.write(s)
	Console.write(n.to_string())
}
`);
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors[0].message).toContain("used after mv");
		});

		test("a second mv of the same donor is a check error", async () => {
			const parsed = parse_with_imports(`
func consume = (mv string s, out int) {
	return s.length
}
pub func main = (Init init) {
	var string s = "gone"
	var int a = consume(mv s)
	var int b = consume(mv s)
	Console.write(a + b)
}
`);
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors[0].message).toContain("used after mv");
		});

		// A bare string parameter is a borrow: there is nothing to transfer, so
		// the copy must be spelled (`s.copy()`).
		test("a bare string parameter cannot be transferred out (it is a borrow)", async () => {
			const parsed = parse_with_imports(`
func inner = (mv string s, out int) {
	return s.length
}
func outer = (string s, out int) {
	return inner(mv s)
}
pub func main = (Init init) {
	var string s = "borrowed"
	Console.write(outer(s).to_string())
}
`);
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors[0].message).toContain(
				"bare string parameter is a borrow; declare it 'mv'",
			);
		});

		test("a bare owned-string argument to a mv string param demands the keyword", async () => {
			const parsed = parse_with_imports(`
func consume = (mv string s, out int) {
	return s.length
}
pub func main = (Init init) {
	var string s = "silent"
	var int n = consume(s)
	Console.write(n.to_string())
}
`);
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors[0].message).toContain("Missing 'mv' keyword");
		});

		test("the transferred store takes the buffer raw: no dup in JsonTree_set_text", async () => {
			// The emission receipt: the set_text body stores the parameter's
			// pair directly — no nomen_str_dup / no strdup, no copy call.
			for (const arch of ["c", "aarch64"] as const) {
				const parsed = parse_program(
					`
import System
pub func main = (Init init) {
	var JsonTree tree = JsonTree()
	var int n = tree.alloc_node()
	var string s = "x"
	tree.set_text(n, mv s)
}
`,
					{ arch },
				);
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch, audit: false });
				const code: string = (result as any).code ?? "";
				const idx = code.indexOf("JsonTree_set_text");
				expect(idx).toBeGreaterThan(0);
				const body = code.slice(idx, idx + 700);
				expect(body).not.toContain("nomen_str_dup");
				expect(body).not.toContain("_strdup");
			}
		});

		batch.test(
			"the transferred and taken stores compose",
			`
var JsonTree tree = JsonTree()
var int n = tree.alloc_node()
tree.set_kind(n, 3)
var sb = StringBuilder()
sb.append_string("builder")
var string s = "variable"
tree.set_text(n, mv s)
Console.write(tree.get_text(n))
Console.write("|")
tree.take_text(n, ref sb)
Console.write(tree.get_text(n))
Console.write("\\n")
`,
			"mv_string_take_both",
			"variable|builder\n",
		);

		test("a bare string parameter cannot move into an array literal", async () => {
			const parsed = parse_with_imports(`
func arr = (string command, out int) {
	const a = ["-c", mv command]
	return a.length
}
`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"cannot transfer ownership out of parameter 'command' — a bare string parameter is a borrow; declare it 'mv' (and pass it with 'mv' at the call site), or use 'command.copy()'",
			]);
		});
	});

	describe("const binding taking a moved string", () => {
		// `const s = mv c` owns the transferred pair just like `mv s = c`: the
		// donor is spliced out of its scope, so the binding must be freed at its
		// own scope exit (C skipped it — a leak).
		batch.test(
			"const s = mv c frees s at scope exit",
			`import System

func pick = (int i, out string?) {
	if i > 0 {
		return "v\\{i}"
	}
	return null
}

func first = (int x, out string) {
	const c = pick(x)
	if c == null {
		return "none"
	}
	const s = mv c
	return s + "!"
}

pub func main = () {
	var c = "a" + "b"
	const s = mv c
	Console.write_line(s + first(1) + first(0))
}
`,
			"const_mv_string",
			"abv1!none\n",
			{ raw: true, js: true },
		);
	});
});

// One spelling serves every `T`, so passing on a borrowed one is only wrong for
// a type that owns memory: it would leave the caller's variable empty.
describe("a generic that passes on a value it only borrows", () => {
	const errors_of = (generic: string, use: string) =>
		parse_with_imports(`
mv struct Bag {
	mv List<int> items = List<int>()
}
${generic}
func f = () {
	${use}
}`).errors.map((e) => e.message.split(" — ")[0]);
	const MISSING = "Missing 'mv' keyword for mv parameter 'value'";
	const ADD = "func add<T> = (ref List<T> xs, T a) { xs.push(a) }";
	const TAKE = "func add<T> = (ref List<T> xs, mv T a) { xs.push(mv a) }";
	const USE_BAG = "var xs = List<Bag>()\nvar b = Bag()\nadd(ref xs, b)";

	test("is an error for a type that owns memory", () => {
		expect(errors_of(ADD, USE_BAG)).toEqual([MISSING]);
		expect(errors_of(TAKE, USE_BAG.replace(", b)", ", mv b)"))).toEqual([]);
	});

	test("is fine for one that is copied", () => {
		expect(errors_of(ADD, "var xs = List<int>()\nadd(ref xs, 3)")).toEqual([]);
		expect(errors_of(ADD, 'var xs = List<string>()\nadd(ref xs, "a")')).toEqual([]);
	});

	test("is an error in a generic struct's method", () => {
		const holder = `
mv struct Holder<T> {
	mv List<T> xs = List<T>()
	func put = (ref self, T a) { self.xs.push(a) }
}`;
		expect(errors_of(holder, "var h = Holder<Bag>()\nvar b = Bag()\nh.put(b)")).toEqual([MISSING]);
	});
});
