import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import parse from "../src/parse.ts";
import build_and_check_output from "./build_and_check_output.ts";
import { core } from "./spec/_helpers.ts";

describe("nullable chaining as a value (`?.` v2)", () => {
	test("a chain initializes a nullable string local on both arms", async () => {
		const input = `
mv struct Profile {
	mv string nickname
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile("ada")
	}
	return null
}

var p = find(1)
var nick = p?.nickname
Console.write("\\{nick ?? "none"}\\n")
var q = find(2)
var none = q?.nickname
Console.write("\\{none ?? "none"}\\n")
`;
		await build_and_check_output(input, "null_chain_decl_string", "ada\nnone\n", false, {
			js: true,
		});
	});

	test("a chain initializes a nullable scalar local on both arms", async () => {
		const input = `
struct Profile {
	var int score
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(5)
	}
	return null
}

var p = find(1)
var s = p?.score
Console.write("\\{s ?? 0}\\n")
var q = find(2)
var t = q?.score
Console.write("\\{t ?? 0}\\n")
`;
		await build_and_check_output(input, "null_chain_decl_scalar", "5\n0\n", false, { js: true });
	});

	test("a chain assigns through a nullable local on both arms", async () => {
		const input = `
struct Profile {
	var int score
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(5)
	}
	return null
}

var p = find(2)
var int? s = null
s = p?.score
Console.write("\\{s ?? -1}\\n")
var q = find(1)
s = q?.score
Console.write("\\{s ?? -1}\\n")
`;
		await build_and_check_output(input, "null_chain_assign", "-1\n5\n", false, { js: true });
	});

	test("a chain returns a nullable scalar (the flag rides `_ret_has`)", async () => {
		const input = `
struct Profile {
	var int score
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(5)
	}
	return null
}

func score_of = (int id, out int?) {
	var p = find(id)
	return p?.score
}

Console.write("\\{score_of(1) ?? -1}\\n")
Console.write("\\{score_of(2) ?? -1}\\n")
`;
		await build_and_check_output(input, "null_chain_return_scalar", "5\n-1\n", false, { js: true });
	});

	test("a chain returns a nullable string", async () => {
		const input = `
mv struct Profile {
	mv string nickname
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile("ada")
	}
	return null
}

func nick_of = (int id, out string?) {
	var p = find(id)
	return p?.nickname
}

var a = nick_of(1)
Console.write("\\{a ?? "none"}\\n")
var b = nick_of(2)
Console.write("\\{b ?? "none"}\\n")
`;
		// The result is consumed through a local (an owned pair either way).
		await build_and_check_output(input, "null_chain_return_string", "ada\nnone\n", false, {
			js: true,
		});
	});

	test("a nullable-string call coalesces without leaking (producer arms transfer)", async () => {
		const input = `
import System

func f = (out string?) {
	return "hello"
}

func g = (out string) {
	return "fresh"
}

pub func main = (Init init) {
	var s = f() ?? "fb"
	Console.write("s=\\{s}\\n")
	var string? p = null
	var t = p ?? g()
	Console.write("t=\\{t}\\n")
	var string? lit = "lit"
	Console.write("\\{lit ?? "none"}\\n")
}
`;
		// Audit-on: the call left transfers its fresh buffer (dup'ing it would
		// leak the original — the pre-`?.`-v2 `??` shape), the producer
		// fallback transfers too, and the alias arm is dup'd. Every arm yields
		// exactly one owner (FOLLOWUP "`?.` nullable-value residuals").
		await build_and_check_output(
			input,
			"null_chain_call_coalesce",
			"s=hello\nt=fresh\nlit\n",
			true,
		);
	});

	test("a field read on a nullable base coalesces like the chain spelling", async () => {
		const input = `
import System

struct Val {
	var int v
}

func val_of = (int x, out Val?) {
	if x > 0 {
		return Val(x)
	}
	return null
}

pub func main = (Init init) {
	var y = val_of(0)
	Console.write("\\{y.v ?? 0}\\n")
	var z = val_of(7)
	Console.write("\\{z.v ?? 0}\\n")
	var t = y.v ?? -1
	Console.write("\\{t}\\n")
}
`;
		// The plain field spelling used to type as the FIELD type, so the `??`
		// tested the raw field bytes and handed back garbage when the base was
		// null (receipt: `val_of(0)?.v` correct, `var y = val_of(0); y.v ?? 0`
		// garbage on aarch64). The checker now rewrites it to the chain
		// spelling's node shape — the base's `_has` flag joins the test.
		await build_and_check_output(input, "null_chain_field_coalesce", "0\n7\n-1\n", true);
	});

	test("a string field read on a nullable base coalesces (owned on every arm)", async () => {
		const input = `
import System

mv struct Rec {
	mv string name
}

func rec = (int pick, out Rec?) {
	if pick == 1 {
		return Rec("ada")
	}
	return null
}

pub func main = (Init init) {
	var r = rec(0)
	Console.write("\\{r.name ?? "none"}\\n")
	r = rec(1)
	Console.write("\\{r.name ?? "none"}\\n")
}
`;
		await build_and_check_output(input, "null_chain_field_coalesce_string", "none\nada\n", true);
	});

	test("a chain passes a nullable argument (the flag rides the companion param)", async () => {
		const input = `
struct Profile {
	var int score
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(5)
	}
	return null
}

func show = (int? s) {
	Console.write("\\{s ?? -1}\\n")
}

var p = find(1)
show(p?.score)
var q = find(2)
show(q?.score)
`;
		await build_and_check_output(input, "null_chain_arg", "5\n-1\n", false, { js: true });
	});

	test("a method-call hop (`p?.greet(...)`) calls only on the non-null path", async () => {
		const input = `
mv struct Profile {
	mv string nickname
	func greet = (self, string w, out string) {
		return "\\{w} \\{self.nickname}"
	}
}

func find = (int id, out Profile?) {
	if id == 1 {
		return Profile("ada")
	}
	return null
}

var p = find(1)
Console.write("\\{p?.greet("hi") ?? "none"}\\n")
var q = find(2)
Console.write("\\{q?.greet("hi") ?? "none"}\\n")
`;
		await build_and_check_output(input, "null_chain_method_hop", "hi ada\nnone\n", false, {
			js: true,
		});
	});

	test("a chain through a call base evaluates the base once", async () => {
		const input = `
struct Inner {
	var int value
}

struct Outer {
	var Inner inner
}

func mk = (int v, out Outer?) {
	if v > 0 {
		return Outer(Inner(v))
	}
	return null
}

Console.write("\\{mk(7)?.inner.value ?? -1}\\n")
Console.write("\\{mk(0)?.inner.value ?? -1}\\n")
`;
		await build_and_check_output(input, "null_chain_call_base", "7\n-1\n", false, { js: true });
	});

	test("a chain through a method hop continues on its result", async () => {
		const input = `
struct Inner {
	var int value
}

struct Box {
	var Inner inner
	func get = (self, out Inner) {
		return self.inner
	}
}

func mk = (int v, out Box?) {
	if v > 0 {
		return Box(Inner(v))
	}
	return null
}

Console.write("\\{mk(7)?.get().value ?? -1}\\n")
Console.write("\\{mk(0)?.get().value ?? -1}\\n")
`;
		await build_and_check_output(input, "null_chain_method_then_field", "7\n-1\n", false, {
			js: true,
		});
	});

	test("a chain whose final member is itself nullable tests the member's flag", async () => {
		const input = `
struct Inner {
	var int? tag
}

struct Outer {
	var Inner inner
}

func mk = (int v, out Outer?) {
	if v > 0 {
		return Outer(Inner(v))
	}
	return null
}

var a = mk(7)
Console.write("\\{a?.inner.tag ?? -1}\\n")
var b = mk(0)
Console.write("\\{b?.inner.tag ?? -1}\\n")
`;
		// The last hop is a plain `.` onto a nullable field — its own `_has`
		// flag joins the chain's hop tests, so a null tag takes the fallback.
		await build_and_check_output(input, "null_chain_nullable_member", "7\n-1\n", false, {
			js: true,
		});
	});

	test("a null tag on the final member takes the fallback", async () => {
		const input = `
struct Inner {
	var int? tag
}

struct Outer {
	var Inner inner
}

func mk = (out Outer?) {
	return Outer(Inner(null))
}

var a = mk()
Console.write("\\{a?.inner.tag ?? -2}\\n")
`;
		await build_and_check_output(input, "null_chain_null_tag", "-2\n", false, { js: true });
	});

	test("a chain returns a nullable struct member (the flag rides sret)", async () => {
		const input = `
struct Val {
	var int v
}

struct Holder {
	var Val val
}

func mk = (int v, out Holder?) {
	if v > 0 {
		return Holder(Val(v))
	}
	return null
}

func val_of = (int v, out Val?) {
	var h = mk(v)
	return h?.val
}

Console.write("\\{val_of(5)?.v ?? 0}\\n")
Console.write("\\{val_of(0)?.v ?? 0}\\n")
`;
		await build_and_check_output(input, "null_chain_return_struct", "5\n0\n", false, { js: true });
	});

	test("a chain in a return position compiles with no errors (was a v1 build error)", () => {
		const input = `
struct Profile {
	var int score
}
func find = (int id, out Profile?) {
	if id == 1 {
		return Profile(5)
	}
	return null
}
func read = (out int?) {
	var p = find(1)
	return p?.score
}
`;
		const parsed = parse(`import System\n${input}`, core, undefined, { allow_internal: true });
		expect(parsed.errors).toEqual([]);
		const built = build(parsed.root, { arch: "c", audit: true });
		expect(built.errors ?? []).toEqual([]);
	});

	test("a nullable chain cannot be a `??` fallback (the nullness has no carrier there)", () => {
		const input = `import System

struct Profile {
	var int score
}

pub func main = () {
	var Profile? p = null
	var int? x = null
	var y = x ?? p?.score
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"a nullable chain cannot be a '??' fallback — coalesce the chain first ('x ?? (b?.c ?? fb)')",
		]);
	});

	test("`??` on a non-nullable left is an error (the fallback could never run)", () => {
		const input = `import System

pub func main = () {
	var string lit = "lit"
	var s = lit ?? "none"
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"'??' needs a nullable left — 'string' is not nullable; the fallback could never run",
		]);
	});

	test("`??` on a non-nullable scalar left is the same error", () => {
		const input = `import System

pub func main = () {
	var int x = 5
	var y = x ?? 10
}
`;
		const parsed = parse(input, core, undefined, { allow_internal: true });
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"'??' needs a nullable left — 'int' is not nullable; the fallback could never run",
		]);
	});
});

describe("a method call after a `?.` chain (`a?.b.m()`)", () => {
	// The `.m()` continues the chain: it runs only when the chain is
	// non-null, the same as `a?.b?.m()`. It used to be built as a call on
	// the chain's nullable value, which lost a generic field's type
	// arguments (an unresolved `_contains` on a bare `List`).
	const input = `import System
mv struct Holder {
	mv items = List<string>()
}

func find = (int k, out Holder?) {
	if k > 0 {
		var h = Holder()
		h.items.push("e".copy())
		return h
	}
	return null
}

pub func main = () {
	const found = find(1)?.items.contains("e") ?? false
	const missing = find(0)?.items.contains("e") ?? false
	const first = find(1)?.items.at_or(0, "-") ?? "none"
	const none = find(0)?.items.at_or(0, "-") ?? "none"
	const upper = find(1)?.items.at_or(0, "-").to_uppercase() ?? "none"
	const size = find(1)?.items.at_or(0, "-").length ?? -1
	Console.write_line("\\{found} \\{missing} \\{first} \\{none} \\{upper} \\{size}")
}
`;

	test("runs on the non-null and null paths", async () => {
		await build_and_check_output(
			input,
			"null_chain_method_after_field",
			"true false e none E 1",
			true,
			{ js: true },
		);
	});
});

describe("a read after a `?.` chain is nullable (`a?.b.c`)", () => {
	// The read is null whenever the chain is, so a binding of it is
	// nullable. It used to bind as the member's own type (`int`), so `??`
	// on it was rejected and the null path yielded a plain value; on C a
	// built-in member (`.length`) didn't build at all. A chain whose base is
	// a call also failed to build as a reassignment's or a return's value
	// (its hidden base local was declared inside the expression).
	const input = `import System
struct Inner {
	var int score = 7
	var bool ok = true
}

mv struct Holder {
	mv name = "nm".copy()
	var inner = Inner()
	mv items = List<string>()
}

func find = (int k, out Holder?) {
	if k > 0 {
		return Holder()
	}
	return null
}

func score_of = (int k, out int?) {
	return find(k)?.inner.score
}

func show = (int? n, out string) {
	return "\\{n ?? -1}"
}

pub func main = () {
	const len = find(1)?.name.length
	const len0 = find(0)?.name.length
	const sc = find(1)?.inner.score
	const sc0 = find(0)?.inner.score
	const ok = find(1)?.inner.ok
	const ok0 = find(0)?.inner.ok
	const count = find(1)?.items.length
	const count0 = find(0)?.items.length
	Console.write_line("\\{len ?? -1} \\{len0 ?? -1} \\{sc ?? -1} \\{sc0 ?? -1} \\{ok ?? false} \\{ok0 ?? false} \\{count ?? -1} \\{count0 ?? -1}")
	var n = find(0)?.inner.score
	Console.write_line("\\{n ?? -1}")
	n = find(1)?.inner.score
	Console.write_line("\\{n ?? -1}")
	Console.write_line("\\{score_of(1) ?? -1} \\{score_of(0) ?? -1} \\{show(find(1)?.inner.score)} \\{show(find(0)?.inner.score)}")
}
`;

	test("binds, reassigns, returns and passes on the non-null and null paths", async () => {
		await build_and_check_output(
			input,
			"null_chain_bound_read",
			"2 -1 7 -1 true false 0 -1\n-1\n7\n7 -1 7 -1",
			true,
			{ js: true },
		);
	});

	test("binding it to a non-nullable type is an error", () => {
		const parsed = parse(
			`import System
mv struct Holder {
	mv name = "nm".copy()
}

func find = (int k, out Holder?) {
	return null
}

pub func main = () {
	const int v = find(1)?.name.length
	Console.write_line("\\{v}")
}
`,
			core,
			undefined,
			{ allow_internal: true },
		);
		expect(parsed.errors.map((e) => e.message)).toEqual(["Variable 'v' may be null"]);
	});
});

describe("an operator needs a value, not a nullable chain or call", () => {
	const prelude = `import System
mv struct Holder {
	mv name = "nm".copy()
	var n = 3
	var ok = true
}

func find = (int k, out Holder?) {
	if k > 0 {
		return Holder()
	}
	return null
}

func maybe = (int k, out int?) {
	if k > 0 {
		return k
	}
	return null
}
`;

	const errors_of = (body: string): string[] =>
		parse(`${prelude}\npub func main = () {\n\t${body}\n}\n`, core, undefined, {
			allow_internal: true,
		}).errors.map((e) => e.message);

	test("arithmetic, ordering, unary and logical operators reject one", () => {
		const chain = (op: string) =>
			`'${op}' needs a value, but the chain may be null --> coalesce it first with '??'`;
		expect(errors_of(`const v = find(1)?.n + 1\n\tConsole.write_line("\\{v}")`)).toContain(
			chain("+"),
		);
		expect(
			errors_of(`const v = 1 + find(1)?.name.length\n\tConsole.write_line("\\{v}")`),
		).toContain(chain("+"));
		expect(errors_of(`if find(1)?.n > 1 {\n\t\tConsole.write_line("big")\n\t}`)).toEqual([
			chain(">"),
		]);
		expect(errors_of(`const v = -find(1)?.n\n\tConsole.write_line("\\{v}")`)).toEqual([chain("-")]);
		expect(errors_of(`const v = !find(1)?.ok\n\tConsole.write_line("\\{v}")`)).toContain(
			chain("!"),
		);
		expect(errors_of(`if find(1)?.ok && true {\n\t\tConsole.write_line("ok")\n\t}`)).toEqual([
			chain("&&"),
		]);
		expect(errors_of(`const v = maybe(1) * 2\n\tConsole.write_line("\\{v}")`)).toContain(
			"'*' needs a value, but the call may be null --> coalesce it first with '??'",
		);
	});

	test("equality and a coalesced operand are fine, and compare on both paths", async () => {
		await build_and_check_output(
			`${prelude}
pub func main = () {
	const a = find(1)?.n == 3
	const b = find(0)?.n == 3
	const c = find(0)?.n == null
	const d = find(1)?.n != null
	const e = maybe(2) == 2
	const f = maybe(0) != 2
	const g = (find(0)?.n ?? 10) + 1
	const h = -(find(1)?.n ?? 0)
	Console.write_line("\\{a} \\{b} \\{c} \\{d} \\{e} \\{f} \\{g} \\{h}")
}
`,
			"null_chain_operators",
			"true false true true true true 11 -3",
			true,
			{ js: true },
		);
	});
});
