import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Channel.close() and the `T ! ChannelError` receive: queued messages still
// arrive after a close, then receive reports `.closed`; a close wakes every
// waiter (parked coroutines and blocked threads alike); sending on a closed
// channel aborts.

describe("Channel close", () => {
	test("receive drains the queue, then reports closed", async () => {
		const input = `
var ch = Channel<int>()
ch.send(1)
ch.send(2)
ch.close()
ch.close()
var total = 0
var done = false
while !done {
	match ch.receive() {
		case .ok(v) -> total += v
		case .fail(e) {
			match e {
				case .closed -> done = true
				case .cancelled -> done = true
			}
		}
	}
}
Console.write_line("total: \\{total}")
`;
		await build_and_check_output(input, "channel_close_drain", "total: 3\n", false, { js: true });
	});

	test("close wakes a coroutine parked on an empty channel", async () => {
		const input = `import System

func consume = (Channel<string> ch, out int) {
	var count = 0
	var open = true
	while open {
		match ch.receive() {
			case .ok(s) -> count += s.length
			case .fail(_) -> open = false
		}
	}
	return count
}

pub func main = () {
	var ch = Channel<string>()
	async {
		var t = Coroutine(consume(ch)).start()
		ch.send("ab")
		ch.send("cde")
		ch.close()
		Console.write_line("chars: \\{t.result()}")
	}
}
`;
		await build_and_check_output(input, "channel_close_wakes_coroutine", "chars: 5\n", true);
	});

	test("close wakes a thread blocked on an empty channel", async () => {
		const input = `import System

func consume = (Channel<int> ch, out int) {
	var total = 0
	var open = true
	while open {
		match ch.receive() {
			case .ok(v) -> total += v
			case .fail(_) -> open = false
		}
	}
	return total
}

pub func main = () {
	var ch = Channel<int>()
	async {
		var t = Thread(consume(ch)).start()
		ch.send(40)
		ch.send(2)
		ch.close()
		Console.write_line("total: \\{t.result()}")
	}
}
`;
		await build_and_check_output(input, "channel_close_wakes_thread", "total: 42\n", true);
	});

	test("a struct payload comes out of a Result receive whole", async () => {
		const input = `
struct Point {
	var int x
	var int y
}

var ch = Channel<Point>()
ch.send(Point(3, 4))
ch.close()
const p = ch.receive() !! Point(0, 0)
const q = ch.receive() !! Point(9, 9)
Console.write_line("\\{p.x} \\{p.y} \\{q.x} \\{q.y}")
`;
		await build_and_check_output(input, "channel_close_struct", "3 4 9 9\n", false, { js: true });
	});

	test("sending on a closed channel aborts with an explanation", async () => {
		const input = `import System

pub func main = () {
	var ch = Channel<int>()
	ch.close()
	Console.write_line("closed")
	ch.send(1)
}
`;
		let failed = false;
		try {
			await build_and_check_output(input, "channel_send_closed", "closed\n", true, {
				audit: false,
			});
		} catch (e) {
			failed = true;
			const err = e as { stderr?: string; message?: string };
			const text = (err.stderr ?? "") + (err.message ?? "");
			expect(text).toContain("send on a closed Channel");
		}
		expect(failed).toBe(true);
	});
});
