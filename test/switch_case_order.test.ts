import { output_batch } from "./output_batch.ts";

const batch = output_batch("switch_case_order");

const options = { raw: true, js: true };

// Cases are tested in order: a later case's calls run only once the earlier
// ones have failed, even when their arguments are built in temporaries
// (check_switch_node's nest_cases_with_temps).
batch.test(
	"a case's calls wait for the cases before it",
	`import System

func bump = (ref int x, out int) {
	x += 1
	return x
}
func id = (int n, out int) {
	return n
}
func say = (int n, out int) {
	Console.write("<\\{n}>")
	return n
}
func word = (int n, out string) {
	return "w" + n.to_string()
}
func same = (string a, string b, out bool) {
	return a == b
}
func f = (int start, out int) {
	var u = start
	switch {
		case u == 2 { return 100 + u }
		case u == 1 { return 200 + u }
		case id(bump(ref u)) == 6 { return 300 + u }
		case id(bump(ref u)) == 5 { return 400 + u }
	}
	return u
}
func g = (int start, out int) {
	var u = start
	const r = switch {
		case u == 1 -> 10
		case id(bump(ref u)) == 3 -> 20
		case id(bump(ref u)) == 5 -> 30
		case _ -> 40
	}
	return r * 100 + u
}
func h = (int n, out string) {
	const s = switch {
		case same(word(n), "w1") -> "one"
		case same(word(say(n)), "w2") -> "two" + word(n)
		case same(word(say(n + 1)), "w4") -> word(n)
		case _ -> "none"
	}
	return s + "."
}
func k = (int n, out string) {
	return switch {
		case n == 0 -> "zero"
		case same(word(say(n)), "w2") -> "two" + word(n)
		case _ -> "none"
	}
}
func m = (int n, out int) {
	const int x
	switch {
		case n == 0 { x = 1 }
		case same(word(say(n)), "w2") { x = 2 }
		case _ { x = 3 }
	}
	return x
}
func loops = (out int) {
	var total = 0
	var i = 0
	while i < 10 {
		i += 1
		switch {
			case i == 2 { continue }
			case same(word(id(i)), "w5") { break }
			case id(bump(ref total)) > 100 { total = 0 }
		}
	}
	return total * 100 + i
}
func arg = (int n, out int) {
	return id((switch { case n == 1 -> 5 case id(say(n)) == 2 -> 6 case _ -> 7 })) + 1
}
func early = (int n, out int) {
	switch {
		case n == 1 { return 5 }
		case id(say(n)) == 2 { return 6 }
		case _ { return 7 }
	}
}

pub func main = () {
	Console.write("\\{f(1)} \\{f(2)} \\{f(5)} \\{f(3)} \\{f(9)}\\n")
	Console.write("\\{g(1)} \\{g(2)} \\{g(3)} \\{g(9)}\\n")
	Console.write("\\{h(1)} \\{h(2)} \\{h(3)} \\{h(4)}\\n")
	Console.write("\\{k(0)} \\{k(2)} \\{k(3)}\\n")
	Console.write("\\{m(0)} \\{m(2)} \\{m(3)}\\n")
	Console.write("\\{loops()}\\n")
	Console.write("\\{arg(1)} \\{arg(2)} \\{arg(3)}\\n")
	Console.write("\\{early(1)} \\{early(2)} \\{early(3)}\\n")
}
`,
	"switch_case_order",
	`201 102 306 405 11
1001 2003 3005 4011
<2><3><4><4><5>one. twow2. w3. none.
<2><3>zero twow2 none
<2><3>1 2 3
305
<2><3>6 7 8
<2><3>5 6 7
`,
	options,
);

// aarch64 kept a variable in a register across a call it didn't know of: the
// free of a string at the end of an `else`, or a `ref` argument inside a
// temporary.
batch.test(
	"variables across block-end frees and ref arguments",
	`import System

func bump = (ref int x, out int) {
	x += 1
	return x
}
func id = (int n, out int) {
	return n
}
func word = (int n, out string) {
	return "w" + n.to_string()
}
func m = (int n, out int) {
	const int x
	if n == 0 {
		x = 1
	} else {
		const s = word(n)
		if s == "w2" { x = 2 } else { x = 3 }
	}
	return x
}
func m2 = (int n, out int) {
	const int x
	if n == 0 { x = 1 }
	else {
		if n == 2 { x = 2 } else { x = 3 }
		Console.write("")
	}
	return x
}
func f0 = (int start, out int) {
	var u = start
	const a = bump(ref u)
	return a * 100 + u
}
func f1 = (int start, out int) {
	var u = start
	if u == 1 { return 5 }
	if id(bump(ref u)) == 6 { return 300 + u }
	return u
}
func f2 = (int start, out int) {
	var u = start
	if u == 1 { return 5 }
	const a = bump(ref u)
	return a * 100 + u
}
func f3 = (int start, out int) {
	var u = start
	if u == 1 { return 5 } else {
		if bump(ref u) == 6 { return 300 + u }
	}
	return u
}

pub func main = () {
	Console.write("\\{m(0)} \\{m(2)} \\{m(3)}\\n")
	Console.write("\\{m2(0)} \\{m2(2)} \\{m2(3)}\\n")
	Console.write("\\{f0(5)} \\{f1(5)} \\{f1(7)} \\{f2(5)} \\{f3(5)} \\{f3(8)}\\n")
}
`,
	"switch_case_order_registers",
	`1 2 3
1 2 3
606 306 8 606 306 9
`,
	options,
);

// The temporaries of a nested branch value's condition are freed.
batch.test(
	"a branch value inside a branch value",
	`import System

func word = (int n, out string) {
	return "w" + n.to_string()
}
func same = (string a, string b, out bool) {
	return a == b
}
func a = (int n, out int) {
	const s = if n == 1 -> 1 else -> (if same(word(n), "w2") -> 2 else -> 3)
	return s
}
func c = (int n, out int) {
	const s = if n == 1 -> 1 else -> word(n).length
	return s
}
func d = (int n, out int) {
	const s = switch { case n == 1 -> 1 case _ -> (switch { case same(word(n), "w2") -> 2 case _ -> 3 }) }
	return s
}
func e = (int n, out string) {
	const s = if n == 1 -> "one" else -> (if n == 2 -> word(n) else -> "none")
	return s + "."
}
func f = (int n, out string) {
	const s = if n == 1 -> word(n) else -> word(n)
	return s + "."
}
func g = (int n, out string) {
	const s = if n == 1 -> "one" else -> (if same(word(n), "w2") -> "x" else -> "none")
	return s + "."
}

pub func main = () {
	Console.write("\\{a(1)} \\{a(2)} \\{a(3)}\\n")
	Console.write("\\{c(1)} \\{c(2)} \\{c(3)}\\n")
	Console.write("\\{d(1)} \\{d(2)} \\{d(3)}\\n")
	Console.write("\\{e(1)} \\{e(2)} \\{e(3)}\\n")
	Console.write("\\{f(1)} \\{f(2)} \\{f(3)}\\n")
	Console.write("\\{g(1)} \\{g(2)} \\{g(3)}\\n")
}
`,
	"switch_case_order_nested",
	`1 2 3
1 2 2
1 2 3
one. w2. none.
w1. w2. w3.
one. x. none.
`,
	options,
);
