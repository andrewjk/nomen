import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { compile_module } from "./spec/_helpers";

const batch = output_batch("ref_param_swaps");

// `mv s swap x`: the old value moves out and `x` takes its place. Run under --audit.
batch.test(
	"swap a ref string",
	`
func f = (ref string s) {
	const old = mv s swap "x"
	Console.write_line("\\{old} \\{s}")
}
func g = (ref string s, int n) {
	const old = mv s swap "new\\{n}"
	Console.write_line("\\{old} \\{s}")
}

var a = "abc\\{1}"
f(ref a)
Console.write_line(a)
g(ref a, 3)
Console.write_line(a)
var b = "lit"
g(ref b, 4)
Console.write_line(b)
g(ref b, 5)
Console.write_line(b)
`,
	"ref_param_swaps_a1",
	"abc1 x\nx\nx new3\nnew3\nlit new4\nnew4\nnew4 new5\nnew5\n",
	{ audit: true, js: true },
);

batch.test(
	"swap a ref struct, and locals",
	`
mv struct Ow {
	mv string s
}
func f = (ref Ow s) {
	const old = mv s swap Ow("x")
	Console.write_line("\\{old.s} \\{s.s}")
}
func take = (mv string a) {
	Console.write_line(a)
}

var a = Ow("abc\\{1}")
f(ref a)
Console.write_line(a.s)
var t = "q\\{1}"
take(mv t swap "r")
Console.write_line(t)
const u = mv t swap "s\\{1}"
Console.write_line("\\{u} \\{t}")
var v = "v\\{1}"
v = mv t swap "k"
Console.write_line("\\{v} \\{t}")
`,
	"ref_param_swaps_a5",
	"abc1 x\nx\nq1\nr\nr s1\ns1 k\n",
	{ audit: true, js: true },
);

batch.test(
	"swap a ref string in an argument",
	`
func take = (mv string a) {
	Console.write_line(a)
}
func f = (ref string s) {
	take(mv s swap "x\\{1}")
	Console.write_line(s)
}

var t = "q\\{1}"
f(ref t)
Console.write_line(t)
`,
	"ref_param_swaps_a6",
	"q1\nx1\nx1\n",
	{ audit: true, js: true },
);

batch.test(
	"swap a ref string in an assignment",
	`
func f = (ref string s) {
	var v = "v"
	v = mv s swap "x\\{1}"
	Console.write_line("\\{s} \\{v}")
}

var t = "q\\{1}"
f(ref t)
Console.write_line(t)
`,
	"ref_param_swaps_a7",
	"x1 q1\nx1\n",
	{ audit: true, js: true },
);

batch.test(
	"take a ref string without a swap",
	`
func f = (ref string s) {
	const w = mv s
	Console.write_line(w)
}

var t = "q\\{1}"
f(ref t)
Console.write_line(t)
`,
	"ref_param_swaps_a9",
	"q1\nq1\n",
	{ audit: true, js: true },
);

batch.test(
	"take a ref string in every position",
	`
func take = (mv string a, out int) => a.length
func g = (ref string s) {
	Console.write_line("\\{take(mv s)}")
}
func h = (ref string s) {
	var t = "t"
	t = mv s
	Console.write_line(t)
}
func k = (ref string s) {
	mv u = s
	Console.write_line(u)
}

var a = "abc\\{1}"
g(ref a)
h(ref a)
k(ref a)
Console.write_line(a)
`,
	"ref_param_swaps_e1",
	"4\nabc1\nabc1\nabc1\n",
	{ audit: true, js: true },
);

batch.test(
	"swap a ref enum",
	`
mv struct Ow {
	mv string s
}
mv enum En {
	case none
	case of(string s)
}
func h = (ref En s) {
	const old = mv s swap En.none
	const n = match old {
		case .none -> "n"
		case .of(v) -> v
	}
	Console.write_line("\\{n}")
}

var b = En.of("q\\{1}")
h(ref b)
h(ref b)
`,
	"ref_param_swaps_c4",
	"q1\nn\n",
	{ audit: true, js: true },
);

batch.test(
	"swap a ref list",
	`
mv struct Ow {
	mv string s
}
mv enum En {
	case none
	case of(string s)
}
func h = (ref List<int> s) {
	const old = mv s swap List<int>()
	Console.write_line("\\{old.length} \\{s.length}")
}

var b = List<int>()
b.push(2)
h(ref b)
Console.write_line("\\{b.length}")
`,
	"ref_param_swaps_c7",
	"1 0\n0\n",
	{ audit: true, js: true },
);

batch.test(
	"swaps in arguments and loops",
	`
mv struct Ow {
	mv string s
}
func take = (mv string a, out int) => a.length
func give = (mv Ow a, mv out Ow) => mv a
func f = (ref string s, ref Ow o, int n) {
	if n > 0 {
		const a = take(mv s swap "n\\{n}") + 1
		Console.write_line("\\{a} \\{s}")
	}
	for i of 0 .. 2 {
		var old = mv s swap "i\\{i}"
		old += "?"
		Console.write_line("\\{old} \\{s}")
	}
	const g = give(mv o swap Ow("g\\{n}"))
	Console.write_line("\\{g.s} \\{o.s}")
	var h = Ow("h")
	h = mv o swap Ow("h\\{n}")
	Console.write_line("\\{h.s} \\{o.s}")
}

var a = "lit"
var b = Ow("b")
f(ref a, ref b, 1)
f(ref a, ref b, 0)
Console.write_line("\\{a} \\{b.s}")
`,
	"ref_param_swaps_d1",
	"4 n1\nn1? i0\ni0? i1\nb g1\ng1 h1\ni1? i0\ni0? i1\nh1 g0\ng0 h0\ni1 h0\n",
	{ audit: true, js: true },
);

batch.test(
	"swap locals and fields in arguments",
	`
mv struct Ow {
	mv string s
	var float f
}
func take = (mv string a, out int) => a.length
func len2 = (mv Ow a, out string) => a.s + "!"
func half = (mv string a, out float) => 0.5
func f = (int n) {
	var t = "abc"
	const a = take(mv t swap "r\\{n}") + 1
	Console.write_line("\\{a} \\{t}")
	var o = Ow("oo\\{n}", 1.5)
	const b = take(mv o.s swap "z")
	Console.write_line("\\{b} \\{o.s} \\{o.f}")
	const c = len2(mv o swap Ow("new", 2.5))
	Console.write_line("\\{c} \\{o.s} \\{o.f}")
	const d = half(mv t swap "u")
	Console.write_line("\\{d} \\{t}")
	if n > 0 {
		take(mv t swap "if\\{n}")
	}
	Console.write_line(t)
}

f(1)
f(0)
`,
	"ref_param_swaps_h1",
	"4 r1\n3 z 1.5\nz! new 2.5\n0.5 u\nif1\n4 r0\n3 z 1.5\nz! new 2.5\n0.5 u\nu\n",
	{ audit: true, js: true },
);

batch.test(
	"swap a struct with no strings",
	`
mv struct Ow {
	mv string s
}
mv struct Pt {
	var int x
}
func take = (mv Pt p, out int) => p.x
func f = (ref Pt p) {
	const old = mv p swap Pt(7)
	Console.write_line("\\{old.x} \\{p.x}")
	const n = take(mv p swap Pt(8))
	Console.write_line("\\{n} \\{p.x}")
}

var a = Pt(1)
f(ref a)
Console.write_line("\\{a.x}")
`,
	"ref_param_swaps_j1",
	"1 7\n7 8\n8\n",
	{ audit: true, js: true },
);

batch.test(
	"swap copyable values",
	`
mv struct Ow {
	mv string s
}
struct Rec {
	var int x
}
func f = (ref Rec p, ref int k) {
	const old = mv p swap Rec(7)
	const j = mv k swap 5
	Console.write_line("\\{old.x} \\{p.x} \\{j} \\{k}")
}

var a = Rec(1)
var k = 3
f(ref a, ref k)
`,
	"ref_param_swaps_j2",
	"1 7 3 5\n",
	{ audit: true, js: true },
);

batch.test(
	"swap in a method",
	`
mv struct Ow {
	mv string s
}
mv struct Bx {
	mv string s
	func swap_out = (ref self, ref string t, out string) {
		const old = mv t swap "n"
		self.s = "in"
		return mv old
	}
}

var a = Bx("b\\{1}")
var t = "t\\{1}"
const r = a.swap_out(ref t)
Console.write_line("\\{r} \\{t} \\{a.s}")
`,
	"ref_param_swaps_j3",
	"t1 n in\n",
	{ audit: true, js: true },
);

batch.test(
	"swap locals of each kind",
	`
mv struct Ow {
	mv string s
}
mv enum En {
	case none
	case of(string s)
}
func f = (int n) {
	var t = "abc"
	const a = mv t swap "r\\{n}"
	Console.write_line("\\{a} \\{t}")
	var o = Ow("oo\\{n}")
	const b = mv o swap Ow("z")
	Console.write_line("\\{b.s} \\{o.s}")
	var i = 5
	const c = mv i swap 6
	Console.write_line("\\{c} \\{i}")
	var e = En.of("e\\{n}")
	const d = mv e swap En.none
	Console.write_line("\\{d == .none} \\{e == .none}")
	var Ow? q = Ow("q\\{n}")
	const w = mv q swap null
	Console.write_line("\\{w == null} \\{q == null}")
	const g = mv o.s swap "g\\{n}"
	Console.write_line("\\{g} \\{o.s}")
}

f(1)
`,
	"ref_param_swaps_k1",
	"abc r1\noo1 z\n5 6\nfalse true\nfalse true\nz g1\n",
	{ audit: true, js: true },
);

batch.test(
	"swap a ref enum in a constructor",
	`
mv enum En {
	case none
	case of(string s)
}
func name = (En e, out string) => match e {
	case .none -> "none"
	case .of(v) -> "of \\{v}"
}
mv struct M {
	mv string t
	mv En e
	func #init = (ref self, ref En e, int k) {
		self.t = name(e)
		self.e = mv e swap En.of("new\\{k}")
		match e {
			case .none { self.t = "?" }
			case .of(v) { Console.write_line(v) }
		}
		e = En.of("last\\{k}")
	}
}
func many = (int a, int _b, int _c, int _d, int _f, int _g, int _h, int _i, ref En e) {
	const old = mv e swap En.of("m\\{a}")
	Console.write_line("\\{name(old)} \\{name(e)}")
}

var e = En.of("a\\{1}")
const m = M(ref e, 3)
Console.write_line("\\{m.t} \\{name(m.e)} \\{name(e)}")
many(1, 2, 3, 4, 5, 6, 7, 8, ref e)
Console.write_line(name(e))
`,
	"ref_param_swaps_z7",
	"new3\nof a1 of a1 of last3\nof last3 of m1\nof m1\n",
	{ audit: true, js: true },
);

batch.test(
	"store to a ref enum",
	`
mv enum En {
	case none
	case of(string s)
}
func set = (ref En e, int k) {
	e = En.of("k\\{k}")
}
func clear = (ref En e) {
	const old = mv e
	e = En.none
	match old {
		case .none -> Console.write_line("none")
		case .of(v) -> Console.write_line(v)
	}
}

var e = En.of("a\\{1}")
set(ref e, 1)
set(ref e, 2)
match e {
	case .none -> Console.write_line("none")
	case .of(v) -> Console.write_line(v)
}
clear(ref e)
clear(ref e)
`,
	"ref_param_swaps_z8",
	"k2\nk2\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"a string assigned again after a move",
	`
func f = (int n) {
	var t = "a\\{n}"
	var u = mv t
	t = "b\\{n}"
	Console.write_line("\\{u} \\{t}")
	var v = "c\\{n}"
	var string w = mv v
	v = "d\\{n}"
	Console.write_line("\\{w} \\{v}")
}

f(1)
`,
	"ref_param_swaps_k4",
	"a1 b1\nc1 d1\n",
	{ audit: true, js: true },
);

test("a swap of a ref parameter that may not run", () => {
	const input = `
func take = (mv string a, out bool) => a.length > 0
func f = (ref string s, bool b) {
	if b && take(mv s swap "q") {
		s = "x"
	}
}
`;
	const errors = compile_module(input);
	expect(errors.map((e) => e.code)).toEqual(["swap_of_ref_in_expression"]);
});

batch.test(
	"a var of a ref string is a copy",
	`
func f = (ref string s) {
	var t = s
	s = "x\\{1}"
	var old = mv t
	old += "?"
	Console.write_line("\\{old} \\{s}")
}

var a = "lit"
f(ref a)
f(ref a)
`,
	"ref_param_swaps_var",
	"lit? x1\nx1? x1\n",
	{ audit: true, js: true },
);

batch.test(
	"a big struct assigned again in a function returning a small one",
	`
mv struct Big {
	var int a = 1
	var int b = 2
	var int c = 3
	var int d = 4
	var int e = 5
	var int f = 6
	var int g = 7
	var int h = 8
}
struct Small {
	var int x = 0
}
func build = (out Small) {
	var local = Big()
	local.h = 5
	const t = mv local
	local = Big()
	var r = Small()
	r.x = t.h + local.h
	return r
}
func caller = () {
	const s = build()
	Console.write_line("\\{s.x}")
}

caller()
`,
	"ref_param_swaps_sret",
	"13\n",
	{ audit: true, js: true },
);
