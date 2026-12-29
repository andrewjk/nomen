import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("tuple_lists");

describe("tuples holding a string, in lists and maps", () => {
	// `[s.copy(), 7]` passed only the string's pointer on aarch64: every element
	// after it was read from the wrong place.
	batch.test(
		"an element after a copied string keeps its value",
		`
import System

mv struct Bag {
	mv string name
	mv xs = List<int>()
}

struct Extent {
	var int w
	var int h

	func doubled = (self, out Extent) {
		return Extent(self.w * 2, self.h * 2)
	}
}

func show = (List<[string, int]> ps) {
	for p of ps {
		Console.write_line("\\{p._0}=\\{p._1}")
	}
}

pub func main = () {
	const s = "abc"
	const plain = [s.copy(), 7]
	Console.write_line("\\{plain._0} \\{plain._1}")

	var ps = List<[string, int]>()
	ps.push(["a".copy(), 1])
	const t = [s.copy(), 2]
	ps.push(mv t)
	show(ps)
	if ps.length > 1 {
		ref p = ps.at(1)
		Console.write_line("\\{p._0} \\{p._1} \\{ps.at(0)._0} \\{ps.at(0)._1}")
	}

	var qs = List<[int, string]>()
	qs.push([3, s.copy()])
	var both = List<[string, string]>()
	both.push(["x".copy(), s.copy()])
	if qs.length > 0 && both.length > 0 {
		Console.write_line("\\{qs.at(0)._0} \\{qs.at(0)._1} \\{both.at(0)._0} \\{both.at(0)._1}")
	}

	var bag = Bag("bag".copy())
	bag.xs.push(5)
	const held = [1, bag.copy(), bag.xs.copy(), Extent(1, 2).doubled(), s.copy()]
	Console.write_line("\\{held._0} \\{held._1.name} \\{held._2.length} \\{held._3.h} \\{held._4}")

	var m = Map<string, [string, int]>()
	m.set("k", [s.copy(), 9])
	Console.write_line("\\{m.length} \\{bag.name}")
}
`,
		"tuple_lists_elements",
		"abc 7\na=1\nabc=2\nabc 2 a 1\n3 abc x abc\n1 bag 1 4 abc\n1 bag\n",
		{ raw: true },
	);

	// The generated `copy` freed the source's string on aarch64, and leaked its own.
	batch.test(
		"a copied tuple can be destructured",
		`
import System

func pick = (Map<int, [string, int]> m, out string) {
	const [name, n] = m.get_or_panic(1).copy()
	return "\\{name}\\{n}"
}

pub func main = () {
	var ps = List<[string, int]>()
	ps.push(["a".copy(), 1])
	ps.push(["b".copy(), 2])
	var i = 0
	while i < ps.length; i += 1 {
		var [name, n] = ps.at(i).copy()
		name = "<\\{name}>"
		ref p = ps.at(i)
		Console.write_line("\\{name}\\{n} \\{p._0}\\{p._1}")
	}

	const arr = [["q".copy(), 3]]
	const [q, r] = arr.at(0).copy()
	const t = [true, "t".copy(), "u".copy()]
	const [flag, first, second] = t.copy()
	Console.write_line("\\{q}\\{r} \\{arr.at(0)._0} \\{flag}\\{first}\\{second} \\{t._2}")

	const nested = [["in".copy(), 4], "out".copy()]
	const again = nested.copy()
	Console.write_line("\\{again._0._0}\\{again._0._1} \\{again._1} \\{nested._0._0}")

	var numbers = List<[int, int]>()
	numbers.push([4, 5])
	if numbers.length > 0 {
		const [x, y] = numbers.at(0)
		Console.write_line("\\{x}\\{y}")
	}

	var m = Map<int, [string, int]>()
	m.set(1, ["m".copy(), 6])
	Console.write_line(pick(m))
}
`,
		"tuple_lists_copy",
		"<a>1 a1\n<b>2 b2\nq3 q truetu u\nin4 out in\n45\nm6\n",
		{ raw: true },
	);

	test("destructuring an element in place is rejected", () => {
		for (const read of ["ps.at(0)", "m.get_or_panic(1)"]) {
			const parsed = parse_with_imports(`
	var ps = List<[string, int]>()
	ps.push(["a".copy(), 1])
	var m = Map<int, [string, int]>()
	m.set(1, ["b".copy(), 2])
	if ps.length > 0 {
		const [a, n] = ${read}
		Console.write_line("\\{a}\\{n} \\{m.length}")
	}
`);
			expect(parsed.errors.map((e) => e.code)).toEqual(["cannot_destructure_out"]);
		}
	});
});
