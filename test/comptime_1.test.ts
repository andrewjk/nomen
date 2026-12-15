import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, test, describe } from "vite-plus/test";

import render_errors from "../cli/src/format_errors";
import build from "../src/build";
import build_js from "../src/build_js/build_js";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";
import { compile_module } from "./spec/_helpers.ts";

describe("comptime_case_params", () => {
	// Deep payload splices (the stage-6 residual): a case binding exposes
	// `.param_count` and `.params[i]` (each with `.name` and `.type`), and a
	// generated case's payload params take `#{...}` splices — the whole source
	// param (`#{c.params[0]}`, type and name verbatim) or its slots
	// (`#{c.params[0].type}` / `#{c.params[0].type.name}` in the type slot,
	// `#{c.params[0].name}` in the name slot). One enum becomes a
	// payload-preserving alias of another.

	test("whole-param splices mirror a payload case", () => {
		const body = `
		mv enum Shape {
			case point(int x, int y)
		}
		mv enum Mirror {
			#for c of META.info(Shape).cases {
				case #{c.name}(#{c.params[0]}, #{c.params[1]})
			}
		}
		pub func main = () {
			var Mirror.point m = Mirror.point(3, 4)
			match m {
				case .point(px, py) {
					Console.write_line("point \\{px},\\{py}")
				}
			}
		}
	`;
		expect(compile_module(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("type and name slot splices compose a custom payload", () => {
		const body = `
		mv enum Shape {
			case tag(int code)
		}
		mv enum Mirror {
			#for c of META.info(Shape).cases {
				case #{c.name}(#{c.params[0].type} #{c.params[0].name})
			}
		}
		pub func main = () {
			var Mirror.tag m = Mirror.tag(7)
			match m {
				case .tag(c) {
					Console.write_line("tag \\{c}")
				}
			}
		}
	`;
		expect(compile_module(body, { arch: "c", platform: "macos" })).toEqual([]);
		// `.type.name` (the type's name as a comptime string) composes the same
		// way — the item's original spelling.
		const by_name = `
		mv enum Shape {
			case tag(int code)
		}
		mv enum MirrorByName {
			#for c of META.info(Shape).cases {
				case #{c.name}(#{c.params[0].type.name} #{c.params[0].name})
			}
		}
		pub func main = () {
			var MirrorByName.tag m = MirrorByName.tag(7)
			Console.write_line("ok")
		}
	`;
		expect(compile_module(by_name, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("a fixed type mixes with a spliced name", () => {
		const body = `
		mv enum Shape {
			case tag(int code)
		}
		mv enum Mirror {
			#for c of META.info(Shape).cases {
				case #{c.name}(string kind, #{c.params[0].type} #{c.params[0].name})
			}
		}
		pub func main = () {
			var Mirror.tag m = Mirror.tag(1, 7)
			Console.write_line("ok")
		}
	`;
		expect(compile_module(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("param_count is a comptime int at body scope", () => {
		const body = `
		enum Shape {
			case point(int x, int y)
			case unit
		}
		pub func main = () {
			#for c of META.info(Shape).cases {
				if c.param_count == 2 {
					Console.write_line(c.name + " has two")
				}
			}
		}
	`;
		expect(compile_module(body, { arch: "c", platform: "macos" })).toEqual([]);
	});

	test("an out-of-range payload index is a loud error", () => {
		const errors = compile_module(`
		mv enum Shape {
			case only(int a)
		}
		mv enum Bad {
			#for c of META.info(Shape).cases {
				case #{c.name}(#{c.params[0]}, #{c.params[1]})
			}
		}
		pub func main = () {}
	`);
		expect(
			errors.some((e) =>
				e.message.includes("case 'only' has 1 payload param(s); params[1] is out of range"),
			),
		).toBe(true);
	});

	test("payload splices over a non-cases iterable are an error", () => {
		const errors = compile_module(`
		struct S {
			var x = 0
		}
		mv enum Bad {
			#for f of META.info(S).fields {
				case #{f.name}(#{f.params[0]})
			}
		}
		pub func main = () {}
	`);
		expect(
			errors.some((e) => e.message.includes("payload splices iterate META.info(E).cases")),
		).toBe(true);
	});

	test("a whole-param path in the name slot is an error spelling the fix", () => {
		const errors = compile_module(`
		mv enum Shape {
			case tag(int code)
		}
		mv enum Bad {
			#for c of META.info(Shape).cases {
				case #{c.name}(int #{c.params[0]})
			}
		}
		pub func main = () {}
	`);
		expect(
			errors.some((e) =>
				e.message.includes("resolves to a param — the payload NAME slot needs #{c.params[i].name}"),
			),
		).toBe(true);
	});

	test("generated payload cases construct and match end to end", async () => {
		for (const arch of ["aarch64", "c"] as const) {
			const parsed = parse_program(
				`import System
mv enum Shape {
	case point(int x, int y)
	case size(int w, int h)
}
mv enum Mirror {
	#for c of META.info(Shape).cases {
		case #{c.name}(#{c.params[0]}, #{c.params[1]})
	}
}
pub func main = () {
	var Mirror.point p = Mirror.point(3, 4)
	match p {
		case .point(px, py) {
			Console.write_line("point \\{px},\\{py}")
		}
	}
	var Mirror.size s = Mirror.size(30, 40)
	match s {
		case .size(w, h) {
			Console.write_line("size \\{w}x\\{h}")
		}
	}
}
`,
				{ arch },
			);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: true });
			expect(result.errors ?? []).toEqual([]);
			await check_output(`case_params_${arch}`, result, "point 3,4\nsize 30x40\n", {
				arch,
				audit: true,
			});
		}
	});
});

describe("comptime_enum_cases", () => {
	const batch = output_batch("comptime_enum_cases");

	// Stage-6 iterable: enum cases. Two halves — `META.info(E).cases` as a
	// `#for` iterable (generate per-case members anywhere), and `#for` inside
	// an enum body generating the enum's own cases (`case #{c.name}`).

	batch.test(
		"enum cases iterate at file scope — one generated function per case",
		`
import System

pub enum Shape {
	case circle
	case square
}

#for c of META.info(Shape).cases {
	pub func describe_#{c.name} = (out string) {
		return "shape: " + c.name
	}
}

pub func main = () {
	Console.write_line(describe_circle())
	Console.write_line(describe_square())
}
`,
		"comptime_enum_cases",
		"shape: circle\nshape: square\n",
		{ raw: true, js: true },
	);

	batch.test(
		"an enum body generates cases from another enum plus an #if-selected case",
		`
import System

pub enum Shape {
	case circle
	case square
}

pub enum Mirrored {
	#for c of META.info(Shape).cases {
		case #{c.name}
	}
	#if META.arch == "js" || META.arch == "c" || META.arch == "aarch64" {
		case extra
	}
}

pub func main = () {
	var a = Mirrored.circle
	var b = Mirrored.square
	var c = Mirrored.extra
	match a {
		case .circle -> Console.write_line("circle")
		case .square -> Console.write_line("square")
		case .extra -> Console.write_line("extra")
	}
	Console.write_line("\\{a == b}")
}
`,
		"comptime_enum_generate",
		"circle\nfalse\n",
		{ raw: true, js: true },
	);

	batch.test(
		"cases iterate over another enum's cases inside an enum body",
		`
import System

pub enum Source {
	case alpha
	case beta
}

pub enum Copy {
	#for c of META.info(Source).cases {
		case #{c.name}
	}
}

pub func main = () {
	var v = Copy.beta
	match v {
		case .alpha -> Console.write_line("a")
		case .beta -> Console.write_line("b")
	}
}
`,
		"comptime_enum_copy",
		"b\n",
		{ raw: true, js: true },
	);

	test(".cases over a non-enum errors", () => {
		const errors = compile_module(`
		pub struct NotAnEnum {
			pub var x = 0
		}
		#for c of META.info(NotAnEnum).cases {
			pub func f_#{c.name} = (out int) { return 0 }
		}
	`);
		expect(errors.some((e) => e.message.includes("unknown enum 'NotAnEnum'"))).toBe(true);
	});

	test("case bindings expose .name only", () => {
		const errors = compile_module(`
		pub enum Shape {
			case circle
		}
		#for c of META.info(Shape).cases {
			pub func f = (out string) { return c.type.name }
		}
	`);
		expect(errors.some((e) => e.message.includes("case bindings expose .name"))).toBe(true);
	});

	test("a #if-selected case needs a literal name", () => {
		const errors = compile_module(`
		pub enum Shape {
			case circle
		}
		pub enum Bad {
			#if 1 == 1 {
				case #{shape_name}
			}
		}
	`);
		expect(errors.some((e) => e.message.includes("a #if-selected case needs a literal name"))).toBe(
			true,
		);
	});

	test("a case outside an enum body is a loud error", () => {
		const errors = compile_module(`
		func f = () {
			case stray
		}
	`);
		expect(
			errors.some((e) => e.message.includes("case declarations belong inside enum bodies")),
		).toBe(true);
	});

	batch.test(
		"declaration generation: an enum per table entry",
		`
import System

#for w of ["x", "y"] {
	pub enum E_#{w} {
		case on(int v)
		case off
	}
}

pub func read_x = (E_x e, out string) {
	match e {
		case .on(v) { return "x:" + v.to_string() }
		case .off { return "x:off" }
	}
}

pub func read_y = (E_y e, out string) {
	match e {
		case .on(v) { return "y:" + v.to_string() }
		case .off { return "y:off" }
	}
}

pub func main = () {
	Console.write_line(read_x(E_x.on(7)))
	Console.write_line(read_y(E_y.off))
}
`,
		"comptime_enum_decl",
		"x:7\ny:off\n",
		{ raw: true, js: true },
	);

	test("a generated enum's body folds target-selected cases", () => {
		const body = `
		#for w of ["a"] {
			pub enum E_#{w} {
				case base
				#if META.arch == "js" {
					case js_only
				} else {
					case native_only
				}
			}
		}

		pub func probe = (out string) {
			#if META.arch == "js" {
				var j = E_a.js_only
				return "js"
			} else {
				var n = E_a.native_only
				return "native"
			}
		}
	`;
		expect(compile_module(body, { arch: "js", platform: "macos" })).toEqual([]);
		expect(compile_module(body, { arch: "c", platform: "macos" })).toEqual([]);
	});
});

describe("comptime_extend", () => {
	const batch = output_batch("comptime_extend");

	// Stage-6 follow-up: peer members on EXISTING types — `extend struct
	// #{t.name} { ... }` inside a file-scope `#for` arm. The extension merges
	// before the statement walk (so the generated methods are checked and
	// emitted exactly like in-body methods), and the body's `self` parameters
	// are retyped from the spliced target name.

	batch.test(
		"a generated extend adds methods and out-of-line conformance per type",
		`
import System

trait Named {
	func label = (self, out string)
}

@entity
pub struct User {
	pub var int count
}

@entity
pub struct Order {
	pub var int count
}

#for t of META.types_with("entity") {
	extend struct #{t.name}: Named {
		pub func label = (self, out string) {
			return t.name
		}
		pub func bump = (ref self, out int) {
			self.count = self.count + 1
			return self.count
		}
	}
}

pub func main = () {
	var u = User(1)
	Console.write_line(u.label())
	Console.write_line(u.bump().to_string())
	var o = Order(10)
	Console.write_line(o.label())
	Console.write_line(o.bump().to_string())
}
`,
		"comptime_extend_members",
		"User\n2\nOrder\n11\n",
		{ raw: true, js: true },
	);

	test("a generated extend may target a type declared later in the file", async () => {
		const errors = compile_module(`
		#for t of META.types_with("entity") {
			extend struct #{t.name} {
				pub func label = (self, out string) {
					return t.name
				}
			}
		}

		@entity
		pub struct Later {
			pub var int id
		}
	`);
		expect(errors).toEqual([]);
	});

	test("a generated extend of an unknown type names the resolved target", () => {
		const errors = compile_module(`
		#for i of 0..2 {
			extend struct missing_#{i} {
				pub func label = (self, out string) {
					return "x"
				}
			}
		}
	`);
		expect(errors.some((e) => e.message.includes("Cannot extend unknown type: missing_0"))).toBe(
			true,
		);
		expect(errors.some((e) => e.message.includes("Cannot extend unknown type: missing_1"))).toBe(
			true,
		);
	});

	test("generated extensions are independent per iteration (no shared body)", () => {
		// Two targets, two different receiver types: a shared ExtendNode would
		// type-check `self` against one target and reject the other.
		const errors = compile_module(`
		@entity
		pub struct A {
			pub var int n
		}
		@entity
		pub struct B {
			pub var int n
		}
		#for t of META.types_with("entity") {
			extend struct #{t.name} {
				pub func get = (self, out int) {
					return self.n
				}
			}
		}
	`);
		expect(errors).toEqual([]);
	});

	test("a body-scope generated extend is a loud error, not a silent no-op", () => {
		const errors = compile_module(`
		pub struct A {
			pub var int n
		}
		pub func main = () {
			#for i of 0..1 {
				extend struct A {
					pub func get = (self, out int) {
						return self.n
					}
				}
			}
		}
	`);
		expect(
			errors.some((e) => e.message.includes("generated by a '#for' at body scope is never merged")),
		).toBe(true);
	});
});

describe("comptime_for", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	function parse_src(source: string, options?: { arch?: string; platform?: string }) {
		return parse(`import System\n${source}`, system, undefined, {
			allow_internal: true,
			...options,
		});
	}

	test("concrete T expands at check time — the loop compiles per field", () => {
		const parsed = parse_src(`
		struct Point {
			var int x
			var int y
		}
		func probe = () {
			#for field of META.info(Point).fields {
				Console.write_line(field.name)
			}
		}
	`);
		expect(parsed.errors).toEqual([]);
	});

	test("comptime field dispatch folds the int/string arms", () => {
		const parsed = parse_src(`
		mv struct Counter {
			var int n
			mv string label
		}
		func reset_ints = (mv Counter c, mv out Counter) {
			#for field of META.info(Counter).fields {
				if field.type.name == "int" {
					field.set(c, 0)
				}
			}
			return c
		}
	`);
		expect(parsed.errors).toEqual([]);
	});

	test("field.set outside statement position is an error", () => {
		const parsed = parse_src(`
		struct Boxed {
			var int n
		}
		func f = (Boxed b, out int) {
			#for field of META.info(Boxed).fields {
				var x = field.set(b, 1)
			}
			return 0
		}
	`);
		expect(
			parsed.errors.some((e) => e.message.includes(".set(obj, value)' must be a statement")),
		).toBe(true);
	});

	test("bare binding use is an error", () => {
		const parsed = parse_src(`
		struct Boxed {
			var int n
		}
		func f = () {
			#for field of META.info(Boxed).fields {
				Console.write_line(field)
			}
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("used without .name, .get or .set"))).toBe(
			true,
		);
	});

	test("unknown comptime member is an error", () => {
		const parsed = parse_src(`
		struct Boxed {
			var int n
		}
		func f = () {
			#for field of META.info(Boxed).fields {
				Console.write_line(field.offset)
			}
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("supports .name"))).toBe(true);
	});

	test("META.info over a generic type errors — reflect over a concrete instantiation", () => {
		const parsed = parse_src(`
		struct Holder<T> {
			var int n
		}
		func f = () {
			#for field of META.info(Holder).fields {
				var x = 1
			}
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("is generic"))).toBe(true);
	});

	test("unresolvable T in a never-specialized generic is left deferred, not an error", () => {
		const parsed = parse_src(`
		struct Point {
			var int x
		}
		func describe<T> = (T value, out string) {
			#for field of META.info(T).fields {
				Console.write_line(field.name)
			}
			return ""
		}
	`);
		// The body is deferred; no call site, so nothing specializes. No error
		// and no phantom expansion — the loop simply never ran.
		expect(parsed.errors).toEqual([]);
	});

	// ---------------------------------------------------------------------------
	// R9 acceptance (docs/COMPTIME.md): re-derive Stringable / Equatable /
	// Hashable with `#for field of META.info(T).fields` and diff the behavior
	// against the hardcoded derives. Run through the JS backend (in-process,
	// deterministic) and build clean through the C backend.
	// ---------------------------------------------------------------------------

	const ACCEPTANCE_SOURCE = `
import System

mv struct Sample: Stringable, Equatable, Hashable {
	var int count
	mv string label
}

struct Ints: Hashable {
	var int a
	var int b
}

func manual_to_string<T> = (T value, out string) {
	var s = META.info(T).name + "("
	var first = true
	#for field of META.info(T).fields {
		if !first {
			s = s + ", "
		}
		first = false
		s = s + field.name + "=" + field.get(value).to_string()
	}
	s = s + ")"
	return s
}

func manual_eq<T> = (T a, T b, out bool) {
	var result = true
	#for field of META.info(T).fields {
		result = result && field.get(a) == field.get(b)
	}
	return result
}

func manual_hash<T> = (T value, out uint) {
	var uint acc = 0
	#for field of META.info(T).fields {
		acc = acc * 31 + (field.get(value) as uint)
	}
	return acc
}

pub func main = () {
	var a = Sample(7, "hi")
	var b = Sample(7, "hi")
	var c = Sample(8, "ho")
	Console.write_line(a.to_string())
	Console.write_line(manual_to_string(a))
	Console.write_line("\\{a == b}")
	Console.write_line("\\{a == c}")
	Console.write_line("\\{manual_eq(a, b)}")
	Console.write_line("\\{manual_eq(a, c)}")
	var i = Ints(3, 4)
	Console.write_line("\\{i.hash() == manual_hash(i)}")
}
`;

	test("R9: the #for-based derives match the hardcoded derives at runtime", () => {
		const parsed = parse_src(ACCEPTANCE_SOURCE);
		expect(parsed.errors).toEqual([]);

		const js = build_js(parsed.root, { target: "node" });
		expect(js.errors ?? []).toEqual([]);

		// Run from an OS temp dir — test/out stays free of per-test artifacts.
		const outfile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "comptime-for-")), "r9.mjs");
		fs.writeFileSync(outfile, js.code);
		const stdout = execFileSync(process.execPath, [outfile], { encoding: "utf8" });
		const lines = stdout.trim().split("\n");
		// to_string: the manual generic reproduces the derive byte-for-byte.
		expect(lines[1]).toBe(lines[0]);
		expect(lines[0]).toBe("Sample(count=7, label=hi)");
		// eq: builtin `==` and the manual fold agree on equal and unequal pairs.
		expect(lines[2]).toBe("true");
		expect(lines[3]).toBe("false");
		expect(lines[4]).toBe("true");
		expect(lines[5]).toBe("false");
		// hash: the manual accumulator fold matches the derive's hash exactly.
		expect(lines[6]).toBe("true");
	});

	test("R9: the C backend builds the expanded program clean", () => {
		const parsed = parse_src(ACCEPTANCE_SOURCE, { arch: "c", platform: "linux" });
		expect(parsed.errors).toEqual([]);
		const built = build(parsed.root, { arch: "c", platform: "linux" });
		expect(built.errors ?? []).toEqual([]);
	});

	test("field.type.args exposes container element types for dispatch", () => {
		const parsed = parse_src(`
		mv struct Item {
			var int n = 0
		}
		mv struct Holder {
			mv items = StableList<Item>()
			mv floats = StableList<float>()
			mv name = ""
		}
		func probe = () {
			#for field of META.info(Holder).fields {
				if field.type.arg_count > 0 {
					if field.type.args[0] == "Item" {
						Console.write_line(field.name + " is an Item list")
					}
					if field.type.args[0] == "float" {
						Console.write_line(field.name + " is a float list")
					}
				} else {
					Console.write_line(field.name + " has no type args")
				}
			}
		}
	`);
		expect(parsed.errors).toEqual([]);
	});

	test("field.type.args out of range is an error", () => {
		const parsed = parse_src(`
		struct Plain {
			mv name = ""
		}
		func probe = () {
			#for field of META.info(Plain).fields {
				Console.write_line(field.type.args[0])
			}
		}
	`);
		expect(
			parsed.errors.some((e) =>
				e.message.includes("out of range — type 'string' has 0 argument(s)"),
			),
		).toBe(true);
	});

	test("field.type.args needs a comptime index", () => {
		const parsed = parse_src(`
		mv struct Holder {
			mv items = StableList<int>()
		}
		func probe = (int i) {
			#for field of META.info(Holder).fields {
				Console.write_line(field.type.args[i])
			}
		}
	`);
		expect(parsed.errors.some((e) => e.message.includes("needs a comptime int index"))).toBe(true);
	});

	test("field.type.args nests recursively — args[0].args[0], .name, .arg_count", () => {
		// The `else` arms call a nonexistent function: any error means a fold
		// failed to eliminate the dead branch.
		const parsed = parse_src(`
		mv struct Leaf2 {
			var int x = 0
		}
		mv struct Nest2 {
			mv grid = StableList<StableList<Leaf2>>()
			mv plain = StableList<float>()
		}
		func probe = () {
			#for field of META.info(Nest2).fields {
				if field.type.arg_count > 0 {
					if field.type.args[0].arg_count > 0 {
						if field.type.args[0].args[0] == "Leaf2" {
							Console.write_line(field.name + ": nested Leaf2")
						} else {
							nonexistent_a()
						}
						if field.type.args[0].name == "StableList" {
							Console.write_line(field.name + ": outer StableList")
						} else {
							nonexistent_b()
						}
					} else {
						if field.type.args[0] == "float" {
							Console.write_line(field.name + ": floats")
						} else {
							nonexistent_c()
						}
					}
				} else {
					nonexistent_d()
				}
			}
		}
	`);
		expect(parsed.errors).toEqual([]);
	});

	test("reflection over a MONO struct keeps type args", () => {
		const parsed = parse_src(`
		mv struct Holder2<T> {
			var items = StableList<T>()
			var n = 0
		}
		func probe = () {
			var h = Holder2<int>()
			#for field of META.info(Holder2_int).fields {
				if field.type.arg_count > 0 {
					if field.type.args[0] == "int" {
						Console.write_line(field.name + ": int args")
					} else {
						nonexistent_e()
					}
				} else {
					if field.name == "items" {
						nonexistent_f()
					}
				}
			}
		}
	`);
		expect(parsed.errors).toEqual([]);
	});

	describe("comptime_defer_diagnostic", () => {
		// FOLLOWUP, "`#for` in a generic-struct method whose iterable never binds":
		// the diagnostics say WHICH parameter and WHICH specialization failed to
		// bind, instead of an unlocatable "unknown type 'T'" pointing into the
		// generic's source.

		test("a member loop over the host's own type parameter names the host and param", () => {
			const errors = compile_module(`
		struct Holder<T> {
			#for f of META.info(T).fields {
				var #{f.name} = 0
			}
		}
		pub func main = () {}
	`);
			expect(
				errors.some(
					(e) =>
						e.message.includes("'Holder<T>' body scope cannot defer") &&
						e.message.includes(
							"'T' is the host's own type parameter and binds only per specialization",
						),
				),
			).toBe(true);
		});

		test("a mono specialization over a non-struct arg names the substitution site", () => {
			// `T` binds to the trait name; a trait has no field reflection, so the
			// deferred loop fails at the specialization — the message says WHICH
			// specialization, not just "unknown type 'Drawable'".
			const errors = compile_module(`
		trait Drawable {
			func draw = (self, out string)
		}
		struct Holder<T> {
			func count = (out int) {
				var n = 0
				#for f of META.info(T).fields {
					n = n + 1
				}
				return n
			}
		}
		pub func main = () {
			var h = Holder<Drawable>()
			var n = h.count()
			Console.write_line("ok")
		}
	`);
			expect(
				errors.some((e) => e.message.includes("'#for' in the Holder<Drawable> specialization")),
			).toBe(true);
			expect(errors.some((e) => e.message.includes("unknown type 'Drawable'"))).toBe(true);
		});

		test("an iterable naming a bare unknown word keeps the plain error", () => {
			const errors = compile_module(`
		struct Weird {
			#for f of META.info(Nope).fields {
				var #{f.name} = 0
			}
		}
		pub func main = () {}
	`);
			expect(errors.some((e) => e.message.includes("unknown type 'Nope'"))).toBe(true);
		});
	});

	describe("comptime_spawn_note", () => {
		// Two-location diagnostics (R7 follow-up): an error raised anywhere in a
		// `#for` expansion's generated code carries `spawned_at` (+ resolved
		// `spawned_line`/`spawned_column`) pointing at the generating loop, so the
		// position inside the arm is recognizable as generated code.

		const program = `
	struct S {
		var x = 0
	}
	func f = () {
		#for field of META.info(S).fields {
			not_a_function()
		}
	}
`;

		test("an error inside a #for arm names the generating loop", () => {
			const errors = compile_module(program);
			expect(errors.length).toBeGreaterThan(0);
			const decorated = errors.find((e) => e.spawned_at !== undefined);
			expect(decorated).toBeDefined();
			// The note resolves to the `#for` statement's line in the joined source.
			const joined = "import System\n" + program;
			const for_line = joined.split("\n").findIndex((l) => l.includes("#for field")) + 1;
			expect(decorated?.spawned_line).toBe(for_line);
			expect(decorated?.spawned_column).toBeGreaterThan(0);
		});

		test("an error outside generated code carries no note", () => {
			const errors = compile_module(`
		func g = () {
			also_not_a_function()
		}
	`);
			expect(errors.length).toBeGreaterThan(0);
			expect(errors.every((e) => e.spawned_at === undefined)).toBe(true);
		});

		test("the CLI renders a spawned-by note under the primary location", () => {
			const errors = compile_module(program);
			const decorated = errors.find((e) => e.spawned_at !== undefined);
			expect(decorated).toBeDefined();
			const joined = "import System\n" + program;
			const rendered = render_errors(joined, errors);
			expect(rendered).toMatch(/note: spawned by '#for' at .*:\d+:\d+/);
		});
	});
});
