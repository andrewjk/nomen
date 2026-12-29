// SPEC.md examples: concurrency and the standard library.

import { describe, expect, test } from "vite-plus/test";

import { compile_module } from "./_helpers.ts";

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

func peek = (List<Task<uint64>> outer, mv Task<uint64> t) {
	Console.write_line("\\{outer.length} \\{t.result() !! 0}")
}

func hand_on = (ref List<Task<uint64>> outer, mv Task<uint64> t) {
	var x = mv t
	stash(ref outer, mv x)
}

func peek_on = (List<Task<uint64>> outer, mv Task<uint64> t) {
	peek(outer, mv t)
}

func clear_it = (ref List<Task<uint64>> outer, mv Task<uint64> t) {
	outer.clear()
}

pub func main = () {
	var outer = List<Task<uint64>>()
	var total = 0
	async {
		var t = Thread(compute(1)).start()
		stash(ref outer, mv t)
		var u = Thread(compute(2)).start()
		wait_on(ref total, mv u)
		peek(outer, Thread(compute(3)).start())
		hand_on(ref outer, Thread(compute(4)).start())
		peek_on(outer, Thread(compute(5)).start())
		clear_it(ref outer, Thread(compute(6)).start())
	}
}
`;
			const found = messages(input).filter((m) => m.includes("outlives the 'async' block"));
			// The signature decides: `clear_it` doesn't store the task but
			// could. `peek` and `peek_on` take the list without `ref`.
			expect(found).toEqual(
				["stash", "hand_on", "clear_it"].map(
					(name) =>
						`'outer' outlives the 'async' block this task belongs to — the block waits for its tasks; keep the task in a value declared inside the block (if '${name}' only reads 'outer', declare it without 'ref')`,
				),
			);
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
				"'later' outlives the 'async' block this task belongs to — the block waits for its tasks; keep the task in a value declared inside the block (if 'keep' only reads 'outer', declare it without 'ref')",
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

	describe("spec: trait bounds", () => {
		test("a type argument must conform, and a body keeps to its bounds", () => {
			const input = `
func describe<T: Stringable> = (T value, out string) {
    return "<" + value.to_string() + ">"
}

struct Point {
    var int x
}

const five = describe(5)
const p = describe(Point(1))

func before<T: Equatable> = (T a, T b, out bool) {
    return a < b
}
`;
			expect(compile_module(input).map((e) => e.message)).toEqual([
				"Type argument 'Point' does not conform to bound 'Stringable' for type parameter 'T' of describe",
				"No operator < defined for type T ('T' is only known to be Equatable)",
			]);
		});
	});
});
