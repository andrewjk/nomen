import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";

const batch = output_batch("task_array_results");

// Tasks whose result is an array or a nullable. `Task<T>` stores such a `T`
// in its wrapper struct, so the spawned call runs through a generated function
// that returns the wrapper (check/utils/spawn_adapter.ts). An array result
// used to be typed as its element, and a nullable lost its null.

const helpers = `
error LoadError {
	case bad
}

mv struct Point {
	pub var x = 0
	pub mv string name = ""
}

func row = (int n, out Array<int>) {
	return Array.with(n, 4)
}

func rows = (int n, out Array<Array<int>>) {
	return [[n, 1], [2, 3, 4]]
}

func words = (List<int> xs, mv string label, out Array<string>) {
	return ["\\{label}-\\{xs.length}", "b"]
}

func fixed = (int n, out int[3]) {
	return [n, n, n]
}

func three = (out Array<int>) {
	return [1, 2, 3]
}

func maybe = (int n, out int?) {
	if n < 0 {
		return null
	}
	return n
}

func maybe_name = (int n, out string?) {
	if n < 0 {
		return null
	}
	return "name \\{n}"
}

func maybe_point = (int n, out Point?) {
	if n < 0 {
		return null
	}
	var p = Point()
	p.name = "p\\{n}"
	return p
}

func load = (int n, out Array<int> ! LoadError) {
	if n < 0 {
		return LoadError.bad
	}
	return Array.with(n, 4)
}
`;

const run = (name: string, body: string, key: string, expected: string, js = true) =>
	batch.test(name, `import System\n${helpers}\npub func main = () {\n${body}\n}\n`, key, expected, {
		raw: true,
		js,
	});

describe("task array results", () => {
	run(
		"a list of tasks that return arrays",
		`	async {
		var tasks = List<Task<Array<int>>>()
		for i of 0..3 {
			tasks.push(Thread(row(i)).start())
		}
		for ref t of tasks {
			const r = t.result() !! return
			Console.write("\\{r.length}:\\{r.at_or(3, -1)} ")
		}
	}`,
		"task_array_list",
		"4:0 4:1 4:2",
	);

	run(
		"borrowed and moved arguments, string, nested and fixed arrays",
		`	var xs = List<int>()
	xs.push(5)
	async {
		var a = Thread(words(xs, mv "x".copy())).start()
		var b = Thread(rows(7)).start()
		var c = Thread(fixed(2)).start()
		const ra = a.result() !! return
		for s of ra {
			Console.write("\\{s} ")
		}
		const rb = b.result() !! return
		for r of rb {
			for v of r {
				Console.write("\\{v} ")
			}
		}
		const rc = c.result() !! return
		Console.write("\\{rc.length}")
	}`,
		"task_array_shapes",
		"x-1 b 7 1 2 3 4 3",
	);

	run(
		"nullable results keep their null",
		`	async {
		var a = Thread(maybe(3)).start()
		var b = Thread(maybe(-3)).start()
		var c = Thread(maybe_name(3)).start()
		var d = Thread(maybe_name(-3)).start()
		var e = Thread(maybe_point(3)).start()
		var f = Thread(maybe_point(-3)).start()
		const ra = a.result() !! return
		const rb = b.result() !! return
		const rc = c.result() !! return
		const rd = d.result() !! return
		const re = e.result() !! return
		const rf = f.result() !! return
		Console.write("\\{ra ?? -1} \\{rb ?? -1} \\{rc ?? "none"} \\{rd ?? "none"} ")
		Console.write("\\{re?.name ?? "none"} \\{rf?.name ?? "none"}")
	}`,
		"task_nullable_results",
		"3 -1 name 3 none p3 none",
	);

	run(
		"lambdas, named functions, nurseries, coroutines, races and fallible calls",
		`	const k = 3
	async pool {
		var a = Thread(func (out Array<int>) {
			return row(k)
		}).start()
		var b = Thread(three).start()
		var c = pool.start(Thread(three()))
		var d = Coroutine(three()).start()
		var e = Task.race(Thread(three()).start(), Thread(three()).start())
		var f = Thread(load(5)).start()
		var g = Thread(load(-5)).start()
		const ra = a.result() !! return
		const rb = b.result() !! return
		const rc = c.result() !! return
		const rd = d.result() !! return
		const re = e.result() !! return
		const rf = f.result() !! [0]
		const rg = g.result() !! [0]
		Console.write("\\{ra.length} \\{rb.length} \\{rc.length} \\{rd.length} ")
		Console.write("\\{re.length} \\{rf.length} \\{rg.length}")
	}`,
		"task_array_forms",
		"4 3 3 3 3 4 1",
		false,
	);

	// The leak audit checks these: a List or array nobody read was never freed.
	run(
		"unread results are freed",
		`	var xs = List<int>()
	async {
		var a = Thread(words(xs, mv "x".copy())).start()
		a.wait()
		var b = Thread(rows(1)).start()
		b.wait()
		var c = Thread(func (out List<int>) {
			var l = List<int>()
			l.push(1)
			return l
		}).start()
		c.wait()
		var d = Thread(maybe_point(3)).start()
		d.wait()
	}
	Console.write("done")`,
		"task_array_unread",
		"done",
		false,
	);

	test("a stored closure returning an array is rejected", () => {
		const parsed = parse_with_imports(`
const k = 3
var job = func (out Array<int>) {
	return [k]
}
async {
	var t = Thread(job).start()
}
`);
		expect(parsed.errors.map((e) => e.message)).toContain(
			"Thread(job) can't run a stored function whose result is an array or nullable: write the lambda in Thread(...) itself, or pass a call",
		);
	});
});

describe("nested array ownership", () => {
	// aarch64 freed a nested array twice when it was read from a field, which
	// is also how `!!` reads one out of a Result, and returned a nested string
	// literal's rows at the wrong offsets.
	batch.test(
		"nested arrays read through !! and from a field",
		`import System

error Bad {
	case bad
}

mv struct Board {
	pub var Array<Array<int>> rows
}

func grid = (int n, out Array<Array<int>>) {
	return [[n, 1], [2, 3, 4]]
}

func names = (int n, out Array<Array<string>>) {
	return [["a\\{n}", "b\\{n}"], ["c\\{n}"]]
}

func get = (int n, out Array<Array<int>> ! Bad) {
	return grid(n)
}

func get_names = (int n, out Array<Array<string>> ! Bad) {
	return names(n)
}

pub func main = () {
	const a = get(1) !! return
	Console.write("\\{a.length} ")
	const b = get_names(7) !! return
	for row of b {
		for x of row {
			Console.write("\\{x} ")
		}
	}
	const g = Board(grid(5))
	const r = g.rows
	Console.write("\\{r.length} \\{g.rows.length}")
}
`,
		"nested_array_field_reads",
		"2 a7 b7 c7 2 2",
		{ raw: true },
	);
});
