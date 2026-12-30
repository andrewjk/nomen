import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("func_value_params");

// Nullable and `mv` parameters (and nullable results) of function values: a
// call through a value passes them exactly as a direct call does. Run under
// --audit.
const pre = `
error Bad {
	case no
}

mv struct Out {
	var int code
	mv string text
}

func get = (int n, out Out ! Bad) {
	if n < 0 {
		return .no
	}
	return Out(n, "v\\{n}")
}
func words = (int n, out List<string> ! Bad) {
	if n < 0 {
		return .no
	}
	var a = List<string>()
	a.push("w\\{n}")
	return a
}
func str = (int n, out string ! Bad) {
	if n < 0 {
		return .no
	}
	return "s\\{n}"
}
`;
const post = `
show(4)
show(-4)
`;

batch.test(
	"a nullable struct parameter",
	pre +
		`
struct Pt {
	var int x
	var int y
}
func ap = (func (Pt?, out int) f, Pt? p, out int) {
	return f(p)
}
func gx = (Pt? p, out int) => if p != null -> p.x else -> -1
func show = (int n) {
	const f = gx
	const Pt? a = Pt(n, 2)
	const Pt? b = null
	Console.write_line("\\{f(a)} \\{f(b)} \\{f(null)} \\{f(Pt(n, 5))}")
	Console.write_line("\\{ap(gx, a)} \\{ap(gx, b)} \\{ap(gx, null)} \\{ap(gx, Pt(8, 5))}")
	const p = Pt(3, n)
	Console.write_line("\\{f(p)} \\{ap(gx, p)}")
}
` +
		post,
	"func_value_params_fa_nullstruct",
	"4 -1 -1 4\n4 -1 -1 8\n3 3\n-4 -1 -1 -4\n-4 -1 -1 8\n3 3\n",
	{ audit: true, js: true },
);

batch.test(
	"a nullable int parameter",
	pre +
		`
func ap = (func (int?, out int) f, int? p, out int) => f(p)
func gx = (int? p, out int) => p ?? -1
func show = (int n) {
	const f = gx
	const int? a = n
	const int? b = null
	Console.write_line("\\{f(a)} \\{f(b)} \\{f(null)} \\{f(5)} \\{f(n)}")
	Console.write_line("\\{ap(gx, a)} \\{ap(gx, b)} \\{ap(gx, null)} \\{ap(gx, 6)}")
}
` +
		post,
	"func_value_params_fb_nullint",
	"4 -1 -1 5 4\n4 -1 -1 6\n-4 -1 -1 5 -4\n-4 -1 -1 6\n",
	{ audit: true, js: true },
);

batch.test(
	"a nullable string parameter",
	pre +
		`
func ap = (func (string?, out string) f, string? p, out string) => f(p)
func gx = (string? p, out string) => p ?? "none"
func show = (int n) {
	const f = gx
	const string? a = "a\\{n}"
	const string? b = null
	Console.write_line("\\{f(a)} \\{f(b)} \\{f(null)} \\{f("lit")} \\{f("i\\{n}")}")
	Console.write_line("\\{ap(gx, a)} \\{ap(gx, b)} \\{ap(gx, null)} \\{ap(gx, "x\\{n}")}")
}
` +
		post,
	"func_value_params_fc_nullstr",
	"a4 none none lit i4\na4 none none x4\na-4 none none lit i-4\na-4 none none x-4\n",
	{ audit: true, js: true },
);

batch.test(
	"a mv struct parameter",
	pre +
		`
func ap = (func (mv Out, out int) f, int n, out int) {
	const o = Out(n, "ap\\{n}")
	return f(mv o) + f(Out(1, "t\\{n}"))
}
func eat = (mv Out o, out int) => o.code + o.text.length
func show = (int n) {
	const f = eat
	const o = Out(n, "o\\{n}")
	Console.write_line("\\{f(mv o)}")
	Console.write_line("\\{ap(eat, n)}")
}
` +
		post,
	"func_value_params_fd_mvstruct",
	"6\n10\n-1\n4\n",
	{ audit: true, js: true },
);

batch.test(
	"a mv string parameter",
	pre +
		`
func ap = (func (mv string, out string) f, int n, out string) {
	const s = "ap\\{n}"
	return f(mv s)
}
func eat = (mv string s, out string) => s + "!"
func show = (int n) {
	const f = eat
	const s = "s\\{n}"
	Console.write_line(f(mv s))
	Console.write_line(ap(eat, n))
}
` +
		post,
	"func_value_params_fe_mvstr",
	"s4!\nap4!\ns-4!\nap-4!\n",
	{ audit: true, js: true },
);

batch.test(
	"a mv list parameter",
	pre +
		`
func ap = (func (mv List<string>, out int) f, int n, out int) {
	var a = List<string>()
	a.push("ap\\{n}")
	return f(mv a)
}
func eat = (mv List<string> s, out int) => s.length
func show = (int n) {
	Console.write_line("\\{ap(eat, n)}")
}
` +
		post,
	"func_value_params_ff_mvlist",
	"1\n1\n",
	{ audit: true, js: true },
);

batch.test(
	"a mv argument on one path only",
	pre +
		`
func ap = (func (mv Out, out int) f, int n) {
	const o = Out(n, "ap\\{n}")
	const s = "k\\{n}"
	if n > 0 {
		Console.write_line("\\{f(mv o)}")
		return
	}
	Console.write_line("kept \\{o.text} \\{s}")
}
func eat = (mv Out o, out int) => o.code + o.text.length
func show = (int n) => ap(eat, n)
` +
		post,
	"func_value_params_fk_mvcond",
	"7\nkept ap-4 k-4\n",
	{ audit: true, js: true },
);

batch.test(
	"a lambda taking mv parameters",
	pre +
		`
func ap = (func (mv Out, mv string, out string) f, int n, out string) {
	const o = Out(n, "ap\\{n}")
	return f(mv o, "lit")
}
func show = (int n) {
	const k = "k\\{n}"
	Console.write_line(ap((o, s, out string) => o.text + s + k, n))
}
` +
		post,
	"func_value_params_fl_mvlam",
	"ap4litk4\nap-4litk-4\n",
	{ audit: true, js: true },
);

batch.test(
	"a mv result parameter",
	pre +
		`
func ap = (func (mv Out ! Bad, out string) f, int n, out string) {
	const r = get(n)
	return f(mv r)
}
func eat = (mv Out ! Bad r, out string) {
	const o = mv r !! Out(0, "none")
	return o.text.copy()
}
func show = (int n) => Console.write_line(ap(eat, n))
` +
		post,
	"func_value_params_fn_mvres",
	"v4\nnone\n",
	{ audit: true, js: true },
);

batch.test(
	"more slots than argument registers",
	pre +
		`
func ap = (func (int?, string, mv string, int?, int?, out string) f, int n, out string) {
	const s = "s\\{n}"
	return f(n, "a\\{n}", mv s, null, 7)
}
func gx = (int? a, string b, mv string c, int? d, int? e, out string) => "\\{a ?? -1} \\{b} \\{c} \\{d ?? -2} \\{e ?? -3}"
func show = (int n) {
	Console.write_line(ap(gx, n))
	const g = gx
	Console.write_line(g(null, "lit", "lit2", n, null))
}
` +
		post,
	"func_value_params_fi_many",
	"4 a4 s4 -2 7\n-1 lit lit2 4 -3\n-4 a-4 s-4 -2 7\n-1 lit lit2 -4 -3\n",
	{ audit: true, js: true },
);

batch.test(
	"a nullable parameter of a function field",
	pre +
		`
struct Cb {
	var func (int?, out int) f
}
func gx = (int? p, out int) => p ?? -1
func show = (int n) {
	const c = Cb(gx)
	Console.write_line("\\{c.f(n)} \\{c.f(null)}")
}
` +
		post,
	"func_value_params_fg_field",
	"4 -1\n-4 -1\n",
	{ audit: true, js: true },
);

batch.test(
	"a mv parameter of a function field",
	pre +
		`
struct Cb {
	var func (mv Out, string, out int) f
}
func eat = (mv Out o, string s, out int) => o.code + s.length
func show = (int n) {
	const c = Cb(eat)
	const o = Out(n, "q\\{n}")
	Console.write_line("\\{c.f(mv o, "ab\\{n}")} \\{c.f(Out(1, "t"), "x")}")
}
` +
		post,
	"func_value_params_fq_fieldmv",
	"7 2\n0 2\n",
	{ audit: true, js: true },
);

batch.test(
	"assigned, field and returned lambdas",
	pre +
		`
struct Cb {
	var func (mv Out, int?, out int) f
}
func eat = (mv Out o, int? k, out int) => 1
func mk = (int b, out func (mv Out, int?, out int)) {
	return (mv Out o, int? k, out int) => o.code + b + (k ?? 100)
}
func show = (int n) {
	var func (mv Out, int?, out int) f = eat
	f = (o, k, out int) => o.code + (k ?? 100)
	const o = Out(n, "z\\{n}")
	Console.write_line("\\{f(mv o, null)} \\{f(Out(1, "t"), n)}")
	var c = Cb(eat)
	c.f = (o, k, out int) => o.code + (k ?? 200)
	Console.write_line("\\{c.f(Out(n, "z\\{n}"), null)} \\{c.f(Out(1, "t"), n)}")
	var g = mk(3)
	Console.write_line("\\{g(Out(n, "z\\{n}"), null)} \\{g(Out(1, "t"), n)}")
}
` +
		post,
	"func_value_params_ft_assignlam",
	"104 5\n204 5\n107 8\n96 -3\n196 -3\n99 0\n",
	{ audit: true, js: true },
);

batch.test(
	"nullable results",
	pre +
		`
struct Pt {
	var int x
	var int y
}
struct Cb {
	var func (int, out Pt?) f
}
func gx = (int? a, out int?) {
	if a == null {
		return null
	}
	return a
}
func gp = (int a, out Pt?) {
	if a > 0 {
		return Pt(a, 1)
	}
	return null
}
func ap = (func (int?, out int?) f, int? n, out int?) => f(n)
func aq = (func (int, out Pt?) f, int n, out Pt?) => f(n)
func show = (int n) {
	const g = gx
	const x = g(n) ?? -9
	const y = g(null) ?? -9
	const z = ap(gx, n) ?? -9
	const w = ap(gx, null) ?? -9
	Console.write_line("\\{x} \\{y} \\{z} \\{w}")
	const h = gp
	const c = Cb(gp)
	const p = h(n) ?? Pt(-9, 0)
	const q = aq(gp, n) ?? Pt(-8, 0)
	const r = c.f(n) ?? Pt(-7, 0)
	Console.write_line("\\{p.x} \\{q.x} \\{r.x}")
	const s = h(n)
	if s != null {
		Console.write_line("some \\{s.x}")
	}
}
` +
		post,
	"func_value_params_fr_nullret",
	"4 -9 4 -9\n4 4 4\nsome 4\n-4 -9 -4 -9\n-9 -8 -7\n",
	{ audit: true, js: true },
);

function messages(body: string): string[] {
	return parse_with_imports(`${pre}${body}
pub func main = () {
	show(4)
}
`).errors.map((e) => e.message);
}

test("a mv or nullable parameter is part of the signature", () => {
	expect(
		messages(`
func ap = (func (Out, out int) f, int n, out int) => f(Out(n, "x"))
func eat = (mv Out o, out int) => o.code
func gx = (int? p, out int) => 1
func aq = (func (int, out int) f, out int) => f(1)
func show = (int n) {
	Console.write_line("\\{ap(eat, n)} \\{aq(gx)}")
}
`),
	).toEqual([
		"Function signature mismatch: parameter 1 is mv Out, expected Out",
		"Function signature mismatch: parameter 1 is int?, expected int",
	]);
});

batch.test(
	"returning a call's nullable scalar result",
	pre +
		`
func gx = (int? a, out int?) {
	Console.write_line("gx")
	if a == null {
		return null
	}
	return a
}
func ad = (int? n, out int?) => gx(n)
func show = (int n) {
	const x = ad(n) ?? -9
	Console.write_line("\\{x} \\{ad(null) ?? -9}")
}
` +
		post,
	"func_value_params_forward",
	"gx\ngx\n4 -9\ngx\ngx\n-4 -9\n",
	{ audit: true, js: true },
);

// The parameter is nearer than the function or the method: C passed on the
// function (which it called), or a method no one had built.
batch.test(
	"a func parameter named like a function or a method",
	`
mv struct Units {
	mv words = List<string>()

	pub func add = (ref self { words }, string label) {
		self.words.push(label.copy())
	}
}

func report = (int n) {
	Console.write_line("function \\{n}")
}

func walk = (int depth, func (int) report) {
	report(depth)
	if depth > 0 {
		walk(depth - 1, report)
	}
}

func fold = (int depth, func (int) add) {
	var func (int) next = report
	next(depth)
	next = add
	next(depth)
	if depth > 0 {
		fold(depth - 1, add)
	}
}

func apply = (int n, func (int) f) {
	f(n)
}

var units = Units()
units.add("a")
walk(1, (int n) => Console.write_line("parameter \\{n}"))
fold(1, (int n) => Console.write_line("added \\{n}"))
apply(5, report)
`,
	"func_value_params_shadow",
	"parameter 1\nparameter 0\nfunction 1\nadded 1\nfunction 0\nadded 0\nfunction 5\n",
	{ audit: true, js: true },
);
