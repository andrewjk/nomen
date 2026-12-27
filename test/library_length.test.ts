import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// An index is checked against a container's `length` or `count`, so only the
// container may write it.

const errors = (source: string): string[] =>
	parse_program(`import System\n\n${source}\n\npub func main = () {\n}\n`).errors.map(
		(e) => e.message.split("\n")[0],
	);
const readonly = (field: string, struct: string) =>
	`Cannot assign to readonly field '${field}' from outside ${struct}`;

describe("a library container's length can't be set from outside", () => {
	test.each([
		["length", "List", "List<int>"],
		["length", "Map", "Map<int, int>"],
		["length", "SortedMap", "SortedMap<int, int>"],
		["length", "Set", "Set<int>"],
		["length", "Queue", "Queue<int>"],
		["length", "PriorityQueue", "PriorityQueue<int, int>"],
		["length", "StableList", "StableList<int>"],
		["count", "LinkedList", "LinkedList<int>"],
		["count", "Tree", "Tree<int>"],
		["count", "Arena", "Arena<int>"],
		["free_count", "Arena", "Arena<int>"],
		["node_count", "Graph", "Graph<int>"],
		["len", "BigInt", "BigInt"],
	])("%s of %s", (field, name, type) => {
		expect(errors(`func f = (ref ${type} xs) { xs.${field} = 100 }`)).toEqual([
			readonly(field, name),
		]);
	});

	test.each([
		"xs.length += 1",
		"xs.length = xs.length - 1",
		"var old = mv xs.length swap 100",
		"var old = 0\n\told = mv xs.length swap 100",
		"take(mv xs.length swap 100)",
	])("%s", (write) => {
		const source = `func take = (int n) {\n}\nfunc f = (ref List<int> xs) {\n\t${write}\n}`;
		expect(errors(source)).toContain(readonly("length", "List"));
	});

	test("through a field, a `ref` argument or reflection", () => {
		expect(
			errors(`mv struct P {
	mv xs = List<int>()
	func f = (ref self) { self.xs.length = 100 }
}`),
		).toEqual([readonly("length", "List")]);
		expect(
			errors(`func grow = (ref int n: n >= 0) { n = 100 }
func f = (ref List<int> xs) { grow(ref xs.length) }`),
		).toEqual(["Cannot pass readonly field 'length' to ref parameter 'n' from outside List"]);
		expect(
			errors(`func put<T> = (ref T target, int n) {
	#for field of META.info(T).fields {
		if field.type.name == "int" { field.set(target, n) }
	}
}
func f = (ref LinkedList<int> l) { put(ref l, 100) }`).join("\n"),
		).toContain("Cannot assign to readonly field 'count'");
	});
});

test("changing a container through its methods needs no declaration", () => {
	expect(
		errors(`mv struct P {
	mv xs = List<int>()
	func add = (ref self, int v) { self.xs.push(v) }
}
func fill = (ref List<int> xs, ref Map<int, int> m, ref Set<int> s) {
	xs.push(xs.length)
	xs.clear()
	m.set(1, 2)
	m.remove(1)
	s.add(1)
	s.remove(1)
}
func push = (ref List<int> xs, out: xs.length += 1) { xs.push(1) }`),
	).toEqual([]);
});

test("a call that declares nothing may have changed the length", () => {
	expect(
		errors(`func empty = (ref List<int> xs) { xs.clear() }
func f = (ref List<int> xs, int i, out int) {
	if i >= 0 && i < xs.length {
		empty(ref xs)
		return xs.at(i)
	}
	return 0
}`),
	).toEqual(["Parameter constraint cannot be verified: i"]);
});

describe("swap and readonly", () => {
	const swaps = (field: string, declared = "") => `struct R {
	${field}
	func next = (ref self, out int${declared}) {
		var old = mv self.n swap 100
		return old
	}
}`;

	test("in the field's own struct", () => {
		expect(errors(swaps("readonly int n = 0", ": self.n = 100"))).toEqual([]);
		expect(errors(swaps("var int n = 0"))).toEqual([]);
		expect(errors(swaps("const int n = 0"))).toContain("Cannot assign to const field: n");
		// A swap changes the field, whatever is declared.
		expect(errors(swaps("readonly int n = 0")).join()).toContain("without declaring it");
		expect(errors(swaps("readonly int n = 0", ": self.n += 0")).join()).toContain("not met");
	});

	test("from outside", () => {
		expect(
			errors(`struct R {
	readonly int n = 0
}
func f = (ref R r) {
	var old = mv r.n swap 100
}`),
		).toEqual([readonly("n", "R")]);
	});
});

output_batch("library_length").test(
	"a generic struct writes its own readonly field on another instance",
	`import System

mv struct Bag<T> {
	readonly int n = 0
	mv xs = List<T>()
	func add = (ref self, mv T t, out: self.n += 1) {
		self.xs.push(mv t)
		self.n += 1
	}
	func dup = (self, mv out Bag<T>) {
		var dst = Bag<T>()
		dst.xs = self.xs.copy()
		dst.n = self.n
		return mv dst
	}
}
pub func main = () {
	var b = Bag<int>()
	b.add(3)
	b.add(4)
	const c = b.dup()
	b.add(5)
	Console.write_line("\\{b.n} \\{c.n} \\{c.xs.length}")
}
`,
	"library_length",
	"3 2 2",
	{ raw: true },
);
