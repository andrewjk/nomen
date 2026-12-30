import { output_batch } from "./output_batch.ts";

const batch = output_batch("evaluation_order");

// SPEC "Evaluation Order": operands and arguments run left to right, each
// one's side effects complete before the next. An operand or argument that
// reads what a later one writes is saved first (check/utils/eval_order.ts).

const helpers = `
func bump = (ref int x, out int) {
	x += 1
	return x
}
func bump8 = (ref uint8 x, out uint8) {
	x += 1
	return x
}
func retb = (out int) {
	var t = 10
	return t + bump(ref t)
}
func bumps = (ref string s, out int) {
	s = s + "!"
	return s.length
}
func bumpf = (ref float x, out float) {
	x += 1.0
	return x
}
func add_s = (ref string s, out string) {
	s = s + "!"
	return s
}
func say = (int n, out int) {
	Console.write("\\{n} ")
	return n
}
func mk = (int n, out Pt) {
	var p = Pt()
	p.x = say(n)
	return p
}
func word = (int n, out string) {
	return "w" + say(n).to_string()
}
func id = (int x, out int) {
	return x
}
func two = (int a, int b, out int) {
	return a * 100 + b
}
func three = (int a, int b, int c, out int) {
	return a * 10000 + b * 100 + c
}
func in_param = (ref int p, out int) {
	return p + bump(ref p)
}
func fact = (int n, out int) {
	if n < 2 {
		return 1
	}
	return n * fact(n - 1)
}
func grow = (ref Array<int> a, out int) {
	if a.length > 0 {
		a.set(0, 11)
	}
	return 11
}
struct Pt {
	pub var x = 0
	pub var y = 0

	pub func next = (ref self, out int) {
		self.x += 1
		return self.x
	}
	pub func both = (ref self, out int) {
		return self.x + self.next()
	}
}
`;

// File-scope globals, which the shared test program doesn't have.
const globals = `
var g = 10

func set_g = (int v, out int) {
	g = v
	return v
}
`;

function order(title: string, key: string, blocks: string[], expected: string[]): void {
	const alone = blocks.some((b) => b.startsWith("g = "));
	const body = blocks.map((b) => `if true {\n${b}\nConsole.write("\\n")\n}`).join("\n");
	batch.test(
		title,
		`import System\n${helpers}${alone ? globals : ""}\npub func main = () {\n${body}\n}\n`,
		key,
		`${expected.join("\n")}\n`,
		{ raw: true, js: true, alone },
	);
}

order(
	"operators",
	"eval_order_0",
	[
		`var t = 10
Console.write("\\{t + bump(ref t)}")`,
		`var t = 10
const a = t - bump(ref t)
Console.write("\\{a}")`,
		`var t = 10
Console.write("\\{t == bump(ref t)}")`,
		`var t = 10
const a = t + (bump(ref t) * 2)
Console.write("\\{a}")`,
		`var t = 10
const a = t + (t + bump(ref t))
Console.write("\\{a}")`,
		`var t = 10
const a = t + bump(ref t) + t + bump(ref t)
Console.write("\\{a}")`,
		`var t = 10
const a = (t) + bump(ref t)
Console.write("\\{a}")`,
		`var t = 10
const a = (t as int32) + (bump(ref t) as int32)
Console.write("\\{a}")`,
		`var t = 2
const a = t << bump(ref t)
Console.write("\\{a}")`,
		`var t = 10
const a = t ^ bump(ref t)
Console.write("\\{a}")`,
		`var t = 10
const a = -t + bump(ref t)
Console.write("\\{a}")`,
		`var t = (250 as uint8)
const a = t + bump8(ref t)
Console.write("\\{a}")`,
		`var t = 10
Console.write("\\{in_param(ref t)}")`,
		`Console.write("\\{retb()}")`,
	],
	["21", "-1", "false", "32", "31", "44", "21", "21", "16", "1", "1", "245", "21", "21"],
);

order(
	"operands whose call is hoisted",
	"eval_order_1",
	[
		`var t = 10
const a = t + id(bump(ref t))
Console.write("\\{a}")`,
		`var t = 10
const a = t * 2 + id(bump(ref t) + 1)
Console.write("\\{a}")`,
		`var t = 10
const a = bump(ref t) + id(t * 2)
Console.write("\\{a}")`,
		`var t = 10
const a = bump(ref t) + (t + bump(ref t))
Console.write("\\{a}")`,
	],
	["21", "32", "33", "34"],
);

order(
	"conditions",
	"eval_order_2",
	[
		`var t = 10
if t < bump(ref t) {
Console.write("lt")
} else {
Console.write("no")
}`,
		`var t = 10
var n = 0
while t < bump(ref t) && n < 3 {
n += 1
}
Console.write("\\{n}")`,
		`var t = 10
switch {
case t == bump(ref t) {
Console.write("eq")
}
case _ {
Console.write("ne")
}
}`,
		`var t = 10
const ok = t > 5 && t == bump(ref t)
Console.write("\\{ok}")`,
		`var t = 10
if t == 0 || t < bump(ref t) {
Console.write("lt")
}`,
		`var t = 0
var n = 0
while t * 2 + bump(ref t) < 20 {
n += 1
}
Console.write("\\{n} \\{t}")`,
		`var t = 10
const a = (switch { case t == 10 -> t + bump(ref t) case _ -> 0 })
Console.write("\\{a}")`,
	],
	["lt", "3", "ne", "false", "lt", "7 8", "21"],
);

order(
	"floats",
	"eval_order_3",
	[
		`var t = 1.5
const a = t * bumpf(ref t)
Console.write("\\{a}")`,
		`var t = 1.5
Console.write("\\{t < bumpf(ref t)}")`,
		`var t = 1.5
if t < bumpf(ref t) {
Console.write("lt")
}`,
	],
	["3.75", "true", "lt"],
);

order(
	"strings",
	"eval_order_4",
	[
		`var s = "a"
const r = s + add_s(ref s)
Console.write("\\{r}")`,
		`var s = "a"
Console.write("\\{s == add_s(ref s)}")`,
		`var s = "a"
Console.write("\\{s} \\{add_s(ref s)} \\{s}")`,
		`var s = "a"
s = s + "b"
const r = s + add_s(ref s)
Console.write("\\{r} \\{s}")`,
		`var s = "a"
s = s + "b"
s += add_s(ref s)
Console.write("\\{s}")`,
	],
	["aa!", "false", "a a! a!", "abab! ab!", "abab!"],
);

order(
	"arguments and interpolations",
	"eval_order_5",
	[
		`var t = 10
Console.write("\\{two(t, bump(ref t))}")`,
		`var t = 10
Console.write("\\{three(t, bump(ref t), t)}")`,
		`var t = 10
Console.write("\\{t} \\{bump(ref t)} \\{t}")`,
	],
	["1011", "101111", "10 11 11"],
);

order(
	"literals",
	"eval_order_6",
	[
		`var t = 10
const a = [t, bump(ref t), t]
Console.write("\\{a.at(0)} \\{a.at(1)} \\{a.at(2)}")`,
		`var t = 10
const a = [t, id(bump(ref t)), t * 2]
Console.write("\\{a.at(0)} \\{a.at(1)} \\{a.at(2)}")`,
		`var s = "a"
const a = [s.copy(), add_s(ref s)]
Console.write("\\{a.at(0)} \\{a.at(1)}")`,
		`var s = "a"
s = s + "b"
const a = [s + "x", add_s(ref s)]
Console.write("\\{a.at(0)} \\{a.at(1)}")`,
		`var t = 10
const p = [ x = t, y = bump(ref t) ]
Console.write("\\{p.x} \\{p.y}")`,
		`var t = 10
const [a, b] = [t, bump(ref t)]
Console.write("\\{a} \\{b}")`,
		`var t = 10
var s = "a"
const [a, b, c] = [t * 2, id(bump(ref t)), true]
Console.write("\\{a} \\{b} \\{c}")`,
		`var s = "a"
s = s + "b"
const [a, b] = [s.copy(), bumps(ref s)]
Console.write("\\{a} \\{b}")`,
		`var s = "a"
s = s + "b"
const p = [ n = s.copy(), k = bumps(ref s) ]
Console.write("\\{p.n} \\{p.k}")`,
	],
	["10 11 11", "10 11 22", "a a!", "abx ab!", "10 11", "10 11", "20 11 true", "ab 3", "ab 3"],
);

order(
	"compound assignment",
	"eval_order_7",
	[
		`var t = 10
t += bump(ref t)
Console.write("\\{t}")`,
		`var t = 10
t = t + bump(ref t)
Console.write("\\{t}")`,
		`var p = Pt()
p.x = 10
p.x += bump(ref p.x)
Console.write("\\{p.x}")`,
	],
	["21", "21", "21"],
);

order(
	"fields and methods",
	"eval_order_8",
	[
		`var p = Pt()
p.x = 10
const a = p.x + bump(ref p.x)
Console.write("\\{a}")`,
		`var p = Pt()
p.x = 10
const a = p.x + p.next()
Console.write("\\{a} \\{p.both()}")`,
		`var Array<int> a = [10, 2]
const r = a.at_or(0, 0) + grow(ref a)
Console.write("\\{r}")`,
	],
	["21", "21 23", "21"],
);

order(
	"globals",
	"eval_order_9",
	[
		`g = 10
const a = g + set_g(5)
Console.write("\\{a}")`,
		`g = 10
Console.write("\\{two(g, set_g(5))}")`,
		`g = 10
Console.write("\\{g} \\{set_g(5)} \\{g}")`,
		`g = 10
var t = 10
const f = func (out int) {
g = 3
return t
}
Console.write("\\{g + f()}")`,
	],
	["15", "1005", "10 5 5", "20"],
);

order(
	"calls run in the order they are written",
	"eval_order_10",
	[
		`const p = [ z = say(1), a = say(2), m = say(3) ]\nConsole.write("\\{p.z} \\{p.a} \\{p.m}")`,
		`const o = [ z = word(1), a = word(2), b = say(3), d = mk(4), c = say(5) ]\nConsole.write("\\{o.z} \\{o.a} \\{o.d.x}")`,
		`const b = word(say(1)) + word(say(2))\nConsole.write("\\{b} \\{word(say(3)) == word(say(4))}")`,
		`var s = "a" + 1.to_string()\nconst r = add_s(ref s).copy() + s\nConsole.write("\\{r}")`,
		`const t = [say(1), mk(2), say(3)]\nconst [a, b, c] = t\nConsole.write("\\{a} \\{c}")`,
		`Console.write("\\{say(1) + id(say(2))}")`,
		`var t = 10\nconst q = [ y = t, x = bump(ref t), w = t ]\nConsole.write("\\{q.y} \\{q.x} \\{q.w}")`,
	],
	[
		"1 2 3 1 2 3",
		"1 2 3 4 5 w1 w2 4",
		"1 1 2 2 3 3 4 4 w1w2 false",
		"a1!a1!",
		"1 2 3 1 3",
		"1 2 3",
		"10 11 11",
	],
);

// `s + "x"` is folded at compile time only while `s` is never written.
order(
	"a concat after its string was written",
	"eval_order_11",
	[
		`var s = "a"\ns = s + "b"\nconst r = s + "x"\nConsole.write("\\{r}")`,
		`var s = "a"\nconst q = add_s(ref s)\nconst r = s + "x"\nConsole.write("\\{r} \\{q}")`,
		`async {\nvar s = "a"\ns = s + "b"\nconst r = s + "x"\nConsole.write("\\{r}")\n}`,
	],
	["abx", "a!x a!", "abx"],
);

// The value of an `if`/`match` arm, and the right side of `&&`/`||`, keep their
// temps on the arm's `let`: they follow the same order.
batch.test(
	"arms and && / || operands run left to right",
	`import System

var total = 10

func grow = (ref int n, out int) {
	n += 5
	return n
}
func show = (int n, out int) {
	Console.write("s\\{n} ")
	return n
}
func text = (ref int n, out string) {
	n += 5
	return "t\\{n}"
}
func pair = (int a, int b, out int) {
	Console.write("p\\{a},\\{b} ")
	return a * 100 + b
}
func bump = (out int) {
	total += 1
	return total
}
func returned = (ref int n, bool y, out int) {
	return if y -> grow(ref n) * 100 + show(n - 1) else -> 0
}
func arms = (ref int n, int k, out int) {
	return match k {
		case 0 -> grow(ref n) * 100 + show(n - 1)
		case 1 -> n * 100 + grow(ref n) * 10 + show(n - 1)
		case _ -> show(n - 1) * 100 + grow(ref n)
	}
}
struct Box {
	var int v

	func add = (ref self, int d, out int) {
		self.v += d
		return self.v
	}
}
pub func main = () {
	var n = 1
	const y = n > 0
	Console.write_line("ret_if \\{returned(ref n, y)}")
	Console.write_line("arms \\{arms(ref n, 0)}")
	Console.write_line("arms \\{arms(ref n, 1)}")
	Console.write_line("arms \\{arms(ref n, 2)}")
	const a = if y -> grow(ref n) + show(n - 1) else -> 0
	Console.write_line("if \\{a}")
	var b = 0
	b = if y -> grow(ref n) + show(n - 1) else -> 0
	Console.write_line("assign \\{b}")
	const s = if y -> text(ref n) + "\\{show(n - 1)}" else -> ""
	Console.write_line("string \\{s}")
	const t = if y -> pair(grow(ref n) + show(n - 1), show(n)) else -> 0
	Console.write_line("nested \\{t}")
	var x = Box(1)
	const c = if y -> x.add(2) * 10 + show(x.v + 1) else -> 0
	Console.write_line("method \\{c}")
	const d = if y -> x.v + x.add(2) * 10 + show(x.v + 1) else -> 0
	Console.write_line("field \\{d}")
	const e = if y -> (if n > 0 -> grow(ref n) + show(n - 1) else -> 1) + 1 else -> 0
	Console.write_line("inner \\{e}")
	const f = y && grow(ref n) == show(n - 1) + 1
	Console.write_line("and \\{f}")
	const g = !y || (y && (grow(ref n) == show(n - 1) + 1 || show(n) < 0))
	Console.write_line("or \\{g}")
	var loops = 0
	while y && grow(ref n) < show(n + 1) && n < 80 {
		loops += 1
	}
	Console.write_line("while \\{loops}")
	const h = y && bump() == show(total - 1) + 1
	Console.write_line("global \\{h}")
}
`,
	"evaluation_order_arms",
	`s5 ret_if 605
s10 arms 1110
s15 arms 1275
s15 arms 1521
s25 if 51
s30 assign 61
s35 string t3635
s40 s41 p81,41 nested 8141
s4 method 34
s6 field 59
s45 inner 92
s50 and true
s55 or true
s62 s67 s72 s77 s82 while 4
s10 global true
`,
	{ raw: true, alone: true, js: true }, // a file-scope variable
);

batch.test(
	"a ref argument changes what later arguments read",
	`
import System
func grow = (ref int n, out int) {
	n += 5
	return 1
}
func show = (int n, out int) {
	Console.write("s\\{n} ")
	return n }
func two = (int a, int b, out int) { return a * 100 + b }
pub func main = () {
	var n = 1
	const e = grow(ref n) == show(n - 1)
	Console.write("\\{e} ")
	const t = two(grow(ref n), show(n - 1))
	Console.write("\\{t} ")
	const s = grow(ref n) + show(n * 2)
	Console.write("\\{s} ")
	if n > 0 && grow(ref n) == show(n - 1) { Console.write("no") }
	Console.write("\\{grow(ref n)}\\{show(n - 1)}")
}
`,
	"ref_argument_order",
	"s5 false s10 110 s32 33 s20 s25 125",
	{ js: true, raw: true },
);

batch.test(
	"a ref argument in conditions, methods and strings",
	`
import System
func grow = (ref int n, out int) {
	n += 5
	return n
}
func show = (int n, out int) {
	Console.write("s\\{n} ")
	return n }
func two = (int a, int b, out int) { return a * 100 + b }
struct C {
	var int v
	func add = (ref self, int k, out int) {
		self.v += k
		return self.v
	}
}
func str = (ref int n, string s, out string) {
	n += 1
	return "\\{s}\\{n}"
}
pub func main = () {
	var n = 1
	if grow(ref n) == show(n - 1) || grow(ref n) + show(n * 2) > two(grow(ref n), show(n - 1)) { Console.write("A") }
	while n < 30 && grow(ref n) != show(n - 1) + 1 + show(n + 1) { Console.write("w") }
	var c = C(1)
	if n > 0 && c.add(2) == show(c.v - 1) { Console.write("no") }
	const b = n > 0 && c.add(2) < show(c.v + 1) && two(c.add(1), show(c.v * 1)) > 3
	Console.write("\\{b} ")
	if n > 0 && str(ref n, "a") == str(ref n, "\\{n - 1}") { Console.write("no") }
	const m = if grow(ref n) - show(n - 1) == 1 -> show(n + 0) else -> 0
	Console.write("\\{m}")
}
`,
	"ref_argument_order_nested",
	"s5 s22 s15 s20 s22 ws25 s27 ws30 s32 ws2 s6 s6 true s37 s38 38",
	{ js: true, raw: true },
);

// The left side is read through the pool's borrow, and the call on the right
// frees that string.
batch.test(
	"a field of a borrow keeps its text while the right side runs",
	`
import System

mv struct Page {
	mv text = ""
}
mv struct Pool {
	mv items = List<Box<Page>>()
	pub func edit = (ref self { items }, int id, ref out Box<Page>) {
		return self.items.at_or_panic(id)
	}
	pub func add = (ref self { items }) {
		self.items.push(Box<Page>(Page()))
	}
}
var pool = Pool()

func change = (int id, out string) {
	const saved = pool.edit(id).text.copy()
	pool.edit(id).text = ""
	pool.edit(id).text += "something else for a while"
	pool.edit(id).text = saved.copy()
	return "+\\{id}"
}

pub func main = () {
	pool.add()
	pool.edit(0).text += "a long enough beginning"
	pool.edit(0).text += change(0)
	const both = pool.edit(0).text + change(0)
	Console.write("\\{pool.edit(0).text} \\{both}")
}
`,
	"field_of_borrow_order",
	"a long enough beginning+0 a long enough beginning+0+0",
	// The pool is a file-scope variable.
	{ js: true, raw: true, alone: true },
);

batch.test(
	"interpolation added to a string through a call",
	`import System
mv struct Page {
	pub mv text = ""
}
mv struct Pool {
	mv items = List<Box<Page>>()
	pub func edit = (ref self { items }, int id, ref out Box<Page>) {
		return self.items.at_or_panic(id)
	}
	pub func add = (ref self { items }) {
		self.items.push(Box<Page>(Page()))
	}
}
var pool = Pool()

func change = (int id, out string) {
	pool.edit(id).text += "[lost]"
	return "+\\{id}"
}

pub func main = () {
	pool.add()
	const name = "n\\{1}"
	pool.edit(0).text += "\\{name} = "
	pool.edit(0).text += "\\{name.length + 1};"
	pool.edit(0).text += "<\\{change(0)}>"
	Console.write(pool.edit(0).text)
}
`,
	"interpolation_through_call",
	"n1 = 3;<+0>",
	// The pool is a file-scope variable.
	{ js: true, raw: true, alone: true },
);
