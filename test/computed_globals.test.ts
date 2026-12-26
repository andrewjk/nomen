import { output_batch } from "./output_batch";

const batch = output_batch("computed_globals");

// Alone: each reads file-scope globals. Run under --audit.
batch.test(
	"nullable numbers",
	`
import System

func calc = (int a, out int?) => if a == 0 -> null else -> a * 3
var int plain = 1
var int? total = null
var int? start = 7
var int? g = calc(2)
var int? z = calc(0)
var float f = 0.5
func half = (int a, out float) => if a > 1 -> 3.5 else -> 0.5
var float h = half(2)
func triple = (int a, out int) => a * 3
var int t = triple(2)
func bump = () {
	total = (total ?? 0) + 1
	plain += 1
	t += 1
	h += 1.0
	g = (g ?? 0) + 1
	z = g
}
func add = (ref int? n, int by) {
	n = (n ?? 0) + by
}
pub func main = () {
	Console.write_line("\\{total ?? 0} \\{start ?? 0} \\{g ?? 0} \\{z == null} \\{t} \\{h}")
	bump()
	bump()
	add(ref total, 5)
	Console.write_line("\\{total ?? 0} \\{plain} \\{g ?? 0} \\{z ?? 0} \\{t} \\{h}")
	total = null
	start = null
	Console.write_line("\\{total == null} \\{start == null}")
}
`,
	"computed_globals_num",
	"0 7 6 true 6 3.5\n7 3 8 8 8 5.5\ntrue true\n",
	{ audit: true, alone: true, raw: true },
);

batch.test(
	"nullable structs",
	`
import System

struct P {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
var P? gp = P(3, 4)
var Ow? go = null
var Ow? gq = Ow("q\\{1}")
func set = (int v) {
	gp = P(v, 2)
	go = Ow("s\\{v}")
}
func find = (int v, out P?) {
	if v == 0 {
		return null
	}
	return P(v, v)
}
func zap = (ref P? p) {
	p = null
}
pub func main = () {
	Console.write_line("\\{gp?.x ?? 0} \\{go == null} \\{gq?.s ?? "none"}")
	set(5)
	set(6)
	Console.write_line("\\{gp?.x ?? 0} \\{go?.s ?? "none"}")
	go = null
	gp = find(0)
	Console.write_line("\\{gp == null} \\{go == null}")
	gp = find(9)
	Console.write_line("\\{gp?.y ?? 0}")
	zap(ref gp)
	Console.write_line("\\{gp == null}")
	set(7)
	const t = mv go swap null
	Console.write_line("\\{t?.s ?? "none"} \\{go == null}")
	set(8)
}
`,
	"computed_globals_struct",
	"3 true q1\n6 s6\ntrue true\n9\ntrue\ns7 true\n",
	{ audit: true, alone: true, raw: true },
);

batch.test(
	"sized numbers",
	`
import System
var int8 a = 1
var int8 b = 2
var int8 c = 3
var int16 d = 4
var bool e = true
func bump = () {
	a += 1
	b = -5
	d = 300
	e = false
	a = if b < 0 -> 9 else -> 8
}
pub func main = () {
	bump()
	Console.write_line("\\{a} \\{b} \\{c} \\{d} \\{e}")
}
`,
	"computed_globals_sized",
	"9 -5 3 300 false\n",
	{ audit: true, alone: true, raw: true },
);

batch.test(
	"nullable strings",
	`
import System
var string? name = "hello"
var string? none = null
var string? joined = "a" + "b"
func fresh = (int n, out string?) => if n == 0 -> null else -> "f\\{n}"
var string? called = fresh(1)
var string? empty = fresh(0)
var string made = "m\\{3}"
func show = () {
	Console.write_line("\\{name ?? "-"} \\{none ?? "-"} \\{joined ?? "-"} \\{called ?? "-"} \\{empty ?? "-"} \\{made}")
}
func change = () {
	name = null
	none = "n\\{1}"
	joined = "lit"
	called = null
	empty = fresh(2)
	made = "x\\{4}"
}
pub func main = () {
	show()
	change()
	show()
	change()
	name = "again"
	show()
}
`,
	"computed_globals_nullable_string",
	"hello - ab f1 - m3\n- n1 lit - f2 x4\nagain n1 lit - f2 x4\n",
	{ audit: true, alone: true, raw: true },
);

// Without the audit runtime, which has its own `free`.
batch.test(
	"nullable strings, not audited",
	`
import System
var string? name = "hello"
var string? none = null
var string? joined = "a" + "b"
func fresh = (int n, out string?) => if n == 0 -> null else -> "f\\{n}"
var string? called = fresh(1)
var string? empty = fresh(0)
var string made = "m\\{3}"
func show = () {
	Console.write_line("\\{name ?? "-"} \\{none ?? "-"} \\{joined ?? "-"} \\{called ?? "-"} \\{empty ?? "-"} \\{made}")
}
func change = () {
	name = null
	none = "n\\{1}"
	joined = "lit"
	called = null
	empty = fresh(2)
	made = "x\\{4}"
}
pub func main = () {
	show()
	change()
	show()
	change()
	name = "again"
	show()
}
`,
	"computed_globals_nullable_string_plain",
	"hello - ab f1 - m3\n- n1 lit - f2 x4\nagain n1 lit - f2 x4\n",
	{ audit: false, alone: true, raw: true },
);

batch.test(
	"constants",
	`
import System
func f = (int n, out int) {
	Console.write("f")
	return n * 2
}
var int a = 4
const c = 7 / 2
const d = c * 2
const e = a + 1
const g = f(5)
const float h = 1.5 * 2.0
const float k = h + 1.0
const bool b = c > 2
const int8 s = -(3)
func read = (out int) => c + d + e + g
pub func main = () {
	a = 100
	Console.write_line(" \\{c} \\{d} \\{e} \\{g} \\{h} \\{k} \\{b} \\{s} \\{read()} \\{read()}")
}
`,
	"computed_globals_const",
	"f 3 6 5 10 3.0 4.0 true -3 24 24\n",
	{ audit: true, alone: true, raw: true },
);

batch.test(
	"constants of other types",
	`
import System
func f = (int n, out int) {
	Console.write("f")
	return n * 2
}
const c = 7 / 2
const bool b = c > 2
const bool nb = !b
const float h = 1.5 * 2.0
const float m = -h
const float q = h / 4.0
const float r = h / m
const int w = 1 << 4
const int x = (w | 1) % 5
const uint8 u = 200 + 55
const int32 i = 3 * 4
const char ch = 'x'
const int? opt = f(1)
const int? opt2 = 2 + 3
func read = (out int) => c + w + x
pub func main = () {
	Console.write_line(" \\{c} \\{b} \\{nb} \\{h} \\{m} \\{q} \\{r} \\{w} \\{x} \\{u} \\{i} \\{ch} \\{opt ?? 0} \\{opt2 ?? 0} \\{read()}")
}
`,
	"computed_globals_const_types",
	"f 3 true false 3.0 -3.0 0.75 -1.0 16 2 255 12 x 2 5 21\n",
	{ audit: true, alone: true, raw: true },
);

batch.test(
	"globals set from other globals",
	`
import System

var E = 7
var F = E
const C = 3
var G = C
const A = five()
var H = A
func five = (out int) => 5
func rd = (out string) => "\\{F} \\{G} \\{H}"
pub func main = () {
	E = 1
	Console.write_line(rd())
	Console.write_line(rd())
}
`,
	"computed_globals_copies",
	"7 3 5\n7 3 5\n",
	{ audit: true, alone: true, raw: true },
);

batch.test(
	"consts that use ones declared below them",
	`
import System

const c = b * 2.0
const b = a + 1.0
const a = 1.5
const n = m + 1
const m = k * 2
const k = 4
var v = n
func read = (out string) => "\\{c} \\{b} \\{n} \\{m} \\{v}"
pub func main = () {
	Console.write_line(read())
}
`,
	"computed_globals_const_order",
	"5.0 2.5 9 8 9\n",
	{ audit: true, alone: true, raw: true },
);

batch.test(
	"strings chosen by an if, and a const string made once",
	`
import System
func n = (int k, out int) { return k + 1 }
func f = (string s, mv out string) {
	Console.write("<f>")
	return s + "y"
}
var string m = if n(1) == 2 -> "a" else -> f("b")
var string m2 = if n(1) == 3 -> "a" else -> f("b")
const string k = f("c")
func show = () { Console.write("\\{m} \\{m2} \\{k} \\{k} ") }
pub func main = () {
	show()
	m = "z"
	show()
}
`,
	"computed_globals_strings",
	"<f><f>a by cy cy z by cy cy ",
	{ audit: true, alone: true, js: true, raw: true },
);

batch.test(
	"strings chosen by a switch and a match",
	`
import System
enum Color {
	case red
	case green
}
func n = (int k, out int) { return k + 1 }
var int a = if n(1) == 2 -> n(5) else -> 9
var string bb = switch {
	case n(1) == 1 -> "one"
	case n(1) == 2 -> "two\\{n(2)}"
	case _ -> "more"
}
var Color c = Color.green
var string d = match c {
	case .red -> "red"
	case .green -> "green\\{n(2)}"
}
func show = () { Console.write("\\{a} \\{bb} \\{d}") }
pub func main = () {
	show()
}
`,
	"computed_globals_choices",
	"6 two3 green3",
	{ audit: true, alone: true, js: true, raw: true },
);

batch.test(
	"enums from calls",
	`
import System
enum Color {
	case red
	case green
}
mv enum Pick {
	case word(string s)
	case none
}
func color = (int n, out Color) { return if n > 1 -> Color.green else -> Color.red }
func pick = (int n, mv out Pick) { return Pick.word("w\\{n}") }
var Color c = color(2)
const Color c2 = color(1)
func show = () { Console.write("\\{c == Color.green} \\{c2 == Color.green} ") }
pub func main = () {
	show()
	c = Color.red
	show()
}
`,
	"computed_globals_enums",
	"true false false false ",
	{ audit: true, alone: true, js: true, raw: true },
);

batch.test(
	"enums with payloads from calls",
	`
import System
mv enum Pick {
	case word(string s)
	case none
}
func pick = (int n, mv out Pick) { return Pick.word("w\\{n}") }
var Pick p = pick(2)
func show = () {
	match p {
		case .word(s) -> Console.write(s)
		case .none -> Console.write("none")
	}
}
pub func main = () {
	show()
	p = Pick.none
	show()
}
`,
	"computed_globals_payloads",
	"w2none",
	{ audit: true, alone: true, js: true, raw: true },
);

batch.test(
	"consts that own memory",
	`
import System
mv enum Pick {
	case word(string s)
	case none
}
mv struct Node {
	mv string name
}
const p = Pick.word("a" + "b")
const n = Node("c" + "d")
func show = () {
	match p {
		case .word(s) -> Console.write(s)
		case .none -> Console.write("none")
	}
	Console.write(n.name)
}
pub func main = () {
	show()
}
`,
	"computed_globals_owned_consts",
	"abcd",
	{ audit: true, alone: true, js: true, raw: true },
);

batch.test(
	"arrays from calls",
	`
import System
func nums = (int n, mv out int[]) { return [n, n + 1] }
var xs = nums(4)
const ys = nums(6)
func show = () { Console.write("\\{xs.length} \\{xs.at_or(1, 0)} \\{ys.at_or(0, 0)} ") }
pub func main = () {
	show()
	xs = nums(8)
	show()
}
`,
	"computed_globals_arrays",
	"2 5 6 2 9 6 ",
	{ audit: true, alone: true, js: true, raw: true },
);

batch.test(
	"uses in loops, matches, ref arguments and beside locals of the same name",
	`
import System
enum Color {
	case red
	case green
}
mv enum Pick {
	case word(string s)
	case none
}
mv struct Node {
	mv string name
	var int n
}
func words = (string s, mv out string[]) { return [s + "1", s + "2"] }
func nodes = (mv out List<Node>) {
	var l = List<Node>()
	l.push(Node("n" + "1", 3))
	return l
}
func maybe = (int n, out int?) { return if n > 1 -> n else -> null }
func mcolor = (int n, out Color?) { return if n > 1 -> Color.green else -> null }
var ws = words("w")
var all = nodes()
var int? num = maybe(3)
var Color? mc = mcolor(3)
var Pick p = if ws.length > 1 -> Pick.word("x" + "y") else -> Pick.none
var Color plain = Color.green
const Node nn = Node("k" + "k", 7)
func use = (Array<string> vs) { Console.write("\\{vs.length}\\{vs.at_or(0, "?")} ") }
func change = (ref Color c) { c = Color.red }
func shadows = () {
	const ws = 3
	for p of 0..1 {
		Console.write("\\{p}\\{ws} ")
	}
}
func show = () {
	for w of ws {
		Console.write(w + " ")
	}
	use(ws)
	for i of 0..all.length {
		Console.write("\\{all.at(i).name}\\{all.at(i).n} ")
	}
	Console.write("\\{num ?? 0} \\{mc == Color.green} \\{plain == Color.green} ")
	if mc != null {
		Console.write("set ")
	}
	match p {
		case .word(s) -> Console.write(s)
		case .none -> Console.write("none")
	}
	Console.write(" \\{nn.name}\\{nn.n}\\n")
}
pub func main = () {
	show()
	shadows()
	ws = words("q")
	all.push(Node("z" + "z", 9))
	mc = null
	change(ref plain)
	p = Pick.word("m" + "n")
	const local = p.copy()
	p = Pick.none
	show()
	match local {
		case .word(s) -> Console.write(s)
		case .none -> Console.write("none")
	}
}
`,
	"computed_globals_uses",
	"w1 w2 2w1 n13 3 true true set xy kk7\n03 q1 q2 2q1 n13 zz9 3 false false none kk7\nmn",
	{ audit: true, alone: true, js: true, raw: true },
);

batch.test(
	"enum and array globals in methods, lambdas and beside a synthesized copy",
	`
import System
enum Color {
	case red
	case green
}
mv struct Rec {
	mv string name
	mv List<int> xs
}
func pick = (int n, out Color) { return if n > 1 -> Color.green else -> Color.red }
func nums = (int n, mv out int[]) { return [n, n + 1] }
func rec = (string s, mv out Rec) { return Rec(s + "!", n3()) }
var Color c = pick(2)
var Color d = c
var xs = nums(3)
const total = xs.length + 5
var r = rec("a")
const cr = rec("b")
var li = n3()
func n3 = (mv out List<int>) {
	var l = List<int>()
	l.push(n2(1))
	l.push(n2(2))
	return l
}
func n2 = (int n, out int) { return n * 2 }
struct Use {
	var int k
	func go = (self, out int) { return xs.at_or(self.k, 0) + total }
}
func grow = (ref List<int> l) { l.push(9) }
func apply = (func (int x, out int) f, out int) { return f(1) }
func name = (Color k, out string) {
	return match k {
		case .red -> "red"
		case .green -> "green"
	}
}
pub func main = () {
	Console.write("\\{Use(1).go()} \\{name(c)} \\{name(d)} \\{r.name} \\{cr.name} \\{li.length} ")
	const got = apply((x) => x + xs.at_or(0, 0))
	Console.write("\\{got} ")
	grow(ref li)
	r = rec("z")
	r.xs.push(4)
	Console.write("\\{li.length} \\{r.name} \\{r.xs.length} ")
	const copy = xs.copy()
	xs = nums(10)
	Console.write("\\{copy.at_or(0, 0)} \\{xs.at_or(0, 0)} ")
	c = pick(0)
	Console.write("\\{if c == Color.red -> 1 else -> 2} \\{name(c)} ")
	for x of xs { Console.write("\\{x},") }
}
`,
	"computed_globals_reach",
	"11 green green a! b! 2 4 3 z! 3 3 10 1 red 10,11,",
	{ audit: true, alone: true, js: true, raw: true },
);

batch.test(
	"nullable strings chosen by an if",
	`
import System
func b1 = (int n, out bool) { return n > 1 }
func text = (int n, mv out string) { return "t\\{n}" }
var string? s = if b1(2) -> text(1) else -> null
const string? s2 = if b1(0) -> text(1) else -> null
var string e = (if b1(2) -> text(3) else -> "x") + "k"
const upper = text(9)
func show = () { Console.write("\\{s ?? "none"} \\{s2 ?? "none"} \\{e} \\{upper} ") }
pub func main = () {
	show()
	s = null
	show()
}
`,
	"computed_globals_nullable_strings",
	"t1 none t3k t9 none none t3k t9 ",
	{ audit: true, alone: true, js: true, raw: true },
);

batch.test(
	"array literals read outside main",
	`
import System
mv struct Rec { mv string name }
struct Pt { var int x }
func t = (mv out string) { return "a" + "b" }
var ys = [1, 2, 3]
var fs = [1.5, 2.5]
var ws = ["a" + "b", "c"]
const ks = ["k", t()]
const ns = [t().length, 2]
var ps = [Pt(1), Pt(2)]
var rs = [Rec("r"), Rec("s" + "t")]
var int[2] fixed = [4, 5]
func sum = (int[] vs, out int) {
	var t = 0
	for v of vs { t += v }
	return t
}
func bump = (ref int n) { n += 10 }
func show = () {
	Console.write("\\{ys.length} \\{ys.at_or(1, 0)} \\{ys.at(2)} \\{sum(ys)} \\{fs.at(1)} \\{ws.at_or(0, "?")} \\{ks.at(1)} \\{ns.at(0)} \\{ps.at(1).x} \\{rs.at(1).name} ")
	for w of ws { Console.write(w) }
	for i of 0..ys.length { Console.write("\\{ys.at(i)}") }
	Console.write("\\n")
}
pub func main = () {
	show()
	ys.set(1, 9)
	ws = ["q", "r" + "s"]
	ps.set(0, Pt(8))
	fixed.set(0, 6)
	show()
	ys = [7, 8, 9]
	show()
	const c = ys.copy()
	Console.write("\\{fixed.at(0)} \\{c.at(0)} \\{ps.at(0).x}")
}
`,
	"computed_globals_literal_arrays",
	"3 2 3 6 2.5 ab ab 2 2 st abc123\n3 9 3 13 2.5 q ab 2 2 st qrs193\n3 8 9 24 2.5 q ab 2 2 st qrs789\n6 7 8",
	{ audit: true, alone: true, js: true, raw: true },
);

batch.test(
	"array literals of enums, nullables, rows and structs, changed in place",
	`
import System
enum Color {
	case red
	case green
}
struct Pt { var int x }
var grid = [[1, 2], [3]]
var cs = [Color.red, Color.green]
var int?[] ns = [1, null, 3]
var only = [1, 2, 3]
var seen = [4, 5, 6]
var pts = [Pt(1), Pt(2)]
var flags = [true, false]
var first = seen.at(0) + 1
struct Use {
	func total = (self, out int) {
		var t = 0
		for i of 0..seen.length { t += seen.at(i) }
		return t
	}
}
func apply = (func (int x, out int) f, out int) { return f(1) }
func fill = (ref int[3] a) { a.set(0, 40) }
func show = () {
	Console.write("\\{grid.at(0).at_or(1, 0)} \\{cs.at(1) == Color.green} \\{ns.at(1) ?? -1} \\{flags.at(0)} ")
	for ref p of pts { p.x += 1 }
	const seen = 2
	Console.write("\\{pts.at(1).x} \\{seen} \\{first} ")
}
pub func main = () {
	show()
	only.set(0, 5)
	fill(ref seen)
	const got = apply((x) => x + seen.at(1))
	cs.set(1, Color.red)
	flags.set(0, false)
	show()
	Console.write("\\{only.at(0)} \\{Use().total()} \\{got}")
}
`,
	"computed_globals_literal_array_kinds",
	"2 true -1 true 3 2 5 2 false -1 false 4 2 5 5 51 6",
	{ audit: true, alone: true, js: true, raw: true },
);
