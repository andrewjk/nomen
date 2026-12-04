import { defineConfig } from "vite-plus";

export default defineConfig({
	pack: {
		// test_worker: `nomen test`'s compile worker threads (src/test.ts).
		entry: ["src/index.ts", "src/test_worker.ts"],
		dts: false,
	},
});
