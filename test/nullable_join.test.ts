import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("nullable_join");

// `if`/`switch`/`match` expressions with an arm that is or can be null. Run
// under --audit.
batch.test(
	"an int",
	`
func mk = (int n, out int) => n + 100
func f1 = (int a, out int?) => if a > 0 -> mk(a) else -> null
func f2 = (int a, out int?) => if a > 0 -> null else -> mk(a)
func f3 = (int a, out int?) {
	return switch {
		case a > 5 -> mk(a)
		case a > 0 -> null
		case _ -> mk(1)
	}
}
func f4 = (int a, out int?) {
	const int? r = if a > 0 -> mk(a) else -> null
	return r
}
func f5 = (int a, out int?) {
	var int? r = null
	r = if a > 0 -> mk(a) else -> null
	return r
}
func f6 = (int a, out int?) {
	const r = if a > 0 -> f1(a) else -> null
	return r
}
func f7 = (int a, out int?) => if a > 0 -> f1(a - 1) else -> mk(9)
func f8 = (int a, out int?) {
	return if a > 0 -> if a > 5 -> mk(a) else -> null else -> mk(7)
}
func f9 = (int a, out int?) => if a > 0 -> mk(a) else -> mk(8)
func show = (int? x) {
	if x == null {
		Console.write_line("null")
		return
	}
	Console.write_line("\\{x}")
}
for i of 0..2 {
	const n = i * 8
	show(f1(n))
	show(f2(n))
	show(f3(n))
	show(f3(3))
	show(f4(n))
	show(f5(n))
	show(f6(n))
	show(f7(n))
	show(f7(1))
	show(f8(n))
	show(f8(3))
	show(f9(n))
}
`,
	"int",
	"null\n100\n101\nnull\nnull\nnull\nnull\n109\nnull\n107\nnull\n108\n108\nnull\n108\nnull\n108\n108\n108\n107\nnull\n108\nnull\n108\n",
	{ audit: true, js: true },
);

batch.test(
	"a string",
	`
func mk = (int n, out string) => "s\\{n}"
func f1 = (int a, out string?) => if a > 0 -> mk(a) else -> null
func f2 = (int a, out string?) => if a > 0 -> null else -> mk(a)
func f3 = (int a, out string?) {
	return switch {
		case a > 5 -> mk(a)
		case a > 0 -> null
		case _ -> mk(1)
	}
}
func f4 = (int a, out string?) {
	const string? r = if a > 0 -> mk(a) else -> null
	return r
}
func f5 = (int a, out string?) {
	var string? r = null
	r = if a > 0 -> mk(a) else -> null
	return r
}
func f6 = (int a, out string?) {
	const r = if a > 0 -> f1(a) else -> null
	return r
}
func f7 = (int a, out string?) => if a > 0 -> f1(a - 1) else -> mk(9)
func f8 = (int a, out string?) {
	return if a > 0 -> if a > 5 -> mk(a) else -> null else -> mk(7)
}
func f9 = (int a, out string?) => if a > 0 -> mk(a) else -> mk(8)
func show = (string? x) {
	if x == null {
		Console.write_line("null")
		return
	}
	Console.write_line(x)
}
for i of 0..2 {
	const n = i * 8
	show(f1(n))
	show(f2(n))
	show(f3(n))
	show(f3(3))
	show(f4(n))
	show(f5(n))
	show(f6(n))
	show(f7(n))
	show(f7(1))
	show(f8(n))
	show(f8(3))
	show(f9(n))
}
`,
	"string",
	"null\ns0\ns1\nnull\nnull\nnull\nnull\ns9\nnull\ns7\nnull\ns8\ns8\nnull\ns8\nnull\ns8\ns8\ns8\ns7\nnull\ns8\nnull\ns8\n",
	{ audit: true, js: true },
);

batch.test(
	"a struct",
	`
struct Pt { var int x }
func mk = (int n, out Pt) => Pt(n)
func f1 = (int a, out Pt?) => if a > 0 -> mk(a) else -> null
func f2 = (int a, out Pt?) => if a > 0 -> null else -> mk(a)
func f3 = (int a, out Pt?) {
	return switch {
		case a > 5 -> mk(a)
		case a > 0 -> null
		case _ -> mk(1)
	}
}
func f4 = (int a, out Pt?) {
	const Pt? r = if a > 0 -> mk(a) else -> null
	return r
}
func f5 = (int a, out Pt?) {
	var Pt? r = null
	r = if a > 0 -> mk(a) else -> null
	return r
}
func f6 = (int a, out Pt?) {
	const r = if a > 0 -> f1(a) else -> null
	return r
}
func f7 = (int a, out Pt?) => if a > 0 -> f1(a - 1) else -> mk(9)
func f8 = (int a, out Pt?) {
	return if a > 0 -> if a > 5 -> mk(a) else -> null else -> mk(7)
}
func f9 = (int a, out Pt?) => if a > 0 -> mk(a) else -> mk(8)
func show = (Pt? x) {
	if x == null {
		Console.write_line("null")
		return
	}
	Console.write_line("\\{x.x}")
}
for i of 0..2 {
	const n = i * 8
	show(f1(n))
	show(f2(n))
	show(f3(n))
	show(f3(3))
	show(f4(n))
	show(f5(n))
	show(f6(n))
	show(f7(n))
	show(f7(1))
	show(f8(n))
	show(f8(3))
	show(f9(n))
}
`,
	"struct",
	"null\n0\n1\nnull\nnull\nnull\nnull\n9\nnull\n7\nnull\n8\n8\nnull\n8\nnull\n8\n8\n8\n7\nnull\n8\nnull\n8\n",
	{ audit: true, js: true },
);

batch.test(
	"a mv struct",
	`
mv struct Pt { mv string x }
func mk = (int n, out Pt) => Pt("p\\{n}")
func f1 = (int a, out Pt?) => if a > 0 -> mk(a) else -> null
func f2 = (int a, out Pt?) => if a > 0 -> null else -> mk(a)
func f3 = (int a, out Pt?) {
	return switch {
		case a > 5 -> mk(a)
		case a > 0 -> null
		case _ -> mk(1)
	}
}
func f4 = (int a, out Pt?) {
	const Pt? r = if a > 0 -> mk(a) else -> null
	return r
}
func f5 = (int a, out Pt?) {
	var Pt? r = null
	r = if a > 0 -> mk(a) else -> null
	return r
}
func f6 = (int a, out Pt?) {
	const r = if a > 0 -> f1(a) else -> null
	return r
}
func f7 = (int a, out Pt?) => if a > 0 -> f1(a - 1) else -> mk(9)
func f8 = (int a, out Pt?) {
	return if a > 0 -> if a > 5 -> mk(a) else -> null else -> mk(7)
}
func f9 = (int a, out Pt?) => if a > 0 -> mk(a) else -> mk(8)
func show = (Pt? x) {
	if x == null {
		Console.write_line("null")
		return
	}
	Console.write_line(x.x)
}
for i of 0..2 {
	const n = i * 8
	show(f1(n))
	show(f2(n))
	show(f3(n))
	show(f3(3))
	show(f4(n))
	show(f5(n))
	show(f6(n))
	show(f7(n))
	show(f7(1))
	show(f8(n))
	show(f8(3))
	show(f9(n))
}
`,
	"mv_struct",
	"null\np0\np1\nnull\nnull\nnull\nnull\np9\nnull\np7\nnull\np8\np8\nnull\np8\nnull\np8\np8\np8\np7\nnull\np8\nnull\np8\n",
	{ audit: true, js: true },
);

batch.test(
	"a caught error becomes null",
	`
mv struct Pt {
	mv string x
}
mv enum En {
	case a(string s)
	case b
}
enum Co {
	case red
	case blue
}
mv error Bad {
	case oops
	case why(string s)
}
mv struct Holder {
	var int? n
	mv Pt? p
}
func parse = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("bad\\{n}")
	}
	return Pt("v\\{n}")
}
func num = (int n, out int ! Bad) {
	if n < 0 {
		return .oops
	}
	return n
}
func g = (int n, out Pt?) => try parse(n) catch { case _ -> null }
const b = g(-1)
Console.write_line(if b != null -> "yes" else -> "no")
const a = g(3)
if a != null {
	Console.write_line(a.x)
}
`,
	"catch",
	"no\nv3\n",
	{ audit: true, js: true },
);

batch.test(
	"a matched error becomes null",
	`
mv struct Pt {
	mv string x
}
mv enum En {
	case a(string s)
	case b
}
enum Co {
	case red
	case blue
}
mv error Bad {
	case oops
	case why(string s)
}
mv struct Holder {
	var int? n
	mv Pt? p
}
func parse = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("bad\\{n}")
	}
	return Pt("v\\{n}")
}
func num = (int n, out int ! Bad) {
	if n < 0 {
		return .oops
	}
	return n
}
func g = (int n, out int?) => match num(n) {
	case .ok(v) -> v
	case .fail(_) -> null
}
func h = (int n, out int?) => try num(n) catch { case _ -> null }
Console.write_line("\\{g(1) ?? -1} \\{g(-3) ?? -1} \\{h(0) ?? -1} \\{h(-3) ?? -1}")
`,
	"match",
	"1 -1 0 -1\n",
	{ audit: true, js: true },
);

batch.test(
	"an array",
	`
mv struct Pt {
	mv string x
}
mv enum En {
	case a(string s)
	case b
}
enum Co {
	case red
	case blue
}
mv error Bad {
	case oops
	case why(string s)
}
mv struct Holder {
	var int? n
	mv Pt? p
}
func parse = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("bad\\{n}")
	}
	return Pt("v\\{n}")
}
func num = (int n, out int ! Bad) {
	if n < 0 {
		return .oops
	}
	return n
}
func g = (int n, out Array<int>?) => if n > 0 -> [n, 2] else -> null
func h = (int n, out Array<int>?) => if n > 0 -> null else -> [n, 2]
const a = g(5)
if a != null {
	Console.write_line("\\{a.length}")
}
Console.write_line("\\{g(0) == null} \\{h(0) == null} \\{h(1) == null}")
`,
	"array",
	"2\ntrue false true\n",
	{ audit: true, js: true },
);

batch.test(
	"an enum, and a shorthand case after null",
	`
mv struct Pt {
	mv string x
}
mv enum En {
	case a(string s)
	case b
}
enum Co {
	case red
	case blue
}
mv error Bad {
	case oops
	case why(string s)
}
mv struct Holder {
	var int? n
	mv Pt? p
}
func parse = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("bad\\{n}")
	}
	return Pt("v\\{n}")
}
func num = (int n, out int ! Bad) {
	if n < 0 {
		return .oops
	}
	return n
}
func g = (int n, out Co?) => if n > 0 -> Co.red else -> null
func h = (int n, out Co?) => if n > 0 -> null else -> .blue
Console.write_line("\\{g(5) == null} \\{g(0) == null} \\{h(0) == .blue} \\{h(1) == null}")
`,
	"enum",
	"false true true true\n",
	{ audit: true, js: true },
);

batch.test(
	"arguments, fields and inferred variables",
	`
mv struct Pt {
	mv string x
}
mv enum En {
	case a(string s)
	case b
}
enum Co {
	case red
	case blue
}
mv error Bad {
	case oops
	case why(string s)
}
mv struct Holder {
	var int? n
	mv Pt? p
}
func parse = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("bad\\{n}")
	}
	return Pt("v\\{n}")
}
func num = (int n, out int ! Bad) {
	if n < 0 {
		return .oops
	}
	return n
}
func show = (int? n) {
	Console.write_line("\\{n ?? -1}")
}
for i of 0..2 {
	show(if i > 0 -> i else -> null)
	show(if i > 0 -> null else -> i)
	const r = if i > 0 -> i else -> null
	show(r)
	const h = Holder(if i > 0 -> i else -> null, if i > 0 -> Pt("h\\{i}") else -> null)
	show(h.n)
	Console.write_line("\\{h.p == null}")
	var k = Holder(null, null)
	k.n = if i > 0 -> i else -> null
	k.p = if i > 0 -> Pt("k\\{i}") else -> null
	show(k.n)
	Console.write_line("\\{k.p == null}")
}
`,
	"places",
	"-1\n0\n-1\n-1\ntrue\n-1\ntrue\n1\n-1\n1\n1\nfalse\n1\nfalse\n",
	{ audit: true, js: true },
);

batch.test(
	"arms that are nullable themselves",
	`
mv struct Pt {
	mv string x
}
mv enum En {
	case a(string s)
	case b
}
enum Co {
	case red
	case blue
}
mv error Bad {
	case oops
	case why(string s)
}
mv struct Holder {
	var int? n
	mv Pt? p
}
func parse = (int n, out Pt ! Bad) {
	if n < 0 {
		return .why("bad\\{n}")
	}
	return Pt("v\\{n}")
}
func num = (int n, out int ! Bad) {
	if n < 0 {
		return .oops
	}
	return n
}
func g = (int n, int? m, out int?) => if n > 0 -> n else -> m
func h = (int n, int? m, out int?) => if n > 0 -> m else -> n
Console.write_line("\\{g(1, null) ?? -1} \\{g(0, null) ?? -1} \\{g(0, 7) ?? -1} \\{h(1, null) ?? -1} \\{h(1, 5) ?? -1} \\{h(0, 7) ?? -1}")
`,
	"arms",
	"1 -1 7 -1 5 0\n",
	{ audit: true, js: true },
);

batch.test(
	"nullable fields and chains, returned and joined",
	`
struct Pt {
	var int x
}
struct Hd {
	var Pt? p
	var int? n
}
func p1 = (Pt? p, out Pt?) => p
func p2 = (Hd h, out Pt?) => h.p
func p3 = (Hd h, int a, out Pt?) => if a > 0 -> h.p else -> null
func p4 = (Pt? p, int a, out Pt?) => if a > 0 -> p else -> null
func p5 = (Pt? p, int a, out int?) => if a > 0 -> p?.x else -> null
func p6 = (Hd h, int a, out int?) => if a > 0 -> h.n else -> 3
func p7 = (Pt? p, int a, out int?) {
	const r = if a > 0 -> p?.x else -> null
	return r
}
const e = Hd(null, null)
const f = Hd(Pt(4), 5)
Console.write_line("\\{p1(null) == null} \\{p1(Pt(1)) == null}")
Console.write_line("\\{p2(e) == null} \\{p2(f) == null}")
Console.write_line("\\{p3(e, 1) == null} \\{p3(f, 1) == null} \\{p3(f, 0) == null}")
Console.write_line("\\{p4(null, 1) == null} \\{p4(f.p, 1) == null} \\{p4(f.p, 0) == null}")
Console.write_line("\\{p5(null, 1) ?? -1} \\{p5(Pt(6), 1) ?? -1} \\{p5(Pt(6), 0) ?? -1}")
Console.write_line("\\{p6(e, 1) ?? -1} \\{p6(f, 1) ?? -1} \\{p6(f, 0) ?? -1}")
Console.write_line("\\{p7(null, 1) ?? -1} \\{p7(Pt(6), 1) ?? -1} \\{p7(Pt(6), 0) ?? -1}")
`,
	"fields",
	"true false\ntrue false\ntrue false true\ntrue false true\n-1 6 -1\n-1 5 3\n-1 6 -1\n",
	{ audit: true, js: true },
);

batch.test(
	"a nullable struct variable, returned",
	`
struct Pt {
	var int x
}
func f = (int a, out Pt?) {
	var Pt? r = null
	if a > 0 {
		r = Pt(a)
	}
	return r
}
Console.write_line("\\{f(0) == null} \\{f(1) == null}")
`,
	"returned",
	"true false\n",
	{ audit: true, js: true },
);

batch.test(
	"a nullable struct field, copied and passed",
	`
struct Pt {
	var int x
}
struct Hd {
	var Pt? p
}
func show = (Pt? p) {
	Console.write_line(if p == null -> "null" else -> "pt")
}
const f = Hd(Pt(4))
const q = f.p
show(q)
show(f.p)
if f.p != null {
	Console.write_line("\\{f.p.x}")
}
const a = f.p ?? Pt(9)
Console.write_line("\\{a.x}")
`,
	"field_read",
	"pt\npt\n4\n4\n",
	{ audit: true, js: true },
);

batch.test(
	"a result whose value is nullable",
	`
error Bad {
	case oops
}
func g = (int n, out int? ! Bad) {
	if n > 5 {
		return .oops
	}
	return if n > 0 -> null else -> n
}
func h = (int n, out int? ! Bad) => if n > 0 -> n else -> null
for i of 0..2 {
	match g(i) {
		case .ok(v) -> Console.write_line("\\{v ?? -1}")
		case .fail(_) -> Console.write_line("fail")
	}
	match h(i) {
		case .ok(v) -> Console.write_line("\\{v ?? -1}")
		case .fail(_) -> Console.write_line("fail")
	}
}
`,
	"result",
	"0\n-1\n-1\n1\n",
	{ audit: true, js: true },
);

batch.test(
	"an operand of ?? or a null test",
	`
func o = (int n, out int?) {
	if n > 0 {
		return n
	}
	return null
}
func f = (int n, out bool) => (if n > 0 -> n else -> null) == null
func g = (int n, out int) => (if n > 0 -> n else -> null) ?? 7
func h = (int n, out int) => (if n > 0 -> null else -> n) ?? 7
func m = (int n, out string) => (if n > 0 -> "s\\{n}" else -> null) ?? "none"
func sw = (int n, out int) => (switch {
	case n == 1 -> 0
	case n == 2 -> null
	case _ -> 5
}) ?? 9
func fl = (int n, out float) => (if n > 0 -> 0.0 else -> null) ?? 1.5
func bo = (int n, out bool) => (if n > 0 -> false else -> null) ?? true
func cmp = (int n, int k, out bool) => (if n > 0 -> 0 else -> null) == (if k > 0 -> 0 else -> null)
const int a = (if g(0) > 0 -> null else -> 1) ?? 5
Console.write_line("\\{f(1)} \\{f(0)} \\{g(1)} \\{g(0)} \\{h(1)} \\{h(0)} \\{a}")
Console.write_line("\\{m(1)} \\{m(0)} \\{(if o(1) != null -> o(1) else -> o(0)) == null}")
var i = 0
while i < 2 {
	Console.write_line("\\{fl(i)} \\{bo(i)}")
	i += 1
}
Console.write_line("\\{sw(1)} \\{sw(2)} \\{sw(3)} \\{cmp(1, 1)} \\{cmp(0, 1)} \\{cmp(0, 0)}")
`,
	"operand",
	"false true 1 7 7 0 5\ns1 none false\n1.5 true\n0.0 false\n0 9 5 true false true\n",
	{ audit: true, js: true },
);

batch.test(
	"compared with a value",
	`
func o = (int n, out int?) {
	if n > 0 {
		return n
	}
	return null
}
const n = 1
const a = o(1)
const z = o(0)
Console.write_line("\\{(if n > 0 -> 1 else -> null) == 1} \\{1 == (if n > 0 -> null else -> 1)} \\{(if n > 0 -> 1 else -> null) != a} \\{z == (if n > 0 -> null else -> 1)}")
Console.write_line("\\{(if n > 0 -> 1 else -> null) == o(1)} \\{o(0) == (if n > 0 -> null else -> 1)}")
`,
	"compare",
	"true false false true\ntrue true\n",
	{ audit: true, js: true },
);

test("a null arm where a value is wanted", () => {
	const source = `func f = (int n, out int) => if n > 0 -> n else -> null
func g = (int n, out int) => if n > 0 -> null else -> n
const int r = if f(1) > g(1) -> 1 else -> null
Console.write_line("\\{r}")`;
	const parsed = parse_with_imports(source);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"Type mismatch in return: null (expected int)",
		"Type mismatch in return: null (expected int)",
		"Type mismatch in return: null (expected int)",
	]);
});

test("a null arm in an argument or an operand", () => {
	const source = `func id = (int n, out int) => n
const n = id(1)
const a = id(if n > 0 -> 1 else -> null)
const b = 1 + (if n > 0 -> 1 else -> null)`;
	const parsed = parse_with_imports(source);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"Type mismatch in param: int? (expected int)",
		"'+' needs a value, but the 'if' may be null --> coalesce it first with '??'",
	]);
});
