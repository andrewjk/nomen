import { output_batch } from "./output_batch.ts";

// A loop's `; update` clause runs after the body, its arguments included.

const batch = output_batch("loop_update");

const options = { raw: true, js: true };

const helpers = `import System

struct Pt {
	pub var x = 0
	pub func add = (self, int a, out int) {
		return self.x * 10 + a
	}
}
mv struct Nm {
	pub mv s = "dflt"
	pub func size = (self, int n, out int) {
		return self.s.length + n
	}
}
func say = (int n, out int) {
	Console.write("\\{n} ")
	return n
}
func dbl = (int n, out int) {
	return n * 2
}
func mk = (int n, out Pt) {
	return [ .. Pt(), x = say(n) ]
}
func word = (int n, out string) {
	return "w" + n.to_string()
}
func nm = (int n, out Nm) {
	return [ .. Nm(), s = word(say(n)) ]
}
func size = (string s, out int) {
	return s.length
}
`;

batch.test(
	"an update's arguments are read after the body",
	`${helpers}
func find = (int n, out int) {
	var x = 1
	while x < 1000; x = dbl(x + 1) {
		x += 10
		if x > n {
			return x
		}
	}
	return x
}
pub func main = () {
	var x = 1
	while x < 100; x = dbl(x + 1) {
		x += 10
		Console.write("\\{x} ")
	}
	Console.write("\\{x}\\n")
	x = 1
	while x < 100; x = dbl(x + 1) {
		x += 10
		if x < 50 {
			Console.write("c ")
			continue
		}
		if x > 80 {
			break
		}
		Console.write("\\{x} ")
	}
	Console.write("\\{x} \\{find(50)} \\{find(5000)}\\n")
	x = 0
	while x < 20; x = mk(x).add(say(5)) {
		x += 1
	}
	Console.write("\\{x}\\n")
	x = 0
	while x < 20; x += nm(x).size(say(5)) {
		x += 1
	}
	Console.write("\\{x}\\n")
	x = 8
	while x < 14; x += size(word(x)) {
		Console.write("\\{x} ")
	}
	Console.write("\\{x}\\n")
	var s = "a"
	while s.length < 8; s = s + word(s.length) {
		s = s + "."
	}
	Console.write("\\{s}\\n")
	while x < 0; x += size(word(x)) {
		Console.write("never")
	}
	var i = 0
	while i < 2; i += 1 {
		var j = 0
		while j < 5; j = dbl(j + 1) {
			j += 1
			if j == 3 {
				break
			}
		}
		Console.write("\\{j} ")
		if i == 1 {
			break
		}
	}
	Console.write("\\n")
}
`,
	"loop_update_while",
	`11 34 80 162
c c 80 162 80 1450
1 5 16 5 165
1 5 9 5 17 5 25
8 10 13 16
a.w2.w5.w8
12 12 
`,
	options,
);

batch.test(
	"a for loop's update too",
	`${helpers}
pub func main = () {
	var x = 1
	for i of 0 .. 4; x = dbl(x + 1) {
		x += i
		if i == 2 {
			continue
		}
		Console.write("\\{x} ")
	}
	Console.write("\\{x}\\n")
	for n of [3, 4]; x += size(word(x)) {
		x += n
		if n == 3 {
			continue
		}
	}
	Console.write("\\{x}\\n")
	for n of 0 .. 3; x += nm(n).size(say(n)) {
		if n == 1 {
			continue
		}
	}
	Console.write("\\{x}\\n")
}
`,
	"loop_update_for",
	`1 5 33 68
81
0 0 1 1 2 2 90
`,
	options,
);

// A condition's argument temp that reads a field or an element owns nothing:
// the C backend freed it before reading it again.
batch.test(
	"a condition reads a field on every pass",
	`import System

mv struct Tag {
	mv string name
}

mv struct Holder {
	mv string name
	mv Tag link
	var int n = 0
}

func has_text = (string s, out bool) => s.length > 0
func has_name = (Tag l, out bool) => l.name.length > 0

pub func main = () {
	var h = Holder("abc".copy(), Tag("one".copy()))
	while has_text(h.name) && h.n < 3 {
		h.n += 1
	}
	while has_name(h.link) && h.n < 6 {
		h.n += 1
	}
	while h.n < 9 && has_text(h.link.name); h.n += 1 {
	}
	var list = List<Holder>()
	list.push(Holder("x".copy(), Tag("two".copy())))
	var i = 0
	while has_text(list.at_or_panic(0).name) && has_name(list.at_or_panic(0).link) && i < 4 {
		i += 1
	}
	Console.write_line("\\{h.name} \\{h.link.name} \\{h.n} \\{i} \\{list.at_or_panic(0).name}")
}
`,
	"loop_condition_fields",
	"abc one 9 4 x\n",
	options,
);
