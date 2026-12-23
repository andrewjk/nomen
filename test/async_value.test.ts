import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("async_value");

// `async` as a value: the block yields with `let`; `let` of a task waits for
// it, a plain value is lifted into `T ! Cancelled`, and the block's timeout
// stops its own waits (SPEC, "async value").

const helpers = `
error FetchError {
	case notfound
}

func word = (string s, out string ! Cancelled) {
	for i of 0..10 {
		Task.sleep_ms(1)!
	}
	return s + "!"
}

func slow = (string s, out string ! Cancelled) {
	for i of 0..3000 {
		Task.sleep_ms(1)!
	}
	return s + "?"
}

func fetch = (int v, out int ! FetchError) {
	if v < 0 {
		return .notfound
	}
	return v
}
`;

describe("async value", () => {
	batch.test(
		"let of a task waits for its result",
		`import System
${helpers}
pub func main = () {
	const page = async(timeout = 500) {
		let Coroutine(word("hi")).start()
	} !! "none"
	Console.write_line(page)
	const raced = async(timeout = 500) {
		let Task.race(Coroutine(slow("db")).start(), Thread(word("cache")).start())
	} !! "none"
	Console.write_line(raced)
	const g = async {
		let Coroutine(fetch(3)).start()
	} !! -5
	Console.write_line("\\{g}")
}
`,
		"async_value_task",
		"hi!\ncache!\n3\n",
		{ raw: true },
	);

	batch.test(
		"the timeout fails the value while the block waits",
		`import System
${helpers}
pub func main = () {
	var t0 = Time.now_ms()
	const late = async(timeout = 100) {
		let Thread(slow("late")).start()
	} !! "timed out"
	Console.write_line("\\{late} \\{Time.now_ms() - t0 < 1000}")
	t0 = Time.now_ms()
	const coro = async(timeout = 100) {
		let Coroutine(slow("late")).start()
	} !! "timed out"
	Console.write_line("\\{coro} \\{Time.now_ms() - t0 < 1000}")
}
`,
		"async_value_timeout",
		"timed out true\ntimed out true\n",
		{ raw: true },
	);

	batch.test(
		"plain values, results, branches and early returns",
		`import System
${helpers}
func pick = (bool c, out int) {
	const a = async {
		if c {
			let 1
		} else {
			let 2
		}
	} !! 0
	return a + 10
}

func early = (bool quit, out int) {
	const v = async(timeout = 500) {
		var t = Coroutine(fetch(4)).start()
		if quit {
			return -1
		}
		let 7
	} !! 0
	return v
}

pub func main = () {
	const n = async {
		const a = 2
		let a * 21
	} !! 0
	Console.write_line("\\{n}")
	const s = async {
		let "plain"
	} !! "none"
	Console.write_line(s)
	const f = async {
		let fetch(-1)
	} !! -5
	Console.write_line("\\{f}")
	Console.write_line("\\{pick(true)} \\{pick(false)}")
	Console.write_line("\\{early(true)} \\{early(false)}")
}
`,
		"async_value_plain",
		"42\nplain\n-5\n11 12\n-1 7\n",
		{ raw: true },
	);

	batch.test(
		"a moved list param iterated in an async block, and a generic async body",
		`import System

func work = (int v, out int) {
	return v
}

func start_all = (mv List<int> jobs) {
	async {
		for ref j of jobs {
			Coroutine(work(j)).start()
		}
	}
}

func first<T> = (mv ...Coroutine<T> jobs, out T ! Cancelled) {
	async {
		var tasks = List<Task<T>>()
		for ref j of jobs {
			tasks.push(j.start())
		}
		if tasks.length > 0 {
			ref w = tasks.at(0)
			return w.result()!
		}
		return Cancelled.cancelled
	}
}

pub func main = () {
	var jobs = List<int>()
	jobs.push(1)
	start_all(mv jobs)
	const v = first(Coroutine(work(4)), Coroutine(work(5))) !! 0
	Console.write_line("\\{v}")
}
`,
		"async_value_scoped_bodies",
		"4\n",
		{ raw: true },
	);

	// The task's result moves out of the block's hidden temp, whatever reads
	// it: the struct's string has one owner.
	batch.test(
		"a result that owns memory has one owner",
		`import System

error Bad {
	case no
}

mv struct Out {
	var int code
	mv string text
}

func get = (string arg, int n, out Out ! Bad) {
	if n < 0 {
		return .no
	}
	return Out(n, "\\{arg}\\{n}")
}

func pair = (int n, out [int, string]) => [n, "p\\{n}"]

func returned = (string arg, int n, out Out) {
	return async(timeout = 5000) {
		let Thread(get(arg, n)).start()
	} !! Out(0, "none")
}

func matched = (string arg, int n, out Out) {
	return match async { let Thread(get(arg, n)).start() } {
		case .ok(v) -> v
		case .fail(_) -> Out(0, "failed")
	}
}

func passed_on = (string arg, int n, out Out ! Bad, Cancelled) {
	const o = async {
		let Thread(get(arg, n)).start()
	}!
	return o
}

func or_return = (string arg, int n, out Out) {
	const o = async { let Coroutine(get(arg, n)).start() } !! return Out(0, "returned")
	return o
}

func bound = (string arg, int n, out string) {
	const r = async { let Thread(get(arg, n)).start() }
	match r {
		case .ok(v) {
			return v.text.copy()
		}
		case .fail(_) {}
	}
	return "unbound"
}

func show = (int n) {
	const a = returned("a", n)
	const b = matched("b", n)
	const c = passed_on("c", n) !! Out(0, "passed")
	const d = or_return("d", n)
	Console.write_line("\\{a.text} \\{b.text} \\{c.text} \\{d.text} \\{bound("e", n)}")
}

pub func main = () {
	show(4)
	show(-4)
	const [n, word] = async { let Thread(pair(3)).start() } !! [0, "none"]
	Console.write_line("\\{n} \\{word}")
}
`,
		"async_value_owned_result",
		"a4 b4 c4 d4 e4\nnone failed passed returned unbound\n3 p3\n",
		{ raw: true },
	);
});
