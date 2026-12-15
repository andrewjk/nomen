import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("task_cancelled_result");

// `Task.result()` returns `T ! Cancelled`: a waiter cancelled before the task
// it waits on finishes gets `.cancelled` instead of a zero value. A fallible
// task's own errors join Cancelled in one flat set (`int ! FetchError,
// Cancelled`); an anonymous error set can't join a set, so it stays whole
// inside the value.

const fetch_decl = `
error FetchError {
	case notfound
}

func fetch = (int n, out int ! FetchError) {
	if n == 0 {
		return .notfound
	}
	return n * 10
}
`;

describe("Task.result() reports a cancelled wait", () => {
	// slow ignores cancellation for 300ms, so the waiter's wait is still
	// open when the 50ms timeout cancels it — a parked coroutine and a
	// blocked thread both stop waiting.
	batch.test(
		"a waiter cancelled by its nursery's timeout gets .cancelled",
		`
import System

func slow = (out int) {
	const start = Time.now_ms()
	while Time.now_ms() < start + 300 {
	}
	return 7
}

func waiter = () {
	async {
		var t = Thread(slow()).start()
		match t.result() {
			case .ok(v) -> Console.write_line("ok \\{v}")
			case .fail(e) -> Console.write_line("cancelled")
		}
	}
}

pub func main = () {
	async(timeout = 50) {
		Coroutine(waiter()).start()
	}
	async(timeout = 50) {
		Thread(waiter()).start()
	}
	Console.write_line("done")
}
`,
		"task_result_cancelled_wait",
		"cancelled\ncancelled\ndone\n",
		{ raw: true },
	);

	batch.test(
		"an uncancelled wait is ok",
		`
import System

func slow = (out int) {
	Time.sleep_ms(20)
	return 7
}

pub func main = () {
	async {
		var t = Thread(slow()).start()
		match t.result() {
			case .ok(v) -> Console.write_line("ok \\{v}")
			case .fail(e) -> Console.write_line("cancelled")
		}
	}
}
`,
		"task_result_ok_wait",
		"ok 7\n",
		{ raw: true, js: true },
	);

	batch.test(
		"a fallible task's errors flatten with Cancelled",
		`
import System
${fetch_decl}
func load = (int n, out int ! FetchError, Cancelled) {
	async {
		var t = Coroutine(fetch(n)).start()
		return t.result()!
	}
}

func show = (int n) {
	async {
		var t = Thread(fetch(n)).start()
		match t.result() {
			case .ok(v) -> Console.write_line("ok \\{v}")
			case .fail(e) {
				match e {
					case .FetchError(f) -> Console.write_line("fetch failed")
					case .Cancelled(c) -> Console.write_line("cancelled")
				}
			}
		}
	}
}

pub func main = () {
	Console.write_line("\\{load(4) !! -1}")
	Console.write_line("\\{load(0) !! -1}")
	show(2)
	show(0)
}
`,
		"task_result_flattened",
		"40\n-1\nok 20\nfetch failed\n",
		{ raw: true, js: true },
	);

	// `!` can't widen one set into a larger one, so the specialized
	// result() unpacks the task's set by hand.
	batch.test(
		"a composed task error re-tags into the flattened set",
		`
import System

error AError {
	case a
}

error BError {
	case b
}

func work = (int n, out int ! AError, BError) {
	if n == 1 {
		return AError.a
	}
	if n == 2 {
		return BError.b
	}
	return n
}

func show = (int n) {
	async {
		var t = Thread(work(n)).start()
		match t.result() {
			case .ok(v) -> Console.write_line("ok \\{v}")
			case .fail(e) {
				match e {
					case .AError(x) -> Console.write_line("a")
					case .BError(x) -> Console.write_line("b")
					case .Cancelled(x) -> Console.write_line("cancelled")
				}
			}
		}
	}
}

func run = (int n, out int ! AError, BError, Cancelled) {
	async {
		var t = Coroutine(work(n)).start()
		return t.result()!
	}
}

func save = (int n, out ! AError, BError) {
	if n == 1 {
		return AError.a
	}
	if n == 2 {
		return BError.b
	}
}

func name = (int n, out string ! AError, BError) {
	if n == 1 {
		return AError.a
	}
	return "name \\{n}"
}

pub func main = () {
	async {
		var s = Thread(save(2)).start()
		match s.result() {
			case .ok {
				Console.write_line("saved")
			}
			case .fail(e) {
				match e {
					case .AError(x) -> Console.write_line("save a")
					case .BError(x) -> Console.write_line("save b")
					case .Cancelled(x) -> Console.write_line("save cancelled")
				}
			}
		}
		var w = Thread(name(3)).start()
		Console.write_line(w.result() !! "none")
		var w2 = Thread(name(1)).start()
		Console.write_line(w2.result() !! "none")
		show(0)
		show(1)
		show(2)
		Console.write_line("\\{run(5) !! -1}")
		Console.write_line("\\{run(2) !! -1}")
	}
}
`,
		"task_result_composed_error",
		"save b\nname 3\nnone\nok 0\na\nb\n5\n-1\n",
		{ raw: true, js: true },
	);

	batch.test(
		"an anonymous error set stays whole inside the value",
		`
import System

func pick = (int n, out int ! [.low, .high]) {
	if n < 0 {
		return .low
	}
	return n
}

pub func main = () {
	async {
		var t = Thread(pick(-1)).start()
		const inner = t.result() !! return
		Console.write_line("\\{inner !! 99}")
		var u = Thread(pick(5)).start()
		const v = u.result() !! return
		Console.write_line("\\{v !! 99}")
	}
}
`,
		"task_result_anon_error",
		"99\n5\n",
		{ raw: true, js: true },
	);

	test("a bare result() value is a Result, not T", () => {
		const input = `
import System

func compute = (out int) {
	return 1
}

pub func main = () {
	var t = Thread(compute()).start()
	const int n = t.result()
	Console.write_line("\\{n}")
}
`;
		expect(parse_with_imports(input).errors.length).toBeGreaterThan(0);
	});
});
