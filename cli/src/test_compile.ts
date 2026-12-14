import path from "node:path";

import { default_platform } from "../../src/build.ts";
import { build_program, parse_program } from "../../src/compile_program.ts";
import join from "../../src/join.ts";
import { get_library } from "../../src/lib.ts";
import { error_location } from "./format_errors.ts";

/** One test file's compile request: everything the parse and build need. */
export interface CompileRequest {
	entry_path: string;
	lib_path: string | undefined;
	arch: string;
	audit: boolean;
	release: boolean;
	/** The generated `main` + timing harness (see generate_harness). */
	harness: string;
}

/** The generated code, or why the compile failed. */
export type CompileResult =
	| { ok: true; code: string; headers: string; companion?: string }
	| { ok: false; phase: "parse" | "build"; crashed: string };

/**
 * Parse, check and build one `*.test.nm` file with its harness — the
 * CPU-bound half of a test run. It is a pure function of its request, so
 * `nomen test` can run it on a worker thread (test_worker.ts) and compile
 * several files at once; the link and run stay on the main thread.
 */
export function compile_test_file(request: CompileRequest): CompileResult {
	const resolved = path.resolve(request.entry_path);
	const input = join(resolved, request.lib_path);
	const library = request.lib_path ? get_library(request.lib_path) : undefined;
	// `harness` carries `import System`, so `parse` will resolve the library
	// types (Tester, Buffer, Time, Math) and append them. The user source is
	// already concatenated into `input` via `join`, which strips its `import`
	// lines — `harness` re-supplies it so library resolution still triggers.
	// The harness is the test file's own code: re-open the entry's file
	// marker before it. Otherwise it is attributed to whatever file the joiner
	// emitted last (a `src/` module file, whose namespace cannot see the test
	// file's unmarked-namespace functions), and every call to a test function
	// fails with "Namespace  is not imported".
	const source = input + "\n// file://" + resolved + "\n" + request.harness;
	// Dead System library bodies are skipped (src/compile_program.ts).
	const parse_options = { arch: request.arch, platform: default_platform() };
	const first = parse_program(source, library, resolved, parse_options);
	const { parsed, result: built } = first.errors.length
		? { parsed: first, result: undefined }
		: build_program(first, source, library, resolved, parse_options, {
				arch: request.arch as "aarch64" | "c",
				audit: request.audit,
				optimize: request.release,
			});
	if (parsed.errors.length || !built) {
		return {
			ok: false,
			phase: "parse",
			crashed: parsed.errors
				.map((e) => `${e.message} (${error_location(parsed.source, e)})`)
				.join("\n"),
		};
	}
	if (built.errors && built.errors.length) {
		return {
			ok: false,
			phase: "build",
			crashed: built.errors
				.map((e) => `${e.message} (${error_location(parsed.source, e)})`)
				.join("\n"),
		};
	}
	return {
		ok: true,
		code: built.code,
		headers: built.headers ?? "",
		companion: built.companion,
	};
}
