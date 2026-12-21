import { output_batch } from "./output_batch.ts";

// Tuples holding a heap array or an owning struct own it, and `Task.all`
// works when a task returns a nullable or an array. (`Task.all` isn't run on
// JS: it fails there for any result type, see FOLLOWUP.md.)

const batch = output_batch("tuple_owned_elements");
const native_batch = output_batch("tuple_owned_elements_native");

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

function run(name: string, decls: string, body: string, expected: string, js = true): void {
	const path = "tuple_owned_elements_" + name.replaceAll(/\W+/g, "_");
	const source = `${helpers}${decls}pub func main = () {\n${body}\n}\n`;
	if (js) batch.test(name, source, path, expected, options);
	else native_batch.test(name, source, path, expected, { raw: true });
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
	false,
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
	false,
);
