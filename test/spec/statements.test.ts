import { describe, expect, test } from "vite-plus/test";

import parse from "../../src/parse.ts";
import test_error from "../test_error.ts";
import { compile_main, compile_module, core } from "./_helpers.ts";

describe("spec: if/else", () => {
	test("basic if/else with blocks", () => {
		const input = `
var x = 1
if x > 0 {
    Console.write("positive")
} else {
    Console.write("zero")
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("if expression with else", () => {
		const input = `
var x = 1
const result = if x > 0 -> "positive"
               else -> "zero"
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("else if chain (nested else blocks)", () => {
		const input = `
var x = 1
if x > 0 {
    Console.write("positive")
} else {
    if x < 0 {
        Console.write("negative")
    } else {
        Console.write("zero")
    }
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("switch for chained conditions (no `else if`)", () => {
		const input = `
var x = 1
switch {
    case x > 0 -> Console.write("positive")
    case x < 0 -> Console.write("negative")
	case _ -> Console.write("zero")
}
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: if expression", () => {
	test("if -> return syntax", () => {
		const input = `
var condition = true
const result = if condition -> "yes"
               else -> "no"
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: match statement", () => {
	test("match with else", () => {
		const input = `
var x = 1
const result = match x {
    case 1 -> "one"
    case 2 -> "two"
	case _ -> "other"
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("match enum shorthand", () => {
		const input = `
enum Direction {
    case north
    case south
    case east
    case west
}
const direction = Direction.north
match direction {
    case .north -> Console.write("north")
    case .south -> Console.write("south")
    case .east -> Console.write("east")
    case .west -> Console.write("west")
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("match bool exhaustive", () => {
		const input = `
var flag = true
match flag {
    case true -> Console.write("yes")
    case false -> Console.write("no")
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("match enum with associated data (single payload)", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case .ok -> "it's ok"
    case .fail(code) -> "error \\{code} encountered"
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (qualified case name)", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case Status.ok -> "it's ok"
    case Status.fail(code) -> "error \\{code} encountered"
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (multiple cases with payloads)", () => {
		const input = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
    case empty
}
const shape = Shape.rect(3, 4)
const area = match shape {
    case .circle(r) -> r * r * 3
    case .rect(w, h) -> w * h
    case .empty -> 0
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (payload used in expression)", () => {
		const input = `
enum Number {
    case int(int value)
    case float(float value)
}
const n = Number.int(42)
const label = match n {
    case .int(v) -> "int: \\{v}"
    case .float(v) -> "float: \\{v}"
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (else branch)", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case .fail(code) -> "error \\{code}"
	case _ -> "unknown"
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (string payload)", () => {
		const input = `
mv enum Event {
    case click(string label)
    case quit
}
const event = Event.click("button")
const label = match event {
    case .click(name) -> name
    case .quit -> "quit"
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (binding shadowing outer var)", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
const code = 99
const result = Status.fail(5)
const message = match result {
    case .fail(code) -> "inner code is \\{code}"
    case .ok -> "ok"
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (multiple payloads used)", () => {
		const input = `
enum Pair {
    case pair(int a, int b)
}
const p = Pair.pair(1, 2)
const sum = match p {
    case .pair(x, y) -> x + y
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (nested in function)", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
func describe = (Status r, out string) => match r {
    case .ok -> "ok"
    case .fail(code) -> "error \\{code}"
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (returned expression)", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
func code_of = (Status r, out int) {
    return match r {
        case .ok -> 0
        case .fail(code) -> code
    }
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (tuple variable payload)", () => {
		const input = `
enum Coord {
    case point([int, int] at)
}
const c = Coord.point([1, 2])
const x = match c {
    case .point(p) -> p[0]
}
`;
		const errors = compile_module(input);
		// TODO: enabled once tuple-typed enum payloads are supported (parse gap).
		expect(errors.length).toBeGreaterThan(0);
	});

	test("match enum with associated data (calling method on payload)", () => {
		const input = `
mv enum Wrapper {
    case text(string s)
}
const w = Wrapper.text("hello")
const len = match w {
    case .text(s) -> s.length
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (all cases covered, no else)", () => {
		const input = `
enum Option {
    case some(int value)
    case none
}
const o = Option.some(7)
const v = match o {
    case .some(value) -> value
    case .none -> 0
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (payload compared in guard-like branch)", () => {
		const input = `
enum Number {
    case int(int value)
}
const n = Number.int(5)
const is_big = match n {
    case .int(value) -> value > 100
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (two enums, independent)", () => {
		const input = `
enum A {
    case x(int v)
    case y
}
mv enum B {
    case p(string s)
    case q
}
const a = A.x(1)
const b = B.p("hi")
const av = match a {
    case .x(v) -> v
    case .y -> 0
}
const bv = match b {
    case .p(s) -> s.length
    case .q -> 0
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (payload passed to function)", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
func report = (int c, out string) => "code is \\{c}"
const result = Status.fail(3)
const msg = match result {
    case .fail(code) -> report(code)
    case .ok -> "ok"
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (reassigned enum value)", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
var Status result = Status.ok
result = Status.fail(8)
const message = match result {
    case .ok -> "ok"
    case .fail(code) -> "error \\{code}"
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("match enum with associated data (payload in nested match branch)", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(2)
const outer = match result {
    case .fail(code) -> match result {
        case .fail(c) -> c
        case .ok -> 0
    }
    case .ok -> 0
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("exhaustiveness error when associated-data case missing", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case .ok -> "ok"
}
`;
		const errors = compile_module(input);
		expect(errors.some((e) => e.message.includes("Non-exhaustive"))).toBe(true);
	});

	test("error when payload arity mismatches enum case", () => {
		const input = `
enum Status {
    case ok
    case fail(int code)
}
const result = Status.fail(10)
const message = match result {
    case .ok -> "ok"
    case .fail(a, b) -> "two"
}
`;
		const errors = compile_module(input);
		expect(errors.length).toBeGreaterThan(0);
	});
});

describe("spec: switch statement", () => {
	test("switch as expression", () => {
		const input = `
var x = 5
const size = switch {
    case x > 100 -> "big"
    case x > 10 -> "medium"
	case _ -> "small"
}
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: while loop", () => {
	test("basic while", () => {
		const input = `
var x = 0
while x < 10 {
    Console.write("\\{x}")
    x += 1
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("while with update clause", () => {
		const input = `
var x = 0
while x < 10; x += 1 {
    Console.write("\\{x}")
}
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: for loop", () => {
	test("for-of array", () => {
		const input = `
const int[] items = [1, 2, 3]
for item of items {
    Console.write("\\{item}")
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("for-of range", () => {
		const input = `
for i of 0..10 {
    Console.write("\\{i}")
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("for-of over a List reads it; an index loop changes it", () => {
		const input = `
var counts = List<int>()
counts.push(1)
for c of counts {
    Console.write("\\{c} of \\{counts.length}")   // reading is fine
}
for i of 0..counts.length {
    counts.set(i, counts.at(i) * 2)             // an index loop may change it
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("for-of over a List a call returns", () => {
		const input = `
func evens = (int count, mv out List<int>) {
    var l = List<int>()
    for i of 0..count {
        l.push(i * 2)
    }
    return l
}

func sum_evens = (int count, out int) {
    var total = 0
    for e of evens(count) {
        total += e
    }
    return total
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("for-of over an Enumerable conformer", () => {
		const input = `
mv struct Shelf: Enumerable<string> {
    mv List<string> books
    func at = (self, int i: i >= 0 && i < self.books.length, ref out string) {
        return self.books.at(i)
    }
}

var books = List<string>()
books.push("Emma")
books.push("Dune")
const shelf = Shelf(mv books)
for b of shelf {
    Console.write("\\{b} ")    // Emma Dune
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("for-of with update clause", () => {
		const input = `
const int[] items = [1, 2, 3]
var total = 0
for item of items; total += item {
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("for ref x of arr: mutable element access", () => {
		const input = `
var int[] nums = [1, 2, 3]
for ref n of nums {
    n = 0
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("for ref over a List borrows each element in place", () => {
		const input = `
var scores = List<int>()
scores.push(10)
scores.push(20)
for ref s of scores {
    s = s + 1       // the list now holds 11, 21
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("for ref on const array is an error", () => {
		const errors = compile_main(`
const int[] nums = [1, 2, 3]
for ref n of nums {
    n = 0
}
`);
		expect(errors.some((e) => e.message.includes("const"))).toBe(true);
	});

	test("for ref on range is an error", () => {
		const errors = compile_main(`for ref i of 0..10 { Console.write("\\{i}") }`);
		expect(errors.some((e) => e.message.includes("ref"))).toBe(true);
	});
});

describe("spec: break and continue", () => {
	test("break and continue inside while", () => {
		const input = `
var should_exit = false
var should_skip = false
while true {
    if should_exit {
        break
    }
    if should_skip {
        continue
    }
}
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: nested blocks", () => {
	test("bare block is a lexical scope; declarations die at the closing brace", () => {
		const input = `
const shared = "outer"
{
    var temp = "heap value".to_string()
    Console.write(temp)
}
Console.write(shared)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("a block-local is invisible after the block", () => {
		const input = `
{
    var int temp = 5
}
Console.write(temp)
`;
		const errors = compile_main(input);
		expect(errors.some((e: any) => e.message.includes("Unknown value: temp"))).toBe(true);
	});

	test("return inside a nested block returns from the function", () => {
		const input = `
func pick = (int k, out int) {
    {
        if k == 0 {
            return 7
        }
    }
    return 9
}
Console.write("\\{pick(0)}\\{pick(1)}")
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: return", () => {
	test("return value", () => {
		const input = `
func get = (out int) {
    return 5
}
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: let vs -> outside expressions", () => {
	test("standalone `let` in function body is a compile error (not an implicit return)", () => {
		const input = `
func build = (int x, out string) {
    let "value is \\{x}"
}
`;
		const errors = compile_main(input);
		// By design `let` is not an implicit return; a function must use `return`.
		expect(errors.length).toBeGreaterThan(0);
	});
});

describe("spec: branch values", () => {
	test("one-line arms take `->`; block arms yield with `let`", () => {
		const input = `
var x = 1
const a = if x > 0 -> "yes"
          else -> "no"
const b = if x > 0 {
    let "yes"
} else {
    let "no"
}
const c = match x {
    case 1 -> "one"
    case _ -> "other"
}
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("`let` in a one-line branch names the `->` fix", () => {
		const input = `
var x = 1
const b = if x > 0 let "yes"
          else let "no"
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("'let' yields a block branch"))).toBe(true);
	});

	test("`->` in a block branch names the `let` fix", () => {
		const input = `
var x = 1
const b = if x > 0 {
    -> "yes"
} else {
    -> "no"
}
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("'->' doesn't yield a block"))).toBe(true);
	});

	test("a return inside a value branch returns from the function", () => {
		const input = `
func size = (string text, out int) {
    const n = if text == "" {
        return -1
    } else {
        let text.length
    }
    return n * 10
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});

describe("spec: panic", () => {
	test("panic takes a parenthesized message", () => {
		const input = `
panic("something went wrong")
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("panic without parens is an error", () => {
		const errors = compile_main(`panic "something went wrong"`);
		expect(errors.length).toBeGreaterThan(0);
		expect(errors.some((e) => e.message.includes("Expected ( after panic"))).toBe(true);
	});
});

describe("spec: todo", () => {
	test("todo takes a parenthesized message", () => {
		const input = `
todo("not implemented yet")
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("todo without parens is an error", () => {
		const errors = compile_main(`todo "not implemented yet"`);
		expect(errors.length).toBeGreaterThan(0);
		expect(errors.some((e) => e.message.includes("Expected ( after todo"))).toBe(true);
	});
});

describe("spec: method/function calls as expressions", () => {
	test("match, switch, if as expressions", () => {
		const input = `
var x = 5
const label = match x {
    case 1 -> "one"
    case 2 -> "two"
	case _ -> "other"
}
const size = switch {
    case x > 100 -> "big"
    case x > 10 -> "medium"
	case _ -> "small"
}
const verdict = if x > 0 -> "yes"
                else -> "no"
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: imports", () => {
	test("top-level imports", () => {
		const input = `
import System
import System::Controls
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("module files are invisible to imports", () => {
		// docs/SCOPING.md: an import names a NAMESPACE directory. Geometry.nm
		// is a module file, not a namespace — the file-segment spelling is an
		// error.
		const input = `
import System::Controls::Geometry
`;
		expect(parse(input, core).errors).toEqual([
			test_error(
				input,
				"Can't import System::Controls::Geometry: imports name namespaces (folders), not module files or types --> use 'import System::Controls'",
				2,
				1,
			),
		]);
	});
});

describe("spec: qualified references", () => {
	test("namespace-qualified type and method references", () => {
		const input = `
import System
import System::Text
import System::Controls

const ok = Text::Regex.test("a+b", "aaab")
const size = Controls::Size()
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("unknown namespace prefix is an error", () => {
		const input = `import System

const size = Control::Geometry::Size()
`;
		expect(parse(input, core).errors).toEqual([
			test_error(input, "Namespace Control::Geometry is not imported", 3, 14),
		]);
	});
});

describe("spec: match guards", () => {
	test("guards refine arms and fall through to the next arm", () => {
		const input = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
}

func describe = (Shape s, out string) {
    return match s {
        case .rect(w, h) && w == h -> "square \\{w}"
        case .rect(w, h) -> "rect \\{w}x\\{h}"
        case .circle(radius) && radius > 10 -> "big circle"
        case .circle(radius) -> "circle \\{radius}"
    }
}

func sign = (int n, out string) {
    return match n {
        case 0 -> "zero"
        case _ && n < 0 -> "negative"
        case _ -> "positive"
    }
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("a guarded arm does not count toward exhaustiveness", () => {
		const input = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
}

func describe = (Shape s, out string) {
    return match s {
        case .rect(w, h) && w == h -> "square"
        case .circle(radius) -> "circle"
    }
}
`;
		const errors = compile_module(input);
		expect(errors.some((e) => e.message.startsWith("Non-exhaustive match"))).toBe(true);
	});
});

describe("spec: or-patterns", () => {
	const SHAPE = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
    case dot
}
`;

	test("alternatives share one arm", () => {
		const input = `${SHAPE}
func size = (Shape s, out int) {
    return match s {
        case .circle(n), .rect(n, _) -> n
        case .dot -> 0
    }
}

func small = (int n, out bool) {
    return match n {
        case 1, 2, 3 -> true
        case _ -> false
    }
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("alternatives must bind the same names", () => {
		const input = `${SHAPE}
func f = (Shape shape, out int) {
    return match shape {
        case .circle(n), .rect(w, h) -> 1
        case .dot -> 0
    }
}
`;
		const errors = compile_module(input);
		expect(
			errors.some(
				(e) => e.message === "Every alternative of an or-pattern must bind the same names",
			),
		).toBe(true);
	});
});

describe("spec: nested and struct patterns", () => {
	test("patterns nest through payloads and struct fields", () => {
		const input = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
}

enum Slot {
    case empty
    case full(Shape shape)
}

struct Point {
    var int x
    var int y
}

func slot = (Slot s, out string) {
    return match s {
        case .full(.circle(r)) -> "circle \\{r}"
        case .full(.rect(w, 0)) -> "flat \\{w}"
        case .full(_) -> "other shape"
        case .empty -> "empty"
    }
}

func where = (Point p, out string) {
    return match p {
        case [x = 0, y = 0] -> "origin"
        case [x = 0, y] -> "on the y axis at \\{y}"
        case [x, y] && x == y -> "diagonal"
        case _ -> "elsewhere"
    }
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});

describe("spec: range patterns", () => {
	test("ranges match a half-open or closed interval", () => {
		const input = `
func grade = (int score, out string) {
    return match score {
        case 90..=100 -> "A"
        case 80..90 -> "B"
        case _ && score >= 0 -> "C"
        case _ -> "invalid"
    }
}

func is_letter = (char c, out bool) {
    return match c {
        case 'a'..='z', 'A'..='Z' -> true
        case _ -> false
    }
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});
