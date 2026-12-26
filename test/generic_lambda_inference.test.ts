import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

const batch = output_batch("generic_lambda_inference");

const map_all = `
func map_all<T, U> = (List<T> xs, func (T x, out U) f, out List<U>) {
	var r = List<U>()
	for x of xs {
		r.push(f(x))
	}
	return r
}
`;
const apply = `
func apply<T, U> = (T x, func (T x, out U) f, out U) {
	return f(x)
}
`;

describe("type arguments from func arguments", () => {
	batch.test(
		"a lambda's result, a named function and a written signature",
		`${map_all}
func to_text = (int n, out string) {
	return "t\\{n}"
}
var a = List<int>()
a.push(2)
a.push(5)
const b = map_all(a, (x) => "n\\{x}")
const c = map_all(a, (x) => x * 2)
const d = map_all(a, to_text)
const e = map_all(a, (int x, out bool) => x > 3)
Console.write("\\{b.at_or_panic(1)} \\{c.at_or_panic(1)} \\{d.at_or_panic(1)} \\{e.at_or_panic(1)}")
`,
		"lambda_infer_basic",
		"n5 10 t5 true",
		{ js: true },
	);

	batch.test(
		"struct fields, struct results and captures",
		`${map_all}${apply}
mv struct Person {
	mv string name
	var int age
}
func pick<T> = (func (out T) f, out T) {
	return f()
}
var ps = List<Person>()
ps.push(Person("Ada", 36))
const names = map_all(ps, (p) => p.name)
const ages = map_all(ps, (p) => p.age)
const made = apply(3, (x) => Person("P\\{x}", x))
const list = apply(3, (x) => List<string>())
const suffix = "!"
const one = pick(() => "one\\{suffix}")
Console.write("\\{names.at_or_panic(0)} \\{ages.at_or_panic(0)} \\{made.name} \\{list.length} \\{one}")
`,
		"lambda_infer_structs",
		"Ada 36 P3 0 one!",
	);

	// Each lambda's result gives the next one its parameter type.
	batch.test(
		"chained and nested calls, inside a generic body too",
		`${apply}
func chain<A, B, C> = (A a, func (A x, out B) f, func (B x, out C) g, out C) {
	return g(f(a))
}
func shout<T> = (T x, out string) {
	return apply(x, (v) => "\\{v}!")
}
const c = chain(3, (x) => "a\\{x}", (y) => y.length)
const n = apply(4, (x) => apply(x, (y) => y + 1))
Console.write("\\{c} \\{n} \\{shout(5)} \\{shout("hi")}")
`,
		"lambda_infer_chain",
		"2 5 5! hi!",
	);

	batch.test(
		"generic methods",
		`
mv struct Bag<T> {
	var List<T> items = List<T>()
	func each<U> = (self, func (T x, out U) f, out List<U>) {
		var r = List<U>()
		for x of self.items {
			r.push(f(x))
		}
		return r
	}
}
var b = Bag<int>()
b.items.push(3)
const s = b.each((x) => x + 1)
const t = b.each((x) => "s\\{x}")
Console.write("\\{s.at_or_panic(0)} \\{t.at_or_panic(0)}")
`,
		"lambda_infer_methods",
		"4 s3",
	);

	const messages = (body: string) =>
		parse_program(`import System
${apply}
func half = (int x, out int?) {
	return null
}
pub func main = () {
	${body}
}
`).errors.map((e) => e.message);
	const ask =
		"Cannot infer 'U' for generic function apply — spell the type arguments, e.g. 'apply<..., ...>(...)'";

	test("a lambda with no result to use asks for the type arguments", () => {
		expect(messages("const r = apply(3, func (x) {\n\t\treturn x\n\t})")).toEqual([ask]);
		expect(messages('apply(3, (x) => Console.write_line("\\{x}"))')).toEqual([ask]);
	});

	test("an error in the lambda's body is reported once", () => {
		expect(messages("const r = apply(3, (x) => x.nope)")).toEqual(["Field not found: nope"]);
	});

	batch.test(
		"nullable and array results",
		`
import System
func apply<T, U> = (T x, func (T x, out U) f, out U) { return f(x) }
func make<U> = (func (out U) f, out U) { return f() }
mv struct Box2<T> {
	mv List<T> items
	func map<U> = (self, func (T x, out U) f, mv out List<U>) {
		var out_list = List<U>()
		for i of 0..self.items.length {
			out_list.push(f(self.items.at_or_panic(i)))
		}
		return out_list
	}
}
struct P {
	var int x
}
func words = (int n, mv out string[]) { return ["a\\{n}", "b\\{n}"] }
pub func main = () {
	const d = apply<int?, int>(null, (x) => x ?? 9)
	Console.write("\\{d} ")
	const e = apply<int?, int>(4, func (int? x, out int) { return x ?? 9 })
	Console.write("\\{e} ")
	const f = apply(4, func (int x, out string?) {
		if x > 3 {
			return "big\\{x}"
		}
		return null
	})
	Console.write("\\{f ?? "none"} ")
	const g = apply(4, words)
	Console.write("\\{g.length} \\{g.at_or(1, "?")} ")
	const h = make<int?>(() => null)
	Console.write("\\{h ?? 7} ")
	const k = apply<int, P?>(4, (x) => P(x))
	Console.write("\\{k?.x ?? 7} ")
	var b = Box2<int>(List<int>())
	b.items.push(1)
	b.items.push(2)
	const m = b.map<int?>((x) => if x > 1 -> x else -> null)
	Console.write("\\{m.length} \\{m.at_or_panic(0) ?? -1} \\{m.at_or_panic(1) ?? -1} ")
	const add = 10
	const n = apply<int, int?>(1, (x) => x + add)
	Console.write("\\{n ?? 0}")
}
`,
		"lambda_infer_wrapped",
		"9 4 big4 2 b4 7 4 2 -1 2 11",
		{ js: true, raw: true },
	);

	batch.test(
		"a nullable of a struct two functions each declare",
		`
import System
func outer = () {
	struct P { var int x }
	func id<U> = (U x, out U) { return x }
	const j = id<P?>(P(3))
	Console.write("\\{j?.x ?? 7} ")
	var l = List<P?>()
	l.push(P(2))
	Console.write("\\{l.length} ")
}
func other = () {
	struct P { var int y }
	Console.write("\\{P(1).y}")
}
pub func main = () { outer()
	other() }
`,
		"generic_nullable_local_struct",
		"3 1 1",
		{ js: true, raw: true },
	);

	batch.test(
		"a nullable passed through generic calls",
		`
import System
func id<T> = (T x, out T) { return x }
func id2<T> = (T x, out T) { return id<T>(x) }
func id3<T> = (T x, out T) {
	const y = id<T>(x)
	return y
}
pub func main = () {
	Console.write("\\{id2<int?>(null) ?? 3}")
	Console.write("\\{id3<int?>(4) ?? 3}")
}
`,
		"generic_nullable_through",
		"34",
		{ js: true, raw: true },
	);

	batch.test(
		"a block lambda held in a variable",
		`
import System
func apply<T, U> = (T x, func (T x, out U) f, out U) { return f(x) }
pub func main = () {
	const half = func (int x, out int?) {
		if x % 2 == 0 {
			return x / 2
		}
		return null
	}
	const a = apply<int, int?>(4, half)
	Console.write("\\{a ?? -1} ")
	const b = apply(5, half)
	Console.write("\\{b ?? -1} ")
}
`,
		"generic_nullable_lambda_variable",
		"2 -1 ",
		{ js: true, raw: true },
	);

	batch.test(
		"a capturing lambda with a nullable result",
		`
import System
func apply<T, U> = (T x, func (T x, out U) f, out U) { return f(x) }
struct P {
	var int x
	var int y
}
func ap = (int x, func (int x, out int?) f, out int?) { return f(x) }
pub func main = () {
	const add = 10
	const n = apply<int, int?>(1, (x) => x + add)
	Console.write("\\{n ?? 0}")
	const m = ap(1, (x) => x + add)
	Console.write("\\{m ?? 0}")
}
`,
		"generic_nullable_capture",
		"1111",
		{ js: true, raw: true },
	);

	batch.test(
		"a generic struct of nullables",
		`
import System
mv struct Two<T> {
	mv List<T> xs
	pub func add = (ref self, mv T x) { self.xs.push(mv x) }
	pub func first = (self, out T) { return self.xs.at_or_panic(0) }
	pub func second = (self, out T) {
		const y = self.xs.at_or_panic(0)
		return y
	}
}
pub func main = () {
	var t = Two<int?>(List<int?>())
	t.add(5)
	Console.write("\\{t.first() ?? 3}")
	Console.write("\\{t.second() ?? 3}")
}
`,
		"generic_struct_nullable",
		"55",
		{ js: true, raw: true },
	);
});
