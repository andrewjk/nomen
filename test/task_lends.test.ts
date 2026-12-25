import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import { output_batch } from "./output_batch";

// A root lent to a task by `ref` is that task's alone until the `async` block
// joins (src/check/utils/task_lends.ts).

const system = get_library(path.resolve("core"));
const batch = output_batch("task_lends");

const DECLS = `
import System

func add = (ref List<int> xs, int n) { xs.push(n) }
func total = (List<int> xs, out int) { return xs.length }
func bump = (ref int c) { c = c + 1 }
func show = (int c) { Console.write_line("\\{c}") }
func fill = (ref Array<int> xs) { if xs.length > 0 { xs.set(0, 9) } }
func sum = (Array<int> xs, out int) { return xs.length }
func peek = (view int xs, out int) { return xs.length }
func rename = (ref string s) { s = "b" }

mv struct Pair {
	mv List<int> a
	mv List<int> b
}
func fill_pair = (ref Pair p) { p.a.push(1) }

struct Stats { var Atomic<int> hits }
func hit = (ref Stats s) { s.hits.fetch_add(1) }
func count = (ref Atomic<int> c) { c.fetch_add(1) }
func hold = (ref Locked<int> c) { with(c) (ref n) { n += 1 } }
func feed = (ref Channel<int> c) { c.send(1) }
`;

function check(body: string) {
	const source = `${DECLS}
pub func main = () {
	var names = List<int>()
	var other = List<int>()
	var pair = Pair(List<int>(), List<int>())
	var n = 0
	var yes = names.length == 0
	var arr = Array<int>.with(3, 1)
	${body}
	show(names.length + other.length + pair.a.length + n + arr.length)
	if yes { return }
}
`;
	return parse(source, system, undefined, {}).errors;
}

const REF = "Thread(add(ref names, 2)).start()";
const BORROW = "Thread(total(names)).start()";

describe("a root lent by ref: rejected", () => {
	const cases: Record<string, string> = {
		"two tasks": `async { ${REF}\n${REF} }`,
		"two coroutines": `async {
			Coroutine(add(ref names, 2)).start()
			Coroutine(add(ref names, 2)).start()
		}`,
		"through a named nursery": `async pool {
			pool.start(Thread(add(ref names, 1)))
			pool.start(Thread(add(ref names, 1)))
		}`,
		"waiting on the first doesn't end its lend": `async {
			const t = ${REF}
			t.wait()
			${REF}
		}`,
		"ref, then a borrow": `async { ${REF}\n${BORROW} }`,
		"a borrow, then ref": `async { ${BORROW}\n${REF} }`,
		"ref, then a lambda task": `async { ${REF}\nThread(() => total(names)).start() }`,
		"in a nested async block": `async { ${REF}\nasync { ${REF} } }`,
		"the same field": `async {
			Thread(add(ref pair.a, 1)).start()
			Thread(add(ref pair.a, 1)).start()
		}`,
		"a field and its struct": `async {
			Thread(add(ref pair.a, 1)).start()
			Thread(fill_pair(ref pair)).start()
		}`,
		"a for loop": `async { for i of 0..3 { ${REF} } }`,
		"a while loop": `async { while n < 3 { ${REF}\nn += 1 } }`,
		"an inner loop's break leaves the outer loop running": `async {
			for i of 0..2 { for j of 0..2 { ${REF}\nbreak } }
		}`,
		"a continue before the break": `async {
			for i of 0..3 { ${REF}\nif i == 1 { continue }\nbreak }
		}`,
		"arms of an if inside a loop": `async {
			for i of 0..3 { if i == 0 { ${REF} } else { ${BORROW} } }
		}`,
		"a borrow on the passes before the ref": `async {
			for i of 0..3 { if i == 1 { ${REF}\nbreak }\n${BORROW} }
		}`,
		"after an arm that falls through": `async { if yes { ${REF} }\n${REF} }`,
		"after the loop a break left": `async {
			for i of 0..3 { if i == 1 { ${REF}\nbreak } }
			${REF}
		}`,
		"passed by ref by the owner": `async { ${REF}\nadd(ref names, 1) }`,
		"borrowed, then passed by ref by the owner": `async { ${BORROW}\nadd(ref names, 1) }`,
		"written by the owner": `async { ${REF}\nnames.push(1) }`,
		"read by the owner": `async { ${REF}\nshow(names.length) }`,
		"looped over by the owner": `async { ${REF}\nfor x of names { show(x) } }`,
		"an array": `async { Thread(fill(ref arr)).start()\nThread(fill(ref arr)).start() }`,
		"an array, borrowed then ref": `async {
			Thread(sum(arr)).start()
			Thread(fill(ref arr)).start()
		}`,
		"a view of it, then ref": `async {
			Thread(peek(arr.slice(0, 0))).start()
			Thread(fill(ref arr)).start()
		}`,
		"a number": `async { Thread(bump(ref n)).start()\nThread(bump(ref n)).start() }`,
		"a number, then a copy": `async { Thread(bump(ref n)).start()\nThread(show(n)).start() }`,
		"a number, then a write": `async { Thread(bump(ref n)).start()\nn += 1 }`,
	};
	for (const [name, body] of Object.entries(cases)) {
		test(name, () => {
			const codes = check(body).map((e) => e.code);
			expect(codes.length).toBeGreaterThan(0);
			expect(new Set(codes)).toEqual(new Set(["borrowed_until_async"]));
		});
	}

	test("the enclosing block's borrows are frozen in a nested block too", () => {
		const codes = check(`async { ${BORROW}\nasync { names.push(1) } }`).map((e) => e.code);
		expect(codes).toEqual(["borrowed_until_async"]);
	});

	test("one use is reported once", () => {
		expect(check(`async { ${REF}\nnames.push(1) }`).length).toBe(1);
		expect(check(`async { ${REF}\nadd(ref names, 1) }`).length).toBe(1);
	});

	test("the error names the root and the spawn", () => {
		const [error] = check(`async { ${REF}\n${REF} }`);
		expect(error.message).toContain("'names' is lent by `ref` to the 'add' spawn");
	});
});

describe("a root lent by ref: accepted", () => {
	const cases: Record<string, string> = {
		"used before and after the block": `names.push(1)
			async { names.push(2)\n${REF} }
			names.push(3)`,
		"two roots": `async { ${REF}\nThread(add(ref other, 1)).start() }`,
		"disjoint fields": `async {
			Thread(add(ref pair.a, 1)).start()
			Thread(add(ref pair.b, 1)).start()
		}`,
		"the owner uses another field": `async {
			Thread(add(ref pair.a, 1)).start()
			pair.b.push(1)
			add(ref pair.b, 1)
			show(pair.b.length)
		}`,
		"borrows, in a loop too": `async {
			${BORROW}
			for i of 0..3 { ${BORROW} }
			show(names.length)
		}`,
		"array borrows": `async { Thread(sum(arr)).start()\nThread(sum(arr)).start() }`,
		"sequential async blocks": `async { ${REF} }\nasync { ${REF} }`,
		"an async block in a loop": `for i of 0..3 { async { ${REF} } }`,
		"an async block in a loop in an async block": `async {
			for i of 0..3 { async { ${REF} } }
		}`,
		"arms of an if": `async { if yes { ${REF} } else { ${REF} } }`,
		"mixed arms of an if": `async {
			if yes { ${BORROW} } else { names.push(1)\nshow(names.length)\n${REF} }
		}`,
		"arms of a switch": `async {
			switch { case yes { ${REF} }\ncase n == 1 { ${REF} }\ncase _ { ${REF} } }
		}`,
		"arms of a match": `async { match n { case 1 { ${REF} }\ncase _ { ${REF} } } }`,
		"a loop that breaks after the spawn": `async {
			for i of 0..3 { if i == names.length { ${REF}\nbreak }\nnames.push(1) }
		}`,
		"a loop whose arms both break": `async {
			for i of 0..3 { if i == 1 { ${REF}\nbreak } else { ${REF}\nbreak } }
		}`,
		"a loop checked on trial": `async {
			while n < 4 { show(names.length)\n${REF}\nn += 1\nbreak }
		}`,
		"after a guard that returns": `async { if yes { ${REF}\nreturn }\n${REF} }`,
		"an Atomic": `var c = Atomic<int>()
			async {
				for i of 0..3 { Thread(count(ref c)).start() }
				count(ref c)
				c.fetch_add(1)
				show(c.load())
			}`,
		"a struct of Atomics": `var c = Stats(Atomic<int>())
			async {
				for i of 0..3 { Thread(hit(ref c)).start() }
				hit(ref c)
				c.hits.fetch_add(1)
				show(c.hits.load())
			}`,
		"a Locked": `var c = Locked(1)
			async {
				Thread(hold(ref c)).start()
				Thread(hold(ref c)).start()
				with(c) (ref x) { x = 2 }
			}`,
		"a Channel": `var c = Channel<int>()
			async {
				Thread(feed(ref c)).start()
				Thread(feed(ref c)).start()
				c.send(1)
			}`,
		"a number": `async { Thread(bump(ref n)).start() }\nn += 1`,
	};
	for (const [name, body] of Object.entries(cases)) {
		test(name, () => {
			expect(check(body)).toEqual([]);
		});
	}
});

describe("ref scalars to a task", () => {
	test("a local that dies before the join is rejected", () => {
		const errors = check(`async { if yes { var q = 1\nThread(bump(ref q)).start() } }`);
		expect(errors.map((e) => e.code)).toEqual(["does_not_outlive_task"]);
	});

	test("without an async block nothing keeps it alive", () => {
		const errors = check(`Thread(bump(ref n)).detach()`);
		expect(errors.map((e) => e.code)).toEqual(["spawn_argument_ref_unbounded"]);
	});

	test("a ref string can't cross", () => {
		const errors = check(`var s = "a"\nasync { Thread(rename(ref s)).start() }\nshow(s.length)`);
		expect(errors.map((e) => e.code)).toEqual(["spawn_argument_ref_unsupported"]);
	});

	batch.test(
		"the task writes the caller's variable",
		`import System

enum Kind {
	case a
	case b
}
struct Point {
	var int x
	var int y
}
func pick = (ref Kind k) { k = Kind.b }
func bump = (ref int n) { n = n + 1 }
func half = (ref float f) { f = f / 2.0 }
func double = (ref float32 f) { f = f + f }
func small = (ref uint8 u) { u = 7 }
func flip = (ref bool b) { b = !b }
func fill = (ref int[3] xs) { xs.set(0, 7) }
func fill_heap = (ref Array<int> xs) {
	if xs.length > 0 { xs.set(0, 9) }
}

func forward = (ref int n, ref int[3] xs) {
	async {
		Thread(bump(ref n)).start()
		Thread(fill(ref xs)).start()
	}
}

func generic<T> = (T _value, out int) {
	var n = 4
	async {
		Thread(bump(ref n)).start()
	}
	return n
}

pub func main = () {
	var k = Kind.a
	var n = 1
	var f = 3.0
	var f32 = 1.5 as float32
	var u = 2 as uint8
	var b = false
	var p = Point(1, 2)
	var int[3] fixed = [1, 2, 3]
	var int[3] passed_on = [1, 2, 3]
	var heap = Array<int>.with(3, 1)
	async {
		Thread(pick(ref k)).start()
		Coroutine(bump(ref n)).start()
		Thread(half(ref f)).start()
		Thread(double(ref f32)).start()
		Thread(small(ref u)).start()
		Thread(flip(ref b)).start()
		Thread(bump(ref p.y)).start()
		Thread(fill(ref fixed)).start()
		Thread(fill_heap(ref heap)).start()
	}
	forward(ref n, ref passed_on)
	Console.write_line("\\{n} \\{f} \\{f32 as float} \\{u} \\{b} \\{p.x} \\{p.y} \\{k == Kind.b}")
	Console.write_line("\\{fixed.at(0)} \\{passed_on.at(0)} \\{heap.at_or_panic(0)} \\{generic(1.0)}")
}
`,
		"task_ref_scalars",
		"3 1.5 3.0 7 true 1 3 true\n7 7 9 5\n",
		{ raw: true },
	);
});

describe("a view lent to a task", () => {
	const errors = (source: string) =>
		parse(`import System\n${source}`, system, undefined, {}).errors.map((e) => e.message);

	test("either of two owners is frozen", () => {
		expect(
			errors(`
mv struct Doc {
	mv string body
}
func pick = (view string a, view string b, out view string) {
	return a
}
func slow = (view string s) {
	Console.write_line("\\{s}")
}
pub func main = () {
	var a = Doc("a")
	var d = Doc("d")
	view v = pick(a.body, d.body)
	async {
		Thread(slow(v)).start()
		d.body = "Y"
	}
}
`),
		).toEqual([expect.stringMatching(/'d' is borrowed by/)]);
	});

	test("the owners of a call's result", () => {
		expect(
			errors(`
mv struct Doc {
	mv string body
}
func pick = (view string a, view string b, out view string) {
	return a
}
func slow = (view string s) {
	Console.write_line("\\{s}")
}
pub func main = () {
	var a = Doc("a")
	var d = Doc("d")
	async {
		Thread(slow(pick(a.body, d.body))).start()
		d.body = "Y"
	}
}
`),
		).toEqual([expect.stringMatching(/'d' is borrowed by/)]);
	});

	test("the owner of a view field", () => {
		expect(
			errors(`
mv struct Doc {
	mv string body
}
struct Line {
	var view string text
}
func slow = (view string s) {
	Console.write_line("\\{s}")
}
pub func main = () {
	var d = Doc("d")
	var l = Line(d.body.slice(0, d.body.length))
	async {
		Thread(slow(l.text)).start()
		d.body = "Y"
	}
}
`),
		).toEqual([expect.stringMatching(/'d' is borrowed by/)]);
	});

	test("no other task can take an owner by ref", () => {
		expect(
			errors(`
mv struct Doc {
	mv string body
}
func pick = (view string a, view string b, out view string) {
	return a
}
func slow = (view string s) {
	Console.write_line("\\{s}")
}
func edit = (ref Doc d) {
	d.body = "x"
}
pub func main = () {
	var a = Doc("a")
	var d = Doc("d")
	view v = pick(a.body, d.body)
	async {
		Thread(slow(v)).start()
		Thread(edit(ref d)).start()
	}
}
`),
		).toEqual([expect.stringMatching(/'d' is borrowed by/)]);
	});

	test("valid: reads, and other variables", () => {
		expect(
			errors(`
mv struct Doc {
	mv string body
}
func pick = (view string a, view string b, out view string) {
	return a
}
func slow = (view string s) {
	Console.write_line("\\{s}")
}
pub func main = () {
	var a = Doc("a")
	var d = Doc("a")
	var e = Doc("e")
	view v = pick(a.body, d.body)
	async {
		Thread(slow(v)).start()
		Thread(slow(d.body)).start()
		e.body = "Y"
	}
	d.body = "z"
}
`),
		).toEqual([]);
	});

	test("two tasks can't share an array of structs by ref", () => {
		expect(
			errors(`
struct S2 {
	var int a
}
func fixed = (ref S2[2] x) {
	x.set(1, S2(9))
}
pub func main = () {
	var S2[2] f = [S2(1), S2(2)]
	async {
		Thread(fixed(ref f)).start()
		Thread(fixed(ref f)).start()
	}
}
`),
		).toEqual([expect.stringMatching(/'f' is lent by/)]);
	});
});

batch.test(
	"views passed to tasks",
	`
import System

func slow = (view string s) {
	Console.write_line("\\{s}")
}
func nums = (view int s) {
	Console.write_line("\\{s.length}")
}
pub func main = () {
	var s = "abc \\{1}"
	var xs = [1, 2, 3]
	view v = xs.slice(0, 2)
	view t = s.slice(0, 2)
	nums(v)
	async {
		Thread(slow(s)).start()
	}
	async {
		Thread(slow(t)).start()
	}
	async {
		Thread(slow(s.slice(1, 3))).start()
	}
	async {
		Thread(nums(v)).start()
	}
}
`,
	"task_view_args",
	"2\nabc 1\nab\nbc\n2\n",
	{ audit: true, raw: true },
);

batch.test(
	"arrays of structs and strings passed to tasks",
	`
import System

struct S2 {
	var int a
	var int b = 2
}
func fixed = (ref S2[2] x) {
	x.set(1, S2(9))
}
func show = (S2[2] x) {
	Console.write_line("\\{x.at(1).a}")
}
func strs = (ref Array<string> x) {
	if x.length > 0 {
		x.set(0, "new \\{x.length}")
	}
}
func strs_show = (Array<string> x) {
	if x.length > 0 {
		Console.write_line("\\{x.at(0)}")
	}
}
func structs = (ref Array<S2> x) {
	if x.length > 0 {
		x.set(0, S2(8))
	}
}
pub func main = () {
	var S2[2] f = [S2(1), S2(2)]
	var ss = Array<string>.with("a", 2)
	var ps = Array<S2>.with(S2(1), 2)
	async {
		Thread(fixed(ref f)).start()
		Thread(strs(ref ss)).start()
		Thread(structs(ref ps)).start()
	}
	async {
		Thread(show(f)).start()
	}
	async {
		Thread(strs_show(ss)).start()
	}
	if ps.length > 0 {
		Console.write_line("\\{ps.at(0).a}")
	}
}
`,
	"task_array_args",
	"9\nnew 2\n8\n",
	{ audit: true, raw: true },
);

batch.test(
	"fixed arrays passed to tasks",
	`
import System

func show = (int[2] x) {
	Console.write_line("\\{x.at(1)}")
}
func fshow = (float[2] x) {
	Console.write_line("\\{x.at(1)}")
}
func sshow = (string[2] x) {
	Console.write_line("\\{x.at(1)}")
}
func dyn = (Array<float> x) {
	Console.write_line("\\{x.length}")
}
pub func main = () {
	var int[2] f = [1, 2]
	var float[2] g = [1.5, 2.5]
	var string[2] h = ["a", "b"]
	var d = Array<float>.with(1.5, 2)
	async {
		Thread(show(f)).start()
	}
	async {
		Thread(fshow(g)).start()
	}
	async {
		Thread(sshow(h)).start()
	}
	async {
		Thread(dyn(d)).start()
	}
}
`,
	"task_fixed_array_args",
	"2\n2.5\nb\n2\n",
	{ audit: true, raw: true },
);
