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
