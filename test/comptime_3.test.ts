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
