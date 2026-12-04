import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Phase 2 of ASYNC.md — park-aware blocking and cancellation reaching
// parked fibers:
//   * Channel.receive parks the fiber (frees the worker) and resumes on send
//   * Mutex.lock parks instead of blocking
//   * Task.cancel()/nursery timeout/race wake or reach passive waiters
// Acceptance: nested fibers, race mode, and timeout cancellation all work
// with fibers. Each runtime test loops over the C and aarch64 backends.

describe("park-aware Channel", () => {
	test("a fiber parked in receive wakes on a thread producer's send", async () => {
		const input = `
import System

func producer = (Channel<uint64> ch) {
	ch.send(42)
}

func consumer = (Channel<uint64> ch) {
	var uint64 v = ch.receive() !! 0   // parks the fiber until the message arrives
	if v == 42 {
		Console.write_line("fiber received")
	}
}

pub func main = () {
	var ch = Channel<uint64>()
	async {
		Thread(producer(ch)).start()
		var f = Coroutine(consumer(ch)).start()
		f.wait()
	}
}
`;
		await build_and_check_output(input, "fiber_p2_channel_wake", "fiber received\n", true);
	});

	test("a fiber parked in receive_string wakes on a thread producer's send_string", async () => {
		// Regression: the aarch64 send_string raw body was missing the
		// __nomen_fiber_waitq_wake call, so a fiber parked in receive_string
		// never woke (uint64 send/receive were fine). Runs with audit on —
		// the string payload's strdup/free are wrap-consistent on both
		// backends (the raw-asm `_strdup`/`_malloc`/`_free` calls in the
		// Channel bodies are rewritten to the audit wrappers in audit
		// builds, and the receiver's moved-out payload is freed through the
		// wrapped free too).
		const input = `
import System

func producer = (Channel<string> ch) {
	ch.send("ping")
}

func consumer = (Channel<string> ch) {
	var string v = ch.receive() !! ""   // parks the fiber until the message arrives
	Console.write_line("fiber got " + v)
}

pub func main = () {
	var ch = Channel<string>()
	async {
		Thread(producer(ch)).start()
		var f = Coroutine(consumer(ch)).start()
		f.wait()
	}
}
`;
		await build_and_check_output(input, "fiber_p2_channel_string_wake", "fiber got ping\n", true);
	});

	test("a fiber parked in receive resumes when the main thread sends", async () => {
		const input = `
import System

func relay = (Channel<uint64> ca, Channel<uint64> cb) {
	var uint64 v = ca.receive() !! 0   // parked
	cb.send(v + 1)
}

pub func main = () {
	var ca = Channel<uint64>()
	var cb = Channel<uint64>()
	async {
		var f = Coroutine(relay(ca, cb)).start()
		// Both channels cross as checked region borrows; the main thread's
		// send happens inside the block (the freeze keeps a borrowed root
		// const, but send/receive take the receiver bare — const at the
		// type level, so lock/queue mediation stays sanctioned).
		ca.send(41)
		var uint64 r = cb.receive() !! 0
		f.wait()
		if r == 42 {
			Console.write_line("parked receive ok")
		}
	}
}
`;
		await build_and_check_output(input, "fiber_p2_channel_main", "parked receive ok\n", true);
	});

	test("a cancelled fiber waiting on an empty channel returns instead of hanging", async () => {
		const input = `
import System

func blocked = (Channel<uint64> ch) {
	var uint64 v = ch.receive() !! 0   // nobody will send
	if Task.current_cancelled() {
		Console.write_line("observed cancel")
	}
}

pub func main = () {
	var ch = Channel<uint64>()
	async(timeout = 50) {
		// No wait here: the block's deadline is enforced at its join, and the
		// join cancels the parked fiber (which then observes cancellation).
		Coroutine(blocked(ch)).start()
	}
	Console.write_line("nursery exited")
}
`;
		await build_and_check_output(
			input,
			"fiber_p2_channel_timeout",
			"observed cancel\nnursery exited\n",
			true,
		);
	});
});

describe("park-aware Mutex", () => {
	test("two fibers contend for a mutex and interleave cooperatively", async () => {
		// A holds the lock across a yield; B parks on the contended lock and
		// resumes once A unlocks. Cooperative mode keeps the order deterministic.
		const input = `
import System

func worker = (Mutex m, Channel<uint64> ch, uint64 id) {
	m.lock()
	ch.send(id)
	Coroutine.yield()
	ch.send(id + 10)
	m.unlock()
}

pub func main = () {
	Coroutine.set_cooperative(true)
	var Mutex m = Mutex()
	var ch = Channel<uint64>()
	async {
		var a = Coroutine(worker(m, ch, 1)).start()
		var b = Coroutine(worker(m, ch, 2)).start()
		a.wait()
		b.wait()
		var string order = ""
		var int i = 0
		while i < 4 {
			var uint64 v = ch.receive() !! 0
			order = order + v.to_string() + ","
			i = i + 1
		}
		Console.write_line(order)
	}
}
`;
		await build_and_check_output(input, "fiber_p2_mutex", "1,11,2,12,\n", true);
	});

	test("a threaded-model fiber parks on a lock held across a park", async () => {
		// The holder locks, signals, and parks ON THE LOCK (its worker is
		// freed while it still owns the mutex). The contender must park on
		// the mutex's wait list rather than block its worker — unlock wakes
		// it. This is the shape that pinned a pool worker before the
		// threaded-model mutex park (see ASYNC.md Phase 2).
		const input = `
import System

func holder = (Mutex m, Channel<uint64> go, Channel<uint64> ack) {
	m.lock()
	go.send(1)
	var uint64 x = ack.receive() !! 0
	m.unlock()
}

func contender = (Mutex m, Channel<uint64> done) {
	m.lock()
	m.unlock()
	done.send(1)
}

pub func main = () {
	var Mutex m = Mutex()
	var go = Channel<uint64>()
	var ack = Channel<uint64>()
	var done = Channel<uint64>()
	async {
		Thread(holder(m, go, ack)).start()
		Thread(contender(m, done)).start()
		// The block joins its spawns at exit, so the release choreography
		// runs here — the holder parks on ack while holding the lock.
		var uint64 g = go.receive() !! 0
		ack.send(1)
		var _ = done.receive()
	}
	Console.write_line("contended ok")
}
`;
		await build_and_check_output(input, "fiber_p2_mutex_threaded", "contended ok\n", true);
	});
});

describe("cancellation reaches fibers", () => {
	test("Task.cancel wakes a fiber parked on that task's future", async () => {
		const input = `
import System

func long_task = (uint64 n, out uint64) {
	var int i = 0
	while i < 1000000000 {
		if Task.current_cancelled() {
			return 7
		}
		i = i + 1
	}
	return 9
}

func waiter = (ref Task<uint64> handle, Channel<uint64> ch) {
	var uint64 r = handle.result_uint64()   // parks until t completes or is cancelled
	ch.send(r)
}

pub func main = () {
	var ch = Channel<uint64>()
	async {
		var t = Thread(long_task(0)).start()
		var f = Coroutine(waiter(ref t, ch)).start()
		t.cancel()
		var uint64 r = ch.receive() !! 0
		f.wait()
		Console.write_line("fiber woke")
	}
}
`;
		await build_and_check_output(input, "fiber_p2_cancel_wake", "fiber woke\n", true);
	});

	test("async(mode = race) exits on the first fiber and cancels the loser", async () => {
		const input = `
import System

func quick = (Channel<uint64> ch) {
	ch.send(1)
}

func slow = (Channel<uint64> ch) {
	var int i = 0
	while i < 100000000 {
		if Task.current_cancelled() {
			return
		}
		i = i + 1
	}
	ch.send(99)
}

pub func main = () {
	var ch = Channel<uint64>()
	async(mode = race) {
		Coroutine(slow(ch)).start()
		Coroutine(quick(ch)).start()
	}
	var uint64 v = ch.receive() !! 0
	if v == 1 {
		Console.write_line("quick fiber won")
	} else {
		Console.write_line("slow fiber won")
	}
}
`;
		await build_and_check_output(input, "fiber_p2_race", "quick fiber won\n", true);
	});
});
