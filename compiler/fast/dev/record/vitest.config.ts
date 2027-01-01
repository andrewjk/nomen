import path from "node:path";

import { defineConfig } from "vite-plus";

// Runs the current compiler's tests without building anything, and writes each program they compile, with what it has to
// print or the errors it has, in compiler/fast/build/recorded/*.jsonl: see dev/convert_tests.mjs.

const root = path.resolve(import.meta.dirname, "../../../..");
const recorder = path.resolve(import.meta.dirname, "recorder.ts");

export default defineConfig({
	root,
	plugins: [
		{
			name: "record",
			enforce: "pre",
			transform(code: string, id: string) {
				const file = path.relative(root, id.split("?")[0]);
				const use = `import * as $recorder from ${JSON.stringify(recorder)};\n`;
				switch (file) {
					case "src/parse.ts":
						return `${use}${code.replace("export default function parse(", "export default $recorder.parsed($parse);\nfunction $parse(")}`;
					case "test/output_batch.ts":
						return `export { output_batch } from ${JSON.stringify(recorder)};`;
					case "test/build_and_check_output.ts":
						return `${use}${code.replace(/export default (async )?function \w*\(/, "export default $recorder.build_and_check_output;\nasync function $unused(")}`;
					case "test/check_output.ts":
						return `${use}${code.replace(/export default (async )?function \w*\(/, "export default $recorder.check_output;\nasync function $unused(")}`;
					case "test/compile_cached.ts":
						return `${use}${code.replace("export async function run_cached(", "export const run_cached = $recorder.run_cached;\nasync function $unused(")}`;
					case "test/run_cases.ts":
						return `${use}${code.replace("export async function run_snippet_cases(", "export const run_snippet_cases = $recorder.run_snippet_cases;\nasync function $unused(")}`;
				}
				if (file.startsWith("test/") && code.includes("node:child_process")) {
					return code.replace(
						/(["'])node:child_process\1/g,
						JSON.stringify(path.resolve(import.meta.dirname, "no_processes.ts")),
					);
				}
			},
		},
	],
	test: {
		include: ["test/**/*.test.ts"],
		exclude: ["**/node_modules/**", "./test/out/**", "**/.claude/worktrees/*/.claude/**"],
		isolate: false,
		setupFiles: [path.join(root, "test/reset_global_state.ts")],
		maxWorkers: 5,
		testTimeout: 20_000,
	},
});
