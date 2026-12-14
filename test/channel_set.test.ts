import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";

const batch = output_batch("channel_set");

// ChannelSet: waiting on several channels at once. `wait` returns the index of
// a watched channel holding a message (channels take turns), `.closed`
// once every one is closed and drained, `.cancelled` on cancellation.

describe("ChannelSet", () => {
	test("waits on channels of different types fed by coroutines", async () => {
		const input = `import System

func count_up = (Channel<int> ch, int n) {
	for i of 1..n + 1 {
		ch.send(i)
	}
	ch.close()
}

func words = (Channel<string> ch) {
	ch.send("ab")
	ch.send("cde")
	ch.close()
}

pub func main = () {
	var nums = Channel<int>()
	var text = Channel<string>()
	async {
		Coroutine(count_up(nums, 4)).start()
		Coroutine(words(text)).start()
		var ready = ChannelSet()
		const from_nums = nums.add_to(ready)
		const from_text = text.add_to(ready)
		var total = 0
		var chars = 0
		while true {
			const i = ready.wait() !! break
			if i == from_nums {
				total += nums.receive() !! 0
			}
			if i == from_text {
				const s = text.receive() !! ""
				chars += s.length
			}
		}
		Console.write_line("total \\{total}, chars \\{chars}")
	}
}
`;
		await build_and_check_output(input, "channel_set_coroutines", "total 10, chars 5\n", true);
	});

	test("waits on channels fed by threads", async () => {
		const input = `import System

func feed = (Channel<int> ch, int base) {
	for i of 0..3 {
		ch.send(base + i)
	}
	ch.close()
}

pub func main = () {
	var a = Channel<int>()
	var b = Channel<int>(1)
	async {
		Thread(feed(a, 10)).start()
		Thread(feed(b, 100)).start()
		var ready = ChannelSet()
		a.add_to(ready)
		b.add_to(ready)
		var total = 0
		var picks = 0
		while true {
			match ready.wait() {
				case .ok(i) {
					picks += 1
					if i == 0 {
						total += a.receive() !! 0
					}
					if i == 1 {
						total += b.receive() !! 0
					}
				}
				case .fail(_) {
					break
				}
			}
		}
		Console.write_line("\\{picks} picks, total \\{total}")
	}
}
`;
		await build_and_check_output(input, "channel_set_threads", "6 picks, total 336\n", true);
	});

	batch.test(
		"ready channels take turns, then wait reports closed",
		`
var a = Channel<int>()
var b = Channel<int>()
a.send(1)
a.send(2)
a.send(3)
b.send(4)
a.close()
b.close()
var ready = ChannelSet()
a.add_to(ready)
b.add_to(ready)
var order = ""
while true {
	const i = ready.wait() !! break
	if i == 0 {
		const v = a.receive() !! 0
		order = order + "a\\{v} "
	}
	if i == 1 {
		const v = b.receive() !! 0
		order = order + "b\\{v} "
	}
}
var none = ChannelSet()
const empty = none.wait() !! -1
Console.write_line("\\{order}| \\{empty}")
`,
		"channel_set_turns",
		"a1 b4 a2 a3 | -1\n",
		{ js: true },
	);

	test("a cancelled coroutine's wait reports cancelled", async () => {
		const input = `import System

func watch = (Channel<int> a, out int) {
	var ready = ChannelSet()
	a.add_to(ready)
	var code = 0
	match ready.wait() {
		case .ok(_) -> code = 1
		case .fail(e) {
			match e {
				case .closed -> code = 2
				case .cancelled -> code = 3
			}
		}
	}
	return code
}

pub func main = () {
	var quiet = Channel<int>()
	async {
		var t = Coroutine(watch(quiet)).start()
		t.cancel()
		Console.write_line("\\{t.result() !! 0}")
	}
}
`;
		await build_and_check_output(input, "channel_set_cancel", "3\n", true);
	});

	test("wait_for times out, sees a ready channel, and reports closed", async () => {
		const input = `import System

func name_of = (ChannelTimeoutError e, out string) {
	return match e {
		case .timeout -> "timeout"
		case .closed -> "closed"
		case .cancelled -> "cancelled"
	}
}

func describe = (ChannelSet set, int ms, out string) {
	return match set.wait_for(ms) {
		case .ok(i) -> "ready \\{i}"
		case .fail(e) -> name_of(e)
	}
}

pub func main = () {
	const a = Channel<int>()
	const b = Channel<int>()
	const set = ChannelSet()
	a.add_to(set)
	b.add_to(set)
	Console.write_line(describe(set, 20))
	b.send(7)
	Console.write_line(describe(set, 0))
	const got = b.receive() !! 0
	a.close()
	b.close()
	Console.write_line("\\{got} \\{describe(set, 20)}")
}
`;
		await build_and_check_output(
			input,
			"channel_set_wait_for",
			"timeout\nready 1\n7 closed\n",
			true,
			{
				js: true,
			},
		);
	});

	test("wait_for in a thread wakes on a send before its deadline", async () => {
		const input = `import System

func late = (Channel<int> ch) {
	Time.sleep_ms(20)
	ch.send(5)
}

pub func main = () {
	const ch = Channel<int>()
	const set = ChannelSet()
	ch.add_to(set)
	async {
		Thread(late(ch)).start()
		const i = set.wait_for(5000) !! -1
		Console.write_line("\\{i} \\{ch.receive() !! 0}")
	}
}
`;
		await build_and_check_output(input, "channel_set_wait_for_thread", "0 5\n", true);
	});

	test("a coroutine's wait_for parks until its deadline or a send", async () => {
		const input = `import System

func waiter = (Channel<int> ch, Channel<string> log) {
	const set = ChannelSet()
	ch.add_to(set)
	match set.wait_for(30) {
		case .ok(_) -> log.send("early")
		case .fail(e) {
			if e == .timeout {
				log.send("timed out")
			}
		}
	}
	const i = set.wait_for(5000) !! -1
	log.send("ready \\{i} \\{ch.receive() !! 0}")
}

func late = (Channel<int> ch) {
	Time.sleep_ms(80)
	ch.send(9)
}

pub func main = () {
	const ch = Channel<int>()
	const log = Channel<string>()
	async {
		Coroutine(waiter(ch, log)).start()
		Coroutine(late(ch)).start()
	}
	Console.write_line(log.receive() !! "")
	Console.write_line(log.receive() !! "")
}
`;
		await build_and_check_output(
			input,
			"channel_set_wait_for_coroutine",
			"timed out\nready 0 9\n",
			true,
		);
	});
});
