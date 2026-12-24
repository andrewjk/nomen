import { output_batch } from "./output_batch";

const batch = output_batch("ref_string_may_store");

// A string that starts as a literal, passed `ref` to functions that store a
// new one only sometimes, or through a function value. Run under --audit.
batch.test(
	"a heap string is freed only when it is replaced",
	`
func maybe = (ref string s, int n) {
	if n > 0 {
		s = "m\\{n}"
	}
}
func show = (int n) {
	var s = "a\\{n}"
	maybe(ref s, n)
	Console.write_line(s)
}
show(1)
show(-1)
`,
	"keeps",
	"m1\na-1\n",
	{ audit: true, js: true },
);

batch.test(
	"a stored string is freed and a kept literal isn't",
	`
func apply = (ref string s, func (string, out string) f) {
	s = f(s)
}
func maybe = (ref string s, int n) {
	if n > 0 {
		s = "m\\{n}"
	}
}
func maybe_lit = (ref string s, int n) {
	if n > 0 {
		s = "lit"
	}
}
func chain = (ref string s, int n) {
	maybe(ref s, n)
}
func rename = (ref string s) {
	s = "r"
}
func applyr = (ref string s, func (ref string) f) {
	f(ref s)
}
func grow = (ref string s) {
	s = s + "z"
}
func show = (int n) {
	var s = "a"
	apply(ref s, (x) => x + "!")
	Console.write_line(s)
	var t = "b"
	maybe(ref t, n)
	Console.write_line(t)
	maybe(ref t, n + 1)
	Console.write_line(t)
	var u = "c"
	maybe_lit(ref u, n)
	Console.write_line(u)
	var v = "d"
	chain(ref v, n)
	Console.write_line(v)
	var w = "e"
	applyr(ref w, rename)
	Console.write_line(w)
	applyr(ref w, rename)
	Console.write_line(w)
	var i = 0
	var l = "f"
	while i < 3 {
		applyr(ref l, grow)
		i += 1
	}
	Console.write_line(l)
	var k = "h"
	if n > 0 {
		applyr(ref k, rename)
	}
	k = k + "+"
	Console.write_line(k)
}
show(1)
show(-1)
`,
	"stores",
	"a!\nm1\nm2\nlit\nm1\nr\nr\nfzzz\nr+\na!\nb\nb\nc\nd\nr\nr\nfzzz\nh+\n",
	{ audit: true, js: true },
);

batch.test(
	"a method or function value that stores into a ref string",
	`
func maybe = (ref string s, int n) {
	if n > 0 {
		s = "m\\{n}"
	}
}
func rename = (ref string s) {
	s = "r"
}
func two = (ref string s, int n) {
	maybe(ref s, n)
	maybe(ref s, n + 1)
}
func setthen = (ref string s, int n) {
	s = "x\\{n}"
	maybe(ref s, n)
	s = "y\\{n}"
}
struct Op {
	func touch = (self, ref string s, int n) {
		if n > 0 {
			s = "op\\{n}"
		}
	}
	func always = (self, ref string s) {
		s = "alw"
	}
}
func show = (int n) {
	var s = "a\\{n}"
	maybe(ref s, n)
	Console.write_line(s)
	var t = "b"
	two(ref t, n)
	Console.write_line(t)
	var u = "c"
	setthen(ref u, n)
	Console.write_line(u)
	const o = Op()
	var v = "d"
	o.touch(ref v, n)
	Console.write_line(v)
	var w = "e\\{n}"
	o.touch(ref w, n)
	Console.write_line(w)
	const func (ref string) f = rename
	var x = "g"
	f(ref x)
	Console.write_line(x)
	var y = "g\\{n}"
	f(ref y)
	Console.write_line(y)
	var z = "lit"
	o.always(ref z)
	Console.write_line(z)
	var q = "h\\{n}"
	o.always(ref q)
	Console.write_line(q)
}
show(1)
show(-1)
`,
	"callee",
	"m1\nm2\ny1\nop1\nop1\nr\nr\nalw\nalw\na-1\nb\ny-1\nd\ne-1\nr\nr\nalw\nalw\n",
	{ audit: true, js: true },
);

batch.test(
	"a ref string stored more than once, or in a loop",
	`
func op_eq = (ref string s, int n) {
	s += "p\\{n}"
	s += "q\\{n}"
}
func loop_store = (ref string s, int n) {
	for i of 0..n {
		s = "l\\{i}"
	}
}
func set1 = (ref string s, int n) {
	s = "one\\{n}"
}
func chain = (ref string s, int n) {
	s = "c\\{n}"
	set1(ref s, n)
	set1(ref s, n + 1)
}
func reads = (ref string s, int n) {
	s = s + "r\\{n}"
	s = s.trim()
	if n > 100 {
		return
	}
	s = s + "!"
}
func show = (int n) {
	var a = "a\\{n}"
	op_eq(ref a, n)
	var b = "lit"
	op_eq(ref b, n)
	var c = "c\\{n}"
	loop_store(ref c, 3)
	var d = "lit"
	loop_store(ref d, 0)
	var e = "e\\{n}"
	chain(ref e, n)
	var f = "f\\{n}"
	reads(ref f, n)
	reads(ref f, 200)
	Console.write_line("\\{a} \\{b} \\{c} \\{d} \\{e} \\{f}")
}
show(1)
`,
	"twice",
	"a1p1q1 litp1q1 l2 lit one2 f1r1!r200\n",
	{ audit: true, js: true },
);

batch.test(
	"a ref string stored by a method that returns something",
	`
mv struct Holder {
	mv string name
	var func (ref string, int) cb = (ref string s, int n) => 0
	func touch = (self, ref string s, int n, out string) {
		if n > 0 {
			s = "t\\{n}"
			s = "u\\{n}"
		}
		return "ret\\{n}"
	}
	func own = (ref self, int n) {
		const o = Other()
		o.put(ref self.name, n)
	}
}
struct Other {
	func put = (self, ref string s, int n) {
		s = "put\\{n}"
	}
	func count = (self, ref string s, int n, out float) {
		s = "cnt\\{n}"
		return 1.5
	}
}
func set2 = (ref string s, int n) {
	s = "two\\{n}"
	s = "two!\\{n}"
}
func through = (ref string s, func (ref string, int) f, int n) {
	f(ref s, n)
	const o = Other()
	o.put(ref s, n)
	f(ref s, n + 1)
}
func show = (int n) {
	var h = Holder("h\\{n}")
	var a = "a\\{n}"
	const r = h.touch(ref a, n)
	const r0 = h.touch(ref a, 0)
	h.own(n)
	const o = Other()
	o.put(ref h.name, n + 5)
	var b = "lit"
	const f = o.count(ref b, n)
	var c = "c\\{n}"
	through(ref c, set2, n)
	var d = "d"
	for i of 0..3 {
		o.put(ref d, i)
		through(ref d, set2, i)
	}
	Console.write_line("\\{a} \\{r} \\{r0} \\{h.name} \\{b} \\{f} \\{c} \\{d}")
}
show(1)
`,
	"method_ret",
	"u1 ret1 ret0 put6 cnt1 1.5 two!2 two!3\n",
	{ audit: true, js: true },
);

batch.test(
	"a ref string stored through a trait or an array element",
	`
trait Editor {
	func edit = (self, ref string s, int n)
}
struct Bang: Editor {
	func edit = (self, ref string s, int n) {
		s = s + "!\\{n}"
	}
}
func set2 = (ref string s, int n) {
	s = "two\\{n}"
}
func via = (Editor e, ref string s, int n) {
	e.edit(ref s, n)
	e.edit(ref s, n)
}
func show = (int n) {
	var func (ref string, int) f = set2
	var a = "a"
	f(ref a, n)
	const b = Bang()
	via(b, ref a, n)
	var xs = ["p\\{n}", "q\\{n}"]
	for ref x of xs {
		b.edit(ref x, n)
	}
	Console.write_line("\\{a} \\{xs.at(0)} \\{xs.at(1)}")
}
show(1)
`,
	"trait",
	"two1!1!1 p1!1 q1!1\n",
	{ audit: true, js: true },
);

batch.test(
	"a ref string passed on by a recursive function",
	`
func set2 = (ref string s, int n) {
	s = "two\\{n}"
}
mv struct P {
	mv string t = "lit"
	var int k = 0
}
mv struct Q {
	mv string t
	func maybe = (self, ref string s, int n, out string?) {
		if n > 2 {
			s = "big\\{n}"
			return null
		}
		return "small\\{n}"
	}
	func again = (ref self, int n) {
		self.maybe_not(ref self.t, n)
	}
	func maybe_not = (self, ref string s, int n) {
		if n > 1 { s = "mn\\{n}" }
	}
}
func rec = (ref string s, int n) {
	if n == 0 {
		return
	}
	s = s + "\\{n}"
	rec(ref s, n - 1)
}
func show = (int n) {
	var f = set2
	var q = Q("q\\{n}")
	var a = "a\\{n}"
	const x = q.maybe(ref a, 3)
	const y = q.maybe(ref a, 1)
	q.again(n)
	q.again(n + 1)
	f(ref q.t, 9)
	var c = "c"
	rec(ref c, 4)
	var g = "g\\{n}"
	if n > 0 {
		f(ref g, n)
	}
	set2(ref g, n)
	Console.write_line("\\{a} \\{x ?? "null"} \\{y ?? "null"} \\{q.t} \\{c} \\{g}")
}
show(1)
`,
	"recursive",
	"big3 null small1 two9 c4321 two1\n",
	{ audit: true, js: true },
);

batch.test(
	"ref scalars and strings through a trait value",
	`
trait Tweak {
	func bump = (self, ref int n, ref string s, ref bool b)
}
struct T1: Tweak {
	func bump = (self, ref int n, ref string s, ref bool b) {
		n += 2
		s = "x\\{n}"
		s = "z\\{n}"
		b = !b
	}
}
func go = (Tweak t, ref int n) {
	var s = "s\\{n}"
	var b = false
	t.bump(ref n, ref s, ref b)
	t.bump(ref n, ref s, ref b)
	t.bump(ref n, ref s, ref b)
	Console.write_line("\\{n} \\{s} \\{b}")
}
const t = T1()
var n = 1
go(t, ref n)
`,
	"trait_scalars",
	"7 z7 true\n",
	{ audit: true, js: true },
);

batch.test(
	"a ref string stored by a function value in a field",
	`
mv struct Hold {
	mv string a
	var func (ref string, int) cb = func (ref string q, int n) {
		q = "q\\{n}"
		q = "r\\{n}"
	}
}
var z = "z\\{1}"
var h = Hold("a\\{1}")
h.cb(ref z, 4)
h.cb(ref h.a, 5)
Console.write_line("\\{z} \\{h.a}")
`,
	"field_func",
	"r4 r5\n",
	{ audit: true, js: true },
);
