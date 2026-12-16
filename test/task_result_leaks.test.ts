import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("task_result_leaks");

// Task results that own heap memory beyond a bare string — `T ! E` results
// and tuples — are freed when nobody reads them, and tuples holding strings
// are owned through `!!` and `match` (FOLLOWUP.md, "Tuples holding owned
// values").

const helpers = `
mv error FetchError {
	case notfound(string why)
}

func word = (string s, out string ! FetchError) {
	return s + "!"
}

func bad = (string s, out string ! FetchError) {
	return FetchError.notfound("no " + s)
}

func pair = (int n, out [int, string]) {
	return [n, "x" + n.to_string()]
}

func lit_pair = (out [int, string]) {
	return [1, "lit"]
}

func quick = (int n, out string ! Cancelled) {
	return "quick" + n.to_string()
}

func slow = (int n, out string ! Cancelled) {
	for i of 0..50 {
		Task.sleep_ms(1)!
	}
	return "slow" + n.to_string()
}
`;

const fallbacks = `import System

pub func main = () {
	var ch = Channel<[int, string]>(4)
	ch.close()
	const b = ch.receive() !! [0, "fallback"]
	var name = "named" + 3.to_string()
	const c = ch.receive() !! [0, mv name]
	const [f, g] = ch.receive() !! [0, "fb"]
	var other = "other" + 4.to_string()
	const [h, i] = ch.receive() !! [0, mv other]
	Console.write_line(b._1 + " " + c._1 + " " + g + " " + i)
}
`;

describe("task result leaks", () => {
	batch.test(
		"unread fallible and tuple results are freed",
		`import System
${helpers}
pub func main = () {
	async {
		var a = Coroutine(word("hi")).start()
		a.wait()
		var b = Coroutine(pair(2)).start()
		b.wait()
		var c = Coroutine(lit_pair()).start()
		c.wait()
		var e = Thread(bad("x")).start()
		e.discard()
		var won = Task.race(Thread(quick(4)).start(), Thread(slow(5)).start())
		won.wait()
	}
	Console.write_line("done")
}
`,
		"task_result_leaks_unread",
		"done\n",
		{ raw: true },
	);

	batch.test(
		"a tuple result read through !! and match",
		`import System
${helpers}
pub func main = () {
	async {
		var d = Thread(pair(3)).start()
		const r = d.result() !! [0, ""]
		Console.write_line(r._1)
		var t = Thread(pair(6)).start()
		match t.result() {
			case .ok(v) -> Console.write_line(v._1)
			case .fail(err) -> Console.write_line("fail")
		}
		var u = Thread(pair(7)).start()
		const ru = u.result()
		match ru {
			case .ok(v) -> Console.write_line(v._1)
			case .fail(err) -> Console.write_line("fail")
		}
	}
}
`,
		"task_result_leaks_read",
		"x3\nx6\nx7\n",
		{ raw: true },
	);

	batch.test(
		"a tuple !! fallback owns its strings",
		fallbacks,
		"task_result_leaks_fallback",
		"fallback named3 fb other4\n",
		{ raw: true },
	);

	// Without the audit runtime: its free tolerates a literal's bytes, which
	// the system allocator does not.
	batch.test(
		"a tuple !! fallback owns its strings (system allocator)",
		fallbacks,
		"task_result_leaks_fallback_plain",
		"fallback named3 fb other4\n",
		{ raw: true, audit: false },
	);

	// The match must not free the payload the arm moved out, and the local
	// it moved into frees it.
	batch.test(
		"an arm moving its tuple binding out keeps it alive",
		`import System
${helpers}
func first = (out [int, string]) {
	var res = [0, ""]
	async {
		var t = Thread(pair(1)).start()
		match t.result() {
			case .ok(v) -> res = mv v
			case .fail(e) -> res = [0, "f"]
		}
	}
	return res
}

func second = (out [int, string]) {
	var res = [0, ""]
	async {
		var t = Thread(pair(2)).start()
		const r = t.result()
		match r {
			case .ok(v) -> res = mv v
			case .fail(e) -> res = [0, "f"]
		}
	}
	return res
}

pub func main = () {
	const f = first()
	const s = second()
	Console.write_line(f._1 + " " + s._1)
}
`,
		"task_result_leaks_moved_binding",
		"x1 x2\n",
		{ raw: true },
	);

	// A nested tuple's inner strings aren't owned yet (FOLLOWUP.md, "Nested
	// tuples"), so this checks the values only.
	batch.test(
		"Task.all over a tuple-returning task reads through !!",
		`import System

func pair = (int n, out [int, string]) {
	return [n, "x" + n.to_string()]
}

func word = (int n, out string) {
	return "w" + n.to_string()
}

pub func main = () {
	async {
		var both = Task.all(Thread(pair(1)).start(), Thread(word(2)).start())
		const [p, w] = both.result() !! [[0, ""], ""]
		Console.write_line("\\{p._1} \\{w}")
	}
	async {
		var both = Task.all(Thread(pair(3)).start(), Thread(word(4)).start())
		const r = both.result() !! [[0, "f"], "g"]
		Console.write_line("\\{r._0._1} \\{r._1}")
	}
}
`,
		"task_result_leaks_nested_all",
		"x1 w2\nx3 w4\n",
		{ raw: true, audit: false },
	);
});
