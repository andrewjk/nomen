import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// CLOSURE.md Phase 3b: Thread/Coroutine are real library classes.
// The construction packs its arguments eagerly into a task closure and
// yields a storable value; .start() / .detach() launch
// it — from the construction expression itself OR a stored binding — and
// #destroy enforces must-start (a never-started value is a programming
// error that aborts with an explanation).

describe("Thread/Coroutine as library values (Phase 3b)", () => {
	test("chained start still works", async () => {
		const input = `import System

func work = (int n, out uint64) {
	return (n * 2) as uint64
}

pub func main = () {
	var t = Thread(work(21)).start()
	Console.write_line(t.result_uint64().to_string())
}
`;
		await build_and_check_output(input, "thread_struct_chained", "42\n", true);
	});

	test("a stored Thread can be started later", async () => {
		const input = `import System

func work = (int n, out uint64) {
	return (n + 1) as uint64
}

pub func main = () {
	var t = Thread(work(41))
	Console.write_line("made")
	var h = t.start()
	Console.write_line(h.result_uint64().to_string())
}
`;
		await build_and_check_output(input, "thread_struct_store_later", "made\n42\n", true);
	});

	test("a stored Coroutine can be started later", async () => {
		const input = `import System

func step = (out uint64) {
	Coroutine.yield()
	return 42
}

pub func main = () {
	var f = Coroutine(step())
	var h = f.start()
	Console.write_line((h.result() !! 0).to_string())
}
`;
		await build_and_check_output(input, "thread_struct_fiber_store", "42\n", true);
	});

	test("a stored daemon detaches later", async () => {
		const input = `import System

func bump = (Channel<uint64> report) {
	report.send(1)
}

var report = Channel<uint64>() // app-lifetime: the daemon reports on it

pub func main = () {
	var d = Thread(bump(report))
	d.detach()
	var uint64 up = report.receive() !! 0 // the daemon is up
	if up == 1 {
		Console.write_line("detached")
	}
}
`;
		// Phase R tranche 3: Channel is a mv struct — a daemon has no
		// join to bound a borrow, so the app-lifetime channel is a GLOBAL
		// (process lifetime is its own region proof; the same exemption the
		// detach rule takes). The construction is stored, then detached —
		// the daemon capture rule does not flow-track stored constructions.
		// Audit off, mirroring daemon.test.ts: a daemon killed or still
		// running at process exit leaks its task closure by construction —
		// the detached runner disposes it, but the audit check at main exit
		// races it.
		await build_and_check_output(input, "thread_struct_detach_store", "detached\n", true, {
			audit: false,
		});
	});

	test("destroying an unstarted Thread aborts with an explanation", async () => {
		const input = `import System

func work = (int n, out uint64) {
	return n as uint64
}

pub func main = () {
	var t = Thread(work(1))
	Console.write_line("made")
}
`;
		let failed = false;
		try {
			await build_and_check_output(input, "thread_struct_must_start", "made\n", true, {
				audit: false,
			});
		} catch (e) {
			failed = true;
			const err = e as { stderr?: string; message?: string };
			const text = (err.stderr ?? "") + (err.message ?? "");
			expect(text).toContain("was never started");
		}
		expect(failed).toBe(true);
	});

	test("starting a Thread twice aborts with an explanation", async () => {
		// The single-launch contract: .start() consumes the construction's
		// machinery and zeroes its handles. A second .start() used to write
		// the future's ref count through the zeroed handle (a null write) —
		// it must abort with the reason instead.
		const input = `import System

func work = (int n, out uint64) {
	return n as uint64
}

pub func main = () {
	var t = Thread(work(1))
	var h = t.start()
	Console.write_line("started")
	t.start()
}
`;
		let failed = false;
		try {
			await build_and_check_output(input, "thread_struct_double_start", "started\n", true, {
				audit: false,
			});
		} catch (e) {
			failed = true;
			const err = e as { stderr?: string; message?: string };
			const text = (err.stderr ?? "") + (err.message ?? "");
			expect(text).toContain("started more than once");
		}
		expect(failed).toBe(true);
	});

	test("detaching a started Thread aborts with an explanation", async () => {
		const input = `import System

func work = (int n, out uint64) {
	return n as uint64
}

pub func main = () {
	var t = Thread(work(1))
	t.start()
	Console.write_line("started")
	t.detach()
}
`;
		let failed = false;
		try {
			await build_and_check_output(input, "thread_struct_start_then_detach", "started\n", true, {
				audit: false,
			});
		} catch (e) {
			failed = true;
			const err = e as { stderr?: string; message?: string };
			const text = (err.stderr ?? "") + (err.message ?? "");
			expect(text).toContain("started more than once");
		}
		expect(failed).toBe(true);
	});

	test("starting a Coroutine twice aborts with an explanation", async () => {
		const input = `import System

func work = (int n, out uint64) {
	return n as uint64
}

pub func main = () {
	var f = Coroutine(work(1))
	var h = f.start()
	Console.write_line("started")
	f.start()
}
`;
		let failed = false;
		try {
			await build_and_check_output(input, "fiber_struct_double_start", "started\n", true, {
				audit: false,
			});
		} catch (e) {
			failed = true;
			const err = e as { stderr?: string; message?: string };
			const text = (err.stderr ?? "") + (err.message ?? "");
			expect(text).toContain("started more than once");
		}
		expect(failed).toBe(true);
	});

	test("a stored Thread starts inside a nursery and is joined", async () => {
		const input = `import System

func work = (Channel<uint64> ch) {
	ch.send(7)
}

pub func main = () {
	var ch = Channel<uint64>()
	async {
		var t = Thread(work(ch))
		var h = t.start()
	}
	var uint64 v = ch.receive() !! 0
	Console.write_line(v.to_string())
}
`;
		await build_and_check_output(input, "thread_struct_nursery_store", "7\n", true);
	});
});
