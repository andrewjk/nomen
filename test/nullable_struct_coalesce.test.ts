import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("nullable_struct_coalesce");

// `??` on a nullable struct, and copies of one. Run under --audit.
batch.test(
	"a plain struct",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func pt = (int n, out Pt?) {
	if n > 0 {
		return Pt(n, n)
	}
	return null
}
func f = (int n) {
	const a = pt(n)
	const p = a ?? Pt(9, 9)
	Console.write_line("\\{p.y}")
}
f(1)
f(0)
`,
	"plain",
	"1\n9\n",
	{ audit: true, js: true },
);

batch.test(
	"an owning struct moves",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func f = (int n) {
	const a = ow(n)
	const p = mv a ?? Ow("d\\{n}")
	Console.write_line("\\{p.s}")
}
f(1)
f(0)
`,
	"move",
	"o1\nd0\n",
	{ audit: true, js: true },
);

batch.test(
	"a fallback that moves",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func f = (int n) {
	const d = Ow("d\\{n}")
	const p = ow(n) ?? mv d
	Console.write_line("\\{p.s}")
}
f(1)
f(0)
`,
	"move_fallback",
	"o1\nd0\n",
	{ audit: true, js: true },
);

batch.test(
	"both sides move",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func f = (int n) {
	const d = Ow("d\\{n}")
	const a = ow(n)
	const p = mv a ?? mv d
	Console.write_line("\\{p.s}")
}
f(1)
f(0)
`,
	"move_both",
	"o1\nd0\n",
	{ audit: true, js: true },
);

batch.test(
	"an if on the left",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func pt = (int n, out Pt?) {
	if n > 0 {
		return Pt(n, n)
	}
	return null
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func f = (int n) {
	const p = (if n > 0 -> ow(1) else -> ow(0)) ?? Ow("d\\{n}")
	Console.write_line("\\{p.s}")
	const q = (if n > 0 -> Ow("q\\{n}") else -> null) ?? Ow("e\\{n}")
	Console.write_line("\\{q.s}")
	const r = (if n > 0 -> pt(n) else -> null) ?? Pt(7, 8)
	Console.write_line("\\{r.y}")
}
f(1)
f(0)
`,
	"branch",
	"o1\nq1\n1\nd0\ne0\n8\n",
	{ audit: true, js: true },
);

batch.test(
	"an if compared with null",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func pt = (int n, out Pt?) {
	if n > 0 {
		return Pt(n, n)
	}
	return null
}
func f = (int n) {
	Console.write_line("\\{(if n > 0 -> pt(1) else -> pt(0)) == null} \\{(if n > 0 -> Pt(1, 2) else -> null) != null}")
}
f(1)
f(0)
`,
	"branch_null",
	"false true\ntrue false\n",
	{ audit: true, js: true },
);

batch.test(
	"plain structs in variables",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func pt = (int n, out Pt?) {
	if n > 0 {
		return Pt(n, n)
	}
	return null
}
func f = (int n) {
	const a = pt(n)
	const d = Pt(3, 4)
	const b = a ?? d
	const c = pt(n) ?? d
	var e = d
	e = a ?? d
	Console.write_line("\\{b.y} \\{c.y} \\{e.y} \\{(a ?? d).y}")
}
f(1)
f(0)
`,
	"vars",
	"1 1 1 1\n4 4 4 4\n",
	{ audit: true, js: true },
);

batch.test(
	"a borrowed argument",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func len = (Ow a, out int) => a.s.length
func f = (int n) {
	const a = ow(n)
	const d = Ow("ddd")
	Console.write_line("\\{len(a ?? d)}")
}
f(1)
f(0)
`,
	"borrow_arg",
	"2\n3\n",
	{ audit: true, js: true },
);

batch.test(
	"a null test and mv",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}

func f = (int n) {
	const a = ow(n)
	const p = if a != null -> mv a else -> Ow("z\\{n}")
	Console.write_line("\\{p.s}")
}
f(1)
f(0)
`,
	"if_mv",
	"o1\nz0\n",
	{ audit: true, js: true },
);

batch.test(
	"a returned mv",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func pick = (mv Ow? a, mv out Ow) => if a != null -> mv a else -> Ow("k")
func f = (int n) {
	const p = pick(ow(n))
	Console.write_line("\\{p.s}")
}
f(1)
f(0)
`,
	"ret_mv",
	"o1\nk\n",
	{ audit: true, js: true },
);

batch.test(
	"fields",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func pt = (int n, out Pt?) {
	if n > 0 {
		return Pt(n, n)
	}
	return null
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func len = (Ow a, out int) => a.s.length
mv struct Hold {
	mv Ow? o
	var Pt? p
	func get = (self, out int) {
		const q = self.p ?? Pt(5, 6)
		return q.y
	}
	func l = (self, out int) {
		const d = Ow("ddd")
		return len(self.o ?? d)
	}
}
func f = (int n) {
	var h = Hold(ow(n), pt(n))
	Console.write_line("\\{h.get()} \\{h.l()}")
}
f(1)
f(0)
`,
	"fields",
	"1 2\n6 3\n",
	{ audit: true, js: true },
);

batch.test(
	"a chain",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func len = (Ow a, out int) => a.s.length
func f = (int n) {
	const a = ow(n)
	const b = ow(0)
	const p = mv a ?? mv b ?? Ow("z")
	Console.write_line("\\{p.s}")
	const d = Ow("ddd")
	const c = ow(n)
	Console.write_line("\\{len(c ?? d)} \\{(c ?? d).s}")
}
f(1)
f(0)
`,
	"chain",
	"o1\n2 o1\nz\n3 ddd\n",
	{ audit: true, js: true },
);

batch.test(
	"a mv argument",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func f = (int n) {
	const a = ow(n)
	var l = List<Ow>()
	l.push(mv a ?? Ow("l\\{n}"))
	Console.write_line("\\{l.at(0).s}")
}
f(1)
f(0)
`,
	"mv_arg",
	"o1\nl0\n",
	{ audit: true, js: true },
);

batch.test(
	"copies of null variables",
	`
struct Pt {
	var int x
	var int y
}
mv struct Ow {
	mv string s
}
func pt = (int n, out Pt?) {
	if n > 0 {
		return Pt(n, n)
	}
	return null
}
func io = (int n, out int?) {
	if n > 0 {
		return 0
	}
	return null
}
func par = (int? a, Pt? c) {
	const b = a
	const d = c
	Console.write_line("\\{b == null} \\{d == null}")
}
func f = (int n) {
	const a = io(n)
	const b = a
	const c = pt(n)
	const d = c
	const Pt? e = c
	const int? g = a
	Console.write_line("\\{b == null} \\{d == null} \\{e == null} \\{g == null}")
	par(a, c)
}
f(1)
f(0)
`,
	"copies",
	"false false false false\nfalse false\ntrue true true true\ntrue true\n",
	{ audit: true, js: true },
);

test("an owning struct needs mv", () => {
	const source = `mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func len = (Ow a, out int) => a.s.length
const a = ow(1)
const b = Ow("b")
const c = a ?? Ow("c")
const d = ow(0) ?? b
const e = len(a ?? Ow("e"))
const f = if a != null -> a else -> Ow("f")`;
	const parsed = parse_with_imports(source);
	expect(parsed.errors.map((e) => e.message)).toEqual([
		"cannot copy 'Ow' by value — it owns heap resources; use 'mv a'",
		"cannot copy 'Ow' by value — it owns heap resources; use 'mv b'",
		"cannot copy 'Ow' by value — it owns heap resources; use 'mv a'",
		"cannot copy 'Ow' by value — it owns heap resources; use 'mv' to transfer it, or .copy() for a deep copy",
	]);
});
