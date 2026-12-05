import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Channel.receive_for(ms): receive with a deadline. `.timeout` when no message
// arrives in time, `.closed` once the channel is closed and drained,
// `.cancelled` on cancellation.

describe("Channel.receive_for", () => {
	test("times out, receives a queued message, and reports closed", async () => {
		const input = `import System

func describe = (Channel<string> ch, int ms, out string) {
	return match ch.receive_for(ms) {
		case .ok(s) -> "got \\{s}"
		case .fail(e) -> match e {
			case .timeout -> "timeout"
			case .closed -> "closed"
			case .cancelled -> "cancelled"
		}
	}
}

pub func main = () {
	const ch = Channel<string>()
	Console.write_line(describe(ch, 20))
	ch.send("hi")
	Console.write_line(describe(ch, 0))
	Console.write_line(describe(ch, -5))
	ch.send("last")
	ch.close()
	Console.write_line(describe(ch, 20))
	Console.write_line(describe(ch, 20))
}
`;
		await build_and_check_output(
			input,
			"channel_receive_for",
			"timeout\ngot hi\ntimeout\ngot last\nclosed\n",
			true,
			{
				js: true,
			},
		);
	});

	test("a thread's receive_for wakes on a send before its deadline", async () => {
		const input = `import System

func late = (Channel<int> ch) {
	Time.sleep_ms(20)
	ch.send(5)
}

pub func main = () {
	const ch = Channel<int>()
	async {
		Thread(late(ch)).start()
		Console.write_line("\\{ch.receive_for(5000) !! -1}")
	}
}
`;
		await build_and_check_output(input, "channel_receive_for_thread", "5\n", true);
	});

	test("a coroutine's receive_for parks until its deadline or a send", async () => {
		const input = `import System

func waiter = (Channel<int> ch, Channel<string> log) {
	match ch.receive_for(30) {
		case .ok(_) -> log.send("early")
		case .fail(e) {
			if e == .timeout {
				log.send("timed out")
			}
		}
	}
	log.send("got \\{ch.receive_for(5000) !! -1}")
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
			"channel_receive_for_coroutine",
			"timed out\ngot 9\n",
			true,
		);
	});
});
