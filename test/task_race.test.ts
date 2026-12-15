import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("task_race");

// Task.race(...Task<T>) returns a task that finishes with whichever input
// finishes first, takes its result (errors included) and cancels the rest.
// The inputs stay in their own async block, which still joins them.

const helpers = `
error FetchError {
	case notfound
}

func after = (int ms, int v, out int ! FetchError, Cancelled) {
	for i of 0..ms {
		Task.sleep_ms(1)!
	}
	if v < 0 {
		return .notfound
	}
	return v
}

func label = (int ms, string s, out string ! Cancelled) {
	for i of 0..ms {
		Task.sleep_ms(1)!
	}
	return s
}
`;

describe("Task.race", () => {
	batch.test(
		"the first task to finish wins and the loser is cancelled",
		`import System
${helpers}
pub func main = () {
	const t0 = Time.now_ms()
	async {
		var page = Task.race(
			Coroutine(label(10, "cache")).start(),
			Thread(label(3000, "db")).start(),
		)
		Console.write_line(page.result() !! "none")
	}
	Console.write_line("\\{Time.now_ms() - t0 < 2000}")
}
`,
		"race_first_wins",
		"cache\ntrue\n",
		{ raw: true },
	);

	batch.test(
		"a failing winner's error is the race's; a failing loser is ignored",
		`import System
${helpers}
pub func main = () {
	async {
		var t = Task.race(Coroutine(after(5, -1)).start(), Coroutine(after(500, 2)).start())
		Console.write_line("\\{t.result() !! -7}")
	}
	async {
		var t = Task.race(Thread(after(5, 3)).start(), Thread(after(20, -1)).start())
		Console.write_line("\\{t.result() !! -7}")
	}
}
`,
		"race_errors",
		"-7\n3\n",
		{ raw: true },
	);

	batch.test(
		"three inputs, and a race as an input",
		`import System
${helpers}
pub func main = () {
	async {
		const inner = Task.race(Coroutine(label(300, "a")).start(), Coroutine(label(10, "b")).start())
		var t = Task.race(mv inner, Coroutine(label(200, "c")).start(), Thread(label(400, "d")).start())
		Console.write_line(t.result() !! "?")
	}
}
`,
		"race_nested",
		"b\n",
		{ raw: true },
	);

	batch.test(
		"cancelling a race cancels its inputs",
		`import System
${helpers}
pub func main = () {
	const t0 = Time.now_ms()
	async {
		var t = Task.race(Coroutine(label(3000, "x")).start(), Thread(label(3000, "y")).start())
		t.cancel()
		Console.write_line(t.result() !! "cancelled")
	}
	Console.write_line("\\{Time.now_ms() - t0 < 2000}")
}
`,
		"race_cancel",
		"cancelled\ntrue\n",
		{ raw: true },
	);
});

// Task.all(a, b) / Task.all(a, b, c) waits for every input and finishes with
// a tuple of their results, errors included. Cancelling it cancels them all.

const all_helpers = `
error FetchError {
	case notfound
}

func num = (uint64 ms, int v, out int ! FetchError) {
	Time.sleep_ms(ms)
	if v < 0 {
		return .notfound
	}
	return v
}

func slow = (int ms, int v, out int ! Cancelled) {
	for i of 0..ms {
		Task.sleep_ms(1)!
	}
	return v
}

func word = (uint64 ms, string s, out string) {
	Time.sleep_ms(ms)
	return s + "!"
}
`;

describe("Task.all", () => {
	batch.test(
		"a failed input doesn't stop the other",
		`import System
${all_helpers}
pub func main = () {
	async {
		var both = Task.all(Coroutine(num(2, -1)).start(), Thread(num(30, 7)).start())
		const [a, b] = both.result() !! [.fail(.notfound), .fail(.notfound)]
		Console.write_line("\\{a !! -1} \\{b !! -1}")
	}
}
`,
		"all_settled",
		"-1 7\n",
		{ raw: true },
	);

	batch.test(
		"three inputs of different types",
		`import System
${all_helpers}
pub func main = () {
	async {
		var three = Task.all(
			Coroutine(num(5, 1)).start(),
			Thread(word(10, "x")).start(),
			Coroutine(num(1, 3)).start(),
		)
		const [a, s, c] = three.result() !! [.ok(0), "", .ok(0)]
		Console.write_line("\\{a !! -1} \\{s} \\{c !! -1}")
	}
	async {
		var two = Task.all(Coroutine(word(1, "a")).start(), Thread(word(5, "b")).start())
		const [a, b] = two.result() !! ["", ""]
		Console.write_line(a + b)
	}
}
`,
		"all_three",
		"1 x! 3\na!b!\n",
		{ raw: true },
	);

	batch.test(
		"cancelling it cancels its inputs",
		`import System
${all_helpers}
pub func main = () {
	const t0 = Time.now_ms()
	async {
		var both = Task.all(Coroutine(slow(3000, 1)).start(), Thread(slow(3000, 2)).start())
		both.cancel()
		const [a, b] = both.result() !! [.ok(0), .ok(0)]
		Console.write_line("\\{a !! -1} \\{b !! -1}")
	}
	Console.write_line("\\{Time.now_ms() - t0 < 2000}")
}
`,
		"all_cancel",
		"-1 -1\ntrue\n",
		{ raw: true },
	);
});
