import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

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
	test("function returning nullable struct — non-null path", async () => {
		await build_and_check_output(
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
	});

	test("function returning nullable struct — null path", async () => {
		await build_and_check_output(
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
	});

	test("function returning nullable struct — both paths in sequence", async () => {
		await build_and_check_output(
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
});

describe("nullable struct value — parameter", () => {
	test("nullable struct param — null, fresh value, and variable args", async () => {
		await build_and_check_output(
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
	});

	test("nullable struct param — forwarded to another nullable param", async () => {
		await build_and_check_output(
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
	});

	test("nullable struct param — field access on the param", async () => {
		await build_and_check_output(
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
});

describe("nullable struct value — ?? coalescing", () => {
	test("?? on nullable struct call result — non-null and null", async () => {
		await build_and_check_output(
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
	});

	test("?? on nullable struct local variable", async () => {
		await build_and_check_output(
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
	});

	test("!= null check on nullable struct call result", async () => {
		await build_and_check_output(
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
});

describe("nullable struct value — as a struct field (regression)", () => {
	test("nullable struct field read/write through outer struct", async () => {
		// This case pre-dates the param/return fix (it's covered in
		// nullable.test.ts too) — included here as a regression check that
		// the new calling-convention changes didn't disturb field layout.
		await build_and_check_output(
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

	test("nullable class-field method writes: null-guarded free, owned returns", async () => {
		await build_and_check_output(
			SRC,
			"nullable_class_field_method",
			"art=null\nart=1\nart=2\n",
			true,
		);
	});
});

describe("nullable_coalesce_string", () => {
	// `nullable ?? "literal"` on C yielded the chosen branch DIRECTLY, and the
	// freeing consumer (interpolation-arg wrapper, let binding) freed it: a
	// rodata literal free → SIGABRT, and a non-null left aliased the payload
	// into the result (double free at the left's own scope exit). The `??`
	// string result is now dup'd into an independently owned copy on both
	// branches (nomen_str_dup — the prelude helper, null-safe).

	describe("nullable string ?? fallback", () => {
		test("fallback branch feeds interpolation, let, and return", async () => {
			const input = `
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
`;
			await build_and_check_output(
				input,
				"nullable_coalesce_fallback",
				"a=none\nb=none\nc=fallback\n",
				true,
			);
		});

		test("non-null branch result is independently owned", async () => {
			const input = `
import System

pub func main = (Init init) {
	var string? lit = "lit"
	var string s1 = lit ?? "none"
	Console.write("s1=\\{s1}\\n")
	Console.write("lit=\\{lit ?? "unset"}\\n")
}
`;
			await build_and_check_output(input, "nullable_coalesce_nonnull", "s1=lit\nlit=lit\n", true);
		});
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
		test("== null after assigning a value reports not-null", async () => {
			const input = `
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
`;
			await build_and_check_output(input, "nullable_field_null_check_bug", "SET OK");
		});

		test("nullable field set through ref parameter is visible after the call", async () => {
			const input = `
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
`;
			await build_and_check_output(input, "nullable_field_ref_assign_bug", "1");
		});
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
		test("null local, non-null local, rvalue receiver, plain copy", async () => {
			await build_and_check_output(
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
		test("nullable container member round-trips null and non-null", async () => {
			const input = `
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
`;
			await build_and_check_output(input, "nullable_container_member", "empty null\ndirect=2\n");
		});

		test("nullable container member through a List of structs", async () => {
			const input = `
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
`;
			await build_and_check_output(input, "nullable_container_member_list", "back=1\nback2 null\n");
		});
	});
});

describe("return_nullable_string_member", () => {
	// Returning a struct with a nullable string member from a free function used
	// to SIGSEGV: the return-boundary normalization strdup'd every string field,
	// including a NULL `string?` field — `strdup(NULL)` crashed (C) / fabricated
	// a non-null empty string. Duplicating a null pair now yields null.

	describe("returning a struct with a nullable string member", () => {
		test("null and non-null nullable string members round-trip", async () => {
			const input = `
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
`;
			await build_and_check_output(
				input,
				"return_nullable_string_member",
				"name=cite\npattern null\nname=href\npattern=http\n",
			);
		});
	});
});
