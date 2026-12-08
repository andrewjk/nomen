import { expect, describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// Task + spawn tests — run on both C and aarch64 backends. Each runtime test
// loops over both architectures to ensure parity. See ASYNC.md for the design.

describe("Task runtime", () => {
	test("spawn and wait", async () => {
		const input = `
func work = (uint64 arg) {
	Console.write_line("hello from task")
}

var t = Thread(work(0)).start()
t.wait()
Console.write_line("done")
`;
		await build_and_check_output(input, "spawn_and_wait", "hello from task\ndone\n");
	});

	test("spawn passes arg", async () => {
		const input = `
func work = (uint64 arg) {
	if arg == 42 {
		Console.write_line("got it")
	} else {
		Console.write_line("wrong value")
	}
}

var t = Thread(work(42)).start()
t.wait()
`;
		await build_and_check_output(input, "spawn_passes_arg", "got it\n");
	});

	test("two tasks both run", async () => {
		// Two-phase: t2 starts only after t1's join, so the print order is
		// deterministic. (Starting both up front raced the two write_lines —
		// the interleaving flapped the tracked output.txt artifact.)
		const input = `
func work_a = (uint64 arg) {
	Console.write_line("a")
}

func work_b = (uint64 arg) {
	Console.write_line("b")
}

var t1 = Thread(work_a(0)).start()
t1.wait()
var t2 = Thread(work_b(0)).start()
t2.wait()
`;
		await build_and_check_output(input, "task_two_both_run", "a\nb\n");
	});

	test("nursery.spawn inside a generic method (mono re-derivation)", async () => {
		// The generic struct is declared AFTER the code that instantiates
		// it, so its body is unchecked at monomorphization time (the
		// clone-before-check ordering). The spawn annotations
		// (is_nursery_spawn, Task<T> typing, Task<T> materialization) must
		// be re-derived on the cloned body for the build to emit the spawn
		// trampoline instead of resolving a nonexistent `spawn` method.
		const input = `
import System

func work = (uint64 n) {
	if n == 42 {
		Console.write_line("spawned 42")
	}
}

pub func main = () {
	async pool {
		var Runner<uint64> r = Runner<uint64>(7)
		r.launch(42, ref pool)
	}
	Console.write_line("done")
}

pub struct Runner<T> {
	pub var T value

	pub func launch = (ref self, uint64 n, ref Nursery pool) {
		pool.start(Thread(work(n)))
	}
}
`;
		await build_and_check_output(input, "nursery_spawn_mono", "spawned 42\ndone\n", true);
	});
});

describe("spawn keyword", () => {
	test("spawn fires and forgets", async () => {
		const input = `
func bg = (uint64 arg) {
	Console.write_line("from background")
}

Thread(bg(0)).start()

// Crude sleep: spin until the bg task has had a chance to run.
var int i = 0
while i < 1000000 {
	i = i + 1
}
`;
		await build_and_check_output(input, "spawn_fire_forget", "from background\n");
	});

	test("spawn with string arg", async () => {
		const input = `
func bg = (uint64 arg) {
	Console.write_line("ok")
}

Thread(bg(0)).start()
var int i = 0
while i < 1000000 {
	i = i + 1
}
`;
		await build_and_check_output(input, "spawn_with_arg", "ok\n");
	});

	test("spawn returns Task that can be waited on", async () => {
		const input = `
func bg = (uint64 arg) {
	Console.write_line("from task")
}

var t = Thread(bg(0)).start()
t.wait()
Console.write_line("after wait")
`;
		await build_and_check_output(input, "spawn_returns_task", "from task\nafter wait\n");
	});

	test("spawn result_uint64 returns function's return value", async () => {
		const input = `
func compute = (uint64 n) => n + 1

var t = Thread(compute(41)).start()
var uint64 r = t.result_uint64()
if r == 42 {
	Console.write_line("correct")
} else {
	Console.write_line("wrong")
}
`;
		await build_and_check_output(input, "spawn_result_value", "correct\n");
	});

	test("Task.cancel() sets the flag; current_cancelled observes it", async () => {
		const input = `
func long_running = (uint64 arg) {
	var int i = 0
	while i < 1000000000 {
		if Task.current_cancelled() {
			Console.write_line("cancelled")
			return
		}
		i = i + 1
	}
	Console.write_line("finished")
}

var t = Thread(long_running(0)).start()
t.cancel()
t.wait()
`;
		await build_and_check_output(input, "spawn_cancel", "cancelled\n");
	});

	test("async timeout cancels long-running task", async () => {
		const input = `
func busy = (uint64 arg) {
	var int i = 0
	// Long enough that the 50ms deadline always fires first (the timeout
	// path is a real timed wait, not an immediate cancel).
	while i < 1000000000 {
		if Task.current_cancelled() {
			Console.write_line("cancelled")
			return
		}
		i = i + 1
	}
	Console.write_line("done")
}

async(timeout = 50) {
	Thread(busy(0)).start()
}
`;
		await build_and_check_output(input, "async_timeout", "cancelled\n");
	});

	test("worker pool handles more tasks than workers", async () => {
		const input = `
import System

func work = (Channel<uint64> ch, uint64 n) {
	ch.send(n)
}

pub func main = () {
	var ch = Channel<uint64>()

	async {
		Thread(work(ch, 0)).start()
		Thread(work(ch, 1)).start()
		Thread(work(ch, 2)).start()
		Thread(work(ch, 3)).start()
		Thread(work(ch, 4)).start()
		Thread(work(ch, 5)).start()
		Thread(work(ch, 6)).start()
		Thread(work(ch, 7)).start()
		Thread(work(ch, 8)).start()
		Thread(work(ch, 9)).start()
	}

	var int sum = 0
	var int i = 0
	while i < 10 {
		var uint64 v = ch.receive() !! 0
		sum = sum + (v as int)
		i = i + 1
	}
	if sum == 45 {
		Console.write_line("all ran")
	} else {
		Console.write_line("missing")
	}
}
`;
		await build_and_check_output(input, "pool_many_tasks", "all ran\n", true);
	});

	test("producer/filter/consumer pipeline via channels", async () => {
		const input = `
import System

func producer = (Channel<uint64> out_ch) {
	var int i = 0
	while i < 5 {
		out_ch.send(i as uint64)
		i = i + 1
	}
}

func filter = (Channel<uint64> in_ch, Channel<uint64> out_ch) {
	var int i = 0
	while i < 5 {
		var uint64 v = in_ch.receive() !! 0
		out_ch.send(v + v)
		i = i + 1
	}
}

pub func main = () {
	var a = Channel<uint64>()
	var b = Channel<uint64>()

	async {
		Thread(producer(a)).start()
		Thread(filter(a, b)).start()
	}

	// Consume from b in main
	var int sum = 0
	var int i = 0
	while i < 5 {
		var uint64 v = b.receive() !! 0
		sum = sum + (v as int)
		i = i + 1
	}
	// 0*2 + 1*2 + 2*2 + 3*2 + 4*2 = 20
	if sum == 20 {
		Console.write_line("pipeline ok")
	} else {
		Console.write_line("wrong")
	}
}
`;
		await build_and_check_output(input, "pipeline", "pipeline ok\n", true);
	});

	test("Task.set_pool_size configures the pool before first spawn", async () => {
		const input = `
import System

func work = (Channel<uint64> ch, uint64 n) {
	ch.send(n)
}

pub func main = () {
	var int ok = Task.set_pool_size(8)
	if ok == 1 {
		var ch = Channel<uint64>()

		async {
			Thread(work(ch, 0)).start()
			Thread(work(ch, 1)).start()
			Thread(work(ch, 2)).start()
			Thread(work(ch, 3)).start()
			Thread(work(ch, 4)).start()
			Thread(work(ch, 5)).start()
			Thread(work(ch, 6)).start()
			Thread(work(ch, 7)).start()
		}

		var int sum = 0
		var int i = 0
		while i < 8 {
			var uint64 v = ch.receive() !! 0
			sum = sum + (v as int)
			i = i + 1
		}
		// sum of 0..7 = 28
		if sum == 28 {
			Console.write_line("ok")
		} else {
			Console.write_line("wrong")
		}
	} else {
		Console.write_line("set failed")
	}
}
`;
		await build_and_check_output(input, "pool_size_configurable", "ok\n", true);
	});

	test("nested spawns do not deadlock the pool", async () => {
		const input = `
import System

func inner = (Channel<uint64> ch, uint64 n) {
	ch.send(n)
}

func outer = (Channel<uint64> ch, uint64 n) {
	var uint64 m = n + 10
	async {
		Thread(inner(ch, n)).start()
		Thread(inner(ch, m)).start()
	}
}

pub func main = () {
	var ch = Channel<uint64>()

	async {
		Thread(outer(ch, 0)).start()
		Thread(outer(ch, 1)).start()
		Thread(outer(ch, 2)).start()
		Thread(outer(ch, 3)).start()
	}

	// 8 inner results: 0, 10, 1, 11, 2, 12, 3, 13 = 52
	var int sum = 0
	var int i = 0
	while i < 8 {
		var uint64 v = ch.receive() !! 0
		sum = sum + (v as int)
		i = i + 1
	}
	if sum == 52 {
		Console.write_line("no deadlock")
	} else {
		Console.write_line("wrong")
	}
}
`;
		await build_and_check_output(input, "pool_nested_spawn", "no deadlock\n", true);
	});

	test("fire-and-forget tasks are joined at process exit", async () => {
		const input = `
func bg = (uint64 arg) {
	Console.write_line("from background")
}

Thread(bg(0)).start()
`;
		await build_and_check_output(input, "pool_joined_at_exit", "from background\n");
	});

	test("Task.shutdown_pool joins outstanding tasks explicitly", async () => {
		const input = `
func bg = (uint64 arg) {
	Console.write_line("from background")
}

Thread(bg(0)).start()
Task.shutdown_pool()
Console.write_line("after shutdown")
`;
		await build_and_check_output(
			input,
			"pool_explicit_shutdown",
			"from background\nafter shutdown\n",
			false,
		);
	});
});

describe("async nursery", () => {
	test("async block waits for spawned tasks", async () => {
		const input = `
func bg = (uint64 arg) {
	Console.write_line("from background")
}

async {
	Thread(bg(0)).start()
}

Console.write_line("after block")
`;
		await build_and_check_output(
			input,
			"async_nursery_waits",
			"from background\nafter block\n",
			false,
		);
	});

	test("async block joins multiple spawns", async () => {
		const input = `
func bg = (uint64 n) {
	if n == 0 {
		Console.write_line("zero")
	} else {
		Console.write_line("nonzero")
	}
}

async {
	Thread(bg(0)).start()
	Thread(bg(1)).start()
}

Console.write_line("done")
`;
		await build_and_check_output(input, "async_nursery_multiple", "");
	});

	test("spawn inside a nursery returns a usable Task", async () => {
		const input = `
func compute = (uint64 n) => n + 1

async {
	var t = Thread(compute(41)).start()
	var uint64 r = t.result_uint64()
	if r == 42 {
		Console.write_line("usable")
	} else {
		Console.write_line("wrong")
	}
}
`;
		await build_and_check_output(input, "async_spawn_usable_task", "usable\n");
	});

	test("nursery join after an explicit wait is a no-op", async () => {
		const input = `
func bg = (uint64 arg) {
	Console.write_line("ran")
}

async {
	var t = Thread(bg(0)).start()
	t.wait()
	Console.write_line("waited")
}

Console.write_line("after")
`;
		await build_and_check_output(input, "async_join_after_wait", "ran\nwaited\nafter\n", false);
	});
});

describe("nursery escape hatch", () => {
	test("passed nursery spawns tasks joined by the enclosing async block", async () => {
		const input = `
func worker = (uint64 id) {
	Console.write_line("from task")
}

func spawn_two = (ref Nursery pool) {
	pool.start(Thread(worker(0)))
	pool.start(Thread(worker(1)))
}

async pool {
	spawn_two(ref pool)
}

Console.write_line("after block")
`;
		await build_and_check_output(
			input,
			"nursery_escape",
			"from task\nfrom task\nafter block\n",
			false,
		);
	});

	test("nursery.spawn yields a usable Task", async () => {
		const input = `
func compute = (uint64 n) => n + 1

func spawn_one = (uint64 n, ref Nursery pool) {
	var t = pool.start(Thread(compute(n)))
	var uint64 r = t.result_uint64()
	if r == 42 {
		Console.write_line("got")
	}
}

async pool {
	spawn_one(41, ref pool)
}
`;
		await build_and_check_output(input, "nursery_spawn_task", "got\n", false);
	});

	test("nursery.spawn used directly in async block", async () => {
		const input = `
func worker = (uint64 id) {
	Console.write_line("direct")
}

async pool {
	pool.start(Thread(worker(0)))
}
`;
		await build_and_check_output(input, "nursery_direct", "direct\n", false);
	});

	test("passed nursery interops with bare spawn in the same block", async () => {
		const input = `
func worker = (uint64 id) {
	Console.write_line("ran")
}

func spawn_via_ref = (ref Nursery pool) {
	pool.start(Thread(worker(0)))
}

async pool {
	Thread(worker(1)).start()
	spawn_via_ref(ref pool)
}
`;
		await build_and_check_output(input, "nursery_mixed", "", false);
	});

	test("named nursery with config compiles and runs", async () => {
		const input = `
func work = (uint64 arg) {
	Console.write_line("ran")
}

async pool = Nursery(timeout = 1000) {
	Thread(work(0)).start()
}
`;
		await build_and_check_output(input, "nursery_config", "ran\n", false);
	});
});

describe("async race mode", () => {
	test("async(mode = race) exits on first completion and cancels the rest", async () => {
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
		Thread(slow(ch)).start()
		Thread(quick(ch)).start()
	}

	var uint64 v = ch.receive() !! 0
	if v == 1 {
		Console.write_line("quick won")
	} else {
		Console.write_line("slow won")
	}
}
`;
		await build_and_check_output(input, "async_race_first", "quick won\n", true);
	});

	test("async(mode = race, timeout = N) exits on first completion or timeout", async () => {
		const input = `
import System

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

	async(mode = race, timeout = 50) {
		Thread(slow(ch)).start()
	}

	// Both paths (slow cancels before sending) leave the channel empty.
	// Use a sentinel send after the nursery so receive always has a value.
	ch.send(7)
	var uint64 v = ch.receive() !! 0
	if v == 7 {
		Console.write_line("ok")
	} else {
		Console.write_line("wrong")
	}
}
`;
		await build_and_check_output(input, "async_race_timeout", "ok\n", true);
	});

	test("async(mode = race) with no tasks is a no-op", async () => {
		const input = `
async(mode = race) {
}

Console.write_line("done")
`;
		await build_and_check_output(input, "async_race_empty", "done\n", false);
	});
});

describe("Mutex", () => {
	test("Mutex can be shared between spawned tasks", async () => {
		const input = `
func worker = (Mutex mu) {
	mu.lock()
	Console.write_line("in critical section")
	mu.unlock()
}

var Mutex mu = Mutex()

async {
	Thread(worker(mu)).start()
	Thread(worker(mu)).start()
}
`;
		await build_and_check_output(input, "mutex_shared_spawn", "", false);
	});

	test("Mutex lock/unlock smoke test", async () => {
		const input = `
var Mutex mu = Mutex()
mu.lock()
mu.unlock()
Console.write_line("ok")
`;
		await build_and_check_output(input, "mutex_smoke", "ok\n", false);
	});
});

describe("Channel", () => {
	test("Channel passes values between tasks", async () => {
		const input = `
func producer = (Channel<uint64> ch) {
	ch.send(101)
	ch.send(202)
}

var ch = Channel<uint64>()

async {
	Thread(producer(ch)).start()
}

var v1 = ch.receive() !! 0
var v2 = ch.receive() !! 0
if v1 == 101 {
	Console.write_line("first")
} else {
	Console.write_line("wrong")
}
if v2 == 202 {
	Console.write_line("second")
} else {
	Console.write_line("wrong")
}
`;
		await build_and_check_output(input, "channel_passes_values", "first\nsecond\n", false);
	});
});

describe("fat string payloads", () => {
	test("spawn of a string-returning function; result moves the string out", async () => {
		const input = `
func greet = (uint64 n) => "hello " + "world"

var t = Thread(greet(0)).start()
var string s = t.result() !! ""
Console.write_line(s)
`;
		await build_and_check_output(input, "spawn_string_result", "hello world\n", false);
	});

	test("spawn of a literal-returning function; result is an owned copy", async () => {
		// aarch64: a literal-only return is rodata — the result() transfer
		// must hand the caller an owned heap copy (the caller frees it).
		const input = `
func greet = (uint64 n) => "hello"

var t = Thread(greet(0)).start()
var string s = t.result() !! ""
if s.length == 5 {
	Console.write_line("literal ok")
}
`;
		await build_and_check_output(input, "spawn_literal_result", "literal ok\n", false);
	});

	test("unconsumed string result is freed by Task destroy (no leak)", async () => {
		const input = `
func greet = (uint64 n) => "hello " + "world"

var t = Thread(greet(0)).start()
t.wait()
Console.write_line("done")
`;
		await build_and_check_output(input, "spawn_string_unconsumed", "done\n", false);
	});

	test("spawn with a fat string argument", async () => {
		const input = `
func shout = (string s) {
	if s.length == 8 {
		Console.write_line("len ok")
	}
	Console.write_line(s)
}

var t = Thread(shout("heap " + "arg")).start()
t.wait()
`;
		await build_and_check_output(input, "spawn_string_arg", "len ok\nheap arg\n", false);
	});

	test("nursery pool.spawn of a string-returning function", async () => {
		const input = `
func greet = (uint64 n) => "from pool"

func spawn_one = (ref Nursery pool) {
	var t = pool.start(Thread(greet(0)))
	var string s = t.result() !! ""
	Console.write_line(s)
}

async pool {
	spawn_one(ref pool)
}
`;
		await build_and_check_output(input, "nursery_string_result", "from pool\n", false);
	});

	test("scalar result still moves out intact", async () => {
		const input = `
func compute = (uint64 n) => n + 1

var t = Thread(compute(41)).start()
var uint64 r = t.result() !! 0
if r == 42 {
	Console.write_line("scalar ok")
}
`;
		await build_and_check_output(input, "spawn_scalar_result", "scalar ok\n", false);
	});

	test("Channel.send_string / receive_string carries the fat pair intact", async () => {
		const input = `
func producer = (Channel<string> ch) {
	ch.send("hello")
	ch.send("wor" + "ld")
}

var ch = Channel<string>()

async {
	Thread(producer(ch)).start()
}

var string a = ch.receive() !! ""
var string b = ch.receive() !! ""
if a.length == 5 {
	Console.write_line("len ok")
}
Console.write_line(a)
Console.write_line(b)
`;
		await build_and_check_output(input, "channel_string_payload", "len ok\nhello\nworld\n", false);
	});

	test("Channel string payload survives the sender's scope exit", async () => {
		// send_string copies the payload into the node, so a heap string
		// freed at the producer's scope exit is still fully alive on receipt.
		const input = `
func producer = (Channel<string> ch) {
	var string temp = "temp " + "value"
	ch.send(temp)
}

var ch = Channel<string>()

async {
	Thread(producer(ch)).start()
}

var string s = ch.receive() !! ""
Console.write_line(s)
`;
		await build_and_check_output(input, "channel_outlive", "temp value\n", false);
	});

	test("unreceived string message is freed by Channel destroy (no leak)", async () => {
		const input = `
func producer = (Channel<string> ch) {
	ch.send("never received")
}

var ch = Channel<string>()

async {
	Thread(producer(ch)).start()
}

Console.write_line("done")
`;
		await build_and_check_output(input, "channel_string_unreceived", "done\n", false);
	});

	test("unreceived uint64 message is not freed as a pointer by Channel destroy", async () => {
		// A queued send(uint64) stores the raw number in the node; #destroy's
		// drain must only free owned-string payloads, not that value.
		const input = `
func producer = (Channel<uint64> ch) {
	ch.send(42)
}

var ch = Channel<uint64>()

async {
	Thread(producer(ch)).start()
}

Console.write_line("done")
`;
		await build_and_check_output(input, "channel_uint64_unreceived", "done\n", false);
	});

	test("Channels of different element types side by side", async () => {
		const input = `
func producer = (Channel<uint64> nums, Channel<string> names) {
	nums.send(7)
	names.send("seven")
}

var nums = Channel<uint64>()
var names = Channel<string>()

async {
	Thread(producer(nums, names)).start()
}

var n = nums.receive() !! 0
var s = names.receive() !! ""
if n == 7 {
	Console.write_line("num ok")
}
Console.write_line(s)
`;
		await build_and_check_output(input, "channel_mixed", "num ok\nseven\n", false);
	});
});

describe("Sendable enforcement", () => {
	test("non-Sendable struct arg fails to compile", () => {
		const input = `
import System

pub mv struct Counter {
	var int count = 0
}

pub struct HoldsClass {
	mv Counter c
}

pub func work = (HoldsClass h) {
}

pub func main = () {
	var Counter c = Counter()
	var HoldsClass h = HoldsClass(c)
	Thread(work(h)).start()
}
`;
		const parsed = parse_raw(input);
		// STRUCT_PLAN_3 N1a R1: a struct with a CLASS field is OWNING, so
		// outside a nursery the bare-mv shape is rejected outright (the
		// env deep-copy cannot own a class field soundly) — a sharper error
		// than the old generic "not Sendable".
		expect(parsed.errors.some((e) => e.message.includes("owns heap memory"))).toBe(true);
	});

	test("Sendable struct arg passes", () => {
		const input = `
import System

pub struct Sendy : Sendable {
	var int x
}

pub func work = (Sendy s) {
}

pub func main = () {
	var Sendy s = Sendy(0)
	Thread(work(s)).start()
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
	});

	test("struct with all-Sendable fields auto-derives Sendable", () => {
		const input = `
import System

pub struct Point {
	var int x
	var int y
}

pub func work = (Point p) {
}

pub func main = () {
	var Point p = Point(0, 0)
	Thread(work(p)).start()
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors).toEqual([]);
	});

	test("a bare mv Thread arg outside a nursery is rejected (R1)", () => {
		const input = `
import System

pub mv struct Counter {
	var int count = 0
}

pub func work = (Counter c) {
}

pub func main = () {
	var Counter c = Counter()
	Thread(work(c)).start()
}
`;
		const parsed = parse_raw(input);
		// The Sendable marker retired with the class tier — mv args are
		// governed by the R1 region rules (async block or mv).
		expect(parsed.errors.some((e) => e.message.includes("owns heap memory"))).toBe(true);
	});
});

describe("Task empty and consumed handles", () => {
	test("an empty handle's result reads as the zero value", async () => {
		// A never-launched Task (or one whose machinery #destroy already
		// released) owns no result cell. result()/result_uint64() used to
		// read through the null slot — they must return the zero value.
		// is_done stays false for an empty handle (its documented contract).
		const input = `
var Task<uint64> t = Task<uint64>()
if !t.is_done() {
	Console.write_line("empty handle not done")
}
var uint64 empty = t.result_uint64()
if empty == 0 {
	Console.write_line("empty uint64 result")
}
var string es = Task<string>().result() !! ""
if es.length == 0 {
	Console.write_line("empty string result")
}
Console.write_line("done")
`;
		await build_and_check_output(
			input,
			"task_empty_result",
			"empty handle not done\nempty uint64 result\nempty string result\ndone\n",
		);
	});

	test("a consumed handle's second result() observes the zero", async () => {
		const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

var h = Thread(compute(41)).start()
var uint64 first = h.result() !! 0
var uint64 second = h.result() !! 0
if first == 42 && second == 0 {
	Console.write_line("consumed once")
}
`;
		await build_and_check_output(input, "task_result_consumed_twice", "consumed once\n");
	});
});

describe("Task.is_done", () => {
	test("is_done flips to true once a running task completes", async () => {
		const input = `
func slow = (uint64 ms, out uint64) {
	Time.sleep_ms(ms)
	return 42
}

var Task<uint64> t = Task<uint64>()
if t.is_done() {
	Console.write_line("empty handle done")
}
t = Thread(slow(200)).start()
var uint64 polls = 0
while !t.is_done() && polls < 200 {
	Time.sleep_ms(50)
	polls += 1
}
if t.is_done() {
	Console.write_line("done: \\{t.result_uint64()}")
} else {
	Console.write_line("still running")
}
`;
		await build_and_check_output(input, "task_is_done", "done: 42\n", false);
	});
});
