import { expect, test } from "vite-plus/test";

import build from "../src/build";
import check from "../src/check";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";
import test_error from "./test_error";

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
