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

func fetch = (int v, out int ! FetchError, Cancelled) {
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
});
