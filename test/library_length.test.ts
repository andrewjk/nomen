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
