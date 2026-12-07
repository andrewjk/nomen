import { describe, expect, test } from "vite-plus/test";

import { run_test_file } from "../cli/src/test.ts";
import build_and_check_output from "./build_and_check_output";

// A coroutine that parks while holding a Mutex can resume on another worker
// and unlock it there. The lock is an atomic word with wait lists (not a
// pthread mutex, whose unlock must come from the locking thread), so the
// holder's worker doesn't matter. `inside` counts the tasks between lock and
// unlock: anything but 1 there means two tasks held the lock at once.

// The counters are file-scope: a `ref Atomic<int>` argument to a spawned
// task crashes on aarch64 (FOLLOWUP.md, "ref Atomic argument to a spawn").
const WORKER = `var inside = Atomic<int>()
var bad = Atomic<int>()
var done = Atomic<int>()

func worker = (Mutex m, int rounds) {
	for i of 0..rounds {
		m.lock()
		if inside.fetch_add(1) != 0 {
			bad.fetch_add(1)
		}
		Time.sleep_ms(1)
		inside.fetch_add(-1)
		m.unlock()
		done.fetch_add(1)
	}
}
`;

describe("coroutine Mutex", () => {
	test("a lock held across a park unlocks on whichever worker resumes", async () => {
		const input = `import System

${WORKER}
pub func main = () {
	var m = Mutex()
	async {
		for c of 0..8 {
			Coroutine(worker(m, 25)).start()
		}
	}
	Console.write_line("done \\{done.load()}, overlaps \\{bad.load()}")
}
`;
		await build_and_check_output(input, "coroutine_mutex_park", "done 200, overlaps 0\n", true);
	});

	test("coroutines and threads contend for the same lock", async () => {
		const input = `import System

${WORKER}
pub func main = () {
	var m = Mutex()
	async {
		for c of 0..6 {
			Coroutine(worker(m, 20)).start()
		}
		for t of 0..3 {
			Thread(worker(m, 20)).start()
		}
	}
	Console.write_line("done \\{done.load()}, overlaps \\{bad.load()}")
}
`;
		await build_and_check_output(input, "coroutine_mutex_mixed", "done 180, overlaps 0\n", true);
	});

	test("release builds hold the lock across parks too", async () => {
		// The fixture is the same contention; release builds inline the
		// runtime, which is where a thread-local read cached across a park
		// used to crash (test/fixtures/mutex_park.test.nm).
		for (const arch of ["aarch64", "c"] as const) {
			for (const release of [false, true]) {
				const result = await run_test_file(
					"test/fixtures/mutex_park.test.nm",
					"core",
					arch,
					false,
					undefined,
					release,
				);
				expect(result.crashed).toBeUndefined();
				expect(result.fails).toEqual([]);
				expect(result.ok).toBe(true);
			}
		}
	}, 120_000);
});
