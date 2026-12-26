import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import {
	UNCANCELLABLE_LOOP_MESSAGE,
	uncancellable_sleep_loop_message,
} from "../src/check/utils/cancel_loops";
import { get_library } from "../src/lib";
import { parse_skipping as parse } from "./parse_with_imports";

// A `while` loop that runs in a task and never checks for cancellation gets a
// warning (src/check/utils/cancel_loops.ts): once cancelled, the task can't
// stop, and whatever waits for it waits until the cancel watchdog fires.

const system = get_library(path.resolve(import.meta.dirname, "../core"));

/** The source lines that carry the uncancellable-loop warning. */
function warned_lines(source: string, message = UNCANCELLABLE_LOOP_MESSAGE): number[] {
	const parsed = parse(source, system);
	expect(parsed.errors).toEqual([]);
	return (parsed.warnings ?? [])
		.filter((w) => w.message === message)
		.map((w) => source.slice(0, w.start).split("\n").length);
}

describe("uncancellable loop warning", () => {
	test("a spawned function's unchecked loop warns", () => {
		const lines = warned_lines(`import System

func spin = (out int) {
	var n = 0
	while n >= 0 {
		n += 1
	}
	return n
}

pub func main = () {
	async {
		var _ = Thread(spin()).start()
	}
}
`);
		expect(lines).toEqual([5]);
	});

	test("check_cancelled, current_cancelled, Task.sleep_ms, a receive or a checking helper silence it", () => {
		const lines = warned_lines(`import System

func polite = (out int ! Cancelled) {
	var n = 0
	while true {
		Task.check_cancelled()!
		n += 1
	}
	return n
}

func polls = () {
	while true {
		if Task.current_cancelled() {
			return
		}
	}
}

func helper = (out bool) {
	return Task.current_cancelled()
}

func via_helper = () {
	var n = 0
	while n < 10 {
		if helper() {
			return
		}
		n += 1
	}
}

func naps = (out ! Cancelled) {
	while true {
		Task.sleep_ms(1)!
	}
}

func drains = (Channel<int> ch) {
	var total = 0
	while true {
		const v = ch.receive() !! break
		total += v
	}
}

pub func main = () {
	var ch = Channel<int>()
	async {
		var _ = Thread(polite()).start()
		Thread(polls()).start()
		Thread(via_helper()).start()
		var _ = Thread(naps()).start()
		Coroutine(drains(ch)).start()
		ch.close()
	}
}
`);
		expect(lines).toEqual([]);
	});

	test("reach follows calls and spawned lambdas, not the spawner", () => {
		const lines = warned_lines(`import System

func inner = (int m) {
	var k = 0
	while k < m {
		k += 1
	}
}

func outer = () {
	inner(5)
}

func lambda_target = (int m) {
	var k = 0
	while k < m {
		k += 1
	}
}

func main_only = () {
	var k = 0
	while k < 3 {
		k += 1
	}
}

pub func main = () {
	main_only()
	async {
		Thread(outer()).start()
		Thread(() => lambda_target(5)).start()
	}
}
`);
		expect(lines).toEqual([5, 16]);
	});

	test("one warning per nest, and counted loops are skipped", () => {
		const lines = warned_lines(`import System

func nested = () {
	var i = 0
	while i < 10 {
		var j = 0
		while j < 10 {
			j += 1
		}
		i += 1
	}
}

func counted = () {
	var total = 0
	var i = 0
	while i < 10; i += 1 {
		var j = 0
		while j < i {
			j += 1
		}
		total += i
	}
}

pub func main = () {
	async {
		Thread(nested()).start()
		Thread(counted()).start()
	}
}
`);
		expect(lines).toEqual([5, 19]);
	});

	test("a plain Time.sleep_ms or wait() doesn't count as a check", () => {
		const source = `import System

func ticks = () {
	var n = 0
	while n >= 0 {
		Time.sleep_ms(5)
		n += 1
	}
}

func work = () {
}

func waits = () {
	async {
		var n = 0
		while n >= 0 {
			const t = Thread(work()).start()
			t.wait()
			n += 1
		}
	}
}

pub func main = () {
	async {
		Thread(ticks()).start()
		Thread(waits()).start()
	}
}
`;
		expect(warned_lines(source, uncancellable_sleep_loop_message("sleep_ms"))).toEqual([5]);
		expect(warned_lines(source)).toEqual([17]);
	});

	test("Time.sleep is told to use Task.sleep, but another sleep isn't", () => {
		const source = `import System

func ticks = () {
	var n = 0
	while n >= 0 {
		Time.sleep(Duration.seconds(1))
		n += 1
	}
}

struct Cat {
	var naps = 0
	func sleep = (ref self) {
		self.naps += 1
	}
}

func purrs = () {
	var cat = Cat()
	while cat.naps >= 0 {
		cat.sleep()
	}
}

pub func main = () {
	async {
		Thread(ticks()).start()
		Thread(purrs()).start()
	}
}
`;
		expect(warned_lines(source, uncancellable_sleep_loop_message("sleep"))).toEqual([5]);
		expect(warned_lines(source)).toEqual([20]);
	});

	test("a call counts by its result type, not its name", () => {
		const source = `import System

error StepError {
	case failed
	case cancelled
}

func step = (out ! StepError) {
	return
}

func pause = (out ! Cancelled) {
	return
}

struct Job {
	var int n
	func result = (self, out int) {
		return self.n
	}
}

func reports_own_error = (out ! StepError) {
	var n = 0
	while n >= 0 {
		step()!
		n += 1
	}
}

func reports_cancelled = (out ! Cancelled) {
	while true {
		pause()!
	}
}

func named_like_a_wait = () {
	const job = Job(1)
	var n = 0
	while n >= 0 {
		n += job.result()
	}
}

pub func main = () {
	async {
		var _ = Thread(reports_own_error()).start()
		var _ = Thread(reports_cancelled()).start()
		Thread(named_like_a_wait()).start()
	}
}
`;
		expect(warned_lines(source)).toEqual([40]);
	});

	test("a check whose failure is swallowed doesn't count", () => {
		const source = `import System

func discards = () {
	while true {
		var _ = Task.sleep_ms(1)
	}
}

func falls_back = (Channel<int> ch) {
	var total = 0
	while total >= 0 {
		total += ch.receive() !! 0
	}
}

func skips = (Channel<int> ch) {
	var total = 0
	while total >= 0 {
		const v = ch.receive() !! continue
		total += v
	}
}

func leaves = (Channel<int> ch) {
	var total = 0
	while total >= 0 {
		const v = ch.receive() !! break
		total += v
	}
}

pub func main = () {
	var ch = Channel<int>()
	async {
		Thread(discards()).start()
		Coroutine(falls_back(ch)).start()
		Coroutine(skips(ch)).start()
		Coroutine(leaves(ch)).start()
		ch.close()
	}
}
`;
		expect(warned_lines(source)).toEqual([4, 11, 18]);
	});

	test("a check bound to a name counts only if the name is read", () => {
		const source = `import System

func ignores_poll = () {
	var n = 0
	while n >= 0 {
		const stop = Task.current_cancelled()
		n += 1
	}
}

func ignores_result = () {
	var n = 0
	while n >= 0 {
		const r = Task.check_cancelled()
		n += 1
	}
}

func reads_poll = () {
	var n = 0
	while n >= 0 {
		const stop = Task.current_cancelled()
		if stop {
			return
		}
		n += 1
	}
}

func overwrites_poll = () {
	var n = 0
	var stop = false
	while n >= 0 {
		stop = Task.current_cancelled()
		n += 1
	}
}

pub func main = () {
	async {
		Thread(ignores_poll()).start()
		Thread(ignores_result()).start()
		Thread(reads_poll()).start()
		Thread(overwrites_poll()).start()
	}
}
`;
		expect(warned_lines(source)).toEqual([5, 13, 33]);
	});
});
