import { describe, expect, test } from "vite-plus/test";

import parse_with_imports, { parse_program } from "./parse_with_imports.ts";

// A constraint on a variable or field is a promise about its value for as long
// as it lives, so every write has to prove it. And what is known of a value
// has to be dropped when a write replaces it, or an index check goes missing.

function errors_of(source: string): string[] {
	const parsed = parse_with_imports(source);
	return parsed.errors.map((e) => e.message.split("\n")[0]);
}

/** The errors of `body`, in a function given an unknown `n`. */
function in_func(body: string): string[] {
	return errors_of(`func f = (int n) {\n${body}\n}`);
}

const BROKEN = "Constraint not satisfied: x";
const UNPROVEN = "Constraint cannot be verified: x";
const INDEX = "Parameter constraint cannot be verified: index";

describe("a write through a ref drops what was known", () => {
	const guarded = (write: string) => `
func w = (int[] xs, ref int i, int n, bool c, out int) {
	if i >= 0 && i < xs.length {
		${write}
		return xs.at(i)
	}
	return 0
}`;

	test("a ref parameter", () => {
		expect(errors_of(guarded("i = n"))).toEqual([INDEX]);
		expect(errors_of(guarded("i += n"))).toEqual([INDEX]);
		expect(errors_of(guarded("if c { i = n }"))).toEqual([INDEX]);
		expect(errors_of(guarded("if n >= 0 && n < xs.length { i = n }"))).toEqual([]);
	});

	test("a ref parameter that a loop changes", () => {
		expect(
			errors_of(
				guarded('for k of 0 .. n {\n\t\t\tConsole.write("\\{xs.at(i)}")\n\t\t\ti += 1\n\t\t}'),
			),
		).toEqual([INDEX, INDEX]);
		expect(
			errors_of(`
func sum = (int[] xs, ref int i: i >= 0, out int) {
	var total = 0
	while i < xs.length {
		total += xs.at(i)
		i += 1
	}
	return total
}`),
		).toEqual([]);
	});

	test("a field of a ref parameter", () => {
		const source = (write: string) => `
struct P {
	var int i
}
func w = (ref P p, int[] xs, int n, out int) {
	if p.i >= 0 && p.i < xs.length {
		${write}
		return xs.at(p.i)
	}
	return 0
}`;
		expect(errors_of(source("p.i = n"))).toEqual([INDEX]);
		expect(errors_of(source("const old = mv p.i swap n"))).toEqual([INDEX]);
		expect(errors_of(source(""))).toEqual([]);
	});

	test("an element, by ref", () => {
		const source = (write: string) => `
func w = (ref List<int> list, int[] xs, int n) {
	for ref v of list {
		if v >= 0 && v < xs.length {
			${write}
			Console.write("\\{xs.at(v)}")
		}
	}
}`;
		expect(errors_of(source("v = n"))).toEqual([INDEX]);
		expect(errors_of(source(""))).toEqual([]);
	});

	test("null checks", () => {
		const source = (write: string) => `
func w = (ref int? x, out int) {
	if x != null {
		${write}
		return x
	}
	return 0
}`;
		expect(errors_of(source("x = null"))).toEqual(["Variable 'x' may be null"]);
		expect(errors_of(source("x = 3"))).toEqual([]);
	});
});

describe("a constrained variable is checked at every write", () => {
	test("its initial value", () => {
		expect(in_func("var int x: x > 5 = n")).toEqual([UNPROVEN]);
		expect(in_func("const int x: x > 5 = n")).toEqual([UNPROVEN]);
		expect(in_func("const k = 2\nvar int x: x > 5 = k")).toEqual([BROKEN]);
		expect(in_func("var int x: x > 5 = 1 + 1")).toEqual([BROKEN]);
		expect(in_func("var float x: x > 0.0 = -1.5")).toEqual([BROKEN]);
		expect(in_func("var int x: x > 5 = 3 + 3")).toEqual([]);
		expect(in_func("if n > 5 { var int x: x > 5 = n }")).toEqual([]);
		expect(in_func("for i of 0 .. n { const int x: x >= 0 = i }")).toEqual([]);
	});

	test("an assignment", () => {
		const x = "var int x: x > 5 = 10\n";
		expect(in_func(`${x}x = n`)).toEqual([UNPROVEN]);
		expect(in_func(`${x}x = -2`)).toEqual([BROKEN]);
		expect(in_func(`${x}if n > 4 { x = n }`)).toEqual([UNPROVEN]);
		expect(in_func(`${x}if n > 5 { x = n }`)).toEqual([]);
		expect(in_func(`var int x: x >= 0 = 10\nwhile x > 0 { x -= 1 }`)).toEqual([]);
		expect(in_func("var int x: x < 5 = 0\nwhile x < 100 { x = x + 1 }")).toEqual([BROKEN]);
	});

	test("a compound assignment is about the result, not the amount", () => {
		const x = "var int x: x > 5 = 10\n";
		expect(in_func(`${x}x += 1`)).toEqual([]);
		expect(in_func(`${x}x -= 20`)).toEqual([BROKEN]);
		expect(in_func(`${x}x += n`)).toEqual([UNPROVEN]);
		expect(in_func(`${x}x *= 0`)).toEqual([UNPROVEN]);
	});

	test("a call's result, from what its contract promises", () => {
		const source = (contract: string) => `
func g = (${contract}) {
	return 9
}
func f = () {
	var int x: x > 5 = g()
	x = g()
}`;
		expect(errors_of(source("out int: out > 5"))).toEqual([]);
		expect(errors_of(source("out int"))).toEqual([UNPROVEN, UNPROVEN]);
	});

	test("a swap, on both sides", () => {
		const x = "var int x: x > 5 = 10\n";
		expect(in_func(`${x}const old = mv x swap 1`)).toEqual([BROKEN]);
		expect(in_func(`${x}const old = mv x swap n`)).toEqual([UNPROVEN]);
		expect(in_func(`${x}const old = mv x swap 7`)).toEqual([]);
		expect(in_func(`${x}var y = 20\nx = y swap 3`)).toEqual([]);
		expect(in_func(`${x}var y = 2\nx = y swap 3`)).toEqual([BROKEN]);
	});

	test("each arm, from what the arm knows", () => {
		const x = "var int x: x > 5 = 10\n";
		expect(in_func(`${x}x = if n > 5 -> n else -> 7`)).toEqual([]);
		expect(in_func(`${x}x = if n > 5 -> n else -> 3`)).toEqual([BROKEN]);
		expect(in_func(`${x}x = if n > 4 -> n else -> 7`)).toEqual([UNPROVEN]);
		expect(in_func(`${x}x = switch { case n > 6 -> n - 1 case _ -> 8 }`)).toEqual([]);
		expect(in_func(`${x}x = switch { case n > 5 -> n - 1 case _ -> 8 }`)).toEqual([UNPROVEN]);
		expect(in_func(`${x}x = match n { case 1 -> 10 case _ -> 2 }`)).toEqual([BROKEN]);
		expect(in_func("var int x: x > 5 = if n > 5 -> n else -> 7")).toEqual([]);
		expect(in_func("var int x: x > 5 = if n > 5 -> n else -> 3")).toEqual([BROKEN]);
	});

	test("null has nothing to prove", () => {
		expect(in_func("var int? x: x > 5 = null\nx = null\nx = 7")).toEqual([]);
		expect(in_func("var int? x: x > 5 = null\nx = 3")).toEqual([BROKEN]);
	});

	test("strings, chars, bools and enums", () => {
		expect(in_func('var string x: x.length > 0 = "a"\nx = "bc"')).toEqual([]);
		expect(in_func('var string x: x.length > 0 = "a"\nx = ""')).toEqual([BROKEN]);
		expect(in_func('var string x: x == "r" || x == "w" = "r"\nx = "w"')).toEqual([]);
		expect(in_func('var string x: x == "r" || x == "w" = "r"\nx = "q"')).toEqual([BROKEN]);
		expect(in_func("var char x: x != 'a' = 'b'\nx = 'a'")).toEqual([BROKEN]);
		expect(in_func("var bool x: x == true = true\nx = false")).toEqual([BROKEN]);
		const color = "enum Color {\n\tcase red\n\tcase blue\n}\n";
		const paint = (to: string) =>
			`${color}func f = () {\n\tvar Color x: x == Color.red = .red\n\tx = ${to}\n}`;
		expect(errors_of(paint("Color.red"))).toEqual([]);
		expect(errors_of(paint(".blue"))).toEqual([BROKEN]);
	});

	test("a global, and a captured variable", () => {
		const with_global = (write: string) =>
			parse_program(`import System
var int x: x > 5 = 10
func f = (int n) {
	${write}
}
pub func main = () {
	f(3)
}`).errors.map((e) => e.message.split("\n")[0]);
		expect(with_global("x = n")).toEqual([UNPROVEN]);
		expect(with_global("x += n")).toEqual([UNPROVEN]);
		expect(with_global("if n > 5 { x = n }")).toEqual([]);
		const lambda = "const func () g = func () {\nx = n\n}\ng()";
		expect(in_func(`var int x: x > 5 = 10\n${lambda}`)).toEqual([UNPROVEN]);
	});

	test("a name that is hidden where the write is doesn't stand in for it", () => {
		const x = "const low = 5\nvar int x: x > low = 10\n";
		expect(in_func(`${x}if n > low { x = n }`)).toEqual([]);
		expect(in_func(`${x}if n > 0 {\nconst low = n - 1\nx = n\n}`)).toEqual([UNPROVEN]);
	});

	test("a part of a constrained struct", () => {
		const source = (write: string) => `
struct P {
	var int a
	var int b
}
func f = (ref P x: x.a > 0, int n) {
	${write}
}`;
		expect(errors_of(source("x.a = -1"))).toEqual([BROKEN]);
		expect(errors_of(source("x.a = n"))).toEqual([UNPROVEN]);
		expect(errors_of(source("x.a = 2\n\tx.b = n"))).toEqual([]);
	});
});

describe("a constrained field is checked at every write", () => {
	const S = "struct S {\n\tvar int x: x > 0\n}\n";
	const with_s = (write: string) => errors_of(`${S}func f = (ref S s, int n) {\n\t${write}\n}`);

	test("from outside and inside the struct", () => {
		expect(with_s("s.x = 0")).toEqual([BROKEN]);
		expect(with_s("s.x = n")).toEqual([UNPROVEN]);
		expect(with_s("s.x -= 5")).toEqual([UNPROVEN]);
		expect(with_s("if n > 0 { s.x = n }")).toEqual([]);
		expect(with_s("if s.x > 5 { s.x -= 5 }")).toEqual([]);
		expect(with_s("const old = mv s.x swap -3")).toEqual([BROKEN]);
		expect(with_s("const old = mv s.x swap 3")).toEqual([]);
		const init = (body: string) =>
			`struct S {\n\tvar int x: x > 0\n\tfunc #init = (ref self, int n) {\n\t\t${body}\n\t}\n}`;
		expect(errors_of(init("self.x = n"))).toEqual([UNPROVEN]);
		expect(errors_of(init("self.x = if n > 0 -> n else -> 1"))).toEqual([]);
	});

	test("in a generic struct", () => {
		const source = (write: string) => `
struct S<T> {
	var T v
	var int x: x >= 0
}
func f = (int n) {
	var s = S<int>(1, 2)
	${write}
}`;
		expect(errors_of(source("s.x = n"))).toEqual([UNPROVEN]);
		expect(errors_of(source("s.x = 3"))).toEqual([]);
	});

	test("against its owner's other fields, not the writer's locals", () => {
		const source = (body: string) => `
struct S {
	var int lo
	var int x: x >= lo
}
func f = (ref S s, int n) {
	${body}
}`;
		expect(errors_of(source("const lo = 100\n\tif n >= s.lo { s.x = n }"))).toEqual([]);
		expect(errors_of(source("const lo = 0\n\ts.x = 50"))).toEqual([UNPROVEN]);
		expect(errors_of(source("s.x = if n >= s.lo -> n else -> s.lo"))).toEqual([]);
	});

	test("a default, with other fields around it", () => {
		const source = (value: number) => `
struct Config {
	var int retries: retries >= 0 = 3
	var int x: x > 0 = ${value}
	var int other = 7
}`;
		expect(errors_of(source(0))).toEqual([BROKEN]);
		expect(errors_of(source(1))).toEqual([]);
		expect(errors_of("struct C {\n\tvar int lo = 9\n\tvar int x: x >= lo = 5\n}")).toEqual([
			BROKEN,
		]);
		expect(errors_of("struct C {\n\tvar int lo = 4\n\tvar int x: x >= lo = 5\n}")).toEqual([]);
	});
});

describe("ref parameters and constraints", () => {
	test("a ref parameter's constraint holds in its body", () => {
		const source = (write: string) => `func f = (ref int x: x > 5, int n) {\n\t${write}\n}`;
		expect(errors_of(source("x = n"))).toEqual([UNPROVEN]);
		expect(errors_of(source("x = 1"))).toEqual([BROKEN]);
		expect(errors_of(source("x = 6"))).toEqual([]);
	});

	test("a ref argument keeps its own constraint", () => {
		const source = (param: string, arg = "x") => `
struct S {
	var int x: x > 5
}
func w = (${param}) {
}
func f = (ref S s) {
	var int x: x > 5 = 10
	w(ref ${arg})
}`;
		expect(errors_of(source("ref int y"))).toEqual([UNPROVEN]);
		expect(errors_of(source("ref int y: y > 4"))).toEqual([UNPROVEN]);
		expect(errors_of(source("ref int y: y > 5"))).toEqual([]);
		expect(errors_of(source("ref int y: y > 9 && y < 100"))).toEqual([]);
		expect(errors_of(source("ref int y", "s.x"))).toEqual([UNPROVEN]);
	});

	test("a proven number can be passed to a constrained ref parameter", () => {
		const source = (body: string) => `
func bump = (ref int y, out int) {
	y = 0
	return 1
}
func w = (ref int y: y > 5, int k) {
}
func f = (int n) {
	var x = n
	${body}
}`;
		const unproven = "Parameter constraint cannot be verified: y";
		expect(errors_of(source("if x > 5 { w(ref x, 1) }"))).toEqual([]);
		expect(errors_of(source("w(ref x, 1)"))).toEqual([unproven]);
		// The first call may have changed it, and so may the second argument.
		expect(errors_of(source("x = 6\n\tw(ref x, 1)\n\tw(ref x, 1)"))).toEqual([unproven]);
		expect(errors_of(source("x = 6\n\tw(ref x, bump(ref x))"))).toEqual([unproven]);
	});
});

describe("a constraint that could never be checked", () => {
	const reported = (constraint: string, type = "int") =>
		errors_of(`func w = (${type} x: ${constraint}) {\n}`);
	const at = (part: string) => [`Constraint can't be checked at compile time: ${part}`];

	test("is an error where it is declared", () => {
		expect(reported("x % 2 == 0")).toEqual(at("x % 2"));
		expect(reported("x > 0 && (x & 3) == 0")).toEqual(at("x & 3"));
		expect(reported("-x < 5")).toEqual(at("-x"));
		expect(reported("(x > 5) == true")).toEqual(at("x > 5"));
		expect(reported("x != null", "int?")).toEqual(at("x != null"));
		expect(reported('x.starts_with("a")', "string")).toEqual(at('x.starts_with("a")'));
		expect(in_func("var int x: x % 2 == 0 = 4")).toEqual(at("x % 2"));
		expect(errors_of("struct S {\n\tvar int x: x % 2 == 0\n}")).toEqual(at("x % 2"));
		expect(errors_of("func f = (out int: out % 2 == 0) {\n\treturn 4\n}")).toEqual(at("out % 2"));
	});

	test("arithmetic is fine, and so are parentheses and '!'", () => {
		expect(reported("x * 2 < 10 && x + 1 > 0 && x - 1 < 9 && x / 2 < 4")).toEqual([]);
		const source = (constraint: string, arg: number) =>
			`func w = (int x: ${constraint}) {\n}\nfunc f = () {\n\tw(${arg})\n}`;
		const broken = ["Parameter constraint not satisfied: x"];
		expect(errors_of(source("(x > 5)", 6))).toEqual([]);
		expect(errors_of(source("(x > 5)", 5))).toEqual(broken);
		expect(errors_of(source("!(x > 5)", 5))).toEqual([]);
		expect(errors_of(source("!(x > 5)", 6))).toEqual(broken);
		expect(errors_of(source("!(x < 0 || x > 5)", 3))).toEqual([]);
		expect(errors_of(source("!(x < 0 || x > 5)", 6))).toEqual(broken);
		expect(errors_of(source("(x > 5 && x < 9) || x == 0", 0))).toEqual([]);
		expect(errors_of(source("x < 0xFF", 3))).toEqual([]);
	});

	test("a negated constraint is known in the body", () => {
		expect(
			errors_of(`
func at = (int[] xs, int i: !(i < 0 || i >= xs.length), out int) {
	return xs.at(i)
}`),
		).toEqual([]);
	});

	test("integer division drops the remainder", () => {
		const source = (constraint: string, arg: string, type = "int") =>
			`func w = (${type} x: ${constraint}) {\n}\nfunc f = () {\n\tw(${arg})\n}`;
		const broken = ["Parameter constraint not satisfied: x"];
		expect(errors_of(source("x / 2 == 2", "5"))).toEqual([]);
		expect(errors_of(source("x / 2 != 2", "5"))).toEqual(broken);
		expect(errors_of(source("x / 2.0 == 2.5", "5.0", "float"))).toEqual([]);
	});
});

describe("a field written through a trait", () => {
	test("the trait has to declare the constraint", () => {
		const found = errors_of(`
trait HasX {
	var int x
}
struct Q: HasX {
	var int x: x >= 0
}
func neg = (ref HasX h) {
	h.x = -1
}
pub func main = () {
	var q = Q(1)
	neg(ref q)
}
`);
		expect(found).toEqual([expect.stringMatching(/trait 'HasX' doesn't declare/)]);
	});

	test("a function given the trait", () => {
		expect(
			errors_of(`
trait HasX {
	var int x: x >= 0
}
struct Q: HasX {
	var int x: x >= 0
}
func neg = (ref HasX h) {
	h.x = -1
}
pub func main = () {
	var q = Q(1)
	neg(ref q)
}
`),
		).toEqual([BROKEN]);
	});

	test("a default method", () => {
		expect(
			errors_of(`
trait HasX {
	var int x: x >= 0
	func neg = (ref self) {
		self.x = -1
	}
}
struct Q: HasX {
	var int x: x >= 0
}
pub func main = () {
	var q = Q(1)
	q.neg()
}
`),
		).toEqual([BROKEN]);
	});

	test("valid: both declare it, and the write keeps it", () => {
		expect(
			errors_of(`
trait HasX {
	var int x: x >= 0
	var int y
}
struct Q: HasX {
	var int x: x >= 0
	var int y
}
func pos = (ref HasX h, int n) {
	h.x = 1
	h.y = -1
	if n >= 0 {
		h.x = n
	}
}
pub func main = () {
	var q = Q(1, 2)
	pos(ref q, 5)
	Console.write_line("\\{q.x} \\{q.y}")
}
`),
		).toEqual([]);
	});
});

describe("a switch arm knows the earlier cases were false", () => {
	test("valid: clamping in the last arm", () => {
		expect(
			errors_of(`
func clamp = (int n, out int) {
	var int x: x <= 100 = 1
	switch {
		case n > 100 {
			x = 100
		}
		case _ {
			x = n
		}
	}
	x = switch {
		case n > 100 -> 100
		case n < 0 -> 0
		case _ -> n
	}
	return x
}
pub func main = () {
	Console.write_line("\\{clamp(500)} \\{clamp(5)} \\{clamp(-5)}")
}
`),
		).toEqual([]);
	});

	test("not once a later condition has changed the value", () => {
		expect(
			errors_of(`
func bump = (ref int n, out bool) {
	n += 1000
	return false
}
pub func main = () {
	var n = 5
	var int x: x <= 100 = 1
	switch {
		case n > 100 {
			x = 100
		}
		case bump(ref n) {
			x = 2
		}
		case _ {
			x = n
		}
	}
	Console.write_line("\\{x}")
}
`),
		).toEqual([UNPROVEN]);
	});
});

describe("a constraint that names the written field", () => {
	const HIGH = "Constraint cannot be verified: hi";
	const HIGH_BROKEN = "Constraint not satisfied: hi";
	const range = (body: string, members = "") =>
		errors_of(`
struct Range {
	var int lo
	var int hi: hi >= lo
	${members}
}
func f = (ref Range r, int n) {
	${body}
}`);

	test("is checked by a write to either field", () => {
		expect(range("r.lo = n")).toEqual([HIGH]);
		expect(range("r.lo += 1")).toEqual([HIGH]);
		expect(range("if n <= r.hi { r.lo = n }")).toEqual([]);
		expect(range("if r.lo < r.hi { r.lo += 1 }")).toEqual([]);
		expect(range("if n >= 0 { r = Range(0, n) }")).toEqual([]);
	});

	test("is checked in the struct's own methods", () => {
		expect(range("", "func up = (ref self) { self.lo += 1 }")).toEqual([HIGH]);
	});

	test("is checked for a ref argument", () => {
		expect(
			errors_of(`
struct Range {
	var int lo
	var int hi: hi >= lo
}
func bump = (ref int n) { n += 100 }
func f = (ref Range r) { bump(ref r.lo) }`),
		).toEqual([HIGH]);
	});

	test("knows what a new value was given", () => {
		expect(range("var q = Range(1, 5)\nq.hi = 50\nq.lo = 3\nq.lo = 50")).toEqual([]);
		expect(range("var q = Range(1, 5)\nq.lo = 10")).toEqual([HIGH_BROKEN]);
		// Not once the variable it was given has changed.
		expect(range("var k = 9\nvar q = Range(1, k)\nk = 100\nq.lo = k")).toEqual([HIGH_BROKEN]);
	});

	test("covers a part of the field it names", () => {
		const parts = (body: string) =>
			errors_of(`
struct P { var int i }
struct R {
	var P p
	var int hi: hi > p.i
}
func f = (ref R r, int n) { ${body} }`);
		expect(parts("r.p.i = n")).toEqual([HIGH]);
		expect(parts("if n < r.hi { r.p.i = n }")).toEqual([]);
	});

	test("covers a method on the field it names", () => {
		const cursor = (body: string) =>
			errors_of(`
mv struct Cursor {
	mv List<int> xs
	var int pos: pos >= 0 && pos <= xs.length = 0
	func f = (ref self, int n) { ${body} }
}`);
		expect(cursor("self.xs.push(n)")).toEqual([]);
		expect(cursor("_ = self.xs.pop()")).toEqual(["Constraint cannot be verified: pos"]);
		expect(cursor("self.pos = 0\nself.xs.clear()")).toEqual([]);
	});

	test("waits in #init until the constrained field has its value", () => {
		const init = (body: string) =>
			errors_of(`
struct Range {
	var int lo
	var int hi: hi >= lo
	func #init = (ref self) { ${body} }
}`);
		expect(init("self.lo = 1\nself.hi = 5")).toEqual([]);
		expect(init("self.lo = 1\nself.hi = 5\nself.lo = 9")).toEqual([HIGH_BROKEN]);
	});

	const with_init = (body: string, methods = "") =>
		errors_of(`
struct Range {
	var int lo: lo >= 0
	var int hi: hi >= lo
	${methods}
	func #init = (ref self, bool b, int n) {
${body}
	}
}
func look = (Range r) { Console.write("\\{r.hi}") }`);

	test("is checked in #init by whichever write comes last", () => {
		expect(with_init("self.hi = 9\nself.lo = 3")).toEqual([]);
		expect(with_init("self.hi = 2\nself.lo = 3")).toEqual([HIGH_BROKEN]);
		const three = (last: number) =>
			errors_of(`
struct Three {
	var int a
	var int b
	var int hi: hi >= a && hi >= b
	func #init = (ref self) {
		self.a = 1
		self.hi = 5
		self.b = ${last}
	}
}`);
		expect(three(4)).toEqual([]);
		expect(three(7)).toEqual([HIGH_BROKEN]);
	});

	test("each branch of #init has its own order", () => {
		const either = (first: string, second: string): string[] =>
			with_init(`if b { ${first} } else { ${second} }`);
		const up = "self.lo = 1\nself.hi = 2";
		const down = (hi: number) => `self.hi = ${hi}\nself.lo = 3`;
		expect(either(up, down(9))).toEqual([]);
		expect(either(down(9), up)).toEqual([]);
		expect(either(up, down(2))).toEqual([HIGH_BROKEN]);
		expect(with_init(`if b { ${up}\nreturn }\n${down(9)}`)).toEqual([]);
		expect(with_init(`if b { ${up}\nreturn }\n${down(2)}`)).toEqual([HIGH_BROKEN]);
		// Here the first write is before both.
		expect(with_init("if b { self.hi = 1 } else { self.hi = 7 }\nself.lo = 5")).toEqual([
			HIGH_BROKEN,
		]);
		const cases = (last: number) =>
			with_init(`switch {
				case n == 0 { ${up} }
				case n == 1 { ${down(9)} }
				case _ { ${down(last)} }
			}`);
		expect(cases(4)).toEqual([]);
		expect(cases(2)).toEqual([HIGH_BROKEN]);
	});

	test("nothing that takes it as a fact runs between the two writes", () => {
		const USED = expect.stringMatching(/^This uses 'hi' before '#init' assigns 'lo'/);
		const SET = expect.stringMatching(/^This sets 'lo' in another function/);
		const show = 'func show = (self) { Console.write("\\{self.hi}") }';
		expect(with_init("self.hi = -5\nself.show()\nself.hi = 9\nself.lo = 0", show)).toContainEqual(
			USED,
		);
		expect(with_init("self.hi = 9\nlook(self)\nself.lo = 0")).toContainEqual(USED);
		expect(with_init("self.hi = 9\nself.lo = 0\nself.show()", show)).toEqual([]);
		// It knows `hi >= lo` and `lo >= 0`, so it thinks 0 is fine.
		const zero = "func zero = (ref self) { self.lo = 0 }";
		expect(with_init("self.hi = -5\nself.zero()", zero)).toEqual([SET]);
		const reset = "func reset = (ref self) {\nself.lo = 0\nself.hi = 5\n}";
		expect(with_init("self.reset()", reset)).toEqual([]);
	});
});

test("a bound on one field isn't one on another", () => {
	const pair = (body: string): string[] =>
		errors_of(`
struct Pair {
	var int i
	var int j
}
func f = (Pair s, ref List<int> xs, List<int> ys, int b, out int) {
	${body}
	return 0
}`);
	const AT = "Parameter constraint cannot be verified: i";
	const at = (guard: string, index: string) => pair(`if ${guard} { return xs.at(${index}) }`);
	expect(at("s.i >= 1 && s.j <= b && b < xs.length", "b")).toEqual([AT]);
	expect(at("s.j >= 1 && s.j <= b && b < xs.length", "b")).toEqual([]);
	expect(at("s.i < xs.length && s.j >= 1", "s.j - 1")).toEqual([AT]);
	expect(at("s.j < xs.length && s.j >= 1", "s.j - 1")).toEqual([]);
	expect(pair("if s.i > 0 { return 10 / s.j }")).toHaveLength(1);
	expect(pair("if s.j > 0 { return 10 / s.j }")).toEqual([]);
	// The same from what a constructor was given.
	expect(pair("const p = Pair(1, b)\nif b < xs.length { return xs.at(b) }")).toEqual([AT]);
	expect(
		pair(`const p = Pair(1, b)
if p.j >= 4 && p.j - 4 < ys.length {
	xs.clear()
	return xs.at(p.j - 4)
}`),
	).toEqual([AT]);
});

describe("a bound that is ruled out", () => {
	const reads = (body: string): string[] =>
		parse_program(`import System
var g = 0
func bump = (out bool) {
	g = 3
	return true
}
func f = (int[] xs, int i, bool c, out int) {
	${body}
	return 0
}
pub func main = () {}`).errors.map((e) => e.message.split("\n")[0]);
	const BROKEN_INDEX = "Parameter constraint not satisfied: index";

	test.each([
		"if i < 0 || i > xs.length { return 0 }\nif i == xs.length { return 0 }\nreturn xs.at(i)",
		"if i < 0 || i > xs.length || i == xs.length { return 0 }\nreturn xs.at(i)",
		"if i >= 0 && i <= xs.length && i != xs.length { return xs.at(i) }",
		"if i != xs.length && i >= 0 && i <= xs.length { return xs.at(i) }",
		"if i >= 0 && xs.length >= i && xs.length != i { return xs.at(i) }",
		"if i >= 0 && i <= xs.length {\nif i == xs.length { return 1 } else { return xs.at(i) }\n}",
	])("makes the other strict: %s", (body) => {
		expect(reads(body)).toEqual([]);
	});

	test("a field plus a number is bounded, unless it could wrap", () => {
		const reads_field = (field: string, guard: string): string[] =>
			errors_of(`
struct P {
	var int max: max >= 0 && max <= 1000
	var ${field}
}
func f = (P p, int[] xs, out int) {
	if ${guard} { return xs.at(p.i) }
	return 0
}`);
		const limited = "int i: i >= 0 && i <= max";
		expect(reads_field(limited, "p.i + 1 < xs.length")).toEqual([]);
		expect(reads_field(limited, "xs.length > p.i + 1")).toEqual([]);
		expect(reads_field(limited, "p.i - 1 < xs.length")).toEqual([INDEX]);
		expect(reads_field("int i: i >= 0", "p.i + 1 < xs.length")).toEqual([INDEX]);
		expect(reads_field("int8 i: i >= 0", "p.i + 1 < 5 && xs.length > 5")).toEqual([INDEX]);
	});

	test("lengths can be compared with an offset on either side", () => {
		const lengths = "func f = (int[] a, int[] b) { if a.length - 2 >= b.length - 1 { return } }";
		expect(errors_of(lengths)).toEqual([]);
	});

	test("a field that equals a number is bounded by it", () => {
		const reads_field = (guard: string): string[] =>
			errors_of(`
struct P { var int i }
func f = (P p, int[] xs, out int) {
	if ${guard} { return xs.at(p.i) }
	return 0
}`);
		expect(reads_field("p.i == 3 && xs.length > 3")).toEqual([]);
		expect(reads_field("3 == p.i && xs.length > 3")).toEqual([]);
		expect(reads_field("p.i == 3 && xs.length >= 3")).toEqual([INDEX]);
		expect(reads_field("p.i != 3 && xs.length > 3")).toEqual([INDEX]);
	});

	test("for a field, by its own constraint", () => {
		const cursor = (step: string): string[] =>
			errors_of(`
mv struct Cursor {
	mv List<int> xs
	var int pos: pos >= 0 && pos <= xs.length = 0
	func next = (ref self, out int) {
		if self.pos == self.xs.length { return 0 }
		${step}
	}
}`);
		expect(cursor("const n = self.xs.at(self.pos)\nself.pos += 1\nreturn n")).toEqual([]);
		expect(cursor("self.pos += 1\nreturn self.xs.at(self.pos)")).toHaveLength(1);
	});

	test.each([
		"if i >= 0 && i != xs.length { return xs.at(i) }",
		"if i >= 0 && i <= xs.length && (i != xs.length || c) { return xs.at(i) }",
		"if i >= 0 && i <= xs.length {\nif i == xs.length { bump() }\nreturn xs.at(i)\n}",
		"var k = i\nif k >= 0 && k <= xs.length && k != xs.length {\nk = xs.length\nreturn xs.at(k)\n}",
		"var k = 0\nwhile k != xs.length {\ng += xs.at(k)\nk += 2\n}",
		// `bump` changes `g` after it was compared.
		"if g != xs.length && bump() && g >= 0 && g <= xs.length { return xs.at(g) }",
	])("not from less than that: %s", (body) => {
		const errors = reads(body);
		expect(errors.filter((e) => e === INDEX || e === BROKEN_INDEX)).toHaveLength(1);
	});
});

describe("a method that declares how it changes a length", () => {
	const POS = "Constraint cannot be verified: pos";
	const cursor = (body: string, more = ""): string[] =>
		errors_of(`
mv struct Cursor {
	mv List<int> xs
	var int pos: pos >= 0 && pos <= xs.length = 0
	func jump = (ref self, out int) {
		self.pos = self.xs.length
		return 0
	}
	func f = (ref self, List<int> ys, int n) {
		${body}
	}
}
func take = (ref List<int> a, out: a.length -= 1) { _ = a.pop() }
func shrink = (ref List<int> a) { _ = a.pop() }
${more}`);
	const GUARD = "if self.pos < self.xs.length";
	const POP = "_ = self.xs.pop()";

	test.each([
		`${GUARD} { ${POP} }`,
		`while ${GUARD.slice(3)} { ${POP} }`,
		`if self.pos <= self.xs.length - 1 { ${POP} }`,
		`if self.pos == self.xs.length { return }\n${POP}`,
		`${GUARD} { ${POP} }\n${GUARD} { ${POP} }`,
		"if self.pos == 0 { self.xs.clear() }",
		"self.xs.push(n)",
		`if self.pos + 1 < self.xs.length {\n${POP}\n${POP}\n}`,
		`if self.xs.length > self.pos + 1 {\n${POP}\n${POP}\n}`,
		`if self.pos < self.xs.length - 1 {\n${POP}\n${POP}\n}`,
		`if self.pos + 2 < self.xs.length {\n${POP}\n${POP}\n${POP}\n}`,
		`${GUARD} { take(ref self.xs) }`,
	])("can be called when the constraint will hold: %s", (body) => {
		expect(cursor(body)).toEqual([]);
	});

	test.each([
		POP,
		`if self.pos <= self.xs.length { ${POP} }`,
		`if self.pos < ys.length { ${POP} }`,
		`${GUARD} {\n${POP}\n${POP}\n}`,
		`${GUARD} {\nself.pos = self.xs.length\n${POP}\n}`,
		`${GUARD} { for i of 0..n { ${POP} } }`,
		`${GUARD} { _ = self.xs.remove_at_or_panic(self.jump()) }`,
		"if self.pos == 1 { self.xs.clear() }",
		`if self.pos + 1 < self.xs.length {\n${POP}\n${POP}\n${POP}\n}`,
		`if self.pos + 1 <= self.xs.length {\n${POP}\n${POP}\n}`,
		`${GUARD} {\ntake(ref self.xs)\ntake(ref self.xs)\n}`,
		"take(ref self.xs)",
		`${GUARD} { shrink(ref self.xs) }`,
		"self.xs.clear()",
	])("can't when it might not: %s", (body) => {
		expect(cursor(body)).toEqual([POS]);
	});

	test("the guard is used up by the call", () => {
		expect(cursor(`${GUARD} {\n${POP}\n_ = self.xs.at(self.pos)\n}`)).toEqual([
			"Parameter constraint not satisfied: i",
		]);
	});

	test("from outside the struct", () => {
		const outside = (guard: string) =>
			cursor("", `func g = (ref Cursor c) { ${guard} { _ = c.xs.pop() } }`);
		expect(outside("if c.pos < c.xs.length")).toEqual([]);
		expect(outside("if c.pos <= c.xs.length")).toEqual([POS]);
	});

	test("a later argument can't change what the guard compared", () => {
		const f = (last: string) =>
			cursor(
				"",
				`func jump = (ref Cursor c, out int) {
	c.pos = c.xs.length
	return 0
}
func cut = (ref List<int> a, int k, out: a.length -= 1) { _ = a.pop() }
func g = (ref Cursor c) { if c.pos < c.xs.length { cut(ref c.xs, ${last}) } }`,
			);
		expect(f("1")).toEqual([]);
		expect(f("jump(ref c)")).toEqual([POS]);
	});

	test("a global keeps its guard unless the call may write it", () => {
		const with_global = (write: string): string[] =>
			parse_program(`import System
mv struct L {
	var int length: length >= 0 = 5
	func drop = (ref self, out: self.length -= 1) {
		${write}
		if self.length > 0 { self.length -= 1 }
	}
}
mv struct Holder {
	mv L xs
	var int pos: pos <= xs.length = 0
}
var c = Holder(L())
func far = () { c.pos = c.xs.length }
func f = () { if c.pos < c.xs.length { c.xs.drop() } }
pub func main = () {}`).errors.map((e) => e.message.split("\n")[0]);
		expect(with_global("")).toEqual([]);
		expect(with_global("c.pos = c.xs.length")).toEqual([POS]);
		expect(with_global("far()")).toEqual([POS]);
	});

	test("an index with room to spare is still good after it", () => {
		const reads = (guard: string, change: string) =>
			errors_of(`
func f = (ref List<int> xs, int i, int n, out int) {
	if i >= 0 && ${guard} {
		${change}
		return xs.at(i)
	}
	return 0
}`);
		const bad = ["Parameter constraint cannot be verified: i"];
		expect(reads("i < xs.length - 1", POP.replace("self.", ""))).toEqual([]);
		expect(reads("i <= xs.length && i + 1 < xs.length", POP.replace("self.", ""))).toEqual([]);
		// (`i + 1` may have wrapped.)
		expect(reads("i + 1 < xs.length", POP.replace("self.", ""))).toEqual(bad);
		expect(reads("i < xs.length", "xs.clear()")).toHaveLength(1);
		expect(reads("i < xs.length", POP.replace("self.", ""))).toHaveLength(1);
		expect(reads("i < xs.length - 1", "for k of 0..n { _ = xs.pop() }")).toEqual(bad);
	});

	test("the message says what to check", () => {
		const { errors } = parse_program(`import System
mv struct Cursor {
	mv List<int> xs
	var int pos: pos >= 0 && pos <= xs.length = 0
	func f = (ref self) { ${POP} }
}
pub func main = () {}`);
		expect(errors.map((e) => e.message)).toEqual([
			`${POS}\n  pos >= 0 && pos <= xs.length\n  'pop' keeps it only if this is true before the call: self.pos <= self.xs.length - 1 --> check that first`,
		]);
	});
});

describe("a constraint on part of a field", () => {
	const part = (body: string) =>
		errors_of(`
struct P {
	var int i
	func dec = (ref self) { self.i -= 1 }
}
struct Q { var P p }
struct R {
	var P p: p.i >= 0
	var Q q: q.p.i > 0
}
func need = (int x: x >= 0) { Console.write("\\{x}") }
func dec = (ref P p) { p.i -= 1 }
func f = (ref R r) { ${body} }`);

	test("is known where the part is read", () => {
		expect(part("need(r.p.i)\nneed(r.q.p.i - 1)\n_ = 100 / r.q.p.i")).toEqual([]);
		expect(part("need(r.p.i - 1)")).toEqual(["Parameter constraint cannot be verified: x"]);
		expect(part("const n = r.p.i\nneed(n)")).toEqual([]);
	});

	test("doesn't prove itself after a change", () => {
		const P_UNPROVEN = "Constraint cannot be verified: p";
		expect(part("r.p.dec()")).toEqual([P_UNPROVEN]);
		expect(part("dec(ref r.p)")).toEqual([P_UNPROVEN]);
		expect(part("r.p.i -= 1")).toEqual([P_UNPROVEN]);
	});

	test("is known of a list's, array's or string's length", () => {
		const lengths = (body: string) =>
			errors_of(`
mv struct R {
	mv List<int> xs: xs.length > 0
	mv int[] ys: ys.length > 2
	mv string s: s.length > 0
	func f = (ref self) { ${body} }
}`);
		expect(lengths("_ = self.xs.at(0) + self.ys.at(2) + 10 / self.xs.length")).toEqual([]);
		expect(lengths("_ = self.s.at(0)")).toEqual([]);
		expect(lengths("_ = self.xs.at(1)")).toEqual(["Parameter constraint cannot be verified: i"]);
		expect(lengths("_ = self.xs.pop()")).toEqual(["Constraint cannot be verified: xs"]);
		expect(lengths("self.xs.push(1)")).toEqual([]);
	});

	test("a float isn't rounded", () => {
		const source = (need: string) => `
struct P { var float f }
struct R { var P p: p.f > 0.5 }
func need = (float x: x ${need}) { Console.write("\\{x}") }
func f = (R r) { need(r.p.f) }`;
		expect(errors_of(source("> 0.5"))).toEqual([]);
		expect(errors_of(source(">= 1.0"))).toEqual(["Parameter constraint cannot be verified: x"]);
	});
});

describe("a value being made is looked into", () => {
	const types = `
struct Point {
	var int x
	var int y
}
struct Pin { var Point at: at.x >= 0 }
func bump = (ref int n, out int) {
	n = 0 - n
	return n
}
func f = (ref Pin p, int n) {`;
	const pin = (body: string): string[] => errors_of(`${types}\n${body}\n}`);
	const UNKNOWN = "Parameter constraint cannot be verified: at";

	test("as an argument", () => {
		expect(pin("const a = Pin(Point(3, -1))")).toEqual([]);
		expect(pin("if n >= 0 { const a = Pin(Point(n, 1)) }")).toEqual([]);
		expect(pin("const a = Pin(Point(y = -1, x = 3))")).toEqual([]);
		expect(pin("const a = Pin(Point(-3, 1))")).toEqual(["Parameter constraint not satisfied: at"]);
		expect(pin("const a = Pin(Point(n, 1))")).toEqual([UNKNOWN]);
	});

	test("as a new value for a field", () => {
		expect(pin("p.at = Point(3, -1)")).toEqual([]);
		expect(pin("if n >= 0 { p.at = Point(n, 1) }")).toEqual([]);
		expect(pin("p.at = Point(-3, 1)")).toEqual(["Constraint not satisfied: at"]);
		expect(pin("p.at = Point(n, 1)")).toEqual(["Constraint cannot be verified: at"]);
	});

	test("not where it runs code, or a written #init", () => {
		expect(pin("var m = 3\nconst a = Pin(Point(m, bump(ref m)))")).toEqual([UNKNOWN]);
		const written = `
struct Point {
	var int x
	func #init = (ref self, int x) { self.x = 0 - 5 }
}
struct Pin { var Point at: at.x >= 0 }
func f = () { const a = Pin(Point(3)) }`;
		expect(errors_of(written)).toEqual([UNKNOWN]);
	});

	test("a string's length and a float", () => {
		const label = (value: string): string[] =>
			errors_of(`
mv struct Name {
	mv string text
	var float size
}
mv struct Label { mv Name name: name.text.length > 0 && name.size > 0.5 }
func f = () { const a = Label(${value}) }`);
		expect(label(`Name("abc", 1.0)`)).toEqual([]);
		expect(label(`Name("", 1.0)`)).toHaveLength(1);
		expect(label(`Name("abc", 0.2)`)).toHaveLength(1);
	});

	test("what it was made of is known of its fields afterwards", () => {
		const need = (body: string): string[] =>
			errors_of(`
struct Range {
	var int lo
	var int hi: hi >= lo
}
func small = (int x: x <= 5) { Console.write("\\{x}") }
func f = (ref Range r, int n) {\n${body}\n}`);
		expect(need("r = Range(1, 5)\nsmall(r.hi)")).toEqual([]);
		expect(need("if n >= 1 && n <= 5 { r = Range(1, n)\nsmall(r.hi) }")).toEqual([]);
		// The argument read the old `lo`.
		expect(need("if r.lo > 5 { r = Range(5, r.lo)\nsmall(r.hi) }")).toEqual([
			"Parameter constraint cannot be verified: x",
		]);
	});
});

describe("a constraint between two fields can't be broken unseen", () => {
	test("two refs in one call can't rely on each other", () => {
		const source = `
struct Span {
	var int lo
	var int hi: hi >= lo
}
func set = (ref int a: a <= 5, ref int b: b >= 3) {
	a = 5
	b = 3
}
func f = () {
	var s = Span(1, 5)
	set(ref s.lo, ref s.hi)
}`;
		expect(errors_of(source).length).toBeGreaterThan(0);
	});

	test("a trait has to declare it for either field", () => {
		const with_trait = (trait: string): string[] =>
			errors_of(`
trait Low { ${trait} }
struct Span: Low {
	var int lo
	var int hi: hi >= lo
}
func f = (ref Low t) { t.lo = 100 }`);
		expect(with_trait("var int lo")).toEqual([
			"'Span' has the constraint 'hi >= lo', which trait 'Low' doesn't declare, so a write to 'lo' through the trait could break it --> declare the same constraint in the trait",
		]);
		expect(with_trait("var int lo\nvar int hi: hi >= lo")).toEqual([
			"Constraint cannot be verified: hi",
		]);
	});
});

describe("a constraint between two fields is a fact", () => {
	const types = `
struct Span {
	var int lo: lo >= 0
	var int hi: hi >= lo
	func grow = (ref self) { self.lo += 1 }
	func shrink = (ref self) { self.hi = self.hi - 1 }
	func step = (ref self) { if self.lo < self.hi { self.lo += 1 } }
	func close = (ref self) { self.lo = self.hi }
}
struct Holder { var Span s }
func natural = (int x: x >= 0) { Console.write("\\{x}") }`;
	const HI = "Constraint cannot be verified: hi";
	const own = ["Constraint cannot be verified: lo", HI, HI];
	/** The errors of `body`, without those of the two wrong methods. */
	const in_f = (params: string, body: string): string[] => {
		const all = errors_of(
			`${types}\nfunc f = (${params}, int[] xs, out int) {\n${body}\nreturn 0\n}`,
		);
		expect(all.slice(0, 3)).toEqual(own);
		return all.slice(3);
	};

	test("where the fields are read", () => {
		expect(in_f("Span s", "if s.hi < xs.length { return xs.at(s.lo) + xs.at(s.hi) }")).toEqual([]);
		expect(in_f("Holder h", "if h.s.hi < xs.length { return xs.at(h.s.lo) }")).toEqual([]);
		expect(in_f("Span s", "natural(s.hi - s.lo)")).toEqual([]);
		expect(in_f("Span s", "if s.lo < xs.length { return xs.at(s.hi) }")).toEqual([INDEX]);
	});

	test("not of a value that was replaced", () => {
		const body = "if s.hi < xs.length {\ns.hi = xs.length\nreturn xs.at(s.lo)\n}";
		expect(in_f("ref Span s", body)).toEqual([INDEX]);
	});

	// `grow` (both fields) and `shrink` are the errors that `in_f` expects.
	test("but a write can't use it to prove itself", () => {
		expect(in_f("ref Span s, int n", "if n >= 0 { s.lo = n }")).toEqual([HI]);
		expect(in_f("ref Span s, int n", "if n > s.hi { s.hi = n }")).toEqual([]);
	});

	test("nor can a call, or #init", () => {
		const cursor = (method: string): string[] =>
			errors_of(`
mv struct Cursor {
	mv List<int> xs
	var int pos: pos >= 0 && pos <= xs.length = 0
	${method}
}`);
		expect(cursor("func cut = (ref self) { self.xs.clear() }")).toEqual([
			"Constraint cannot be verified: pos",
		]);
		const init = `
struct Span {
	var int lo
	var int hi: hi >= lo
	func #init = (ref self, int n) {
		self.lo = n
		self.hi = 0
	}
}`;
		expect(errors_of(init)).toEqual(["Constraint cannot be verified: hi"]);
	});

	test("one that may wrap isn't", () => {
		const source = `
struct Span {
	var int lo
	var int hi: hi >= lo
}
func natural = (int x: x >= 0) { Console.write("\\{x}") }
func f = (Span s) { natural(s.hi - s.lo) }`;
		expect(errors_of(source)).toEqual(["Parameter constraint cannot be verified: x"]);
	});
});

test("a written #init's parameter isn't taken for the field it's named like", () => {
	expect(
		errors_of(`
mv struct H {
	mv List<int> xs
	func #init = (ref self, List<int> xs) { self.xs = List<int>() }
}
func f = (out int) {
	var ys = List<int>()
	ys.push(1)
	const h = H(ys)
	return h.xs.at(0)
}`),
	).toEqual(["Parameter constraint cannot be verified: i"]);
});
