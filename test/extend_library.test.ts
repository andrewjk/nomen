import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// An `extend` of a library type adds methods to it, as outside code: it can use
// what the type makes public, but not write its `readonly` fields.

const errors = (source: string): string[] =>
	parse_program(`import System\n\n${source}\n\npub func main = () {\n}\n`, {
		allow_internal: false,
	}).errors.map((e) => e.message.split("\n")[0]);

const { test: run } = output_batch("extend_library");

run(
	"generic containers, for several element types",
	`import System

struct Point {
	var int x
}

extend struct List<T> {
	func second_or = (self, T other, out T) {
		if self.length > 1 {
			return self.at(1)
		}
		return other
	}
	func add_two = (ref self, mv T a, mv T b) {
		self.push(mv a)
		self.push(mv b)
	}
}

extend struct Map<TK, TV> {
	func has_none = (self, out bool) => self.length == 0
}

pub func main = () {
	var xs = List<int>()
	Console.write("\\{xs.second_or(7)} ")
	xs.add_two(4, 5)
	var names = List<string>()
	names.add_two("ann", "bob")
	var points = List<Point>()
	points.add_two(Point(1), Point(2))
	const m = Map<string, int>()
	Console.write_line("\\{xs.second_or(0)} \\{names.second_or("x")} \\{points.length} \\{m.has_none()}")
}
`,
	"extend_library_generic",
	"7 5 bob 2 true",
	{ raw: true },
);

run(
	"types that aren't generic, and built-in ones",
	`import System

extend struct StringBuilder {
	func line = (ref self, string s) {
		self.append(s)
		self.append(";")
	}
}

extend struct BigInt {
	func tagged = (self, out string) => "big \\{self.to_string()}"
}

extend struct string {
	func shout = (self, out string) => "\\{self}!"
}

extend struct int {
	func doubled = (self, out int) => self * 2
}

pub func main = () {
	var sb = StringBuilder()
	sb.line("a")
	sb.line("b")
	const n = 21
	Console.write_line("\\{sb.to_string()} \\{BigInt(7).tagged()} \\{"hey".shout()} \\{n.doubled()}")
}
`,
	"extend_library_plain",
	"a;b; big 7 hey! 42",
	{ raw: true },
);

run(
	"an overload of the library's own method, with and without parameters",
	`import System

extend struct Queue<T> {
	func push = (ref self, mv T a, mv T b) {
		self.push(mv a)
		self.push(mv b)
	}
	func clear = (ref self, int keep) {
		while self.length > keep {
			self.pop()
		}
	}
}

pub func main = () {
	var q = Queue<int>()
	q.push(1)
	q.push(2, 3)
	Console.write("\\{q.length} ")
	q.clear(1)
	Console.write("\\{q.length} ")
	q.clear()
	Console.write_line("\\{q.length}")
}
`,
	"extend_library_overload",
	"3 1 0",
	{ raw: true },
);

describe("traits", () => {
	run(
		"a library type used through a trait an extend gives it",
		`import System

trait Shown {
	func shown = (self, out string)
}

extend struct List<T> : Shown {
	func shown = (self, out string) => "list of \\{self.length}"
}

extend struct BigInt : Shown {
	func shown = (self, out string) => "big \\{self.to_string()}"
}

func show = (Shown s, out string) => s.shown()

pub func main = () {
	var xs = List<int>()
	xs.push(4)
	const b = BigInt(7)
	Console.write_line("\\{show(xs)} \\{show(b)}")
}
`,
		"extend_library_trait",
		"list of 1 big 7",
		// The trait goes in the library type's table, so the library is built with it.
		{ raw: true, alone: true },
	);
});

describe("an extension of a library type is outside code", () => {
	const in_list = (body: string) =>
		errors(`extend struct List<T> {\n\t${body}\n}\nfunc f = (List<int> xs) {\n}`);

	test("readonly and internal fields", () => {
		expect(in_list("func poke = (ref self) { self.length = 100 }")).toEqual([
			"Cannot assign to readonly field 'length' from outside List",
		]);
		expect(in_list("func cap = (self, out int) => self.items.cap")).toEqual([
			"Can't access internal field: items",
		]);
		expect(errors("extend struct BigInt {\n\tfunc poke = (ref self) { self.len = 9 }\n}")).toEqual([
			"Cannot assign to readonly field 'len' from outside BigInt",
		]);
	});

	test("its indexes are checked", () => {
		expect(in_list("func third = (self, out T) => self.at(2)")).toEqual([
			"Parameter constraint cannot be verified: i",
		]);
	});

	test("it can't add an #init", () => {
		expect(in_list("func #init = (ref self, int n) { }").join()).toContain(
			"another package can't add it",
		);
	});

	test("a program's own struct can still do both", () => {
		expect(
			errors(`struct R {
	readonly int n = 0
}
extend struct R {
	func poke = (ref self, out: self.n = 100) { self.n = 100 }
}`),
		).toEqual([]);
	});
});

test("type parameters are named as the type declares them", () => {
	const wrong = (name: string, right: string) =>
		`'${name}' declares its type parameters differently --> write 'extend struct ${right}'`;
	expect(errors("extend struct Map<K, V> {\n}")).toEqual([wrong("Map", "Map<TK, TV>")]);
	expect(errors("extend struct BigInt<T> {\n}")).toEqual([wrong("BigInt", "BigInt")]);
	expect(errors("extend struct List {\n\tfunc f = (self, T t) { }\n}")).toEqual([]);
});

test("an extension is only checked for the instances that call it", () => {
	// The library makes a `List<BigInt>`, whose elements can't be returned like this.
	expect(
		errors(`extend struct List<T> {
	func pick = (self, T other, out T) => other
}
func f = (List<int> xs, List<BigInt> bs, out int) => xs.pick(3) + bs.length`),
	).toEqual([]);
});
