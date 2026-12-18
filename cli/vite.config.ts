import { defineConfig } from "vite-plus";

export default defineConfig({
	pack: {
		// index: the `nomen` command (src/entry.ts turns on the compile cache,
		// then loads src/index.ts). test_worker: `nomen test`'s compile
		// worker threads (src/test.ts).
		entry: { index: "src/entry.ts", test_worker: "src/test_worker.ts" },
		dts: false,
	},
});
