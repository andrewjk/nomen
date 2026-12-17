import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports.ts";
import test_error from "./test_error";

describe("spawn", () => {
	// Spawning work: argument passing, shared atomics, work stealing.

	const batch = output_batch("spawn");

	describe("spawn_float_args", () => {
		// A float argument to a spawned call. On aarch64 the construction helper and
		// the trampoline were declared with C `double` parameters, so they read and
		// passed d0 while the Nomen side carries a float's bits in an x register:
		// the task got garbage and the program crashed.
		batch.test(
			"float arguments to Thread and Coroutine",
			`import System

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
`,
			"spawn_float_args",
			"14 3.75\n",
			{ raw: true },
		);

		// A mv struct moved into a spawn inside an `async` block: the block's
		// scope frames don't hold the enclosing local, so aarch64 skipped its
		// moved flag and the caller destroyed it again after the task did.
		batch.test(
			"a mv struct moved into a task inside an async block is destroyed once",
			`import System

mv struct Conn {
	mv string name
	func #destroy = (ref self) { Console.write("[close \\{self.name}]") }
}

mv struct Job {
	mv Conn conn
}

func work = (mv Job j) {
	Console.write(j.conn.name + ";")
}

pub func main = () {
	var j = Job(mv Conn("db"))
	async {
		var t = Thread(work(mv j)).start()
		t.wait()
	}
	Console.write("|")
}
`,
			"spawn_move_into_async",
			"db;[close db]|",
			{ raw: true },
		);

		// Two coroutines that keep a float across a channel wait. The aarch64 fiber
		// switch saved x19-x30 and sp but not d8-d15, so a coroutine resumed with the
		// other one's float registers and the sums came out wrong.
		batch.test(
			"coroutines keep float registers across a switch",
			`import System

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
`,
			"coroutine_float_registers",
			"832833000.0\n",
			{ raw: true },
		);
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

		batch.test(
			"a looping worker with a ref Atomic runs when spawned",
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
			{ raw: true },
		);
	});

	describe("work_stealing", () => {
		// Coroutine run queues: a coroutine woken by another goes on the waker's
		// worker queue (it usually runs next, on the same thread), and idle
		// workers steal what a busy worker cannot get to.

		describe("coroutine work stealing", () => {
			// The waker keeps its worker busy after the send, so the woken
			// receiver, queued on that worker, only runs if another worker
			// steals it.
			batch.test(
				"a coroutine woken by one that never parks still runs",
				`import System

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
`,
				"work_stealing_starve",
				"receiver ran\n",
				// Alone: it reads file-scope globals, which the shared program
				// would make locals of its test function.
				{ raw: true, alone: true },
			);

			batch.test(
				"ping-pong and fan-out coroutines finish with the right totals",
				`import System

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
`,
				"work_stealing_totals",
				"5000\n1999000\n",
				{ raw: true },
			);
		});
	});
});

describe("spawn_ctor_struct", () => {
	const batch = output_batch("spawn_ctor_struct");

	const system = get_library("core");

	// STRUCT_PLAN_3 Phase R, tranche 1: the `Spawnable` construction on a
	// VALUE-STRUCT spawnable (a mv struct). The construction was
	// class-shaped in both backends — the C statement expression yielded a
	// heap pointer and the aarch64 helper returned a malloc'd instance — which
	// crashed against the inline value the declaration side types. The
	// value-struct construction yields the instance itself (C) / writes it
	// through the sret pointer (aarch64), so a mv struct can carry the
	// launch surface `class` used to monopolize.

	// A minimal user spawnable (it conforms to `Spawnable`, so `.start()`
	// needs an `async` block like Thread's): the construction packs the machinery, `start`
	// submits the task closure through Task's runtime seam and hands back the
	// Task<T> handle (the same shape Thread.start's body uses). `#destroy`
	// releases the machinery of a never-started construction, so a dropped
	// value is reclaimed instead of leaking (a started value's fields are
	// zeroed — its destroy is a no-op).
	const SPAWNABLE = `
import System

mv pub struct Job : Spawnable<uint64> {
	pub var uint64 task = 0
	pub var uint64 result_slot = 0
	pub var uint64 cancel_flag = 0
	pub var uint64 future = 0
	pub func detach = (ref self) {
		panic("a test launcher never detaches")
	}
	pub func start = (ref self, mv out Task<uint64>) {
		TaskRuntime.future_set_refs(self.future, 2)
		TaskRuntime.pool_submit(self.task)
		var t = Task<uint64>()
		t.result_slot = self.result_slot
		t.cancel_flag = self.cancel_flag
		t.future = self.future
		self.task = 0
		self.result_slot = 0
		self.cancel_flag = 0
		self.future = 0
		return t
	}
	pub func #destroy = (ref self) {
		if self.future != 0 {
			TaskRuntime.future_release(self.future)
			self.future = 0
			self.result_slot = 0
			self.cancel_flag = 0
			self.task = 0
		}
	}
}
`;

	describe("spawn construction on a mv struct (Phase R)", () => {
		batch.test(
			"deferred-call form constructs, starts, and joins",
			`
${SPAWNABLE}
func work = (uint64 n, out uint64) {
	return n * 2
}

pub func main = () {
	async {
		var j = Job(work(21))
		var h = j.start()
		Console.write_line("\\{h.result() !! 0}")
	}
}
`,
			"spawn_struct_call_form",
			"42\n",
			{ raw: true },
		);

		batch.test(
			"function-value form constructs, starts, and joins",
			`
${SPAWNABLE}
pub func main = () {
	async {
		var j = Job(() => 7 * 6)
		var h = j.start()
		Console.write_line("\\{h.result() !! 0}")
	}
}
`,
			"spawn_struct_fnval_form",
			"42\n",
			{ raw: true },
		);

		batch.test(
			"two constructions in one scope carry independent machinery",
			`
${SPAWNABLE}
func work = (uint64 n, out uint64) {
	return n
}

pub func main = () {
	async {
		var a = Job(work(11))
		var b = Job(work(22))
		const x = a.start().result() !! return
		const y = b.start().result() !! return
		Console.write_line("\\{x} \\{y}")
	}
}
`,
			"spawn_struct_two_sites",
			"11 22\n",
			{ raw: true },
		);

		batch.test(
			"a string-returning task result survives the value-struct construction",
			`
import System

mv pub struct Greeter : Spawnable<string> {
	pub var uint64 task = 0
	pub var uint64 result_slot = 0
	pub var uint64 cancel_flag = 0
	pub var uint64 future = 0
	pub func detach = (ref self) {
		panic("a test launcher never detaches")
	}
	pub func start = (ref self, mv out Task<string>) {
		TaskRuntime.future_set_refs(self.future, 2)
		TaskRuntime.pool_submit(self.task)
		var t = Task<string>()
		t.result_slot = self.result_slot
		t.cancel_flag = self.cancel_flag
		t.future = self.future
		self.task = 0
		self.result_slot = 0
		self.cancel_flag = 0
		self.future = 0
		return t
	}
	pub func #destroy = (ref self) {
		if self.future != 0 {
			TaskRuntime.future_release(self.future)
			self.future = 0
			self.result_slot = 0
			self.cancel_flag = 0
			self.task = 0
		}
	}
}

func greet = (string name, out string) {
	return "hi " + name
}

pub func main = () {
	async {
		var g = Greeter(greet("ada"))
		var h = g.start()
		Console.write_line(h.result() !! "")
	}
}
`,
			"spawn_struct_string_result",
			"hi ada\n",
			{ raw: true },
		);

		batch.test(
			"a generic mv-struct spawnable monomorphizes",
			`
import System

	mv pub struct Job<T> : Spawnable<T> {
		pub var uint64 task = 0
		pub var uint64 result_slot = 0
		pub var uint64 cancel_flag = 0
		pub var uint64 future = 0
		pub func detach = (ref self) {
			panic("a test launcher never detaches")
		}
		pub func start = (ref self, mv out Task<T>) {
			TaskRuntime.future_set_refs(self.future, 2)
			TaskRuntime.pool_submit(self.task)
			var t = Task<T>()
			t.result_slot = self.result_slot
			t.cancel_flag = self.cancel_flag
			t.future = self.future
			self.task = 0
			self.result_slot = 0
			self.cancel_flag = 0
			self.future = 0
			return t
		}
		pub func #destroy = (ref self) {
			if self.future != 0 {
				TaskRuntime.future_release(self.future)
				self.future = 0
				self.result_slot = 0
				self.cancel_flag = 0
				self.task = 0
			}
		}
	}

func work = (uint64 n, out uint64) {
	return n + 1
}

pub func main = () {
	async {
		var j = Job<uint64>(work(41))
		var h = j.start()
		Console.write_line("\\{h.result() !! 0}")
	}
}
`,
			"spawn_struct_generic",
			"42\n",
			{ raw: true },
		);

		batch.test(
			"an unstarted construction is reclaimed at scope exit",
			`
${SPAWNABLE}
func work = (out uint64) {
	return 5
}

pub func main = () {
	// A bare nested block is not statement syntax — an if scopes the
	// construction: the instance's #destroy releases the machinery when
	// the branch exits.
	if true {
		var j = Job(work())
		Console.write_line("packed")
	}
	Console.write_line("done")
}
`,
			"spawn_struct_unstarted_destroy",
			"packed\ndone\n",
			{ raw: true },
		);

		batch.test(
			"a fresh construction is a real expression: receiver of .start()",
			`
${SPAWNABLE}
func work = (out uint64) {
	return 9
}
pub func main = () {
	async {
		var h = Job(work()).start()
		Console.write_line("\\{h.result() !! 0}")
	}
}
`,
			"spawn_struct_expr_receiver",
			"9\n",
			{ raw: true },
		);

		batch.test(
			"a fresh construction passes to a mv param",
			`
${SPAWNABLE}
func work = (out uint64) {
	return 9
}
func launch = (mv Job j, out uint64) {
	var uint64 r = 0
	async {
		r = j.start().result() !! 0
	}
	return r
}
pub func main = () {
	Console.write_line("\\{launch(Job(work()))}")
}
`,
			"spawn_struct_expr_arg",
			"9\n",
			{ raw: true },
		);

		test("a Spawnable conformer with its own #init constructs ordinarily", () => {
			const input = `
import System

mv pub struct Wrapped : Spawnable<uint64> {
	var uint64 n = 0

	pub func #init = (ref self, uint64 n) {
		self.n = n
	}

	pub func start = (ref self, mv out Task<uint64>) {
		panic("not launched in this test")
	}

	pub func detach = (ref self) {
		panic("not launched in this test")
	}
}

pub func main = () {
	var w = Wrapped(3)
	Console.write_line("\\{w.n}")
}
`;
			const parsed = parse(input, system, undefined, {
				allow_user_raw: true,
				allow_internal: true,
			});
			expect(parsed.errors).toEqual([]);
		});

		test("a plain struct (not Spawnable) still constructs ordinarily", () => {
			const input = `
import System

mv pub struct Plain {
	pub var uint64 v = 0
	pub func #init = (ref self, uint64 n) {
		self.v = n
	}
}

pub func main = () {
	var p = Plain(3)
	Console.write_line("\\{p.v}")
}
`;
			const parsed = parse(input, system, undefined, {
				allow_user_raw: true,
				allow_internal: true,
			});
			expect(parsed.errors).toEqual([]);
		});
	});
});

describe("spawn_env_ownership", () => {
	const batch = output_batch("spawn_env_ownership");

	// CLOSURE.md Phase 3d, ASYNC.md: the spawn sugar's packed env is
	// an OWNING struct. String arguments are duplicated at pack (the env frees
	// its copy through the descriptor's destroy_env), and a mv value-struct
	// argument is copied and `<T>_destroy`ed. `Sendable` gates exactly the
	// SHARED case — a class/trait reference passed as a plain argument aliases
	// the instance — and everything else is exempt: moved arguments (a `mv T`
	// parameter takes exclusive ownership) and copied values. The nursery-borrow
	// exception is retired: a non-Sendable class/trait cannot cross into a task,
	// inside a nursery or out.

	describe("spawn env ownership + shrunk Sendable (Phase 3d, ASYNC.md)", () => {
		batch.test(
			"a string argument is deep-copied into the task env",
			`import System

func shout = (string msg) {
	Console.write_line(msg)
}

pub func main = () {
	async {
		var string s = "original"
		var t = Thread(shout(s)).start()
		s = "changed" // frees the old buffer; the env's copy must not care
		t.wait()
	}
}
`,
			"spawn_env_string",
			"original\n",
			{ raw: true },
		);

		test("a mv value-struct argument outside a nursery is rejected (R1)", () => {
			// STRUCT_PLAN_3 N1a R1: a mv value struct passed bare to a spawn
			// is a region-checked BORROW inside `async { }` (the join bounds it).
			// OUTSIDE a nursery there is no join to bound a borrow, and the env
			// deep-copy is unsound for mv structs (only string fields are
			// deep-copied — a container field would share its buffer), so the
			// bare-mv shape is rejected outright. (The pre-tranche shape —
			// a string-only Payload env-copied past its donor's scope — was the
			// one case the old copy path handled; the compile error now names
			// the two sound spellings.)
			const input = `import System

struct Payload {
	mv string name
}

func work = (Payload p) {
	Time.sleep_ms(50)
	Console.write_line(p.name)
}

pub func main = () {
	if true {
		var Payload p = Payload("owned")
		Thread(work(p)).start()
	}
	Console.write_line("done")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors.some((e) => e.message.includes("owns heap memory"))).toBe(true);
		});

		test("a non-Sendable class MOVED in (a mv parameter) is exempt", () => {
			const input = `import System

pub mv struct Conn {
	var int id = 0
}

func work = (mv Conn c) {
	Console.write_line(c.id.to_string())
}

pub func main = () {
	var Conn c = Conn()
	c.id = 7
	var t = Thread(work(mv c)).start()
	t.wait()
}
`;
			const parsed = parse_raw(input);
			const messages = parsed.errors.map((e) => e.message);
			expect(messages.filter((m) => m.includes("not Sendable"))).toEqual([]);
		});

		test("a bare mv reference inside a nursery is a legal region borrow (R1)", () => {
			const input = `import System

pub mv struct Conn {
	var int id = 0
}

func work = (Conn c) {
	Console.write_line(c.id.to_string())
}

pub func main = () {
	var Conn c = Conn()
	c.id = 7
	async {
		Thread(work(c)).start()
	}
}
`;
			// STRUCT_PLAN_3 R1: a bare mv arg is a region-checked const
			// borrow inside `async { }` — the join bounds it. The class-era
			// Sendable gate is retired with the class tier.
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
		});

		test("a temporary mv argument packs into the task env", () => {
			const input = `import System

pub mv struct Conn {
	var int id = 0
}

func work = (Conn c) {
	Console.write_line(c.id.to_string())
}

pub func main = () {
	async {
		Thread(work(Conn())).start()
	}
}
`;
			// A fresh value has no donor to borrow from — the env owns it.
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
		});

		test("a non-Sendable class argument outside a nursery is rejected", () => {
			const input = `import System

pub mv struct Conn {
	var int id = 0
}

func work = (Conn c) {
	Console.write_line(c.id.to_string())
}

pub func main = () {
	var Conn c = Conn()
	Thread(work(c)).start()
}
`;
			const parsed = parse_raw(input);
			// R1: outside a nursery there is no join to bound the borrow — the
			// error names the two sound spellings.
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.errors[0].message).toContain("owns heap memory");
		});

		test("a moved argument to a daemon is the sanctioned spelling", () => {
			const input = `import System

pub mv struct Conn {
	var int id = 0
}

func work = (mv Conn c) {
	Console.write_line(c.id.to_string())
}

pub func main = () {
	var Conn c = Conn()
	c.id = 7
	async {
		Thread(work(mv c)).detach()
	}
}
`;
			// N2/R4: a daemon owns its captures — `mv` transfers the instance;
			// the env destroys it when the daemon ends.
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
		});
	});
});

describe("spawn_region", () => {
	const batch = output_batch("spawn_region");

	// STRUCT_PLAN_3 Phase N tranche 1 — checked region borrows at the task
	// boundary (src/check/utils/spawn_region.ts):
	//   - N1a R2 / N1b E3: inside an `async { }` block, a SHARED class/trait
	//     spawn argument's root must outlive the join (declared in the block's
	//     own scope or outside it); fresh temporaries must be constructed in the
	//     block's own scope.
	//   - N2 / R4: detach owns its captures — `.detach()` rejects every
	//     non-`mv` class/trait argument (globals exempt; process lifetime).

	const system = get_library(path.resolve("core"));

	function check(source: string) {
		return parse(source, system, undefined, { allow_internal: true }).errors;
	}

	const sendable_class = `
pub mv struct Job : Sendable {
	var int n
}

func work = (Job j) {
	Console.write_line("\\{j.n}")
}
`;

	describe("spawn region: the root rule (R2/E3)", () => {
		test("a donor declared in a loop body inside async is rejected", () => {
			const input = `
import System
${sendable_class}
pub func main = (Init init) {
	async {
		var int i = 0
		while i < 2 {
			var Job inner = Job(i)
			var t = Thread(work(inner)).start()
			t.wait()
			i = i + 1
		}
	}
}
`;
			const errors = check(input);
			expect(errors).toEqual([
				test_error(
					input,
					"'inner' does not outlive the task — the join at 'async' happens after 'inner's scope ends; declare 'inner' in the 'async' block's scope or outside it, or mv it in ('mv inner')",
					17,
					24,
				),
			]);
		});

		test("a donor declared in the async block's own scope is accepted", () => {
			const input = `
import System
${sendable_class}
pub func main = (Init init) {
	async {
		var Job outer = Job(7)
		var t = Thread(work(outer)).start()
		t.wait()
	}
}
`;
			expect(check(input)).toEqual([]);
		});

		test("a donor declared outside the async block is accepted", () => {
			const input = `
import System
${sendable_class}
pub func main = (Init init) {
	var Job outer = Job(7)
	async {
		var t = Thread(work(outer)).start()
		t.wait()
	}
}
`;
			expect(check(input)).toEqual([]);
		});

		test("a fresh class temporary constructed inside a nested block is rejected", () => {
			const input = `
import System
${sendable_class}
pub func main = (Init init) {
	async {
		var int i = 0
		while i < 2 {
			var t = Thread(work(Job(i))).start()
			t.wait()
			i = i + 1
		}
	}
}
`;
			const errors = check(input);
			expect(
				errors.some((e) =>
					e.message.includes("this task shares a temporary Job that dies before the 'async' join"),
				),
			).toBe(true);
		});

		test("a fresh class temporary constructed in the block's own scope is accepted", () => {
			const input = `
import System
${sendable_class}
pub func main = (Init init) {
	async {
		var t = Thread(work(Job(3))).start()
		t.wait()
	}
}
`;
			expect(check(input)).toEqual([]);
		});

		test("a moved argument is exempt (ownership has no region)", () => {
			const input = `
import System
pub mv struct Job {
	var int n
}
func consume = (mv Job j) {
	Console.write_line("\\{j.n}")
}
pub func main = (Init init) {
	async {
		var int i = 0
		while i < 2 {
			var Job inner = Job(i)
			var t = Thread(consume(mv inner)).start()
			t.wait()
			i = i + 1
		}
	}
}
`;
			expect(check(input)).toEqual([]);
		});

		test("a scalar argument is exempt", () => {
			const input = `
import System
func workn = (int n) {
	Console.write_line("\\{n}")
}
pub func main = (Init init) {
	async {
		var int i = 0
		while i < 2 {
			var int inner = i
			var t = Thread(workn(inner)).start()
			t.wait()
			i = i + 1
		}
	}
}
`;
			expect(check(input)).toEqual([]);
		});

		test("a loop-local root does not join-bound (R2 ✗); the outer root does (R2 ✓)", () => {
			const input = `
import System
pub mv struct Job {
	var int n
}
func work = (Job j) {
	Console.write_line("\\{j.n}")
}
pub func main = (Init init) {
	async {
		var int i = 0
		while i < 2 {
			var Job inner = Job(i)
			var t = Thread(work(inner)).start()
			t.wait()
			i = i + 1
		}
	}
}
`;
			// STRUCT_PLAN_3 R2: a loop-local whose ITERATION ends first does not
			// join-bound — declare the root outside the loop, or mv it in.
			const messages = check(input).map((e) => e.message);
			expect(messages.some((m) => m.includes("does not outlive the task"))).toBe(true);
			// The Sendable gate is class-era scaffolding — mv args take the
			// region rules, not the marker.
			expect(messages.some((m) => m.includes("is not Sendable"))).toBe(false);
		});

		test("a bare mv spawn outside any async block is rejected (R1)", () => {
			const input = `
import System
${sendable_class}
pub func main = (Init init) {
	var int i = 0
	while i < 2 {
		var Job inner = Job(i)
		var t = Thread(work(inner)).start()
		t.wait()
		i = i + 1
	}
}
`;
			// Outside a nursery there is no join to bound the borrow — the only
			// sound spellings are an `async` block or `mv`.
			const messages = check(input).map((e) => e.message);
			expect(messages.some((m) => m.includes("owns heap memory"))).toBe(true);
		});
	});

	describe("spawn region: detach owns its captures (N2/R4)", () => {
		test("a bare mv argument to a daemon is rejected (R1 outside a nursery)", () => {
			const input = `
import System
${sendable_class}
pub func main = (Init init) {
	var Job g = Job(1)
	Thread(work(g)).detach()
}
`;
			// A daemon has no join to bound a borrow — the bare-mv argument
			// hits the R1 rejection (the detach capture rule's subject is the
			// region-eraked class era; mv args are caught here first).
			const messages = check(input).map((e) => e.message);
			expect(messages.some((m) => m.includes("owns heap memory"))).toBe(true);
		});

		test("a moved class argument to a daemon is accepted", () => {
			const input = `
import System
pub mv struct Job {
	var int n
}
func consume = (mv Job j) {
	Console.write_line("\\{j.n}")
}
pub func main = (Init init) {
	var Job g = Job(1)
	Thread(consume(mv g)).detach()
}
`;
			expect(check(input)).toEqual([]);
		});

		test("a global donor is exempt (process lifetime)", () => {
			const input = `
import System
${sendable_class}
var Job g = Job(1)
pub func main = (Init init) {
	Thread(work(g)).detach()
}
`;
			expect(check(input)).toEqual([]);
		});

		test("a scalar/string argument is accepted", () => {
			const input = `
import System
func daemon = (int n, string tag) {
	Console.write_line("\\{tag}: \\{n}")
}
pub func main = (Init init) {
	var int n = 1
	Thread(daemon(n, "tag")).detach()
}
`;
			expect(check(input)).toEqual([]);
		});

		test("a closure-form capture moves its mv donor (E1) — sound", () => {
			const input = `
import System
${sendable_class}
pub func main = (Init init) {
	var Job g = Job(1)
	Thread(() => work(g)).detach()
}
`;
			// The lambda env OWNS its captures (E1): a mv capture is a
			// MOVE — the env destroys it when the daemon ends. `g` has no later
			// use, so the transfer is sound and nothing is shared.
			const messages = check(input).map((e) => e.message);
			expect(messages).toEqual([]);
		});

		test("a Coroutine daemon is held to the same rule", () => {
			const input = `
import System
${sendable_class}
pub func main = (Init init) {
	var Job g = Job(1)
	Coroutine(work(g)).detach()
}
`;
			// Same R1 shape as the Thread daemon: a bare mv arg outside a
			// nursery has no join to bound the borrow.
			const messages = check(input).map((e) => e.message);
			expect(messages.some((m) => m.includes("owns heap memory"))).toBe(true);
		});

		test("a detached task with no shared arguments is accepted", () => {
			const input = `
import System
func daemon = () {
	Console.write_line("up")
}
pub func main = (Init init) {
	Thread(daemon()).detach()
}
`;
			expect(check(input)).toEqual([]);
		});
	});

	describe("spawn region: mv-struct borrows + the freeze (R1/R3, tranche 2)", () => {
		const owning_case = `
import System

pub func main = (Init init) {
	var List<int> xs = List<int>()
	xs.push(4)
	async {
		%s
	}
}

func len = (List<int> items, out int) {
	return items.length
}
`;

		test("a mv struct bare inside async is a region-checked borrow (accepted)", () => {
			const input = owning_case.replace(
				"%s",
				'var t = Thread(len(xs)).start()\n\t\tConsole.write_line("\\{t.result() !! 0}")',
			);
			expect(check(input)).toEqual([]);
		});

		test("a mv struct bare outside async is rejected (no join, no sound copy)", () => {
			const input = `
import System

pub func main = (Init init) {
	var List<int> xs = List<int>()
	xs.push(4)
	var t = Thread(len(xs)).start()
	Console.write_line("\\{t.result() !! 0}")
}

func len = (List<int> items, out int) {
	return items.length
}
`;
			const messages = check(input).map((e) => e.message);
			expect(messages.some((m) => m.includes("owns heap memory"))).toBe(true);
		});

		test("a mv donor in a loop body inside async is rejected (root rule)", () => {
			const input = `
import System

pub func main = (Init init) {
	async {
		var int i = 0
		while i < 2 {
			var List<int> xs = List<int>()
			var t = Thread(len(xs)).start()
			t.wait()
			i = i + 1
		}
	}
}

func len = (List<int> items, out int) {
	return items.length
}
`;
			const messages = check(input).map((e) => e.message);
			expect(messages.some((m) => m.includes("does not outlive the task"))).toBe(true);
		});

		test("the freeze: a mutating call on the donor after the construction errors", () => {
			const input = owning_case.replace(
				"%s",
				'var t = Thread(len(xs)).start()\n\t\txs.push(5)\n\t\tConsole.write_line("\\{t.result() !! 0}")',
			);
			const messages = check(input).map((e) => e.message);
			expect(messages.some((m) => m.includes("'xs' is borrowed by the '"))).toBe(true);
		});

		test("the freeze: mutating BEFORE the construction is fine", () => {
			const input = owning_case.replace(
				"%s",
				'xs.push(5)\n\t\tvar t = Thread(len(xs)).start()\n\t\tConsole.write_line("\\{t.result() !! 0}")',
			);
			expect(check(input)).toEqual([]);
		});

		test("the freeze: moving the donor out errors", () => {
			const input = owning_case.replace(
				"%s",
				"var t = Thread(len(xs)).start()\n\t\tmv List<int> stolen = xs",
			);
			const messages = check(input).map((e) => e.message);
			expect(messages.some((m) => m.includes("'xs' is borrowed by the '"))).toBe(true);
		});

		test("the freeze: mutable-passing the donor errors", () => {
			const input = `
import System

pub func main = (Init init) {
	var List<int> xs = List<int>()
	async {
		var t = Thread(len(xs)).start()
		consume(mv xs)
		t.wait()
	}
}

func len = (List<int> items, out int) {
	return items.length
}

func consume = (mv List<int> items) {
	Console.write_line("\\{items.length}")
}
`;
			const messages = check(input).map((e) => e.message);
			expect(messages.some((m) => m.includes("'xs' is borrowed by the '"))).toBe(true);
		});

		test("a Task handle shared into a task can still be cancelled (protocol exemption)", () => {
			// Phase R tranche 2: Task is a mv struct, so the worker takes the
			// handle by the spelled mutable borrow (`ref Task` — a bare param is
			// const and could not `cancel()` through it; the class-era
			// `ref f = handle` alias form is gone).
			const input = `
import System

func work = (uint64 n, out uint64) {
	return n
}

pub func main = (Init init) {
	async {
		var t = Thread(work(1)).start()
		var f = Coroutine(waiter(ref t)).start()
		t.cancel()
		f.wait()
	}
}

func waiter = (ref Task<uint64> handle) {
	handle.cancel()
}
`;
			expect(check(input)).toEqual([]);
		});
	});

	describe("spawn region: borrowed mv args at runtime (R1, both backends)", () => {
		batch.test(
			"a task reads the donor's List through the env borrow",
			`
func sum = (List<int> items, out int) {
	var int total = 0
	for x of items {
		total = total + x
	}
	return total
}

var List<int> xs = List<int>()

xs.push(4)
xs.push(5)
async {
	var t = Thread(sum(xs)).start()
	Console.write_line("\\{t.result() !! 0}")
}
`,
			"spawn_region_borrow_list",
			"9\n",
		);
	});
});
