import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Time.sleep_ms parks a coroutine on the timer (its worker runs other
// coroutines meanwhile) and stops early when the task is cancelled.

describe("Time.sleep_ms in tasks", () => {
	test("sleeping coroutines share one worker", async () => {
		const input = `import System

func nap = (out int) {
	Time.sleep_ms(200)
	return 1
}

pub func main = () {
	Task.set_pool_size(1)
	const start = Time.now_ms()
	var total = 0
	async {
		var a = Coroutine(nap()).start()
		var b = Coroutine(nap()).start()
		var c = Coroutine(nap()).start()
		var d = Coroutine(nap()).start()
		total = (a.result() !! 0) + (b.result() !! 0) + (c.result() !! 0) + (d.result() !! 0)
	}
	const took = Time.now_ms() - start
	if took < 600 {
		Console.write_line("\\{total} naps overlapped")
	}
	if took >= 600 {
		Console.write_line("\\{total} naps ran one after another (\\{took} ms)")
	}
}
`;
		await build_and_check_output(input, "sleep_park_overlap", "4 naps overlapped\n", true);
	});

	test("a nursery timeout cuts a long sleep short", async () => {
		const input = `import System

func long_nap = () {
	Time.sleep_ms(5000)
}

pub func main = () {
	const start = Time.now_ms()
	async(timeout = 50) {
		Coroutine(long_nap()).start()
		Thread(long_nap()).start()
	}
	const took = Time.now_ms() - start
	if took < 2000 {
		Console.write_line("woke early")
	}
	if took >= 2000 {
		Console.write_line("slept \\{took} ms")
	}
}
`;
		await build_and_check_output(input, "sleep_park_cancel", "woke early\n", true);
	});
});
