import { exec, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { C_SEMANTICS_FLAGS_STR } from "../src/c_flags";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";
import { postprocess_macos } from "./postprocess";

const batch = output_batch("concurrency_regressions");

describe("spawned function named like a C library function", () => {
	// The aarch64 companion renames `log` / `sqrt` (names libc defines) to
	// `_nomen_log` for its C declaration, but the assembly defines the plain
	// symbol: the trampoline's call failed to link.
	batch.test(
		"Thread and Coroutine of functions named log and sqrt",
		`import System

func log = (string line) {
	Console.write_line(line)
}

func sqrt = (int n, out int) {
	return n * n
}

pub func main = () {
	async {
		Thread(log("in block")).start()
	}
	async {
		var t = Coroutine(sqrt(6)).start()
		Console.write_line((t.result() !! 0).to_string())
	}
}
`,
		"libc_named_spawn",
		"in block\n36\n",
		// The shared program renames each test's functions, so `log` would
		// no longer be `log` there.
		{ raw: true, alone: true },
	);
});

describe("zero_arg_spawn", () => {
	// `Thread(fn())` / `Coroutine(fn())` where the wrapped function takes no
	// arguments. The aarch64 ctor helper's C signature used to emit a leading
	// comma from the nursery-capture params (`ctor(, unsigned long long …)`)
	// and clang rejected the companion — only when the construction sat inside
	// an `async { }` block (the capture path). Outside any nursery the plain
	// `()` signature was already valid.

	describe("zero-argument deferred-call constructions", () => {
		batch.test(
			"zero-arg Thread and Coroutine inside a nursery (both backends)",
			`import System

func tick = (out uint64) {
	return 7
}

func greet = (out string) {
	return "hi"
}

pub func main = () {
	async {
		var t = Thread(tick()).start()
		var u = Coroutine(greet()).start()
		Console.write_line(t.result_uint64().to_string())
		Console.write_line(u.result() !! "")
	}
}
`,
			"zeroarg_nursery",
			"7\nhi\n",
			{ raw: true },
		);

		batch.test(
			"zero-arg constructions outside a nursery (regression)",
			`import System

func tick = (out uint64) {
	return 7
}

pub func main = () {
	async {
		var t = Coroutine(tick()).start()
		Console.write_line(t.result_uint64().to_string())
	}
}
`,
			"zeroarg_plain",
			"7\n",
			{ raw: true },
		);

		batch.test(
			"zero-arg capture-free closure inside a nursery (both backends)",
			`import System

func greet = (out string) {
	return "hi"
}

pub func main = () {
	async {
		var u = Coroutine(() => greet()).start()
		Console.write_line(u.result() !! "")
	}
}
`,
			"zeroarg_closure",
			"hi\n",
			{ raw: true },
		);
	});
});

describe("race_string_result", () => {
	// Unconsumed string results used to leak in race-mode (and default)
	// nurseries: the join released each future without freeing the fat string
	// the trampoline had stored in the result slot — and the aarch64 task
	// temporaries run their #destroy BEFORE the join, when the cell is still
	// zero, so their free arm never fired either. A future now records fat
	// string slots at construction (slot_fat) and the LAST release frees an
	// unconsumed result; result() zeroes the cell on mv-out and Task's
	// #destroy zeroes after its own free, so the buffer is freed exactly once
	// no matter which path gets to it first. Both backends, audit on.

	describe("string-returning tasks free their unconsumed results", () => {
		batch.test(
			"a race's loser and unbound spawns",
			`import System

func shout = (string key, out string) {
	Time.sleep_ms(30)
	return key + "!"
}

pub func main = () {
	const won = async {
		let Task.race(Thread(shout("a")).start(), Thread(shout("b")).start())
	} !! ""
	async {
		Thread(shout("c")).start()
	}
	if won == "a!" || won == "b!" {
		Console.write_line("joined")
	}
}
`,
			"race_string_unconsumed",
			"joined\n",
			{ raw: true },
		);

		batch.test(
			"consumed, bound-unconsumed, closure-form, and escaped-handle shapes stay balanced",
			`import System

func shout = (string key, out string) {
	Time.sleep_ms(30)
	return key + "!"
}

func num = (uint64 n, out uint64) {
	Time.sleep_ms(10)
	return n * 2
}

pub func main = () {
	async {
		var w = Thread(shout("d")).start()
		var u = Thread(num(20)).start()
		Console.write_line(w.result() !! "")
		Console.write_line(u.result_uint64().to_string())
	}
	async {
		var z = Thread(shout("e")).start()
	}
	async {
		Coroutine(() => shout("f")).start()
		var g = Coroutine(() => shout("g")).start()
		Console.write_line(g.result() !! "")
	}
	async {
		var esc = Thread(num(50)).start()
		async {
			Thread(shout("h")).start()
		}
		Console.write_line(esc.result_uint64().to_string())
	}
	Console.write_line("end")
}
`,
			"race_string_matrix",
			"d!\n40\ng!\n100\nend\n",
			{ raw: true },
		);
	});
});

describe("deadlock", () => {
	const execPromise = util.promisify(exec);

	// The runtime deadlock detector (Go's "all goroutines are asleep" model,
	// docs/ASYNC.md "Deadlock detection"): neither regression shape here is
	// statically catchable, so the detector is the only net. Both used to hang
	// silently; now they must abort with exit code 2 and a wait-graph dump on
	// stderr. Each runtime test loops over the C and aarch64 backends.

	const ARCHITECTURES = ["c", "aarch64"] as const;

	/**
	 * Build, compile, and run a program expected to trip the deadlock detector.
	 * A silent hang (the pre-detector behavior) is killed by spawnSync's
	 * timeout: status is null and stderr is empty, which fails the assertions
	 * below with the captured stderr shown.
	 */
	async function expect_deadlock_abort(
		name: string,
		input: string,
		arch: "c" | "aarch64",
		stderr_fragments: string[],
	): Promise<void> {
		const parsed = parse_raw(input, { arch });
		expect(parsed.errors).toEqual([]);
		const options = { arch, audit: false };
		const result = build(parsed.root, options);
		const folder = path.resolve(".", "test", "out", arch, name);
		fs.mkdirSync(folder, { recursive: true });
		const code_ext = arch === "aarch64" ? ".s" : process.platform === "darwin" ? ".m" : ".c";
		const codefile = path.join(folder, `main${code_ext}`);
		fs.writeFileSync(codefile, postprocess_macos(result.code, false, arch));
		if (result.headers) fs.writeFileSync(path.join(folder, "main.h"), result.headers);
		const comp_ext = process.platform === "darwin" ? ".m" : ".c";
		let link_inputs = codefile;
		if (result.companion) {
			const companionfile = path.join(folder, `main_companion${comp_ext}`);
			fs.writeFileSync(companionfile, result.companion);
			link_inputs += ` ${companionfile}`;
		}
		const outfile = path.join(folder, "main.out");
		await execPromise(`clang${C_SEMANTICS_FLAGS_STR} -o ${outfile} ${link_inputs}`, {
			maxBuffer: 10 * 1024 * 1024,
		});
		const run = spawnSync(outfile, { cwd: folder, encoding: "utf-8", timeout: 30000 });
		expect(run.status).toBe(2);
		expect(run.stderr).toContain("fatal error: all tasks are asleep - deadlock!");
		for (const fragment of stderr_fragments) {
			expect(run.stderr).toContain(fragment);
		}
	}

	describe("deadlock detection", () => {
		test("join-before-communicate: a task parked on the post-join send aborts the join", async () => {
			const input = `
import System

func waiter = (Channel<uint64> ack) {
	var uint64 v = ack.receive() !! 0   // parks: nobody sends before the join
}

pub func main = () {
	var ack = Channel<uint64>()
	async {
		Coroutine(waiter(ack)).start()
	}
	ack.send(1)   // unreachable: the join above can never complete
	Console.write_line("done")
}
`;
			for (const arch of ARCHITECTURES) {
				await expect_deadlock_abort(`deadlock_join_before_send_${arch}`, input, arch, [
					"parked on channel receive",
				]);
			}
		});

		test("intra-block cycle: mutex held across a park, its only releaser parked too", async () => {
			const input = `
import System

func a_side = (Mutex m, Channel<uint64> ch, Channel<uint64> locked) {
	m.lock()
	locked.send(1)                     // b_side may go now: m is held
	var uint64 v = ch.receive() !! 0   // parks holding m
	m.unlock()
}

func b_side = (Mutex m, Channel<uint64> ch, Channel<uint64> locked) {
	var uint64 go = locked.receive() !! 0   // waits until a_side holds m
	m.lock()      // parks on m — held by a_side, which parks on ch
	ch.send(1)    // the only send, never reached
	m.unlock()
}

pub func main = () {
	var Mutex m = Mutex()
	var ch = Channel<uint64>()
	var locked = Channel<uint64>()
	async {
		Coroutine(a_side(m, ch, locked)).start()
		Coroutine(b_side(m, ch, locked)).start()
	}
	Console.write_line("done")
}
`;
			for (const arch of ARCHITECTURES) {
				await expect_deadlock_abort(`deadlock_mutex_channel_cycle_${arch}`, input, arch, [
					"parked on channel receive",
					"parked on mutex",
					"held by task",
				]);
			}
		});

		test("no false positive: a busy Thread task is the waker, the graph is not stuck", async () => {
			// Main commits to the fiber's result while the fiber is parked on a
			// channel and a Thread task is mid-sleep before the send. The pool
			// is NOT idle (the sender's worker is busy), so the detector must
			// stay quiet and the send must rescue the join.
			const input = `
import System

func late_sender = (Channel<uint64> ch) {
	Time.sleep_ms(100)
	ch.send(42)
}

func waiter = (Channel<uint64> ch, out uint64) {
	return ch.receive() !! 0
}

pub func main = () {
	var ch = Channel<uint64>()
	async {
		Thread(late_sender(ch)).start()
		var f = Coroutine(waiter(ch)).start()
		var uint64 v = f.result() !! 0
		if v == 42 {
			Console.write_line("rescued")
		}
	}
}
`;
			for (const arch of ARCHITECTURES) {
				const parsed = parse_raw(input, { arch });
				expect(parsed.errors).toEqual([]);
				const options = { arch, audit: true };
				const result = build(parsed.root, options);
				await check_output(`deadlock_thread_waker_${arch}`, result, "rescued\n", options);
			}
		});
	});
});

describe("async_loop_string_accumulate", () => {
	// Regression: a string accumulator assigned inside a loop inside an
	// `async { }` block. The nursery body is a hard scoped_declarations
	// boundary, so the OUTER `s` was invisible to the loop's register
	// promotion — and the shared force-heap scan did not descend into async
	// blocks — so the literal initializer stayed a borrowed rodata pointer and
	// `s` promoted as an 8-byte scalar: only its ptr half round-tripped, the
	// len half never updated, and the function returned "" (leaking every
	// concat result). Both backends now agree with the plain-loop shapes.
	batch.test(
		"string accumulation in a loop inside async",
		`import System

func in_async = (out string) {
	var string s = ""
	async {
		var int i = 0
		while i < 3 {
			s = s + "y"
			i += 1
		}
	}
	return s
}

pub func main = () {
	var string r = in_async()
	Console.write_line(r)
	Console.write_line("done")
}
`,
		"async_loop_string_accumulate",
		"yyy\ndone\n",
		{ raw: true, timeout: 60000 },
	);

	// A read-only outer string (never reassigned, so never force-heap) read
	// several times in a loop inside async: the same mis-promotion — the fat
	// pair's ptr half cached in a scalar register, the len half read from an
	// unrelated register. Correct only when the loop promotion's declare-type
	// lookup rejects `string` outright.
	batch.test(
		"read-only outer string read repeatedly in a loop inside async",
		`import System

func probe = (out string) {
	var string s = "abcd"
	var string t = ""
	async {
		var int i = 0
		while i < 3 {
			t = s + s + s
			i += 1
		}
	}
	return t
}

pub func main = () {
	var string r = probe()
	Console.write_line(r)
	Console.write_line("done")
}
`,
		"async_loop_readonly_string",
		"abcdabcdabcd\ndone\n",
		{ raw: true, timeout: 60000 },
	);

	batch.test(
		"string accumulation in a nested loop (control)",
		`import System

func in_nested = (out string) {
	var string s = ""
	var int i = 0
	while i < 3 {
		var int j = 0
		while j < 2 {
			s = s + "y"
			j += 1
		}
		i += 1
	}
	return s
}

pub func main = () {
	var string r = in_nested()
	Console.write_line(r)
	Console.write_line("done")
}
`,
		"nested_loop_string_accumulate",
		"yyyyyy\ndone\n",
		{ raw: true, timeout: 60000 },
	);
});

describe("kill_kick", () => {
	// A fiber parked on a channel whose producer is cancelled by the nursery
	// timeout: nothing wakes the receiver (cancel only wakes the producer's own
	// waiters), so the nursery join hangs forever. The kill-trampoline's
	// cooperative stand-in: at the timed-out join, every fiber whose task was
	// cancelled and that is parked on a primitive waitq gets scheduled, so it
	// resumes THROUGH the primitive's own locks, unlinks itself, observes the
	// cancellation, and exits.

	describe("cancelled parked fibers are kicked at a timed-out join", () => {
		batch.test(
			"receiver parked on a channel outlives its cancelled producer",
			`import System

func never_sends = (Channel<uint64> ch) {
	// A well-behaved task polls cancellation; the sleep slices keep the
	// flag observable. (A task that ignores cancellation — one long
	// unobservable sleep, a tight loop — hangs the join by design; that is
	// the documented kill-trampoline gap, not a soundness hole.)
	while !Task.current_cancelled() {
		Time.sleep_ms(50)
	}
}

func receiver = (Channel<uint64> ch) {
	var uint64 v = ch.receive() !! 0 // parks here; returns the zero value once cancelled
	Console.write_line("receiver done")
}

pub func main = () {
	var ch = Channel<uint64>()
	async(timeout = 300) {
		Thread(never_sends(ch)).start()
		Thread(receiver(ch)).start()
	}
	Console.write_line("survived")
}
`,
			"kill_kick_channel",
			"receiver done\nsurvived\n",
			{ raw: true, audit: false },
		);
	});
});
