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
