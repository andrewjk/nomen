import { describe, expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports";

// Two tasks that write the same global at once get a warning (task_races.ts).

function races(source: string): string[] {
	const parsed = parse_program(`import System\n\n${source}\npub func main = () {\n\trun()\n}\n`);
	expect(parsed.errors).toEqual([]);
	return (parsed.warnings ?? []).filter((w) => w.code === "task_race").map((w) => w.message);
}

describe("a global written by several tasks is reported", () => {
	test.each([
		[
			"two tasks in a block",
			"names",
			`var names = List<string>()
func add = (string name) { names.push(name.copy()) }
func run = () {
	async {
		Thread(add("a")).start()
		Thread(add("b")).start()
	}
}
`,
		],
		[
			"a task in a loop",
			"n",
			`var n = 0
func add = () { n += 1 }
func run = () {
	async {
		for i of 0 .. 3 {
			Coroutine(add()).start()
		}
	}
}
`,
		],
		[
			"a write in a function the task calls",
			"names",
			`var names = List<string>()
func add = (string name) { names.push(name.copy()) }
func outer = () { add("x") }
func run = () {
	async {
		Thread(outer()).start()
		Thread(add("b")).start()
	}
}
`,
		],
		[
			"a lambda",
			"n",
			`var n = 0
func bump = () { n += 1 }
func run = () {
	async {
		Thread(() => bump()).start()
		Thread(() => bump()).start()
	}
}
`,
		],
		[
			"two detached tasks",
			"names",
			`var names = List<string>()
func add = (string name) { names.push(name.copy()) }
func run = () {
	Thread(add("a")).detach()
	Thread(add("b")).detach()
}
`,
		],
		[
			"a named nursery",
			"names",
			`var names = List<string>()
func add = (string name) { names.push(name.copy()) }
func run = () {
	async pool {
		pool.start(Thread(add("a")))
		pool.start(Thread(add("b")))
	}
}
`,
		],
	])("%s", (_, name, source) => {
		const found = races(source);
		expect(found).toHaveLength(1);
		expect(found[0]).toContain(`the global '${name}'`);
	});
});

describe("tasks that take turns, or share nothing, are not", () => {
	test.each([
		[
			"one task",
			`var names = List<string>()
func add = (string name) { names.push(name.copy()) }
func run = () {
	async {
		Thread(add("a")).start()
	}
	Console.write_line("\\{names.length}")
}
`,
		],
		[
			"a block for each task",
			`var names = List<string>()
func add = (string name) { names.push(name.copy()) }
func run = () {
	async {
		Thread(add("a")).start()
	}
	async {
		Thread(add("b")).start()
	}
}
`,
		],
		[
			"a loop around the block",
			`var names = List<string>()
func add = (string name) { names.push(name.copy()) }
func run = () {
	for i of 0 .. 3 {
		async {
			Thread(add("a")).start()
		}
	}
}
`,
		],
		[
			"a write in a `with`",
			`var mu = Mutex()
var n = 0
func add = () {
	with(mu) {
		n += 1
	}
}
func run = () {
	async {
		Thread(add()).start()
		Thread(add()).start()
	}
}
`,
		],
		[
			"a write after `lock()`",
			`var mu = Mutex()
var n = 0
func bump = () { n += 1 }
func add = () {
	mu.lock()
	bump()
	mu.unlock()
}
func run = () {
	async {
		Thread(add()).start()
		Thread(add()).start()
	}
}
`,
		],
		[
			"an Atomic",
			`var n = Atomic<int>()
func add = () { n.fetch_add(1) }
func run = () {
	async {
		Thread(add()).start()
		Thread(add()).start()
	}
}
`,
		],
		[
			"a Locked",
			`var n = Locked<int>(0)
func add = () {
	with(n) (ref v) {
		v += 1
	}
}
func run = () {
	async {
		Thread(add()).start()
		Thread(add()).start()
	}
}
`,
		],
		[
			"a task that waited for the first",
			`var names = List<string>()
func add = (string name) { names.push(name.copy()) }
func run = () {
	async {
		var t = Thread(add("a")).start()
		t.wait()
		Thread(add("b")).start()
	}
}
`,
		],
		[
			"a loop that waits for each task",
			`var names = List<string>()
func add = (string name) { names.push(name.copy()) }
func run = () {
	async {
		for i of 0 .. 3 {
			var t = Thread(add("a")).start()
			t.wait()
		}
	}
}
`,
		],
		[
			"tasks in two arms of an `if`",
			`var names = List<string>()
func add = (string name) { names.push(name.copy()) }
func run = () {
	async {
		if Time.now_ms() > 5 {
			Thread(add("a")).start()
		} else {
			Thread(add("b")).start()
		}
	}
}
`,
		],
		[
			"an argument evaluated before the task starts",
			`var n = 0
func next = (out int) {
	n += 1
	return n
}
func work = (int i) { Console.write_line("\\{i}") }
func run = () {
	async {
		Thread(work(next())).start()
		Thread(work(next())).start()
	}
}
`,
		],
		[
			"a Channel",
			`var ch = Channel<int>()
func work = (int i) { ch.send(i) }
func run = () {
	async {
		Thread(work(1)).start()
		Thread(work(2)).start()
	}
}
`,
		],
		[
			"different fields",
			`struct S {
	var int a
	var int b
}
var s = S(0, 0)
func fa = () { s.a = 1 }
func fb = () { s.b = 1 }
func run = () {
	async {
		Thread(fa()).start()
		Thread(fb()).start()
	}
}
`,
		],
		[
			"a task's own variable",
			`func work = () {
	var n = 0
	n += 1
	Console.write_line("\\{n}")
}
func run = () {
	async {
		Thread(work()).start()
		Thread(work()).start()
	}
}
`,
		],
	])("%s", (_, source) => {
		expect(races(source)).toEqual([]);
	});
});
