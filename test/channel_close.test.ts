import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers.ts";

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
		Console.write_line("chars: \\{t.result() !! 0}")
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
		Console.write_line("total: \\{t.result() !! 0}")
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

	test("for-of drains a channel until it is closed", async () => {
		const input = `import System

func produce = (Channel<string> ch, int n) {
	for i of 0..n {
		ch.send("m\\{i}")
	}
	ch.close()
}

pub func main = () {
	var ch = Channel<string>()
	async {
		Coroutine(produce(ch, 3)).start()
		var all = ""
		for msg of ch {
			all = all + msg + " "
		}
		Console.write_line(all)
	}
}
`;
		await build_and_check_output(input, "channel_for_of_drain", "m0 m1 m2 \n", true);
	});

	test("for-of over a channel takes break, continue and an update clause", async () => {
		const input = `
var ch = Channel<int>()
for i of 1..8 {
	ch.send(i)
}
ch.close()
var seen = 0
var total = 0
for v of ch; seen += 1 {
	if v == 2 {
		continue
	}
	if v == 5 {
		break
	}
	total += v
}
const rest = ch.receive() !! -1
Console.write_line("\\{total} \\{seen} \\{rest}")
`;
		await build_and_check_output(input, "channel_for_of_break", "8 4 6\n", false, { js: true });
	});

	test("for-of over a nullable channel binds the nullable", async () => {
		const input = `
var ch = Channel<int?>()
ch.send(4)
ch.send(null)
ch.send(6)
ch.close()
var total = 0
var nulls = 0
for v of ch {
	total += v ?? 0
	if v == null {
		nulls += 1
	}
}
Console.write_line("\\{total} \\{nulls}")
`;
		await build_and_check_output(input, "channel_for_of_nullable", "10 1\n", false);
	});

	test("for-of over a channel refuses ref and a call", () => {
		const prelude = `func make = (out Channel<int>) {
	return Channel<int>()
}
`;
		const by_ref = compile_module(`var ch = Channel<int>()
for ref v of ch {
	Console.write_line("\\{v}")
}
`);
		expect(by_ref.map((e) => e.message)).toContain(
			"'ref' iteration is not supported for a Channel — each received value is the loop's own",
		);
		const by_call = compile_module(`${prelude}for v of make() {
	Console.write_line("\\{v}")
}
`);
		expect(by_call.map((e) => e.message).join("\n")).toContain(
			"'for x of' over a Channel needs a named channel",
		);
	});
});
