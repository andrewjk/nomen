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

	test("a nullable or array result is refused", () => {
		const [array, ...more] = messages("const r = apply(3, (x) => [x, x])");
		expect(array).toMatch(/^'U' of apply can't be an array/);
		expect(more).toEqual([]);
		const [nullable] = messages("const r = apply(3, (x) => half(x))");
		expect(nullable).toMatch(/^'U' of apply can't be nullable \('int\?'\)/);
	});
});
