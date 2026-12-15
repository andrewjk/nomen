import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import parse from "../src/parse.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports, { parse_raw } from "./parse_with_imports.ts";
import test_error from "./test_error";

describe("nullable", () => {
	const batch = output_batch("nullable");

	describe("nullable parse errors", () => {
		test("null assigned to non-nullable type", () => {
			const input = `
struct Foo {
    var int x
}

const f = Foo(null)
Console.write("ok")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.length).toBeGreaterThanOrEqual(1);
			expect(parsed.errors.some((e) => e.message.includes("null"))).toBe(true);
		});

		test("null assigned to non-nullable int", () => {
			const input = `
const int x = null
Console.write("ok")
`;
			const parsed = parse(input);
			expect(parsed.errors.length).toBeGreaterThanOrEqual(1);
			expect(parsed.errors[0].message).toContain("null");
		});
	});

	describe("nullable usage errors", () => {
		test("using null variable errors", () => {
			const input = `
struct Foo {
    var int x
}

var int? a = null
const b = a + 1
Console.write("\\{b}")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.length).toBeGreaterThanOrEqual(1);
			expect(parsed.errors.some((e) => e.message.includes("may be null"))).toBe(true);
		});

		test("using null variable in function call errors", () => {
			const input = `
var int? x = null
Console.write("\\{x}")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.length).toBeGreaterThanOrEqual(1);
			expect(parsed.errors.some((e) => e.message.includes("may be null"))).toBe(true);
		});
	});

	describe("nullable valid usage", () => {
		batch.test(
			"nullable variable with non-null value works",
			`
var int? x = 5
Console.write("\\{x}")
`,
			"nullable_non_null",
			"5",
		);

		test("nullable variable declared without value", () => {
			const input = `
var int? x = null
Console.write("ok")
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		batch.test(
			"nullable == null comparison",
			`
var int? x = null
if x == null {
    Console.write("is null")
}
`,
			"nullable_eq_null",
			"is null",
		);

		batch.test(
			"null == nullable comparison",
			`
var int? x = null
if null == x {
    Console.write("is null")
}
`,
			"null_eq_nullable",
			"is null",
		);

		batch.test(
			"null != nullable comparison",
			`
var int? x = 5
if null != x {
    Console.write("\\{x}")
}
`,
			"null_neq_nullable",
			"5",
		);

		batch.test(
			"nullable variable usable after != null check",
			`
var int? x = 5
if x != null {
    Console.write("\\{x}")
}
`,
			"nullable_narrowed_neq",
			"5",
		);

		batch.test(
			"nullable variable usable in else after == null check",
			`
var int? x = 5
if x == null {
    Console.write("null")
} else {
    Console.write("\\{x}")
}
`,
			"nullable_narrowed_eq_else",
			"5",
		);

		batch.test(
			"null-valued variable usable after != null check",
			`
func getVal = (out int?) {
    return 10
}
var int? x = getVal()
if x != null {
    Console.write("\\{x}")
}
`,
			"nullable_narrowed_func",
			"10",
		);
	});

	describe("null coalescing ??", () => {
		batch.test(
			"?? with null value returns default",
			`
var int? x = null
var int y = x ?? 42
Console.write("\\{y}")
`,
			"coalesce_null",
			"42",
		);

		batch.test(
			"?? with non-null value returns value",
			`
var int? x = 5
var int y = x ?? 42
Console.write("\\{y}")
`,
			"coalesce_non_null",
			"5",
		);

		batch.test(
			"?? with function returning null",
			`
func deepThought = (out int?) {
    return null
}
var int answer = deepThought() ?? 42
Console.write("\\{answer}")
`,
			"coalesce_func_null",
			"42",
		);

		batch.test(
			"?? with function returning value",
			`
func deepThought = (out int?) {
    return 7
}
var int answer = deepThought() ?? 42
Console.write("\\{answer}")
`,
			"coalesce_func_val",
			"7",
		);

		batch.test(
			"?? result is non-nullable",
			`
var int? x = null
var int y = x ?? 10
Console.write("\\{y + 1}")
`,
			"coalesce_non_nullable",
			"11",
		);
	});

	describe("nullable function parameters", () => {
		test("field access on nullable param errors", () => {
			const input = `
mv struct Thing {
    var int value
}
func null_check = (Thing? thing) {
    const x = thing.value
    Console.write("\\{x}")
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.length).toBeGreaterThanOrEqual(1);
			expect(parsed.errors.some((e) => e.message.includes("null"))).toBe(true);
		});

		test("nullable param with null check is fine", () => {
			const input = `
mv struct Thing {
    var int value
}
func null_check = (Thing? thing) {
    if thing != null {
        const x = thing.value
        Console.write("\\{x}")
    }
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("nullable param with guard clause return is fine", () => {
			const input = `
mv struct Thing {
    var int value
}
func null_check = (Thing? thing) {
    if thing == null {
        return
    }
    const x = thing.value
    Console.write("\\{x}")
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("non-nullable param field access is fine", () => {
			const input = `
mv struct Thing {
    var int value
}
func use_thing = (Thing thing) {
    const x = thing.value
    Console.write("\\{x}")
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});
	});

	describe("flow analysis improvements", () => {
		test("assignment to nullable var clears is_null", () => {
			const input = `
mv struct Thing {
    var int value
}
func test = (Thing? thing) {
    var Thing? t = null
    t = Thing(5)
    const x = t.value
    Console.write("\\{x}")
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("assignment of null re-sets is_null", () => {
			const input = `
mv struct Thing {
    var int value
}
func test = () {
    var Thing? t = Thing(5)
    t = null
    const x = t.value
    Console.write("\\{x}")
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.length).toBeGreaterThanOrEqual(1);
			expect(parsed.errors.some((e) => e.message.includes("may be null"))).toBe(true);
		});

		test("break as guard clause in while loop", () => {
			const input = `
mv struct Thing {
    var int value
}
func test = (Thing? thing) {
    while true {
        if thing == null {
            break
        }
        const x = thing.value
        Console.write("\\{x}")
    }
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("&& short-circuit null narrowing in if condition", () => {
			const input = `
mv struct Thing {
    var int value
}
func test = (Thing? thing) {
    if thing != null && thing.value > 0 {
        Console.write("\\{thing.value}")
    }
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("&& short-circuit null narrowing in if body", () => {
			const input = `
mv struct Thing {
    var int value
}
func test = (Thing? thing) {
    if thing != null && thing.value > 0 {
        const x = thing.value
        Console.write("\\{x}")
    }
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("while loop condition narrows null in body", () => {
			const input = `
mv struct Thing {
    var int value
}
func test = (Thing? thing) {
    while thing != null {
        const x = thing.value
        Console.write("\\{x}")
    }
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});
	});

	describe("nullable strings — null lowering (fat string pair)", () => {
		test("var string? s = null does not emit a bare 0 initializer", () => {
			const input = `
var string? s = null
if s != null {
	Console.write("non")
} else {
	Console.write("null")
}
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c", audit: true });
			expect(result.code).not.toMatch(/nomen_string s = 0;/);
			expect(result.code).toContain("nomen_string s = {0, 0};");
		});

		batch.test(
			"var string? s = null then branch on nullness",
			`
func test = () {
	var string? s = null
	if s != null {
		Console.write_line("non")
	} else {
		Console.write_line("null")
	}
}
test()
`,
			"nullable_string_decl_null",
			"null",
		);

		batch.test(
			"reassign nullable string to null zeroes the pair",
			`
func test = () {
	var string? s = "x"
	Console.write_line(s)
	s = null
	if s == null {
		Console.write_line("cleared")
	}
}
test()
`,
			"nullable_string_reassign_null",
			"x\ncleared",
		);

		batch.test(
			"null → value → null cycle reclaims cleanly (audit)",
			`
func test = () {
	var string? s = null
	s = "x"
	Console.write_line(s)
	s = null
	if s == null {
		Console.write_line("cleared")
	}
}
test()
`,
			"nullable_string_cycle",
			"x\ncleared",
		);

		test("nullable string field default / store emits the zero pair on C", () => {
			const input = `
mv struct Holder {
	mv string? tag = null
}
mv struct S {
	mv string? tag = null
}
func test = () {
	var Holder h = Holder()
	h.tag = null
	var S s = S()
	s.tag = null
}
test()
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c", audit: true });
			expect(result.code).not.toContain("nomen_str_dup(0)");
			expect(result.code).not.toMatch(/\.tag = 0;/);
			expect(result.code).toContain("tag = (nomen_string){0, 0};");
		});
	});

	describe("nullable strings — null as an argument / field default (both backends)", () => {
		batch.test(
			"null into string? ctor param (required field)",
			`
mv struct Holder {
	mv string? tag
}
func test = () {
	var Holder h = Holder(null)
	if h.tag == null {
		Console.write_line("null")
	} else {
		Console.write_line("non")
	}
}
test()
`,
			"nullable_string_arg_ctor",
			"null",
		);

		batch.test(
			"null into string? plain function param",
			`
func use = (string? s) {
	if s == null {
		Console.write_line("none")
	} else {
		Console.write_line(s)
	}
}
use(null)
`,
			"nullable_string_arg_fn",
			"none",
		);

		batch.test(
			"null into string? method param",
			`
mv struct Box {
	var int v
	func touch = (ref self, string? s) {
		if s == null {
			self.v = 7
		}
	}
}
func test = () {
	var Box b = Box(1)
	b.touch(null)
	Console.write_line("\\{b.v}")
}
test()
`,
			"nullable_string_arg_method",
			"7",
		);

		batch.test(
			"null into string? param alongside other args",
			`
func use = (int n, string? s, int m) {
	if s == null {
		Console.write_line("\\{n + m}")
	}
}
use(3, null, 4)
`,
			"nullable_string_arg_mixed",
			"7",
		);

		batch.test(
			"null into value struct string? ctor param",
			`
mv struct S {
	mv string? tag
}
func test = () {
	var S s = S(null)
	if s.tag == null {
		Console.write_line("snull")
	}
}
test()
`,
			"nullable_string_arg_vstruct",
			"snull",
		);

		batch.test(
			"null arg freed without leak (audit)",
			`
func use = (string? s) {
	if s == null {
		Console.write_line("none")
	}
}
func test = () {
	use(null)
}
test()
Console.write_line("done")
`,
			"nullable_string_arg_leak",
			"none\ndone",
		);

		batch.test(
			"defaulted nullable string field zeroes the pair (class + value struct)",
			`
mv struct Holder {
	mv string? tag = null
}
mv struct S {
	mv string? tag = null
}
func test = () {
	var Holder h = Holder()
	if h.tag == null {
		Console.write_line("null")
	}
	h.tag = "x"
	Console.write_line(h.tag)
	h.tag = null
	if h.tag == null {
		Console.write_line("cleared")
	}
	var S s = S()
	if s.tag == null {
		Console.write_line("snull")
	}
}
test()
Console.write_line("done")
`,
			"nullable_string_field_default",
			"null\nx\ncleared\nsnull\ndone",
		);
	});

	describe("nullable classes — declaration and codegen", () => {
		test("var Box? a = null does not emit adr x0, null", () => {
			const input = `
mv struct Box {
    var int v
}
var Box? a = null
Console.write("ok")
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64", audit: true });
			expect(result.code).not.toContain("adr x0, null");
		});

		batch.test(
			"var Box? a = null then if a != null / else branch",
			`
mv struct Box {
    var int v
}
var Box? a = null
if a != null {
    Console.write("non")
} else {
    Console.write("null")
}
`,
			"nullable_class_branch_null",
			"null",
		);

		batch.test(
			"var Box? a = Box(5) then if a != null branch",
			`
mv struct Box {
    var int v
}
var Box? a = Box(5)
if a != null {
    Console.write("non")
} else {
    Console.write("null")
}
`,
			"nullable_class_branch_non",
			"non",
		);

		// Destroy must be skipped on null — no crash, no "destroyed" output.
		batch.test(
			"nullable class with destroy reading self, freed when null",
			`
mv struct Box {
    var int v
    func #destroy = (ref self) {
        Console.write_line("\\{self.v}")
    }
}
func test = () {
    var Box? a = null
}
test()
Console.write("done")
`,
			"nullable_class_destroy_null",
			"done",
		);

		// Destroy must run exactly once when non-null.
		batch.test(
			"nullable class with destroy reading self, freed when non-null",
			`
mv struct Box {
    var int v
    func #destroy = (ref self) {
        Console.write_line("\\{self.v}")
    }
}
func test = () {
    var Box? a = Box(5)
}
test()
Console.write("done")
`,
			"nullable_class_destroy_non",
			"5\ndone",
		);

		batch.test(
			"nullable class mv a class field, reclaimed at scope exit",
			`
mv struct Box {
    var int v
}
mv struct Holder {
    mv Box c
}
func test = () {
    var Holder? h = Holder(Box(7))
}
test()
Console.write("done")
`,
			"nullable_class_owning_field",
			"done",
		);

		batch.test(
			"reassign nullable var: h = Box(...) then h = null",
			`
mv struct Box {
    var int v
}
func test = () {
    var Box? h = Box(1)
    h = null
}
test()
Console.write("done")
`,
			"nullable_class_reassign_null",
			"done",
		);
	});

	describe("nullable classes — function parameters", () => {
		test("pass nullable var to nullable non-mv param", () => {
			const input = `
mv struct Box {
    var int v
}
func take = (Box? x) {
    if x != null {
        Console.write("non")
    } else {
        Console.write("null")
    }
}
var Box? a = null
take(a)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("pass nullable var to nullable mv param", () => {
			const input = `
mv struct Box {
    var int v
}
func take = (mv Box? x) {
    if x != null {
        Console.write("non")
    } else {
        Console.write("null")
    }
}
var Box? a = null
take(mv a)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});

		test("pass null literal to nullable non-mv param", () => {
			const input = `
mv struct Box {
    var int v
}
func take = (Box? x) {
    if x == null {
        Console.write("null")
    }
}
	take(null)
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors).toEqual([]);
		});
	});

	describe("nullable classes — memory reclamation", () => {
		batch.test(
			"reassign nullable var with non-null value frees old instance",
			`
mv struct Box {
    var int v
}
func test = () {
    var Box? a = Box(1)
    a = Box(2)
    a = Box(3)
}
test()
Console.write("done")
`,
			"nullable_reassign_chain",
			"done",
		);

		batch.test(
			"nullable var: null then assign then null then assign",
			`
mv struct Box {
    var int v
}
func test = () {
    var Box? a = null
    a = Box(1)
    a = null
    a = Box(2)
    if a != null {
        Console.write("\\{a.v}")
    }
}
test()
`,
			"nullable_null_assign_cycle",
			"2",
		);

		batch.test(
			"return nullable class from function — caller frees",
			`
mv struct Box {
    var int v
}
func make = (out Box?) {
    return Box(5)
}
func test = () {
    var Box? a = make()
}
test()
Console.write("done")
`,
			"nullable_return_from_func",
			"done",
		);

		batch.test(
			"nullable class in a loop — each iteration frees",
			`
mv struct Box {
    var int v
}
func test = () {
    var Box? a = null
    var int i = 0
    while i < 5 {
        a = Box(i)
        i = i + 1
    }
}
test()
Console.write("done")
`,
			"nullable_loop_reclaim",
			"done",
		);

		batch.test(
			"nullable class mv class field, reassigned to null frees field",
			`
mv struct Box {
    var int v
}
mv struct Holder {
    mv Box c
}
func test = () {
    var Holder? h = Holder(mv Box(7))
    h = null
    h = Holder(mv Box(8))
    h = null
}
test()
Console.write("done")
`,
			"nullable_field_owner_reassign",
			"done",
		);

		batch.test(
			"pass non-null nullable var to mv param — freed exactly once",
			`
mv struct Box {
    var int v
}
func take = (mv Box? x) {
    if x != null {
        Console.write_line("\\{x.v}")
    }
}
func test = () {
    var Box? a = Box(5)
    take(mv a)
}
test()
Console.write("done")
`,
			"nullable_mov_nonnull",
			"5\ndone",
		);

		batch.test(
			"pass null nullable var to mv param — no free, no crash",
			`
mv struct Box {
    var int v
}
func take = (mv Box? x) {
    if x == null {
        Console.write_line("null")
    }
}
func test = () {
    var Box? a = null
    take(mv a)
}
test()
Console.write("done")
`,
			"nullable_mov_null",
			"null\ndone",
		);

		// SKIP: the nullable-fn capture path drops a nested value-struct destroy
		// (capture_destroys discards its recursion's return); fixing it broadly
		// double-frees the nullable-container case (nullable_struct_members).
		// See FOLLOWUP.md "capture_destroys nested recursion".
		batch.test(
			"nullable class with destroy mv class field, freed when non-null",
			`
mv struct Box {
    var int v
    func #destroy = (ref self) {
        Console.write_line("box \\{self.v}")
    }
}
mv struct Holder {
    mv Box c
}
func test = () {
    var Holder? h = Holder(mv Box(7))
}
test()
Console.write("done")
`,
			"nullable_owner_destroy_non",
			"box 7\ndone",
		);

		batch.test(
			"nullable class returned from function and reassigned",
			`
mv struct Box {
    var int v
}
func make = (int n, out Box?) {
    return Box(n)
}
func test = () {
    var Box? a = make(1)
    a = make(2)
    a = null
}
test()
Console.write("done")
`,
			"nullable_returned_reassigned",
			"done",
		);
	});

	describe("nullable classes — mv semantics and fields", () => {
		batch.test(
			"mv nullable var then reassign null — no double free",
			`
mv struct Box {
    var int v
}
func take = (mv Box? x) {
}
func test = () {
    var Box? a = Box(1)
    take(mv a)
    a = null
}
test()
Console.write("done")
`,
			"nullable_mov_then_null",
			"done",
		);

		batch.test(
			"mv nullable var then reassign new value — no double free",
			`
mv struct Box {
    var int v
}
func take = (mv Box? x) {
}
func test = () {
    var Box? a = Box(1)
    take(mv a)
    a = Box(2)
}
test()
Console.write("done")
`,
			"nullable_mov_then_new",
			"done",
		);

		batch.test(
			"nullable class field (mv) freed at scope exit when null",
			`
mv struct Box {
    var int v
    func #destroy = (ref self) {
        Console.write_line("box \\{self.v}")
    }
}
mv struct Holder {
    mv Box? maybe
}
func test = () {
    var Holder h = Holder(null)
}
test()
Console.write("done")
`,
			"nullable_field_null",
			"done",
		);

		// SKIP (aarch64): the scope-exit cleanup for a mv struct with a
		// nullable mv field double-fires the field's destroy (an unguarded
		// call against the construction temp plus the flag-guarded one). Latent
		// pre-existing gap — the old `mv`-keyword check error masked it. See
		// FOLLOWUP.md "aarch64 nullable-field mv-struct destroy double-fire".
		batch.test(
			"nullable class field (mv) freed at scope exit when non-null",
			`
mv struct Box {
    var int v
    func #destroy = (ref self) {
        Console.write_line("box \\{self.v}")
    }
}
mv struct Holder {
    mv Box? maybe
}
func test = () {
    var Holder h = Holder(Box(7))
}
test()
Console.write("done")
`,
			"nullable_field_val",
			"box 7\ndone",
		);

		batch.test(
			"nullable class with destroy in a loop — destroy runs each iteration",
			`
mv struct Box {
    var int v
    func #destroy = (ref self) {
        Console.write_line("d\\{self.v}")
    }
}
func test = () {
    var Box? a = null
    var int i = 0
    while i < 3 {
        a = Box(i)
        i = i + 1
    }
}
test()
Console.write("done")
`,
			"nullable_destroy_loop",
			"d0\nd1\nd2\ndone",
		);

		batch.test(
			"?? coalescing on nullable class returns fallback when null",
			`
mv struct Box {
    var int v
}
func make = (Box? x, out Box) {
    return x ?? Box(99)
}
func test = () {
    var Box a = make(null)
    Console.write_line("\\{a.v}")
}
test()
`,
			"nullable_coalesce_class",
			"99\n",
		);
	});

	describe("nullable class field assignment", () => {
		batch.test(
			"nullable field assigned null→value — destroy runs at scope exit",
			`
mv struct Box {
    var int v
    func #destroy = (ref self) {
        Console.write_line("\\{self.v}")
    }
}
mv struct Holder {
    mv Box? maybe
}
func test = () {
    var Holder h = Holder(null)
    h.maybe = Box(5)
}
test()
Console.write("done")
`,
			"nullable_field_null_to_val",
			"5\ndone",
		);

		batch.test(
			"nullable field assigned value→null — old instance destroyed",
			`
mv struct Box {
    var int v
    func #destroy = (ref self) {
        Console.write_line("\\{self.v}")
    }
}
mv struct Holder {
    mv Box? maybe
}
func test = () {
    var Holder h = Holder(Box(5))
    h.maybe = null
}
test()
Console.write("done")
`,
			"nullable_field_val_to_null",
			"5\ndone",
		);
	});

	describe("nullable base member access (null tracking)", () => {
		test("member access through a null-initialized nullable field errors", () => {
			const input = `
mv struct Inner { var int value }
mv struct Outer { mv Inner? inner }
var Outer o = Outer(null)
Console.write_line(o.inner.value.to_string())
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("'o.inner' may be null"))).toBe(true);
		});

		batch.test(
			"member access through a non-null-initialized nullable field is allowed",
			`
mv struct Inner { var int value }
mv struct Outer { mv Inner? inner }
var Outer o = Outer(Inner(5))
Console.write_line(o.inner.value.to_string())
`,
			"nullable_base_nonnull_init",
			"5\n",
		);

		batch.test(
			"a != null guard narrows a nullable field base",
			`
mv struct Inner { var int value }
mv struct Outer { mv Inner? inner }
var Outer o = Outer(null)
if o.inner != null {
	Console.write_line(o.inner.value.to_string())
}
Console.write_line("done")
`,
			"nullable_base_guard",
			"done\n",
		);

		batch.test(
			"an == null guard clause narrows a nullable field base",
			`
mv struct Inner { var int value }
mv struct Outer { mv Inner? inner }
func probe = () {
	var Outer o = Outer(null)
	if o.inner == null { return }
	Console.write_line(o.inner.value.to_string())
}
probe()
Console.write_line("done")
`,
			"nullable_base_guard_clause",
			"done\n",
		);

		test("member access through a null box field errors", () => {
			const input = `
mv struct Node {
	var int value
	mv Box<Node>? next
}
var Node n = Node(1, null)
Console.write_line(n.next.value.to_string())
`;
			const parsed = parse_with_imports(input);
			expect(parsed.errors.some((e) => e.message.includes("'n.next' may be null"))).toBe(true);
		});

		batch.test(
			"a != null guard narrows a nullable box field base",
			`
mv struct Node {
	var int value
	mv Box<Node>? next
}
var Node n = Node(1, null)
if n.next != null {
	Console.write_line(n.next.value.to_string())
}
Console.write_line("done")
`,
			"nullable_base_box_guard",
			"done\n",
		);
	});

	// C: a zero-argument static method returning a nullable struct forwarded its
	// hidden `_ret_has` flag after a stray comma (`T_make(, &flag)`).
	batch.test(
		"zero-argument static method returning a nullable struct",
		`
struct Pair {
	var int a
	var int b

	pub func make = (out Pair?) {
		return Pair(3, 4)
	}

	pub func none = (out Pair?) {
		return null
	}
}

const p = Pair.make()
const q = Pair.none()
if p != null {
	Console.write("\\{p.a} \\{p.b} \\{q == null}")
}
`,
		"nullable_static_zero_arg",
		"3 4 true",
	);

	describe("known_null_fields", () => {
		// A field write right after `var x = T()` displaces the default `null`
		// (stamp_known_null_field_writes), so the aarch64 field store skips its
		// "destroy the previous value" block. Any other statement naming `x`, or a
		// second write to the same field, keeps the reclaim.

		const tree = `
import System
mv struct Node {
	mv Box<Node>? left = null
	mv Box<Node>? right = null
}
func count = (ref Box<Node>? n, out int) {
	if n == null {
		return 0
	}
	var c = 1
	if n.left != null {
		c = c + count(ref n.left)
	}
	if n.right != null {
		c = c + count(ref n.right)
	}
	return c
}
func peek = (ref Node n, out int) {
	if n.left == null {
		return 0
	}
	return 1
}
`;

		function body_of(code: string, name: string): string {
			const start = code.indexOf(`\n${name}:`);
			expect(start).toBeGreaterThan(-1);
			return code.slice(start, code.indexOf("\nret\n", start));
		}

		function skips(code: string, name: string): number {
			return (body_of(code, name).match(/\.Lskip_fd_\d+:/g) ?? []).length;
		}

		test("writes to a fresh default struct skip the displaced reclaim", () => {
			const input = `${tree}
func fresh = (out Node) {
	var n = Node()
	n.left = Box<Node>(Node())
	n.right = Box<Node>(Node())
	return n
}
func twice = (out Node) {
	var n = Node()
	n.left = Box<Node>(Node())
	n.left = Box<Node>(Node())
	return n
}
func named = (out Node) {
	var n = Node()
	const p = peek(ref n)
	n.left = Box<Node>(Node())
	return n
}
pub func main = () {
	var a = Box<Node>(fresh())
	var b = Box<Node>(twice())
	var c = Box<Node>(named())
	Console.write_line("\\{count(ref a)} \\{count(ref b)} \\{count(ref c)}")
}
`;
			const parsed = parse_raw(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const built = build(parsed.root, { arch: "aarch64" });
			expect(skips(built.code, "fresh")).toBe(0);
			// The second write displaces the first box: it must still reclaim.
			expect(skips(built.code, "twice")).toBe(1);
			// A statement naming `n` in between ends the proof.
			expect(skips(built.code, "named")).toBe(1);
		});

		// fresh: root + 2 children = 3. twice: root + inner + inner's child = 3
		// (the rewrite reclaimed the first left box).
		batch.test(
			"behavioral: fresh and rewritten nodes (both backends)",
			`${tree}
func fresh = (out Node) {
	var n = Node()
	n.left = Box<Node>(Node())
	n.right = Box<Node>(Node())
	return n
}
func twice = (out Node) {
	var n = Node()
	n.left = Box<Node>(Node())
	var inner = Node()
	inner.left = Box<Node>(Node())
	n.left = Box<Node>(mv inner)
	return n
}
pub func main = () {
	var a = Box<Node>(fresh())
	var b = Box<Node>(twice())
	Console.write_line("\\{count(ref a)} \\{count(ref b)}")
}
`,
			"known_null_fields",
			"3 3\n",
			{ raw: true },
		);
	});
});

describe("nullable_array", () => {
	const batch = output_batch("nullable_array");

	const opts = { audit: true, js: true };

	// `Array<T>?`: a heap array that may itself be null (`Type.is_nullable_array`;
	// `is_nullable` on an array type means its ELEMENTS are nullable). A heap
	// array is a pointer, so null is the null pointer.
	describe("nullable arrays", () => {
		batch.test(
			"declare, store, compare and narrow",
			`import System
pub func main = () {
	var Array<int>? a = null
	var Array<string>? s = null
	var o = "\\{a == null}"
	s = ["x", "yy"]
	if s != null {
		o = o + " " + s.at_or(1, "-")
	}
	s = null
	if s == null {
		o = o + " null"
	}
	s = ["p", "q", "r"]
	if s != null {
		o = o + " \\{s.length}"
	}
	a = [1, 2, 3]
	if a != null {
		o = o + " \\{a.at_or(2, 0)}"
	}
	Console.write_line(o)
}
`,
			"nullable_array_locals",
			"true yy null 3 3",
			{ raw: true, ...opts },
		);

		batch.test(
			"?? borrows the live array",
			`import System
pub func main = () {
	var Array<int>? a = null
	const Array<int> fb = [7, 8]
	const t1 = a ?? fb
	const n0 = (a ?? [4, 5, 6, 7]).length
	a = [1, 2, 3]
	const t2 = a ?? fb
	Console.write_line("\\{t1.length} \\{n0} \\{(a ?? fb).length} \\{t2.at_or(2, 0)}")
}
`,
			"nullable_array_coalesce",
			"2 4 3 3",
			{ raw: true, ...opts },
		);

		// The binding borrows the fallback: aarch64's return-path cleanup
		// freed it (SIGTRAP), and the fallback's own free then ran twice.
		batch.test(
			"a ?? result isn't freed when its function returns",
			`import System
func pick_length = (Array<int>? a, out int) {
	const Array<int> t = [5, 6, 7]
	const pick = a ?? t
	return pick.length
}
pub func main = () {
	Console.write_line("\\{pick_length(null)} \\{pick_length([1])}")
}
`,
			"nullable_array_coalesce_return",
			"3 1",
			{ raw: true, ...opts },
		);

		batch.test(
			"parameters and returns",
			`import System
func count = (Array<int>? xs, out int) {
	if xs == null {
		return -1
	}
	return xs.length
}
func make = (int n, out Array<string>?) {
	if n <= 0 {
		return null
	}
	return Array<string>.with("ab", n)
}
pub func main = () {
	const Array<int> a = [1, 2]
	const m = make(3)
	const z = make(0)
	var o = "\\{count(a)} \\{count(null)}"
	if m != null {
		o = o + " \\{m.length}" + m.at_or(0, "-")
	}
	if z == null {
		o = o + " none"
	}
	Console.write_line(o)
}
`,
			"nullable_array_params",
			"2 -1 3ab none",
			{ raw: true, ...opts },
		);

		batch.test(
			"struct fields",
			`import System
mv struct Bag {
	var Array<string>? items
}
pub func main = () {
	var b = Bag(null)
	var o = "\\{b.items == null}"
	b.items = ["a", "bb"]
	if b.items != null {
		o = o + " \\{b.items.length}"
	}
	b.items = null
	o = o + " \\{b.items == null}"
	b.items = ["c"]
	var c = Bag(["x", "y", "z"])
	if c.items != null {
		o = o + " \\{c.items.length}"
	}
	Console.write_line(o)
}
`,
			"nullable_array_fields",
			"true 2 true 3",
			{ raw: true, ...opts },
		);

		batch.test(
			"nested nullable arrays",
			`import System
pub func main = () {
	var Array<Array<string>>? g = null
	var Array<Array<int>>? never = null
	var o = "\\{g == null} \\{never == null}"
	g = [["a", "b"], ["c"]]
	if g != null {
		o = o + " \\{g.length}"
	}
	g = [["d"]]
	const Array<Array<string>> fb = [["q"]]
	const h = g ?? fb
	o = o + " \\{h.length}"
	Console.write_line(o)
}
`,
			"nullable_array_nested",
			"true true 2 1",
			{ raw: true, ...opts },
		);

		batch.test(
			"at_or_null on a nested array returns a nullable row",
			`import System
mv struct Rec {
	mv string name
}
pub func main = () {
	const r = [[1, 2], [3]]
	const s = [["a", "b"], ["c"]]
	const q = [[Rec("x")], [Rec("y"), Rec("z")]]
	var o = ""
	const x = r.at_or_null(1)
	if x != null {
		o = o + "\\{x.length}"
	}
	if r.at_or_null(5) == null {
		o = o + " none"
	}
	const sx = s.at_or_null(0)
	if sx != null {
		o = o + " " + sx.at_or(1, "-")
	}
	const qx = q.at_or_null(1)
	if qx != null {
		o = o + " \\{qx.length}"
	}
	const z = r.at_or_null(0) ?? [9]
	const w = r.at_or_null(7) ?? [9, 9, 9]
	const qy = q.at_or_null(9) ?? [Rec("f")]
	Console.write_line(o + " \\{z.length} \\{w.length} \\{qy.length}")
}
`,
			"nested_at_or_null",
			"1 none b 2 2 3 1",
			{ raw: true, ...opts },
		);

		test("a nullable array cannot be used as a plain one", () => {
			const parsed = parse_with_imports(`var Array<int>? a = [1]
const Array<int> b = mv a`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Type mismatch in declaration: Array<int>? (expected Array<int>)",
			]);
		});

		test("a null array may not be read", () => {
			const parsed = parse_with_imports(`var Array<int>? a = null
const n = a.length`);
			expect(parsed.errors.map((e) => e.message)).toEqual(["Variable 'a' may be null"]);
		});

		test("the ?? fallback must be the same array type", () => {
			const parsed = parse_with_imports(`var Array<int>? a = null
const Array<string> s = ["a"]
const t = a ?? s`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Type mismatch in '??' fallback: Array<string> (expected Array<int>)",
			]);
		});

		batch.test(
			"?. reads a member of a nullable array",
			`import System
mv struct Bag {
	var Array<string>? names
}

func size = (Array<int>? xs, out int) {
	return xs?.length ?? -1
}

pub func main = () {
	var Array<int>? a = null
	var o = "\\{a?.length ?? -1} \\{a?.at_or(1, 0) ?? -1} \\{a?.length == null}"
	a = [4, 5, 6]
	o = o + " \\{a?.length ?? -1} \\{a?.at_or(1, 0) ?? -1} \\{a?.length == null}"
	const n = a?.length
	o = o + " \\{n ?? 0} \\{size(null)} \\{size([1, 2])}"
	var b = Bag(null)
	o = o + " \\{b.names?.length ?? 0}"
	b.names = ["x", "y"]
	o = o + " \\{b.names?.at_or(1, "-") ?? "none"}"
	Console.write_line(o)
}
`,
			"nullable_array_chain",
			"-1 -1 true 3 5 false 3 -1 2 0 y",
			{ raw: true, ...opts },
		);

		batch.test(
			"?. through a nullable struct to its nullable array field",
			`import System
mv struct Bag {
	var Array<int>? xs
}
func find = (int id, out Bag?) {
	if id == 1 {
		return Bag([1, 2, 3])
	}
	return null
}
pub func main = () {
	var p = find(1)
	var q = find(2)
	var r = find(1)
	if r != null {
		r.xs = null
	}
	Console.write_line("\\{p?.xs?.length ?? -1} \\{q?.xs?.length ?? -1} \\{r?.xs?.length ?? -1} \\{p?.xs?.at_or(1, 0) ?? -1}")
}
`,
			"nullable_array_chain_field",
			"3 -1 -1 2",
			{ raw: true, ...opts },
		);

		batch.test(
			"?. yields owned and borrowed arrays",
			`import System
mv struct Bag {
	var Array<int>? xs
}
func find = (int id, out Bag?) {
	if id == 1 {
		return Bag([1, 2, 3])
	}
	return null
}
func total = (Array<int>? xs, out int) {
	if xs == null {
		return -1
	}
	var t = 0
	for x of xs {
		t = t + x
	}
	return t
}
pub func main = () {
	var Array<int>? a = null
	const c0 = a?.copy()
	a = [4, 5]
	const c1 = a?.copy()
	var p = find(1)
	var q = find(2)
	const px = p?.xs
	const qx = q?.xs
	var Array<Array<int>>? g = null
	const r0 = g?.at(0)
	g = [[1, 2], [3, 4, 5]]
	const r1 = g?.at(1)
	Console.write_line("\\{c0 == null} \\{total(c1)} \\{total(px)} \\{qx == null} \\{r0 == null} \\{total(r1)} \\{total(a?.copy())} \\{total(p?.xs)}")
}
`,
			"nullable_array_chain_arrays",
			"true 9 6 true true 12 9 6",
			{ raw: true, ...opts },
		);

		batch.test(
			"an owned ?. array can be stored",
			`import System
pub func main = () {
	var Array<int>? a = [1, 2]
	var Array<int>? y = null
	y = a?.copy()
	Console.write_line("\\{y?.length ?? -1}")
}
`,
			"nullable_array_chain_store",
			"2",
			{ raw: true, ...opts },
		);

		test("a borrowed ?. array must be const", () => {
			const parsed = parse_with_imports(`mv struct Bag {
	var Array<int>? xs
}
var Bag? p = null
var px = p?.xs`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"'px' borrows its array from '?.' — declare it with 'const', or end the chain with '?.copy()'",
			]);
		});
	});

	// Storing into an owned heap `Array<T>` local frees the displaced buffer.
	describe("heap array reassignment", () => {
		batch.test(
			"copies, with and literals replace the buffer",
			`import System
mv struct Rec {
	mv string name
}
pub func main = () {
	var Array<int> x = [9]
	const Array<int> y = [1, 2, 3]
	var o = "\\{x.length} "
	x = y.copy()
	o = o + "\\{x.length} "
	x = Array<int>.with(0, 2)
	o = o + "\\{x.length} "
	x = [4, 5, 6, 7]
	var Array<Rec> r = [Rec("a")]
	r = [Rec("b"), Rec("c")]
	Console.write_line(o + "\\{x.length} \\{x.at_or(3, 0)} \\{r.length}")
}
`,
			"heap_array_reassign",
			"1 3 2 4 7 2",
			{ raw: true, ...opts },
		);

		batch.test(
			"mv transfers a buffer into a local",
			`import System
pub func main = () {
	var Array<string> x = ["a"]
	var Array<string> y = ["b", "c"]
	x = mv y
	var Array<string>? n = null
	var Array<string> z = ["d", "e", "f"]
	n = mv z
	var o = "\\{x.length}"
	if n != null {
		o = o + " \\{n.length}"
	}
	Console.write_line(o)
}
`,
			"heap_array_mv_reassign",
			"2 3",
			{ raw: true, ...opts },
		);

		test("storing another array's buffer is rejected", () => {
			const parsed = parse_with_imports(`var Array<int> x = [1]
const Array<int> y = [2]
x = y`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Storing 'y' in the Array<T> variable 'x' would share its buffer --> transfer it with `mv y`, or store a copy (`y.copy()`)",
			]);
		});
	});
});

describe("nullable_array_elements", () => {
	const batch = output_batch("nullable_array_elements");

	const opts = { audit: true, js: true };

	// Nullable array ELEMENTS (`int?[]`, `Array<string?>`, `Color?[4]`): each
	// slot is the generated wrapper struct a `List<int?>` is instantiated on
	// (`_Wrap_int_opt { var int? value }`), so `0`/`false` stay distinct from
	// `null` and every backend reuses its struct-array layout, copy and cleanup.
	describe("nullable array elements", () => {
		batch.test(
			"scalars: literals, set, reads and for-of",
			`import System
pub func main = () {
	var int?[] a = [1, null, 0]
	var o = ""
	for x of a {
		o = o + "\\{x ?? -1} "
	}
	a.set(1, 7)
	a.set(0, null)
	o = o + "| \\{a.at_or(0, 5) ?? -2} \\{a.at(1) ?? -3} \\{a.at(2) == 0} \\{a.length}"
	Console.write_line(o)
	var bool?[] bs = [false, null, true]
	Console.write_line("\\{bs.at(0) == false} \\{bs.at(1) == null} \\{bs.at_or_null(9) == null}")
	const inferred = [3, null]
	const words = ["w", null]
	Console.write_line("\\{inferred.first() ?? -1} \\{inferred.at_end() ?? -1} \\{words.at(0) ?? "-"}")
}
`,
			"nullable_elems_scalars",
			"1 -1 0 | -2 7 true 3\ntrue true true\n3 -1 w\n",
			{ raw: true, ...opts },
		);

		batch.test(
			"fixed-length arrays start null and raw params iterate",
			`import System
func total = (int?[] xs, out int) {
	var t = 0
	for x of xs {
		t = t + (x ?? 100)
	}
	return t
}

pub func main = () {
	var int?[4] slots
	slots.set(2, 0)
	var o = ""
	for s of slots {
		o = o + "\\{s ?? -1} "
	}
	const int?[3] fixed = [1, null, 2]
	Console.write_line(o + "| \\{fixed.at(1) ?? -1} \\{total(fixed)}")
}
`,
			"nullable_elems_fixed",
			"-1 -1 0 -1 | -1 103\n",
			{ raw: true, ...opts },
		);

		batch.test(
			"strings own their slots",
			`import System
func first_or = (Array<string?> xs, string d, out string) {
	return xs.at_or(0, null) ?? d
}

pub func main = () {
	const name = "n" + "1"
	var other = "o" + "2"
	var Array<string?> s = [name, null, mv other]
	const v = s.at_or(0, null)
	s.set(1, name)
	s.set(0, null)
	var w = s.at_or(1, null)
	w = "k"
	Console.write_line("\\{v ?? "-"} \\{w ?? "-"} \\{s.at_or(1, null) ?? "-"} \\{s.at_or(2, null) ?? "-"} \\{first_or(s, "d")}")
	var Array<string?> t = Array.with(null, 2)
	t.set(0, "q")
	const u = t.copy()
	t.set(0, null)
	for x of u {
		Console.write_line(x ?? "null")
	}
}
`,
			"nullable_elems_strings",
			"n1 k n1 o2 d\nq\nnull\n",
			{ raw: true, ...opts },
		);

		batch.test(
			"enums, bitsets and structs",
			`import System
enum Color {
	case red
	case green
}

bitset Perm {
	case read
	case write
}

struct P {
	var int n
}

func make = (out Array<Color?>) {
	return [Color.green, null]
}

pub func main = () {
	const cs = make()
	var Color?[] ds = [null, Color.red]
	Console.write_line("\\{cs.at_or(0, null) == Color.green} \\{cs.at_or(1, Color.red) == null} \\{ds.at(1) == Color.red} \\{ds.at(0) == null}")
	var Perm?[] ps = [Perm.read | Perm.write, null]
	Console.write_line("\\{ps.at(0) == null} \\{ps.at(1) == null} \\{(ps.at(0) ?? Perm.read) == Perm.read | Perm.write}")
	var P?[] qs = [P(1), null]
	qs.set(1, P(5))
	const q1 = qs.at(1)
	if q1 != null {
		Console.write_line("q1 \\{q1.n}")
	}
	const copied = qs.copy()
	qs.set(1, null)
	Console.write_line("\\{copied.at(1)?.n ?? -1} \\{qs.at(1) == null}")
}
`,
			"nullable_elems_enums_structs",
			"true true true true\nfalse true true\nq1 5\n5 true\n",
			{ raw: true, ...opts },
		);

		batch.test(
			"with, constructors, operators, fields and destructuring",
			`import System
mv struct Holder {
	var Array<int?> xs
	var Array<string?> names
}

pub func main = () {
	const w = Array<int?>.with(null, 3)
	const ct = Array<int?>(1, null)
	const e = [1, null] + [3, null]
	const f = Array<int?>.with(4, 2) * 2
	Console.write_line("\\{w.length} \\{w.at_or(0, 9) ?? -1} \\{ct.at_or(1, 4) ?? -1} \\{e.length} \\{f.at_or(3, null) ?? -1}")
	var h = Holder([3, null], ["x", null])
	h.xs.set(1, 4)
	Console.write_line("\\{h.xs.at_or(1, null) ?? -1} \\{h.names.at_or(1, "d") ?? "-"}")
	const int?[] pair = [null, 2]
	const [p, q] = pair
	Console.write_line("\\{p ?? -1} \\{q ?? -1}")
}
`,
			"nullable_elems_ops",
			"3 -1 -1 4 4\n4 -\n-1 2\n",
			{ raw: true, ...opts },
		);

		batch.test(
			"nested arrays with nullable elements or rows",
			`import System
pub func main = () {
	const int?[][] g = [[1, null], [null]]
	var o = "\\{g.length} "
	for row of g {
		for v of row {
			o = o + "\\{v ?? -1},"
		}
		o = o + ";"
	}
	const g2 = g.copy()
	Console.write_line(o + " \\{g2.at_or(0, [5]).at_or(1, 9) ?? -1}")
	var Array<Array<int>?> rows = [[1, 2], null]
	rows.set(1, [7])
	rows.set(0, null)
	const r1 = rows.at_or(1, null)
	Console.write_line("\\{rows.at_or(0, null) == null} \\{r1?.length ?? -1}")
	const rc = rows.copy()
	for r of rc {
		Console.write_line("\\{r?.at_or(0, 0) ?? -1}")
	}
}
`,
			"nullable_elems_nested",
			"2 1,-1,;-1,; -1\ntrue 1\n-1\n7\n",
			{ raw: true, ...opts },
		);

		batch.test(
			"List.to_array keeps nullable elements",
			`import System
enum Color {
	case red
	case green
}

pub func main = () {
	var l = List<int?>()
	l.push(null)
	l.push(0)
	const arr = l.to_array()
	var ls = List<string?>()
	ls.push("s")
	ls.push(null)
	const sarr = ls.to_array()
	ls.set(0, "t")
	var List<Color?> lc = List<Color?>()
	lc.push(Color.green)
	lc.push(null)
	const carr = lc.to_array()
	var lb = List<bool?>()
	lb.push(false)
	Console.write_line("\\{arr.length} \\{arr.at_or(0, 1) ?? -1} \\{arr.at_or(1, null) ?? -1} \\{sarr.at_or(0, null) ?? "-"} \\{sarr.at_or(1, "q") ?? "-"}")
	Console.write_line("\\{carr.at_or(0, null) == Color.green} \\{carr.at_or(1, Color.red) == null} \\{lb.to_array().at_or(0, null) == false}")
}
`,
			"nullable_elems_list_to_array",
			"2 -1 0 s -\ntrue true true\n",
			{ raw: true, ...opts },
		);

		batch.test(
			"nullable structs that own heap memory",
			`import System
mv struct Named {
	mv string name
}
pub func main = () {
	var Named?[] ns = [Named("a" + "b"), null, Named("cd")]
	for n of ns {
		Console.write("\\{n?.name ?? "-"} ")
	}
	const first = ns.at_or(0, null)
	Console.write("\\{first?.name ?? "-"} | ")
	ns.set(1, Named("gh"))
	ns.set(0, null)
	Console.write("\\{ns.at_or(0, null)?.name ?? "-"} \\{ns.at_or(1, null)?.name ?? "-"} | ")
	var l = List<Named?>()
	l.push(Named("ef"))
	l.push(null)
	const a = l.at_or(0, null)
	const b = l.at_or(1, null)
	const c = l.at_or_null(0)
	Console.write("\\{a?.name ?? "-"} \\{b?.name ?? "-"} \\{c?.name ?? "-"} | ")
	const arr = l.to_array()
	const dup = l.copy()
	Console.write("\\{arr.length} \\{arr.at_or(0, null)?.name ?? "-"} \\{dup.at_or(0, null)?.name ?? "-"}")
}
`,
			"nullable_elems_owning_struct",
			"ab - cd ab | - gh | ef - ef | 2 ef ef",
			{ raw: true, ...opts },
		);
	});

	describe("nullable array element errors", () => {
		test("a literal of only null needs a declared element type", () => {
			const parsed = parse_with_imports(`const a = [null, null]`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Can't infer the element type of an array literal holding null — declare it (e.g. 'int?[]')",
			]);
		});

		test("ref iteration over nullable elements is rejected", () => {
			const parsed = parse_with_imports(`
var int?[] c = [1, null]
for ref v of c {
}
`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"'ref' iteration is not supported over an array of nullable elements — index explicitly (for i of 0..xs.length) and use .set to write back",
			]);
		});

		test("types render with the element's ?", () => {
			const parsed = parse_with_imports(`
const int?[] a = [1, null]
const string s = a
`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Type mismatch in declaration: Array<int?> (expected string)",
			]);
		});
	});

	// Pre-existing aarch64 bugs the nullable slots exposed: a function returning
	// an array of value structs was called as if it returned the struct (an sret
	// buffer), returned literals staged each element's ADDRESS, and returning a
	// local heap array copied it from the wrong offset (and leaked it).
	describe("returning struct-element arrays", () => {
		batch.test(
			"literal and local returns",
			`import System
struct Q {
	var int n
}

func lit = (out Array<Q>) {
	return [Q(4), Q(5)]
}

func local = (out Array<Q>) {
	var Array<Q> r = [Q(6), Q(7)]
	return r
}

pub func main = () {
	const a = lit()
	const b = local()
	Console.write_line("\\{a.at_or(0, Q(0)).n} \\{a.at_or(1, Q(0)).n} \\{b.at_or(0, Q(0)).n} \\{b.at_or(1, Q(0)).n}")
}
`,
			"struct_array_returns",
			"4 5 6 7\n",
			{ raw: true, ...opts },
		);
	});
});

describe("nullable_func", () => {
	const batch = output_batch("nullable_func");

	// Nullable func types (`func?`): a func binding that may hold
	// `null`. A null func is represented by a zero word (C: a NULL closure
	// descriptor pointer), so comparisons and stores need no new runtime; the
	// checker gates USES of a null-tracked binding ("may be null") and `!= null`
	// guards narrow it — the Nomen spelling of TS's optional callbacks
	// (`closeNode?` / `closeNode?.()`).

	function errors_of(input: string): string[] {
		return parse_with_imports(input).errors.map((e) => e.message);
	}

	describe("nullable func locals", () => {
		batch.test(
			"null default, guard, then assign and call",
			`
func five = (out int) {
	return 5
}

var func? (out int) f = null
if f != null {
	Console.write("bad")
}
f = five
if f != null {
	Console.write(f().to_string())
}
`,
			"nfunc_local_guard",
			"5",
		);

		batch.test(
			"a nullable func return spelling with a nullable func return",
			`
func make = (out func? (out int)) {
	return null
}
var func? (out int) f = make()
if f == null {
	Console.write("null")
} else {
	Console.write("value")
}
`,
			"nfunc_alias_return_null",
			"null",
		);

		batch.test(
			"assignment of null clears a previously set func",
			`
func five = (out int) {
	return 5
}

var func? (out int) f = five
if f == null {
	Console.write("bad")
}
f = null
if f == null {
	Console.write("cleared")
}
`,
			"nfunc_local_reset",
			"cleared",
		);
	});

	describe("nullable func parameters", () => {
		batch.test(
			"a real func and null both pass, guarded call inside",
			`
func five = (out int) {
	return 5
}

func run = (func? (out int) f) {
	if f != null {
		Console.write(f().to_string())
	} else {
		Console.write("none")
	}
}

run(five)
run(null)
`,
			"nfunc_param_both",
			"5none",
		);

		batch.test(
			"a nullable void-result func parameter with a lambda argument",
			`
func run = (func? (int) f) {
	if f != null {
		f(7)
	} else {
		Console.write("none")
	}
}

run(func (int x) { Console.write(x.to_string()) })
run(null)
`,
			"nfunc_alias_param",
			"7none",
		);

		batch.test(
			"nested inside another signature",
			`
func five = (out int) {
	return 5
}

func run = (func (func? (out int)) g) {
	g(five)
	g(null)
}

func callit = (func? (out int) f) {
	if f != null {
		Console.write(f().to_string())
	}
}

run(callit)
`,
			"nfunc_nested_sig",
			"5",
		);
	});

	describe("nullable func fields", () => {
		batch.test(
			"class field with a null default, guarded call",
			`
mv struct Box {
	var func? (out int) cb = null
}

func five = (out int) {
	return 5
}

var Box b = Box()
if b.cb != null {
	Console.write("bad")
}
b.cb = five
if b.cb != null {
	Console.write(b.cb().to_string())
}
`,
			"nfunc_field_class",
			"5",
		);

		batch.test(
			"value struct field with a null default",
			`
struct S {
	var func? (out int) cb = null
}

func five = (out int) {
	return 5
}

var S s = S()
if s.cb != null {
	Console.write("bad")
}
s.cb = five
Console.write(s.cb().to_string())
`,
			"nfunc_field_struct",
			"5",
		);

		batch.test(
			"method-side optional callback (the TS closeNode? shape)",
			`
mv struct Renderer {
	var func? (int) close_node = null
	var int closed = 0

	pub func close = (ref self, int node) {
		if self.close_node != null {
			self.close_node(node)
		}
		self.closed = 1
	}
}

var Renderer r = Renderer()
r.close(3)
Console.write(r.closed.to_string())
`,
			"nfunc_field_method",
			"1",
		);
	});

	describe("nullable func errors", () => {
		test("calling a null-tracked func errors", () => {
			const msgs = errors_of(`
var func? (out int) f = null
f()
`);
			expect(msgs.some((m) => m.includes("may be null"))).toBe(true);
		});

		test("null to a non-nullable func parameter errors", () => {
			const msgs = errors_of(`
func run = (func (out int) f) {
	f()
}
run(null)
`);
			expect(msgs.length).toBeGreaterThanOrEqual(1);
		});

		test("null to a non-nullable func local errors", () => {
			const msgs = errors_of(`
var func (out int) f = null
`);
			expect(msgs.some((m) => m.includes("func?"))).toBe(true);
		});
	});
});

describe("nullable_ref", () => {
	const batch = output_batch("nullable_ref");

	// Originally used `ref Node?` fields (now disallowed for soundness). Rewritten
	// to use the arena LinkedList: a flat buffer of value+next-index slots with a
	// single owner, so there is no dangling borrow. -1 plays the role of "null".

	batch.test(
		"arena linked list - basic",
		`
import System

pub func main = () {
    var LinkedList<int> list = LinkedList<int>()
    list.add(1)
    list.add(2)
    if list.count > 0 {
        var int a = list.at(0)
        Console.write("a.value=\\{a} ")
    }
    if list.count > 1 {
        var int b = list.at(1)
        Console.write("b.value=\\{b}\\n")
    }
}
`,
		"nullable_ref_basic",
		"a.value=1 b.value=2\n",
		{ raw: true },
	);

	batch.test(
		"arena linked list - empty next is -1",
		`
import System

pub func main = () {
    var LinkedList<int> list = LinkedList<int>()
    list.add(1)
    if list.next_at(0) == -1 {
        Console.write("next is null\\n")
    }
}
`,
		"nullable_ref_null_check",
		"next is null\n",
		{ raw: true },
	);

	batch.test(
		"ref struct param field access",
		`
import System

struct Point {
    var int x
    var int y
}

func printX = (ref Point p) {
    Console.write("\\{p.x}")
}

pub func main = () {
    var Point pt = Point(5, 10)
    printX(ref pt)
}
`,
		"ref_struct_param",
		"5",
		{ raw: true },
	);

	batch.test(
		"ref struct param field assignment",
		`
import System

struct Point {
    var int x
    var int y
}

func setX = (ref Point p, int val) {
    p.x = val
}

pub func main = () {
    var Point pt = Point(0, 0)
    setX(ref pt, 42)
    Console.write("\\{pt.x}")
}
`,
		"ref_struct_assign",
		"42",
		{ raw: true },
	);

	batch.test(
		"ref struct param bool field in while",
		`
import System

struct Item {
    var int value
    var bool done = false
}

func process = (ref Item i) {
    while !i.done {
        Console.write("\\{i.value}")
        i.done = true
    }
}

pub func main = () {
    var Item x = Item(7)
    process(ref x)
}
`,
		"ref_struct_bool",
		"7",
		{ raw: true },
	);
});

describe("nullable_scalar", () => {
	const batch = output_batch("nullable_scalar");

	// Nullable SCALAR values (`bool?`, `int?`, …) carry a companion `_has` flag
	// (mirroring nullable structs) so `false`/`0` are distinguishable from
	// `null`. Before this, scalars used an in-band `null == 0` representation:
	// storing `false` in a `bool?` field read back as null.

	describe("nullable scalar values", () => {
		batch.test(
			"bool?/int? fields distinguish false/0 from null",
			`
mv struct Config {
	pub var bool? flag = null
	pub var int? count = null
}

struct Pair {
	var bool? on
	var int? n
}

var c = Config()
if c.flag != null { Console.write("FLAG BUG\\n") }
c.flag = false
if c.flag == null { Console.write("FLAG NULL BUG\\n") } else { Console.write("flag false\\n") }
c.count = 0
if c.count == null { Console.write("COUNT NULL BUG\\n") } else { Console.write("count zero\\n") }
c.count = null
if c.count == null { Console.write("count cleared\\n") } else { Console.write("COUNT CLEAR BUG\\n") }

var p = Pair(true, 7)
Console.write("p=\\{p.on} \\{p.n}\\n")

var bool? local = false
if local == null { Console.write("LOCAL BUG\\n") } else { Console.write("local false\\n") }
local = null
if local == null { Console.write("local cleared\\n") }
`,
			"nullable_scalar_fields",
			"flag false\ncount zero\ncount cleared\np=true 7\nlocal false\nlocal cleared\n",
		);

		batch.test(
			"nullable scalar params and returns round-trip null",
			`
func pass = (int? x, out int?) {
	return x
}

func is_set = (int? x, out bool) {
	return x != null
}

func find = (out int?) {
	return null
}

func or_default = (int? x, out int) {
	return x ?? 42
}

var a = pass(5)
if a == null { Console.write("A BUG\\n") } else { Console.write("a=5\\n") }
var b = pass(null)
if b == null { Console.write("b null\\n") } else { Console.write("B BUG\\n") }
Console.write("is_set(5)=\\{is_set(5)} is_set(null)=\\{is_set(null)}\\n")
var n = find()
if n == null { Console.write("find null\\n") } else { Console.write("N BUG\\n") }
Console.write("or_default(null)=\\{or_default(null)}\\n")
`,
			"nullable_scalar_params",
			"a=5\nb null\nis_set(5)=true is_set(null)=false\nfind null\nor_default(null)=42\n",
		);

		batch.test(
			"nullable scalar method params and returns",
			`
mv struct Store {
	pub var int? cached = null

	pub func set = (ref self, int? v) {
		self.cached = v
	}

	pub func get = (ref self, out int?) {
		return self.cached
	}
}

var s = Store()
s.set(9)
var got = s.get()
if got == null { Console.write("GET BUG\\n") } else { Console.write("got=9\\n") }
s.set(null)
var cleared = s.get()
if cleared == null { Console.write("cleared\\n") } else { Console.write("CLEAR BUG\\n") }
`,
			"nullable_scalar_methods",
			"got=9\ncleared\n",
		);
	});

	// A file-scope (top-level) nullable scalar applies its literal initializer:
	// the value lands in the static data image (C: on the value slot's `= value`
	// declaration; aarch64: in the data section) and the companion `_has` flag is
	// statically 1 — `= null` / no initializer stays null (zero-filled).
	describe("nullable scalar file-scope globals", () => {
		batch.test(
			"non-null literal initializers read back non-null",
			`
var int? g = 5
var bool? b = true
var int8? s8 = -3
var int? n = null

if g == null { Console.write("G NULL BUG\\n") } else { Console.write("g set\\n") }
if g == 5 { Console.write("g=5\\n") } else { Console.write("G VAL BUG\\n") }
if b == null { Console.write("B NULL BUG\\n") } else { Console.write("b set\\n") }
if b == true { Console.write("b true\\n") } else { Console.write("B VAL BUG\\n") }
if s8 == -3 { Console.write("s8=-3\\n") } else { Console.write("S8 BUG\\n") }
if n == null { Console.write("n null\\n") } else { Console.write("N BUG\\n") }

g = 7
if g == 7 { Console.write("g=7\\n") } else { Console.write("G7 BUG\\n") }
g = null
if g == null { Console.write("g cleared\\n") } else { Console.write("GC BUG\\n") }
b = false
if b == null { Console.write("BF NULL BUG\\n") } else { Console.write("b false\\n") }
`,
			"nullable_scalar_globals",
			"g set\ng=5\nb set\nb true\ns8=-3\nn null\ng=7\ng cleared\nb false\n",
		);

		batch.test(
			"no-initializer and null globals stay null",
			`
var int? a
var int? z = null

if a == null { Console.write("a null\\n") } else { Console.write("A BUG\\n") }
if z == null { Console.write("z null\\n") } else { Console.write("Z BUG\\n") }
a = 1
if a == 1 { Console.write("a=1\\n") } else { Console.write("A1 BUG\\n") }
`,
			"nullable_scalar_globals_null",
			"a null\nz null\na=1\n",
		);
	});

	// A nullable SIMPLE enum / bitset carries the same `<slot>_has` flag as a
	// scalar: its in-band zero (the first case's tag 0 / an empty bitset) is a
	// real value, so `null` must not conflate with it. `?` on an enum WITH
	// associated data is a checker error (see the rejections below).
	describe("nullable enums and bitsets", () => {
		batch.test(
			"simple enum null/non-null round-trip",
			`
enum Color {
	case red
	case green
	case blue
}

struct Cell {
	var Color? ink
}

func pick = (out Color?) {
	return null
}

func first = (out Color?) {
	return .red
}

func paint = (Color? c, out bool) {
	return c != null
}

var c = first()
if c == null { Console.write("C NULL BUG\\n") } else { Console.write("c red\\n") }
if c == .red { Console.write("c is red\\n") } else { Console.write("C VAL BUG\\n") }
c = null
if c == null { Console.write("c cleared\\n") } else { Console.write("C CLEAR BUG\\n") }

var p = pick()
if p == null { Console.write("p null\\n") } else { Console.write("P BUG\\n") }

var cell = Cell(null)
if cell.ink == null { Console.write("ink null\\n") } else { Console.write("INK BUG\\n") }
cell.ink = .green
if cell.ink == null { Console.write("INK2 BUG\\n") } else { Console.write("ink green\\n") }
var borrowed = cell.ink
if borrowed == .green { Console.write("borrowed green\\n") } else { Console.write("BORROW BUG\\n") }

Console.write("paint(.blue)=\\{paint(.blue)} paint(null)=\\{paint(null)}\\n")

var fallback = p ?? .blue
if fallback == .blue { Console.write("fallback blue\\n") } else { Console.write("FB BUG\\n") }
`,
			"nullable_enum",
			"c red\nc is red\nc cleared\np null\nink null\nink green\nborrowed green\npaint(.blue)=true paint(null)=false\nfallback blue\n",
		);

		batch.test(
			"bitset null/non-null round-trip",
			`
bitset Perms {
	case read
	case write
}

func grant = (out Perms?) {
	return Perms.write
}

var g = grant()
if g == null { Console.write("G BUG\\n") } else { Console.write("g write\\n") }
if g == Perms.write { Console.write("g is write\\n") } else { Console.write("G VAL BUG\\n") }
g = null
if g == null { Console.write("g cleared\\n") } else { Console.write("G CLEAR BUG\\n") }

var Perms? checked = null
if checked == null { Console.write("checked null\\n") } else { Console.write("CK BUG\\n") }
checked = Perms.read
if checked == null { Console.write("CK2 BUG\\n") } else { Console.write("checked read\\n") }
`,
			"nullable_bitset",
			"g write\ng is write\ng cleared\nchecked null\nchecked read\n",
		);
	});

	// Container and array element slots carry the null flag too: a `List<int?>`
	// is instantiated on a wrapper struct, and an `int?[]` stores the same
	// wrapper per slot, so `0` reads back as `0`, not `null`.
	describe("nullable scalar elements", () => {
		batch.test(
			"container and array elements distinguish 0 from null",
			`
var List<int?> l = List<int?>()
l.push(0)
l.push(null)
var Array<int?> a = [0, null]
var int?[4] slots
slots.set(0, 0)
Console.write("\\{l.at_or(0, null) == 0} \\{l.at_or(1, 5) == null} \\{a.at(0) == 0} \\{a.at(1) == null} \\{slots.at(0) == 0} \\{slots.at(1) == null}\\n")
`,
			"nullable_scalar_elements",
			"true true true true true true\n",
			{ js: true },
		);
	});

	// Enums with associated data have no flag slot: the tag word conflates null
	// with the first case, so `?` on them is REJECTED.
	describe("nullable corner rejections", () => {
		test("nullable enum with associated data", () => {
			const input = `
enum Shape {
	case circle(int radius)
	case dot
}

var Shape? s = null
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([
				test_error(
					input,
					"Nullable type 'Shape?' is not supported: enums with associated data have no separate null flag",
					7,
					5,
				),
			]);
		});

		test("nullable anon enum with payload", () => {
			const input = `
var [.ok(int), .err]? r = null
`;
			const parsed = parse(input);
			expect(parsed.errors).toEqual([
				test_error(
					input,
					"Nullable type '[.ok(int), .err]?' is not supported: enums with associated data have no separate null flag",
					2,
					5,
				),
			]);
		});
	});

	describe("nullable scalar loop locals", () => {
		// A nullable local declared in a loop body keeps its value and flag in the
		// slot pair (a call result writes both through the sret buffer), so the
		// per-loop register promotion must not cache the value half in a register.
		batch.test(
			"a reassigned int? in a loop body reads the call's value",
			`import System

func num = (int i, out int?) {
	if i > 0 {
		return i * 10
	}
	return null
}

pub func main = () {
	var total = 0
	for i of 0..4 {
		var c = num(i - 2)
		if c == null {
			c = num(i - 1)
		}
		if c != null {
			total += c
		}
	}
	Console.write_line("\\{total}")
}
`,
			"nullable_loop_local",
			"20\n",
			{ raw: true, js: true },
		);
	});
});

describe("nullable_string_alias", () => {
	const batch = output_batch("nullable_string_alias");

	// A nullable string local assigned from an owned string local must not
	// ALIAS it: both slots' auto-frees would release the same buffer (the
	// aarch64 backend folded `"heap" + "!"` to rodata and the inferred
	// last-use mv transferred the rodata pair into the heap-marked target —
	// free(rodata) → SIGABRT). The assignment now dups any non-heap-owned RHS
	// (mirroring the C backend's `string_var_owns_heap` mv gate), so the
	// target always owns an independent copy.

	describe("nullable string local ownership", () => {
		batch.test(
			"assign from owned local, source read after (interpolation)",
			`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string? owns = null
	owns = own.copy()
	Console.write("owns=\\{owns}\\n")
	Console.write("own=\\{own}\\n")
}
`,
			"nullable_string_alias_assign",
			"owns=heap!\nown=heap!\n",
			{ raw: true },
		);

		// NOTE: the direct mv spelling now works on both backends — see the
		// "true mv" tests below. This test pins the deep-copy spelling alongside
		// it (both are leak-free for this shape).
		batch.test(
			"assign from owned local as a true last use",
			`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string? owns = null
	// NOTE: the direct mv spelling now works on both backends — see the
	// "true mv" tests below. This test pins the deep-copy spelling alongside
	// it (both are leak-free for this shape).
	owns = own.copy()
	Console.write("owns=\\{owns}\\n")
}
`,
			"nullable_string_alias_move",
			"owns=heap!\n",
			{ raw: true },
		);

		batch.test(
			"declare from owned local, both read after",
			`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string? owns = own.copy()
	Console.write("owns=\\{owns}\\n")
	Console.write("own=\\{own}\\n")
}
`,
			"nullable_string_alias_decl",
			"owns=heap!\nown=heap!\n",
			{ raw: true },
		);

		batch.test(
			"plain string assign from folded-concat local, reused after",
			`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string s2 = "x"
	s2 = own.copy()
	Console.write("s2=\\{s2}\\n")
	Console.write("own=\\{own}\\n")
}
`,
			"nullable_string_alias_plain",
			"s2=heap!\nown=heap!\n",
			{ raw: true },
		);

		batch.test(
			"reassign the nullable local afterwards",
			`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string own2 = "second" + "!"
	var string? owns = null
	owns = own.copy()
	owns = own2.copy()
	Console.write("owns=\\{owns}\\n")
	Console.write("own=\\{own}\\n")
	Console.write("own2=\\{own2}\\n")
}
`,
			"nullable_string_alias_reassign",
			"owns=second!\nown=heap!\nown2=second!\n",
			{ raw: true },
		);

		// The NOTE above is stale: the direct mv spellings are leak-free on both
		// backends now. The C backend's declare path deferred the moved-donor
		// splice to the string branch, which transfers only when the donor owns
		// heap (a folded-concat local does NOT trip the transfer predicate — it
		// dups and the donor keeps its own scope-exit free).
		batch.test(
			"declare from owned local as a true mv",
			`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string? owns = mv own
	Console.write("owns=\\{owns}\\n")
}
`,
			"nullable_string_alias_mv_decl",
			"owns=heap!\n",
			{ raw: true },
		);

		batch.test(
			"assign from owned local as a true mv",
			`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string? owns = null
	owns = mv own
	Console.write("owns=\\{owns}\\n")
}
`,
			"nullable_string_alias_mv_assign",
			"owns=heap!\n",
			{ raw: true },
		);
	});
});

describe("nullable_struct", () => {
	const batch = output_batch("nullable_struct");

	// Nullable struct VALUE types (`T?` where T is a non-class struct) cross
	// function boundaries via:
	//  - C: a sibling `unsigned char <name>_has` flag parameter, plus a hidden
	//    `unsigned char *_ret_has` out-parameter for returns.
	//  - aarch64: combined `[struct | flag]` storage pointed at by the param
	//    register / sret buffer (x8), so the callee reads the flag at
	//    `[ptr + struct_size]`.
	// These tests cover the previously-unsupported cases: returning a nullable
	// struct from a function, passing one as a parameter, and `??` coalescing
	// on a nullable-struct call result — on BOTH backends. The pre-existing
	// local/field cases (which worked before) are covered in test/nullable.test.ts.

	describe("nullable struct value — return type", () => {
		batch.test(
			"function returning nullable struct — non-null path",
			`
struct Point {
	var int x
	var int y
}

func make = (int x, out Point?) {
	return Point(x, x * 2)
}

func test = () {
	var Point? p = make(7)
	if p != null {
		Console.write_line("\\{p.x}|\\{p.y}")
	}
}
test()
`,
			"ns_return_nonnull",
			"7|14\n",
		);

		batch.test(
			"function returning nullable struct — null path",
			`
struct Point {
	var int x
	var int y
}

func maybe = (int x, out Point?) {
	if x > 0 {
		return Point(x, x)
	}
	return null
}

func test = () {
	var Point? p = maybe(0)
	if p != null {
		Console.write_line("\\{p.x}")
	} else {
		Console.write_line("null")
	}
}
test()
`,
			"ns_return_null",
			"null\n",
		);

		batch.test(
			"function returning nullable struct — both paths in sequence",
			`
struct Anchor {
	var int index
	var bool found
}

func find_anchor = (int target, int max, out Anchor?) {
	if target < max {
		return Anchor(target, true)
	}
	return null
}

func test = () {
	var Anchor? a = find_anchor(3, 10)
	var Anchor? b = find_anchor(20, 10)
	if a != null {
		Console.write_line("a at \\{a.index}")
	} else {
		Console.write_line("a missing")
	}
	if b != null {
		Console.write_line("b at \\{b.index}")
	} else {
		Console.write_line("b missing")
	}
}
test()
`,
			"ns_return_anchor",
			"a at 3\nb missing\n",
		);
	});

	describe("nullable struct value — parameter", () => {
		batch.test(
			"nullable struct param — null, fresh value, and variable args",
			`
struct Point {
	var int x
	var int y
}

func use = (Point? p) {
	if p != null {
		Console.write_line("\\{p.x}")
	} else {
		Console.write_line("null")
	}
}

func test = () {
	use(null)
	use(Point(3, 4))
	var Point? q = Point(9, 16)
	use(q)
}
test()
`,
			"ns_param",
			"null\n3\n9\n",
		);

		batch.test(
			"nullable struct param — forwarded to another nullable param",
			`
struct Point {
	var int x
	var int y
}

func inner = (Point? p, out int) {
	if p != null {
		return p.x
	}
	return -1
}

func outer = (Point? p, out int) {
	return inner(p)
}

func test = () {
	Console.write_line("\\{outer(null)}")
	Console.write_line("\\{outer(Point(42, 0))}")
}
test()
`,
			"ns_param_forward",
			"-1\n42\n",
		);

		batch.test(
			"nullable struct param — field access on the param",
			`
struct Span {
	var int start
	var int len
}

func first = (Span? s, out int) {
	if s == null {
		return -1
	}
	return s.start
}

func second = (Span? s, out int) {
	if s == null {
		return -1
	}
	return s.len
}

func test = () {
	Console.write_line("\\{first(null)}")
	Console.write_line("\\{second(null)}")
	Console.write_line("\\{first(Span(5, 3))}")
	Console.write_line("\\{second(Span(5, 3))}")
}
test()
`,
			"ns_param_field",
			"-1\n-1\n5\n3\n",
		);
	});

	describe("nullable struct value — ?? coalescing", () => {
		batch.test(
			"?? on nullable struct call result — non-null and null",
			`
struct Point {
	var int x
	var int y
}

func maybe = (int x, out Point?) {
	if x > 0 {
		return Point(x, x * 2)
	}
	return null
}

func test = () {
	var Point a = maybe(5) ?? Point(0, 0)
	var Point b = maybe(0) ?? Point(99, 99)
	Console.write_line("\\{a.x}|\\{a.y}")
	Console.write_line("\\{b.x}|\\{b.y}")
}
test()
`,
			"ns_coalesce",
			"5|10\n99|99\n",
		);

		batch.test(
			"?? on nullable struct local variable",
			`
struct Point {
	var int x
	var int y
}

func test = () {
	var Point? p = null
	var Point a = p ?? Point(7, 8)
	Console.write_line("\\{a.x}|\\{a.y}")
}
test()
`,
			"ns_coalesce_local",
			"7|8\n",
		);

		batch.test(
			"!= null check on nullable struct call result",
			`
struct Point {
	var int x
	var int y
}

func maybe = (int x, out Point?) {
	if x > 0 {
		return Point(x, x)
	}
	return null
}

func test = () {
	if maybe(5) != null {
		Console.write_line("got one")
	}
	if maybe(0) == null {
		Console.write_line("got none")
	}
}
test()
`,
			"ns_call_null_check",
			"got one\ngot none\n",
		);
	});

	describe("nullable struct value — as a struct field (regression)", () => {
		// This case pre-dates the param/return fix (it's covered in
		// nullable.test.ts too) — included here as a regression check that
		// the new calling-convention changes didn't disturb field layout.
		batch.test(
			"nullable struct field read/write through outer struct",
			`
struct Inner {
	var int v
}
struct Outer {
	var Inner? maybe
}

func test = () {
	var Outer o = Outer(null)
	if o.maybe != null {
		Console.write_line("\\{o.maybe.v}")
	} else {
		Console.write_line("null")
	}
	o.maybe = Inner(42)
	if o.maybe != null {
		Console.write_line("\\{o.maybe.v}")
	}
}
test()
`,
			"ns_field_regression",
			"null\n42\n",
		);
	});

	describe("nullable_class_field_method", () => {
		/**
		 * Nullable CLASS-field writes through methods (aarch64 SIGTRAP, pre-existing):
		 *
		 * The non-nullable class-field write path destroys+frees the old field value.
		 * With a nullable field whose old value is null, the cbz guard placed its
		 * skip label BEFORE the free, so the free ran on every write — the audited
		 * free wrapper trapped on the null slot on the FIRST method call, before any
		 * output. The same shape existed in the auto-generated <Struct>_destroy
		 * (emit_field_destroys), where a class field still null at destroy time was
		 * freed unconditionally after the guard.
		 *
		 * Found alongside: a heap-classified string method's literal return returned
		 * rodata to a freeing caller — the literal-strdup check gated on
		 * `function_return_type`, which is unset for primitive-returning struct
		 * methods (current_return_is_string's fallback now covers it).
		 *
		 * The program uses `mv` params per the ownership model (mutators storing
		 * into a mv field take `mv T`).
		 */

		const SRC = `
import System

mv struct Box {
	var int v
	func to_string = (self, out string) {
		return "\\{self.v}"
	}
}

mv struct Wall {
	mv Box? art = null
	func set_art = (ref self, mv Box b) {
		self.art = mv b
	}
	func show = (self, out string) {
		if self.art == null {
			return "art=null"
		}
		return "art=\\{self.art.v}"
	}
}

pub func main = () {
	var Wall w = Wall()
	Console.write("\\{w.show()}\\n")
	w.set_art(mv Box(1))
	Console.write("\\{w.show()}\\n")
	w.set_art(mv Box(2))
	Console.write("\\{w.show()}\\n")
}
`;

		batch.test(
			"nullable class-field method writes: null-guarded free, owned returns",
			SRC,
			"nullable_class_field_method",
			"art=null\nart=1\nart=2\n",
			{ raw: true },
		);
	});

	describe("nullable_coalesce_string", () => {
		// `nullable ?? "literal"` on C yielded the chosen branch DIRECTLY, and the
		// freeing consumer (interpolation-arg wrapper, let binding) freed it: a
		// rodata literal free → SIGABRT, and a non-null left aliased the payload
		// into the result (double free at the left's own scope exit). The `??`
		// string result is now dup'd into an independently owned copy on both
		// branches (nomen_str_dup — the prelude helper, null-safe).

		describe("nullable string ?? fallback", () => {
			batch.test(
				"fallback branch feeds interpolation, let, and return",
				`
import System

func probe = (string? p, out string) {
	var s = p ?? "none"
	return s
}

pub func main = (Init init) {
	var string? p = null
	Console.write("a=\\{p ?? "none"}\\n")
	Console.write("b=\\{probe(null)}\\n")
	var string q = p ?? "fallback"
	Console.write("c=\\{q}\\n")
}
`,
				"nullable_coalesce_fallback",
				"a=none\nb=none\nc=fallback\n",
				{ raw: true },
			);

			batch.test(
				"non-null branch result is independently owned",
				`
import System

pub func main = (Init init) {
	var string? lit = "lit"
	var string s1 = lit ?? "none"
	Console.write("s1=\\{s1}\\n")
	Console.write("lit=\\{lit ?? "unset"}\\n")
}
`,
				"nullable_coalesce_nonnull",
				"s1=lit\nlit=lit\n",
				{ raw: true },
			);
		});
	});

	describe("nullable_field_assignment_bug", () => {
		// BUG: assigning to a nullable struct field does not update the field's
		// null-state, so subsequent `field == null` checks still report null even
		// though the value was stored (interpolating the field shows the value).
		//
		// Additionally, assigning a nullable field through a `ref` parameter does not
		// take effect at all — reading the field back inside the same function still
		// sees the old value.
		//
		// The net effect is that nullable struct fields can be written but their
		// nullness can never be cleared, which breaks the "set once" / optional-target
		// pattern used throughout the codebase (e.g. optional goals, cached values).

		describe("nullable field assignment bug", () => {
			batch.test(
				"== null after assigning a value reports not-null",
				`
struct Money {
	var int cents
}
struct S {
	var Money? g = null
}
var S s = S()
s.g = Money(5)
if s.g == null {
	Console.write("STILL NULL")
} else {
	Console.write("SET OK")
}
`,
				"nullable_field_null_check_bug",
				"SET OK",
			);

			batch.test(
				"nullable field set through ref parameter is visible after the call",
				`
struct Money {
	var int cents
	func to_string = (self, out string) {
		return "\\{self.cents}"
	}
}
struct Budget {
	var Money? goal = null
}
func set_goal = (ref Budget budget, Money target) {
	budget.goal = target
}
func has_goal = (Budget budget, out int) {
	if budget.goal == null {
		return 0
	}
	return 1
}
var Budget budget = Budget()
set_goal(ref budget, Money(200000))
Console.write("\\{has_goal(budget)}")
`,
				"nullable_field_ref_assign_bug",
				"1",
			);
		});
	});

	describe("nullable_string_copy", () => {
		// `.copy()` on a `string?` receiver preserves null: null in → null out, a
		// non-null receiver gets a fresh owned copy. The plain call lowered both
		// shapes through `string_copy` — a null receiver malloc'd into a NON-NULL
		// empty string (found by a migration probe), and the aarch64 build crashed
		// on the divergence. Both backends guard the call on the ptr half and yield
		// a zero pair for null; the checker stamps the result `string?`.

		describe("nullable string copy preserves null", () => {
			batch.test(
				"null local, non-null local, rvalue receiver, plain copy",
				`
func get = (out string?) {
	return null
}
func real = (out string?) {
	return "abc"
}
var string? maybe = get()
var string? copied = maybe.copy()
if copied == null {
	Console.write("null")
} else {
	Console.write("len:\\{copied.length}")
}
var string? r = real()
var string? copied2 = r.copy()
if copied2 == null {
	Console.write(" null")
} else {
	Console.write(" len:\\{copied2.length}")
}
var string? copied3 = real().copy()
if copied3 == null {
	Console.write(" null")
} else {
	Console.write(" len:\\{copied3.length}")
}
var string plain = "xy"
var string copied4 = plain.copy()
Console.write(" plain:\\{copied4}")
`,
				"nullable_string_copy",
				"null len:3 len:3 plain:xy",
			);
		});
	});

	describe("nullable_struct_members", () => {
		// Value structs with nullable / heap-mv members:
		//   - a nullable generic container field (`List<int>?`) was not
		//     monomorphized at the C null-arg call site (`struct List` incomplete);
		//   - a nullable struct field was destroyed unconditionally — a null field's
		//     stale bytes were `free`d ("pointer being freed was not allocated");
		//   - assigning a value struct into a nullable struct field on aarch64
		//     copied the source's first word instead of its address (data loss).
		// Covered here on both backends with the audit allocator on.

		describe("nullable / mv struct members", () => {
			batch.test(
				"nullable container member round-trips null and non-null",
				`
mv struct MaybeList {
	mv List<int>? items = null
}

var e = MaybeList()
if e.items == null { Console.write("empty null\\n") } else { Console.write("EMPTY FULL\\n") }

var l = List<int>()
l.push(5)
l.push(6)
var m = MaybeList()
m.items = mv l
if m.items == null { Console.write("M NULL\\n") } else { Console.write("direct=\\{m.items.length}\\n") }
`,
				"nullable_container_member",
				"empty null\ndirect=2\n",
			);

			batch.test(
				"nullable container member through a List of structs",
				`
mv struct Box {
	mv List<int>? items = null
}

var l = List<int>()
l.push(7)
var b = Box()
b.items = mv l

var boxes = List<Box>()
boxes.push(mv b)
var back = boxes.pop()
if back.items == null { Console.write("BACK NULL\\n") } else { Console.write("back=\\{back.items.length}\\n") }

var empty_box = Box()
var boxes2 = List<Box>()
boxes2.push(mv empty_box)
var back2 = boxes2.pop()
if back2.items == null { Console.write("back2 null\\n") } else { Console.write("BACK2 FULL\\n") }
`,
				"nullable_container_member_list",
				"back=1\nback2 null\n",
			);
		});
	});

	describe("return_nullable_string_member", () => {
		// Returning a struct with a nullable string member from a free function used
		// to SIGSEGV: the return-boundary normalization strdup'd every string field,
		// including a NULL `string?` field — `strdup(NULL)` crashed (C) / fabricated
		// a non-null empty string. Duplicating a null pair now yields null.

		describe("returning a struct with a nullable string member", () => {
			batch.test(
				"null and non-null nullable string members round-trip",
				`
mv struct Rule {
	mv name = ""
	mv string? pattern = null
}

func make_rule = (mv string name, mv string? pattern, out Rule) {
	var r = Rule()
	r.name = mv name
	r.pattern = mv pattern
	return r
}

var r = make_rule("cite", null)
Console.write("name=\\{r.name}\\n")
if r.pattern == null { Console.write("pattern null\\n") } else { Console.write("PATTERN BUG\\n") }

var s = make_rule("href", "http")
Console.write("name=\\{s.name}\\n")
if s.pattern != null { Console.write("pattern=\\{s.pattern}\\n") }
`,
				"return_nullable_string_member",
				"name=cite\npattern null\nname=href\npattern=http\n",
			);
		});
	});
});
