import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

const batch = output_batch("type_bounds");

const types = `
trait Speaker {
	func speak = (self, out string)
	func twice = (self, out string) {
		return self.speak() + self.speak()
	}
}

struct Dog: Speaker, Stringable, Equatable {
	var int age

	func speak = (self, out string) {
		return "woof\\{self.age}"
	}
}

struct Rock {
	var int kg
}
`;

/** `line: message` for each error in `body` after `types`, lines counted in `body`. */
function errors(body: string): string[] {
	const start = `import System${types}`;
	const offset = start.split("\n").length - 1;
	const { errors } = parse_program(start + body, { allow_internal: false });
	return errors.map((e) => `${e.line - offset}: ${e.message}`);
}

const MAIN = `
pub func main = () {
	Console.write_line("\\{f(1, 2)} \\{f("a", "a")}")
}
`;

describe("trait bounds on functions", () => {
	batch.test(
		"a body uses what its bounds provide",
		`import System
${types}
func same<T: Equatable> = (T a, T b, out bool) {
	return a == b
}

func unlike<T: Equatable> = (T a, T b) => a != b

func talk<T: Speaker + Stringable, U: Hashable> = (T a, U u, out string) {
	return "\\{a} \\{a.speak()} \\{a.twice()} \\{u.hash()}"
}

func count<T: Equatable> = (List<T> xs, T wanted, out int) {
	var n = 0
	for x of xs {
		if same(x, wanted) {
			n += 1
		}
	}
	return n
}

func distinct<T: Hashable + Equatable> = (List<T> xs, out int) {
	var seen = Set<T>()
	for x of xs {
		seen.add(x)
	}
	return seen.length
}

pub func main = () {
	Console.write_line("\\{same(1, 2)} \\{same("a", "a")} \\{same(Dog(1), Dog(1))} \\{unlike('a', 'b')}")
	Console.write_line(talk(Dog(3), 7))
	var ns = List<int>()
	ns.push(4)
	ns.push(5)
	ns.push(4)
	Console.write_line("\\{count(ns, 4)} \\{distinct(ns)}")
}
`,
		"type_bounds_body",
		"false true true true\nDog(age=3) woof3 woof3woof3 7\n2 2\n",
		{ raw: true },
	);

	batch.test(
		"methods, recursion, construction and lambdas",
		`import System

struct Printer {
	var int width

	func show<T: Stringable> = (self, T a, out string) {
		return "\\{self.width}:\\{a}"
	}
}

struct Pair<V> {
	var V v

	func same<T: Equatable> = (self, T a, T b, out bool) {
		return a == b
	}
}

func repeat<T: Stringable> = (T a, int n, out string) {
	if n <= 0 {
		return ""
	}
	return a.to_string() + repeat(a, n - 1)
}

func blank<T: Stringable> = (T a, out string) {
	const zero = T()
	return zero.to_string() + a.to_string()
}

func kept<T: Stringable> = (T a, func (T, out bool) keep, out string) {
	if keep(a) {
		return a.to_string()
	}
	return "dropped"
}

pub func main = () {
	Console.write_line(Printer(4).show(true) + " " + Printer(5).show("x"))
	Console.write_line("\\{Pair<int>(1).same("a", "b")} \\{Pair<bool>(true).same(2, 2)}")
	Console.write_line(repeat(12, 3) + " " + blank(7))
	Console.write_line(kept(1, (x) => x > 0) + " " + kept(-1, (x) => x > 0))
}
`,
		"type_bounds_methods",
		"4:true 5:x\nfalse true\n121212 07\n1 dropped\n",
		{ raw: true },
	);

	batch.test(
		"Comparable is met by anything with an order",
		`import System

struct Version {
	var int major

	func #op_cmp = (self, Version other, out int) {
		return self.major - other.major
	}
}

struct Grade: Comparable {
	var int points

	func #op_cmp = (self, Grade other, out int) {
		return other.points - self.points
	}
}

func larger<T: Comparable> = (T a, T b, out T) {
	if a > b {
		return a
	}
	return b
}

func in_order<T: Comparable> = (List<T> xs, out bool) {
	var i = 1
	while i < xs.length; i += 1 {
		if xs.at(i) < xs.at(i - 1) {
			return false
		}
	}
	return true
}

func sorted_first<T: Comparable + Stringable> = (ref List<T> xs, out string) {
	xs.sort()
	if xs.length > 0 {
		return xs.at(0).to_string()
	}
	return "empty"
}

pub func main = () {
	Console.write_line("\\{larger(1, 2)} \\{larger(2.5, 1.5)} \\{larger('a', 'b')}")
	Console.write_line("\\{larger(Version(3), Version(2)).major} \\{larger(Grade(3), Grade(2)).points}")
	var names = List<string>()
	names.push("pear")
	names.push("fig")
	Console.write_line("\\{in_order(names)} \\{sorted_first(ref names)} \\{in_order(names)}")
}
`,
		"type_bounds_comparable",
		"2 2.5 b\n3 2\nfalse fig true\n",
		{ raw: true },
	);

	test("Comparable needs an order", () => {
		const f = `
func f<T: Comparable> = (T a, T b, out bool) {
	return a < b
}
struct Claimed: Comparable {
	var int n
}
pub func main = () {
	const a = f(Rock(1), Rock(2))
	const b = f(true, false)
}
`;
		const why = "use a number, char, string or a struct that declares '#op_cmp'";
		expect(errors(f)).toEqual([
			"5: Type 'Claimed' does not conform to trait 'Comparable': missing required method '#op_cmp'",
			`9: f compares 'Rock' with '<', which 'Rock' doesn't define — ${why}`,
			`10: f compares 'bool' with '<', which 'bool' doesn't define — ${why}`,
		]);
	});

	test("a type argument that doesn't conform is an error at the call", () => {
		const f = `
func f<T: Equatable> = (T a, T b, out bool) {
	return a == b
}
struct Show {
	var int n
	func it<T: Stringable> = (self, T a, out string) {
		return a.to_string()
	}
}
pub func main = () {
	const a = f(Rock(1), Rock(2))
	const b = f(1.0, 2.0)
	const c = Show(1).it(Rock(1))
}
`;
		expect(errors(f)).toEqual([
			"12: Type argument 'Rock' does not conform to bound 'Equatable' for type parameter 'T' of f",
			"13: Type argument 'float' does not conform to bound 'Equatable' for type parameter 'T' of f",
			"14: Type argument 'Rock' does not conform to bound 'Stringable' for type parameter 'T' of it",
		]);
	});

	test.each([
		["a < b", "No operator < defined for type T ('T' is only known to be Equatable)"],
		["a.hash() == 1", "Function not found: T.hash ('T' is only known to be Equatable)"],
		['"\\{a}" == ""', "Function not found: T.to_string ('T' is only known to be Equatable)"],
		["oops", "Unknown value: oops"],
	])("a body can't use more than its bounds: %s", (body, message) => {
		const f = `
func f<T: Equatable> = (T a, T b, out bool) {
	return ${body}
}
`;
		// Once, whether nothing calls it or two instantiations do.
		expect(errors(`${f}pub func main = () {}\n`)).toEqual([`3: ${message}`]);
		expect(errors(f + MAIN)).toEqual([`3: ${message}`]);
	});

	test("an unbounded parameter beside a bounded one provides nothing", () => {
		const f = `
func f<T: Equatable, U> = (T a, U b, out bool) {
	return b == b
}
pub func main = () {}
`;
		expect(errors(f)).toEqual(["3: No operator == defined for type U ('U' has no bound)"]);
	});

	test("a bounded body can't pass its parameter where more is required", () => {
		const f = `
func code<U: Hashable> = (U a, out uint) {
	return a.hash()
}
func f<T: Equatable> = (T a, T b, out bool) {
	return code(a) == code(b)
}
`;
		expect(errors(f + MAIN)[0]).toBe(
			"6: Type argument 'T' does not conform to bound 'Hashable' for type parameter 'U' of code ('T' is only known to be Equatable)",
		);
	});

	test("a method's body is checked against its bounds without a call", () => {
		const f = `
struct Show {
	var int n
	func it<T: Stringable> = (self, T a, out bool) {
		return a == a
	}
}
pub func main = () {}
`;
		expect(errors(f)).toEqual([
			"5: No operator == defined for type T ('T' is only known to be Stringable)",
		]);
	});

	test.each([
		["Nope", "Unknown trait bound: Nope"],
		["ChannelElement", "Can't access internal type: ChannelElement"],
		["Iterable", "'Iterable' takes type arguments, so it can't bound a function's type parameter"],
	])("a bound must be a trait that can be one: %s", (bound, message) => {
		const f = `
func f<T: ${bound}> = (T a, T b, out bool) {
	return true
}
`;
		expect(errors(f + MAIN)).toEqual([`2: ${message}`]);
	});

	test("a pub generic that orders an unbounded type is told to declare it", () => {
		const warnings = (body: string) =>
			(parse_program(`import System${body}`).warnings ?? []).filter(
				(w) => w.code === "generic_needs_bound",
			);
		const input = (visibility: string, params: string, compare: string) => `
${visibility}func pick<${params}> = (T a, T b, U c, U d, out bool) {
	return ${compare}
}
pub func main = () {
	Console.write("\\{pick(1, 2, 3, 4)}")
}
`;
		const found = warnings(input("pub ", "T, U", "c < d"));
		expect(found.map((w) => w.message)).toEqual([
			"'pick' orders 'U' values, but its signature doesn't say so — declare 'U: Comparable'",
		]);
		const fix = found[0].quick_fix!;
		const source = `import System${input("pub ", "T, U", "c < d")}`;
		const at = source.indexOf("U>") + 1;
		expect([fix.insert_offset, fix.insert_text]).toEqual([at, ": Comparable"]);

		const method = `
pub struct Kit {
	pub var int n
	pub func less<T> = (self, T a, T b, out bool) {
		return a < b
	}
}
pub func main = () {}
`;
		expect(warnings(method).map((w) => w.message)).toEqual([
			"'less' orders 'T' values, but its signature doesn't say so — declare 'T: Comparable'",
		]);

		expect(warnings(input("pub ", "T, U: Comparable", "c < d"))).toEqual([]);
		expect(warnings(input("", "T, U", "c < d"))).toEqual([]);
		expect(warnings(input("pub ", "T, U", "c == d"))).toEqual([]);
	});

	test("a trait declared in a function body bounds a function there", () => {
		const input = `import System
pub func main = () {
	trait Sized {
		func size = (self, out int)
	}
	struct Crate: Sized {
		var int n
		func size = (self, out int) {
			return self.n
		}
	}
	func f<T: Sized> = (T a, out int) {
		return a.size()
	}
	Console.write("\\{f(Crate(1))}")
}
`;
		expect(parse_program(input).errors).toEqual([]);
	});

	test("nothing made for the check stays in the program", () => {
		const input = `import System
func f<T: Hashable + Equatable> = (T a, out int) {
	var xs = List<T>()
	xs.push(a)
	var seen = Set<T>()
	seen.add(a)
	return xs.length + seen.length
}
pub func main = () {
	Console.write("\\{f("a")}")
}
`;
		const { root, errors } = parse_program(input);
		expect(errors).toEqual([]);
		const names = root.statements.map((s) => (s as { name?: string }).name ?? "");
		expect(names.filter((n) => n.includes("__bound"))).toEqual([]);
	});
});
