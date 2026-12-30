import fs from "node:fs";
import path from "node:path";

import { build_needs_objc, default_platform } from "../../src/build.ts";
import { postprocess_macos_for_user } from "../../src/build_common/postprocess_macos.ts";
import { build_program, parse_program } from "../../src/compile_program.ts";
import join from "../../src/join.ts";
import { get_library } from "../../src/lib.ts";
import parse from "../../src/parse.ts";
import type CompileError from "../../src/types/CompileError.ts";
import type ParseResult from "../../src/types/ParseResult.ts";
import type { ExpectedError } from "./discover_tests.ts";
import { error_location } from "./format_errors.ts";
import { shadows_system, type SystemCompile } from "./system_cache.ts";

/** One test file's compile request: everything the parse and build need. */
export interface CompileRequest {
	entry_path: string;
	lib_path: string | undefined;
	arch: string;
	audit: boolean;
	release: boolean;
	/** Code that the tests expect not to compile. */
	expected_errors?: ExpectedError[];
	/** The generated `main` + timing harness (see generate_harness). */
	harness: string;
	/**
	 * The precompiled System object to link against (nomen test's split
	 * build). Absent when the suite is too small to amortize it or the
	 * architecture is JS — the compile is then a single self-contained TU.
	 */
	system?: SystemCompile;
	/** Source-level debug info (`nomen test --debug`): the path the
	 *  generated code is written to, which generated helpers map back to. */
	debug_file?: string;
}

/** An `expect_error` that didn't get its error. */
export interface WrongError {
	test: string;
	message: string;
}

/** The generated code, or why the compile failed. */
export type CompileResult =
	| {
			ok: true;
			code: string;
			headers: string;
			companion?: string;
			split?: boolean;
			wrong_errors: WrongError[];
	  }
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
	// Split build against the precompiled System object when one was supplied
	// and this program can link it: not ObjC/GUI (which needs its own
	// companion/headers) and not shadowing a System type (both objects would
	// define the same symbols). Otherwise compile the whole program as one TU.
	const system = request.system;
	const split =
		!!system &&
		!build_needs_objc(first.root, parse_options.platform) &&
		!shadows_system(first.root, library);
	const build_options = split
		? {
				arch: request.arch as "aarch64" | "c",
				audit: request.audit,
				optimize: request.release,
				emit_mode: "user" as const,
				system_struct_names: system.struct_names ? new Set(system.struct_names) : undefined,
				system_defines_weak_runtime: system.weak_runtime_defined,
			}
		: {
				arch: request.arch as "aarch64" | "c",
				audit: request.audit,
				optimize: request.release,
				debug: request.debug_file ? { generated_file: request.debug_file } : undefined,
			};
	const { parsed, result: built } = first.errors.length
		? { parsed: first, result: undefined }
		: build_program(first, source, library, resolved, parse_options, build_options);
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
	let code = built.code;
	let headers = built.headers ?? "";
	if (split) {
		if (request.arch === "aarch64") {
			// The user TU's references to System functions (which live in the
			// precompiled object now) are rewritten to their exported aliases.
			code = postprocess_macos_for_user(code, request.audit, system.fn_names ?? []);
		} else if (request.arch === "c" && system.header) {
			// A function the user TU defines under a name system.h also declares
			// (System's unexported `rotr`, say) gets a name of its own (the C
			// twin of the aarch64 postprocess's user__ rename).
			try {
				const system_h = fs.readFileSync(system.header, "utf8");
				// The same for a `foreign func` both declare.
				for (const m of headers.matchAll(/^\/\/ Extern \w+ -> \w+\n[^\n(]*\b(\w+)\(/gm)) {
					const name = m[1];
					if (!new RegExp(`^[^\\n(]*\\b${name}\\(`, "m").test(system_h)) continue;
					const re = new RegExp(`\\b${name}\\b`, "g");
					code = code.replace(re, `user__${name}`);
					headers = headers.replace(re, `user__${name}`);
				}
				for (const m of code.matchAll(/^\/\/ Func (\w+)\n[^\n(]*\b(\w+)\(/gm)) {
					const name = m[1];
					if (m[2] !== name || !system_h.includes(`// Func ${name}\n`)) continue;
					const re = new RegExp(`\\b${name}\\b`, "g");
					code = code.replace(re, `user__${name}`);
					headers = headers.replace(re, `user__${name}`);
				}
			} catch {
				// Missing system.h: link will report it.
			}
		}
	}
	return {
		ok: true,
		code,
		headers,
		companion: built.companion,
		split,
		wrong_errors: find_wrong_errors(request.expected_errors ?? [], (bodies) =>
			parse(source + bodies, library, resolved, { ...parse_options, skip_dead_library: !!library }),
		),
	};
}

/**
 * The expected errors that aren't there. `check` checks the file, which has no errors
 * of its own, with more code at its end. All the code is tried in one go first: only
 * what that leaves unsure is checked by itself.
 */
function find_wrong_errors(
	expected: ExpectedError[],
	check: (bodies: string) => ParseResult,
): WrongError[] {
	if (!expected.length) return [];
	const body_of = (e: ExpectedError, i: number): string => {
		const code = `func _expected_error_${i} = () {\n${e.source}\n}\n`;
		return e.when ? `#if ${e.when} {\n${code}}\n` : code;
	};
	const has_error = (errors: CompileError[], e: ExpectedError): boolean =>
		errors.some((error) => error.code === e.message || error.message.includes(e.message));

	const bodies = expected.map(body_of);
	const together = check(bodies.join(""));
	// Code that doesn't parse hides the errors in the rest.
	const was_checked = together.root.checked_arch !== undefined;
	let end = together.source.indexOf(bodies[0]);
	return expected.flatMap((e, i) => {
		const start = end;
		end += bodies[i].length;
		const own = together.errors.filter((error) => error.start >= start && error.start < end);
		if (was_checked && has_error(own, e)) return [];
		const { errors } = check(bodies[i]);
		if (has_error(errors, e)) return [];
		const got = errors.length ? `got "${errors[0].message.split("\n")[0]}"` : "but it compiled";
		const code = e.source.trim().split("\n")[0];
		return [{ test: e.test, message: `'${code}': expected the error "${e.message}", ${got}` }];
	});
}
