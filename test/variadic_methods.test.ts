import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("variadic_methods");

describe("variadic arguments", () => {
	batch.test(
		"a method takes pairs, numbers or strings, after other arguments",
		`import System

mv struct A {
	mv s = ""
	var int total = 0
	pub func with = (self, string t, out A) {
		var a = A()
		a.s = self.s + t
		return a
	}
	pub func show = (self, string label, ...[string, string] pairs) {
		for i of 0..pairs.length {
			var [mv n, mv v] = pairs.at(i)
			Console.write("\\{self.s}\\{label}\\{n}\\{v} ")
		}
	}
	pub func extend = (self, ...[string, string] pairs, out A) {
		var a = A()
		a.s = self.s + "+\\{pairs.length}"
		return a
	}
	pub func add_all = (ref self, ...int xs) {
		for x of xs {
			self.total += x
		}
	}
	pub func join = (self, string by, ...string xs, mv out string) {
		var all = self.s.copy()
		for x of xs {
			all = all + by + x
		}
		return all
	}
}
func free_one = (string label, int n, ...int xs, out int) {
	Console.write("\\{label}\\{n} ")
	return xs.length
}
pub func main = () {
	var a = A()
	a.with("k").show("-", ["a", "b"])
	a.show(":", ["c \\{a.total}", "d"], ["e", "f"])
	a.show("none")
	a.add_all(1, 2, 3)
	a.add_all()
	Console.write("\\{a.total} ")
	const b = a.with("q").extend(["x", "y"], ["z", "\\{a.total}"])
	Console.write("\\{b.s} \\{b.join(",", "one", "two \\{a.total}")} ")
	Console.write("\\{a.extend().s} ")
	Console.write_line("\\{free_one("lab\\{a.total}", 7, 1, 2, 3)}")
}
`,
		"variadic_methods",
		`k-ab :c 0d :ef 6 q+2 q+2,one,two 6 +0 lab67 3
`,
		{ raw: true, js: true },
	);

	batch.test(
		"inside a method, on a generic struct, a ref parameter and a list element",
		`import System

mv struct Bag {
	var int total = 0
	mv tag = "t"
	pub func add_all = (ref self, string note, ...int xs) {
		for x of xs {
			self.total += x
		}
		self.tag = self.tag + note
	}
	pub func twice = (ref self, int a, int b) {
		self.add_all("!", a, b)
		self.add_all("?", a)
	}
	pub func show = (self, ...string xs, mv out string) {
		var all = "\\{self.tag}\\{self.total}"
		for x of xs {
			all = all + "." + x
		}
		return all
	}
}
mv struct Holder<T> {
	mv items = List<T>()
	pub func put = (ref self, ...T xs) {
		for x of xs {
			self.items.push(x)
		}
	}
	pub func count = (self, view string v, ...int xs, out int) => self.items.length + v.length + xs.length
}
struct Pt {
	var int x = 0
	pub func sum = (self, Pt other, bool neg, ...int xs, out int) {
		var n = self.x + other.x
		for x of xs {
			n += x
		}
		if neg {
			return 0 - n
		}
		return n
	}
	pub func grow = (ref self, ...int xs) {
		self.x += xs.length
	}
}
func via = (ref Pt p, Pt q, out int) {
	p.grow(1, 2, 3)
	return p.sum(q, false, 1)
}
pub func main = () {
	var b = Bag()
	b.twice(2, 5)
	b.add_all("k", 1)
	Console.write_line(b.show("a", "b\\{b.total}"))
	var h = Holder<int>()
	h.put(4, 5, 6)
	Console.write_line("\\{h.items.length} \\{h.count("abc", 1, 2)}")
	var p = Pt()
	p.x = 10
	var q = Pt()
	q.x = 5
	var ps = List<Pt>()
	ps.push(p)
	Console.write_line("\\{p.sum(q, true, 1, 2)} \\{via(ref p, q)} \\{p.x} \\{ps.at(0).sum(q, false)}")
}
`,
		"variadic_method_receivers",
		`t!?k10.a.b10
3 8
-18 19 13 15
`,
		{ raw: true, js: true },
	);

	batch.test(
		"a pair whose first value is built in place keeps its second",
		`import System

pub func main = () {
	const n = 3
	const m = Map(["k\\{n}", "v"], ["w", "x\\{n}"])
	Console.write_line("\\{m.get_or("k3", "?")} \\{m.get_or("w", "?")}")
}
`,
		"variadic_built_pairs",
		`v x3
`,
		{ raw: true, js: true },
	);

	batch.test(
		"strings built in the arguments are made in order and freed",
		`import System

func say = (ref int turn, string text, mv out string) {
	turn += 1
	return "\\{turn}\\{text}"
}

func pairs = (...[string, string] items) {
	for i of 0..items.length {
		var [mv name, mv value] = items.at(i)
		Console.write("\\{name}=\\{value} ")
	}
}

func texts = (...string items) {
	for item of items {
		Console.write("\\{item} ")
	}
}

pub func main = () {
	var turn = 0
	for _ of 0..2 {
		pairs(["a", say(ref turn, "x")], [say(ref turn, "y"), "b" + "\\{turn}"])
		texts("c", say(ref turn, "z"), "d".to_uppercase())
	}
	const string? none = null
	texts(none ?? "e")
	const one = Map(["k", "v"])
	const counts = Map(["k\\{turn}", 1])
	const sorted = SortedMap([2, "\\{turn}"])
	Console.write_line("\\{one.get_or("k", "?")} \\{counts.get_or("k6", 0)} \\{sorted.get_or(2, "?")}")
}
`,
		"variadic_strings",
		"a=1x 2y=b2 c 3z D a=4x 5y=b5 c 6z D e v 1 6\n",
		{ raw: true, js: true },
	);
});
