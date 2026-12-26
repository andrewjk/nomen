import { exec } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import { expect } from "vite-plus/test";

import { C_SEMANTICS_FLAGS_STR } from "../src/c_flags";
import type BuildResult from "../src/types/BuildResult";
import { postprocess_macos, postprocess_macos_for_user } from "./postprocess";
import { rerun_all, toolchain_id } from "./program_cache";
import { sanitize_flags, sanitized_object, sanitizer, sanitizer_env } from "./sanitize";
import { system_paths } from "./system_lib";

const execPromise = util.promisify(exec);

// Apple ObjC runtime symbols only ever appear in raw `#arch: c`/`aarch64_use_c`
// blocks (the codegen never synthesises them). Their presence is the same signal
// build_c/build_root_node uses to gate Foundation/Cocoa imports, so reuse it to
// decide whether to link the (expensive) Apple frameworks at all.
export const OBJC_RE = /\bobjc_msgSend\b|\bobjc_getClass\b|\bsel_registerName\b/;

// A source that is the same for every test is compiled once, into an object
// named by its content hash, and shared by the whole suite. Parallel-safe
// (atomic temp-then-rename).
async function ensure_shared_obj(source: string, name: string, flags = ""): Promise<string> {
	const hash = crypto
		.createHash("sha256")
		.update(fs.readFileSync(source))
		.update(flags)
		.digest("hex");
	const out_dir = path.resolve(".", "test", "out");
	fs.mkdirSync(out_dir, { recursive: true });
	const obj = path.join(out_dir, `${name}_${hash.substring(0, 16)}.o`);
	if (!fs.existsSync(obj)) {
		const tmp = `${obj}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
		await execPromise(`clang${flags} -c ${source} -o ${tmp}`);
		fs.renameSync(tmp, obj);
	}
	return obj;
}

export async function ensure_audit_obj(): Promise<string | null> {
	const audit_runtime = path.join(".", "src", "audit_runtime.c");
	const flags = sanitizer() === "address" ? " -DNOMEN_AUDIT_ASAN" : "";
	return fs.existsSync(audit_runtime)
		? ensure_shared_obj(audit_runtime, "audit_runtime", flags)
		: null;
}

/** Keeps a GUI test's windows out of the Dock and unfocused. */
const GUI_QUIET = path.join(import.meta.dirname, "gui_quiet.m");

export default async function check_output(
	name: string,
	built: BuildResult,
	expected_output: string,
	options: {
		arch?: "c" | "aarch64" | "js";
		audit?: boolean;
		provideStdin?: string;
		/** Command-line arguments passed to the program under test (argv[1..]).
		 *  Part of the output cache key. */
		args?: string[];
		/** Link the precompiled system object (C-backend split). The caller
		 *  builds a user-only TU (emit_mode "user"); System code comes from the
		 *  one object built once in the globalSetup. */
		system_lib?: boolean;
		/** The linked system object is the GUI variant (Controls): link the
		 *  ObjC frameworks even when the user TU itself names no ObjC. */
		system_gui?: boolean;
		/** Function names exported by the aarch64 system object — the user TU's
		 *  references to them are rewritten to the Mach-O `_name` aliases. */
		system_fn_names?: string[];
		/** Canonicalize stdout before it is written to the cached output.txt
		 *  (the cache-hit replay asserts against the canonicalized text too).
		 *  The fresh-run assertion still checks RAW stdout — this only keeps
		 *  the TRACKED cache artifact (test/out/**\/output.txt) stable across
		 *  runs whose output embeds nondeterministic values (timing fields).
		 *  Contract: the canonicalization must not break the caller's own
		 *  expected prefix. */
		normalize_output?: (stdout: string) => string;
	} = { audit: true },
) {
	const arch = options.arch ?? "c";
	const audit = options.audit ?? true;
	const system_lib = !!options.system_lib;
	// A sanitizer run (test/sanitize.ts) covers the C backend only, and leaves
	// the output cache and the tracked output.txt alone.
	const san = sanitizer();
	if (san && arch !== "c") return;

	// The JS backend emits a self-contained CommonJS script: no compilation,
	// no system object, no audit runtime (the GC owns every value). Run it
	// with Node and compare stdout, writing the same output.txt artifact the
	// native backends cache.
	if (arch === "js") {
		const folder = path.resolve(".", "test", "out", "js", name);
		if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
		const codefile = path.join(folder, "main.mjs");
		const cachefile = path.join(folder, ".cache");
		const outputfile = path.join(folder, "output.txt");
		// Same output cache as the native backends: an unchanged program on a
		// warm run replays the recorded stdout instead of spawning Node.
		const js_key = compute_cache_key(built.code, { arch, audit: false });
		if (
			!rerun_all() &&
			fs.existsSync(cachefile) &&
			cache_key_matches(cachefile, js_key) &&
			fs.existsSync(outputfile)
		) {
			const cached_stdout = fs.readFileSync(outputfile, "utf-8");
			expect(cached_stdout.substring(0, expected_output.length)).toBe(expected_output);
			return;
		}
		fs.writeFileSync(codefile, built.code);

		const rundir = path.join(folder, `run-${process.pid}-${crypto.randomBytes(6).toString("hex")}`);
		fs.mkdirSync(rundir, { recursive: true });
		fs.copyFileSync(codefile, path.join(rundir, "main.mjs"));
		if (options.provideStdin !== undefined) {
			fs.writeFileSync(path.join(rundir, "input.txt"), options.provideStdin);
		}

		let stdout: string;
		let stderr = "";
		try {
			const arg_suffix = (options.args ?? []).map((a) => ` "${a}"`).join("");
			const run_cmd =
				options.provideStdin !== undefined
					? `node main.mjs${arg_suffix} < input.txt`
					: `node main.mjs${arg_suffix}`;
			const run = await execPromise(run_cmd, {
				cwd: rundir,
				maxBuffer: 10 * 1024 * 1024,
				// A backend bug can turn a program into an infinite loop; fail
				// the test instead of hanging the suite.
				timeout: 60_000,
			});
			stdout = run.stdout;
			stderr = run.stderr;
		} finally {
			fs.rmSync(rundir, { recursive: true, force: true });
		}

		if (stderr && stderr.includes("error:")) {
			expect(stderr).toBeFalsy();
		}
		expect(stdout.substring(0, expected_output.length)).toBe(expected_output);
		fs.writeFileSync(outputfile, stdout);
		fs.writeFileSync(cachefile, js_key);
		return;
	}
	// The precompiled system object must be the variant built with the SAME
	// audit mode as this user TU: the mode decides whether the generated code
	// calls the audit runtime's wrappers or libc directly, and the two halves
	// allocate and free each other's blocks (the System library allocates the
	// strings the program frees, and vice versa). Mixing them silently
	// corrupted the audit counter — a wrapped allocation freed through libc
	// read as a leak, a libc allocation freed through the wrapper as a
	// reclaimed block — and made an invalid free look like ordinary teardown.
	const system = system_paths(arch, audit, system_lib && !!options.system_gui);
	const folder = path.resolve(".", "test", "out", arch, name);
	if (!fs.existsSync(folder)) {
		fs.mkdirSync(folder, { recursive: true });
	}

	const codefile_ext = arch === "aarch64" ? ".s" : process.platform === "darwin" ? ".m" : ".c";
	const codefile = path.join(folder, `main${codefile_ext}`);
	const outfile = path.join(folder, "main.out");
	const outputfile = path.join(folder, "output.txt");
	const cachefile = path.join(folder, ".cache");
	const comp_ext = process.platform === "darwin" ? ".m" : ".c";
	const companionfile = path.join(folder, `main_companion${comp_ext}`);

	let code: string;
	if (arch === "aarch64" && system_lib) {
		// Rewrite the user TU's references to System functions to the exported
		// `_name` aliases (Mach-O), plus libc/main/audit handling.
		code = postprocess_macos_for_user(built.code, audit, options.system_fn_names ?? []);
	} else {
		code = postprocess_macos(built.code, audit, arch);
	}
	let headers = built.headers;
	if (arch === "c" && system_lib && fs.existsSync(system.h)) {
		// The C twin of postprocess_macos_for_user's clash rename: a function the
		// user TU defines under a name system.h also declares (System's
		// unexported `rotr`) gets a name of its own in the user TU.
		const system_h = fs.readFileSync(system.h, "utf8");
		// Only a definition emitted under the bare name: when the checker saw
		// both, it already gave the user's copy a label of its own.
		for (const m of built.code.matchAll(/^\/\/ Func (\w+)\n[^\n(]*\b(\w+)\(/gm)) {
			const name = m[1];
			if (m[2] !== name || !system_h.includes(`// Func ${name}\n`)) continue;
			const re = new RegExp(`\\b${name}\\b`, "g");
			code = code.replace(re, `user__${name}`);
			if (headers) headers = headers.replace(re, `user__${name}`);
		}
	}

	const has_companion = !!built.companion;
	if (has_companion) {
		fs.writeFileSync(companionfile, built.companion!);
	}

	const headerfile = path.join(folder, "main.h");
	if (headers) {
		fs.writeFileSync(headerfile, headers);
	}

	// When linking the precompiled system object, the user TU's main.h does
	// `#include "system.h"` (C only) — stage the prebuilt system header + fold
	// the system object's hash into the output cache key so a system.o rebuild
	// invalidates cached stdout.
	let system_hash = "";
	if (system_lib) {
		const hash_file = system.hash;
		if (arch === "c" && fs.existsSync(system.h)) {
			fs.copyFileSync(system.h, path.join(folder, "system.h"));
		}
		system_hash = fs.existsSync(hash_file) ? fs.readFileSync(hash_file, "utf8") : "";
	}

	const uses_objc =
		(system_lib && !!options.system_gui) ||
		OBJC_RE.test(code) ||
		OBJC_RE.test(built.headers || "") ||
		(!!built.companion && OBJC_RE.test(built.companion));
	const gui_quiet =
		process.platform === "darwin" && uses_objc
			? await ensure_shared_obj(GUI_QUIET, "gui_quiet")
			: null;

	// The generated-C flags (-fwrapv) decide what the binary computes, so a
	// flag change must not replay stdout cached from the old flags.
	const cache_key = compute_cache_key(
		code +
			system_hash +
			(built.companion ?? "") +
			C_SEMANTICS_FLAGS_STR +
			(gui_quiet ? fs.readFileSync(GUI_QUIET, "utf8") : ""),
		{
			...options,
			arch,
		},
	);

	// The System library's `Tester.audit_count` body calls `nomen_audit_count`
	// unconditionally (it is the harness's per-test leak poll), so the runtime
	// must be linked whenever a system object is — the test's own audit flag
	// only decides whether the generated code routes allocations THROUGH it.
	const audit_obj = system_lib || audit ? await ensure_audit_obj() : null;
	const framework_flags =
		process.platform === "darwin" && uses_objc
			? " -framework CoreGraphics -framework Foundation -framework AppKit -lobjc"
			: "";
	// aarch64 system builds also link the system companion object (the C
	// bodies of library `aarch64_use_c` functions); it carries no runtime.
	const system_companion =
		system_lib && arch === "aarch64" && fs.existsSync(system.companion) ? system.companion : null;
	const system_obj = system_lib && fs.existsSync(system.obj) ? sanitized_object(system) : null;

	const cached_key = fs.existsSync(cachefile) ? fs.readFileSync(cachefile, "utf-8") : null;

	// Full acceptance check for a captured stdout. Runs the assertions the
	// caller expects; throws (vitest) on the first failure.
	const assert_output = (got: string, run_stderr: string): void => {
		if (run_stderr && run_stderr.includes("error:")) {
			expect(run_stderr).toBeFalsy();
		}
		if (audit && got && got.includes("LEAK:")) {
			expect(got).not.toContain("LEAK:");
		}
		// A free that matched no live audit allocation (foreign pointer,
		// double free, realloc of a stale pointer). The audit runtime reports
		// these instead of passing them to libc free — which aborted inside
		// the allocator with no context — so the run fails here instead.
		if (audit && got && got.includes("AUDIT-STALE-FREE:")) {
			expect(got).not.toContain("AUDIT-STALE-FREE:");
		}
		expect(got.substring(0, expected_output.length)).toBe(expected_output);
	};

	// Cache entries must only ever hold output that passed assert_output.
	// Writing them before validation let a bad run (e.g. a concurrent suite
	// run clobbering this test's data files) poison the cache permanently.
	const write_atomic = (file: string, data: string): void => {
		const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
		fs.writeFileSync(tmp, data);
		fs.renameSync(tmp, file);
	};
	const purge_cache = (): void => {
		fs.rmSync(outputfile, { force: true });
		fs.rmSync(cachefile, { force: true });
	};

	if (!san && !rerun_all() && cache_key === cached_key && fs.existsSync(outputfile)) {
		const cached_stdout = fs.readFileSync(outputfile, "utf-8");
		try {
			assert_output(cached_stdout, "");
			return;
		} catch {
			// The cached output fails its own assertion — it was written by a
			// bad run before validation existed. Purge and execute for real
			// so the test recovers instead of replaying the poison forever.
			purge_cache();
		}
	}

	fs.writeFileSync(codefile, code);
	// Link as the CLI does (cli/src/index.ts): dead-stripped on macOS.
	const strip_flags = process.platform === "darwin" ? " -Wl,-dead_strip" : "";
	let compileCmd: string;
	if (arch === "aarch64") {
		const main_obj = path.join(folder, "main.o");
		const comp_obj = path.join(folder, "main_companion.o");
		const steps: string[] = [];
		steps.push(`clang -c -x assembler ${codefile} -o ${main_obj}`);
		let link_inputs = main_obj;
		if (has_companion) {
			steps.push(`clang${C_SEMANTICS_FLAGS_STR} -c ${companionfile} -o ${comp_obj}`);
			link_inputs += ` ${comp_obj}`;
		}
		if (system_obj) link_inputs += ` ${system_obj}`;
		if (system_companion) link_inputs += ` ${system_companion}`;
		if (audit_obj) link_inputs += ` ${audit_obj}`;
		if (gui_quiet) link_inputs += ` ${gui_quiet}`;
		steps.push(`clang${strip_flags} ${link_inputs} -o ${outfile}${framework_flags}`);
		compileCmd = steps.join(" && ");
	} else {
		let link_inputs = codefile;
		if (has_companion) link_inputs += ` ${companionfile}`;
		if (system_obj) link_inputs += ` ${system_obj}`;
		if (system_companion) link_inputs += ` ${system_companion}`;
		if (audit_obj) link_inputs += ` ${audit_obj}`;
		if (gui_quiet) link_inputs += ` ${gui_quiet}`;
		compileCmd = `clang${C_SEMANTICS_FLAGS_STR}${sanitize_flags()}${strip_flags} -o ${outfile} ${link_inputs}${framework_flags}`;
	}
	const compile_result = await execPromise(compileCmd, { maxBuffer: 10 * 1024 * 1024 });

	// Execute the binary in a private scratch directory. Programs under test
	// create files/directories with relative paths, so a shared CWD let two
	// concurrent suite runs (e.g. watch mode + a CLI run) clobber each other's
	// data files and observe each other's deletes — producing flaky outputs
	// that then got cached. A fresh scratch dir per run makes the overlap
	// impossible while the code (and thus the cache key) stays deterministic.
	const rundir = path.join(folder, `run-${process.pid}-${crypto.randomBytes(6).toString("hex")}`);
	fs.mkdirSync(rundir, { recursive: true });
	// Stage the caller's data files (bench inputs etc.) into the scratch dir:
	// programs under test read them via relative paths from their CWD, and
	// without this the run would not see files staged into `folder` (e.g.
	// build_and_check_bench_with_files' knucleotide input). The walk is
	// recursive: staged inputs may live in subdirectories (e.g.
	// `bench/sample.json`, which the program opens relative to its CWD).
	// The reserved names are only ever written at the folder's top level, so
	// the skip list applies at depth 0 only.
	const stage_entry = (abs: string, rel: string, depth: number): void => {
		const name = path.basename(rel);
		// Scratch dirs are never inputs — and a leaked one (see the finally
		// cleanup below) may itself contain nested scratch dirs, so reject them
		// at EVERY depth. Staging them caused recursive run-dir-in-run-dir
		// explosion (tens of GB).
		if (name.startsWith("run-")) return;
		if (depth === 0) {
			if (
				name.startsWith("main") ||
				name === "output.txt" ||
				name === ".cache" ||
				name === ".build.json" ||
				name === "system.h" ||
				name.endsWith(".build.json")
			) {
				return;
			}
		}
		if (fs.statSync(abs).isDirectory()) {
			for (const child of fs.readdirSync(abs)) {
				stage_entry(path.join(abs, child), path.join(rel, child), depth + 1);
			}
			return;
		}
		fs.mkdirSync(path.dirname(path.join(rundir, rel)), { recursive: true });
		fs.copyFileSync(abs, path.join(rundir, rel));
	};
	for (const entry of fs.readdirSync(folder)) {
		stage_entry(path.join(folder, entry), entry, 0);
	}
	let stdout = "";
	let stderr = "";
	let failed = false;
	try {
		// `ulimit -c 0`: an aborted test binary (the must-start / double-start
		// destructor aborts) must not dump a multi-GB core into the scratch dir.
		let run_cmd = `ulimit -c 0 && "${outfile}"`;
		const arg_suffix = (options.args ?? []).map((a) => ` "${a}"`).join("");
		run_cmd += arg_suffix;
		if (options.provideStdin !== undefined) {
			const inputfile = path.join(rundir, "input.txt");
			fs.writeFileSync(inputfile, options.provideStdin);
			run_cmd = `ulimit -c 0 && "${outfile}" < "${inputfile}"`;
		}
		const run_result = await execPromise(run_cmd, {
			cwd: rundir,
			maxBuffer: 10 * 1024 * 1024,
			env: { ...process.env, ...sanitizer_env(name) },
		});
		stdout = run_result.stdout;
		stderr = (compile_result.stderr || "") + (run_result.stderr || "");
	} catch (error) {
		failed = true;
		// Keep only a bounded diagnostic log — the scratch dir itself is
		// removed below. It may hold data files, cores, or output from the
		// test program; none of that belongs in the tree. Opt-in: some tests
		// EXPECT an abort (the must-start checks catch the throw), and their
		// expected failures must not litter tracked directories.
		const err = error as { stdout?: string; stderr?: string; message?: string };
		if (process.env.NOMEN_TEST_DUMP_FAILURES === "1") {
			const log = [
				`--- stdout ---\n${(err.stdout ?? stdout ?? "").slice(0, 200_000)}`,
				`--- stderr ---\n${(err.stderr ?? stderr ?? "").slice(0, 200_000)}`,
				`--- message ---\n${err.message ?? ""}`,
			].join("\n");
			try {
				fs.writeFileSync(path.join(folder, "failure.log"), log);
			} catch {}
		}
		throw error;
	} finally {
		// Always remove the scratch dir: a failed run keeps a bounded
		// `failure.log` above instead. Leaking it both grew the tree without
		// bound and let the NEXT run stage it (recursive run-dir explosion).
		fs.rmSync(rundir, { recursive: true, force: true });
		// clang's debug information, which only a sanitizer run asks for.
		if (san) fs.rmSync(`${outfile}.dSYM`, { recursive: true, force: true });
		failed;
	}

	try {
		assert_output(stdout, stderr);
	} catch (error) {
		// Never leave a failing output behind as a cache entry: purge so the
		// next run executes for real instead of replaying this one.
		if (!san) purge_cache();
		throw error;
	}
	if (!san) {
		write_atomic(outputfile, options.normalize_output ? options.normalize_output(stdout) : stdout);
		write_atomic(cachefile, cache_key);
	}

	// Keep the per-test footprint to the warm-run cache (output.txt + .cache):
	// the compiled artifacts are throwaway — a warm hit returns before they
	// would be needed, and a cache miss rewrites them. (Set
	// NOMEN_TEST_KEEP_BUILDS=1 to keep the .s/.o/.out files for inspection.)
	if (process.env.NOMEN_TEST_KEEP_BUILDS !== "1") {
		for (const artifact of [codefile, outfile, companionfile, headerfile]) {
			try {
				fs.rmSync(artifact, { force: true });
			} catch {}
		}
		try {
			fs.rmSync(path.join(folder, "system.h"), { force: true });
		} catch {}
		// The companion object is compiled next to its source.
		try {
			const comp_obj = companionfile.replace(/\.[cm]$/, ".o");
			fs.rmSync(comp_obj, { force: true });
		} catch {}
	}
}

/** Whether a cache file's recorded key equals `key` (tolerates a missing file). */
function cache_key_matches(file: string, key: string): boolean {
	try {
		return fs.readFileSync(file, "utf8") === key;
	} catch {
		return false;
	}
}

function compute_cache_key(
	code: string,
	options: { arch?: string; audit?: boolean; provideStdin?: string; args?: string[] },
): string {
	const parts = [code, toolchain_id()];
	if (options.arch) {
		parts.push(`arch:${options.arch}`);
	}
	if (options.args !== undefined) {
		parts.push(`args:${options.args.join(" ")}`);
	}
	if (options.audit) {
		const audit_runtime = path.join(".", "src", "audit_runtime.c");
		if (fs.existsSync(audit_runtime)) {
			parts.push(fs.readFileSync(audit_runtime, "utf-8"));
		}
	}
	if (options.provideStdin !== undefined) {
		parts.push(`stdin:${options.provideStdin}`);
	}
	const hash = crypto.createHash("sha256");
	for (const part of parts) {
		hash.update(part);
	}
	return hash.digest("hex").substring(0, 16);
}
