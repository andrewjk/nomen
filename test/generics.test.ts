import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import check from "../src/check.ts";
import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";
import build_and_check_output from "./build_and_check_output.ts";
import parse_with_imports from "./parse_with_imports.ts";
import { compile_module } from "./spec/_helpers.ts";
import test_error from "./test_error.ts";

test("generics -- parse generic struct", () => {
	const input = `
struct Circle<T> {
    var T center_x
    var T center_y
    var T radius
}
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- check resolves type params on instantiation", () => {
	const input = `
struct Circle<T> {
    var T center_x
    var T center_y
    var T radius
}

var Circle<int> c = Circle<int>(25, 70, 15)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
	const checked = check(parsed.root);
	const errors = checked.errors.filter((e) => !e.message.includes("void"));
	expect(errors).toEqual([]);
});

test("generics -- field access on generic instance", () => {
	const input = `
struct Circle<T> {
    var T center_x
    var T center_y
    var T radius
}

var Circle<int> c = Circle<int>(25, 70, 15)
var int x = c.center_x
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
	const checked = check(parsed.root);
	const errors = checked.errors.filter((e) => !e.message.includes("void"));
	expect(errors).toEqual([]);
});

test("generics -- build C with monomorphized struct", () => {
	const input = `
struct Circle<T> {
    var T center_x
    var T center_y
    var T radius
}

var Circle<int> c = Circle<int>(25, 70, 15)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root);
	expect(built.code).toContain("Circle_int_init");
});

test("generics -- two instantiations of same generic", () => {
	const input = `
mv struct Pair<T, U> {
    var T first
    var U second
}

var Pair<int, int> a = Pair<int, int>(1, 2)
var Pair<int, string> b = Pair<int, string>(3, "hello")
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root);
	expect(built.code).toContain("Pair_int_int_init");
	expect(built.code).toContain("Pair_int_string_init");
});

test("generics -- wrong number of type args", () => {
	const input = `
struct Circle<T> {
    var T center_x
    var T center_y
    var T radius
}

var Circle<int, string> c = Circle<int, string>(25, 70, 15)
`;
	const parsed = parse(input);
	expect(parsed.errors.length).toBeGreaterThan(0);
});

test("generics -- generic function detects from param type", () => {
	const input = `
struct Box<T> {
    var T value
}

func unwrap<T> = (Box<T> box, out T) {
    return box.value
}

var Box<int> b = Box<int>(42)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- generic function specializes on call site", () => {
	const input = `
struct Box<T> {
    var T value
}

func unwrap<T> = (Box<T> box, out T) {
    return box.value
}

var Box<int> b = Box<int>(42)
var int v = unwrap(b)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- generic function with anon struct arg", () => {
	const input = `
mv struct Pair<T, U> {
    var T first
    var U second
}

func usePair<T, U> = (Pair<T, U> p) {
    var T f = p.first
    return
}

usePair(Pair<int, string>(1, "hello"))
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- generic function two specializations", () => {
	const input = `
mv struct Box<T> {
    var T value
}

func printBox<T> = (Box<T> box) {
    return
}

var Box<int> a = Box<int>(1)
var Box<string> b = Box<string>("hi")
printBox(a)
printBox(b)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
	const checked = check(parsed.root);
	const errors = checked.errors.filter((e) => !e.message.includes("void"));
	expect(errors).toEqual([]);
	const spec_int = parsed.root.statements.find(
		(s: any) => s.node_type === "func" && s.name === "printBox_Box_int",
	);
	const spec_str = parsed.root.statements.find(
		(s: any) => s.node_type === "func" && s.name === "printBox_Box_string",
	);
	expect(spec_int).toBeTruthy();
	expect(spec_str).toBeTruthy();
});

test("generics -- generic function same specialization reused", () => {
	const input = `
struct Box<T> {
    var T value
}

func use<T> = (Box<T> box) {
    return
}

var Box<int> a = Box<int>(1)
var Box<int> b = Box<int>(2)
use(a)
use(b)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
	const specs = parsed.root.statements.filter(
		(s: any) => s.node_type === "func" && s.name.startsWith("use_Box_"),
	);
	expect(specs.length).toBe(1);
});

test("generics -- generic function field access resolves concrete type", () => {
	const input = `
struct Box<T> {
    var T value
}

func getValue<T> = (Box<T> box) {
    var int v = box.value
    Console.write(v.to_string())
}

getValue(Box<int>(42))
`;
	const parsed = parse_with_imports(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- generic function with anon struct inferred types", () => {
	const input = `
struct Point<T> {
    var T x
    var T y
}

func sum<T> = (Point<T> p, out T) {
    return p.x + p.y
}

var int total = sum(Point<int>(10, 20))
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- generic function build aarch64", async () => {
	const input = `
struct Box<T> {
    var T value
}

func printBox<T> = (Box<T> box) {
    var int v = box.value
    Console.write(v.to_string())
    Console.write("\\n")
}

printBox(Box<int>(99))
`;
	const parsed = parse_with_imports(input, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root, { arch: "aarch64", audit: true });
	expect(built.code).toContain("printBox_Box_int");
	await build_and_check_output(input, "gen_func_box", "99\n");
});

test("generics -- generic function two types build aarch64", async () => {
	const input = `
mv struct Pair<T, U> {
    var T first
    var U second
}

func printFirst<T, U> = (Pair<T, U> p) {
    var int f = p.first
    Console.write(f.to_string())
    Console.write("\\n")
}

printFirst(Pair<int, string>(10, "a"))
printFirst(Pair<int, string>(20, "b"))
`;
	const parsed = parse_with_imports(input, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root, { arch: "aarch64", audit: true });
	expect(built.code).toContain("printFirst_Pair_int_string");
	await build_and_check_output(input, "gen_func_pair", "10\n20\n");
});

test("generics -- explicit type params on function", () => {
	const input = `
struct Box<T> {
    var T value
}

func identity<T> = (Box<T> box, out T) {
    return box.value
}

var Box<int> b = Box<int>(42)
var int v = identity(b)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- explicit type params with different names", () => {
	const input = `
mv struct Pair<T, U> {
    var T first
    var U second
}

func usePair<A, B> = (Pair<A, B> p) {
    var A f = p.first
    var B s = p.second
    return
}

var Pair<int, string> a = Pair<int, string>(1, "hello")
usePair(a)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- explicit type params with return type", () => {
	const input = `
struct Box<T> {
    var T value
}

func unwrap<T> = (out T, Box<T> box) {
    return box.value
}

var Box<int> b = Box<int>(42)
var int v = unwrap(b)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- explicit type params two specializations", () => {
	const input = `
mv struct Box<T> {
    var T value
}

func identity<T> = (Box<T> box, out T) {
    return box.value
}

var Box<int> a = Box<int>(1)
var Box<string> b = Box<string>("hi")
var int x = identity(a)
var string y = identity(b)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
	const spec_int = parsed.root.statements.find(
		(s: any) => s.node_type === "func" && s.name === "identity_Box_int",
	);
	const spec_str = parsed.root.statements.find(
		(s: any) => s.node_type === "func" && s.name === "identity_Box_string",
	);
	expect(spec_int).toBeTruthy();
	expect(spec_str).toBeTruthy();
});

test("generics -- explicit type params reused specialization", () => {
	const input = `
struct Box<T> {
    var T value
}

func identity<T> = (Box<T> box, out T) {
    return box.value
}

var Box<int> a = Box<int>(1)
var Box<int> b = Box<int>(2)
var int x = identity(a)
var int y = identity(b)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
	const specs = parsed.root.statements.filter(
		(s: any) => s.node_type === "func" && s.name.startsWith("identity_Box_"),
	);
	expect(specs.length).toBe(1);
});

test("generics -- explicit type params with anon struct", () => {
	const input = `
struct Point<T> {
    var T x
    var T y
}

func sumCoords<T> = (Point<T> p, out T) {
    return p.x + p.y
}

var total = sumCoords(Point<int>(10, 20))
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- explicit type params with operations in body", () => {
	const input = `
struct Vec<T> {
    var T x
    var T y
}

func addX<T> = (Vec<T> a, Vec<T> b) {
    var T result = a.x + b.x
    return
}

var Vec<int> a = Vec<int>(1, 2)
var Vec<int> b = Vec<int>(3, 4)
addX(a, b)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- arrow function infers return type without out", () => {
	const input = `
struct Box<T> {
    var T value
}

func unwrap<T> = (Box<T> box) => box.value

var Box<int> b = Box<int>(42)
var int v = unwrap(b)
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- bare generic in struct field errors", () => {
	const input = `
struct Box<T> {
    var T value
}

struct Holder {
    var Box field
}
`;
	const expected = [
		test_error(input, "Generic type 'Box' requires type arguments (expected <T>)", 7, 9),
	];
	const parsed = parse(input);
	expect(parsed.errors).toEqual(expected);
});

test("generics -- bare generic in class field errors", () => {
	const input = `
struct Box<T> {
    var T value
}

mv struct Holder {
    var Box field
}
`;
	const expected = [
		test_error(input, "Generic type 'Box' requires type arguments (expected <T>)", 7, 9),
	];
	const parsed = parse(input);
	expect(parsed.errors).toEqual(expected);
});

test("generics -- bare generic in function parameter errors", () => {
	const input = `
struct Box<T> {
    var T value
}

func use = (Box b) {
    return
}
`;
	const expected = [
		test_error(input, "Generic type 'Box' requires type arguments (expected <T>)", 6, 13),
	];
	const parsed = parse(input);
	expect(parsed.errors).toEqual(expected);
});

test("generics -- bare generic in return type errors", () => {
	const input = `
struct Box<T> {
    var T value
}

func make = (out Box) {
    return Box<int>(1)
}
`;
	const expected = [
		test_error(input, "Generic type 'Box' requires type arguments (expected <T>)", 6, 18),
	];
	const parsed = parse(input);
	expect(parsed.errors).toEqual(expected);
});

test("generics -- bare generic in local variable errors", () => {
	const input = `
struct Box<T> {
    var T value
}

func make = () {
    var Box b = Box<int>(1)
    return
}
`;
	const expected = [
		test_error(input, "Generic type 'Box' requires type arguments (expected <T>)", 7, 9),
	];
	const parsed = parse(input);
	expect(parsed.errors).toEqual(expected);
});

test("generics -- bare generic resolves once type params are in scope (self-reference)", () => {
	const input = `
struct Box<T> {
    var T value

    func pair = (self, out Box) {
        return self
    }
}
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
});

test("generics -- struct-typed field monomorphizes with correct layout", () => {
	const input = `
struct Point {
    var int x
    var int y
}

struct Box<T> {
    var T item
}

func make = () {
    var Point p = Point(31, 42)
    var Box<Point> b = Box<Point>(p)
    return
}
`;
	const parsed = parse(input);
	expect(parsed.errors).toEqual([]);
	const checked = check(parsed.root);
	const errors = checked.errors.filter((e) => !e.message.includes("void"));
	expect(errors).toEqual([]);
	const built = build(parsed.root);
	expect(built.code).toContain("Box_Point_init");
});

test("generics -- struct-typed field access returns correct values (both backends)", async () => {
	const input = `
struct Point {
	var int x
	var int y
}

struct Box<T> {
	var T item
}

func go = (out int) {
	var Point p = Point(31, 42)
	var Box<Point> b = Box<Point>(p)
	Console.write("[x=")
	Console.write(b.item.x.to_string())
	Console.write(",y=")
	Console.write(b.item.y.to_string())
	Console.write("]")
	return 0
}

Console.write("\\{go()}")
`;
	await build_and_check_output(input, "generic_struct_field_access", "[x=31,y=42]0");
});

test("generics -- var mv declaration inside a folded constant arm", async () => {
	// `var mv T name = ...` is accepted as the ownership-modifier spelling of
	// the canonical `mv T name = ...`. Inside a folded-constant arm the body
	// is never generically checked, so the mono pipeline alone must substitute
	// the declaration's type: the misparsed `mv`-as-a-type form emitted
	// `mv T;` + `<name> = ...` as garbage C.
	const input = `
mv struct Box<T> {
	var T value
	pub func probe = (ref self, out int) {
		var int extra = 0
		if T_NEEDS_STRDUP {
			var mv string owned = self.value.to_string()
			extra = owned.length
		}
		return extra
	}
}
var Box<string> b = Box("hi")
Console.write(b.probe().to_string())
`;
	await build_and_check_output(input, "generic_const_arm_var_mv_decl", "2");
});

test("generics -- var mv local declaration matches the mv spelling", async () => {
	const input = `
var s = "hi".to_string()
var mv string t = s.to_string()
Console.write(t)
`;
	await build_and_check_output(input, "var_mv_local_decl", "hi");
});

test("generics -- var mv with no type word keeps the reserved-name error", () => {
	const parsed = parse_with_imports(`var mv = 5`);
	expect(
		parsed.errors.some((e) => e.message.includes("'mv' is a reserved word")),
		JSON.stringify(parsed.errors),
	).toBe(true);
});

test("generics -- a free generic called from two functions specializes once", () => {
	// Regression: clone_status slices the functions table per function body,
	// so specialization memoization used to miss across functions and emit
	// one clone per calling function — duplicate C definitions (the bench's
	// compile-time-serde dispatcher hit this with three call sites).
	const input = `
func twice<T> = (T value, out T) {
	return value
}

func first = () {
	var int a = twice(21)
	Console.write(a.to_string())
}

func second = () {
	var int b = twice(42)
	Console.write(b.to_string())
}

pub func main = (Init init) {
	first()
	second()
}
`;
	const parsed = parse_with_imports(input);
	expect(parsed.errors).toEqual([]);
	const specialized = parsed.root.statements.filter(
		(s) => s.node_type === "func" && (s as unknown as { name: string }).name === "twice_int",
	);
	expect(specialized.length).toBe(1);
});

test("generics -- T() constructs the bound type (default ctor or scalar zero)", () => {
	// `T()` deferred inside a generic body; the specialization rewrites it to
	// the bound constructor (structs) or the zero literal (scalars).
	const input = `
mv struct Item {
	var n = 5
	mv s = "seed"
}

func default_of<T> = (T seed, out T) {
	var x = T()
	return x
}

func first_push<T> = (ref StableList<T> list, T seed) {
	var item = T()
	list.push(mv item)
}

var it = default_of(Item())
Console.write_line(it.n.to_string() + " " + it.s)
var z = default_of(7)
Console.write_line(z.to_string())
var items = StableList<Item>()
first_push(ref items, Item())
Console.write_line(items.length.to_string())
`;
	expect(parse_with_imports(input).errors).toEqual([]);
});

test("generics -- different instantiations of one generic don't mix", () => {
	// `Box<float>` is not `Box<int>`: the checker used to compare only the
	// base name, so the float's bits were read as an int at run time.
	const input = `
struct Box<T> {
    var T value
}

func take = (Box<int> b, out int) {
    return b.value
}

const f = Box<float>(2.5)
const n = take(f)
const Box<int> d = f
`;
	expect(parse_with_imports(input).errors.map((e) => e.message)).toEqual([
		"Type mismatch in param: Box<float> (expected Box<int>)",
		"Type mismatch in declaration: Box<float> (expected Box<int>)",
	]);
});

test("generics -- nested type arguments are compared", () => {
	const input = `
struct Box<T> {
    var T value
}

func take = (Box<Box<int>> b, out int) {
    return b.value.value
}

const inner = Box<float>(2.5)
const outer = Box<Box<float>>(inner)
const n = take(outer)
`;
	expect(parse_with_imports(input).errors.map((e) => e.message)).toEqual([
		// The inferred inner argument is already materialized (`Box_float`);
		// the message spells it as written.
		"Type mismatch in param: Box<Box<float>> (expected Box<Box<int>>)",
	]);
});

test("generics -- an unused type parameter tags distinct types", () => {
	// A type parameter that appears in no field still distinguishes the
	// instantiations, so `Point<Screen>` can't stand in for `Point<World>`.
	const input = `
struct World { }
struct Screen { }

struct Point<Space> {
    var float x
    var float y
}

func add = (Point<World> a, Point<World> b, out Point<World>) {
    return Point<World>(a.x + b.x, a.y + b.y)
}

const a = Point<World>(1.0, 2.0)
const b = Point<World>(3.0, 4.0)
const c = add(a, b)
const s = Point<Screen>(5.0, 6.0)
const bad = add(a, s)
`;
	expect(parse_with_imports(input).errors.map((e) => e.message)).toEqual([
		"Type mismatch in param: Point<Screen> (expected Point<World>)",
	]);
});

test("generics -- a nullable type argument mismatch reads as written", () => {
	const input = `
func take = (List<int?> xs, out int) {
    return xs.length
}

var xs = List<float?>()
xs.push(null)
const n = take(xs)
`;
	expect(parse_with_imports(input).errors.map((e) => e.message)).toEqual([
		"Type mismatch in param: List<float?> (expected List<int?>)",
	]);
});

describe("generic_field_inferred_const", () => {
	// A mono method clone is never re-checked, so an inferred local in a generic
	// struct's method could reach the C backend with no type: `Map.add`'s
	// `const cap = self.keys.cap` came out as ` cap = self->keys.cap;` and clang
	// rejected it. The C builder now takes the type from the initializer.
	test("inferred const from a generic struct's field builds on C", async () => {
		const input = `import System

pub func main = () {
	var m = Map<string, int>()
	m.add("a", 2)
	m.add("a", 3)
	m.add("b", 1)
	Console.write("\\{m.get_or("a", 0)} \\{m.get_or("b", 0)}")
}
`;
		await build_and_check_output(input, "generic_field_inferred_const", "5 1", true, {
			audit: true,
			js: true,
		});
		expect(true).toBe(true);
	});
});

describe("generic_func_param_mono", () => {
	// A generic method that calls a func-typed parameter (`make()` for
	// `func (out TV) make`), on a struct declared BELOW its first use. The use
	// triggers the specialization before the generic body is checked, so the
	// clone lacked the checker's func-param stamp and the call's type: C emitted
	// `value = make();` (an untyped local and a plain call to a closure
	// pointer), and aarch64 failed to link. Every System library generic is in
	// that position. Covers a capture-free lambda, a capturing one, and an
	// owning (string) return.
	test("func param call in a generic declared after use", async () => {
		const input = `import System

pub func main = () {
	var p = Pairs<string, int>()
	const a = p.get_or_make(0, () => 7)
	const b = p.get_or_make(0, () => 9)
	var names = Pairs<int, string>()
	const suffix = "!".to_string()
	const s1 = names.get_or_make(0, () => "hi" + suffix)
	const s2 = names.get_or_make(0, () => "bye")
	const s3 = names.get_or_make(5, () => "new")
	Console.write_line("\\{a} \\{b} \\{p.values.length} \\{s1} \\{s2} \\{s3} \\{names.values.length}")
}

mv struct Pairs<TK, TV> {
	var keys = List<TK>()
	var values = List<TV>()

	pub func get_or_make = (ref self, int i, func (out TV) make, out TV) {
		if i >= 0 && i < self.values.length {
			return self.values.at(i)
		}
		const value = make()
		self.values.push(value)
		return value
	}
}
`;
		await build_and_check_output(input, "generic_func_param_mono", "7 7 1 hi! hi! new 2\n", true, {
			audit: true,
			js: true,
		});
	});
});

describe("generic_hashable_keys", () => {
	// Nullable type arguments and nullable fields as hashed keys (`Set<int?>`,
	// `Map<string?, V>`, `struct K: Hashable, Equatable { var int? v }`), and
	// nullable/array payloads on non-generic enums: every backend, leak- and
	// double-free-clean under the audit runtime.
	const run = (name: string, src: string, out: string) =>
		test(name.replaceAll("_", " "), async () => {
			await build_and_check_output(src, "hash_key_" + name, out, false, {
				audit: true,
				js: true,
			});
		});

	run(
		"struct_key_nullable_int",
		`
struct K: Hashable, Equatable {
	var int? v
}
var s = Set<K>()
s.add(K(1))
s.add(K(null))
s.add(K(1))
s.add(K(null))
Console.write_line("\\{s.length} \\{s.has(K(null))} \\{s.has(K(2))}")
`,
		"2 true false\n",
	);

	run(
		"struct_key_nullable_string",
		`
mv struct K: Hashable, Equatable {
	mv string? v
}
var s = Set<K>()
s.add(K("a"))
s.add(K(null))
s.add(K("a"))
Console.write_line("\\{s.length} \\{s.has(K(null))} \\{s.has(K("b"))}")
`,
		"2 true false\n",
	);

	run(
		"null_vs_zero",
		`
struct K: Hashable, Equatable {
	var int? v
}
var s = Set<K>()
s.add(K(0))
s.add(K(null))
Console.write_line("\\{s.length} \\{K(0) == K(null)} \\{K(null) == K(null)}")
`,
		"2 false true\n",
	);

	run(
		"nullable_scalar_equality",
		`
struct H {
	var int? v
}
var int? a = 0
var int? b = null
const h = H(0)
const g = H(null)
Console.write_line("\\{a == b} \\{h.v == g.v} \\{h.v == b} \\{g.v == b}")
`,
		"false false false true\n",
	);

	run(
		"duplicate_nullable_string_key",
		`
mv struct K: Hashable, Equatable {
	mv string? v
}
var s = Set<K>()
s.add(K("a"))
s.add(K("a"))
Console.write_line("\\{s.length}")
`,
		"1\n",
	);

	run(
		"temporary_operand",
		`
mv struct K: Hashable, Equatable {
	mv string v
}
const h = K("a").hash()
Console.write_line("\\{h > 0}")
`,
		"true\n",
	);

	run(
		"map_duplicate_mv_key",
		`
mv struct K: Hashable, Equatable {
	mv string v
}
var m = Map<K, int>()
m.set(K("a"), 1)
m.set(K("a"), 2)
Console.write_line("\\{m.length} \\{m.get_or(K("a"), 0)}")
`,
		"1 2\n",
	);

	run(
		"coalesce_in_arithmetic",
		`
mv struct K {
	mv string? v
}
const a = K("ab")
var uint acc = 5
acc = acc + (a.v?.hash() ?? 0) + 1
const uint want = ("ab".hash() + 6)
var uint b2 = 5
b2 = b2 + (a.v?.hash() ?? 0)
const uint w2 = ("ab".hash() + 5)
var int? n = 3
var int c = 10
c = c + (n ?? 0) + 1
Console.write_line("\\{acc == want} \\{b2 == w2} \\{c}")
`,
		"true true 14\n",
	);

	run(
		"set_int_opt",
		`
var s = Set<int?>()
s.add(1)
s.add(null)
s.add(0)
s.add(1)
s.add(null)
Console.write_line("\\{s.length} \\{s.has(null)} \\{s.has(0)} \\{s.has(2)}")
`,
		"3 true true false\n",
	);

	run(
		"map_opt_key",
		`
var m = Map<string?, int>()
m.set("a", 1)
m.set(null, 2)
m.set("a", 3)
Console.write_line("\\{m.length} \\{m.get_or("a", 0)} \\{m.get_or(null, 0)} \\{m.get_or("b", 0)} \\{m.has(null)}")
`,
		"2 3 2 0 true\n",
	);

	run(
		"set_string_opt",
		`
var s = Set<string?>()
s.add("x")
s.add(null)
s.add("x")
Console.write_line("\\{s.length} \\{s.has("x")} \\{s.has(null)} \\{s.has("y")}")
`,
		"2 true true false\n",
	);

	run(
		"set_struct_opt",
		`
struct P: Hashable, Equatable {
	var int x
	var int y
}
var s = Set<P?>()
s.add(P(1, 2))
s.add(null)
s.add(P(1, 2))
s.add(P(2, 1))
Console.write_line("\\{s.length} \\{s.has(P(2, 1))} \\{s.has(null)} \\{s.has(P(3, 3))}")
`,
		"3 true true false\n",
	);

	run(
		"map_int_opt_key",
		`
var m = Map<int?, string>()
m.set(0, "zero")
m.set(null, "none")
m.set(0, "nil")
const a = m.get_or(0, "?")
const b = m.get_or(null, "?")
Console.write_line("\\{m.length} \\{a} \\{b}")
`,
		"2 nil none\n",
	);

	run(
		"enum_opt_payload",
		`
enum E {
	case some(int? value)
	case none
}
const a = E.some(null)
const b = E.some(4)
match a {
	case .some(v) -> Console.write_line("a \\{v ?? -1}")
	case .none -> Console.write_line("a none")
}
match b {
	case .some(v) -> Console.write_line("b \\{v ?? -1}")
	case .none -> Console.write_line("b none")
}
`,
		"a -1\nb 4\n",
	);

	run(
		"enum_arr_payload",
		`
mv enum Msg {
	case lines(string[] items)
	case tick(int n)
}
const m = Msg.lines(["a", "b", "c"])
match m {
	case .lines(xs) -> Console.write_line("lines \\{xs.length}")
	case .tick(n) -> Console.write_line("tick \\{n}")
}
`,
		"lines 3\n",
	);
});

describe("generic_instantiation_note", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	test("an error in a generic body names the call that instantiated it", () => {
		const input = `import System
mv struct Cat {
  var int lives = 9
}
func describe_all<T> = (T a, T b, out string) {
  return a.to_string() + ", " + b.to_string()
}
pub func main = () {
  Console.write_line(describe_all(Cat(), Cat()))
}
`;
		const parsed = parse(input, system);
		expect(parsed.errors.length).toBeGreaterThan(0);
		for (const e of parsed.errors) {
			expect(e.line).toBe(6);
			expect(e.instantiated).toEqual([
				{ at: expect.any(Number), with: "T = Cat", line: 9, column: 22 },
			]);
		}
	});

	test("nested instantiations chain, innermost first", () => {
		const input = `import System
mv struct Cat {
  var int lives = 9
}
func describe<T> = (T a, out string) {
  return a.to_string()
}
func twice<U> = (U a, out string) {
  return describe(a) + describe(a)
}
pub func main = () {
  Console.write_line(twice(Cat()))
}
`;
		const parsed = parse(input, system);
		expect(parsed.errors.length).toBeGreaterThan(0);
		const chain = parsed.errors[0].instantiated?.map((i) => [i.with, i.line]);
		expect(chain).toEqual([
			["T = Cat", 9],
			["U = Cat", 12],
		]);
	});
});

describe("generic_nullable_array_args", () => {
	// Nullable and array type arguments (`List<int?>`, `Channel<string[]>`,
	// `Option<int?>`): every generic keeps the `?`/`[]` (generic_arg_wrap.ts),
	// on every backend, leak- and double-free-clean under the audit runtime.
	const run = (name: string, src: string, out: string) =>
		test(name.replaceAll("_", " "), async () => {
			await build_and_check_output(src, "generic_wrap_" + name, out, false, {
				audit: true,
				js: true,
			});
		});

	run(
		"option_opt",
		`
const Option<int?> a = .some(null)
const Option<int?> b = .some(5)
match a {
	case .some(v) -> Console.write_line("a \\{v ?? -1}")
	case .none -> Console.write_line("a none")
}
match b {
	case .some(v) -> Console.write_line("b \\{v ?? -1}")
	case .none -> Console.write_line("b none")
}
`,
		"a -1\nb 5\n",
	);

	run(
		"result_arr",
		`
func mk = (bool ok, out Result<int[], string>) {
	if ok {
		return .ok([1, 2, 3])
	}
	return .fail("bad")
}
const r = mk(true)
match r {
	case .ok(xs) -> Console.write_line("ok \\{xs.length}")
	case .fail(m) -> Console.write_line("fail \\{m}")
}
`,
		"ok 3\n",
	);

	run(
		"pair_opt_fields",
		`
mv struct Pair<A, B> {
	var A first
	var B second
}
var p = Pair<int?, string>(null, "s")
p.first = 3
const f = p.first
Console.write_line("\\{f ?? -1} \\{p.second}")
`,
		"3 s\n",
	);

	run(
		"list_int_opt",
		`
var l = List<int?>()
l.push(1)
l.push(null)
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
Console.write_line("\\{a ?? -1} \\{b ?? -1} \\{l.length}")
`,
		"1 -1 2\n",
	);

	run(
		"channel_int_opt",
		`
var ch = Channel<int?>()
ch.send(7)
ch.send(null)
const a = ch.receive() !! null
const b = ch.receive() !! null
Console.write_line("\\{a ?? -1} \\{b ?? -1}")
`,
		"7 -1\n",
	);

	run(
		"list_string_opt",
		`
var l = List<string?>()
l.push("hi")
l.push(null)
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
Console.write_line("\\{a ?? "n"} \\{b ?? "n"}")
`,
		"hi n\n",
	);

	run(
		"at_or_null",
		`
var l = List<int?>()
l.push(3)
l.push(null)
const a = l.at_or_null(0)
const b = l.at_or_null(1)
const c = l.at_or_null(9)
Console.write_line("\\{a ?? -1} \\{b ?? -1} \\{c ?? -1}")
`,
		"3 -1 -1\n",
	);

	run(
		"free_func",
		`
func pick<T> = (T a, T b, bool first, out T) {
	if first {
		return a
	}
	return b
}
var int? x = 4
var int? y = null
const p = pick<int?>(x, y, true)
const q = pick<int?>(x, y, false)
Console.write_line("\\{p ?? -1} \\{q ?? -1}")
`,
		"4 -1\n",
	);

	run(
		"user_struct_arr",
		`
mv struct Slot<T> {
	var T value
}
var s = Slot<int[]>([1, 2])
const n = s.value.length
Console.write_line("\\{n}")
`,
		"2\n",
	);

	run(
		"map_get_or_null",
		`
var m = Map<string, string?>()
m.set("a", "x")
m.set("b", null)
const a = m.get_or("a", "d")
const b = m.get_or("b", "d")
Console.write_line("\\{a ?? "n"} \\{b ?? "n"}")
`,
		"x n\n",
	);

	run(
		"list_struct_opt",
		`
struct P {
	var int x
}
var l = List<P?>()
l.push(P(4))
l.push(null)
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
Console.write_line("\\{a?.x ?? -1} \\{b?.x ?? -1}")
`,
		"4 -1\n",
	);

	run(
		"for_of",
		`
var l = List<int?>()
l.push(1)
l.push(null)
l.push(5)
var sum = 0
var nulls = 0
for v of l {
	if v == null {
		nulls += 1
	} else {
		sum += v
	}
}
Console.write_line("\\{sum} \\{nulls}")
`,
		"6 1\n",
	);

	run(
		"map_value_opt",
		`
var m = Map<string, int?>()
m.set("a", 1)
m.set("b", null)
const a = m.get_or("a", 0)
const b = m.get_or("b", 0)
Console.write_line("\\{a ?? -1} \\{b ?? -1} \\{m.length}")
`,
		"1 -1 2\n",
	);

	run(
		"list_array",
		`
var l = List<int[]>()
var xs = [1, 2, 3]
l.push(mv xs)
l.push([4, 5])
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
const a2 = a.at_or_panic(2)
Console.write_line("\\{a.length} \\{a2} \\{b.length} \\{l.length}")
`,
		"3 3 2 2\n",
	);

	// An unused heap-array fallback is freed on the ok path; a used one moves
	// into the result.
	run(
		"channel_array",
		`
var ch = Channel<string[]>()
ch.send(["a", "b"])
ch.send(["c"])
const a = ch.receive() !! [""]
const b = ch.receive() !! ["x", "y"]
ch.close()
const c = ch.receive() !! ["closed", "!"]
Console.write_line("\\{a.length} \\{a.at_or_panic(1)} \\{b.at_or_panic(0)} \\{c.at_or_panic(0)} \\{c.length}")
`,
		"2 b c closed 2\n",
	);

	// The plain shapes the wrappers lower through: a borrowed `Array<T>` field
	// read and a `T?` struct field read.
	run(
		"array_field_borrow",
		`
mv struct W {
	var Array<int> value
}
var l = List<W>()
l.push(W([1, 2, 3]))
const w = l.at(0)
const a = w.value
const a2 = a.at_or_panic(2)
Console.write_line("\\{a.length} \\{a2}")
`,
		"3 3\n",
	);

	run(
		"nullable_struct_field_read",
		`
struct P {
	var int x
}
struct H {
	var P? value
}
const h = H(null)
const g = H(P(7))
const b = h.value
const c = g.value
Console.write_line("\\{b?.x ?? -1} \\{c?.x ?? -1}")
`,
		"-1 7\n",
	);

	// A string element read is a `ref out` borrow of the container: a copy of
	// it outlives the element's removal (the audit runtime would flag a shared
	// buffer as a double free).
	run(
		"string_read_outlives_removal",
		`
func run = () {
	var names = List<string>()
	names.push("x".copy())
	const a = names.at_or_panic(0).copy()
	names.remove_at_or_panic(0)
	var tags = List<string?>()
	tags.push("y".copy())
	const b = tags.at_or_panic(0)
	tags.remove_at_or_panic(0)
	var m = Map<int, string>()
	m.set(1, "z".copy())
	const c = m.get_or_panic(1).copy()
	m.remove(1)
	Console.write_line("\\{a} \\{b ?? ""} \\{c}")
}
run()
`,
		"x y z\n",
	);

	// An element read out of a wrapped list is a borrow of the list exactly as
	// it is for a plain `List<W>` whose `W` holds an array: holding it past a
	// mutation of the list is rejected, re-fetching after is fine.
	describe("borrows of wrapped elements", () => {
		const borrow_errors = (body: string) =>
			compile_module(`
pub func main = () {
	var l = List<int[]>()
	l.push([1, 2])
${body}
}
`).filter((e) => e.message.includes("invalidated"));

		test("held across a push is rejected", () => {
			const errs = borrow_errors(`
	const a = l.at_or_panic(0)
	l.push([4])
	Console.write_line("\\{a.length}")`);
			expect(errs.map((e) => e.message)).toEqual([
				"Borrow 'a' was invalidated by a mutation of its owner of 'l'; re-fetch it after the mutation",
			]);
		});

		test("re-fetched after the push is fine", () => {
			const errs = borrow_errors(`
	l.push([4])
	const a = l.at_or_panic(0)
	Console.write_line("\\{a.length}")`);
			expect(errs).toEqual([]);
		});
	});
});

describe("generic_overloads", () => {
	// An overloaded method of a generic struct, called from one of its own
	// methods: the mono body isn't re-checked, so the call is stamped by the
	// overload its arguments pick (it used to take the first overload's label
	// and return type — a type error in C, a crash on aarch64).
	test("an overloaded static in a generic struct picks by its arguments", async () => {
		const input = `
import System

struct Holder<T> {
	var T value

	pub func label = (int n, out int) {
		return n * 2
	}

	pub func label = (string s, out string) {
		return s + "!"
	}

	pub func show = (self, out string) {
		const n = Holder.label(21)
		const s = Holder.label("hi")
		return "\\{n} \\{s}"
	}
}

pub func main = () {
	const h = Holder<int>(1)
	Console.write_line(h.show())
}
`;
		await build_and_check_output(input, "generic_static_overload", "42 hi!\n", true, {
			audit: true,
			js: true,
		});
	});

	test("an overloaded instance method in a generic struct picks by its arguments", async () => {
		const input = `
import System

struct Holder<T> {
	var T value

	pub func label = (self, int n, out int) {
		return n * 2
	}

	pub func label = (self, string s, out string) {
		return s + "!"
	}

	pub func show = (self, out string) {
		const n = self.label(21)
		const s = self.label("hi")
		return "\\{n} \\{s}"
	}
}

pub func main = () {
	const h = Holder<int>(1)
	Console.write_line(h.show())
}
`;
		await build_and_check_output(input, "generic_instance_overload", "42 hi!\n", true, {
			audit: true,
			js: true,
		});
	});
});
