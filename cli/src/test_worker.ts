// A `nomen test` compile worker: parses, checks and builds the test files the
// main thread sends it, one at a time, and posts back the generated code
// (see test_compile.ts). Each worker loads its own copy of the compiler and
// the System library, so several files compile at once.
import { parentPort } from "node:worker_threads";

import { compile_test_file, type CompileRequest, type CompileResult } from "./test_compile.ts";

parentPort?.on("message", (message: { id: number; request: CompileRequest }) => {
	let result: CompileResult;
	try {
		result = compile_test_file(message.request);
	} catch (err) {
		// A compiler exception fails this file only, as it does in-process.
		const e = err as Error;
		result = { ok: false, phase: "build", crashed: e?.stack ?? String(err) };
	}
	parentPort!.postMessage({ id: message.id, result });
});
