import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";
import { parse_program } from "./parse_with_imports";

// A free generic function binds its type parameter from an array argument
// (a call result, a copy, a literal) and from a nullable call result.

const batch = output_batch("generic_array_args");

const options = { raw: true, js: true };

const helpers = `import System
func two = (out Array<int>) {
	return [4, 5]
}
func words = (out Array<string>) {
	return ["a", "b"]
}
func maybe = (int n, out int?) {
	if n > 0 {
		return n
	}
	return null
}
func id<A> = (mv A a, out A) {
	return a
}
func first<A, B> = (mv A a, B b, out A) {
	return a
}
func both<A, B> = (A a, B b, out [A, B]) {
	return [a, b]
}
func size<A> = (A a, out int) {
	return a.length
}
func second<A> = (A a, out int) {
	return a.at_or(1, -1)
}
func name_of<A> = (A a, out string) {
	return a.at_or(0, "-")
}
func show<A> = (A a, out string) {
	return a.to_string()
}
func zero_first<A> = (mv A a, out A) {
	if a.length > 0 {
		a.set(0, 0)
	}
	return a
}
`;

function run(name: string, body: string, expected: string): void {
	const path = "generic_array_args_" + name.replaceAll(/\W+/g, "_");
	batch.test(name, `${helpers}pub func main = () {\n${body}\n}\n`, path, expected, options);
}

run(
	"array call result",
	`	const t = id(two())
	Console.write_line("\\{t.length} \\{t.at_or(1, 0)}")`,
	"2 5\n",
);

run(
	"array copy",
	`	const a = two()
	const t = id(a.copy())
	Console.write_line("\\{t.length} \\{a.length}")`,
	"2 2\n",
);

run(
	"array literal",
	`	const t = id([1, 2, 3])
	Console.write_line("\\{t.length}")`,
	"3\n",
);

run(
	"string array call result",
	`	const t = id(words())
	Console.write_line("\\{t.length} \\{t.at_or(1, "")}")`,
	"2 b\n",
);

run(
	"second type parameter",
	`	const u = first(two(), 1)
	Console.write_line("\\{u.length}")`,
	"2\n",
);

run(
	"nullable call results",
	`	const t = id(maybe(5))
	const u = id(maybe(0))
	const p = both(maybe(7), 1)
	Console.write_line("\\{t ?? 0} \\{u ?? -1} \\{p._0 ?? 0} \\{p._1}")`,
	"5 -1 7 1\n",
);

// The body holds an array or nullable `A` as its wrapper struct; members
// the wrapper doesn't have are the argument's own.
run(
	"array members of a type parameter",
	`	const xs = two()
	Console.write_line("\\{size(xs.copy())} \\{size(words())} \\{second(two())} \\{name_of(words())}")`,
	"2 2 5 a\n",
);

run(
	"mutating an array type parameter",
	`	const z = zero_first(two())
	Console.write_line("\\{z.length} \\{z.at_or(0, -1)} \\{z.at_or(1, -1)}")`,
	"2 0 5\n",
);

run(
	"nullable members of a type parameter",
	`	const int? n = 4
	Console.write_line(show(n))`,
	"4\n",
);

batch.test(
	"an array nested in the parameter's type binds its element",
	`import System
func total<E> = (List<E> xs, out int) {
	return xs.length
}
func rows<E> = (Array<Array<E>> xs, out int) {
	var n = 0
	for i of 0..xs.length {
		n += xs.at(i).length
	}
	return n
}
func same<E> = (mv Array<Array<E>> xs, out Array<Array<E>>) {
	return xs
}
pub func main = () {
	var l = List<Array<int>>()
	l.push([1, 2])
	var m = List<int?>()
	m.push(null)
	const Array<Array<string>> g = [["a"], ["b", "c"]]
	Console.write_line("\\{total(l)} \\{total(m)} \\{rows(g)}")
	const Array<Array<string>> h = [["a".copy()], ["b", "c"]]
	const k = same(mv h)
	Console.write_line("\\{rows(k)} \\{k.at_or_panic(1).at_or_panic(1)}")
}
`,
	"generic_array_args_nested",
	"1 1 3\n3 c\n",
	options,
);

// Returning a bare (borrowed) parameter bound to an array hands out the
// caller's buffer: rejected, as it is for a `string[]` or an owning struct.
test("returning a bare array parameter is rejected", () => {
	const parsed = parse_program(`import System
func two = (out Array<int>) {
	return [4, 5]
}
func id<A> = (A a, out A) {
	return a
}
pub func main = () {
	const t = id(two())
	Console.write_line("\\{t.length}")
}
`);
	expect(
		parsed.errors.some((e) => e.message.includes("cannot transfer ownership out of parameter 'a'")),
	).toBe(true);
});
