import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Child-process waits park a Coroutine instead of blocking its worker: the
// parent's pipe ends are non-blocking and every wait goes through the
// netpoller, with a kqueue/epoll set standing for both output streams and a
// kqueue/pidfd for the child's exit. Two workers run sixteen 0.3 s children
// here; blocking waits took ~2.9 s, parked ones take ~0.4 s.

describe("coroutine Process", () => {
	test("children run side by side without holding workers", async () => {
		const input = `import System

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
`;
		await build_and_check_output(
			input,
			"coroutine_process_parallel",
			"done 18, ticks 20, overlapped true\n",
			true,
		);
	});

	test("a big output streams through the non-blocking pipes", async () => {
		// More than a pipe holds on both streams at once, so the wait must
		// drain stdout and stderr alternately.
		const input = `import System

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
`;
		await build_and_check_output(input, "coroutine_process_big", "total 520000\n", true);
	});

	test("cancelling the task kills the child it was waiting on", async () => {
		const input = `import System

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
`;
		await build_and_check_output(
			input,
			"coroutine_process_cancel",
			"cancelled 1, quick true, left 0\n",
			true,
		);
	});
});
