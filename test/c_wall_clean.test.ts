import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { strip_outer_parens } from "../src/build_c/utils/build_condition";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

const exec_file = promisify(execFile);

/**
 * The C backend's output compiles warning-free under `clang -Wall`. Building
 * the bench programs (bench/nomen) with `--arch c` surfaced:
 *
 * - `ref T[N]` arguments passed as `&arr`, a `T (*)[N]` where the callee
 *   takes the element pointer `T *` (-Wincompatible-pointer-types; the same
 *   address, so only the type was wrong);
 * - decimal `uint64` literals above INT64_MAX with a signed `L` suffix
 *   (-Wimplicitly-unsigned-literal);
 * - conditions comparing against `'('` / `')'` wrapped twice,
 *   `if ((c == '('))`: the outer-paren strip counted the literal's paren
 *   (-Wparentheses-equality). When two literals balanced each other out it
 *   stripped one layer too many instead — `if (a == '(') || (b == ')')`,
 *   a C syntax error;
 * - under -Wall, unread locals: a dead `struct T _self = *self;` copy in
 *   every by-value method, ownership flags no exit reads, match bindings an
 *   arm ignores, and `var _ = f()` discards (-Wunused-variable).
 *
 * Each C test builds a whole translation unit (the program plus the System
 * code it pulls in) and runs `clang -Wall -fsyntax-only` over it. The
 * output tests run both backends.
 */

function build_c(source: string): { code: string; headers: string } {
	const parsed = parse_raw(source, { arch: "c" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "c" });
	expect(result.errors ?? []).toEqual([]);
	return { code: result.code, headers: result.headers };
}

/** The `warning:` lines `clang -Wall` reports for a built translation unit. */
async function clang_wall_warnings(
	built: { code: string; headers: string },
	extra_flags: string[] = [],
): Promise<string[]> {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-c-wall-"));
	try {
		fs.writeFileSync(path.join(dir, "main.h"), built.headers);
		const file = path.join(dir, process.platform === "darwin" ? "main.m" : "main.c");
		fs.writeFileSync(file, built.code);
		const { stderr } = await exec_file("clang", ["-Wall", ...extra_flags, "-fsyntax-only", file], {
			maxBuffer: 16 * 1024 * 1024,
		});
		return stderr.split("\n").filter((line) => line.includes("warning:"));
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

// The nbody shape: a `ref Body[N]` param fed by a local array and by a
// forwarded ref param.
const REF_STRUCT_ARRAYS = `
import System

struct Body {
	var int x
	var int vx
}

func advance = (ref Body[2] bodies, int dt) {
	var i = 0
	while i < 2; i += 1 {
		bodies.at(i).x = bodies.at(i).x + dt * bodies.at(i).vx
	}
}

func forward = (ref Body[2] bodies) {
	advance(ref bodies, 10)
}

pub func main = (Init init) {
	var Body[2] bodies = [Body(0, 1), Body(1, 2)]
	advance(ref bodies, 1)
	forward(ref bodies)
	Console.write("\\{bodies.at(0).x} \\{bodies.at(1).x}")
}
`;

// A struct field, scalar elements, and a method call's ref array argument.
const REF_ARRAY_FIELDS_AND_SCALARS = `
import System

struct Body {
	var int x
	var int vx
}

struct Holder {
	var Body[2] bodies
}

struct Grid {
	var int[3] cells
	func add_into = (self, ref int[3] xs) {
		var i = 0
		while i < 3; i += 1 {
			xs.at(i) = xs.at(i) + self.cells.at(i)
		}
	}
}

func advance = (ref Body[2] bodies, int dt) {
	var i = 0
	while i < 2; i += 1 {
		bodies.at(i).x = bodies.at(i).x + dt * bodies.at(i).vx
	}
}

func bump = (ref int[3] xs) {
	xs.at(0) = xs.at(0) + 1
}

pub func main = (Init init) {
	var h = Holder([Body(0, 3), Body(0, 4)])
	advance(ref h.bodies, 1)
	var int[3] xs = [1, 2, 3]
	bump(ref xs)
	const g = Grid([10, 20, 30])
	g.add_into(ref xs)
	Console.write("\\{h.bodies.at(1).x} \\{xs.at(0)} \\{xs.at(2)}")
}
`;

// `core/System/BigInt.nm`'s constants (pidigits, edigits).
const UINT64_LITERALS = `
import System

pub func main = (Init init) {
	const uint64 inv3 = 12297829382473034411
	var uint64 mask = 9223372036854775808
	mask = mask >> 1
	const uint64 max = 18446744073709551615
	const uint64 hex_max = 0xFFFFFFFFFFFFFFFF
	const int64 big = 9223372036854775807
	Console.write("\\{inv3 * 3} \\{mask} \\{max} \\{hex_max} \\{big}")
}
`;

// `core/System/Text/Regex.nm`'s paren scans (regex-redux).
const PAREN_CHARS = `
import System

func depth = (string s, out int) {
	var d = 0
	var i = 0
	while i < s.length; i += 1 {
		const c = s.at(i)
		if c == '(' {
			d += 1
		}
		if c == ')' {
			d -= 1
		}
		switch {
			case c == '(' && d > 2 {
				d += 10
			}
		}
	}
	return d
}

func either = (char a, char b, out bool) {
	if a == '(' || b == ')' {
		return true
	}
	return false
}

pub func main = (Init init) {
	Console.write("\\{depth("((a)")} \\{depth("(((")} \\{either('(', 'x')} \\{either('x', 'y')}")
}
`;

const UNREAD_LOCALS = `
import System

enum Status {
	case ok(int code)
	case fail(int code)
}

mv struct Tree {
	mv Box<Tree>? left = null
}

struct Counter {
	var int n
	func value = (self, out int) {
		return self.n
	}
}

func check = (int x, out Status) {
	if x > 2 {
		return .ok(x)
	}
	return .fail(x)
}

func grow = (int depth, out Tree) {
	if depth > 0 {
		const child = grow(depth - 1)
		var node = Tree()
		node.left = Box<Tree>(mv child)
		return node
	}
	var node = Tree()
	return node
}

pub func main = (Init init) {
	var oks = 0
	var i = 0
	while i < 5; i += 1 {
		match check(i) {
			case .ok(code) {
				oks += 1
			}
			case .fail(code) {
				var _ = check(i + 10)
			}
		}
	}
	const tree = grow(3)
	const c = Counter(7)
	Console.write("\\{oks} \\{c.value()} \\{tree.left == null}")
}
`;

describe("strip_outer_parens", () => {
	test("strips every layer that wraps the whole expression", () => {
		expect(strip_outer_parens("((a == b))")).toBe("a == b");
	});

	test("parens inside char and string literals don't count", () => {
		expect(strip_outer_parens("(c == '(')")).toBe("c == '('");
		expect(strip_outer_parens("((c == ')'))")).toBe("c == ')'");
		expect(strip_outer_parens('(s == ")")')).toBe('s == ")"');
		expect(strip_outer_parens("((c == '(') && (d > 2L))")).toBe("(c == '(') && (d > 2L)");
	});

	test("an escaped quote doesn't end its literal", () => {
		expect(strip_outer_parens("(c == '\\'')")).toBe("c == '\\''");
		expect(strip_outer_parens('(s == "\\")")')).toBe('s == "\\")"');
	});

	test("keeps parens that don't wrap the whole expression", () => {
		// Counting the literals' parens balanced this into a bogus whole-wrap.
		expect(strip_outer_parens("(c == '(') && (d == ')')")).toBe("(c == '(') && (d == ')')");
		expect(strip_outer_parens("((a == '(') || (b == ')'))")).toBe("(a == '(') || (b == ')')");
		expect(strip_outer_parens("(a) + (b)")).toBe("(a) + (b)");
	});

	test("keeps a statement expression's wrapper", () => {
		expect(strip_outer_parens("({ long t = f(); t; })")).toBe("({ long t = f(); t; })");
	});
});

// -Wextra: a stack array's `.length` is a size_t quotient (-Wsign-compare
// against an `int` index); a body that never names a param — a trait default
// ignoring `self`, a method ignoring an argument, a monomorph whose `#if` arm
// folded away, an enum with no owning payloads (-Wunused-parameter).
const WEXTRA_SHAPES = `
import System

trait Greeter {
	func greet = (self, out int) {
		return 7
	}
}

struct Hi: Greeter {
	var int n
	func ignore = (self, int unused, out int) {
		return 1
	}
}

enum Shape {
	case circle(int r)
	case square(int s)
}

func area = (Shape s, out int) {
	return match s {
		case .circle(r) -> r * r * 3
		case .square(q) -> q * q
	}
}

pub func main = (Init init) {
	var int[3] xs = [1, 2, 3]
	var total = 0
	var i = 0
	while i < xs.length; i += 1 {
		total += xs.at(i)
	}
	var names = ["a", "b"]
	names.set(0, "c")
	const h = Hi(1)
	Console.write("\\{total} \\{h.greet()} \\{h.ignore(5)} \\{area(Shape.square(2))} \\{names.at(0)}")
}
`;

describe("C backend output is clang -Wall clean", () => {
	test("a ref fixed-size array argument passes the array, not its address", async () => {
		const built = build_c(REF_STRUCT_ARRAYS);
		expect(built.code).toContain("advance(bodies, 1L);");
		expect(built.code).toContain("forward(bodies);");
		// The forwarded ref param is already the element pointer.
		expect(built.code).toContain("advance(bodies, 10L);");
		expect(built.code).not.toMatch(/\b(advance|forward)\(&/);
		expect(await clang_wall_warnings(built)).toEqual([]);
	});

	test("a ref array field or scalar array passes the array, for functions and methods", async () => {
		const built = build_c(REF_ARRAY_FIELDS_AND_SCALARS);
		expect(built.code).toContain("advance(h.bodies, 1L);");
		expect(built.code).toContain("bump(xs);");
		expect(built.code).toContain("Grid_add_into(&g, xs);");
		expect(await clang_wall_warnings(built)).toEqual([]);
	});

	test("a decimal uint64 literal above INT64_MAX takes the unsigned suffix", async () => {
		const built = build_c(UINT64_LITERALS);
		expect(built.code).toContain("unsigned long long inv3 = 12297829382473034411ULL;");
		expect(built.code).toContain("unsigned long long mask = 9223372036854775808ULL;");
		expect(built.code).toContain("unsigned long long max = 18446744073709551615ULL;");
		// In range: the width suffix stays. Hex may take an unsigned type
		// implicitly, so it keeps its suffix too.
		expect(built.code).toContain("long long big = 9223372036854775807L;");
		expect(built.code).toContain("unsigned long long hex_max = 0xFFFFFFFFFFFFFFFFL;");
		expect(await clang_wall_warnings(built)).toEqual([]);
	});

	test("a condition comparing against a paren char literal is wrapped once", async () => {
		const built = build_c(PAREN_CHARS);
		expect(built.code).toContain("if (c == '(') {");
		expect(built.code).toContain("if (c == ')') {");
		expect(built.code).toContain("if ((c == '(') && (d > 2L)) {");
		expect(built.code).not.toMatch(/if \(\(c == '[()]'\)\)/);
		// Counting the literals' parens used to strip this one layer too
		// far: `if (a == '(') || (b == ')') {`, a C syntax error.
		expect(built.code).toContain("if ((a == '(') || (b == ')')) {");
		expect(await clang_wall_warnings(built)).toEqual([]);
	});

	test("unread locals are marked: method self, owns-flags, match bindings, discards", async () => {
		const built = build_c(UNREAD_LOCALS);
		// No dead by-value copy of the receiver.
		expect(built.code).not.toContain("_self = *self");
		// `node` is moved out by the return, so its flag is never read.
		expect(built.code).toContain("unsigned char _mv_owns_node __attribute__((unused)) = 0;");
		expect(built.code).toMatch(
			/long code __attribute__\(\(unused\)\) = _match_val_\d+\._data\._fail\.code;/,
		);
		expect(built.code).toMatch(/Status _disc_\d+ = check\([^;]*\);\n\(void\)_disc_\d+;/);
		expect(await clang_wall_warnings(built)).toEqual([]);
	});
	test("-Wextra: stack array length and unused params", async () => {
		const built = build_c(WEXTRA_SHAPES);
		expect(await clang_wall_warnings(built, ["-Wextra"])).toEqual([]);
	});
});

describe("output of the fixed shapes is unchanged", () => {
	test("ref fixed-size struct arrays write through to the caller", async () => {
		await build_and_check_output(REF_STRUCT_ARRAYS, "cwall_ref_struct_arrays", "11 23", true);
	});

	test("ref array fields, scalar elements, and method arguments", async () => {
		await build_and_check_output(
			REF_ARRAY_FIELDS_AND_SCALARS,
			"cwall_ref_array_fields",
			"4 12 33",
			true,
		);
	});

	test("uint64 constants above INT64_MAX", async () => {
		await build_and_check_output(
			UINT64_LITERALS,
			"cwall_uint64_literals",
			"1 4611686018427387904 18446744073709551615 18446744073709551615 9223372036854775807",
			true,
		);
	});

	test("paren char literal conditions", async () => {
		await build_and_check_output(PAREN_CHARS, "cwall_paren_chars", "1 13 true false", true);
	});

	test("unread match bindings, discards and moved-out locals", async () => {
		await build_and_check_output(UNREAD_LOCALS, "cwall_unread_locals", "2 7 false", true);
	});

	test("-Wextra shapes", async () => {
		await build_and_check_output(WEXTRA_SHAPES, "cwall_wextra_shapes", "6 7 1 4 c", true);
	});
});

describe("c_alias_flag_cross_function", () => {
	// The C backend's class-alias bookkeeping (c_alias_owns_flags and its sibling
	// maps) is keyed by bare variable name but used to persist across function
	// boundaries, while the emitted `int _alias_owns_<name> = 0;` declarations
	// live in the function that registered them. An unrelated same-named variable
	// in a LATER function then had its scope-exit destroy guarded by a flag that
	// was never declared in that function's scope — an undeclared-identifier
	// compile error. Variables cannot be shared across functions, so the maps are
	// now reset per function. Before the fix this pair of functions failed to
	// compile on the C backend (main's `t` picks up first()'s leaked flag); the
	// aarch64 backend was unaffected.

	describe("C backend: alias-own flags are per-function", () => {
		test("borrow in one function does not guard a later function's owned variable", async () => {
			const input = `
import System

mv struct R {
	var int v
}
func first = (List<R> xs, out int) {
	if xs.length > 0 {
		const R t = xs.at(0)
		return t.v
	}
	return 0
}
pub func main = (Init init) {
	var List<R> xs = List<R>()
	var a = R(7)
	xs.push(mv a)
	var t = R(41)
	Console.write("\\{first(xs)} \\{t.v}\\n")
}
`;
			await build_and_check_output(input, "alias_flag_cross_function", "7 41\n", true);
		});
	});
});

describe("gui_typedef_collision", () => {
	// Building a program that pulls in the GUI controls (Window/Text, whose raw
	// `#arch` blocks reference the objc runtime) forces the C backend to
	// `#import` Cocoa/UIKit, which drags in MacTypes.h. MacTypes defines typedefs
	// like `Size`/`Point`/`Rect` that collide with Nomen's own
	// `typedef struct Size {...} Size;`. This test exercises exactly that
	// combination — a `Window` reference brings the objc raw blocks, and
	// Geometry's `Size`/`BoxConstraints` structs come into the same translation
	// unit — and must build + run on both backends. Without typedef mangling
	// (the `nm_` strategy) the C backend fails to compile. (An import alone
	// no longer links every Controls type, so each program names `Window` in a
	// function it never calls.)
	async function run(name: string, program: string, expected: string) {
		await build_and_check_output(program, name, expected, true, {
			platform: "macos",
			audit: false,
		});
	}

	describe("GUI typedef collision (Size/BoxConstraints + Cocoa)", () => {
		test("Size + BoxConstraints build and run alongside GUI controls", async () => {
			await run(
				"gui_typedef_collision",
				`
import System
import System::Controls

func links_window = (Window w) {
	w.set_title("unused")
}

pub func main = () {
	var Size s = Size()
	s.width = 42
	s.height = 7
	var BoxConstraints c = BoxConstraints()
	c = c.tighten_width(10, 500)
	var int clamped = c.clamp_width(s.width)
	Console.write("\\{s.width} \\{s.height} \\{clamped}")
}
`,
				"42 7 42",
			);
		});

		test("Frame struct (also a MacTypes-colliding name) builds with GUI controls", async () => {
			await run(
				"gui_typedef_collision_frame",
				`
import System
import System::Controls

func links_window = (Window w) {
	w.set_title("unused")
}

pub func main = () {
	var Frame f = Frame()
	f.x = 5
	f.y = 9
	f.width = 100
	f.height = 20
	var Insets p = Insets()
	p.top = 1
	p.bottom = 2
	Console.write("\\{f.x} \\{f.y} \\{f.width} \\{f.height} \\{p.top} \\{p.bottom}")
}
`,
				"5 9 100 20 1 2",
			);
		});

		test("LayoutLength enum-with-data dispatches with GUI controls in the unit", async () => {
			await run(
				"gui_typedef_collision_enum",
				`
import System
import System::Controls

func links_window = (Window w) {
	w.set_title("unused")
}

pub func main = () {
	var LayoutLength w = LayoutLength.fixed(50)
	var LayoutLength h = LayoutLength.percent(25)
	var int wv = match w {
		case .fixed(px) -> px
		case .auto -> 0
		case .percent(n) -> n
		case .fill -> 0
	}
	var int hv = match h {
		case .percent(n) -> n
		case .fixed(px) -> px
		case .auto -> 0
		case .fill -> 0
	}
	Console.write("\\{wv} \\{hv}")
}
`,
				"50 25",
			);
		});
	});
});
