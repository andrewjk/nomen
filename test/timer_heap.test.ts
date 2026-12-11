import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Timed parks (Time.sleep_ms, receive_for, ChannelSet.wait_for) share one
// min-heap of deadlines (src/build_common/channel_set_runtime.ts). Mixed
// deadlines exercise its ordering; waits a send ends early take their timer
// out of the middle of the heap; waits nothing ends fire from the top.

describe("timer heap", () => {
	test("many sleepers and timed receives, woken early or timing out", async () => {
		const input = `
import System

func sleeper = (int k, Channel<int> results) {
	Time.sleep_ms((k * 13 % 40 + 1) as uint64)
	results.send(3)
}

func waiter = (Channel<int> ch, int ms, Channel<int> results) {
	match ch.receive_for(ms) {
		case .ok(v) -> results.send(1)
		case .fail(e) -> results.send(2)
	}
}

pub func main = () {
	var results = Channel<int>()
	var pings = Channel<int>()
	var silent = Channel<int>()
	async {
		for k of 0..300 {
			Coroutine(sleeper(k, results)).start()
			Coroutine(waiter(pings, 10000, results)).start()
			Coroutine(waiter(silent, 20 + k % 30, results)).start()
		}
		Time.sleep_ms(50)
		for k of 0..300 {
			pings.send(k)
		}
	}
	var woken = 0
	var timed_out = 0
	var slept = 0
	for k of 0..900 {
		const r = results.receive() !! 0
		switch {
			case r == 1 -> woken += 1
			case r == 2 -> timed_out += 1
			case r == 3 -> slept += 1
		}
	}
	Console.write_line("\\{woken} \\{timed_out} \\{slept}")
}
`;
		await build_and_check_output(input, "timer_heap_mixed", "300 300 300\n", true);
	});
});
