import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import { output_batch } from "./output_batch";

const batch = output_batch("daemon");

// `Thread(fn(args)).detach()` — the daemon form (ASYNC.md, "Daemon tasks";
// SPEC.md, "Daemon tasks"): a process-lifetime service on its own dedicated
// pthread. Neither shape here could be expressed before: inside a nursery
// the never-ending task blocks the brace join, and a bare `.start()` daemon
// kept its pool worker alive so the atexit `pthread_join` hung forever.
// With `.detach()`, process exit kills the daemon by design — so every test
// below returns from main while the daemon is still running. Daemon tests
// run with audit off: a daemon killed mid-flight leaks its trampoline args
// by construction. Each runtime test loops over the C and aarch64 backends.

describe("daemon tasks (Thread.detach)", () => {
	// detach freed the task's future while the daemon still had its result to
	// write: a use-after-free, and a crash once the result owned memory.
	batch.test(
		"daemons that finish write their unread result safely",
		`

func rows = (int n, out Array<int>) {
	return [n, 2]
}

func name = (int n, out string) {
	return "name \\{n}"
}

for i of 0..50 {
	Thread(rows(i)).detach()
	Thread(name(i)).detach()
}
Time.sleep_ms(20)
Console.write("done")
`,
		"daemon_results",
		"done",
		{ audit: false },
	);

	batch.test(
		"a daemon does not block main or process exit",
		`
import System

func flusher = (Channel<uint64> ch) {
	ch.send(1)                         // report startup
	while true { Time.sleep_ms(1000) } // process-lifetime service loop
}

var sink = Channel<uint64>()         // app-lifetime: the daemon shares it

pub func main = () {
	Thread(flusher(sink)).detach()
	var uint64 v = sink.receive() !! 0      // the daemon is up
	if v == 1 {
		Console.write_line("daemon alive")
	}
	// returning does not wait for the daemon
}
`,
		"daemon_detached",
		"daemon alive\n",
		{ raw: true, audit: false },
	);

	// The shape that used to hang unconditionally: a never-ending pool
	// task kept its worker inside the task body, so the atexit
	// pthread_join never returned. A detached daemon is not a worker and
	// is not joined — exit kills it mid-spin.
	batch.test(
		"a tight-loop daemon that never parks still does not block exit",
		`
import System

func spinner = (Channel<uint64> ch) {
	ch.send(1)
	var uint64 spins = 0
	while true {
		spins += 1
	}
}

var sink = Channel<uint64>()         // app-lifetime: the daemon shares it

pub func main = () {
	Thread(spinner(sink)).detach()
	var uint64 v = sink.receive() !! 0
	if v == 1 {
		Console.write_line("spinner up")
	}
}
`,
		"daemon_spin",
		"spinner up\n",
		{ raw: true, audit: false },
	);

	// The escape from "the never-ending task blocks the brace join": a
	// detached daemon inside async { } is invisible to the nursery, the
	// block exits, and the program continues while the daemon runs.
	batch.test(
		"detach inside a nursery is not tracked by the join",
		`
import System

func heartbeat = (Channel<uint64> ch) {
	ch.send(1)
	while true { Time.sleep_ms(1000) }
}

var sink = Channel<uint64>()         // app-lifetime: the daemon shares it

func session = (out uint64) {
	async {
		Thread(heartbeat(sink)).detach()
	}
	return 7
}

pub func main = () {
	async {
		var f = Coroutine(session()).start()
		var uint64 r = f.result() !! 0
		if r == 7 {
			Console.write_line("session done, daemon outlives it")
		}
	}
}
`,
		"daemon_nursery_escape",
		"session done, daemon outlives it\n",
		{ raw: true, audit: false },
	);

	// A daemon still running when main returns may be using a global, so
	// main's exit ends the process before its scope-exit frees instead of
	// releasing the global under the daemon. Before that, `sink` was
	// destroyed while `hammer` was mid-send: a segfault in ~97% of runs.
	const hammer = `
import System

func hammer = (Channel<uint64> ch) {
	while true {
		ch.send(1)
		const _ = ch.receive()
	}
}

var sink = Channel<uint64>()
`;

	batch.test(
		"main's exit does not free a global a running daemon uses",
		`${hammer}
pub func main = () {
	Thread(hammer(sink)).detach()
	Time.sleep_ms(5)
	Console.write_line("main done")
}
`,
		"daemon_global_at_exit",
		"main done\n",
		{ raw: true, audit: false },
	);

	batch.test(
		"an early return from main does not free a global a running daemon uses",
		`${hammer}
pub func main = () {
	Thread(hammer(sink)).detach()
	Time.sleep_ms(5)
	const n = 1
	if n == 1 {
		Console.write_line("main done")
		return
	}
	Console.write_line("not reached")
}
`,
		"daemon_global_at_return",
		"main done\n",
		{ raw: true, audit: false },
	);

	test("a bare mv argument to a daemon is rejected outside a nursery (R1)", () => {
		// Thread.start is a library method and the construction resolves
		// through Thread's Spawnable conformance, so the source imports
		// System explicitly (no parse_raw auto-import here: the input is a
		// full program with its own main).
		const input = `
import System
pub mv struct Unsafe {
	var uint64 code = 0
}

func leak = (Unsafe u) {
}

pub func main = () {
	var Unsafe u = Unsafe()
	Thread(leak(u)).detach()
}
`;
		// This input is a full program (its own main), so it parses directly
		// with the System library — parse_raw would wrap it in a second main.
		const parsed = parse(input, get_library("core"));
		const messages = parsed.errors.map((e) => e.message);
		// R1: a daemon has no join to bound a borrow — the bare mv arg
		// is rejected with the two sound spellings named.
		expect(messages.some((m) => m.includes("owns heap memory"))).toBe(true);
	});
});
