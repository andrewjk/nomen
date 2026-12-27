// Task cancellation: cancel trees, watches, and cancelled I/O.

import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch";

const batch = output_batch("cancellation");

describe("cancel_tree", () => {
	// Cancellation reaches the whole task tree: cancelling a task is seen by the
	// tasks it started, and by the tasks those started.

	describe("cancellation reaches descendant tasks", () => {
		batch.test(
			"a nursery timeout reaches a grandchild coroutine",
			`import System

func leaf = (out int) {
	var n = 0
	while !Task.current_cancelled() && n < 300 {
		Time.sleep_ms(10)
		n += 1
	}
	return n
}

func middle = (Channel<string> log) {
	async {
		const n = Coroutine(leaf()).start().result() !! 0
		if n < 300 {
			log.send("leaf stopped early")
		}
		if Task.current_cancelled() {
			log.send("middle cancelled")
		}
	}
}

pub func main = () {
	const log = Channel<string>()
	async(timeout = 50) {
		Coroutine(middle(log)).start()
	}
	log.close()
	for line of log {
		Console.write_line(line)
	}
}
`,
			"cancel_tree_grandchild",
			"leaf stopped early\nmiddle cancelled\n",
			{ raw: true },
		);

		batch.test(
			"Task.cancel wakes a descendant parked on a channel",
			`import System

func waiter = (Channel<int> never, Channel<string> log) {
	match never.receive() {
		case .ok(_) -> log.send("got a message")
		case .fail(e) {
			if e == .cancelled {
				log.send("waiter cancelled")
			}
		}
	}
}

func parent = (Channel<int> never, Channel<string> log) {
	async {
		Coroutine(waiter(never, log)).start()
	}
	log.send("parent joined")
}

pub func main = () {
	const never = Channel<int>()
	const log = Channel<string>()
	async {
		var t = Coroutine(parent(never, log)).start()
		Time.sleep_ms(30)
		t.cancel()
	}
	log.close()
	for line of log {
		Console.write_line(line)
	}
}
`,
			"cancel_tree_channel",
			"waiter cancelled\nparent joined\n",
			{ raw: true },
		);

		batch.test(
			"a sibling tree is not cancelled",
			`import System

func leaf = (out int) {
	var n = 0
	while !Task.current_cancelled() && n < 5 {
		Time.sleep_ms(10)
		n += 1
	}
	return n
}

func branch = (out int) {
	async {
		return Coroutine(leaf()).start().result() !! 0
	}
}

pub func main = () {
	async {
		var a = Coroutine(branch()).start()
		var b = Coroutine(branch()).start()
		a.cancel()
		Console.write_line("b \\{b.result() !! 0}")
	}
}
`,
			"cancel_tree_sibling",
			"b 5\n",
			{ raw: true },
		);
	});
});

describe("cancel_watch", () => {
	// Cancellation is cooperative: a cancelled task that never checks
	// Task.current_cancelled() never finishes. The runtime's cancel watchdog
	// turns the hang of whatever waits for it into a report naming the task,
	// after NOMEN_CANCEL_GRACE_MS (set short here; the programs inherit it).
	process.env.NOMEN_CANCEL_GRACE_MS = "300";

	const spin_decl = `
func spin = (int n, out int) {
	var i = n
	while i >= 0 {
		i = (i + 1) % 1000
	}
	return i
}
`;

	async function expect_report(input: string, name: string, arch: "c" | "aarch64") {
		let failed = false;
		try {
			await build_and_check_output(input, name, "", true, { audit: false, arches: [arch] });
		} catch (e) {
			failed = true;
			const err = e as { stderr?: string; message?: string };
			const text = (err.stderr ?? "") + (err.message ?? "");
			expect(text).toContain("task 'spin' was cancelled but has not stopped");
		}
		expect(failed).toBe(true);
	}

	describe("stuck cancellation report", () => {
		for (const arch of ["c", "aarch64"] as const) {
			test(`a thread waiting on a cancelled spinning task (${arch})`, async () => {
				const input = `
import System
${spin_decl}
pub func main = () {
	async {
		var t = Thread(spin(1)).start()
		t.cancel()
		t.wait()
	}
}
`;
				await expect_report(input, `cancel_watch_thread_${arch}`, arch);
			});

			test(`a coroutine's nursery joining a timed-out spinning task (${arch})`, async () => {
				const input = `
import System
${spin_decl}
func outer = (int n) {
	async(timeout = 50) {
		Thread(spin(n)).start()
	}
}

pub func main = () {
	async {
		var o = Coroutine(outer(1)).start()
		o.wait()
	}
}
`;
				await expect_report(input, `cancel_watch_fiber_${arch}`, arch);
			});
		}

		// The watchdog looks at the task a parked coroutine waits for, here while
		// that takes its time to stop. The coroutine frees it once it wakes, which
		// has to be after the watchdog is done with it: `npm run test:sanitize --
		// --thread cancellation` reports it if not.
		batch.test(
			"a coroutine waits for a task that is slow to stop",
			`
import System

func slow = (int n, out int) {
	var i = n
	while !Task.current_cancelled() {
		i = (i + 1) % 1000
	}
	const start = Time.now_ms()
	while Time.now_ms() - start < 80 {
		i = (i + 1) % 1000
	}
	return i
}

func outer = (int n, out int) {
	var total = 0
	for k of 0 .. 3 {
		async {
			var t = Coroutine(slow(n)).start()
			t.cancel()
			t.wait()
			total += 1
		}
	}
	return total
}

pub func main = () {
	async {
		var o = Coroutine(outer(1)).start()
		Console.write_line("\\{o.result() !! 0}")
	}
}
`,
			"cancel_watch_slow",
			"3\n",
			{ raw: true },
		);

		batch.test(
			"a task that checks its cancellation is never reported",
			`
import System

func polite = (int n, out int) {
	var i = n
	while !Task.current_cancelled() {
		i = (i + 1) % 1000
	}
	return i
}

pub func main = () {
	async {
		var p = Coroutine(polite(1)).start()
		p.cancel()
		p.wait()
		async(timeout = 20) {
			Thread(polite(2)).start()
		}
		Time.sleep_ms(400)
		Console.write_line("stopped")
	}
}
`,
			"cancel_watch_polite",
			"stopped\n",
			{ raw: true },
		);
	});
});

describe("io_cancelled", () => {
	// I/O waits report cancellation (docs/CANCELLATION.md): `Tcp.accept` and
	// `HttpServer.accept` fail with `Cancelled.cancelled`, and
	// `HttpConnection.read_request` fails with `.cancelled`, when the task waiting
	// in them is asked to cancel.

	describe("I/O waits report cancellation", () => {
		batch.test(
			"a parked accept and a parked read_request fail with cancelled",
			`
import System
import System::Net

func accept_tcp = (ref Tcp listener {}, out string) {
	var conn = listener.accept() !! return "tcp accept cancelled"
	return "accepted"
}

func accept_http = (ref HttpServer server {}, out string) {
	var conn = server.accept() !! return "http accept cancelled"
	return "accepted"
}

func read_one = (ref HttpServer server {}, out string) {
	var conn = server.accept() !! return "accept cancelled"
	var outcome = "request"
	match conn.read_request() {
		case .ok(req) -> outcome = "request"
		case .fail(e) {
			outcome = match e {
				case .cancelled -> "read cancelled"
				case _ -> "read failed"
			}
		}
	}
	return outcome
}

pub func main = () {
	var tcp = Tcp.listen(18161, 4)
	var http = HttpServer.listen(18162, 4)
	var idle = HttpServer.listen(18163, 4)
	async {
		var a = Coroutine(accept_tcp(ref tcp)).start()
		var b = Thread(accept_http(ref http)).start()
		var c = Coroutine(read_one(ref idle)).start()
		var client = Tcp.connect("127.0.0.1", 18163)   // connects, never sends
		Time.sleep_ms(50)
		a.cancel()
		b.cancel()
		c.cancel()
		Console.write_line(a.result() !! "lost")
		Console.write_line(b.result() !! "lost")
		Console.write_line(c.result() !! "lost")
		client.close()
	}
}
`,
			"io_cancelled",
			"tcp accept cancelled\nhttp accept cancelled\nread cancelled\n",
			{ raw: true },
		);
	});
});
