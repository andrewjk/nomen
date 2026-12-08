import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Cancellation reaches the whole task tree: cancelling a task is seen by the
// tasks it started, and by the tasks those started.

describe("cancellation reaches descendant tasks", () => {
	test("a nursery timeout reaches a grandchild coroutine", async () => {
		const input = `import System

func leaf = (out int) {
	var n = 0
	while !Task.current_cancelled() && n < 300 {
		Time.sleep_ms(10)
		n += 1
	}
	return n
}

func middle = (Channel<string> log) {
	const n = Coroutine(leaf()).start().result() !! 0
	if n < 300 {
		log.send("leaf stopped early")
	}
	if Task.current_cancelled() {
		log.send("middle cancelled")
	}
}

pub func main = () {
	const log = Channel<string>()
	async(timeout = 50) {
		Coroutine(middle(log)).start()
	}
	log.close()
	for line of log {
		Console.write_line(line)
	}
}
`;
		await build_and_check_output(
			input,
			"cancel_tree_grandchild",
			"leaf stopped early\nmiddle cancelled\n",
			true,
		);
	});

	test("Task.cancel wakes a descendant parked on a channel", async () => {
		const input = `import System

func waiter = (Channel<int> never, Channel<string> log) {
	match never.receive() {
		case .ok(_) -> log.send("got a message")
		case .fail(e) {
			if e == .cancelled {
				log.send("waiter cancelled")
			}
		}
	}
}

func parent = (Channel<int> never, Channel<string> log) {
	async {
		Coroutine(waiter(never, log)).start()
	}
	log.send("parent joined")
}

pub func main = () {
	const never = Channel<int>()
	const log = Channel<string>()
	async {
		var t = Coroutine(parent(never, log)).start()
		Time.sleep_ms(30)
		t.cancel()
	}
	log.close()
	for line of log {
		Console.write_line(line)
	}
}
`;
		await build_and_check_output(
			input,
			"cancel_tree_channel",
			"waiter cancelled\nparent joined\n",
			true,
		);
	});

	test("a sibling tree is not cancelled", async () => {
		const input = `import System

func leaf = (out int) {
	var n = 0
	while !Task.current_cancelled() && n < 5 {
		Time.sleep_ms(10)
		n += 1
	}
	return n
}

func branch = (out int) {
	return Coroutine(leaf()).start().result() !! 0
}

pub func main = () {
	async {
		var a = Coroutine(branch()).start()
		var b = Coroutine(branch()).start()
		a.cancel()
		Console.write_line("b \\{b.result() !! 0}")
	}
}
`;
		await build_and_check_output(input, "cancel_tree_sibling", "b 5\n", true);
	});
});
