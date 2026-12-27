import { expect, test, describe } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { compile_main, compile_module } from "./spec/_helpers.ts";

describe("comptime_ints", () => {
	// Comptime integers + arithmetic + the user `#error` directive (the
	// Comptime II backlog item 1). The `#if`/`#switch` condition grammar gains
	// int literals, `+ - * / %` arithmetic and `< <= > >=` comparisons;
	// `META.info(T).field_count` exposes a comptime int; `#error "message"` is
	// a live-arm compile error the `#if` fold can gate.

	test("#if folds int arithmetic and comparisons", () => {
		const body = `
		#if 2 * 3 + 1 > 6 {
			Console.write_line("arm")
		} else {
			nonexistent_dead()
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("#switch case arms take int conditions", () => {
		const body = `
		#switch {
			case META.arch == "aarch64" && 1 + 1 == 3 -> nonexistent_dead()
			case META.platform == "macos" -> Console.write_line("mac")
			case 10 % 3 == 2 { Console.write_line("also true but unreachable") }
			case _ -> nonexistent_dead_too()
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("comptime division by zero is a compile error", () => {
		const errors = compile_main(`#if 1 / 0 == 0 { }`, { arch: "c", platform: "macos" });
		expect(errors.some((e) => e.message.includes("compile-time division by zero"))).toBe(true);
		const mod = compile_main(`#if 5 % 0 == 0 { }`, { arch: "c", platform: "macos" });
		expect(mod.some((e) => e.message.includes("compile-time division by zero"))).toBe(true);
	});

	test("int/string cross-kind comparison is an error", () => {
		const errors = compile_main(`#if 1 == "a" { }`, { arch: "c", platform: "macos" });
		expect(errors.some((e) => e.message.includes("compares an int with a string"))).toBe(true);
	});

	test("ordering comparisons need int operands", () => {
		const errors = compile_main(`#if "a" < "b" { }`, { arch: "c", platform: "macos" });
		expect(
			errors.some((e) => e.message.includes("'<' in a #if condition needs int operands")),
		).toBe(true);
	});

	test("unary minus folds in a condition", () => {
		const body = `
		#if -(2 + 3) == -5 {
			Console.write_line("arm")
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("#error fires when the statement walk reaches it", () => {
		const errors = compile_module(`#error "Feature X needs the C backend"`);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toBe("Feature X needs the C backend");
	});

	test("#error inside a dead #if arm never fires", () => {
		const body = `
		#if META.arch == "js" {
			#error "this module needs a native target"
		}
		func f = () {
			#if 1 == 2 {
				#error "unreachable"
			}
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("#error inside a live #if arm fires with the message", () => {
		const errors = compile_main(`#if META.arch == "c" { #error "no C support for this module" }`, {
			arch: "c",
			platform: "macos",
		});
		expect(errors.some((e) => e.message === "no C support for this module")).toBe(true);
	});

	test("#error takes a string literal", () => {
		const errors = compile_module(`#error 42`);
		expect(errors.some((e) => e.message.includes(`#error takes a string literal`))).toBe(true);
	});

	test("META.info(T).field_count is a comptime int", () => {
		const body = `
		struct Point {
			var int x
			var int y
		}
		func probe = () {
			var n = META.info(Point).field_count
			if n == 2 {
				Console.write_line("two fields")
			}
		}
	`;
		// The value rewrites to an int literal per block (rewrite_meta_name_chains);
		// the `if` stays a runtime test on the literal — it compiles clean.
		expect(compile_module(body)).toEqual([]);
	});

	test("field_count drives per-field dispatch inside #for arms", () => {
		const body = `
		struct Single {
			var int only
		}
		func f = () {
			#for field of META.info(Single).fields {
				if META.info(Single).field_count == 1 {
					Console.write_line(field.name)
				} else {
					nonexistent_dead()
				}
			}
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});
});

describe("comptime_iterables", () => {
	const batch = output_batch("comptime_iterables");

	// Compile-time iterables (stage 6): the `#for` iterable surface beyond
	// `META.info(T).fields`. Ranges first — `#for i of 0..16`, exclusive end
	// like the runtime range-for; the binding is an int VALUE referenced as
	// `#i` in expressions and `#{i}` in name templates.

	batch.test(
		"comptime ranges drive generated functions and folded expressions",
		`
import System

#for i of 0..4 {
	pub func slot_#{i} = (out int) {
		return #i * 100
	}
}

pub func main = () {
	var total = 0
	#for i of 0..3 {
		total = total + #i
	}
	Console.write_line(total.to_string())
	Console.write_line(slot_2().to_string())
	Console.write_line(slot_0().to_string())
}
`,
		"comptime_range",
		"3\n200\n0\n",
		{ raw: true, js: true },
	);

	test("a comptime-constant condition over the range binding folds", () => {
		const body = `
		func probe = (out string) {
			#for i of 0..3 {
				if #i == 1 {
					return "one"
				}
			}
			return "none"
		}
	`;
		// The arm's `if` folds per iteration: iteration 1 returns "one", the
		// others fold to an empty arm.
		expect(compile_module(body)).toEqual([]);
	});

	test("an empty range generates nothing (exclusive end)", () => {
		const body = `
		#for i of 5..5 {
			pub func never_#{i} = (out int) { return #i }
		}
		func probe = (out int) {
			return 1
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("range bounds must be comptime ints", () => {
		const errors = compile_module(`
		func f = (int n) {
			#for i of 0..n {
				var x = #i
			}
		}
	`);
		expect(errors.some((e) => e.message.includes("needs comptime int bounds"))).toBe(true);
	});

	test("a range binding is a value — no members, bare use is an error", () => {
		const errors = compile_module(`
		#for i of 0..2 {
			var a = i
		}
	`);
		expect(errors.some((e) => e.message.includes("'#i' is the comptime value"))).toBe(true);
		const member = compile_module(`
		#for i of 0..2 {
			var a = i.name
		}
	`);
		expect(member.some((e) => e.message.includes("value bindings have no members"))).toBe(true);
	});
});

describe("comptime_layout", () => {
	// Layout introspection (COMPTIME.md stage 7): META.size_of(T),
	// META.align_of(T) and META.offset_of(T, "field") fold to comptime ints
	// from the SAME layout walk the backends lay out with
	// (build_common/layout.ts).
	//
	// The model: an 8-byte vtable word leads every struct value; fields follow
	// in packed (alignment-descending) order, each aligned to its natural
	// width; the total is tail-padded to 8. A dead `else` arm that names a
	// nonexistent function proves the live arm was chosen by the folded value.

	const C_TARGET = { arch: "c", platform: "macos" } as const;
	const AARCH64_TARGET = { arch: "aarch64", platform: "macos" } as const;

	test("size_of folds the packed struct layout", () => {
		// Packed order (alignment-descending): big, mid, flag —
		// big @8, mid @16, flag @20; total 21 → tail-padded to 24.
		const body = `
		struct Sample {
			var int64 big
			var bool flag
			var int32 mid
		}
		func probe = () {
			if META.size_of(Sample) == 24 {
				Console.write_line("size")
			} else {
				dead_wrong_size()
			}
		}
	`;
		expect(compile_main(body, C_TARGET)).toEqual([]);
	});

	test("offset_of folds each field's packed offset", () => {
		const body = `
		struct Sample {
			var int64 big
			var bool flag
			var int32 mid
		}
		func probe = () {
			if META.offset_of(Sample, "big") == 8 {
				Console.write_line("big")
			} else {
				dead_wrong_big()
			}
			if META.offset_of(Sample, "mid") == 16 {
				Console.write_line("mid")
			} else {
				dead_wrong_mid()
			}
			if META.offset_of(Sample, "flag") == 20 {
				Console.write_line("flag")
			} else {
				dead_wrong_flag()
			}
		}
	`;
		expect(compile_main(body, C_TARGET)).toEqual([]);
	});

	test("align_of returns natural alignment", () => {
		const body = `
		func probe = () {
			if META.align_of(bool) == 1 {
				Console.write_line("bool")
			} else {
				dead_bool()
			}
			if META.align_of(int32) == 4 {
				Console.write_line("int32")
			} else {
				dead_int32()
			}
			if META.align_of(int) == 8 {
				Console.write_line("int")
			} else {
				dead_int()
			}
			if META.align_of(string) == 8 {
				Console.write_line("string")
			} else {
				dead_string()
			}
		}
	`;
		expect(compile_main(body, C_TARGET)).toEqual([]);
	});

	test("scalars and strings fold to their storage widths", () => {
		const body = `
		func probe = () {
			if META.size_of(bool) == 1 {
				Console.write_line("bool")
			} else {
				dead_bool()
			}
			if META.size_of(char) == 1 {
				Console.write_line("char")
			} else {
				dead_char()
			}
			if META.size_of(int32) == 4 {
				Console.write_line("int32")
			} else {
				dead_int32()
			}
			if META.size_of(int) == 8 {
				Console.write_line("int")
			} else {
				dead_int()
			}
			if META.size_of(string) == 16 {
				Console.write_line("string")
			} else {
				dead_string()
			}
		}
	`;
		expect(compile_main(body, C_TARGET)).toEqual([]);
	});

	test("nested structs lay out inline; enums fold to tag + payload", () => {
		// Inner: vt + int32 → 12 → 16. Outer: inner @8, tag @24 → 32.
		// Mode (no payloads) is a tag word; Payload's int payload pads to 16.
		const body = `
		struct Inner {
			var int32 a
		}
		struct Outer {
			var Inner inner
			var int tag
		}
		enum Mode {
			case on
			case off
		}
		enum Payload {
			case fixed(int pixels)
		}
		func probe = () {
			if META.size_of(Inner) == 16 {
				Console.write_line("inner")
			} else {
				dead_inner()
			}
			if META.size_of(Outer) == 32 {
				Console.write_line("outer")
			} else {
				dead_outer()
			}
			if META.offset_of(Outer, "tag") == 24 {
				Console.write_line("tag")
			} else {
				dead_tag()
			}
			if META.size_of(Mode) == 8 {
				Console.write_line("mode")
			} else {
				dead_mode()
			}
			if META.size_of(Payload) == 16 {
				Console.write_line("payload")
			} else {
				dead_payload()
			}
		}
	`;
		expect(compile_main(body, C_TARGET)).toEqual([]);
	});

	test("nullable fields fold to their companion-flag layout", () => {
		// WithOpt: x @8; Point p @16 (24 bytes) + 8-byte _has flag → 48.
		// OptFlag: bool maybe @8 (1 byte) + 1-byte _has → 10 → 16.
		const body = `
		struct Point {
			var int x
			var int y
		}
		struct WithOpt {
			var int x
			var Point? p
		}
		struct OptFlag {
			var bool? maybe
		}
		func probe = () {
			if META.size_of(WithOpt) == 48 {
				Console.write_line("with_opt")
			} else {
				dead_with_opt()
			}
			if META.offset_of(WithOpt, "p") == 16 {
				Console.write_line("p")
			} else {
				dead_p()
			}
			if META.size_of(OptFlag) == 16 {
				Console.write_line("opt_flag")
			} else {
				dead_opt_flag()
			}
		}
	`;
		expect(compile_main(body, C_TARGET)).toEqual([]);
	});

	test("trait-declared fields join the conformer's layout", () => {
		// V: own x @8; trait tail tag (string, 16) @16 → 32.
		const body = `
		trait Tagged {
			mv tag = "trait-default"
		}
		struct V : Tagged {
			var x = 1
		}
		func probe = () {
			if META.size_of(V) == 32 {
				Console.write_line("size")
			} else {
				dead_size()
			}
			if META.offset_of(V, "tag") == 16 {
				Console.write_line("tag")
			} else {
				dead_tag()
			}
		}
	`;
		expect(compile_main(body, C_TARGET)).toEqual([]);
	});

	test("a folded size works as an ordinary int", () => {
		// Pair: a @8, b @16 → 24 (3 words). The comptime ints compose with the
		// ordinary arithmetic both at file scope (a const initializer) and in a
		// runtime expression.
		const body = `
		struct Pair {
			var int64 a
			var int32 b
		}
		const int WORDS = META.size_of(Pair) / 8
		func probe = () {
			var bytes = META.size_of(Pair) * 2
			if WORDS == 3 && bytes == 48 {
				Console.write_line("ok")
			}
		}
		pub func main = () {
			probe()
		}
	`;
		expect(compile_module(body, C_TARGET)).toEqual([]);
	});

	test("offset_of composes with field.name inside a #for arm", () => {
		const body = `
		struct Pair {
			var int64 a
			var int32 b
		}
		func dump = () {
			#for field of META.info(Pair).fields {
				if META.offset_of(Pair, field.name) >= 8 {
					Console.write_line(field.name)
				} else {
					dead_negative_offset()
				}
			}
		}
	`;
		expect(compile_main(body, C_TARGET)).toEqual([]);
	});

	test("size_of(T) defers over a type parameter and folds per specialization", () => {
		// Item: vt + int64 → 16; int is one word. The generic declaration alone
		// never folds (T unbound) and never errors; each specialization folds
		// its own arm — the dead side (with its unknown call) is never checked.
		const body = `
		struct Item {
			var int64 id
		}
		func probe_wide = (type T, out string) {
			if META.size_of(T) == 16 {
				return "wide"
			} else {
				dead_not_wide()
			}
			return "word"
		}
		func probe_word = (type T, out string) {
			if META.size_of(T) == 16 {
				dead_too_wide()
			}
			return "word"
		}
		pub func main = () {
			Console.write_line(probe_wide(Item))
			Console.write_line(probe_word(int))
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("size_of follows the target ABI for fixed-array fields", () => {
		// The one C/native divergence: a fixed stack-array field is a length
		// header + elements on aarch64 (8 + 32), an inline C array on the C
		// target (32). Buf: 48 native, 40 on C.
		const c_body = `
		struct Buf {
			var uint64[4] slots
		}
		func probe = () {
			if META.size_of(Buf) == 40 {
				Console.write_line("c")
			} else {
				dead_wrong_c_size()
			}
		}
	`;
		expect(compile_main(c_body, C_TARGET)).toEqual([]);
		const native_body = `
		struct Buf {
			var uint64[4] slots
		}
		func probe = () {
			if META.size_of(Buf) == 48 {
				Console.write_line("aarch64")
			} else {
				dead_wrong_native_size()
			}
		}
	`;
		expect(compile_main(native_body, AARCH64_TARGET)).toEqual([]);
	});

	test("a generic spelling is a compile error", () => {
		const errors = compile_module(`
		func probe = () {
			var a = META.size_of(List)
		}
	`);
		expect(
			errors.some((e) =>
				e.message.includes(
					"META.size_of: 'List' is generic — reflect over a concrete instantiation",
				),
			),
		).toBe(true);
	});

	test("wrong arity reports the spelling that works", () => {
		const errors = compile_module(`
		func probe = () {
			var a = META.size_of()
		}
	`);
		expect(errors.some((e) => e.message.includes("META.size_of takes a type name"))).toBe(true);

		const offset_errors = compile_module(`
		struct Point {
			var x = 0
		}
		func probe = () {
			var a = META.offset_of(Point)
		}
	`);
		expect(
			offset_errors.some((e) => e.message.includes(`META.offset_of takes a type and a field name`)),
		).toBe(true);

		const field_errors = compile_module(`
		struct Point {
			var x = 0
		}
		func probe = () {
			var a = META.offset_of(Point, 42)
		}
	`);
		expect(
			field_errors.some((e) => e.message.includes(`META.offset_of takes a field name string`)),
		).toBe(true);
	});
});

describe("comptime_members", () => {
	const batch = output_batch("comptime_members");

	// `#if`/`#for` at struct/trait-body scope (the Comptime II backlog's stage-3
	// item) and declaration generation (stage 6): arms hold members, a `#for`
	// generates fields/methods per reflected item, and `#{field.name}` splices
	// the binding's comptime members into member/type names.

	test("a struct-body #if selects fields per target", () => {
		const body = `
		pub struct Config {
			pub var a = 1
			#if META.arch == "c" {
				pub var c_only = 7
			} else {
				pub var portable = 9
			}
		}
		func probe = (out int) {
			var c = Config()
			return c.c_only
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
		const other = compile_main(body, { arch: "aarch64", platform: "macos" });
		expect(other.some((e) => e.message.includes("Field not found: c_only"))).toBe(true);
	});

	test("a struct-body #switch selects methods per target", () => {
		const body = `
		pub struct Gate {
			#switch {
				case META.platform == "macos" {
					pub func open = (self, out string) { return "mac" }
				}
				case META.platform == "linux" {
					pub func open = (self, out string) { return "linux" }
				}
				case _ {
					pub func open = (self, out string) { return "generic" }
				}
			}
		}
		func probe = (out string) {
			var g = Gate()
			return g.open()
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
		expect(compile_main(body, { arch: "c", platform: "linux" })).toEqual([]);
		expect(compile_main(body, { arch: "c", platform: "windows" })).toEqual([]);
	});

	batch.test(
		"a struct-body #for generates fields via $name splices",
		`
import System

pub struct Pair {
	pub var x = 1
	pub var y = 2
}

pub struct Mirror {
	#for field of META.info(Pair).fields {
		pub var #{field.name} = 5
	}
}

pub func main = () {
	var m = Mirror()
	Console.write_line("\\{m.x + m.y}")
}
`,
		"comptime_member_fields",
		"10\n",
		{ raw: true, js: true },
	);

	batch.test(
		"a struct-body #for generates methods; Self binds to the conformer",
		`
import System

pub struct Base {
	pub var a = 1
	pub var b = 2
}

pub struct Accessor {
	#for field of META.info(Base).fields {
		pub func get_#{field.name} = (self, out string) {
			return META.info(#self).name + "." + field.name
		}
	}
	pub var n = 0
}

pub func main = () {
	var acc = Accessor()
	Console.write_line(acc.get_a())
	Console.write_line(acc.get_b())
}
`,
		"comptime_member_methods",
		"Accessor.a\nAccessor.b\n",
		{ raw: true, js: true },
	);

	test("a trait body can carry #if-selected and #for-generated defaults", () => {
		const body = `
		pub struct Base {
			pub var a = 1
		}

		pub trait Features {
			#if META.arch == "c" {
				func c_feature = (self, out int) { return 1 }
			}
			#for field of META.info(Base).fields {
				func count_#{field.name} = (self, out int) { return 0 }
			}
		}

		pub struct Impl: Features {
			pub var n = 0
		}

		func probe = (Impl i, out int) {
			return i.c_feature() + i.count_a()
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("a generic struct cannot reflect at body scope — loud error", () => {
		const errors = compile_module(`
		pub struct Bad<T> {
			#for field of META.info(T).fields {
				var x = 0
			}
		}
	`);
		// The diagnostic names the host type and the parameter that never binds
		// there (formerly the opaque "META.info: unknown type 'T'").
		expect(
			errors.some(
				(e) =>
					e.message.includes("'Bad<T>' body scope cannot defer") &&
					e.message.includes("'T' is the host's own type parameter"),
			),
		).toBe(true);
	});

	test("only fields and methods can be generated at type scope", () => {
		const errors = compile_module(`
		pub struct Base {
			pub var a = 1
		}
		pub struct Bad {
			#for field of META.info(Base).fields {
				Console.write_line(field.name)
			}
		}
	`);
		expect(errors.some((e) => e.message.includes("only fields and methods"))).toBe(true);
	});

	batch.test(
		"declaration generation: a struct per reflected field, used by name",
		`
import System

pub struct Config {
	pub var int http = 3
	pub var int disk = 4
}

#for field of META.info(Config).fields {
	pub mv struct #{field.name}: Stringable {
		pub var int value
		pub func tag = (self, out string) {
			return META.info(#self).name
		}
	}
}

pub func main = () {
	var h = http(7)
	var d = disk(9)
	Console.write_line(h.tag())
	Console.write_line(h.to_string())
	Console.write_line("\\{d.value == 9}")
}
`,
		"comptime_declaration_gen",
		"http\nhttp(value=7)\ntrue\n",
		{ raw: true, js: true },
	);

	batch.test(
		"prefix splices work on struct and trait names",
		`
import System

pub struct Ids {
	pub var user = 0
	pub var order = 0
}

#for field of META.info(Ids).fields {
	pub mv struct id_#{field.name}: Equatable {
		pub var int value = 0
	}
}

pub func main = () {
	var u = id_user()
	var o = id_order()
	Console.write_line("\\{u == u}")
	Console.write_line("\\{u != u}")
}
`,
		"comptime_prefix_splice",
		"true\nfalse\n",
		{ raw: true, js: true },
	);

	batch.test(
		"suffix and middle template splices",
		`
import System

pub struct Ids {
	pub var user = 0
	pub var order = 0
}

pub struct Mirrors {
	#for field of META.info(Ids).fields {
		pub var int #{field.name}_id = 0
		pub func handle_#{field.name}_event = (self, out string) {
			return "handled " + field.name
		}
	}
}

pub func main = () {
	var m = Mirrors()
	Console.write_line("\\{m.user_id == 0}")
	Console.write_line(m.handle_order_event())
}
`,
		"comptime_suffix_splice",
		"true\nhandled order\n",
		{ raw: true, js: true },
	);

	batch.test(
		"type splices mirror the source field's type into generated members",
		`
import System

pub mv struct Config {
	pub var int timeout = 0
	pub mv string label = ""
}

#for field of META.info(Config).fields {
	pub mv struct #{field.name} {
		pub var #{field.type.name} stored
	}
}

pub func main = () {
	var t = timeout(30)
	var l = label("hi")
	Console.write_line("\\{t.stored == 30}")
	Console.write_line("\\{t.stored == 31}")
	Console.write_line("\\{l.stored == "hi"}")
}
`,
		"comptime_type_splice",
		"true\nfalse\ntrue\n",
		{ raw: true, js: true },
	);

	batch.test(
		"string tables generate per-word handlers",
		`
import System

#for word of ["get", "post"] {
	pub func handle_#{word} = (out string) {
		return "handled " + #word
	}
}

pub func main = () {
	Console.write_line(handle_get())
	Console.write_line(handle_post())
}
`,
		"comptime_table",
		"handled get\nhandled post\n",
		{ raw: true, js: true },
	);

	test("table entries must be comptime strings", () => {
		const errors = compile_module(`
		func f = (int n) {
			#for w of [1, 2] {
				var x = #w
			}
		}
	`);
		expect(errors.some((e) => e.message.includes("needs comptime string entries"))).toBe(true);
	});

	test("a malformed splice is a compile error", () => {
		const errors = compile_module(`
		pub struct Base {
			pub var a = 1
		}
		pub struct Bad {
			#for field of META.info(Base).fields {
				var #{nope.name} = 0
			}
		}
	`);
		expect(errors.some((e) => e.message.includes("dotted path over the '#for' binding"))).toBe(
			true,
		);
	});
});
