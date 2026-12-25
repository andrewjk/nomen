// SPEC.md examples: concurrency and the standard library.

import { describe, expect, test } from "vite-plus/test";

import { compile_main, compile_module } from "./_helpers.ts";

describe("concurrency", () => {
	// Tests for the concurrency features documented in SPEC.md (see "Concurrency"
	// section). The C-backend runtime tests live in test/task.test.ts; these
	// just verify the spec examples compile cleanly.

	describe("spec: concurrency - Sendable", () => {
		test("Sendable marker trait", () => {
			const input = `
pub struct Point {
	var int x
	var int y
}

pub func work = (Point p) {
}

pub func main = () {
	async {
		var p = Point(0, 0)
		Thread(work(p)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("structs auto-derive Sendable; the explicit marker is accepted", () => {
			const input = `
pub struct SafeCounter : Sendable {
	var count = 0
}

pub func work = (SafeCounter c) {
}

pub func main = () {
	async {
		var c = SafeCounter()
		Thread(work(c)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: concurrency - Sendable, ref lends", () => {
		const program = (extra: string) => `
func fill = (ref List<int> items, int n) {
	items.push(n)
}

pub func main = () {
	var evens = List<int>()
	var odds = List<int>()
	async {
		Thread(fill(ref evens, 2)).start()
		Thread(fill(ref odds, 1)).start()
		${extra}
	}
	async {
		Thread(fill(ref evens, 4)).start()
	}
}
`;

		test("each task has its own root, and the next block may lend it again", () => {
			expect(compile_module(program(""))).toEqual([]);
		});

		test("a root can't be lent to two tasks of one block", () => {
			let found: string[];
			try {
				const errors = compile_module(program("Thread(fill(ref evens, 4)).start()"));
				found = errors.map((e) => e.message);
			} catch (e) {
				found = [(e as Error).message];
			}
			expect(found.join("\n")).toContain("'evens' is lent by `ref` to the 'fill' spawn");
		});
	});

	describe("spec: concurrency - spawn", () => {
		test("a Thread construction is a storable value started later", () => {
			// SPEC.md, "Thread": the construction binds its arguments eagerly;
			// the call happens at start() — including for a stored value.
			const input = `
func bg = (uint64 arg) {
	Console.write_line("from task")
}

pub func main = () {
	async {
		var job = Thread(bg(0))
		job.start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a Thread construction accepts a zero-argument function value", () => {
			// SPEC.md, "Thread": the lambda's captures are the eager arguments.
			const input = `
func bg = (uint64 arg) {
	Console.write_line("from task")
}

pub func main = () {
	async {
		var uint64 base = 20
		var t = Thread(() => bg(base)).start()
		t.wait()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("spawn as statement (the block waits)", () => {
			const input = `
func bg = (uint64 arg) {
	Console.write_line("from task")
}

pub func main = () {
	async {
		Thread(bg(0)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("spawn as expression (Task handle)", () => {
			const input = `
func bg = (uint64 arg) {
	Console.write_line("from task")
}

pub func main = () {
	async {
		var t = Thread(bg(0)).start()
		t.wait()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("spawn with struct arg", () => {
			const input = `
pub struct Packet : Sendable {
	var value = 0
}

func work = (Packet p) {
}

pub func main = () {
	async {
		var p = Packet()
		Thread(work(p)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: concurrency - daemon tasks", () => {
		test("Thread(fn(args)).detach() runs a process-lifetime service", () => {
			// A daemon owns its captures (STRUCT_PLAN_3 N2): a shared class
			// argument has no join to bound it, so the app-lifetime channel lives
			// at the root scope (globals are exempt — process lifetime).
			const input = `
var sink = Channel<uint64>()

func flusher = (Channel<uint64> ch) {
	ch.send(1)
	while true { Time.sleep_ms(1000) }
}

pub func main = () {
	Thread(flusher(sink)).detach()
	var uint64 v = sink.receive() !! 0
	Console.write_line("daemon alive")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a bare mv capture is rejected outside a nursery", () => {
			// SPEC.md, "Sendable": outside a nursery there is no join to bound a
			// borrow, so a bare mv argument cannot cross — mv it in or
			// spawn inside an `async` block. (Detach owns its captures: the
			// lambda form moves them; the call form is the bare-mv shape
			// rejected here.)
			const input = `
func producer = (Channel<uint64> ch) {
	ch.send(1)
}

pub func main = () {
	var c = Channel<uint64>()
	Thread(producer(c)).detach()
}
`;
			const errors = compile_module(input);
			expect(errors.some((e) => e.message.includes("owns heap memory"))).toBe(true);
		});
	});

	describe("spec: concurrency - async nursery", () => {
		test("async block joins spawned tasks", () => {
			const input = `
func fetch = (uint64 id) {
	Console.write_line("ok")
}

pub func main = () {
	async {
		Coroutine(fetch(1)).start()
		Coroutine(fetch(2)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("an early exit cancels the block's remaining tasks", () => {
			const input = `
error FetchError {
	case notfound
}

func warm_cache = () {
	Console.write_line("warm")
}

func fetch_page = (out int ! FetchError) {
	return .notfound
}

func load = (out int ! FetchError, Cancelled) {
	async {
		Coroutine(warm_cache()).start()
		var page = Coroutine(fetch_page()).start()
		return page.result()!
	}
}

pub func main = () {
	Console.write_line((load() !! -1).to_string())
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: concurrency - async value", () => {
		test("an async value yields a task's result", () => {
			const input = `
const key = 1

func fetch_from_cache = (int k, out string) {
	return "cached"
}

pub func main = () {
	const page = async(timeout = 500) {
		let Thread(fetch_from_cache(key)).start()
	} !! ""
	Console.write_line(page)
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("an async value yields a race", () => {
			const input = `
const key = 1

func fetch_from_cache = (int k, out string) {
	return "cached"
}

func fetch_from_db = (int k, out string) {
	return "db"
}

pub func main = () {
	const page = async(timeout = 500) {
		let Task.race(
			Thread(fetch_from_cache(key)).start(),
			Thread(fetch_from_db(key)).start(),
		)
	} !! ""
	Console.write_line(page)
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("an async value must end in let", () => {
			const input = `
pub func main = () {
	const n = async {
		const z = 3
	} !! 0
}
`;
			expect(compile_module(input).map((e) => e.message)).toContain(
				"An 'async' block used as a value yields it with 'let' — end it with 'let', 'return' or 'panic'",
			);
		});
	});

	describe("spec: concurrency - AsyncScoped", () => {
		const messages = (input: string) => {
			try {
				return compile_module(input).map((e) => e.message);
			} catch (e) {
				return [(e as Error).message];
			}
		};

		test(".start() needs an enclosing async block", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

pub func main = () {
	var t = Thread(compute(1)).start()
}
`;
			expect(messages(input).join("\n")).toContain("'.start()' needs an enclosing 'async' block");
		});

		test("a task can't be kept in a variable outside its block", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

pub func main = () {
	var Task<uint64>? kept = null
	async {
		var t = Thread(compute(1)).start()
		kept = mv t
	}
}
`;
			expect(messages(input).join("\n")).toContain(
				"'kept' outlives the 'async' block this task belongs to",
			);
		});

		test("a task can't be pushed into a list outside its block", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

func fill = (ref List<Task<uint64>> outer) {
	async {
		outer.push(Thread(compute(1)).start())
	}
}

pub func main = () {
	var outer = List<Task<uint64>>()
	async {
		var t = Thread(compute(1)).start()
		outer.push(mv t)
		var inner = List<Task<uint64>>()
		inner.push(Thread(compute(2)).start())
	}
	fill(ref outer)
}
`;
			const found = messages(input).filter((m) =>
				m.includes("'outer' outlives the 'async' block this task belongs to"),
			);
			expect(found.length).toBe(2);
		});

		test("a function can't store a task through a ref argument", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

func stash = (ref List<Task<uint64>> outer, mv Task<uint64> t) {
	outer.push(mv t)
}

func wait_on = (ref uint64 total, mv Task<uint64> t) {
	total += t.result() !! 0
}

func peek = (ref List<Task<uint64>> outer, mv Task<uint64> t) {
	Console.write_line("\\{outer.length} \\{t.result() !! 0}")
}

func hand_on = (ref List<Task<uint64>> outer, mv Task<uint64> t) {
	var x = mv t
	stash(ref outer, mv x)
}

func peek_on = (ref List<Task<uint64>> outer, mv Task<uint64> t) {
	peek(ref outer, mv t)
}

pub func main = () {
	var outer = List<Task<uint64>>()
	var total = 0
	async {
		var t = Thread(compute(1)).start()
		stash(ref outer, mv t)
		var u = Thread(compute(2)).start()
		wait_on(ref total, mv u)
		peek(ref outer, Thread(compute(3)).start())
		hand_on(ref outer, Thread(compute(4)).start())
		peek_on(ref outer, Thread(compute(5)).start())
	}
}
`;
			const found = messages(input).filter((m) => m.includes("outlives the 'async' block"));
			// `stash` and `hand_on` (through a local and another call) store
			// the task; `peek` and `peek_on` only read the list.
			expect(found).toEqual([
				"'outer' outlives the 'async' block this task belongs to — the block waits for its tasks; keep the task in a value declared inside the block",
				"'outer' outlives the 'async' block this task belongs to — the block waits for its tasks; keep the task in a value declared inside the block",
			]);
		});

		test("a closure capturing a task can't be stored through a ref argument", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

pub func main = () {
	var later = Later(() => compute(0))
	async {
		keep(ref later, Thread(compute(1)).start())
	}
}

func keep = (ref Later outer, mv Task<uint64> t) {
	outer.f = () => t.result() !! 0
}

mv struct Later {
	var func (out uint64) f
}
`;
			const found = messages(input).filter((m) => m.includes("outlives the 'async' block"));
			expect(found).toEqual([
				"'later' outlives the 'async' block this task belongs to — the block waits for its tasks; keep the task in a value declared inside the block",
			]);
		});

		test("a closure capturing a task can't leave its block", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

pub func main = () {
	var func (out uint64) later = () => 0
	async {
		var t = Thread(compute(1)).start()
		const g = () => t.result() !! 0
		later = g
		var u = Thread(compute(2)).start()
		Thread(() => u.result() !! 0).detach()
	}
}
`;
			const found = messages(input).join("\n");
			expect(found).toContain("'later' outlives the 'async' block this task belongs to");
			expect(found).toContain("a detached task can't capture a started task");
		});

		test("a task can't be returned out of its block", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

func leak = (out Task<uint64>) {
	async {
		var t = Thread(compute(1)).start()
		return t
	}
}
`;
			expect(messages(input).join("\n")).toContain(
				"This task can't be returned out of the 'async' block it belongs to",
			);
		});

		test("a function may return a task to its caller's block", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

func begin = (ref Nursery pool, out Task<uint64>) {
	return pool.start(Thread(compute(1)))
}

pub func main = () {
	async pool {
		var t = begin(ref pool)
		Console.write_line("\\{t.result() !! 0}")
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a detached task can't take a task", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

func watch = (mv Task<uint64> t) {
}

pub func main = () {
	async {
		var t = Thread(compute(1)).start()
		Thread(watch(mv t)).detach()
	}
}
`;
			expect(messages(input).join("\n")).toContain("a detached task can't take a Task");
		});

		test("a struct holding a task is AsyncScoped", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

mv struct Job {
	mv Task<uint64> t
}

pub func main = () {
	var Job? kept = null
	async {
		var j = Job(Thread(compute(1)).start())
		kept = mv j
	}
}
`;
			expect(messages(input).join("\n")).toContain("'kept' outlives the 'async' block");
		});
	});

	describe("spec: concurrency - Task.all", () => {
		test("Task.all settles both tasks", () => {
			const input = `
const id = 1

func load_user = (int id, out string) {
	return "ann"
}

func load_orders = (int id, out int) {
	return 3
}

pub func main = () {
	async {
		var both = Task.all(Thread(load_user(id)).start(), Thread(load_orders(id)).start())
		const [user, orders] = both.result() !! ["", 0]
		Console.write_line("\\{user} \\{orders}")
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: concurrency - Nursery escape hatch", () => {
		test("passed nursery spawns into the caller's nursery", () => {
			const input = `
func parse = (uint64 conn) {
}

func respond = (uint64 conn) {
}

func handle_connection = (uint64 conn, ref Nursery pool) {
	pool.start(Thread(parse(conn)))
	pool.start(Thread(respond(conn)))
}

pub func main = () {
	var uint64 conn = 0
	async pool {
		handle_connection(conn, ref pool)
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("nursery.spawn returns a Task handle", () => {
			const input = `
func compute = (uint64 n) => n + 1

func spawn_one = (uint64 n, ref Nursery pool) {
	var t = pool.start(Thread(compute(n)))
	const r = t.result() !! 0
	Console.write("\\{r}")
}

pub func main = () {
	async pool {
		spawn_one(41, ref pool)
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("nursery.spawn directly in async block", () => {
			const input = `
func parse = (uint64 conn) {
}

pub func main = () {
	var uint64 conn = 0
	async pool {
		pool.start(Thread(parse(conn)))
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("named nursery with config", () => {
			const input = `
func work = (uint64 arg) {
}

pub func main = () {
	async pool = Nursery(timeout = 500) {
		Thread(work(0)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a trait handle cannot cross a task boundary", () => {
			// SPEC.md, "Sendable": a trait-typed value is not Sendable — mv the
			// concrete struct instead, or mediate through Mutex/Channel/Atomic.
			const input = `
trait Job {
	func run = (self)
}

mv struct Impl : Job {
	var int n = 0
	pub func run = (self) {}
}

func work = (Job j) {
}

pub func main = () {
	var Impl i = Impl()
	var Job j = i
	Thread(work(j)).start()
}
`;
			const errors = compile_module(input);
			expect(errors.some((e) => e.message.includes("not Sendable"))).toBe(true);
		});

		test("a moved mv struct crosses into a task", () => {
			const input = `
mv struct Counter {
	var count = 0
}

func work = (mv Counter c) {
}

pub func main = () {
	async {
		var c = Counter()
		Thread(work(mv c)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: concurrency - Task", () => {
		test("Task wait and result", () => {
			const input = `
func compute = (uint64 n) => n + 1

pub func main = () {
	async {
		var t = Thread(compute(41)).start()
		t.wait()
		const r = t.result() !! 0
		Console.write_line("\\{r}")
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("result_uint64 is deprecated", () => {
			const input = `
func compute = (uint64 n) => n + 1

pub func main = () {
	async {
		var t = Thread(compute(41)).start()
		const r = t.result_uint64()
		Console.write_line("\\{r}")
	}
}
`;
			expect(() => compile_module(input)).toThrow(
				"'result_uint64' is deprecated — use 'result()', which returns the task's own type",
			);
		});

		test("Task.check_cancelled at a loop checkpoint", () => {
			const input = `
func crunch = (int n, out int ! Cancelled) {
	var total = 0
	for i of 0..n {
		Task.check_cancelled()!
		total += i
	}
	return total
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("Task.sleep_ms in a polling loop", () => {
			const input = `
func watch = (out ! Cancelled) {
	while true {
		Console.write_line("tick")
		Task.sleep_ms(100)!
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("Task cancel and current_cancelled", () => {
			const input = `
func long_running = (uint64 arg) {
	var i = 0
	while i < 100 {
		if Task.current_cancelled() {
			return
		}
		i = i + 1
	}
}

pub func main = () {
	async {
		var t = Thread(long_running(0)).start()
		t.cancel()
		t.wait()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: concurrency - fallible tasks", () => {
		test("a fallible task's Result is handled at result()", () => {
			const input = `
error FetchError {
	case notfound
}

func fetch = (int id, out int ! FetchError) {
	if id == 0 {
		return .notfound
	}
	return id * 10
}

func load = (int id, out int ! FetchError, Cancelled) {
	async {
		var t = Coroutine(fetch(id)).start()
		return t.result()!
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("dropping a fallible task's Result is an error", () => {
			const input = `
error SaveError {
	case full
}

func save = (int n, out ! SaveError) {
	if n == 0 {
		return .full
	}
}

pub func main = () {
	async {
		Thread(save(0)).start()
		var _ = Thread(save(1)).start()
	}
}
`;
			expect(compile_module(input).map((e) => e.message)).toEqual([
				"The task's UnitResult<SaveError> result is discarded; keep the Task and handle `.result()` (or `var _ = …` to ignore it)",
			]);
		});
	});

	describe("spec: concurrency - Mutex", () => {
		test("Mutex lock/unlock", () => {
			const input = `
func worker = (Mutex m) {
	m.lock()
	m.unlock()
}

pub func main = () {
	var m = Mutex()
	async {
		Thread(worker(m)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("with(m) holds the lock for its body", () => {
			const input = `
func worker = (Mutex m) {
	with(m) {
		// critical section
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: concurrency - Locked", () => {
		test("Locked<T> reached through a with binding", () => {
			const input = `
const jobs = Locked(List<int>())

func worker = (Locked<List<int>> jobs) {
	with(jobs) (ref q) {
		q.push(1)
	}
}

pub func main = () {
	async {
		Thread(worker(jobs)).start()
		Coroutine(worker(jobs)).start()
	}

	with(jobs) (ref q) {
		Console.write_line("\\{q.length}")
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a with binding can be replaced but not moved out", () => {
			const input = `
const jobs = Locked(List<int>())

pub func main = () {
	with(jobs) (ref q) {
		q = List<int>()
		var stolen = mv q
	}
}
`;
			const errors = compile_module(input);
			expect(errors.map((e) => e.message)).toEqual(["'q' is a ref — mv the owner instead"]);
		});
	});

	describe("spec: concurrency - Channel", () => {
		test("Channel<int> send/receive", () => {
			const input = `
func producer = (Channel<int> c) {
	c.send(101)
	c.send(202)
}

pub func main = () {
	var ch = Channel<int>()
	async {
		Coroutine(producer(ch)).start()
	}
	var v = ch.receive() !! 0
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("Channel<string> moves in and out", () => {
			const input = `
func producer = (Channel<string> c) {
	c.send("hello")                // a literal needs no mv
	var name = "wor" + "ld"
	c.send(name.copy())            // a copy goes in; name is still usable
	c.send(mv name)                // name is moved
}

pub func main = () {
	var ch = Channel<string>()
	async {
		Coroutine(producer(ch)).start()
	}
	var s = ch.receive() !! ""
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("close ends a consumer's for-of drain loop", () => {
			const input = `
func total = (Channel<int> c, out int) {
	var sum = 0
	for n of c {
		sum += n
	}
	return sum
}

var nums = Channel<int>()
async {
	var t = Coroutine(total(nums)).start()
	nums.send(1)
	nums.send(2)
	nums.close()
	Console.write_line("\\{t.result() !! 0}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a bounded channel's send waits while it is full", () => {
			const input = `
func produce = (Channel<int> c) {
	for i of 0..100 {
		c.send(i)
	}
	c.close()
}

var jobs = Channel<int>(8)
async {
	Coroutine(produce(jobs)).start()
	var total = 0
	for j of jobs {
		total += j
	}
	Console.write_line("\\{total}")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a ChannelSet waits on channels of different types", () => {
			const input = `
func count_up = (Channel<int> c) {
	c.send(1)
	c.send(2)
	c.close()
}

func greet = (Channel<string> c) {
	c.send("hi")
	c.close()
}

var nums = Channel<int>()
var words = Channel<string>()
async {
	Coroutine(count_up(nums)).start()
	Coroutine(greet(words)).start()
	var ready = ChannelSet()
	const from_nums = nums.add_to(ready)
	const from_words = words.add_to(ready)
	while true {
		const i = ready.wait() !! break
		if i == from_nums {
			Console.write_line("number \\{nums.receive() !! 0}")
		}
		if i == from_words {
			Console.write_line("word \\{words.receive() !! ""}")
		}
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a ChannelSet waits with a deadline", () => {
			const input = `
var jobs = Channel<int>()
var ready = ChannelSet()
const from_jobs = jobs.add_to(ready)
match ready.wait_for(50) {
	case .ok(i) -> Console.write_line("job \\{jobs.receive() !! 0}")
	case .fail(e) -> Console.write_line("nothing yet")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("receive_for waits on one channel with a deadline", () => {
			const input = `
var jobs = Channel<int>()
match jobs.receive_for(50) {
	case .ok(job) -> Console.write_line("job \\{job}")
	case .fail(e) -> Console.write_line("nothing yet")
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("sending the wrong element type is an error", () => {
			const input = `
pub func main = () {
	var ch = Channel<int>()
	ch.send("hello")
}
`;
			const errors = compile_module(input);
			expect(errors[0].message).toContain("Type mismatch in param: string (expected int)");
		});

		test("a non-mv struct channel copies the value", () => {
			const input = `
struct Reading {
    var int sensor
    var float value
}

var readings = Channel<Reading>()

func sample = (Channel<Reading> c) {
    c.send(Reading(1, 0.5))
}

async {
    Thread(sample(readings)).start()
}

var r = readings.receive() !! Reading(0, 0.0)   // a copy: r.sensor, r.value
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a mv struct channel moves the value", () => {
			const input = `
mv struct Job {
    mv string label
    var int cost
}

var jobs = Channel<Job>()
var job = Job("resize", 3)
jobs.send(mv job)              // job is moved; using it now is an error
jobs.send(Job("crop", 1))      // a temporary needs no \`mv\`

var next = jobs.receive() !! Job("", 0)   // the receiver owns next.label
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("a mv enum channel moves or copies the value", () => {
			const input = `
mv enum Event {
    case log(string line)
    case tick(int n)
}

var events = Channel<Event>()
var hello = Event.log("hello")
events.send(hello.copy())      // a copy goes in; hello is still usable
events.send(mv hello)          // hello is moved
events.send(Event.tick(1))     // a temporary needs no \`mv\`

var first = events.receive() !! Event.tick(0)   // the receiver owns its own "hello"
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("an unsupported element type is an error", () => {
			const input = `
trait Speaker {
	func speak = (self, out string)
}

pub func main = () {
	var ch = Channel<Speaker>()
}
`;
			const errors = compile_module(input);
			expect(errors[0].message).toContain("Channel<Speaker> is not supported");
		});
	});

	describe("spec: concurrency - timeout", () => {
		test("async with timeout compiles", () => {
			const input = `
func work = (uint64 arg) {
	var i = 0
	while i < 1000000 {
		i = i + 1
	}
}

pub func main = () {
	async(timeout = 500) {
		Thread(work(0)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("async with timeout expression compiles", () => {
			const input = `
func work = (uint64 arg) {
}

pub func main = () {
	var uint64 ms = 100
	async(timeout = ms * 2) {
		Thread(work(0)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("async with timeout and multiple tasks compiles", () => {
			const input = `
func work = (uint64 arg) {
}

pub func main = () {
	async(timeout = 1000) {
		Thread(work(1)).start()
		Thread(work(2)).start()
		Thread(work(3)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: concurrency - Coroutine", () => {
		test("Coroutine spawn yields a parkable Task", () => {
			const input = `
func compute = (uint64 n, out uint64) {
	return n + 1
}

pub func main = () {
	async {
		var f = Coroutine(compute(41)).start()
		const r = f.result() !! 0
		Console.write_line("\\{r}")
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("yield and is_coroutine", () => {
			const input = `
func step = (Channel<uint64> ch, uint64 id) {
	ch.send(id)
	Coroutine.yield()
	ch.send(id)
}

pub func main = () {
	var ch = Channel<uint64>()
	async {
		var a = Coroutine(step(ch, 1)).start()
		var b = Coroutine(step(ch, 2)).start()
		a.wait()
		b.wait()
	}
	Coroutine.yield()
	if Coroutine.is_coroutine() {
		Console.write_line("in a fiber")
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("cooperative mode defers execution to waits or exit", () => {
			const input = `
func background = (uint64 n) {
	Console.write_line("ran")
}

pub func main = () {
	async {
		Coroutine.set_cooperative(true)
		Coroutine(background(0)).start()
	}
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});
});

describe("stdlib", () => {
	describe("spec: console", () => {
		test("Console write and write_line", () => {
			const input = `
Console.write("no newline")
Console.write_line("with newline")
Console.write_error_line("oops")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("Console read functions and platform", () => {
			const input = `
const line = Console.read_line()
const pw = Console.read_password("Password: ")
const c = Console.read_char()
const p = Console.platform()
const tty = Console.output_is_terminal()
const dev = Console.terminal_name()
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: signal and exit", () => {
		test("Ctrl-C ends a loop, then the program exits with a status", () => {
			const input = `
Signal.catch_interrupt()
while !Signal.interrupted() {
    Time.sleep_ms(50)
}
Process.exit(130)
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: ansi", () => {
		test("Ansi styling helpers", () => {
			const input = `
Console.write("\\{Ansi.bg_red("ERROR")}: it didn't work")
Console.write_line(Ansi.bold(Ansi.green("success")))
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: process", () => {
		test("Process.run captures the output", () => {
			const input = `
match Process.run("git", ["status", "--short"]) {
    case .ok(res) -> Console.write(res.stdout)
    case .fail(e) -> Console.write_line("could not start git")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a Process with arguments, cwd and environment", () => {
			const input = `
var p = Process("make", ["test"])
p.arg("--quiet")
p.cwd = "build"
p.set_env("CI", "1")
p.remove_env("DEBUG")

const res = p.output() !! ProcessOutput()
const code = p.status() !! -1
const sorted = Process("sort").output("pear\\napple\\n") !! ProcessOutput()
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("spawn a child and talk to it through pipes", () => {
			const input = `
match Process("cat").spawn() {
    case .ok(started) {
        var child = mv started
        var _ = child.write("hello\\n")
        const echoed = child.read_stdout() !! ""
        const rest = child.wait_output() !! ProcessOutput()
        Console.write(echoed + rest.stdout)
    }
    case .fail(e) -> Console.write_line("could not start cat")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("Process.shell", () => {
			const input = `
const count = Process.shell("ls *.nm | wc -l") !! ProcessOutput()
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: uuid", () => {
		test("make, read and write", () => {
			const input = `
const id = Uuid.v4()
const row = Uuid.v7()
Console.write_line("\\{id}")                  // 0b8f3c2e-5a1d-4e0b-9c77-3f2d1a6b8e90

const known = Uuid.parse_or_null("f81d4fae-7dec-11d0-a765-00a0c91e6bf6") ?? Uuid()
const made_by = known.version()              // 1
const bytes = known.to_bytes()               // the 16 bytes; from_bytes_or_null reads them
const none = Uuid().is_nil()                 // true: Uuid() is all zeros
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: logger", () => {
		test("levels, values and where lines go", () => {
			const input = `
var log = Logger()
log.info("listening", ["port", "8080"])
// 2026-12-25T09:30:00.125Z INFO listening port=8080

const request = log.with(["id", "7f3a"])       // these go on every line it writes
request.warning("slow reply", ["took", "1.5s"])

log.level = LogLevel.debug                     // debug lines too; \`off\` writes nothing
log.json = true                                // a JSON object for each line
log.path = "server.log"                        // to a file, not standard error
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: csv", () => {
		test("rows both ways", () => {
			const input = `
const rows = Csv.parse("name,note\\nann,\\"tea, cake\\"\\n") !! List<List<string>>()
for row of rows {
    Console.write_line(row.at_or(1, ""))       // note, then tea, cake
}

const text = Csv.to_text(rows)                 // quotes the fields that need it
const line = Csv.to_line(rows.at_or_panic(1))   // ann,"tea, cake"
const tabbed = Csv.parse("a\\tb", separator = '\\t')
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: compression", () => {
		test("round trip with a limit", () => {
			const input = `
const text = "the cat sat on the mat. ".repeat(100)
const packed = Gzip.compress(text)
const again = Gzip.decompress(packed) !! ""

match Gzip.decompress(packed, limit = 1000) {
    case .ok(data) -> Console.write_line("\\{data.length} bytes")
    case .fail(e) {
        match e {
            case .too_large -> Console.write_line("more than 1000 bytes")
            case _ -> Console.write_line("not gzip, or damaged")
        }
    }
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: url", () => {
		test("parts, links and parameters", () => {
			const input = `
var url = Url.parse_or_null("https://example.com:8080/a/b?q=tea#top") ?? Url()
Console.write_line("\\{url.host} \\{url.path}")       // example.com /a/b
const port = url.port_or_default() ?? 0             // 8080; 443 if it weren't there
const q = url.query_value("q") ?? ""                // tea
const next = url.resolve_or_null("../c") ?? Url()   // https://example.com:8080/c

var params = QueryParams()
params.add("q", "tea & cake")
url.query = params.to_string()                      // q=tea+%26+cake
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: files", () => {
		test("File one-call functions", () => {
			const input = `
const wrote = File.write_all("notes.txt", "first line\\n")   // replaces the file
const added = File.append_all("notes.txt", "second line\\n")
const text = File.read_all("notes.txt") !! ""

const copied = File.copy("notes.txt", "notes.bak")          // contents and mode
const moved = File.rename("notes.bak", "old.txt")           // atomic on one file system
const deleted = File.delete("old.txt")
const there = File.exists("old.txt")                        // false
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a File read line by line", () => {
			const input = `
var file = File()
match file.open("notes.txt", "r") {
    case .ok(opened) {
        while !file.eof {
            Console.write_line(file.read_line() !! "")
        }
    }
    case .fail(e) -> Console.write_line("no notes")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("File.info", () => {
			const input = `
match File.info("notes.txt") {
    case .ok(info) {
        const age = DateTime.now() - info.modified
        Console.write_line("\\{info.size} bytes, changed \\{age.to_minutes()} minutes ago")
        const secret = info.is_file() && info.mode == 0o600
    }
    case .fail(e) -> Console.write_line("no notes")
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("Directory trees", () => {
			const input = `
const made = Directory.create_all("build/cache/objects")   // and the folders above
const names = Directory.list("build") !! List<string>()    // ["cache"]: sorted names

const paths = Directory.walk("src") !! List<string>()      // everything under src
for path of paths {
    if Path.extension(path) == ".nm" {
        Console.write_line(path)
    }
}

const gone = Directory.remove_all("build")                 // and everything in it
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("Path", () => {
			const input = `
const path = Path.join("src/lib", "main.nm")   // "src/lib/main.nm"
const folder = Path.parent(path)               // "src/lib"
const name = Path.file_name(path)              // "main.nm"
const stem = Path.stem(path)                   // "main"
const extension = Path.extension(path)         // ".nm"
const absolute = Path.is_absolute(path)        // false
const short = Path.normalize("a/./b//../c/")   // "a/c"
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: list", () => {
		test("editing, searching and sorting", () => {
			const input = `
var names = List<string>()
names.push("Grace")
names.push("Ada")
names.insert(0, "Edsger")             // before index 0; an index of \`length\` appends
names.insert_or_panic(3, "Barbara")   // for an index the compiler can't prove

const at = names.index_of("Ada")      // the first match, or -1
const has = names.contains("Alan")

names.sort()                          // by \`<\`
names.sort_by((a, b) => a.length < b.length)   // \`a\` belongs before \`b\`
names.reverse()
names.clear()                         // keeps the storage for refilling
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("sort_by on a struct", () => {
			const input = `
mv struct Chore {
    mv string title
    var int priority
}

var chores = List<Chore>()
chores.push(Chore("write", 2))
chores.push(Chore("plan", 1))
chores.sort_by((a, b) => a.priority < b.priority)
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: map and set", () => {
		test("keys, values and to_list", () => {
			const input = `
var stock = Map<string, int>()
stock.set("pear", 3)
stock.set("apple", 7)

var fruit = stock.keys()       // List<string>
fruit.sort()
const counts = stock.values()  // List<int>, in the order keys() lists them

var seen = Set<int>()
seen.add(4)
const all = seen.to_list()     // List<int>
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: queue", () => {
		test("both ends of a queue", () => {
			const input = `
var jobs = Queue<string>()
jobs.push("wash")
jobs.push("dry")
jobs.push_front("sort")         // ahead of the others

while jobs.length > 0 {
    const job = jobs.pop()      // sort, wash, dry
}
const none = jobs.pop_or_null() // null: the queue is empty
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: priority queue", () => {
		test("smallest priority first", () => {
			const input = `
var due = PriorityQueue<string, int>()
due.push("sweep", 30)
due.push("cook", 10)
due.push("wash", 30)

while due.length > 0 {
    const minute = due.first_priority()   // 10, 30, 30
    const chore = due.pop()               // cook, sweep, wash
}
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: sorted map", () => {
		test("order and nearest keys", () => {
			const input = `
var prices = SortedMap([10, "small"], [50, "large"], [25, "medium"])
prices.set(75, "huge")
prices.remove(10)

for [price, size] of prices {
    Console.write_line("\\{price}: \\{size}")   // 25, 50, 75
}

const cheapest = prices.first_key()    // 25; last_key() is 75
const next = prices.key_after(50)      // 75
const within = prices.key_up_to(60)    // 50
const above = prices.key_from(80)      // null
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("walk part of a map", () => {
			const input = `
const sales = SortedMap([3, 120], [21, 80], [24, 95], [30, 60])
var total = 0
var day = sales.key_from(20)
while day != null && day < 27 {
    total += sales.get_or(day, 0)
    day = sales.key_after(day)
}
// total is 175
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: parsing numbers", () => {
		test("parse and parse_or_null", () => {
			const input = `
const a = int.parse("12px")               // 12
const b = int.parse("abc")                // 0

const c = int.parse_or_null("-12") ?? 0   // -12
const d = int.parse_or_null("12px")       // null: text after the number
const e = int.parse_or_null("")           // null
const f = int.parse_or_null("9999999999999999999")   // null: too large for an int

const g = float.parse_or_null("2.5e3")    // 2500.0
const h = float.parse_or_null("1e999")    // null: too large for a float
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: math", () => {
		test("Math functions", () => {
			const input = `
const a = Math.abs(-3)                 // ints or floats: abs, sign, min, max, clamp
const b = Math.clamp(1.7, 0.0, 1.0)    // 1.0
const c = Math.round(2.5)              // 3.0: a half rounds away from zero
const d = Math.floor(-1.5)             // -2.0
const e = Math.pow(2.0, 0.5)           // floats; Math.power(2, 10) raises an int
const f = Math.sin(Math.pi() / 2.0)    // 1.0
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: time", () => {
		test("durations", () => {
			const input = `
const timeout = Duration.minutes(1) + Duration.milliseconds(1500)
Console.write_line("\\{timeout}")               // 1m1.5s
const half = timeout / 2                       // + - * / and the comparisons
const long = timeout > Duration.seconds(90)    // false
const ms = timeout.to_milliseconds()           // 61500
const tidy = timeout.round_to(Duration.seconds(1))   // 1m2s
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("an Instant", () => {
			const input = `
const started = Instant.now()
Time.sleep(Duration.milliseconds(20))
Console.write_line("took \\{started.elapsed()}")

const deadline = Instant.now() + Duration.seconds(5)
while Instant.now() < deadline {
    Time.sleep(Duration.seconds(1))
}
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("a DateTime", () => {
			const input = `
const now = DateTime.now()                     // in UTC
const launch = DateTime.from_parts(2026, 12, 25, hour = 9) ?? now
Console.write_line("\\{launch}")                // 2026-12-25T09:00:00Z

const year = launch.year()                     // 2026
const weekday = launch.weekday()               // Weekday.friday, printed as "Friday"
const wait = launch - now                      // a Duration
const reminder = launch.add_days(-1) + Duration.hours(3)
const passed = now > launch
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("text", () => {
			const input = `
const a = DateTime.parse_or_null("2026-12-25T09:30:00+02:00")   // RFC 3339
const b = DateTime.parse_or_null("2026-02-30")                  // null: no such day
const c = DateTime.parse_or_null("25/12/2026", "dd/MM/yyyy")

const t = a ?? DateTime()
const iso = t.to_string()                                  // "2026-12-25T09:30:00+02:00"
const label = t.format("dddd d MMMM 'at' h:mm tt")         // "Friday 25 December at 9:30 AM"
const header = t.to_utc().format("ddd, dd MMM yyyy HH:mm:ss 'GMT'")
`;
			expect(compile_main(input)).toEqual([]);
		});

		test("local time", () => {
			const input = `
const here = DateTime.now_local()
const offset = here.offset()                   // such as 2h0m0s
const alarm = DateTime.from_local_parts(2026, 7, 1, hour = 7) ?? here
const utc = alarm.to_utc()
const tokyo = utc.to_offset(Duration.hours(9))
`;
			expect(compile_main(input)).toEqual([]);
		});
	});

	describe("spec: json serde", () => {
		test("json_decode_into / json_encode round-trip a typed struct", () => {
			const input = `
mv struct Account {
	@rename("user")
	mv id = ""
	var active = true
	@skip
	mv cache = ""
}

func round_trip = (string text, out string) {
	var a = Account()
	json_decode_into(text, ref a)
	return json_encode(ref a)
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: generic construction", () => {
		test("T() constructs the bound type inside a generic body", () => {
			const input = `
mv struct Item {
    var n = 0
    mv label = ""
}

func default_of<T> = (T seed, out T) {
    var value = T()
    return value
}

func first_push<T> = (ref StableList<T> list, T seed) {
    var item = T()
    list.push(mv item)
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: generic functions", () => {
		test("a lambda's result binds a type parameter", () => {
			const input = `
func map_all<T, U> = (List<T> values, func (T value, out U) convert, out List<U>) {
    var converted = List<U>()
    for value of values {
        converted.push(convert(value))
    }
    return converted
}

pub func main = () {
    var sizes = List<int>()
    sizes.push(3)

    const labels = map_all(sizes, (n) => "\\{n} cm")          // List<string>
    const doubled = map_all(sizes, (n) => n * 2)             // List<int>
    const spelled = map_all<int, bool>(sizes, (n) => n > 2)  // List<bool>
}
`;
			expect(compile_module(input)).toEqual([]);
		});
	});

	describe("spec: generic methods", () => {
		test("a method binds its own type parameters per call", () => {
			const input = `
mv struct Pair<T> {
    var T first
    var T second

    pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
        return Pair<U>(f(self.first), f(self.second))
    }

    pub func fold<A> = (self, A start, func (A, T, out A) f, out A) {
        return f(f(start, self.first), self.second)
    }
}

const p = Pair<int>(3, 4)
const doubled = p.map((int x, out int) => x * 2)
const total = p.fold(0, (int acc, int x, out int) => acc + x)
const same = p.map<int>((int x, out int) => x)
`;
			expect(compile_module(input)).toEqual([]);
		});

		test("an unbound type parameter asks for type arguments", () => {
			const input = `
struct Maker {
    var n = 0

    pub func make<V> = (self, out V?) {
        return null
    }
}

const m = Maker()
m.make()
`;
			expect(
				compile_module(input).some((e) =>
					e.message.startsWith("Cannot infer 'V' for generic method Maker.make"),
				),
			).toBe(true);
		});
	});
});
