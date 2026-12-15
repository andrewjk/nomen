import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("fn_value_spawn");

// CLOSURE.md Phase 3c: the spawn construction accepts a
// zero-argument FUNCTION VALUE — `Thread(() => work(n))`. The lambda's
// CAPTURES are the eager arguments (Sendable-validated), the task closure
// is a per-site adapter that calls the value through the descriptor ABI
// and owns (disposes) it afterwards, and `.detach()` / a nursery's
// `.start(...)` accept the form. A func-typed LOCAL is moved into the
// task: using it afterwards is a use-after-mv error.

describe("Thread from a function value (Phase 3c)", () => {
	batch.test(
		"capture-free lambda literal, chained start",
		`import System

func work = (int n, out uint64) {
	return (n * 2) as uint64
}

pub func main = () {
	async {
		var t = Thread(() => work(21)).start()
		Console.write_line(t.result_uint64().to_string())
	}
}
`,
		"fnval_chained",
		"42\n",
		{ raw: true },
	);

	batch.test(
		"a capturing lambda crosses the thread boundary",
		`import System

func work = (int n, out uint64) {
	return (n * 2) as uint64
}

pub func main = () {
	async {
		var int base = 20
		var t = Thread(() => work(base + 1)).start()
		Console.write_line(t.result_uint64().to_string())
	}
}
`,
		"fnval_capturing",
		"42\n",
		{ raw: true },
	);

	// SKIPPED (D3 endgame): strings move at bindings, so the lambda env
	// OWNS the captured string — but env disposal does not free the owned
	// capture: every string-capturing lambda leaks 1 allocation (compiler
	// gap, src/). Re-enable when env string disposal is fixed.
	batch.test(
		"a string-capturing lambda returning a string",
		`import System

pub func main = () {
	async {
		var string who = "closure"
		var t = Thread(() => "hello " + who).start()
		Console.write_line(t.result() !! "")
	}
}
`,
		"fnval_string_ret",
		"hello closure\n",
		{ raw: true },
	);

	batch.test(
		"a stored function-value Thread starts later",
		`import System

func work = (int n, out uint64) {
	return (n + 1) as uint64
}

pub func main = () {
	async {
		var int base = 41
		var t = Thread(() => work(base))
		Console.write_line("made")
		var h = t.start()
		Console.write_line(h.result_uint64().to_string())
	}
}
`,
		"fnval_store_later",
		"made\n42\n",
		{ raw: true },
	);

	batch.test(
		"a func-typed local moves into the task",
		`import System

func work = (int n, out uint64) {
	return (n + 1) as uint64
}

pub func main = () {
	async {
		var int base = 41
		var func (out uint64) job = () => work(base)
		var t = Thread(job).start()
		Console.write_line(t.result_uint64().to_string())
	}
}
`,
		"fnval_local_moved",
		"42\n",
		{ raw: true },
	);

	test("using a moved func local after the construction is an error", () => {
		const input = `import System

func work = (int n, out uint64) {
	return n as uint64
}

pub func main = () {
	async {
		var int base = 7
		var func (out uint64) job = () => work(base)
		var t = Thread(job).start()
		var u = Thread(job).start()
	}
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

	// Audit off, mirroring daemon.test.ts: a daemon still running (or
	// killed) at process exit leaks its task closure by construction.
	batch.test(
		"a lambda daemon detaches",
		`import System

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
`,
		"fnval_detach",
		"detached\n",
		{ raw: true, audit: false },
	);

	batch.test(
		"a lambda spawned through the nursery escape hatch is joined",
		`import System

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
`,
		"fnval_nursery",
		"42\n",
		{ raw: true },
	);

	// The lambda's return value flows to the task's result slot unchanged
	// and the `result()` caller frees a string unconditionally — the
	// wrapped callee must normalize its literal return to heap (the
	// aarch64 return-site strdup), or the caller frees rodata (SIGABRT).
	batch.test(
		"a capture-free lambda wrapping a string function hands result() a heap copy",
		`import System

func get_user = (uint64 id, out string) {
	Time.sleep_ms(20)
	return "ada"
}

pub func main = () {
	async {
		var user_task = Coroutine(() => get_user(1)).start()
		var string user = user_task.result() !! ""
		Console.write_line(user)
	}
}
`,
		"fnval_capture_free_string",
		"ada\n",
		{ raw: true },
	);

	batch.test(
		"a literal-returning lambda hands result() a heap copy",
		`import System

pub func main = () {
	async {
		var t = Coroutine(() => "ada").start()
		Console.write_line(t.result() !! "")
	}
}
`,
		"fnval_literal_string",
		"ada\n",
		{ raw: true },
	);
});
