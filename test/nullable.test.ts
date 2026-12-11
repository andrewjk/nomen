import { expect, describe, test } from "vite-plus/test";

import build from "../src/build";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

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
	test("nullable variable with non-null value works", async () => {
		const input = `
var int? x = 5
Console.write("\\{x}")
`;
		await build_and_check_output(input, "nullable_non_null", "5");
	});

	test("nullable variable declared without value", () => {
		const input = `
var int? x = null
Console.write("ok")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	test("nullable == null comparison", async () => {
		const input = `
var int? x = null
if x == null {
    Console.write("is null")
}
`;
		await build_and_check_output(input, "nullable_eq_null", "is null");
	});

	test("null == nullable comparison", async () => {
		const input = `
var int? x = null
if null == x {
    Console.write("is null")
}
`;
		await build_and_check_output(input, "null_eq_nullable", "is null");
	});

	test("null != nullable comparison", async () => {
		const input = `
var int? x = 5
if null != x {
    Console.write("\\{x}")
}
`;
		await build_and_check_output(input, "null_neq_nullable", "5");
	});

	test("nullable variable usable after != null check", async () => {
		const input = `
var int? x = 5
if x != null {
    Console.write("\\{x}")
}
`;
		await build_and_check_output(input, "nullable_narrowed_neq", "5");
	});

	test("nullable variable usable in else after == null check", async () => {
		const input = `
var int? x = 5
if x == null {
    Console.write("null")
} else {
    Console.write("\\{x}")
}
`;
		await build_and_check_output(input, "nullable_narrowed_eq_else", "5");
	});

	test("null-valued variable usable after != null check", async () => {
		const input = `
func getVal = (out int?) {
    return 10
}
var int? x = getVal()
if x != null {
    Console.write("\\{x}")
}
`;
		await build_and_check_output(input, "nullable_narrowed_func", "10");
	});
});

describe("null coalescing ??", () => {
	test("?? with null value returns default", async () => {
		const input = `
var int? x = null
var int y = x ?? 42
Console.write("\\{y}")
`;
		await build_and_check_output(input, "coalesce_null", "42");
	});

	test("?? with non-null value returns value", async () => {
		const input = `
var int? x = 5
var int y = x ?? 42
Console.write("\\{y}")
`;
		await build_and_check_output(input, "coalesce_non_null", "5");
	});

	test("?? with function returning null", async () => {
		const input = `
func deepThought = (out int?) {
    return null
}
var int answer = deepThought() ?? 42
Console.write("\\{answer}")
`;
		await build_and_check_output(input, "coalesce_func_null", "42");
	});

	test("?? with function returning value", async () => {
		const input = `
func deepThought = (out int?) {
    return 7
}
var int answer = deepThought() ?? 42
Console.write("\\{answer}")
`;
		await build_and_check_output(input, "coalesce_func_val", "7");
	});

	test("?? result is non-nullable", async () => {
		const input = `
var int? x = null
var int y = x ?? 10
Console.write("\\{y + 1}")
`;
		await build_and_check_output(input, "coalesce_non_nullable", "11");
	});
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

	test("var string? s = null then branch on nullness", async () => {
		const input = `
func test = () {
	var string? s = null
	if s != null {
		Console.write_line("non")
	} else {
		Console.write_line("null")
	}
}
test()
`;
		await build_and_check_output(input, "nullable_string_decl_null", "null");
	});

	test("reassign nullable string to null zeroes the pair", async () => {
		const input = `
func test = () {
	var string? s = "x"
	Console.write_line(s)
	s = null
	if s == null {
		Console.write_line("cleared")
	}
}
test()
`;
		await build_and_check_output(input, "nullable_string_reassign_null", "x\ncleared");
	});

	test("null → value → null cycle reclaims cleanly (audit)", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_string_cycle", "x\ncleared");
	});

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
	test("null into string? ctor param (required field)", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_string_arg_ctor", "null");
	});

	test("null into string? plain function param", async () => {
		const input = `
func use = (string? s) {
	if s == null {
		Console.write_line("none")
	} else {
		Console.write_line(s)
	}
}
use(null)
`;
		await build_and_check_output(input, "nullable_string_arg_fn", "none");
	});

	test("null into string? method param", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_string_arg_method", "7");
	});

	test("null into string? param alongside other args", async () => {
		const input = `
func use = (int n, string? s, int m) {
	if s == null {
		Console.write_line("\\{n + m}")
	}
}
use(3, null, 4)
`;
		await build_and_check_output(input, "nullable_string_arg_mixed", "7");
	});

	test("null into value struct string? ctor param", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_string_arg_vstruct", "snull");
	});

	test("null arg freed without leak (audit)", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_string_arg_leak", "none\ndone");
	});

	test("defaulted nullable string field zeroes the pair (class + value struct)", async () => {
		const input = `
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
`;
		await build_and_check_output(
			input,
			"nullable_string_field_default",
			"null\nx\ncleared\nsnull\ndone",
		);
	});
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

	test("var Box? a = null then if a != null / else branch", async () => {
		const input = `
mv struct Box {
    var int v
}
var Box? a = null
if a != null {
    Console.write("non")
} else {
    Console.write("null")
}
`;
		await build_and_check_output(input, "nullable_class_branch_null", "null");
	});

	test("var Box? a = Box(5) then if a != null branch", async () => {
		const input = `
mv struct Box {
    var int v
}
var Box? a = Box(5)
if a != null {
    Console.write("non")
} else {
    Console.write("null")
}
`;
		await build_and_check_output(input, "nullable_class_branch_non", "non");
	});

	test("nullable class with destroy reading self, freed when null", async () => {
		const input = `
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
`;
		// Destroy must be skipped on null — no crash, no "destroyed" output.
		await build_and_check_output(input, "nullable_class_destroy_null", "done");
	});

	test("nullable class with destroy reading self, freed when non-null", async () => {
		const input = `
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
`;
		// Destroy must run exactly once when non-null.
		await build_and_check_output(input, "nullable_class_destroy_non", "5\ndone");
	});

	test("nullable class mv a class field, reclaimed at scope exit", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_class_owning_field", "done");
	});

	test("reassign nullable var: h = Box(...) then h = null", async () => {
		const input = `
mv struct Box {
    var int v
}
func test = () {
    var Box? h = Box(1)
    h = null
}
test()
Console.write("done")
`;
		await build_and_check_output(input, "nullable_class_reassign_null", "done");
	});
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
	test("reassign nullable var with non-null value frees old instance", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_reassign_chain", "done");
	});

	test("nullable var: null then assign then null then assign", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_null_assign_cycle", "2");
	});

	test("return nullable class from function — caller frees", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_return_from_func", "done");
	});

	test("nullable class in a loop — each iteration frees", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_loop_reclaim", "done");
	});

	test("nullable class mv class field, reassigned to null frees field", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_field_owner_reassign", "done");
	});

	test("pass non-null nullable var to mv param — freed exactly once", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_mov_nonnull", "5\ndone");
	});

	test("pass null nullable var to mv param — no free, no crash", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_mov_null", "null\ndone");
	});

	// SKIP: the nullable-fn capture path drops a nested value-struct destroy
	// (capture_destroys discards its recursion's return); fixing it broadly
	// double-frees the nullable-container case (nullable_struct_members).
	// See FOLLOWUP.md "capture_destroys nested recursion".
	test("nullable class with destroy mv class field, freed when non-null", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_owner_destroy_non", "box 7\ndone");
	});

	test("nullable class returned from function and reassigned", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_returned_reassigned", "done");
	});
});

describe("nullable classes — mv semantics and fields", () => {
	test("mv nullable var then reassign null — no double free", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_mov_then_null", "done");
	});

	test("mv nullable var then reassign new value — no double free", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_mov_then_new", "done");
	});

	test("nullable class field (mv) freed at scope exit when null", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_field_null", "done");
	});

	// SKIP (aarch64): the scope-exit cleanup for a mv struct with a
	// nullable mv field double-fires the field's destroy (an unguarded
	// call against the construction temp plus the flag-guarded one). Latent
	// pre-existing gap — the old `mv`-keyword check error masked it. See
	// FOLLOWUP.md "aarch64 nullable-field mv-struct destroy double-fire".
	test("nullable class field (mv) freed at scope exit when non-null", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_field_val", "box 7\ndone");
	});

	test("nullable class with destroy in a loop — destroy runs each iteration", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_destroy_loop", "d0\nd1\nd2\ndone");
	});

	test("?? coalescing on nullable class returns fallback when null", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_coalesce_class", "99\n");
	});
});

describe("nullable class field assignment", () => {
	test("nullable field assigned null→value — destroy runs at scope exit", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_field_null_to_val", "5\ndone");
	});

	test("nullable field assigned value→null — old instance destroyed", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "nullable_field_val_to_null", "5\ndone");
	});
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

	test("member access through a non-null-initialized nullable field is allowed", async () => {
		const input = `
mv struct Inner { var int value }
mv struct Outer { mv Inner? inner }
var Outer o = Outer(Inner(5))
Console.write_line(o.inner.value.to_string())
`;
		await build_and_check_output(input, "nullable_base_nonnull_init", "5\n");
	});

	test("a != null guard narrows a nullable field base", async () => {
		const input = `
mv struct Inner { var int value }
mv struct Outer { mv Inner? inner }
var Outer o = Outer(null)
if o.inner != null {
	Console.write_line(o.inner.value.to_string())
}
Console.write_line("done")
`;
		await build_and_check_output(input, "nullable_base_guard", "done\n");
	});

	test("an == null guard clause narrows a nullable field base", async () => {
		const input = `
mv struct Inner { var int value }
mv struct Outer { mv Inner? inner }
func probe = () {
	var Outer o = Outer(null)
	if o.inner == null { return }
	Console.write_line(o.inner.value.to_string())
}
probe()
Console.write_line("done")
`;
		await build_and_check_output(input, "nullable_base_guard_clause", "done\n");
	});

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

	test("a != null guard narrows a nullable box field base", async () => {
		const input = `
mv struct Node {
	var int value
	mv Box<Node>? next
}
var Node n = Node(1, null)
if n.next != null {
	Console.write_line(n.next.value.to_string())
}
Console.write_line("done")
`;
		await build_and_check_output(input, "nullable_base_box_guard", "done\n");
	});
});

// C: a zero-argument static method returning a nullable struct forwarded its
// hidden `_ret_has` flag after a stray comma (`T_make(, &flag)`).
test("zero-argument static method returning a nullable struct", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "nullable_static_zero_arg", "3 4 true");
});
