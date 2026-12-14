import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import { compile_module } from "./spec/_helpers.ts";

const batch = output_batch("channel_bounded");

// Bounded Channel<T>(capacity): send waits while the queue is full — a
// coroutine parks, a thread blocks — and a receive (or close) makes room.

describe("Bounded Channel", () => {
	test("a full channel's send parks the coroutine until a receive", async () => {
		const input = `import System

func produce = (Channel<int> ch, Channel<string> log) {
	for i of 0..5 {
		ch.send(i)
		log.send("sent \\{i}")
	}
	ch.close()
}

pub func main = () {
	var ch = Channel<int>(2)
	var log = Channel<string>()
	async {
		Coroutine(produce(ch, log)).start()
		Coroutine.yield()
		var total = 0
		for v of ch {
			total += v
		}
		log.close()
		var lines = 0
		for line of log {
			lines += 1
		}
		Console.write_line("total \\{total}, \\{lines} sends logged")
	}
}
`;
		await build_and_check_output(
			input,
			"channel_bounded_coroutine",
			"total 10, 5 sends logged\n",
			true,
		);
	});

	test("a full channel's send blocks a thread until a receive", async () => {
		const input = `import System

func produce = (Channel<string> ch) {
	for i of 0..6 {
		ch.send("m\\{i}")
	}
	ch.close()
}

pub func main = () {
	var ch = Channel<string>(1)
	async {
		Thread(produce(ch)).start()
		var all = ""
		for msg of ch {
			all = all + msg
		}
		Console.write_line(all)
	}
}
`;
		await build_and_check_output(input, "channel_bounded_thread", "m0m1m2m3m4m5\n", true);
	});

	batch.test(
		"a bounded channel below capacity never waits",
		`
var ch = Channel<int>(3)
ch.send(1)
ch.send(2)
ch.send(3)
const a = ch.receive() !! 0
ch.send(4)
ch.close()
var total = a
for v of ch {
	total += v
}
Console.write_line("\\{total}")
`,
		"channel_bounded_below",
		"10\n",
		{ js: true },
	);

	test("a capacity below 1 panics", async () => {
		const input = `
var ch = Channel<int>(0)
ch.send(1)
`;
		let failed = false;
		try {
			await build_and_check_output(input, "channel_bounded_zero", "", false);
		} catch (e) {
			failed = true;
			expect(String(e)).toContain("a bounded Channel needs a capacity of at least 1");
		}
		expect(failed).toBe(true);
	});

	test("the capacity is an int", () => {
		const errors = compile_module(`var ch = Channel<int>("big")\n`);
		expect(errors.length).toBeGreaterThan(0);
	});
});
