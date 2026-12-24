import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { compile_main, compile_module } from "./spec/_helpers";

const batch = output_batch("ref_nullable_params");

// A `ref T?` parameter: null goes in, and comes back out. Run under --audit.
batch.test(
	"ref int?: set to null",
	`
mv struct Ow {
	mv string s
}
struct P {
	var int x
}
func h = (ref int? s, out int) {
	Console.write_line("\\{s == null}")
	s = null
	return 3
}
var int? b = 4
const c = h(ref b) + (b ?? 10)
Console.write_line("\\{b == null} \\{c}")
`,
	"ref_nullable_params_a1",
	"false\ntrue 13\n",
	{ audit: true, js: true },
);

batch.test(
	"ref int8? and ref struct?, fields, passed on",
	`
mv struct Ow {
	mv string s
}
struct P {
	var int x
}
func h = (ref int8? s) {
	s = 5
}
struct Q {
	var bool a
	var int8? p
	var P? q
}
func g = (ref P? s) {
	if s != null {
		s.x = s.x + 1
		if s.x > 5 {
			s = null
		}
	} else {
		s = P(4)
	}
}
func gg = (ref P? s) {
	g(ref s)
	g(ref s)
}
var int8? b = null
h(ref b)
Console.write_line("\\{b ?? 1}")
var q = Q(true, null, null)
h(ref q.p)
gg(ref q.q)
Console.write_line("\\{q.p ?? 1} \\{q.q?.x ?? 0} \\{q.a}")
gg(ref q.q)
Console.write_line("\\{q.p ?? 1} \\{q.q?.x ?? 0} \\{q.a}")
`,
	"ref_nullable_params_a2",
	"5\n5 5 true\n5 4 true\n",
	{ audit: true, js: true },
);

batch.test(
	"ref owning struct?",
	`
mv struct Ow {
	mv string s
}
struct P {
	var int x
}
func h = (ref Ow? s) {
	s = Ow("new\\{1}")
}
func n = (ref Ow? s) {
	Console.write_line(s?.s ?? "none")
	s = null
}
var Ow? b = null
h(ref b)
h(ref b)
Console.write_line(b?.s ?? "z")
n(ref b)
Console.write_line(b?.s ?? "z")
h(ref b)
`,
	"ref_nullable_params_a5",
	"new1\nnew1\nz\n",
	{ audit: true, js: true },
);

batch.test(
	"ref Box?",
	`
mv struct Ow {
	mv string s
}
struct P {
	var int x
}
func h = (ref Box<P>? s) {
	Console.write_line("\\{s == null}")
	s = null
}
func g = (ref Box<P>? s) {
	s = Box<P>(P(8))
}
var Box<P>? b = Box<P>(P(1))
h(ref b)
Console.write_line("\\{b == null}")
g(ref b)
g(ref b)
Console.write_line("\\{b == null}")
`,
	"ref_nullable_params_a8",
	"false\ntrue\nfalse\n",
	{ audit: true, js: true },
);

batch.test(
	"ref string?",
	`
mv struct Ow {
	mv string s
}
struct P {
	var int x
}
func h = (ref string? s) {
	Console.write_line("\\{s == null}")
	s = null
}
func k = (ref string? s, int n) {
	s = "k\\{n}"
}
var string? b = "q\\{1}"
h(ref b)
Console.write_line("\\{b == null}")
k(ref b, 1)
k(ref b, 2)
Console.write_line(b ?? "none")
`,
	"ref_nullable_params_a4",
	"false\ntrue\nk2\n",
	{ audit: true, js: true },
);

batch.test(
	"ref string? fields and passed on",
	`
func k = (ref string? s, int n) {
	s = "k\\{n}"
	if n > 3 {
		s = null
	}
}
func l = (ref string? s) {
	if s != null {
		Console.write_line("\\{s.length} \\{s}")
	}
	k(ref s, 7)
	k(ref s, 2)
}
mv struct H {
	mv string? t
}
var string? b = null
k(ref b, 1)
Console.write_line(b ?? "none")
l(ref b)
Console.write_line(b ?? "none")
k(ref b, 4)
Console.write_line(b ?? "none")
var h = H("a")
k(ref h.t, 1)
Console.write_line(h.t ?? "none")
k(ref h.t, 5)
Console.write_line(h.t ?? "none")
var string? lit = "lit"
k(ref lit, 2)
Console.write_line(lit ?? "none")
`,
	"ref_nullable_params_b3",
	"k1\n2 k1\nk2\nnone\nk1\nnone\nk2\n",
	{ audit: true, js: true },
);

batch.test(
	"ref T? of methods, function values and lambdas",
	`
mv struct Ow {
	mv string s
}
struct P {
	var int x
}
trait T {
	func f = (ref self, ref int? s)
}
struct R : T {
	var int k
	pub func f = (ref self, ref int? s) {
		self.k = s ?? 9
		s = null
	}
}
func call = (func (ref int? a) f) {
	var int? b = 4
	f(ref b)
	Console.write_line("\\{b == null}")
}
func h = (ref int? s) {
	s = null
}
var r = R(1)
var int? b = 4
r.f(ref b)
Console.write_line("\\{b == null} \\{r.k}")
call(h)
var n = 2
call(func (ref int? a) {
	n = a ?? 1
	a = null
})
`,
	"ref_nullable_params_a9",
	"true 4\ntrue\ntrue\n",
	{ audit: true, js: true },
);

batch.test(
	"ref Box? holding strings",
	`
mv struct Ow {
	mv string s
}
trait Shape {
	func area = (self, out int)
}
struct Sq : Shape {
	var int w
	pub func area = (self, out int) => self.w * self.w
}
func h = (ref Box<Ow>? s) {
	s = null
}
func h2 = (ref Box<Ow>? s) {
	if s != null {
		Console.write_line(s.s)
		s = null
	}
	Console.write_line("\\{s == null}")
}
func g = (ref Box<Ow>? s, int n) {
	s = Box<Ow>(Ow("n\\{n}"))
	s = Box<Ow>(Ow("m\\{n}"))
}
mv struct Hold {
	mv Box<Ow>? b
}
var Box<Ow>? b = Box<Ow>(Ow("a\\{1}"))
h(ref b)
Console.write_line("\\{b == null}")
g(ref b, 1)
g(ref b, 2)
h2(ref b)
Console.write_line("\\{b == null}")
g(ref b, 3)
var k = Hold(null)
g(ref k.b, 4)
h2(ref k.b)
g(ref k.b, 5)
Console.write_line("\\{k.b == null}")
`,
	"ref_nullable_params_b1",
	"true\nm2\ntrue\ntrue\nm4\ntrue\nfalse\n",
	{ audit: true, js: true },
);

batch.test(
	"ref trait?",
	`
trait Shape {
	func area = (self, out int)
}
struct Sq : Shape {
	var int w
	pub func area = (self, out int) => self.w * self.w
}
func h = (ref Shape? s) {
	s = null
}
func g = (ref Shape? s, int n) {
	s = Sq(n)
	s = Sq(n + 1)
}
var Shape? b = Sq(2)
h(ref b)
Console.write_line("\\{b == null}")
g(ref b, 1)
Console.write_line("\\{b == null}")
`,
	"ref_nullable_params_b2",
	"true\nfalse\n",
	{ audit: true, js: true },
);

batch.test(
	"ref T? of constructors, enums, generics and loops",
	`
enum Color {
	case red
	case blue
}
struct P {
	var int x
	var float y
	var bool z
}
struct K {
	var int k
	#init = (ref self, ref int? s) {
		self.k = s ?? 1
		s = self.k + 1
	}
}
func flip = (ref Color? c) {
	if c == null {
		c = Color.blue
	} else {
		c = null
	}
}
func put<T> = (ref T? s, T v) {
	s = v
}
func grow = (ref float32? f, out bool) {
	f = 2.5
	return f != null
}
func pick = (ref P? p, bool b, out bool) {
	if b {
		p = P(5, 1.5, true)
	}
	return p == null
}
var int? n = 4
var k = K(ref n)
Console.write_line("\\{k.k} \\{n ?? 0}")
var Color? c = null
flip(ref c)
Console.write_line("\\{c == Color.blue}")
flip(ref c)
Console.write_line("\\{c == null}")
var int? g = null
put(ref g, 6)
Console.write_line("\\{g ?? 0}")
var float32? f = null
if grow(ref f) && f != null {
	Console.write_line("\\{f}")
}
var P? p = null
const q = pick(ref p, false)
const r = pick(ref p, true)
Console.write_line("\\{q} \\{r} \\{p?.x ?? 0} \\{p?.y ?? 0.0}")
for i of 0..3 {
	if g != null {
		put(ref g, i)
	}
}
Console.write_line("\\{g ?? 9}")
`,
	"ref_nullable_params_c1",
	"4 5\ntrue\ntrue\n6\n2.5\ntrue false 5 1.5\n2\n",
	{ audit: true, js: true },
);

batch.test(
	"swap a T? that owns strings",
	`
mv struct Ow {
	mv string s
}
mv struct H {
	mv Ow? o
}
func f = (ref H h, out int) {
	const old = mv h.o swap null
	return old?.s?.length ?? 0
}
var h = H(Ow("abc\\{1}"))
Console.write_line("\\{f(ref h)} \\{f(ref h)}")
h.o = Ow("xy\\{1}")
const t = mv h.o swap Ow("zz\\{2}")
Console.write_line("\\{t?.s ?? "none"} \\{h.o?.s ?? "none"}")
var Ow? o = Ow("loc\\{1}")
const p = mv o swap null
Console.write_line("\\{p?.s ?? "none"} \\{o == null}")
`,
	"ref_nullable_params_c5",
	"4 0\nxy1 zz2\nloc1 true\n",
	{ audit: true, js: true },
);

batch.test(
	"a non-null Box for a ref Box? that is only read",
	`
mv struct Node {
	mv Box<Node>? next = null
}
func depth = (ref Box<Node>? n, out int) {
	if n == null {
		return 0
	}
	return 1 + depth(ref n.next)
}

var inner = Node()
var outer = Node()
outer.next = Box<Node>(mv inner)
var root = Box<Node>(mv outer)
Console.write_line("\\{depth(ref root)}")
`,
	"ref_nullable_params_read",
	"2\n",
	{ audit: true, js: true },
);

batch.test(
	"swap a T?",
	`
struct P {
	var int x
}
struct Q {
	var P? p
	var int? n
}
func take = (ref P? p, out int) {
	const old = mv p swap null
	return old?.x ?? 0
}

var P? p = P(8)
Console.write_line("\\{take(ref p)} \\{take(ref p)}")
var q = Q(P(4), 3)
const m = mv q.n swap null
const o = mv q.p swap P(5)
Console.write_line("\\{m ?? 0} \\{q.n == null} \\{o?.x ?? 0} \\{q.p?.x ?? 0}")
`,
	"ref_nullable_params_swap",
	"8 0\n3 true 4 5\n",
	{ audit: true, js: true },
);

const codes = (errors: { code: string }[]): string[] => errors.map((e) => e.code);

test("a non-null variable or field can't be set to null", () => {
	const input = `
struct P {
	var int x
}
struct H {
	var int n
}
func f = (ref int? s) {
	s = null
}
func g = (ref P? s) {
	s = null
}
func k = (ref string? s) {
	s = null
}
func k2 = (ref string? s) {
	k(ref s)
}
var int? a = 4
if a != null {
	f(ref a)
}
var h = H(1)
f(ref h.n)
var p = P(1)
g(ref p)
var t = "t"
k(ref t)
k2(ref t)
`;
	expect(codes(compile_main(input))).toEqual(Array(4).fill("cannot_pass_ref"));
});

test("a function value or trait method may set it to null", () => {
	const input = `
trait T {
	func f = (ref self, ref string? s)
}
func call = (func (ref string? a) f) {
	var t = "t"
	f(ref t)
}
func call_trait = (ref T x) {
	var t = "t"
	x.f(ref t)
}
`;
	expect(codes(compile_module(input))).toEqual(["cannot_pass_ref", "cannot_pass_ref"]);
});

test("a ref array parameter can't be given a whole new array", () => {
	for (const body of ["s = [9]", "var t = [3, 4]\n\ts = t.copy()", "const old = mv s swap [9]"]) {
		for (const type of ["int[]", "Array<int>"]) {
			const input = `
func f = (ref ${type} s) {
	${body}
}
`;
			expect(codes(compile_module(input)), body).toContain("ref_array_replaced");
		}
	}
});
