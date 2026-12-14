import os from "node:os";

import { defineConfig } from "vite-plus";

export default defineConfig({
	staged: {
		"*": "vp check --fix",
	},
	lint: {
		options: {
			typeAware: true,
			typeCheck: true,
		},
		// Generated backend artifacts (the JS backend's `main.mjs` output
		// lives here too) are test data, not source. The site embeds the
		// System library as a generated data module.
		ignorePatterns: [
			"test/out/**",
			"site/src/lib/core-library.generated.ts",
			// tree-sitter generate output
			"tree-sitter/src/**",
		],
	},
	fmt: {
		printWidth: 100,
		sortImports: true,
		useTabs: true,
		ignorePatterns: [
			"test/out/**",
			"site/src/lib/core-library.generated.ts",
			// tree-sitter generate output
			"tree-sitter/src/**",
		],
		overrides: [
			{
				files: ["*.json", "*.jsonc"],
				options: {
					trailingComma: "none",
				},
			},
		],
	},
	test: {
		exclude: ["**/node_modules/**", "**/dist/**", "./temp/**", "./tests/**", "./test/out/**"],
		// Build the single precompiled system.o once before all tests; every
		// C-backend test links it instead of recompiling System per test.
		globalSetup: ["./test/system_lib_setup.ts"],
		// At most 4 workers (NOMEN_TEST_WORKERS overrides). On an 8-core
		// Apple Silicon machine (4 performance + 4 efficiency cores, 16 GB)
		// the default of 7 ran a cold subset slower than 4 (215 s vs 186 s):
		// the extra workers land on efficiency cores and push the machine
		// into swap, so every test runs about twice as slowly.
		maxWorkers:
			Number(process.env.NOMEN_TEST_WORKERS) || Math.min(4, Math.max(1, os.cpus().length - 1)),
	},
});
