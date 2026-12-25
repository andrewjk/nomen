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
