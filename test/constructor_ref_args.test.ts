import { output_batch } from "./output_batch";

const batch = output_batch("constructor_ref_args");

// `ref` arguments to a constructor. Run under --audit.
batch.test(
	"a ref string and a ref int",
	`
mv struct Hold {
	mv string t
	func #init = (ref self, ref string s) {
		self.t = "t"
		s = "set\\{1}"
	}
}
struct Num {
	var int v
	func #init = (ref self, ref int n, ref string s) {
		n = n + 1
		self.v = n
		s += "!"
	}
}

var z = "zz"
var h = Hold(ref z)
Console.write_line("\\{h.t} \\{z}")
var y = "y\\{2}"
var k = 4
var n = Num(ref k, ref y)
Console.write_line("\\{n.v} \\{k} \\{y}")
`,
	"constructor_ref_args_a2",
	"t set1\n5 5 y2!\n",
	{ audit: true, js: true },
);

batch.test(
	"ref arguments of each kind",
	`
enum Ev {
	case none
	case at(int n)
}
struct P {
	var int x
}
mv struct Many {
	mv string t
	var float f
	func #init = (ref self, ref bool b, ref float f, ref P p, ref Ev e, ref string s, mv string t, int k, ref int n) {
		b = !b
		f = f + 0.5
		p.x = p.x + 1
		e = Ev.at(k)
		s = "a\\{k}"
		s = "\\{s}b"
		self.t = mv t
		self.f = f
		n += k
	}
}
mv struct Two {
	mv Many m
	func #init = (ref self, ref string s) {
		var b = true
		var f = 1.5
		var p = P(1)
		var e = Ev.none
		var n = 1
		self.m = Many(ref b, ref f, ref p, ref e, ref s, "in", 3, ref n)
		s += "!"
	}
}
func mk = (ref string s, mv out Two) {
	return Two(ref s)
}
func show = (Two t) {
	Console.write_line("\\{t.m.t} \\{t.m.f}")
}

var b = true
var f = 1.5
var p = P(1)
var e = Ev.none
var s = "lit"
var n = 1
const m = Many(ref b, ref f, ref p, ref e, ref s, "t\\{1}", 7, ref n)
Console.write_line("\\{b} \\{f} \\{p.x} \\{s} \\{n} \\{m.t} \\{m.f}")
match e {
	case .none -> Console.write_line("none")
	case .at(v) -> Console.write_line("\\{v}")
}
var u = "u"
const t = mk(ref u)
Console.write_line("\\{u} \\{t.m.t}")
show(Two(ref u))
Console.write_line(u)
var w = Two(ref u)
w = Two(ref u)
Console.write_line("\\{u} \\{w.m.f}")
`,
	"constructor_ref_args_x1",
	"false 2.0 2 a7b 8 t1 2.0\n7\na3b! in\nin 2.0\na3b!\na3b! 2.0\n",
	{ audit: true, js: true },
);

batch.test(
	"a ref enum",
	`
mv enum En {
	case none
	case of(string s)
}
mv struct M {
	mv string t
	func #init = (ref self, ref En e, int k) {
		self.t = "?"
		match e {
			case .none { self.t = "none" }
			case .of(v) { Console.write_line(v) }
		}
		e = En.of("last\\{k}")
	}
}

var e = En.of("a\\{1}")
const m = M(ref e, 3)
match e {
	case .none -> Console.write_line("none")
	case .of(v) -> Console.write_line(v)
}
Console.write_line(m.t)
`,
	"constructor_ref_args_z9",
	"a1\nlast3\n?\n",
	{ audit: true, js: true },
);

batch.test(
	"null passed twice",
	`
mv struct Hd {
	mv Box<int>? b
	mv List<int>? d
}
mv struct Ow {
	mv string s
}
func two = (mv Ow? a, mv Ow? b, out bool) => a == null && b == null

var h = Hd(null, null)
Console.write_line("\\{h.b == null} \\{h.d == null} \\{two(null, null)}")
`,
	"constructor_ref_args_a4",
	"true true true\n",
	{ audit: true, js: true },
);
