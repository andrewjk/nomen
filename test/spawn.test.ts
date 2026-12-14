// Spawning work: argument passing, shared atomics, work stealing.

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import build_and_check_output from "./build_and_check_output.ts";
import { parse_raw } from "./parse_with_imports.ts";

describe("spawn_float_args", () => {
	// A float argument to a spawned call. On aarch64 the construction helper and
	// the trampoline were declared with C `double` parameters, so they read and
	// passed d0 while the Nomen side carries a float's bits in an x register:
	// the task got garbage and the program crashed.
	test("float arguments to Thread and Coroutine", async () => {
		const input = `import System

func half = (float scale, out int) {
	return (scale * 0.5) as int
}

func mix = (int a, float b, float32 c, out float) {
	return (a as float) + b + (c as float)
}

pub func main = () {
	var total = 0
	var mixed = 0.0
	async {
		var t1 = Coroutine(half(8.0)).start()
		var t2 = Thread(half(20.0)).start()
		var t3 = Coroutine(mix(1, 2.5, 0.25 as float32)).start()
		total += t1.result() !! 0
		total += t2.result() !! 0
		mixed = t3.result() !! 0.0
	}
	Console.write_line("\\{total} \\{mixed}")
}
`;
		await build_and_check_output(input, "spawn_float_args", "14 3.75\n", true);
	});

	// Two coroutines that keep a float across a channel wait. The aarch64 fiber
	// switch saved x19-x30 and sp but not d8-d15, so a coroutine resumed with the
	// other one's float registers and the sums came out wrong.
	test("coroutines keep float registers across a switch", async () => {
		const input = `import System

func acc = (Channel<int> inbox, Channel<float> res, float scale) {
	var total = 0.0
	var k = scale
	while true {
		const v = inbox.receive() !! break
		total += k * (v as float)
		k += 0.5
	}
	res.send(total)
}

pub func main = () {
	var a = Channel<int>()
	var b = Channel<int>()
	var res = Channel<float>()
	var sum = 0.0
	async {
		Coroutine(acc(a, res, 1.0)).start()
		Coroutine(acc(b, res, 1000.0)).start()
		for i of 0..1000 {
			a.send(i)
			b.send(i)
		}
		a.close()
		b.close()
		sum += res.receive() !! 0.0
		sum += res.receive() !! 0.0
	}
	Console.write_line("\\{sum}")
}
`;
		await build_and_check_output(input, "coroutine_float_registers", "832833000.0\n", true);
	});
});

describe("spawn_ref_atomic", () => {
	// `ldaddal xS, xT, [xN]` (Atomic.fetch_add) writes xT, its SECOND register.
	// The copy coalescer read it as a source, renamed it to the register holding
	// the Atomic's address, and the atomic's old value overwrote that pointer:
	// a looping worker crashed on its second iteration. (A spawned worker with a
	// `ref Atomic` was where this showed up first; a direct call does it too.)
	const WORKER = `
func worker = (ref Atomic<int> a, int rounds) {
	for i of 0..rounds {
		a.fetch_add(1)
	}
}
`;

	test("the coalescer leaves an atomic's destination register alone", () => {
		const parsed = parse_raw(
			`import System
${WORKER}
pub func main = () {
	var a = Atomic<int>()
	worker(ref a, 5)
}
`,
			{ arch: "aarch64" },
		);
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64" }).code;
		const start = code.indexOf("\nworker:");
		const body = code.slice(start, code.indexOf("ret", start));
		const atomic = /ldaddal x\d+, (x\d+), \[(x\d+)/.exec(body);
		expect(atomic).not.toBeNull();
		// The base (via `add x8, xA, #8`) and the destination are different.
		const base_add = new RegExp(`add ${atomic![2]}, (x\\d+), #8`).exec(body);
		expect(base_add).not.toBeNull();
		expect(atomic![1]).not.toBe(base_add![1]);
	});

	test("a looping worker with a ref Atomic runs when spawned", async () => {
		await build_and_check_output(
			`
import System
${WORKER}
pub func main = () {
	var a = Atomic<int>()
	async {
		for c of 0..4 {
			Coroutine(worker(ref a, 5)).start()
		}
		Thread(worker(ref a, 5)).start()
	}
	worker(ref a, 5)
	Console.write("a \\{a.load()}")
}
`,
			"spawn_ref_atomic_loop",
			"a 30",
			true,
		);
	});
});

describe("work_stealing", () => {
	// Coroutine run queues: a coroutine woken by another goes on the waker's
	// worker queue (it usually runs next, on the same thread), and idle
	// workers steal what a busy worker cannot get to.

	describe("coroutine work stealing", () => {
		test("a coroutine woken by one that never parks still runs", async () => {
			// The waker keeps its worker busy after the send, so the woken
			// receiver, queued on that worker, only runs if another worker
			// steals it.
			const input = `import System

var Atomic<int> seen = Atomic<int>()

func receiver = (Channel<int> ch) {
	const v = ch.receive() !! 0
	seen.store(v)
}

func waker = (Channel<int> ch, out int) {
	Time.sleep_ms(50)
	ch.send(1)
	const deadline = Time.now_ms() + 5000
	while seen.load() == 0 {
		if Time.now_ms() > deadline {
			return 0
		}
	}
	return 1
}

pub func main = () {
	const ch = Channel<int>()
	var ok = 0
	async {
		Coroutine(receiver(ch)).start()
		var w = Coroutine(waker(ch)).start()
		ok = w.result() !! 0
	}
	if ok == 1 {
		Console.write_line("receiver ran")
	}
	if ok == 0 {
		Console.write_line("receiver starved")
	}
}
`;
			await build_and_check_output(input, "work_stealing_starve", "receiver ran\n", true);
		});

		test("ping-pong and fan-out coroutines finish with the right totals", async () => {
			const input = `import System

func ponger = (Channel<int> ping, Channel<int> pong, int n) {
	for i of 0..n {
		pong.send((ping.receive() !! 0) + 1)
	}
}

func driver = (Channel<int> ping, Channel<int> pong, int n, out int) {
	var v = 0
	for i of 0..n {
		ping.send(v)
		v = pong.receive() !! 0
	}
	return v
}

func spawn_one = (int i, Channel<int> log) {
	log.send(i)
}

func fan = (int n, Channel<int> log) {
	async {
		for i of 0..n {
			Coroutine(spawn_one(i, log)).start()
		}
	}
}

pub func main = () {
	const ping = Channel<int>()
	const pong = Channel<int>()
	var last = 0
	async {
		Coroutine(ponger(ping, pong, 5000)).start()
		var t = Coroutine(driver(ping, pong, 5000)).start()
		last = t.result() !! 0
	}
	Console.write_line("\\{last}")
	const log = Channel<int>()
	async {
		Coroutine(fan(2000, log)).start()
	}
	log.close()
	var total = 0
	for v of log {
		total += v
	}
	Console.write_line("\\{total}")
}
`;
			await build_and_check_output(input, "work_stealing_totals", "5000\n1999000\n", true);
		});
	});
});
