import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `Task.check_cancelled()` fails with `Cancelled.cancelled` once the running
// task has been asked to cancel, so a loop leaves through an ordinary `!`
// early return. A value-less result's `!` now works in any fallible function,
// which is what lets it sit inside an `out T ! Cancelled` function.

describe("Task.check_cancelled()", () => {
	test("a cancelled thread leaves its loop through !", async () => {
		const input = `
import System

func endless = (out int ! Cancelled) {
	var spins = 0
	while true {
		Task.check_cancelled()!
		spins += 1
	}
	return spins
}

pub func main = () {
	async {
		var t = Thread(endless()).start()
		Time.sleep_ms(20)
		t.cancel()
		match t.result() {
			case .ok(v) -> Console.write_line("finished")
			case .fail(e) -> Console.write_line("stopped")
		}
	}
	async(timeout = 30) {
		var _ = Thread(endless()).start()
	}
	Console.write_line("done")
}
`;
		await build_and_check_output(input, "check_cancelled_thread", "stopped\ndone\n", true);
	});

	test("outside any task it succeeds", async () => {
		const input = `
import System

func crunch = (int n, out int ! Cancelled) {
	var total = 0
	for i of 0..n {
		Task.check_cancelled()!
		total += i
	}
	return total
}

pub func main = () {
	Console.write_line("\\{Task.current_cancelled()}")
	Console.write_line("\\{crunch(10) !! -1}")
}
`;
		await build_and_check_output(input, "check_cancelled_outside", "false\n45\n", true, {
			js: true,
		});
	});
});

describe("Task.sleep_ms()", () => {
	test("a cancelled sleeper leaves its loop through !", async () => {
		const input = `
import System

func watch = (out int ! Cancelled) {
	var polls = 0
	while true {
		polls += 1
		Task.sleep_ms(5)!
	}
	return polls
}

pub func main = () {
	async {
		var t = Thread(watch()).start()
		Time.sleep_ms(30)
		t.cancel()
		match t.result() {
			case .ok(v) -> Console.write_line("finished")
			case .fail(e) -> Console.write_line("stopped")
		}
		var c = Coroutine(watch()).start()
		Time.sleep_ms(30)
		c.cancel()
		match c.result() {
			case .ok(v) -> Console.write_line("finished")
			case .fail(e) -> Console.write_line("stopped")
		}
	}
	Console.write_line("done")
}
`;
		await build_and_check_output(input, "task_sleep_cancelled", "stopped\nstopped\ndone\n", true);
	});

	test("outside any task it sleeps and succeeds", async () => {
		const input = `
import System

func nap = (out int ! Cancelled) {
	Task.sleep_ms(10)!
	return 7
}

pub func main = () {
	Console.write_line("\\{nap() !! -1}")
}
`;
		await build_and_check_output(input, "task_sleep_outside", "7\n", true, { js: true });
	});
});

describe("a value-less result's ! in a value-returning function", () => {
	test("the failure becomes the enclosing result's fail", async () => {
		const input = `
import System

error AError {
	case a
}

error BError {
	case b
}

func check_a = (int n, out ! AError) {
	if n == 1 {
		return .a
	}
}

func one = (int n, out int ! AError) {
	check_a(n)!
	return n * 2
}

func two = (int n, out string ! AError, BError) {
	check_a(n)!
	if n == 2 {
		return BError.b
	}
	return "s \\{n}"
}

pub func main = () {
	Console.write_line("\\{one(3) !! -1}")
	Console.write_line("\\{one(1) !! -1}")
	Console.write_line(two(3) !! "none")
	match two(1) {
		case .ok(v) -> Console.write_line(v)
		case .fail(e) {
			match e {
				case .AError(x) -> Console.write_line("a")
				case .BError(x) -> Console.write_line("b")
			}
		}
	}
	Console.write_line(two(2) !! "none")
}
`;
		await build_and_check_output(
			input,
			"unit_propagate_into_value",
			"6\n-1\ns 3\na\nnone\n",
			true,
			{
				js: true,
			},
		);
	});

	test("a unit function that falls off its end is ok on every backend", async () => {
		const input = `
import System

error AError {
	case a
}

func check_a = (int n, out ! AError) {
	if n == 1 {
		return .a
	}
}

func run = (int n, out ! AError) {
	check_a(n)!
	Console.write_line("passed \\{n}")
}

pub func main = () {
	var _ = run(3)
	match check_a(3) {
		case .ok -> Console.write_line("ok")
		case .fail(e) -> Console.write_line("fail")
	}
}
`;
		await build_and_check_output(input, "unit_result_fallthrough", "passed 3\nok\n", true, {
			js: true,
		});
	});
});
