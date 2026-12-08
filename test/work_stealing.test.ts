import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Coroutine run queues: a coroutine woken by another goes on the waker's
// worker queue (it usually runs next, on the same thread), and idle
// workers steal what a busy worker cannot get to.

describe("coroutine work stealing", () => {
	test("a coroutine woken by one that never parks still runs", async () => {
		// The waker keeps its worker busy after the send, so the woken
		// receiver, queued on that worker, only runs if another worker
		// steals it.
		const input = `import System

var Atomic<int> seen = Atomic<int>()

func receiver = (Channel<int> ch) {
	const v = ch.receive() !! 0
	seen.store(v)
}

func waker = (Channel<int> ch, out int) {
	Time.sleep_ms(50)
	ch.send(1)
	const deadline = Time.now_ms() + 5000
	while seen.load() == 0 {
		if Time.now_ms() > deadline {
			return 0
		}
	}
	return 1
}

pub func main = () {
	const ch = Channel<int>()
	var ok = 0
	async {
		Coroutine(receiver(ch)).start()
		var w = Coroutine(waker(ch)).start()
		ok = w.result() !! 0
	}
	if ok == 1 {
		Console.write_line("receiver ran")
	}
	if ok == 0 {
		Console.write_line("receiver starved")
	}
}
`;
		await build_and_check_output(input, "work_stealing_starve", "receiver ran\n", true);
	});

	test("ping-pong and fan-out coroutines finish with the right totals", async () => {
		const input = `import System

func ponger = (Channel<int> ping, Channel<int> pong, int n) {
	for i of 0..n {
		pong.send((ping.receive() !! 0) + 1)
	}
}

func driver = (Channel<int> ping, Channel<int> pong, int n, out int) {
	var v = 0
	for i of 0..n {
		ping.send(v)
		v = pong.receive() !! 0
	}
	return v
}

func spawn_one = (int i, Channel<int> log) {
	log.send(i)
}

func fan = (int n, Channel<int> log) {
	async {
		for i of 0..n {
			Coroutine(spawn_one(i, log)).start()
		}
	}
}

pub func main = () {
	const ping = Channel<int>()
	const pong = Channel<int>()
	var last = 0
	async {
		Coroutine(ponger(ping, pong, 5000)).start()
		var t = Coroutine(driver(ping, pong, 5000)).start()
		last = t.result() !! 0
	}
	Console.write_line("\\{last}")
	const log = Channel<int>()
	async {
		Coroutine(fan(2000, log)).start()
	}
	log.close()
	var total = 0
	for v of log {
		total += v
	}
	Console.write_line("\\{total}")
}
`;
		await build_and_check_output(input, "work_stealing_totals", "5000\n1999000\n", true);
	});
});
