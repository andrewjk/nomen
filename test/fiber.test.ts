import { expect, describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// Coroutine runtime — Phase 1 of ASYNC.md. Each runtime test loops over the
// C and aarch64 backends. A fiber is a stackful coroutine: it parks (frees
// its worker) instead of blocking, and `Coroutine.yield()` hands the worker to
// the next runnable fiber.

describe("Coroutine runtime", () => {
	test("fibers interleave round-robin via yield (cooperative, deterministic)", async () => {
		// Cooperative mode is single-threaded with a FIFO run queue, so the
		// interleaving is fully deterministic: A sends 1, yields; B sends 2,
		// yields; A sends 1; B sends 2 → receive order 1,2,1,2.
		const input = `
import System

func step = (Channel<uint64> ch, uint64 id) {
	ch.send(id)
	Coroutine.yield()
	ch.send(id)
}

pub func main = () {
	Coroutine.set_cooperative(true)
	var ch = Channel<uint64>()
	async {
		var f1 = Coroutine(step(ch, 1)).start()
		var f2 = Coroutine(step(ch, 2)).start()
		// Cooperative mode defers execution to a would-block wait: joining
		// f1 drains the shared queue, interleaving both fibers
		// deterministically. The block joins both fibers; ch crosses as a
		// checked region borrow (Phase R tranche 3: Channel is a mv
		// struct — the join bounds the borrow).
		var uint64 r1 = f1.result_uint64()
		var uint64 r2 = f2.result_uint64()
	}
	var string order = ""
	var uint64 i = 0
	while i < 4 {
		var uint64 v = ch.receive() !! 0
		order = order + v.to_string()
		i = i + 1
	}
	Console.write_line(order)
}
`;
		await build_and_check_output(input, "fiber_yield_interleave", "1212\n", true);
	});

	test("a fiber parks on a Thread task's result and wakes on completion", async () => {
		// The fiber calls result_uint64() on a Thread task: instead of
		// blocking its worker, the fiber parks on the future; when the thread
		// task completes, the fiber is scheduled again and finishes.
		// Phase R tranche 2: Task is a mv struct — the handle MOVES into
		// the fiber (the fiber owns the handle and destroys it when done).
		// Phase R tranche 3: Channel is a mv struct too, and this spawn
		// shares it — the nursery is the region proof: the block borrows ch
		// (the join bounds it) and does the receive inside.
		const input = `
import System

func compute = (uint64 n) => n + 1

func waiter = (Channel<uint64> ch, mv Task<uint64> handle) {
	var uint64 r = handle.result_uint64()
	ch.send(r)
}

pub func main = () {
	var ch = Channel<uint64>()
	async {
		var t = Thread(compute(41)).start()
		var f = Coroutine(waiter(ch, mv t)).start()
		// The fiber parks on the Thread task's result, wakes when it
		// completes, and sends it through the channel.
		var uint64 got = ch.receive() !! 0
		f.wait()
		if got == 42 {
			Console.write_line("park ok")
		}
	}
}
`;
		await build_and_check_output(input, "fiber_park_on_task", "park ok\n", true);
	});

	test("Coroutine.is_coroutine is true inside a fiber and false outside", async () => {
		const input = `
import System

func probe = (Channel<uint64> ch) {
	ch.send(Coroutine.is_coroutine() as uint64)
}

pub func main = () {
	Coroutine.set_cooperative(true)
	var ch = Channel<uint64>()
	async {
		var f = Coroutine(probe(ch)).start()
		var uint64 r = f.result_uint64()
		if Coroutine.is_coroutine() {
			Console.write_line("main is fiber")
		} else {
			Console.write_line("main not fiber")
		}
		if (ch.receive() !! 0) == 1 {
			Console.write_line("fiber is fiber")
		}
	}
}
`;
		await build_and_check_output(input, "fiber_is_fiber", "main not fiber\nfiber is fiber\n", true);
	});

	test("a coroutine spawned from a large frame", async () => {
		// The 16 KB local pushes the later frame offsets past the aarch64
		// imm12 encodings — the large-frame access shims (asm_large_frame.ts)
		// keep it assemblable.
		const input = `
import System

func work = (Channel<uint64> ch, uint64 n) {
	ch.send(n * 2)
}

pub func main = () {
	Coroutine.set_cooperative(true)
	var ch = Channel<uint64>()
	var uint64[2048] big
	big.set(2047, 1)
	async {
		var f = Coroutine(work(ch, 21)).start()
		f.wait()
		var uint64 v = ch.receive() !! 0
		if v == 42 && big.at(2047) == 1 {
			Console.write_line("large frame ok")
		}
	}
}
`;
		await build_and_check_output(input, "fiber_large_frame", "large frame ok\n", true);
	});

	test("a coroutine that overflows its stack stops with an explanation", async () => {
		const input = `
import System

// Subtraction is not associative, so the recursion stays a recursion
// (depth(n - 1) + 1 becomes a loop: build_aarch64/accumulator_tre.ts).
func depth = (int n, out int) {
	if n == 0 {
		return 0
	}
	return 1 - depth(n - 1)
}

func deep = () {
	Console.write_line("\\{depth(1000000)}")
}

pub func main = () {
	Console.write_line("starting")
	async {
		Coroutine(deep()).start()
	}
}
`;
		for (const arch of ["aarch64", "c"] as const) {
			let failed = false;
			try {
				await build_and_check_output(input, "fiber_stack_overflow", "starting\n", true, {
					audit: false,
					arches: [arch],
				});
			} catch (e) {
				failed = true;
				const err = e as { stderr?: string; message?: string };
				const text = (err.stderr ?? "") + (err.message ?? "");
				expect(text).toContain("coroutine stack overflow");
			}
			expect(failed).toBe(true);
		}
	});

	test("fibers spawned inside a nursery are joined at block exit", async () => {
		const input = `
import System

func producer = (Channel<uint64> ch) {
	ch.send(7)
}

pub func main = () {
	var ch = Channel<uint64>()
	async {
		Coroutine(producer(ch)).start()
		// block does not exit until the fiber's future completes
	}
	var uint64 v = ch.receive() !! 0
	if v == 7 {
		Console.write_line("nursery joined fiber")
	}
}
`;
		await build_and_check_output(input, "fiber_nursery_join", "nursery joined fiber\n", true);
	});

	test("a string result moves out of a fiber task intact", async () => {
		const input = `
import System

func greet = (uint64 n) => "hello " + "from fiber"

pub func main = () {
	var f = Coroutine(greet(0)).start()
	var string s = f.result() !! ""
	if s.length == 16 {
		Console.write_line("len ok")
	}
	Console.write_line(s)
}
`;
		await build_and_check_output(input, "fiber_string_result", "len ok\nhello from fiber\n", true);
	});

	test("nested fibers do not deadlock: a fiber spawning fibers", async () => {
		// A fiber spawns children and yields; the pool (or the cooperative
		// drain) keeps running everyone. Deterministic under cooperative mode.
		const input = `
import System

func leaf = (Channel<uint64> ch, uint64 n, out uint64) {
	ch.send(n)
	return n
}

func branch = (Channel<uint64> ch) {
	// The nested spawns borrow ch — itself a region borrow from main's
	// nursery — so branch's body gets its own block: the join bounds the
	// nested fibers before branch's frame (and ch's region) ends.
	async {
		var c1 = Coroutine(leaf(ch, 1)).start()
		var c2 = Coroutine(leaf(ch, 2)).start()
		Coroutine.yield()
		const uint64 a = c1.result_uint64()
		const uint64 b = c2.result_uint64()
		ch.send(a + b)
	}
}

pub func main = () {
	Coroutine.set_cooperative(true)
	var ch = Channel<uint64>()
	async {
		// ch crosses both spawns as a checked region borrow; the nested
		// fibers' region is bounded by this block's join (a borrowed capture
		// inside a spawned call is join-bounded through the same root rule).
		var f = Coroutine(branch(ch)).start()
		var uint64 r = f.result_uint64()
		var uint64 v1 = ch.receive() !! 0
		var uint64 v2 = ch.receive() !! 0
		var uint64 sum = ch.receive() !! 0
		if v1 == 1 && v2 == 2 && sum == 3 {
			Console.write_line("nested ok")
		}
	}
}
`;
		await build_and_check_output(input, "fiber_nested", "nested ok\n", true);
	});

	test("fire-and-forget fiber runs to completion before process exit", async () => {
		const input = `
import System

func bg = (uint64 arg) {
	Console.write_line("from fiber background")
}

pub func main = () {
	Coroutine.set_cooperative(true)
	Coroutine(bg(0)).start()
	Console.write_line("after start")
}
`;
		await build_and_check_output(
			input,
			`fiber_fire_forget`,
			// Cooperative: the fiber runs at the exit drain, after main.
			"after start\nfrom fiber background\n",
			true,
		);
	});
});

describe("Coroutine checking", () => {
	test("a bare mv fiber arg outside a nursery is rejected (R1)", () => {
		const input = `
import System

pub mv struct Counter {
	var int count = 0
}

pub func work = (Counter c) {
}

pub func main = () {
	var Counter c = Counter()
	Coroutine(work(c)).start()
}
`;
		const parsed = parse_raw(input);
		// The Sendable gate is class-era scaffolding; mv args take the
		// R1 region rules (wrap in `async { }` or mv).
		expect(parsed.errors.some((e) => e.message.includes("owns heap memory"))).toBe(true);
	});

	test("start_on was removed", () => {
		const input = `
import System

func work = (uint64 n) {
}

pub func main = () {
	var uint64[2048] stack_buf
	Coroutine(work(0)).start_on(stack_buf)
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors.map((e) => e.message)).toContain(
			"'start_on' was removed — a coroutine always runs on its own stack; use '.start()'",
		);
	});
});
