import { output_batch } from "./output_batch.ts";

// Tuples holding a heap array or an owning struct own it, and `Task.all`
// works when a task returns a nullable or an array.

const batch = output_batch("tuple_owned_elements");

const options = { raw: true, js: true };

const helpers = `import System
mv struct Named {
	mv string name
}
func named = (out Named) {
	return Named("ab" + "c")
}
func nums = (int n, out Array<int>) {
	return [n, n + 1]
}
func maybe = (int n, out int?) {
	if n > 0 {
		return n
	}
	return null
}
func three = (out int) {
	return 6
}
`;

function run(name: string, decls: string, body: string, expected: string): void {
	const path = "tuple_owned_elements_" + name.replaceAll(/\W+/g, "_");
	const source = `${helpers}${decls}pub func main = () {\n${body}\n}\n`;
	batch.test(name, source, path, expected, options);
}

run(
	"array literal element",
	`func lit = (out [Array<int>, int]) {
	return [[1, 2, 3], 4]
}
`,
	`	const t = lit()
	Console.write_line("\\{t._0.length} \\{t._1}")`,
	"3 4\n",
);

run(
	"array call element",
	`func call = (out [Array<int>, string]) {
	return [nums(7), "x"]
}
`,
	`	const [a, s] = call()
	Console.write_line("\\{a.length} \\{a.at_or(1, 0)} \\{s}")`,
	"2 8 x\n",
);

run(
	"owning struct call element",
	`func pair = (out [Named, int]) {
	return [named(), 1]
}
`,
	`	const t = pair()
	Console.write_line("\\{t._0.name} \\{t._1}")`,
	"abc 1\n",
);

run(
	"generic tuple of a nullable",
	`func both<A, B> = (A a, B b, out [A, B]) {
	return [a, b]
}
`,
	`	const p = maybe(5)
	const q = maybe(0)
	const t = both(p, 2)
	const u = both(q, 3)
	Console.write_line("\\{t._0 ?? 0} \\{t._1} \\{u._0 ?? -1} \\{u._1}")`,
	"5 2 -1 3\n",
);

run(
	"Task.all with a nullable result",
	"",
	`	async {
		var x = Task.all(Coroutine(maybe(3)).start(), Thread(three()).start())
		const [a, b] = x.result() !! [null, 0]
		Console.write_line("\\{a ?? 0} \\{b}")
	}`,
	"3 6\n",
);

run(
	"Task.all with an array result",
	"",
	`	async {
		var y = Task.all(Coroutine(nums(4)).start(), Thread(three()).start())
		const [c, d] = y.result() !! [[], 0]
		Console.write_line("\\{c.length} \\{c.at_or(1, 0)} \\{d}")
	}`,
	"2 5 6\n",
);

// The tuple takes over a call's result, so the call's temp mustn't free it.
batch.test(
	"a call's struct that owns a list and a string",
	`
import System
mv struct Named { mv List<int> xs
	mv string s }
func take = (mv out Named) {
	var l = List<int>()
	l.push(5)
	return Named(l.copy(), "q" + "r") }
func both = (mv out [Named, int]) { return [take(), 4] }
mv struct Pair {
	mv Named n
	var int k
}
mv struct Hold {
	var int n
	func take = (self, mv out Named) { return take() }
}
func pair = (Hold h, mv out Pair) { return Pair(h.take(), 4) }
pub func main = () {
	const [a, b] = both()
	Console.write("\\{a.xs.length}\\{a.s} \\{b}")
	const p = pair(Hold(1))
	Console.write("\\{p.n.xs.length}\\{p.n.s} \\{p.k}")
}
`,
	"tuple_owned_elements_call_result",
	"1qr 41qr 4",
	{ js: true, raw: true },
);

// Beside a string, on every way out of the scope.
batch.test(
	"a tuple runs its struct's `#destroy` once",
	`
import System
mv struct R {
	var int id
	func #destroy = (self) {
		Console.write("~\\{self.id} ")
	}
}
func mk = (int n, mv out R) => R(n)
func ls = (int n, mv out List<int>) {
	var l = List<int>()
	l.push(n)
	return l
}
func early = (int n, out int) {
	const t = [mk(n), "s" + "t"]
	if n > 60 {
		return n
	}
	const u = [ls(n), "u" + "v"]
	const l = ls(n + 1)
	const w = [mv l, "u" + "w"]
	return u._0.length + w._0.length
}
func looped = () {
	for i of 0..3 {
		const t = [mk(70 + i), "s" + "t"]
		if i == 1 { continue }
		if i == 2 { break }
		Console.write("i\\{i}\\{t._1} ")
	}
}
func pair = (int n, mv out [R, string]) { return [mk(n), "p" + "q"] }
func given = (int n, mv out [R, string]) {
	const t = [mk(n), "p" + "q"]
	return t
}
pub func main = () {
	Console.write("\\{early(1)} \\{early(61)} ")
	looped()
	const p = pair(80)
	const g = given(81)
	Console.write("\\{p._1}\\{g._1} end: ")
}
`,
	"tuple_owned_elements_destroy_once",
	"~1 ~61 2 61 i0st ~70 ~71 ~72 pqpq end: ~80 ~81 ",
	{ raw: true }, // JS never runs `#destroy`
);

batch.test(
	"destructuring takes a struct out without a second `#destroy`",
	`
import System
mv struct R {
	var int id
	func #destroy = (self) {
		Console.write("~\\{self.id} ")
	}
}
func mk = (int n, mv out R) => R(n)
mv struct H {
	mv R r
	mv string s
}
mv struct J {
	mv R r
	var int n
}
func pair = (int n, mv out [R, int]) { return [mk(n), 4] }
func inner = () {
	const h = H(mk(1), "s" + "t")
	Console.write("h{\\{h.s}} ")
}
func innerj = () {
	const h = J(mk(2), 5)
	Console.write("j{\\{h.n}} ")
}
func a = () {
	const t = [mk(50), "s" + "t"]
	Console.write("a{\\{t._1}} ")
}
func b = () {
	const t = [mk(51), 3]
	Console.write("b{\\{t._1}} ")
}
func c = () {
	const t = pair(52)
	Console.write("c{\\{t._1}} ")
}
func d = () {
	const [r, n] = pair(53)
	Console.write("d{\\{r.id} \\{n}} ")
}
func e = () {
	const r = mk(54)
	const t = [mv r, 3]
	Console.write("e{\\{t._1}} ")
}
pub func main = () {
	inner()
	innerj()
	a()
	b()
	c()
	d()
	e()
}
`,
	"tuple_owned_elements_destructured",
	"h{st} ~1 j{5} ~2 a{st} ~50 b{3} ~51 c{4} ~52 d{53 4} ~53 e{3} ~54 ",
	{ raw: true },
);
