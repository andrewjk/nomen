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
			// The Nomen port's build folder, which can hold copies of the source.
			"./compiler/build/**",
			// The same of the fast compiler, and its own tests, made into JavaScript.
			"./compiler/fast/**",
			"**/.claude/**",
		],
		// Build the single precompiled system.o once before all tests; every
		// C-backend test links it instead of recompiling System per test.
		globalSetup: ["./test/system_lib_setup.ts"],
		// One module graph per worker, not per test file: the compiler is
		// imported, JIT-compiled and its System library built once per worker
		// instead of 361 times. reset_global_state puts the compiler's kill
		// switches and process.env back before each file.
		isolate: false,
		setupFiles: ["./test/reset_global_state.ts"],
		// 8 workers by default (NOMEN_TEST_WORKERS overrides). The suite is
		// partly latency-bound (clang/ld/process spawns), so workers beyond the
		// performance cores still pay off: a cold full run took 20.7 min at 8
		// workers and 30.1 min at 4. (A small subset favoured 4 — subsets
		// miss the latency-bound files, so time the whole suite.) A generous
		// per-test timeout keeps worker contention (E-core scheduling, spawn
		// latency under load) from flaking a fully cold run.
		maxWorkers: Number(process.env.NOMEN_TEST_WORKERS) || 8,
		// 60s, not the 10s a few test files used to set inline (that was the
		// whole cold-run flake: `layout.test.ts` alone timed out 9
		// ways on a cold run, and `gui_typedef_collision` / `pidigits` too).
		// A per-test budget BELOW this global is a trap — the slowest legitimate
		// test (an ObjC/GUI build, which cannot use the precompiled system
		// object and so recompiles all of System per test, on both backends)
		// costs ~1.4s warm and ~2.7s solo-cold per test, and 4-8x that under
		// worker contention. Keep per-test overrides at or above this number.
		testTimeout: 60_000,
	},
});
