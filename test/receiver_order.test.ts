import { output_batch } from "./output_batch.ts";

// SPEC "Evaluation Order": a method's receiver runs before its arguments.

const batch = output_batch("receiver_order");

const options = { raw: true, js: true };

const helpers = `import System

struct Pt {
	pub var x = 0

	pub func add = (self, int a, int b = 7, out int) {
		return self.x * 10000 + a * 100 + b
	}
	pub func plus = (self, int n, out Pt) {
		return mk(self.x + n)
	}
	pub func grow = (ref self, int n, out int) {
		self.x += n
		return self.x
	}
}
mv struct Nm {
	pub mv s = "dflt"

	pub func tag = (self, int n, out string) {
		return self.s + n.to_string()
	}
}
mv struct Kl {
	pub var x = 0
	pub mv s = "kl"

	pub func add = (self, int a, out int) {
		return self.x * 100 + a
	}
}
mv struct Bag {
	pub mv s = "bag"
	pub var Pt p = Pt()

	pub func pt = (self, int n, out Pt) {
		return mk(n)
	}
	pub func label = (ref self, ref out string) {
		Console.write("label ")
		return self.s
	}
	pub func inner = (ref self, ref out Pt) {
		Console.write("inner ")
		return self.p
	}
}
func say = (int n, out int) {
	Console.write("\\{n} ")
	return n
}
func word = (int n, out string) {
	return "w" + say(n).to_string()
}
func mk = (int n, out Pt) {
	var p = Pt()
	p.x = say(n)
	return p
}
func nm = (int n, out Nm) {
	var a = Nm()
	a.s = word(n)
	return a
}
func kl = (int n, out Box<Kl>) {
	var k = Kl()
	k.x = say(n)
	return Box<Kl>(mv k)
}
func add_s = (ref string s, out string) {
	s = s + "!"
	return "b"
}
`;

batch.test(
	"a receiver that calls runs first",
	`${helpers}
enum Dir {
	case up
	case down

	pub func num = (self, int n, out int) {
		return match self {
			case .up -> n
			case .down -> 0 - n
		}
	}
}
func dir = (int n, out Dir) {
	if say(n) > 1 {
		return Dir.down
	}
	return Dir.up
}
pub func main = () {
	Console.write("\\{dir(2).num(say(3))}\\n")
	Console.write("\\{mk(1).add(say(3))}\\n")
	Console.write("\\{mk(1).add(say(2), say(3))}\\n")
	Console.write("\\{mk(1).add(b = say(2), a = say(3))}\\n")
	Console.write("\\{word(1).contains(word(2))}\\n")
	Console.write("\\{mk(1).plus(say(2)).add(say(4))}\\n")
	Console.write("\\{nm(1).tag(say(2))}\\n")
	Console.write("\\{kl(1).add(say(2))}\\n")
	Console.write("\\{Bag().pt(1).add(say(2))}\\n")
	Console.write("\\{(mk(1)).add(say(2) + say(3))}\\n")
	const s = word(1).substring(say(0), say(1))
	Console.write("\\{s}\\n")
}
`,
	"receiver_order_calls",
	`2 3 -3
1 3 10307
1 2 3 10203
1 2 3 10302
1 2 false
1 2 3 4 30407
1 2 w12
1 2 102
1 2 10207
1 2 3 10507
1 0 1 w
`,
	options,
);

batch.test(
	"a receiver an argument writes is read first",
	`${helpers}
pub func main = () {
	var s = "ab"
	Console.write("\\{s.ends_with(add_s(ref s))} \\{s}\\n")
	const names = ["x", "xyz"]
	Console.write("\\{names.at(1).contains(names.at(0))}\\n")
	var p = Pt()
	Console.write("\\{p.grow(say(2))} \\{p.grow(say(3))} \\{p.x}\\n")
	const ps = [mk(4), mk(5)]
	Console.write("\\{ps.at(1).add(say(3))}\\n")
	var b = Bag()
	Console.write("\\{b.inner().add(say(3))}\\n")
	Console.write("\\{b.label().contains(word(3))} \\{b.s}\\n")
}
`,
	"receiver_order_reads",
	`true ab!
true
2 3 2 5 5
4 5 3 50307
inner 3 307
label 3 false bag
`,
	options,
);

batch.test(
	"receivers in every position",
	`${helpers}
func ret = (int n, out int) {
	return mk(n).add(say(n + 1))
}
func rets = (int n, out string) {
	return nm(n).tag(say(n + 1))
}
pub func main = () {
	Console.write("\\{ret(1)} \\{rets(3)}\\n")
	var i = 0
	while mk(i).add(say(1)) < 20000 {
		i += 1
	}
	Console.write("\\n")
	i = 0
	while nm(i).tag(say(1)) != "w21" {
		i += 1
	}
	while nm(i).tag(say(1)) != "w41"; i += 1 {
		Console.write(". ")
	}
	Console.write("\\n")
	if word(1).contains(word(1)) && mk(1).add(say(9)) > 0 {
		Console.write("yes\\n")
	}
	if i > 100 && mk(1).add(say(9)) > 0 {
		Console.write("no\\n")
	}
	const v = if i > 100 -> mk(1).add(say(2)) else -> mk(3).add(say(4))
	Console.write("\\{v}\\n")
	mk(5).add(say(6))
	for j of 0 .. 2 {
		const t = nm(j).tag(say(8)) + word(9)
		Console.write("\\{t}\\n")
	}
	let word(1).contains(word(2))
}
`,
	"receiver_order_positions",
	`1 2 3 4 10207 w34
0 1 1 1 2 1 
0 1 1 1 2 1 2 1 . 3 1 . 4 1 
1 1 1 9 yes
3 4 30407
5 6 0 8 9 w08w9
1 8 9 w18w9
1 2 `,
	options,
);

// The condition's receiver is rebuilt, and freed, on every check.
batch.test(
	"a receiver in a loop condition",
	`${helpers}
func early = (int n, out int) {
	var i = 0
	while nm(i).tag(say(1)) != "w91" {
		if i == n {
			return i
		}
		i += 1
	}
	return -1
}
func nested = (out int) {
	var total = 0
	var j = 0
	while j < 5 {
		j += 1
		var i = 0
		while nm(i).tag(say(1)) != "w21" {
			i += 1
			if j == 2 {
				break
			}
			if i == 1 {
				continue
			}
			total += 1
		}
		while i < 5 && !word(i).contains(word(4)) {
			i += 1
		}
		if j == 3 {
			break
		}
	}
	return total
}
pub func main = () {
	Console.write("\\{early(2)} \\{early(20)} \\{nested()}\\n")
	var i = 0
	while i < 3 && nm(i).tag(say(1)) != "w11" {
		i += 1
	}
	i = 0
	while i < 2; i += mk(1).x {
		Console.write("u ")
	}
	Console.write("\\n")
}
`,
	"receiver_order_loop",
	`0 1 1 1 2 1 0 1 1 1 2 1 3 1 4 1 5 1 6 1 7 1 8 1 9 1 0 1 1 1 2 1 2 4 3 4 4 4 0 1 1 4 2 4 3 4 4 4 0 1 1 1 2 1 2 4 3 4 4 4 2 -1 2
0 1 1 1 u 1 u 1 
`,
	options,
);

batch.test(
	"a box receiver in a loop condition is freed on every check",
	`${helpers}func find = (int n, out int) {
	var i = 0
	while kl(i).add(1) < 501 {
		if i == n {
			return i
		}
		i += 1
	}
	return -1
}
pub func main = () {
	var i = 0
	while kl(i).add(1) < 301 {
		i += 1
		if i == 2 {
			continue
		}
		var j = 0
		while kl(j).add(0) != 200 {
			j += 1
			if j == i {
				break
			}
		}
	}
	Console.write("| \\{find(3)} \\{find(99)}\\n")
}
`,
	"receiver_order_box_loop",
	"0 0 1 2 0 1 2 3 0 1 2 3 0 1 2 3 4 5 | 3 -1\n",
	options,
);
