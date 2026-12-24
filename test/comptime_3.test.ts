import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, test, describe } from "vite-plus/test";

import build from "../src/build";
import build_js from "../src/build_js/build_js.ts";
import { get_library } from "../src/lib.ts";
import type FunctionNode from "../src/nodes/FunctionNode.ts";
import parse from "../src/parse.ts";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";
import { compile_main, compile_module } from "./spec/_helpers.ts";

describe("comptime_nested_for", () => {
	// Nested `#for` (the stage-6 residual): a member loop inside a generated
	// type's body — or a body loop inside another loop's arm — is left for its
	// OWN expansion. The outer rewrite rewrites only the nested loop's iterable
	// (it may reference the outer binding, `META.info(#t).fields`) and stamps
	// the enclosing bindings on it; the inner expansion folds inner templates
	// against the inner binding and outer references through the stamped stack.

	test("a member loop nested in a generated struct expands against its own binding", () => {
		const body = `
		struct Base {
			var width = 0
		}
		#for w of META.info(Base).fields {
			mv struct S_#{w.name} {
				#for f of META.info(Base).fields {
					var #{f.name} = 0
				}
			}
		}
		pub func main = () {
			var s = S_width()
			Console.write_line("ok")
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("an inner arm composes with the outer binding (stack)", () => {
		// `w.name` (outer) and `f.name` (inner) fold per nested expansion — the
		// composed method returns "width/width".
		const body = `
		struct Base {
			var width = 0
		}
		#for w of META.info(Base).fields {
			mv struct S_#{w.name} {
				#for f of META.info(Base).fields {
					var #{f.name} = 0
					pub func describe_#{f.name} = (self, out string) {
						return w.name + "/" + f.name
					}
				}
			}
		}
		pub func main = () {
			var s = S_width()
			Console.write_line(s.describe_width())
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("nested generated members run end to end (file scope)", async () => {
		// A file-scope loop (declaration generation) whose generated structs
		// carry a nested member loop, run and printed on both backends. Built
		// directly (single TU) — the wrap-in-main harness would put the
		// declaration-generating loop at function scope, where a generated
		// struct's methods do not hoist.
		for (const arch of ["aarch64", "c"] as const) {
			const parsed = parse_program(
				`import System
struct Base {
	var width = 0
}
#for w of META.info(Base).fields {
	mv struct S_#{w.name} {
		#for f of META.info(Base).fields {
			var #{f.name} = 0
			pub func describe_#{f.name} = (self, out string) {
				return w.name + "/" + f.name
			}
		}
	}
}
pub func main = () {
	var s = S_width()
	Console.write_line(s.describe_width())
}
`,
				{ arch },
			);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: true });
			expect(result.errors ?? []).toEqual([]);
			await check_output(`nested_for_compose_${arch}`, result, "width/width\n", {
				arch,
				audit: true,
			});
		}
	});

	test("a nested loop's iterable may reference the outer binding", () => {
		// `META.info(#t)` — the type binding folds when the OUTER rewrite
		// touches the nested iterable, so the inner expansion resolves against
		// the concrete type.
		const body = `
		@entity
		struct User {
			var id = 0
		}
		#for t of META.types_with("entity") {
			mv struct Mirror_#{t.name} {
				#for f of META.info(#t).fields {
					var #{f.name} = 0
				}
			}
		}
		pub func main = () {
			var m = Mirror_User()
			Console.write_line("ok")
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("a generated enum's nested case loop composes both bindings", () => {
		const body = `
		enum Shape {
			case line
			case circle
		}
		#for w of ["a", "b"] {
			enum E_#{w} {
				#for c of META.info(Shape).cases {
					case #{c.name}_#{w}
				}
			}
		}
		pub func main = () {
			var e = E_a.line_a
			Console.write_line("ok")
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("body-scope nesting composes the value bindings", () => {
		const body = `
		#for w of ["a", "b"] {
			#for i of 0..2 {
				if #w == "a" && #i == 0 {
					Console.write_line("first")
				}
			}
		}
	`;
		expect(compile_main(body, { arch: "c", platform: "macos" })).toEqual([]);
	});
});

describe("comptime_string_interp", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	function parse_src(source: string, options?: { arch?: string; platform?: string }) {
		return parse(`import System\n${source}`, system, undefined, {
			allow_internal: true,
			...options,
		});
	}

	function build_c(source: string): string {
		const parsed = parse_src(source, { arch: "c", platform: "linux" });
		expect(parsed.errors).toEqual([]);
		const built = build(parsed.root, { arch: "c", platform: "linux" });
		expect(built.errors ?? []).toEqual([]);
		return built.code;
	}

	test("a field-name interpolation folds to one literal", () => {
		const code = build_c(`
		struct Point {
			var int x = 0
			var int y = 0
		}
		func probe = () {
			#for field of META.info(Point).fields {
				const msg = "decode_\\{field.name}"
				Console.write_line(msg)
			}
		}
	`);
		expect(code).toContain('"decode_x"');
		expect(code).toContain('"decode_y"');
		expect(code).not.toContain("_string_interpolate");
	});

	test("an interpolated comptime if condition folds the live arm", () => {
		const parsed = parse_src(`
		struct Point {
			var int x = 0
		}
		func probe = () {
			#for field of META.info(Point).fields {
				if "field_\\{field.name}" == "field_x" {
					Console.write_line(field.name)
				} else {
					this_dead_arm_must_not_check()
				}
			}
		}
	`);
		expect(parsed.errors).toEqual([]);
	});

	test("int bindings interpolate as their literal text", () => {
		const code = build_c(`
		func probe = () {
			#for i of 0..2 {
				const s = "v\\{#i}"
				Console.write_line(s)
			}
		}
	`);
		expect(code).toContain('"v0"');
		expect(code).toContain('"v1"');
		expect(code).not.toContain("_string_interpolate");
	});

	test("table string bindings interpolate", () => {
		const code = build_c(`
		func probe = () {
			#for w of ["get", "post"] {
				const s = "do_\\{#w}"
				Console.write_line(s)
			}
		}
	`);
		expect(code).toContain('"do_get"');
		expect(code).toContain('"do_post"');
		expect(code).not.toContain("_string_interpolate");
	});

	test("the fold composes with the + fold", () => {
		const code = build_c(`
		struct Point {
			var int x = 0
		}
		func probe = () {
			#for field of META.info(Point).fields {
				const s = "pre_" + "mid_\\{field.name}" + "_post"
				Console.write_line(s)
			}
		}
	`);
		expect(code).toContain('"pre_mid_x_post"');
		expect(code).not.toContain("_string_interpolate");
	});

	test("META.info(T).name and field_count interpolate", () => {
		const code = build_c(`
		struct Point {
			var int x = 0
			var int y = 0
		}
		func probe = () {
			const s = "\\{META.info(Point).name} has \\{META.info(Point).field_count}"
			Console.write_line(s)
		}
	`);
		expect(code).toContain('"Point has 2"');
		expect(code).not.toContain("_string_interpolate");
	});

	test("a runtime operand keeps the runtime call", () => {
		const code = build_c(`
		func probe = (string name) {
			Console.write_line("hi \\{name}")
		}
	`);
		expect(code).toContain("_string_interpolate_1");
	});

	test("a format spec keeps the runtime call", () => {
		const code = build_c(`
		func probe = () {
			#for i of 0..2 {
				Console.write_line("\\{#i:08x}")
			}
		}
	`);
		expect(code).toContain("_string_interpolate_1");
	});

	test("#error takes a META comptime message at file scope", () => {
		const errors = parse_src(`
		#error "reflecting over \\{META.info(Point).field_count} fields"
		struct Point {
			var int x = 0
		}
	`).errors;
		expect(errors.length).toBe(1);
		expect(errors[0].message).toBe("reflecting over 1 fields");
	});

	test("#error still takes a plain literal", () => {
		const errors = parse_src(`#error "plain message"`).errors;
		expect(errors.length).toBe(1);
		expect(errors[0].message).toBe("plain message");
	});
});

describe("comptime_type", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	function parse_src(source: string, options?: { arch?: string; platform?: string }) {
		return parse(`import System\n${source}`, system, undefined, {
			allow_internal: true,
			...options,
		});
	}

	/** Parse, build JS, run under node, return trimmed stdout lines. */
	function run_js(source: string): string[] {
		const parsed = parse_src(source);
		expect(parsed.errors).toEqual([]);
		const js = build_js(parsed.root, { target: "node" });
		expect(js.errors ?? []).toEqual([]);
		const outfile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "comptime-type-")), "t.mjs");
		fs.writeFileSync(outfile, js.code);
		return execFileSync(process.execPath, [outfile], { encoding: "utf8" }).trim().split("\n");
	}

	// ---------------------------------------------------------------------------
	// Declaration + specialization
	// ---------------------------------------------------------------------------

	test("type T over a builtin: T() is the zero value", () => {
		const lines = run_js(`
		func zero = (type T, out T) {
			var T x = T()
			return x
		}
		pub func main = () {
			Console.write_line("\\{zero(int)}")
			Console.write_line("\\{zero(bool)}")
		}
	`);
		expect(lines).toEqual(["0", "false"]);
	});

	test("type T over a struct: the constructor runs, the signature drops the param", () => {
		const lines = run_js(`
		struct Point {
			var int x = 0
			var int y = 0
		}
		func zero = (type T, out T) {
			var T x = T()
			return x
		}
		pub func main = () {
			var p = zero(Point)
			Console.write_line("\\{p.x},\\{p.y}")
		}
	`);
		expect(lines).toEqual(["0,0"]);
	});

	test("the T: type spelling is retired, naming the `type T` fix", () => {
		const parsed = parse_src(`
		func zero_b = (T: type, out T) {
			var T x = T()
			return x
		}
		pub func main = () {
			Console.write_line("\\{zero_b(int)}")
		}
	`);
		// Recovered as a `type T` parameter: the retirement error is the only
		// diagnostic — the body and the call site still check.
		expect(parsed.errors.length).toBe(1);
		expect(parsed.errors[0].message).toBe(
			"'T: type' has retired — declare it 'type T' (the ordinary 'Type name' order)",
		);
	});

	test("specializations memoize: one clone per distinct type", () => {
		const parsed = parse_src(`
		struct Point {
			var int x = 0
		}
		func zero = (type T, out T) {
			var T x = T()
			return x
		}
		pub func main = () {
			var a = zero(Point)
			var b = zero(Point)
			var c = zero(int)
		}
	`);
		expect(parsed.errors).toEqual([]);
		const clones = (parsed.root.statements ?? [])
			.map((s) => s as FunctionNode)
			.filter((f) => f.node_type === "func" && (f.name === "zero_Point" || f.name === "zero_int"));
		expect(clones.map((f) => f.name).sort()).toEqual(["zero_Point", "zero_int"]);
		// The erased signature: no `type` parameter survives on the clone.
		expect(clones.find((f) => f.name === "zero_Point")?.params ?? []).toHaveLength(0);
	});

	test("an unspecialized type-param function defers like any generic", () => {
		const parsed = parse_src(`
		func never_called = (type T, out int) {
			var T x = T()
			return 0
		}
	`);
		expect(parsed.errors).toEqual([]);
	});

	test("a type param composes with runtime params", () => {
		const lines = run_js(`
		struct Point {
			var int x
			var int y
		}
		func scaled = (type T, T base, int k, out T) {
			var out_v = base
			#for field of META.info(T).fields {
				field.set(out_v, field.get(base) * k)
			}
			return out_v
		}
		pub func main = () {
			var p = scaled(Point, Point(2, 5), 3)
			Console.write_line("\\{p.x},\\{p.y}")
		}
	`);
		expect(lines).toEqual(["6,15"]);
	});

	// ---------------------------------------------------------------------------
	// Composition with reflection (the point of stage 4)
	// ---------------------------------------------------------------------------

	test("META.info(T) + #for compose inside a type-param function", () => {
		const lines = run_js(`
		mv struct Sample {
			var int count = 0
			mv string label = ""
		}
		func sample_value = (type T, mv out T) {
			var T x = T()
			return x
		}
		func describe = (type T, out string) {
			var s = META.info(T).name + "("
			var first = true
			#for field of META.info(T).fields {
				if !first {
					s = s + ", "
				}
				first = false
				s = s + field.name + "=" + field.get(sample_value(T)).to_string()
			}
			s = s + ")"
			return s
		}
		pub func main = () {
			Console.write_line(describe(Sample))
		}
	`);
		expect(lines).toEqual(["Sample(count=0, label=)"]);
	});

	test("comptime dispatch on the bound type folds — the dead arm is never checked", () => {
		const lines = run_js(`
		func probe = (type T, out string) {
			if META.is_struct(T) {
				// Dead for every argument this program passes — a call to a
				// function that does not exist must never surface.
				return struct_path(T)
			} else {
				return "builtin:" + META.name(T)
			}
		}
		pub func main = () {
			Console.write_line(probe(int))
		}
	`);
		expect(lines).toEqual(["builtin:int"]);
	});

	test("forwarding: a type param passes through two generic levels", () => {
		const lines = run_js(`
		func inner = (type U, out string) {
			return META.info(U).name
		}
		func outer<T> = (T value, out string) {
			return inner(T) + " <- " + META.info(T).name
		}
		pub func main = () {
			Console.write_line(outer(1))
		}
	`);
		expect(lines).toEqual(["int <- int"]);
	});

	test("forwarding: a generic struct method passes its own parameter", () => {
		const lines = run_js(`
		func forwarder = (type T, out string) {
			return META.info(T).name
		}
		struct Holder<T> {
			var T value
			pub func forward = (self, out string) {
				return forwarder(T)
			}
		}
		pub func main = () {
			var h = Holder<int>(5)
			Console.write_line(h.forward())
		}
	`);
		expect(lines).toEqual(["int"]);
	});

	test("forwarding: through a custom #init of a generic struct", () => {
		const lines = run_js(`
		func label_of = (type T, out string) {
			return "has:" + META.info(T).name
		}
		struct Wrap<T> {
			var T item
			pub func #init = (ref self, T item) {
				self.item = item
			}
			pub func describe = (self, out string) {
				return label_of(T)
			}
		}
		pub func main = () {
			var w = Wrap<int>(7)
			Console.write_line(w.describe())
		}
	`);
		expect(lines).toEqual(["has:int"]);
	});

	test("forwarding: an instantiation spelling rides the struct parameter", () => {
		const lines = run_js(`
		func size_of = (type T, out string) {
			return META.info(T).name
		}
		struct Box<T> {
			var T item
			pub func probe = (self, out string) {
				return size_of(List<T>)
			}
		}
		pub func main = () {
			var b = Box<int>(1)
			Console.write_line(b.probe())
		}
	`);
		expect(lines).toEqual(["List_int"]);
	});

	test("a type-param function specializes over a concrete struct with containers", () => {
		const lines = run_js(`
		mv struct Holder {
			mv items = StableList<int>()
			var n = 0
		}
		func describe = (type T, out string) {
			return META.info(T).name
		}
		pub func main = () {
			Console.write_line(describe(Holder))
		}
	`);
		expect(lines).toEqual(["Holder"]);
	});

	// ---------------------------------------------------------------------------
	// Generic instantiations as type arguments
	// ---------------------------------------------------------------------------

	test("a generic instantiation names the mono as a type argument", () => {
		const lines = run_js(`
		func name_of = (type T, out string) {
			return META.info(T).name
		}
		pub func main = () {
			var l = List<int>()
			Console.write_line(name_of(List<int>))
			Console.write_line(name_of(Map<string, int>))
		}
	`);
		expect(lines).toEqual(["List_int", "Map_string_int"]);
	});

	test("a nested instantiation flattens in a type argument", () => {
		const lines = run_js(`
		func name_of = (type T, out string) {
			return META.info(T).name
		}
		pub func main = () {
			var l = List<List<int>>()
			Console.write_line(name_of(List<List<int>>))
		}
	`);
		expect(lines).toEqual(["List_List_int"]);
	});

	test("an instantiation argument materializes the mono without another use site", () => {
		const parsed = parse_src(`
		struct Wrapper<T> {
			var T item
		}
		func name_of = (type T, out string) {
			return META.info(T).name
		}
		pub func main = () {
			Console.write_line(name_of(Wrapper<float>))
		}
	`);
		expect(parsed.errors).toEqual([]);
		const monos = (parsed.root.statements ?? []).map((s) => (s as { name?: string }).name);
		expect(monos).toContain("Wrapper_float");
		expect(monos).toContain("name_of_Wrapper_float");
	});

	test("instantiation type arguments compose with #for reflection", () => {
		const lines = run_js(`
		func describe = (type T, out string) {
			var s = META.info(T).name + "("
			var first = true
			#for field of META.info(T).fields {
				if !first {
					s = s + ", "
				}
				first = false
				s = s + field.name
			}
			return s + ")"
		}
		pub func main = () {
			Console.write_line(describe(List<int>))
		}
	`);
		expect(lines).toEqual(["List_int(length, items)"]);
	});

	test("lowercase operands keep the comparison reading", () => {
		const lines = run_js(`
		func both = (bool a, bool b, out string) {
			var s = ""
			if a {
				s = s + "1"
			} else {
				s = s + "0"
			}
			if b {
				s = s + "1"
			} else {
				s = s + "0"
			}
			return s
		}
		pub func main = () {
			var x = 1
			var y = 2
			var z = 3
			Console.write_line(both(x < y, z > y))
			Console.write_line(both(y < x, z < y))
		}
	`);
		expect(lines).toEqual(["11", "00"]);
	});

	test("a non-generic type takes no type arguments", () => {
		const parsed = parse_src(`
		struct Point {
			var int x = 0
		}
		func f = (type T, out int) {
			return 0
		}
		pub func main = () {
			f(Point<int>)
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("'Point' is not generic"))).toBe(true);
	});

	test("an instantiation arity mismatch errors at the call", () => {
		const parsed = parse_src(`
		func f = (type T, out int) {
			return 0
		}
		pub func main = () {
			f(List<int, string>)
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("takes 1 type argument(s), got 2"))).toBe(
			true,
		);
	});

	// ---------------------------------------------------------------------------
	// Default construction — T() over a struct whose fields lack defaults
	// ---------------------------------------------------------------------------

	test("T() zero-constructs a struct whose fields lack defaults", () => {
		const lines = run_js(`
		struct Pair {
			var int a
			var int b
		}
		func zero = (type T, out T) {
			var T x = T()
			return x
		}
		pub func main = () {
			var p = zero(Pair)
			Console.write_line("\\{p.a},\\{p.b}")
		}
	`);
		expect(lines).toEqual(["0,0"]);
	});

	test("T() default construction recurses into nested structs", () => {
		const lines = run_js(`
		struct Inner {
			var int a
			var int b
		}
		struct Outer {
			var Inner inner
			var int n
		}
		func zero = (type T, out T) {
			var T x = T()
			return x
		}
		pub func main = () {
			var o = zero(Outer)
			Console.write_line("\\{o.n},\\{o.inner.a},\\{o.inner.b}")
		}
	`);
		expect(lines).toEqual(["0,0,0"]);
	});

	test("T() zero-construction works inside a generic struct method", () => {
		const lines = run_js(`
		struct Pair {
			var int a
			var int b
		}
		struct Maker<T> {
			var int n = 0
			pub func make = (self, out T) {
				return T()
			}
		}
		pub func main = () {
			var m = Maker<Pair>()
			var p = m.make()
			Console.write_line("\\{p.a},\\{p.b}")
		}
	`);
		expect(lines).toEqual(["0,0"]);
	});

	// ---------------------------------------------------------------------------
	// Errors — loud, never silent
	// ---------------------------------------------------------------------------

	test("a string literal is not a type argument", () => {
		const parsed = parse_src(`
		func f = (type T, out int) {
			return 0
		}
		pub func main = () {
			f("Point")
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("takes a bare type name"))).toBe(true);
	});

	test("a runtime value is not a type argument", () => {
		const parsed = parse_src(`
		pub func main = () {
			var x = 5
			f(x)
		}
		func f = (type T, out int) {
			return 0
		}
	`);
		expect(
			parsed.errors.some((e) =>
				e.message.includes("unknown type 'x' — a 'type' parameter takes a struct or builtin"),
			),
		).toBe(true);
	});

	test("an enum is rejected as a type argument", () => {
		const parsed = parse_src(`
		enum Color {
			case red
			case green
		}
		func f = (type T, out int) {
			return 0
		}
		pub func main = () {
			f(Color)
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("'Color' is an enum"))).toBe(true);
	});

	test("a generic spelling is rejected — pass a concrete instantiation", () => {
		const parsed = parse_src(`
		struct Holder<T> {
			var int n
		}
		func f = (type T, out int) {
			return 0
		}
		pub func main = () {
			f(Holder)
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("'Holder' is generic"))).toBe(true);
	});

	test("a missing type argument errors at the call", () => {
		const parsed = parse_src(`
		func f = (type T, out int) {
			return 0
		}
		pub func main = () {
			f()
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("takes a bare type name"))).toBe(true);
	});

	test("'type' parameters are not allowed on methods", () => {
		const parsed = parse_src(`
		struct S {
			var int n
			func m = (type T, out int) {
				return 0
			}
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("not allowed on methods"))).toBe(true);
	});

	test("a declaration keyword on a 'type' parameter is an error", () => {
		const parsed = parse_src(`
		func f = (mv type T, out int) {
			return 0
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("takes no declaration keyword"))).toBe(
			true,
		);
	});

	test("a constraint on a 'type' parameter is an error", () => {
		const parsed = parse_src(`
		func f = (type T: T != int, out int) {
			return 0
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("takes no constraint"))).toBe(true);
	});

	test("a default value on a 'type' parameter is an error", () => {
		const parsed = parse_src(`
		func f = (type T = int, out int) {
			return 0
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("takes no default value"))).toBe(true);
	});

	// ---------------------------------------------------------------------------
	// Backends
	// ---------------------------------------------------------------------------

	test("the C backend builds the expanded program clean", () => {
		const parsed = parse_src(
			`
		struct Point {
			var int x = 0
			var int y = 0
		}
		mv struct Sample {
			var int count = 0
			mv string label = ""
		}
		struct Pair {
			var int a
			var int b
		}
		func zero = (type T, out T) {
			var T x = T()
			return x
		}
		func name_of = (type T, out string) {
			return META.info(T).name
		}
		struct Holder<T> {
			var T value
			pub func forward = (self, out string) {
				return name_of(T)
			}
		}
		func describe = (type T, out string) {
			var s = META.info(T).name + "("
			var first = true
			#for field of META.info(T).fields {
				if !first {
					s = s + ", "
				}
				first = false
				s = s + field.name
			}
			s = s + ")"
			return s
		}
		pub func main = () {
			var p = zero(Point)
			var q = zero(Pair)
			Console.write_line(describe(Sample))
			Console.write_line(name_of(List<int>))
			Console.write_line(Holder<int>(5).forward())
			Console.write_line("\\{p.x},\\{q.a}")
		}
	`,
			{ arch: "c", platform: "linux" },
		);
		expect(parsed.errors).toEqual([]);
		const built = build(parsed.root, { arch: "c", platform: "linux" });
		expect(built.errors ?? []).toEqual([]);
	});
});

describe("comptime_types_with", () => {
	const batch = output_batch("comptime_types_with");

	// Stage-6 iterable: attribute-collected type sets — `META.types_with("x")`
	// iterates every non-generic struct carrying the attribute, in
	// registration order. The binding is a TYPE: `.name` folds to the type
	// name, `META.info(#t)` reflects over it, and `#{t.name}` splices names.

	batch.test(
		"attribute type sets generate per-type members, composed with field reflection",
		`
import System

@entity
pub mv struct User {
	pub mv name = ""
	pub var age = 0
}

@entity
pub mv struct Order {
	pub var id = 0
}

pub struct Plain {
	pub var x = 0
}

#for t of META.types_with("entity") {
	pub func keys_#{t.name} = (out string) {
		var s = ""
		#for f of META.info(#t).fields {
			s = s + f.name + ","
		}
		return s
	}
	pub func kind_#{t.name} = (out string) {
		return t.name
	}
}

pub func main = () {
	Console.write_line(keys_User())
	Console.write_line(keys_Order())
	Console.write_line(kind_Order())
}
`,
		"comptime_types_with",
		"name,age,\nid,\nOrder\n",
		{ raw: true, js: true },
	);

	test("types_with takes an attribute name string", () => {
		const errors = compile_module(`
		#for t of META.types_with(42) {
			pub func f_#{t.name} = (out int) { return 0 }
		}
	`);
		expect(
			errors.some((e) => e.message.includes("META.types_with takes an attribute name string")),
		).toBe(true);
	});

	test("type bindings expose .name — reflection goes through META.info(#t)", () => {
		const errors = compile_module(`
		@entity
		pub struct User {
			pub var x = 0
		}
		#for t of META.types_with("entity") {
			pub func f = (out string) { return t.fields }
		}
	`);
		expect(errors.some((e) => e.message.includes("type bindings expose .name"))).toBe(true);
	});

	test("an empty attribute set generates nothing", () => {
		const body = `
		pub struct Plain {
			pub var x = 0
		}
		#for t of META.types_with("nothing_has_this") {
			pub func f_#{t.name} = (out int) { return 0 }
		}
		func probe = (out int) {
			return 1
		}
	`;
		expect(compile_module(body)).toEqual([]);
	});
});

describe("comptime_type_splices", () => {
	const batch = output_batch("comptime_type_splices");

	// `#{...}` goes anywhere a type can: field, parameter and return types,
	// generic arguments, casts, constructor calls.

	batch.test(
		"a struct-of-arrays container is generated for each marked type",
		`
import System

@soa
pub struct Star {
	pub var int x
	pub var float y
	pub var int? tag
}

@soa
pub mv struct Named {
	pub mv string name
	pub var bool on
}

#for t of META.types_with("soa") {
	pub mv struct #{t.name}Columns {
		pub var length = 0
		#for f of META.info(#t).fields {
			pub mv #{f.name} = List<#{f.type}>()
		}
		pub func push = (ref self, #{t.name} row) {
			#for f of META.info(#t).fields {
				if f.type.name == "string" {
					f.get(self).push(f.get(row).copy())
				} else {
					f.get(self).push(f.get(row))
				}
			}
			self.length += 1
		}
	}

	pub func pack_#{t.name} = (List<#{t.name}> rows, mv out #{t.name}Columns) {
		var columns = #{t.name}Columns()
		for row of rows {
			columns.push(row)
		}
		return columns
	}
}

pub func main = () {
	var rows = List<Star>()
	rows.push(Star(1, 2.5, null))
	rows.push(Star(3, 4.5, 7))
	const s = pack_Star(rows)
	Console.write_line("\\{s.length}")
	for x of s.x {
		Console.write_line("\\{x}")
	}
	for y of s.y {
		Console.write_line("\\{y}")
	}
	for tag of s.tag {
		Console.write_line("\\{tag ?? -1}")
	}
	var n = NamedColumns()
	n.push(Named("mimas", true))
	for name of n.name {
		Console.write_line(name)
	}
}
`,
		"comptime_soa",
		"2\n1\n3\n2.5\n4.5\n-1\n7\nmimas\n",
		{ raw: true, js: true },
	);

	batch.test(
		"splices in every type position",
		`
import System

pub trait Boxed<T> {
	func unbox = (self, out T)
}

pub mv struct Pair<A, B> {
	pub mv A first
	pub mv B second
}

@row
pub struct Sun: Stringable {
	pub var int x
	pub var int8 small
	pub var int tag
}

#for t of META.types_with("row") {
	pub struct #{t.name}Box: Boxed<#{t.name}> {
		pub var #{t.name} value
		pub func unbox = (self, out #{t.name}) {
			return self.value
		}
	}

	pub enum Found_#{t.name}: Stringable {
		case none
		case some(int at)
		case row(#{t.name} star)

		pub func at_or = (self, int other, out int) {
			return match self {
				case .some(at) -> at
				case .none -> other
				case .row(star) -> star.x
			}
		}
	}

	pub func maybe_#{t.name} = (#{t.name}? row, out int) {
		if row == null {
			return -1
		}
		return row.x
	}

	pub func made_#{t.name} = (func (int, out #{t.name}) make, out int) {
		return make(5).x + make(5).tag
	}

	pub func pair_#{t.name} = (#{t.name} row, out [#{t.name}, int]) {
		return [row, 9]
	}

	pub func nest_#{t.name} = (mv out List<Pair<#{t.name}, int>>) {
		return List<Pair<#{t.name}, int>>()
	}
}

pub mv struct Mirror {
	#for f of META.info(Sun).fields {
		pub var #{f.type} #{f.name}
		pub var #{f.type.name}? maybe_#{f.name} = null
		pub func as_#{f.name} = (self, int n, out #{f.type.name}) {
			return n as #{f.type.name}
		}
	}
}

pub func main = () {
	const s = Sun(4, 5 as int8, 0)
	Console.write_line("\\{SunBox(s).unbox().x}")
	Console.write_line("\\{Found_Sun.some(3).at_or(8)} \\{Found_Sun.none.at_or(8)} \\{Found_Sun.row(s).at_or(8)} \\{Found_Sun.some(2).to_string()}")
	Console.write_line("\\{maybe_Sun(s)} \\{maybe_Sun(null)}")
	Console.write_line("\\{made_Sun(func (int n, out Sun) { return Sun(n, 1 as int8, 5) })}")
	const [a, b] = pair_Sun(s)
	Console.write_line("\\{a.x} \\{b}")
	Console.write_line("\\{nest_Sun().length}")
	const m = Mirror(1, 2 as int8, 0)
	Console.write_line("\\{m.x} \\{m.small} \\{m.tag} \\{m.maybe_x ?? -2} \\{m.as_small(300)}")
}
`,
		"comptime_type_positions",
		"4\n3 8 4 Found_Sun.some(at=2)\n4 -1\n10\n4 9\n0\n1 2 0 -2 44\n",
		{ raw: true, js: true },
	);

	const module = (loop: string): string => `
		@row
		pub struct Star {
			pub var int x
			pub var int? tag
		}
		#for t of META.types_with("row") {
			${loop}
		}
	`;
	const messages = (loop: string): string[] => compile_module(module(loop)).map((e) => e.message);

	test("a field's type keeps its nullability, its name drops it", () => {
		const copy = (type: string): string => `
			pub mv struct Copy_#{t.name} {
				#for f of META.info(#t).fields {
					pub var ${type} #{f.name}
				}
			}
			pub func make = (mv out Copy_Star) { return Copy_Star(1, null) }
		`;
		expect(messages(copy("#{f.type}"))).toEqual([]);
		expect(messages(copy("#{f.type.name}"))).not.toEqual([]);
	});

	test("a field's whole type takes no arguments of its own", () => {
		const errors = messages(`
			pub mv struct Copy_#{t.name} {
				#for f of META.info(#t).fields {
					pub mv #{f.type}<int> #{f.name}
				}
			}
		`);
		expect(errors.some((m) => m.includes("it takes no type arguments"))).toBe(true);
	});

	test("a spliced type name isn't a value", () => {
		const errors = messages("pub func name_#{t.name} = (out string) { return #{t.name} }");
		expect(errors.some((m) => m.includes("names a type here"))).toBe(true);
	});

	test("a splice that names no binding, or no type, is an error", () => {
		expect(
			messages("pub func f_#{t.name} = (#{u.name} row, out int) { return 1 }").some((m) =>
				m.includes("must be a dotted path over the '#for' binding"),
			),
		).toBe(true);
		expect(
			messages("pub func f_#{t.name} = (#{t.name}Missing row, out int) { return 1 }").some((m) =>
				m.includes("StarMissing"),
			),
		).toBe(true);
	});

	test("a splice outside a #for is an error", () => {
		expect(compile_module("pub func f = (List<#{t.name}> rows, out int) { return 1 }")).not.toEqual(
			[],
		);
	});

	test("comparisons with a comptime value still parse", () => {
		expect(
			compile_module(`
				pub func below = (int n, out int) {
					var count = 0
					#for i of 0..3 {
						if n < #i {
							count += 1
						}
					}
					return count
				}
			`),
		).toEqual([]);
	});
});

describe("comptime_generated_self", () => {
	const batch = output_batch("comptime_generated_self");

	// A generated type's methods get their `self` whatever the loop is over.
	const program = (loop: string, name: string): string => `
import System

@row
pub struct Star {
	pub var int x
}

pub enum Kind {
	case x
}

#for v of ${loop} {
	pub mv struct Counter_${name} {
		pub var count = 0
		pub func add = (ref self, int n) {
			self.count = self.count + n
		}
	}

	pub enum Level_${name}: Stringable {
		case low
		case high(int by)

		pub func size = (self, out int) {
			return match self {
				case .low -> 0
				case .high(by) -> by
			}
		}
	}
}

pub func main = () {
	var c = Counter_x()
	c.add(3)
	c.add(4)
	const level = Level_x.high(c.count)
	Console.write_line("\\{c.count} \\{level.size()} \\{level.to_string()}")
}
`;
	const loops: [string, string, string][] = [
		["fields", "META.info(Star).fields", "#{v.name}"],
		["cases", "META.info(Kind).cases", "#{v.name}"],
		["a table", '["x"]', "#{v}"],
	];
	loops.forEach(([title, loop, name], i) => {
		batch.test(
			`methods of types generated from ${title}`,
			program(loop, name),
			`comptime_self_${i}`,
			"7 7 Level_x.high(by=7)\n",
			{ raw: true, js: true },
		);
	});
	batch.test(
		"methods of types generated from types_with and a range",
		program('META.types_with("row")', "#{v.name}")
			.replaceAll(/(Counter|Level)_x/g, "$1_Orb")
			.replace("struct Star", "struct Orb") +
			`
#for i of 0..2 {
	pub struct Ranged_#{i} {
		pub var int n
		pub func twice = (self, out int) {
			return self.n * 2
		}
	}
}
`,
		"comptime_self_types",
		"7 7 Level_Orb.high(by=7)\n",
		{ raw: true, js: true },
	);

	batch.test(
		"a struct-body loop's copied fields can be read",
		`
import System

pub struct Star {
	pub var int x
	pub var float y
}

pub mv struct Mirror {
	#for f of META.info(Star).fields {
		pub var #{f.type.name} #{f.name}
	}
}

pub func main = () {
	const m = Mirror(1, 2.5)
	Console.write_line("\\{m.x} \\{m.y}")
}
`,
		"comptime_mirror_read",
		"1 2.5\n",
		{ raw: true, js: true },
	);
});

describe("comptime_types_with_local", () => {
	const batch = output_batch("comptime_types_with_local");

	// Each function sees its own `Star`, under the name it was written with.
	batch.test(
		"same-named structs in two functions",
		`import System

func first = () {
	@row_local
	pub struct Star {
		pub var int x
	}
	#for t of META.types_with("row_local") {
		pub func kind_#{t.name} = (List<#{t.name}> rows, out string) {
			var text = t.name
			#for f of META.info(#t).fields {
				text += " " + f.name
			}
			return text + " \\{rows.length}"
		}
	}
	var rows = List<Star>()
	rows.push(Star(1))
	Console.write_line(kind_Star(rows))
}

func second = () {
	@row_local
	pub struct Star {
		pub var int y
	}
	#for t of META.types_with("row_local") {
		pub func kind_#{t.name} = (List<#{t.name}> rows, out string) {
			var text = t.name
			#for f of META.info(#t).fields {
				text += " " + f.name
			}
			return text + " \\{rows.length}"
		}
	}
	var rows = List<Star>()
	rows.push(Star(1))
	Console.write_line(kind_Star(rows))
}

pub func main = () {
	first()
	second()
}
`,
		"comptime_types_with_local",
		"Star x 1\nStar y 1\n",
		{ raw: true, js: true },
	);
});
