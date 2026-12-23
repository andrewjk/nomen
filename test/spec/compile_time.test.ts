// SPEC.md examples: compile-time conditionals, layout and type parameters.

import { describe, expect, test } from "vite-plus/test";

import { compile_main, compile_module } from "./_helpers.ts";

describe("compile_time_conditionals", () => {
	// SPEC.md, "Compile-Time Conditionals" — one test per fenced code block.
	// Every block pins its compile target explicitly so the fold is
	// deterministic regardless of host.

	test("#switch selects the matching arm per target", () => {
		const body = `
		#switch {
			case META.arch == "aarch64" -> Console.write_line("arm")
			case META.arch == "c" { Console.write_line("c target") }
		} else {
			Console.write_line("other")
		}
	`;
		expect(compile_main(body, { arch: "aarch64", platform: "macos" })).toEqual([]);
		expect(compile_main(body, { arch: "c", platform: "linux" })).toEqual([]);
	});

	test("#for unrolls per field — the binding drives names, reads and writes", () => {
		const body = `
		mv struct Tagged {
			var int n
			mv string label
		}
		func zero_ints = (mv Tagged c, mv out Tagged) {
			#for field of META.info(Tagged).fields {
				if field.type.name == "int" {
					field.set(c, 0)
				}
			}
			return c
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("#for defers in a generic body and expands at specialization", () => {
		const body = `
		struct Point {
			var int x
			var int y
		}
		func describe<T> = (T value, out string) {
			var s = META.info(T).name + "("
			#for field of META.info(T).fields {
				s = s + field.name + " "
			}
			s = s + ")"
			return s
		}
		pub func main = () {
			Console.write_line(describe(Point(1, 2)))
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("META.info over an unknown type errors at the loop", () => {
		const errors = compile_module(`
		func f = () {
			#for field of META.info(Nope).fields {
				var x = 1
			}
		}
	`);
		expect(errors.some((e) => e.message.includes("META.info: unknown type 'Nope'"))).toBe(true);
	});

	test("attributes attach to structs and fields", () => {
		const body = `
		@sql_table("users")
		pub mv struct User {
			@rename("user_name"), @sql_type("VARCHAR")
			mv string user_name
			var int age
			@deprecated
			mv string old_field
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("META.attr / has_attr drive a generic metadata consumer", () => {
		const body = `
		@sql_table("users")
		pub mv struct User {
			@Name("user_name")
			mv string user_name
			var int age
		}
		func keys<T> = (T value, out string) {
			var s = META.info(T).attr("sql_table") + ": "
			#for field of META.info(T).fields {
				if field.has_attr("rename") {
					s = s + field.attr("rename")
				} else {
					s = s + field.name
				}
				s = s + ","
			}
			return s
		}
		pub func main = () {
			Console.write_line(keys(User("jane", 31)))
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("#if with a bare else mirrors the runtime if", () => {
		const body = `
		#if META.arch == "c" {
			Console.write_line("portable path")
		} else {
			Console.write_line("not c")
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
		expect(compile_main(body, { arch: "aarch64", platform: "macos" })).toEqual([]);
	});

	test("equality against a target constant compiles clean", () => {
		expect(
			compile_main(`#if META.arch == "c" { Console.write_line("portable path") }`, {
				arch: "c",
				platform: "macos",
			}),
		).toEqual([]);
	});

	test("conditions are bools — a bare META value is an error", () => {
		const errors = compile_main(`#if META.arch { }`, { arch: "c", platform: "macos" });
		expect(
			errors.some((e) =>
				e.message.includes(`#if condition must be a bool — compare META values with == / !=`),
			),
		).toBe(true);
	});

	test("declaration scope: a whole struct is selected per platform", () => {
		const body = `
		#if META.platform == "macos" {
			struct MacOnly {
				pub func hello = (self, out string) {
					return "mac"
				}
			}
		}
	`;
		expect(compile_module(body, { arch: "c", platform: "macos" })).toEqual([]);
		expect(compile_module(body, { arch: "c", platform: "linux" })).toEqual([]);
	});

	test("a function body may switch implementation per target", () => {
		const body = `
		func clamp8 = (int v, out int) {
			#if META.arch == "aarch64" {
				return v
			} else {
				if v < 0 { return 0 }
				if v > 255 { return 255 }
				return v
			}
		}
	`;
		expect(compile_module(body, { arch: "aarch64", platform: "macos" })).toEqual([]);
		expect(compile_module(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("conditions compose ints and arithmetic", () => {
		const body = `
		#if META.arch == "c" && 2 + 3 >= 4 {
			Console.write_line("portable path")
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
		expect(compile_main(body, { arch: "aarch64", platform: "macos" })).toEqual([]);
	});

	test("an #error inside a folded-away arm never fires", () => {
		const body = `
		#if META.arch == "js" {
			#error "this module needs a native target"
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
		expect(compile_main(body, { arch: "aarch64", platform: "macos" })).toEqual([]);
	});

	test("a live #error fails the compile with its message", () => {
		const errors = compile_module(`#error "Feature X requires a license header"`);
		expect(errors.some((e) => e.message === "Feature X requires a license header")).toBe(true);
	});

	test("an #error message can be a comptime interpolated string", () => {
		const body = `
		struct Point {
			var int x = 0
		}
		func probe = () {
			#for field of META.info(Point).fields {
				#error "field \\{field.name} is not allowed here"
			}
		}
	`;
		const errors = compile_module(body);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toBe("field x is not allowed here");
	});

	test("an #error message that cannot fold is a compile error", () => {
		const body = `
		func probe = (string name) {
			#error "bad \\{name}"
		}
	`;
		const errors = compile_module(body);
		expect(errors.some((e) => e.message.includes("must fold to a comptime string"))).toBe(true);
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
				Console.write_line("two")
			}
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("a type body can gate its own members per target", () => {
		const body = `
		struct Config {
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
		expect(
			compile_main(body, { arch: "aarch64", platform: "macos" }).some((e) =>
				e.message.includes("Field not found: c_only"),
			),
		).toBe(true);
	});

	test("#{...} names a type anywhere a type can go", () => {
		const body = `
		@soa
		pub struct Star {
			pub var int x
			pub var float y
		}

		#for t of META.types_with("soa") {
			pub mv struct #{t.name}Columns {
				#for f of META.info(#t).fields {
					pub mv #{f.name} = List<#{f.type}>()
				}
				pub func push = (ref self, #{t.name} row) {
					#for f of META.info(#t).fields {
						f.get(self).push(f.get(row))
					}
				}
			}
		}

		func probe = () {
			var stars = StarColumns()
			stars.push(Star(3, 8.5))
			stars.push(Star(6, 1.5))
			for x of stars.x {
				Console.write_line("\\{x}")   // 3, then 6
			}
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("a struct-body #for generates fields and methods via $ splices", () => {
		const body = `
		pub struct Base {
			pub var a = 1
		}

		pub struct Mirror {
			#for field of META.info(Base).fields {
				pub var #{field.name} = 0
				pub var #{field.name}_count = 0
				pub var #{field.type.name} mirrored
				pub func get_#{field.name} = (self, out string) {
					return META.info(#self).name + "." + field.name
				}
			}
		}

		func probe = (out string) {
			var m = Mirror(0)
			return m.get_a()
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("declaration generation: a struct per reflected field, used by name", () => {
		const body = `
		pub struct Config {
			pub var http = 3
			pub var disk = 4
		}

		#for field of META.info(Config).fields {
			pub mv struct #{field.name}: Stringable {
				pub var int value
				pub func tag = (self, out string) {
					return META.info(#self).name
				}
			}
		}

		func probe = (out string) {
			var h = http(7)
			return h.tag()
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("declaration generation: an enum per table entry", () => {
		const body = `
		#for w of ["get", "post"] {
			pub enum Route_#{w} {
				case known
				case unknown
			}
		}

		var r = Route_get.known
	`;
		expect(compile_module(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("declaration generation: an extend adds peer members to existing types", () => {
		const body = `
		@entity
		pub struct User {
			pub var int id
		}

		#for t of META.types_with("entity") {
			extend struct #{t.name} {
				pub func kind = (self, out string) {
					return t.name
				}
			}
		}

		var u = User(1)
		Console.write_line(u.kind())
	`;
		expect(compile_module(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("declaration generation with a literal name prefix", () => {
		const body = `
		pub struct Ids {
			pub var user = 0
		}

		#for field of META.info(Ids).fields {
			pub mv struct id_#{field.name}: Equatable {
				pub var int value
			}
		}

		func probe = (out bool) {
			var u = id_user(3)
			return u == u && u.value == 3
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});
});

describe("comptime_layout", () => {
	// SPEC.md, "Layout Introspection" — one test per fenced code block. Every
	// block pins the compile target so the fold is deterministic regardless of
	// host (sizes follow the target ABI for fixed-array fields).
	test("size_of/offset_of fold from the packed layout", () => {
		const body = `
		struct Pair {
			var int64 a
			var int32 b
		}
		const PAIR_BYTES = META.size_of(Pair)
		func probe = () {
			if META.offset_of(Pair, "b") == 16 {
				Console.write_line("b follows a")
			}
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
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
				}
			}
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("offset_of over a missing field errors naming the type", () => {
		const body = `
		struct Point {
			var x = 0
			var y = 0
		}
		func probe = () {
			var a = META.offset_of(Point, "z")
		}
	`;
		const errors = compile_main(body, { arch: "c", platform: "macos" });
		expect(errors.some((e) => e.message === "META.offset_of: type 'Point' has no field 'z'")).toBe(
			true,
		);
	});
});

describe("comptime_type_params", () => {
	// docs/SPEC.md, "Type Parameters (`type T`)" — one test per fenced block.

	test("a type parameter takes the bare type name at the call site", () => {
		const body = `
		struct Point {
			var x = 0
			var y = 0
		}
		func zero = (type T, out T) {
			var x = T()
			return x
		}
		const int z = zero(int)
		const p = zero(Point)
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("reflection composes: META.info(T) and #for inside a type-param function", () => {
		const body = `
		mv struct Sample {
			var count = 0
			mv label = ""
		}
		func describe = (type T, out string) {
			var s = META.info(T).name + "("
			#for field of META.info(T).fields {
				s = s + field.name + " "
			}
			return s + ")"
		}
		const names = describe(Sample)
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("a non-type argument is rejected at the call", () => {
		const errors = compile_module(`
		func f = (type T, out int) {
			return 0
		}
		const int bad = f("Point")
	`);
		expect(
			errors.some((e) => e.message.includes("a 'type' parameter takes a bare type name")),
		).toBe(true);
	});

	// Prose claims: per-specialization folding eliminates dead arms; a generic
	// function forwards its parameter as a `type` argument.

	test("META.is_struct(T) folds per specialization — the dead arm is never checked", () => {
		const body = `
		func probe = (type T, out string) {
			if META.is_struct(T) {
				return struct_path(T)
			} else {
				return "builtin:" + META.name(T)
			}
		}
		pub func main = () {
			Console.write_line(probe(int))
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});

	test("a generic parameter forwards as a `type` argument", () => {
		const body = `
		func inner = (type U, out string) {
			return META.info(U).name
		}
		func outer<T> = (T value, out string) {
			return inner(T) + " <- " + META.info(T).name
		}
		pub func main = () {
			Console.write_line(outer(1))
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});

	// Prose claims: a `type` argument may be a generic instantiation, which
	// flattens to the mono name and composes with reflection.

	test("a generic instantiation names the mono as a type argument", () => {
		const body = `
		func name_of = (type T, out string) {
			return META.info(T).name
		}
		const s = name_of(List<int>)
	`;
		expect(compile_module(body)).toEqual([]);
	});
});
