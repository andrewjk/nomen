import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("return_in_nursery");

// A `return` lexically inside an `async { }` block must route through the
// block's nursery join before leaving the function. Emitting the return
// ahead of the join skipped the per-future wait+release (leaking every
// task's machinery — future, result slot, cancel flag, closure, env) and
// broke the structured-concurrency contract: block-scoped resources could
// die under still-running tasks. Both backends now re-emit the join
// sequence on the return path (innermost nursery first).

describe("return inside an async block joins the nursery", () => {
	batch.test(
		"return of a value computed inside the block (the demo's leak shape)",
		`import System

func work = (string letter, out string) {
	Time.sleep_ms(30)
	return letter
}

func run_fetch = (out string) {
	async {
		var ta = Thread(work("A")).start()
		var tb = Thread(work("B")).start()
		return (ta.result() !! "") + (tb.result() !! "")
	}
}

pub func main = () {
	Console.write_line(run_fetch())
}
`,
		"ret_async_string",
		"AB\n",
		{ raw: true },
	);

	batch.test(
		"early return from an if inside the block",
		`import System

func work = (uint64 n, out uint64) {
	Time.sleep_ms(30)
	return n * 2
}

func pick = (uint64 n, out uint64) {
	async {
		if n > 0 {
			var t = Thread(work(n)).start()
			return t.result_uint64()
		}
		var f = Coroutine(work(21)).start()
		Console.write_line("fallback")
		var uint64 _ = f.result_uint64()
	}
	return 0
}

pub func main = () {
	Console.write_line(pick(10).to_string())
}
`,
		"ret_async_if",
		"20\n",
		{ raw: true },
	);

	batch.test(
		"void return inside the block",
		`import System

func work = (uint64 n, out uint64) {
	Time.sleep_ms(30)
	return n
}

func coord = (Channel<uint64> done) {
	async {
		var t = Thread(work(5)).start()
		done.send(t.result_uint64())
		if true {
			return
		}
	}
}

pub func main = () {
	var done = Channel<uint64>()
	coord(done)
	Console.write_line((done.receive() !! 0).to_string())
}
`,
		"ret_async_void",
		"5\n",
		{ raw: true },
	);

	batch.test(
		"return inside a loop inside the block (nested nursery join)",
		`import System

func work = (uint64 n, out uint64) {
	Time.sleep_ms(20)
	return n + 1
}

func first_over = (uint64 limit, out uint64) {
	async {
		var uint64 i = 0
		while i < 5 {
			var t = Thread(work(i)).start()
			var uint64 r = t.result_uint64()
			if r > limit {
				return r
			}
			i += 1
		}
	}
	return 0
}

pub func main = () {
	Console.write_line(first_over(2).to_string())
}
`,
		"ret_async_loop",
		"3\n",
		{ raw: true },
	);
});

// Leaving an `async` block early — `return`, `!`, `break`, `continue` —
// leaves nothing to consume the tasks still running in it, so they are
// cancelled, then joined (the block still can't exit under a running task).
// Falling off the end still waits for every task. `break`/`continue` used
// to skip the join altogether.

const watcher = `
func watch = (Channel<string> log, string name, out int) {
	var n = 0
	while !Task.current_cancelled() && n < 300 {
		Time.sleep_ms(10)
		n += 1
	}
	if n < 300 {
		log.send("\\{name} cancelled")
	}
	return n
}
`;

describe("an early exit from an async block cancels its tasks", () => {
	batch.test(
		"return",
		`import System
${watcher}
func first = (Channel<string> log, out int) {
	async {
		var w = Coroutine(watch(log, "sibling")).start()
		return 1
	}
}

pub func main = () {
	const log = Channel<string>()
	Console.write_line(first(log).to_string())
	log.close()
	for line of log {
		Console.write_line(line)
	}
}
`,
		"early_exit_return",
		"1\nsibling cancelled\n",
		{ raw: true },
	);

	batch.test(
		"a failing ! propagates out of the block",
		`import System
${watcher}
error FetchError {
	case notfound
}

func fetch = (out int ! FetchError) {
	return .notfound
}

func load = (Channel<string> log, out int ! FetchError, Cancelled) {
	async {
		var w = Coroutine(watch(log, "sibling")).start()
		var f = Coroutine(fetch()).start()
		return f.result()!
	}
}

pub func main = () {
	const log = Channel<string>()
	Console.write_line((load(log) !! -1).to_string())
	log.close()
	for line of log {
		Console.write_line(line)
	}
}
`,
		"early_exit_propagate",
		"-1\nsibling cancelled\n",
		{ raw: true },
	);

	batch.test(
		"break and continue out of the block; a break inside it doesn't cancel",
		`import System
${watcher}
func quick = (out int) {
	Time.sleep_ms(20)
	return 7
}

pub func main = () {
	const log = Channel<string>()
	for k of 0..3 {
		async {
			var w = Coroutine(watch(log, "continue \\{k}")).start()
			if k < 2 {
				continue
			}
			w.cancel()
		}
	}
	for k of 0..3 {
		async {
			var w = Coroutine(watch(log, "break")).start()
			break
		}
	}
	var r = 0
	async {
		var q = Coroutine(quick()).start()
		for k of 0..10 {
			if k == 2 {
				break
			}
		}
		r = q.result() !! -1
	}
	Console.write_line(r.to_string())
	log.close()
	for line of log {
		Console.write_line(line)
	}
}
`,
		"early_exit_loops",
		"7\ncontinue 0 cancelled\ncontinue 1 cancelled\ncontinue 2 cancelled\nbreak cancelled\n",
		{ raw: true },
	);
});
