import os from "node:os";

import { defineConfig } from "vite-plus";

export default defineConfig({
	test: {
		// `.claude/` holds the agent worktrees (full repo copies): without this,
		// a run from the main checkout collects every worktree's tests too.
		exclude: [
			"**/node_modules/**",
			"**/dist/**",
			"./temp/**",
			"./tests/**",
			"./test/out/**",
			"**/.claude/**",
		],
		// Build the single precompiled system.o once before all tests; every
		// C-backend test links it instead of recompiling System per test.
		globalSetup: ["./test/system_lib_setup.ts"],
		// At most 4 workers (NOMEN_TEST_WORKERS overrides). Most output tests
		// now share one program per file (test/output_batch.ts), so a worker
		// does real compile work rather than waiting on spawn latency. On an
		// 8-core Apple Silicon machine (4 performance + 4 efficiency cores,
		// 16 GB) a cold subset ran in 186 s at 4 workers, 193 s at 5 and 215 s
		// at 7: the extra workers land on efficiency cores and push the
		// machine into swap, so every test runs about twice as slowly.
		maxWorkers:
			Number(process.env.NOMEN_TEST_WORKERS) || Math.min(4, Math.max(1, os.cpus().length - 1)),
		// 60s, not the 10s a few test files used to set inline (that was the
		// whole cold-run flake: `layout_container.test.ts` alone timed out 9
		// ways on a cold run, and `gui_typedef_collision` / `pidigits` too).
		// A per-test budget BELOW this global is a trap — the slowest legitimate
		// test (an ObjC/GUI build, which cannot use the precompiled system
		// object and so recompiles all of System per test, on both backends)
		// costs ~1.4s warm and ~2.7s solo-cold per test, and 4-8x that under
		// worker contention. Keep per-test overrides at or above this number.
		testTimeout: 60_000,
	},
});
