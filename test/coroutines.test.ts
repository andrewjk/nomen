// Coroutines: mutexes, processes, and parking on errno, sleep and timers.

import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { run_test_file } from "../cli/src/test.ts";
import build from "../src/build.ts";
import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";
import { output_batch } from "./output_batch";

const batch = output_batch("coroutines");

describe("coroutine_mutex", () => {
	// A coroutine that parks while holding a Mutex can resume on another worker
	// and unlock it there. The lock is an atomic word with wait lists (not a
	// pthread mutex, whose unlock must come from the locking thread), so the
	// holder's worker doesn't matter. `inside` counts the tasks between lock and
	// unlock: anything but 1 there means two tasks held the lock at once.

	const WORKER = `var inside = Atomic<int>()
var bad = Atomic<int>()
var done = Atomic<int>()

func worker = (Mutex m, int rounds) {
	for i of 0..rounds {
		m.lock()
		if inside.fetch_add(1) != 0 {
			bad.fetch_add(1)
		}
		Time.sleep_ms(1)
		inside.fetch_add(-1)
		m.unlock()
		done.fetch_add(1)
	}
}
`;

	describe("coroutine Mutex", () => {
		batch.test(
			"a lock held across a park unlocks on whichever worker resumes",
			`import System

${WORKER}
pub func main = () {
	var m = Mutex()
	async {
		for c of 0..8 {
			Coroutine(worker(m, 25)).start()
		}
	}
	Console.write_line("done \\{done.load()}, overlaps \\{bad.load()}")
}
`,
			"coroutine_mutex_park",
			"done 200, overlaps 0\n",
			// Alone: it reads file-scope globals, which the shared program
			// would make locals of its test function.
			{ raw: true, alone: true },
		);

		batch.test(
			"coroutines and threads contend for the same lock",
			`import System

${WORKER}
pub func main = () {
	var m = Mutex()
	async {
		for c of 0..6 {
			Coroutine(worker(m, 20)).start()
		}
		for t of 0..3 {
			Thread(worker(m, 20)).start()
		}
	}
	Console.write_line("done \\{done.load()}, overlaps \\{bad.load()}")
}
`,
			"coroutine_mutex_mixed",
			"done 180, overlaps 0\n",
			// Alone: it reads file-scope globals, which the shared program
			// would make locals of its test function.
			{ raw: true, alone: true },
		);

		test("release builds hold the lock across parks too", async () => {
			// The fixture is the same contention; release builds inline the
			// runtime, which is where a thread-local read cached across a park
			// used to crash (test/fixtures/mutex_park.test.nm).
			for (const arch of ["aarch64", "c"] as const) {
				for (const release of [false, true]) {
					const result = await run_test_file(
						"test/fixtures/mutex_park.test.nm",
						"core",
						arch,
						false,
						undefined,
						release,
					);
					expect(result.crashed).toBeUndefined();
					expect(result.fails).toEqual([]);
					expect(result.ok).toBe(true);
				}
			}
		}, 120_000);
	});
});

describe("coroutine_process", () => {
	// Child-process waits park a Coroutine instead of blocking its worker: the
	// parent's pipe ends are non-blocking and every wait goes through the
	// netpoller, with a kqueue/epoll set standing for both output streams and a
	// kqueue/pidfd for the child's exit. Two workers run sixteen 0.3 s children
	// here; blocking waits took ~2.9 s, parked ones take ~0.4 s.

	describe("coroutine Process", () => {
		batch.test(
			"children run side by side without holding workers",
			`import System

var done = Atomic<int>()
var ticks = Atomic<int>()

func run_child = () {
	const res = Process.shell("sleep 0.3; echo ok") !! ProcessOutput()
	if res.stdout == "ok\\n" && res.exit_code == 0 {
		done.fetch_add(1)
	}
}

func stream_child = () {
	var child = Process("/bin/sh", ["-c", "for i in 1 2 3; do echo $i; sleep 0.1; done"]).spawn() !! return
	var n = 0
	var chunk = child.read_stdout() !! ""
	while chunk.length > 0 {
		n += chunk.length
		chunk = child.read_stdout() !! ""
	}
	const code = child.wait() !! -1
	if n == 6 && code == 0 {
		done.fetch_add(1)
	}
}

func status_child = () {
	const code = Process("sh", ["-c", "sleep 0.2; exit 3"]).status() !! -1
	if code == 3 {
		done.fetch_add(1)
	}
}

func ticker = () {
	for i of 0..20 {
		Time.sleep_ms(10)
		ticks.fetch_add(1)
	}
}

pub func main = () {
	var _ = Task.set_pool_size(2)
	const t0 = Time.now_ms()
	async {
		for c of 0..16 {
			Coroutine(run_child()).start()
		}
		Coroutine(stream_child()).start()
		Coroutine(status_child()).start()
		Coroutine(ticker()).start()
	}
	const elapsed = Time.now_ms() - t0
	Console.write_line("done \\{done.load()}, ticks \\{ticks.load()}, overlapped \\{elapsed < 1500}")
}
`,
			"coroutine_process_parallel",
			"done 18, ticks 20, overlapped true\n",
			// Alone: it reads file-scope globals, which the shared program
			// would make locals of its test function.
			{ raw: true, alone: true },
		);

		// More than a pipe holds on both streams at once, so the wait must
		// drain stdout and stderr alternately.
		batch.test(
			"a big output streams through the non-blocking pipes",
			`import System

var total = Atomic<int>()

func big = () {
	const res = Process.shell("yes a | head -c 300000; yes b | head -c 200000 >&2") !! ProcessOutput()
	total.fetch_add(res.stdout.length + res.stderr.length)
}

func feed = () {
	var data = StringBuilder()
	for i of 0..20000 {
		data.append_string_view("line\\n")
	}
	const res = Process("wc", ["-l"]).output(data.to_string()) !! ProcessOutput()
	total.fetch_add(int.parse(res.stdout.trim()))
}

pub func main = () {
	async {
		Coroutine(big()).start()
		Coroutine(feed()).start()
	}
	Console.write_line("total \\{total.load()}")
}
`,
			"coroutine_process_big",
			"total 520000\n",
			// Alone: it reads file-scope globals, which the shared program
			// would make locals of its test function.
			{ raw: true, alone: true },
		);

		batch.test(
			"cancelling the task kills the child it was waiting on",
			`import System

var cancelled = Atomic<int>()

func long_child = () {
	match Process.run("sleep", ["7"]) {
		case .ok(res) {
			Console.write_line("finished")
		}
		case .fail(e) {
			match e {
				case .cancelled {
					var _ = cancelled.fetch_add(1)
				}
				case _ {
					Console.write_line("other error")
				}
			}
		}
	}
}

pub func main = () {
	const t0 = Time.now_ms()
	async(timeout = 200) {
		Coroutine(long_child()).start()
	}
	const elapsed = Time.now_ms() - t0
	const left = Process.shell("pgrep -fx 'sleep 7' | wc -l") !! ProcessOutput()
	Console.write_line("cancelled \\{cancelled.load()}, quick \\{elapsed < 3000}, left \\{left.stdout.trim()}")
}
`,
			"coroutine_process_cancel",
			"cancelled 1, quick true, left 0\n",
			// Alone: it reads file-scope globals, which the shared program
			// would make locals of its test function.
			{ raw: true, alone: true },
		);
	});
});

describe("errno_park", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	// glibc's __errno_location is const, so a release build could reuse errno's
	// address across a park and read another thread's errno after the coroutine
	// moves workers. The C runtime routes errno through a non-const helper on
	// Linux, ahead of the library code (which includes main.h first). Tcp's
	// waits read errno through `ProcessOs.errno`.
	test("C on Linux reads errno through a non-const helper", () => {
		const source = `
		import System
		pub func main = () {
			const ok = Tcp.send_all_until(1, "x", 0)
			Console.write_line("\\{ok}")
		}
	`;
		const tree = parse(source, system, undefined, {
			allow_internal: true,
			arch: "c",
			platform: "linux",
		});
		expect(tree.errors).toEqual([]);
		const built = build(tree.root, { arch: "c", platform: "linux" });
		expect(built.errors ?? []).toEqual([]);
		expect(built.headers).toContain("#define errno (*__nomen_errno_location())");
		expect(built.code).toContain('#include "main.h"');
		expect(built.code.indexOf('#include "main.h"')).toBeLessThan(
			built.code.indexOf("return errno;"),
		);
	});
});

// Nothing runs these on Linux automatically, so check the text that broke there.
describe("the runtime on Linux", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));
	const runtime = (arch: "c" | "aarch64"): string => {
		const source = `import System
pub func main = () {
	const ok = Tcp.send_all_until(1, "x", 0)
	Console.write_line("\\{ok}")
}
`;
		const options = { allow_internal: true, arch, platform: "linux" };
		const tree = parse(source, system, undefined, options);
		expect(tree.errors).toEqual([]);
		const built = build(tree.root, { arch, platform: "linux" });
		return arch === "c" ? built.headers : built.companion!;
	};

	// epoll's data is a union: storing the fd in it overwrites the pointer.
	test.each(["c", "aarch64"] as const)("epoll keeps only the waiter's address (%s)", (arch) => {
		const text = runtime(arch);
		expect(text).toContain("ev.data.ptr = w;");
		expect(text).not.toContain("data.fd");
	});

	// A mutex is 64 bytes on macOS and 48 on Linux, and assembly reads the
	// fields after it at fixed offsets.
	test("a future is laid out as on macOS (aarch64)", () => {
		expect(runtime("aarch64")).toContain("union { pthread_mutex_t mu; char mu_room[64]; };");
	});
});

describe("sleep_park", () => {
	// Time.sleep_ms parks a coroutine on the timer (its worker runs other
	// coroutines meanwhile) and stops early when the task is cancelled.

	describe("Time.sleep_ms in tasks", () => {
		batch.test(
			"sleeping coroutines share one worker",
			`import System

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
`,
			"sleep_park_overlap",
			"4 naps overlapped\n",
			{ raw: true },
		);

		batch.test(
			"a nursery timeout cuts a long sleep short",
			`import System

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
`,
			"sleep_park_cancel",
			"woke early\n",
			{ raw: true },
		);
	});
});

describe("timer_heap", () => {
	// Timed parks (Time.sleep_ms, receive_for, ChannelSet.wait_for) share one
	// min-heap of deadlines (src/build_common/channel_set_runtime.ts). Mixed
	// deadlines exercise its ordering; waits a send ends early take their timer
	// out of the middle of the heap; waits nothing ends fire from the top.

	describe("timer heap", () => {
		batch.test(
			"many sleepers and timed receives, woken early or timing out",
			`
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
`,
			"timer_heap_mixed",
			"300 300 300\n",
			{ raw: true },
		);
	});
});
