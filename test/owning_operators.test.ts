import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

// A new value made from the variable it replaces (`a = a.plus(b)`): the old one
// is freed after the call has read it, and every value in between is freed once.

const { test: run } = output_batch("owning_operators");

describe("reassigning an owning value from itself", () => {
	run(
		"a method on itself",
		`import System

mv struct V {
	mv xs = List<int>()

	func #op_add = (self, V other, mv out V) => self.plus(other)

	func plus = (self, V other, mv out V) {
		var r = V()
		r.xs.push(self.sum() * 10 + other.sum() + 1)
		return mv r
	}
	func sum = (self, out int) {
		var t = 0
		for x of self.xs {
			t += x
		}
		return t
	}
}

func join = (V a, V b, mv out V) => a.plus(b)

pub func main = () {
	const one = V().plus(V())
	var a = one.plus(one)
	a = a.plus(a)
	Console.write_line("\\{a.sum()} \\{one.sum()}")
}
`,
		"owning_reassign_0",
		"133 1",
		{ raw: true },
	);

	run(
		"a method on another value",
		`import System

mv struct V {
	mv xs = List<int>()

	func #op_add = (self, V other, mv out V) => self.plus(other)

	func plus = (self, V other, mv out V) {
		var r = V()
		r.xs.push(self.sum() * 10 + other.sum() + 1)
		return mv r
	}
	func sum = (self, out int) {
		var t = 0
		for x of self.xs {
			t += x
		}
		return t
	}
}

func join = (V a, V b, mv out V) => a.plus(b)

pub func main = () {
	const one = V().plus(V())
	var a = one.plus(one)
	a = one.plus(a)
	Console.write_line("\\{a.sum()} \\{one.sum()}")
}
`,
		"owning_reassign_1",
		"23 1",
		{ raw: true },
	);

	run(
		"a chain",
		`import System

mv struct V {
	mv xs = List<int>()

	func #op_add = (self, V other, mv out V) => self.plus(other)

	func plus = (self, V other, mv out V) {
		var r = V()
		r.xs.push(self.sum() * 10 + other.sum() + 1)
		return mv r
	}
	func sum = (self, out int) {
		var t = 0
		for x of self.xs {
			t += x
		}
		return t
	}
}

func join = (V a, V b, mv out V) => a.plus(b)

pub func main = () {
	const one = V().plus(V())
	var a = one.plus(one)
	a = one.plus(one).plus(a)
	Console.write_line("\\{a.sum()} \\{one.sum()}")
}
`,
		"owning_reassign_2",
		"133 1",
		{ raw: true },
	);

	run(
		"a nested argument",
		`import System

mv struct V {
	mv xs = List<int>()

	func #op_add = (self, V other, mv out V) => self.plus(other)

	func plus = (self, V other, mv out V) {
		var r = V()
		r.xs.push(self.sum() * 10 + other.sum() + 1)
		return mv r
	}
	func sum = (self, out int) {
		var t = 0
		for x of self.xs {
			t += x
		}
		return t
	}
}

func join = (V a, V b, mv out V) => a.plus(b)

pub func main = () {
	const one = V().plus(V())
	var a = one.plus(one)
	a = one.plus(a.plus(one))
	Console.write_line("\\{a.sum()} \\{one.sum()}")
}
`,
		"owning_reassign_3",
		"133 1",
		{ raw: true },
	);

	run(
		"a function",
		`import System

mv struct V {
	mv xs = List<int>()

	func #op_add = (self, V other, mv out V) => self.plus(other)

	func plus = (self, V other, mv out V) {
		var r = V()
		r.xs.push(self.sum() * 10 + other.sum() + 1)
		return mv r
	}
	func sum = (self, out int) {
		var t = 0
		for x of self.xs {
			t += x
		}
		return t
	}
}

func join = (V a, V b, mv out V) => a.plus(b)

pub func main = () {
	const one = V().plus(V())
	var a = one.plus(one)
	a = join(a, one)
	a = join(one, a)
	Console.write_line("\\{a.sum()} \\{one.sum()}")
}
`,
		"owning_reassign_4",
		"133 1",
		{ raw: true },
	);

	run(
		"an operator",
		`import System

mv struct V {
	mv xs = List<int>()

	func #op_add = (self, V other, mv out V) => self.plus(other)

	func plus = (self, V other, mv out V) {
		var r = V()
		r.xs.push(self.sum() * 10 + other.sum() + 1)
		return mv r
	}
	func sum = (self, out int) {
		var t = 0
		for x of self.xs {
			t += x
		}
		return t
	}
}

func join = (V a, V b, mv out V) => a.plus(b)

pub func main = () {
	const one = V().plus(V())
	var a = one.plus(one)
	a = a + one
	a += one
	Console.write_line("\\{a.sum()} \\{one.sum()}")
}
`,
		"owning_reassign_5",
		"1222 1",
		{ raw: true },
	);

	run(
		"operators in parentheses",
		`import System

mv struct V {
	mv xs = List<int>()

	func #op_add = (self, V other, mv out V) => self.plus(other)

	func plus = (self, V other, mv out V) {
		var r = V()
		r.xs.push(self.sum() * 10 + other.sum() + 1)
		return mv r
	}
	func sum = (self, out int) {
		var t = 0
		for x of self.xs {
			t += x
		}
		return t
	}
}

func join = (V a, V b, mv out V) => a.plus(b)

pub func main = () {
	const one = V().plus(V())
	var a = one.plus(one)
	a = one + (a + one)
	Console.write("\\{(a + one).xs.length} ")
	Console.write_line("\\{a.sum()} \\{one.sum()}")
}
`,
		"owning_reassign_6",
		"1 133 1",
		{ raw: true },
	);
});

run(
	"BigInt operators",
	`import System

func factorial = (int n, mv out BigInt) {
	var r = BigInt(1)
	var i = 2
	while i <= n; i += 1 {
		r *= BigInt(i)
	}
	return mv r
}

pub func main = () {
	const a = BigInt(17)
	const b = BigInt(-5)
	Console.write_line("\\{a + b} \\{a - b} \\{a * b} \\{a / b} \\{a % b} \\{b % a}")
	Console.write_line("\\{a == b} \\{a != b} \\{a < b} \\{a >= b} \\{a == BigInt(17)}")
	Console.write_line("\\{factorial(30)} \\{factorial(30) / factorial(28)}")
	var c = a + b * a - BigInt(1)
	c += BigInt(100)
	c -= a
	c = c * c + c
	Console.write_line("\\{c} \\{a + a} \\{a - a} \\{a}")
	const zero = BigInt()
	Console.write_line("\\{zero == BigInt(0)} \\{zero + a} \\{a * zero} \\{zero - a} \\{zero / a} \\{zero < a}")
	if a + b == BigInt(12) && a * a > BigInt(288) {
		Console.write_line("ok")
	}
}
`,
	"bigint_operators",
	`12 22 -85 -3 2 -5
false true false true true
265252859812191058636308480000000 870
210 34 0 17
true 17 0 -17 0 true
ok`,
	{ raw: true },
);
