import { output_batch } from "./output_batch.ts";

const batch = output_batch("argument_order");

const options = { raw: true, js: true };

const helpers = `import System

struct Pt {
	pub var x = 0
	pub var y = 0

	pub func add = (self, int a, int b = 7, out int) {
		return self.x * 10000 + a * 100 + b
	}
}
mv struct Nm {
	pub var int x
	pub mv s = "dflt"
	pub mv t = "tee"
	pub var y = 0
}
mv struct Mk {
	pub var int a
	pub mv string b

	#init = (ref self, int a, mv string b) {
		self.a = a
		self.b = mv b
	}
}
mv struct Au {
	pub var int a
	pub mv string b
	pub var int c
}
func say = (int n, out int) {
	Console.write("\\{n} ")
	return n
}
func word = (int n, out string) {
	return "w" + say(n).to_string()
}
func bump = (ref int x, out int) {
	x += 1
	return x
}
func add_s = (ref string s, out string) {
	s = s + "!"
	return s
}
func sub = (int a, int b, out int) {
	return a * 100 + b
}
func dflt = (int a, int b = 5, int c = 6, out int) {
	return a * 10000 + b * 100 + c
}
func join = (string a, string b, out string) {
	return a + "-" + b
}
func pick<T> = (T a, T b, out T) {
	return a
}
func rf = (int a, ref int b, int c, out int) {
	b += 1
	return a * 10000 + b * 100 + c
}
func mk = (int n, out Pt) {
	var p = Pt()
	p.x = say(n)
	p.y = n + 1
	return p
}
func px = (Pt p, int n, out int) {
	return p.x * 100 + n
}
func nm = (int n, out Nm) {
	say(n)
	return [ .. Nm(n), s = word(n) ]
}
func wr = (ref Pt p, out int) {
	p.x = 9
	p.y = 8
	return 4
}
func ret = (int n, out Pt) {
	return [ .. mk(n), y = say(n + 1) ]
}
func retn = (int n, out Nm) {
	return [ .. nm(n), t = word(n + 1) ]
}
`;

// SPEC "Named Arguments": they run in the order they are written, whatever the
// order of the parameters they fill.
batch.test(
	"named arguments run in the order written",
	`${helpers}
pub func main = () {
	Console.write("\\{sub(b = say(1), a = say(2))}\\n")
	Console.write("\\{dflt(say(1), c = say(2), b = say(3))}\\n")
	Console.write("\\{dflt(c = say(1), a = say(2))}\\n")
	Console.write("\\{join(b = word(1), a = word(2))}\\n")
	var t = 10
	Console.write("\\{sub(b = t, a = bump(ref t))}\\n")
	Console.write("\\{sub(b = bump(ref t), a = t)}\\n")
	Console.write("\\{rf(c = t, b = ref t, a = say(3))}\\n")
	var s = "a"
	Console.write("\\{join(b = s, a = add_s(ref s))}\\n")
	const o = mk(1)
	Console.write("\\{o.add(b = say(2), a = say(3))}\\n")
	const m = Mk(b = word(1), a = say(2))
	Console.write("\\{m.a} \\{m.b}\\n")
	const u = Au(c = say(1), b = word(2), a = say(3))
	Console.write("\\{u.a} \\{u.b} \\{u.c}\\n")
	Console.write("\\{px(n = say(1), p = mk(2))}\\n")
	Console.write("\\{pick<int>(b = say(1), a = say(2))}\\n")
}
`,
	"argument_order_named",
	`1 2 201
1 2 3 10302
1 2 20501
1 2 w2-w1
1110
1212
3 31312
a!-a
1 2 3 10302
1 2 2 w1
1 2 3 3 w2 1
1 2 201
1 2 2
`,
	options,
);

// `[ .. base, x = … ]` reads left to right too, so the base runs first.
batch.test(
	"a spread base runs before the overrides",
	`${helpers}
pub func main = () {
	const p = [ .. mk(0), y = say(1), x = sub(say(2), 3) ]
	Console.write("\\{p.x} \\{p.y}\\n")
	var q = Pt()
	q = [ .. mk(0), y = say(1) ]
	Console.write("\\{q.x} \\{q.y}\\n")
	const r = [ .. q, y = wr(ref q) ]
	Console.write("\\{r.x} \\{r.y} \\{q.x}\\n")
	const v = ret(5)
	Console.write("\\{v.x} \\{v.y}\\n")
	const n = [ .. nm(1), t = word(2) ]
	Console.write("\\{n.x} \\{n.s} \\{n.t}\\n")
	const n2 = [ .. nm(1), s = word(2) ]
	Console.write("\\{n2.x} \\{n2.s} \\{n2.t}\\n")
	const n3 = retn(3)
	Console.write("\\{n3.x} \\{n3.s} \\{n3.t}\\n")
	Console.write("\\{px([ .. mk(3), y = say(4) ], say(5))}\\n")
	var n4 = nm(1)
	n4 = [ .. nm(6), t = word(7), y = say(8) ]
	Console.write("\\{n4.x} \\{n4.s} \\{n4.t} \\{n4.y}\\n")
}
`,
	"argument_order_spread",
	`0 1 2 203 1
0 1 0 1
0 4 9
5 6 5 6
1 1 2 1 w1 w2
1 1 2 1 w2 tee
3 3 4 3 w3 w4
3 4 5 305
1 1 6 6 7 8 6 w6 w7 8
`,
	options,
);

// C freed the moved base's strings again at scope exit.
batch.test(
	"a spread base can be moved",
	`import System

mv struct Nm {
	pub var x = 0
	pub mv s = "dflt"
	pub mv t = "tee"
}
func word = (int n, out string) {
	return "w" + n.to_string()
}
func one = (int n, out Nm) {
	var a = Nm()
	a.s = word(n)
	return [ .. mv a, t = word(2) ]
}
pub func main = () {
	var a = Nm()
	a.s = word(1)
	const b = [ .. mv a, t = word(2) ]
	Console.write("\\{b.s} \\{b.t}\\n")
	const c = one(3)
	Console.write("\\{c.s} \\{c.t}\\n")
	var d = Nm()
	var e = Nm()
	e.s = word(7)
	d = [ .. mv e, x = 4 ]
	Console.write("\\{d.s} \\{d.t}\\n")
}
`,
	"argument_order_moved_base",
	"w1 w2\nw3 w2\nw7 tee\n",
	options,
);
