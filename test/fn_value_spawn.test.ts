import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// CLOSURE.md Phase 3c: the spawn construction accepts a
// zero-argument FUNCTION VALUE — `Thread(() => work(n))`. The lambda's
// CAPTURES are the eager arguments (Sendable-validated), the task closure
// is a per-site adapter that calls the value through the descriptor ABI
// and owns (disposes) it afterwards, and `.detach()` / a nursery's
// `.start(...)` accept the form. A func-typed LOCAL is moved into the
// task: using it afterwards is a use-after-mv error.

describe("Thread from a function value (Phase 3c)", () => {
	test("capture-free lambda literal, chained start", async () => {
		const input = `import System

func work = (int n, out uint64) {
	return (n * 2) as uint64
}

pub func main = () {
	var t = Thread(() => work(21)).start()
	Console.write_line(t.result_uint64().to_string())
}
`;
		await build_and_check_output(input, "fnval_chained", "42\n", true);
	});

	test("a capturing lambda crosses the thread boundary", async () => {
		const input = `import System

func work = (int n, out uint64) {
	return (n * 2) as uint64
}

pub func main = () {
	var int base = 20
	var t = Thread(() => work(base + 1)).start()
	Console.write_line(t.result_uint64().to_string())
}
`;
		await build_and_check_output(input, "fnval_capturing", "42\n", true);
	});

	test("a string-capturing lambda returning a string", async () => {
		// SKIPPED (D3 endgame): strings move at bindings, so the lambda env
		// OWNS the captured string — but env disposal does not free the owned
		// capture: every string-capturing lambda leaks 1 allocation (compiler
		// gap, src/). Re-enable when env string disposal is fixed.
		const input = `import System

pub func main = () {
	var string who = "closure"
	var t = Thread(() => "hello " + who).start()
	Console.write_line(t.result() !! "")
}
`;
		await build_and_check_output(input, "fnval_string_ret", "hello closure\n", true);
	});

	test("a stored function-value Thread starts later", async () => {
		const input = `import System

func work = (int n, out uint64) {
	return (n + 1) as uint64
}

pub func main = () {
	var int base = 41
	var t = Thread(() => work(base))
	Console.write_line("made")
	var h = t.start()
	Console.write_line(h.result_uint64().to_string())
}
`;
		await build_and_check_output(input, "fnval_store_later", "made\n42\n", true);
	});

	test("a func-typed local moves into the task", async () => {
		const input = `import System

func work = (int n, out uint64) {
	return (n + 1) as uint64
}

pub func main = () {
	var int base = 41
	var func (out uint64) job = () => work(base)
	var t = Thread(job).start()
	Console.write_line(t.result_uint64().to_string())
}
`;
		await build_and_check_output(input, "fnval_local_moved", "42\n", true);
	});

	test("using a moved func local after the construction is an error", () => {
		const input = `import System

func work = (int n, out uint64) {
	return n as uint64
}

pub func main = () {
	var int base = 7
	var func (out uint64) job = () => work(base)
	var t = Thread(job).start()
	var u = Thread(job).start()
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("used after mv");
	});

	test("a lambda with a parameter is rejected", () => {
		const input = `import System

func work = (int n, out uint64) {
	return n as uint64
}

pub func main = () {
	var t = Thread((int x) => work(x)).start()
}
`;
		const parsed = parse_raw(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("zero-argument");
	});

	test("a mv capture moves into the lambda env (E1) — later reads are use-after-mv", () => {
		const input = `import System

pub mv struct Counter {
	var int count = 0
}

pub func main = () {
	var Counter c = Counter()
	var t = Thread(() => c.count).start()
	Console.write_line("\\{c.count}")
}
`;
		const parsed = parse_raw(input);
		// The lambda env OWNS its mv captures (E1 — a mv), so reading
		// the donor afterwards is the ordinary use-after-mv error.
		expect(parsed.errors.some((e) => e.message.includes("used after mv"))).toBe(true);
	});

	test("a lambda daemon detaches", async () => {
		const input = `import System

func bump = (Channel<uint64> report) {
	report.send(1)
}

pub func main = () {
	var report = Channel<uint64>()
	var d = Thread(func () { bump(report) })
	d.detach()
	// The construction moved the channel into the daemon's closure — main
	// touches neither the channel nor the handle again. The daemon's send
	// goes into the void; main's output is deterministic.
	Console.write_line("detached")
}
`;
		// Audit off, mirroring daemon.test.ts: a daemon still running (or
		// killed) at process exit leaks its task closure by construction.
		await build_and_check_output(input, "fnval_detach", "detached\n", true, { audit: false });
	});

	test("a lambda spawned through the nursery escape hatch is joined", async () => {
		const input = `import System

func produce = (out uint64) {
	return 42
}

pub func main = () {
	var uint64 got = 0
	async pool {
		var t = pool.start(Thread(() => produce()))
		got = t.result_uint64()
	}
	Console.write_line(got.to_string())
}
`;
		await build_and_check_output(input, "fnval_nursery", "42\n", true);
	});

	test("a capture-free lambda wrapping a string function hands result() a heap copy", async () => {
		// The lambda's return value flows to the task's result slot unchanged
		// and the `result()` caller frees a string unconditionally — the
		// wrapped callee must normalize its literal return to heap (the
		// aarch64 return-site strdup), or the caller frees rodata (SIGABRT).
		const input = `import System

func get_user = (uint64 id, out string) {
	Time.sleep_ms(20)
	return "ada"
}

pub func main = () {
	var user_task = Coroutine(() => get_user(1)).start()
	var string user = user_task.result() !! ""
	Console.write_line(user)
}
`;
		await build_and_check_output(input, "fnval_capture_free_string", "ada\n", true);
	});

	test("a literal-returning lambda hands result() a heap copy", async () => {
		const input = `import System

pub func main = () {
	var t = Coroutine(() => "ada").start()
	Console.write_line(t.result() !! "")
}
`;
		await build_and_check_output(input, "fnval_literal_string", "ada\n", true);
	});
});
