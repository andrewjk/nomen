import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";

import { default_platform } from "../../src/build.ts";
import { C_SEMANTICS_FLAGS } from "../../src/c_flags.ts";
import join from "../../src/join.ts";
import { get_library } from "../../src/lib.ts";
import { strip_jsonc_comments } from "../../src/packages.ts";
import { find_bundled, find_bundled_audit_runtime } from "./init.ts";
import { apple_link_flags } from "./link_flags.ts";
import { build_dir_for } from "./paths.ts";
import { cached_system_object, ensure_system_object, type SystemCompile } from "./system_cache.ts";
import { compile_test_file, type CompileRequest, type CompileResult } from "./test_compile.ts";

const RECORD_PREFIX = "\\nomen|";

// Promise-returning `execFile`: `nomen test` builds and runs each `*.test.nm`
// file in its own build folder and its own process, so the (latency-bound)
// clang/link/run subprocesses overlap across files instead of serializing.
// A rejected error carries the same `.stdout` / `.stderr` / `.signal` /
// `.code` fields the previous synchronous `execFileSync` catch sites read.
const execFile_async = promisify(execFile);

// A discovered test function: `pub func <name> = (ref Tester t)`.
export interface TestFunction {
	name: string;
}

// A discovered benchmark: `pub func <name> = (ref Tester t)` whose body calls
// `t.bench(label, fn)` (or `t.bench_n(...)`). `fn` is the function the harness
// must time.
export interface BenchFunction {
	name: string;
	// The function reference passed to `t.bench`/`t.bench_n`, e.g. `add_once`.
	target: string;
	// The label string passed to `t.bench`.
	label: string;
	// Explicit sample count from `bench_n`, or undefined for the default.
	samples?: number;
}

export interface TestFileResult {
	file: string;
	ok: boolean;
	tests: TestRecord[];
	fails: FailRecord[];
	benches: BenchRecord[];
	other: string[];
	// "LEAK: N allocation(s)" lines the audits runtime printed at exit. Empty
	// unless the file was run with --audit; a non-empty list fails the file.
	leaks: string[];
	// Per-test leak attribution (from the harness's `\nomen|leaks` records):
	// the tests whose allocation balance grew while they ran. Collected in
	// every run; only --audit fails the file on them.
	leaking_tests: LeakRecord[];
	// The linked harness binary, when built with debug info (`--debug`): a
	// failing file names it so it can be opened in lldb.
	binary?: string;
	// Set when the compiled binary crashed before finishing (e.g. a segfault
	// in a test). We still surface whatever records it managed to emit.
	crashed?: string;
	/**
	 * The pipeline stage that produced `crashed`, so the report can name it
	 * accurately — a binary that BUILT fine and then segfaulted before
	 * emitting any record is not a build failure (see report_file).
	 */
	phase?: "parse" | "build" | "setup" | "link" | "run";
	ms: number;
}

interface TestRecord {
	name: string;
	passed: number;
	failed: number;
	ns: number;
}

interface FailRecord {
	test: string;
	message: string;
}

interface BenchRecord {
	label: string;
	n: number;
	min: number;
	median: number;
	max: number;
	mean: number;
	stddev: number;
}

// A `\nomen|leaks|<test>|<n>` record: the test's allocation balance grew by
// `n` between the harness's counter snapshot and the test's end.
interface LeakRecord {
	test: string;
	count: number;
}

/** Recursively collect `*.test.nm` files under `root`, skipping build output. */
export function collect_test_files(root: string): string[] {
	const out: string[] = [];
	const walk = (dir: string) => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				// Hidden dirs (`.git`, `.nomen/` dependency checkouts, editor
				// worktrees) hold no tests of ours, and `.git` alone can be a
				// large walk.
				if (entry.name === "build" || entry.name === "node_modules" || entry.name.startsWith(".")) {
					continue;
				}
				walk(full);
			} else if (entry.name.endsWith(".test.nm")) {
				out.push(full);
			}
		}
	};
	walk(root);
	return out;
}

/** Pull `pub func <name> = (ref Tester t)` declarations out of source text. */
export function extract_test_functions(source: string): TestFunction[] {
	const tests: TestFunction[] = [];
	// `pub func NAME = (ref Tester t)`  — Tester may be passed by value too,
	// but `ref` is required for mutation, so accept either.
	const re = /pub\s+func\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\(\s*(?:ref\s+)?Tester\s+t\s*\)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(source))) {
		tests.push({ name: m[1] });
	}
	return tests;
}

/**
 * Find benchmark functions: test functions whose body calls `t.bench(...)` or
 * `t.bench_n(...)`. Returns the target function (the thing to time) and label.
 */
export function extract_bench_functions(source: string): BenchFunction[] {
	const benches: BenchFunction[] = [];
	const testRe = /pub\s+func\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\(\s*(?:ref\s+)?Tester\s+t\s*\)/g;
	let m: RegExpExecArray | null;
	while ((m = testRe.exec(source))) {
		const name = m[1];
		const bodyStart = testRe.lastIndex;
		// Find the matching closing brace by counting depth.
		let depth = 0;
		let i = bodyStart;
		let inStr: string | null = null;
		let escaped = false;
		for (; i < source.length; i++) {
			const ch = source[i];
			if (inStr) {
				if (escaped) escaped = false;
				else if (ch === "\\") escaped = true;
				else if (ch === inStr) inStr = null;
				continue;
			}
			if (ch === '"' || ch === "'") inStr = ch;
			else if (ch === "{") depth++;
			else if (ch === "}") {
				depth--;
				if (depth === 0) break;
			}
		}
		const body = source.slice(bodyStart, i);
		// `t.bench("label", fn)` or `t.bench_n("label", fn, 123)`
		const benchRe =
			/\bt\.bench(?:_n)?\s*\(\s*"([^"]*)"\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:,\s*(\d+)\s*)?\)/;
		const bm = body.match(benchRe);
		if (bm) {
			benches.push({
				name,
				label: bm[1],
				target: bm[2],
				samples: bm[3] ? parseInt(bm[3], 10) : undefined,
			});
		}
	}
	return benches;
}

function escape_nm_string(s: string): string {
	return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Build the `main` + per-benchmark timing harness for one test file. */
export function generate_harness(tests: TestFunction[], benches: BenchFunction[]): string {
	// A function that is also a benchmark must not run twice — exclude bench
	// functions from the plain test list (they're driven by the bench loop).
	const benchNames = new Set(benches.map((b) => b.name));
	tests = tests.filter((t) => !benchNames.has(t.name));

	const templatePath = path.join(
		path.dirname(fileURLToPath(import.meta.url)),
		"..",
		"src",
		"bench_loop.nm",
	);
	const template = fs.readFileSync(templatePath, "utf8");

	const benchLoops = benches
		.map((b) => {
			// Clamp the sample count: insertion-sorting the results is O(n²),
			// so an absurd `bench_n` would dominate the suite. 4096 keeps the
			// sort bounded while leaving plenty of samples for stable stats.
			const raw = b.samples && b.samples > 0 ? b.samples : 1000;
			const n = Math.min(raw, 4096);
			return template
				.replace(/__NAME__/g, b.name)
				.replace(/__TARGET__/g, b.target)
				.replace(/__N__/g, String(n));
		})
		.join("\n");

	let main = "\nimport System\nimport System::Test\n";
	// Per-test leak attribution: the harness snapshots the audit counter
	// (Tester.audit_count — the audit runtime is linked into every test
	// build, see run_test_file) before every test and diffs it after. A
	// positive delta emits a `\nomen|leaks|<test>|<n>` record, which the CLI
	// reports as a leaking test instead of leaving the file's exit-time
	// total unattributed.
	main += "\npub func main = () {\n";
	// Unbuffered stdout: a binary that crashes mid-suite still leaves every
	// record it printed (the CLI reads them from the run's .out file), and a
	// crash is diagnosed with the tests that PASSED before it instead of
	// "(crashed before records)".
	main += `\tConsole.unbuffered()\n`;
	main += "\tvar Tester t = Tester()\n";
	main += "\tvar int64 audit_mark = 0\n";
	main += "\tvar int64 audit_leaked = 0\n";
	for (const test of tests) {
		main += `\taudit_mark = Tester.audit_count()\n`;
		main += `\tt.begin_test("${escape_nm_string(test.name)}")\n`;
		main += `\t${test.name}(ref t)\n`;
		main += `\taudit_leaked = Tester.audit_count() - audit_mark\n`;
		main += `\tif audit_leaked > 0 {\n`;
		main += `\t\tConsole.write_line("\\\\nomen|leaks|" + "${escape_nm_string(test.name)}" + "|\\{audit_leaked}")\n`;
		main += `\t}\n`;
		main += `\tt.end_test()\n`;
	}
	for (const bench of benches) {
		// Bench functions run after every test, so reset the per-test failure
		// flag (otherwise a prior test's failure would make `t.bench` a no-op)
		// and any leftover `bench_pending` from an earlier bench.
		main += `\tt.has_failed = false\n`;
		main += `\tt.bench_pending = false\n`;
		main += `\t${bench.name}(ref t)\n`;
		main += `\tif t.bench_pending {\n`;
		main += `\t\tbench_loop_${bench.name}(ref t)\n`;
		main += `\t}\n`;
	}
	main += "}\n";
	return benchLoops + main;
}

interface RunRecord {
	tests: TestRecord[];
	fails: FailRecord[];
	benches: BenchRecord[];
	leaks: LeakRecord[];
	other: string[];
}

/** Parse the machine-readable records out of a test binary's stdout. */
export function parse_records(stdout: string): RunRecord {
	const tests: TestRecord[] = [];
	const fails: FailRecord[] = [];
	const benches: BenchRecord[] = [];
	const leaks: LeakRecord[] = [];
	const other: string[] = [];
	for (const line of stdout.split("\n")) {
		if (!line.startsWith(RECORD_PREFIX)) {
			if (line.length) other.push(line);
			continue;
		}
		const parts = line.slice(RECORD_PREFIX.length).split("|");
		const kind = parts[0];
		if (kind === "start") {
			// no-op; the `done` record carries the result
		} else if (kind === "done") {
			tests.push({
				name: parts[1],
				passed: parseInt(parts[2] || "0", 10),
				failed: parseInt(parts[3] || "0", 10),
				ns: parseInt(parts[4] || "0", 10),
			});
		} else if (kind === "fail") {
			fails.push({ test: parts[1], message: parts.slice(2).join("|") });
		} else if (kind === "leaks") {
			leaks.push({ test: parts[1], count: parseInt(parts[2] || "0", 10) });
		} else if (kind === "bench") {
			benches.push({
				label: parts[1],
				n: parseInt(parts[2] || "0", 10),
				min: parseInt(parts[3] || "0", 10),
				median: parseInt(parts[4] || "0", 10),
				max: parseInt(parts[5] || "0", 10),
				mean: parseFloat(parts[6] || "0"),
				stddev: parseFloat(parts[7] || "0"),
			});
		}
	}
	return { tests, fails, benches, leaks, other };
}

/**
 * Pull the exit-time audit lines out of stdout: "LEAK: N allocation(s)" (a
 * nonzero malloc/free balance) and "AUDIT-STALE-FREE: N pointer(s) freed that
 * were not live audit allocations" (a free that matched no live block — a
 * foreign pointer or a double free; the runtime no longer passes those to
 * libc free, so this is the only record they leave). Both fail the file.
 */
export function extract_leaks(stdout: string): string[] {
	return stdout
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l.startsWith("LEAK:") || l.startsWith("AUDIT-STALE-FREE:"));
}

/**
 * Compile one `*.test.nm` file (with the generated harness) and run it,
 * returning its parsed records and any crash info.
 */
export async function run_test_file(
	entry_path: string,
	lib_path: string | undefined,
	arch: string,
	audit = false,
	audit_runtime?: string,
	release = false,
	cwd?: string,
	compile?: (request: CompileRequest) => Promise<PooledResult>,
	system?: SystemCompile,
	debug = false,
): Promise<TestFileResult> {
	let start = performance.now();
	const source_text = fs.readFileSync(entry_path, "utf8");
	const tests = extract_test_functions(source_text);
	const benches = extract_bench_functions(source_text);
	const harness = generate_harness(tests, benches);

	const result: TestFileResult = {
		file: entry_path,
		ok: true,
		tests: [],
		fails: [],
		benches: [],
		leaks: [],
		leaking_tests: [],
		other: [],
		ms: 0,
	};

	const resolved = path.resolve(entry_path);
	const buildDir = build_dir_for(resolved, true);
	const platform = default_platform();
	// Match the run/build command's emission: ObjC-bearing sources (GUI code
	// pulled in through the library graph) must land in a `.m` TU on Apple
	// platforms — the ObjC framework headers are Objective-C, and including
	// them from a plain `.c` TU fails with `@class NSString` syntax errors.
	const ext = arch === "aarch64" ? ".s" : platform === "macos" || platform === "ios" ? ".m" : ".c";
	const codefile = path.join(buildDir, path.basename(entry_path, ".nm") + ext);
	const compiled: PooledResult = await (compile ?? compile_in_process)({
		entry_path,
		lib_path,
		arch,
		audit,
		release,
		harness,
		system,
		debug_file: debug ? codefile : undefined,
	});
	// A pooled compile may wait for a free worker: time the file from when
	// its compile began, not from when it joined the queue.
	if (compiled.started !== undefined) start = compiled.started;
	if (!compiled.ok) {
		result.ok = false;
		result.phase = compiled.phase;
		result.crashed = compiled.crashed;
		result.ms = performance.now() - start;
		return result;
	}
	const buildResult = compiled;

	if (!fs.existsSync(buildDir)) fs.mkdirSync(buildDir, { recursive: true });
	// The audit runtime is linked into EVERY test build: the generated
	// harness polls nomen_audit_count() around every test for per-test leak
	// attribution, and under --audit the generated main additionally calls
	// nomen_audit_check() at exit, printing "LEAK: N allocation(s)" when the
	// balance is nonzero.
	// Runtime discovery: explicit flag wins; else walk up from the test file
	// (a nomen checkout's src/audit_runtime.c); else the runtime bundled with
	// the CLI (live repo copy in the dev tree, shipped copy when published)
	// so it works outside the nomen checkout with no flag.
	const runtime_src = audit_runtime
		? path.resolve(audit_runtime)
		: (find_audit_runtime(path.dirname(resolved)) ?? find_bundled_audit_runtime());
	if (!runtime_src || !fs.existsSync(runtime_src)) {
		result.ok = false;
		result.phase = "setup";
		result.crashed = "audit_runtime.c was not found. Pass --audit-runtime <path>.";
		result.ms = performance.now() - start;
		return result;
	}
	// Per-file audit object: two concurrent workers compiling to the SHARED
	// `audit_runtime.o` raced — a link could read the object mid-rewrite
	// (concurrent `clang -c` open the output with O_TRUNC) and fail, or link
	// a stale slab. The runtime is tiny; recompiling per file costs ~0.1s.
	const audit_obj = path.join(buildDir, path.basename(entry_path, ".nm") + "_audit.o");
	await execFile_async("clang", ["-c", runtime_src, "-o", audit_obj]);
	const outfile = path.join(buildDir, path.basename(entry_path, ".nm"));
	// The C backend's generated source does `#include "main.h"`, so the
	// header lands next to the code. (aarch64 inlines everything into the
	// .s file and ignores it.) Per-file header name: every test file shares
	// one build folder, and two concurrent C builds writing the SAME
	// `main.h` raced — a compile could read another file's header between
	// the write and the clang read and fail (or mis-declare) spuriously.
	const header_name = path.basename(entry_path, ".nm") + ".main.h";
	fs.writeFileSync(path.join(buildDir, header_name), buildResult.headers ?? "");
	// The split build's user TU includes "system.h" (the precompiled System
	// typedefs/prototypes). Stage it beside the user header atomically: all
	// test files in this folder share the one system.h, and a concurrent C
	// build could otherwise read a half-written copy.
	if (compiled.split && system?.header) {
		const dest = path.join(buildDir, "system.h");
		const tmp = `${dest}.tmp.${process.pid}.${Math.random().toString(36).slice(2)}`;
		fs.writeFileSync(tmp, fs.readFileSync(system.header));
		fs.renameSync(tmp, dest);
	}
	let code_text: string = buildResult.code;
	if (arch !== "aarch64") {
		code_text = code_text.replace('#include "main.h"', `#include "${header_name}"`);
	}
	fs.writeFileSync(codefile, code_text);

	// Companion C (raw-block functions + the pool/fiber/file-scope C infra):
	// `run`/`build` compile and link it next to the main TU. The aarch64 .s
	// references its symbols via `bl` (spawn machinery), so dropping it makes
	// companion-bearing test files fail to link. Same .m/.c rule as the
	// run/build command's companion emission.
	let companionfile: string | undefined;
	if (buildResult.companion) {
		const comp_ext = platform === "macos" || platform === "ios" ? ".m" : ".c";
		companionfile = path.join(buildDir, path.basename(entry_path, ".nm") + "_companion" + comp_ext);
		fs.writeFileSync(companionfile, buildResult.companion);
	}

	// Link the harness binary. Release mode compiles the C (and
	// companion C) with -O3, matching the run/build command; the aarch64 .s is
	// assembled verbatim — its optimizations are the passes enabled via
	// `optimize` above.
	const link_args = [...C_SEMANTICS_FLAGS, "-o", outfile];
	if (release) link_args.unshift("-O3");
	try {
		if (debug) {
			// Debug info (docs/DEBUGGING.md): compile each source to an object
			// with `-g` and link the objects, which lldb reads the DWARF from
			// (as `nomen build` does). The .s carries DWARF 4 records.
			for (const source of [codefile, companionfile]) {
				if (!source) continue;
				const object = source.replace(/\.[^./]+$/, ".o");
				// C: line-only, as in `nomen build` (cli/src/index.ts).
				const dwarf =
					source !== codefile ? [] : arch === "aarch64" ? ["-gdwarf-4"] : ["-gno-column-info"];
				const opt = release ? ["-O3"] : [];
				await execFile_async("clang", [
					...C_SEMANTICS_FLAGS,
					...opt,
					"-g",
					...dwarf,
					"-c",
					source,
					"-o",
					object,
				]);
				link_args.push(object);
			}
			result.binary = outfile;
		} else {
			link_args.push(codefile);
			if (companionfile) link_args.push(companionfile);
		}
	} catch (err: any) {
		const stderr = err.stderr ? err.stderr.toString() : (err.message ?? "");
		result.ok = false;
		result.phase = "link";
		result.crashed = `compile failed: ${stderr.trim() || "clang error"}`;
		result.ms = performance.now() - start;
		return result;
	}
	if (audit_obj) link_args.push(audit_obj);
	// Split build: the precompiled System object (and its aarch64 C-bodies
	// companion) provide the library half of the program.
	if (compiled.split && system) {
		link_args.push(system.obj);
		if (system.companion) link_args.push(system.companion);
	}
	link_args.push(...apple_link_flags(platform, buildResult));
	// System::Math calls libm, a library of its own on Linux.
	if (platform === "linux") link_args.push("-lm");
	try {
		await execFile_async("clang", link_args, { encoding: "utf8" });
	} catch (err: any) {
		const stderr = err.stderr ? err.stderr.toString() : (err.message ?? "");
		result.ok = false;
		result.phase = "link";
		result.crashed = `link failed: ${stderr.trim() || "clang error"}`;
		result.ms = performance.now() - start;
		return result;
	}

	// Run the binary with its stdout/stderr redirected to per-file FILES
	// (next to the binary, doubling as debugging artifacts) instead of node
	// pipes, then read them. (Why not pipes: this runner's parse/build
	// phases block the event loop for tens of seconds at a time. A binary
	// that finished inside such a block exited 0 long before its records
	// were read, but the 30s execFile timeout that became due during the
	// block still fired at loop-resume — and the kill path destroyed the
	// child's unread pipe, silently dropping EVERY record: the file
	// reported "(0 tests)" and passed. Records on disk are immune to
	// anything the parent does after the fact.) The documented CWD
	// contract: the binary runs in the `--in` root (the folder `nomen test`
	// scanned for *.test.nm files), so fixture paths in tests resolve
	// against that folder regardless of where the CLI was invoked from. A
	// non-zero exit (crash, abort) still surfaces whatever records were
	// emitted before the crash (the harness runs its stdout unbuffered, so
	// a crashing binary keeps the records it printed); a timeout is treated
	// as a crash.
	const run_out = outfile + ".out";
	const run_err = outfile + ".err";
	let runStdout = "";
	let runStderr = "";
	let crashed: string | undefined;
	const out_fd = fs.openSync(run_out, "w");
	const err_fd = fs.openSync(run_err, "w");
	try {
		const child = spawn(outfile, [], {
			timeout: 30_000,
			stdio: ["ignore", out_fd, err_fd],
			cwd: cwd ?? process.cwd(),
		});
		const run = await new Promise<{ code: number | null; signal: string | null }>((resolve) => {
			child.on("error", () => resolve({ code: null, signal: null }));
			child.on("close", (code, signal) => resolve({ code, signal }));
		});
		if (run.signal === "SIGTERM") {
			crashed = "test binary timed out after 30s";
		} else if (run.signal !== null) {
			crashed = `test binary exited abnormally (signal ${run.signal})`;
		} else if (run.code === null) {
			crashed = "test binary could not be run";
		} else if (run.code !== 0) {
			crashed = `test binary exited abnormally (signal ${run.code})`;
		}
	} finally {
		fs.closeSync(out_fd);
		fs.closeSync(err_fd);
	}
	runStdout = fs.readFileSync(run_out, "utf8");
	try {
		runStderr = fs.readFileSync(run_err, "utf8");
	} catch {
		runStderr = "";
	}
	if (crashed && runStderr.trim()) {
		// A crashed binary's own diagnosis (a libmalloc abort message, a
		// panic dump) goes to stderr — surface it with the crash record.
		crashed += `\n${runStderr.trim()}`;
	}

	const records = parse_records(runStdout);
	result.tests = records.tests;
	result.fails = records.fails;
	result.benches = records.benches;
	result.leaking_tests = records.leaks;
	result.other = records.other;
	// Under --audit the exit-time audit check prints "LEAK: N allocation(s)"
	// to stdout when the malloc/free balance is nonzero, and
	// "AUDIT-STALE-FREE: N ..." for frees that matched no live block. Treat
	// any such line as a failure so a leaked (or double-freeing) test file
	// cannot stay green. (The per-test `leaks` records are collected always —
	// they name the leaking tests — but only --audit makes them fail the
	// file.)
	result.leaks = audit ? extract_leaks(runStdout) : [];
	// Audit lines are surfaced explicitly above; drop them from the generic
	// stdout dump so they are not printed twice.
	if (result.leaks.length) {
		result.other = result.other.filter(
			(l) => !l.trim().startsWith("LEAK:") && !l.trim().startsWith("AUDIT-STALE-FREE:"),
		);
	}
	result.crashed = crashed;
	if (crashed) result.phase = "run";
	// A file "passes" when it reported no failed asserts, didn't crash, and
	// (under --audit) leaked nothing.
	const failed = result.fails.length > 0 || result.tests.some((t) => t.failed > 0);
	result.ok = !failed && crashed === undefined && result.leaks.length === 0;

	result.ms = performance.now() - start;
	return result;
}

// Format a millisecond duration (as returned by `performance.now()` deltas)
// as a compact human-readable string.
function format_duration(ms: number): string {
	if (ms < 1) return `${(ms * 1000).toFixed(0)}µs`;
	if (ms < 1000) return `${ms.toFixed(0)}ms`;
	return `${(ms / 1000).toFixed(2)}s`;
}

function fmt_ns(ns: number): string {
	if (ns < 1000) return `${ns}ns`;
	if (ns < 1e6) return `${(ns / 1000).toFixed(1)}µs`;
	if (ns < 1e9) return `${(ns / 1e6).toFixed(1)}ms`;
	return `${(ns / 1e9).toFixed(2)}s`;
}

const C = {
	green: (s: string) => `\x1b[32m${s}\x1b[0m`,
	red: (s: string) => `\x1b[31m${s}\x1b[0m`,
	dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
	bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
	yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
	cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
};

/**
 * Print a vitest-style report for one file's results. `progress` (e.g.
 * "[3/24]") is appended to the header line when given — the streaming
 * `runTests` passes a done/total counter so long suites show movement.
 */
export function report_file(result: TestFileResult, progress?: string): void {
	const rel = path.relative(process.cwd(), result.file);
	const counter = progress ? ` ${C.dim(progress)}` : "";
	if (result.crashed && result.tests.length === 0 && result.fails.length === 0) {
		// Name the stage that actually failed. A binary that linked fine and
		// then died before emitting any record (e.g. SIGSEGV) is NOT a build
		// failure — conflating the two sent debugging to the wrong layer.
		const label =
			result.phase === "run"
				? "(crashed before records)"
				: result.phase === "link"
					? "(link failed)"
					: result.phase === "setup"
						? "(setup failed)"
						: "(failed to build)";
		console.log(` ${C.red("✗")} ${rel} ${C.red(label)}${counter}`);
		console.log(C.red(result.crashed));
		if (result.phase === "run" && result.binary) {
			console.log(C.dim(`   debug: lldb ${path.relative(process.cwd(), result.binary)}`));
		}
		return;
	}
	const totalTests = result.tests.length;
	const mark = result.ok ? C.green("✓") : C.red("✗");
	console.log(
		` ${mark} ${rel} ${C.dim(`(${totalTests} tests)`)} ${C.dim(format_duration(result.ms))}${counter}`,
	);
	if (result.crashed) {
		console.log(C.red(`   ${result.crashed}`));
	}
	// Each `fail` record already names its test and carries the message; with
	// short-circuiting a test has at most one failure, so the fail lines are
	// the per-test detail and a separate count line would just repeat names.
	for (const f of result.fails) {
		console.log(`   ${C.red("✗")} ${f.test} ${C.dim(">")} ${f.message}`);
	}
	for (const leak of result.leaks) {
		console.log(`   ${C.yellow("⚠")} ${C.yellow(leak)}`);
	}
	// Per-test attribution: which tests leaked (the exit-time LEAK line above
	// is the file total; these name the culprits). Shown under --audit only —
	// without it the file cannot fail on leaks, so the warning would be noise
	// on every run.
	if (result.leaks.length) {
		for (const lt of result.leaking_tests) {
			console.log(`   ${C.yellow("⚠")} ${lt.test} ${C.dim(`leaked ${lt.count} allocation(s)`)}`);
		}
		if (!result.leaking_tests.length) {
			console.log(
				`   ${C.yellow("⚠")} ${C.yellow("LEAK: no per-test attribution — leaked outside a test (harness/setup/teardown) or crashed mid-test")}`,
			);
		}
	}
	if (!result.ok && result.binary) {
		console.log(C.dim(`   debug: lldb ${path.relative(process.cwd(), result.binary)}`));
	}
	for (const b of result.benches) {
		console.log(
			`   ${C.cyan("⏱")} ${b.label} ${C.dim(`(n=${b.n})`)} ` +
				`${C.dim("min")} ${fmt_ns(b.min)} ${C.dim("median")} ${fmt_ns(b.median)} ` +
				`${C.dim("mean")} ${fmt_ns(Math.round(b.mean))} ${C.dim("max")} ${fmt_ns(b.max)} ` +
				`${C.dim("±")} ${fmt_ns(Math.round(b.stddev))}`,
		);
	}
	if (result.other.length) {
		console.log(C.dim("   --- test stdout ---"));
		for (const line of result.other) console.log(C.dim(`   ${line}`));
	}
}

export interface RunTestsOptions {
	arch?: string;
	filter?: RegExp;
	audit?: boolean;
	audit_runtime?: string;
	release?: boolean;
	/** Build each harness with source-level debug info (docs/DEBUGGING.md). */
	debug?: boolean;
	/**
	 * Maximum test files built and run concurrently. Each file compiles into
	 * its own build folder and runs in its own process, so the latency-bound
	 * clang/link/run steps overlap across files. Defaults to the machine's
	 * available parallelism; 1 forces the historical sequential order.
	 */
	jobs?: number;
}

/** The default concurrency for `runTests` when no `jobs` is given. */
export function default_jobs(): number {
	const n =
		typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
	return Math.max(1, n);
}

/**
 * Locate audit_runtime.c for an audited test build: an explicit path wins,
 * otherwise walk up from `dir` looking for a `src/audit_runtime.c` (the same
 * convention the run/build commands use). When both miss, the caller falls
 * back to the CLI-bundled runtime (`find_bundled_audit_runtime`).
 */
function find_audit_runtime(dir: string): string | undefined {
	let cur = dir;
	for (let i = 0; i < 20; i++) {
		const candidate = path.join(cur, "src", "audit_runtime.c");
		if (fs.existsSync(candidate)) return candidate;
		const parent = path.dirname(cur);
		if (parent === cur) break;
		cur = parent;
	}
	return undefined;
}

/**
 * Whether `-f <regex>` selects a test file. It matches the path relative to
 * the project root (forward slashes), so the folders above the project — a
 * checkout under `build/wt-glue` — can't make `-f glue` select every file.
 */
export function matches_filter(root: string, file: string, filter?: RegExp): boolean {
	if (!filter) return true;
	const rel = path.relative(root, file).split(path.sep).join("/");
	return filter.test(rel);
}

/** Compile on this thread (no worker bundle, or a single job). */
async function compile_in_process(request: CompileRequest): Promise<CompileResult> {
	return compile_test_file(request);
}

/**
 * Worker threads that compile test files in parallel (test_worker.ts). The
 * compile — parse, check, build — is CPU-bound and synchronous, so on the
 * main thread it serialized every file's compile no matter how many jobs
 * ran; the link and run were all that overlapped. Each worker holds its own
 * compiler and System library, and a large program's compile peaks around
 * 2.5 GB, so the pool is sized by memory as well as cores.
 */
/** A pooled compile's result, with when it left the queue for a worker. */
type PooledResult = CompileResult & { started?: number };

class CompilePool {
	private workers: Worker[] = [];
	private idle: Worker[] = [];
	private queue: { request: CompileRequest; resolve: (r: PooledResult) => void }[] = [];
	private pending = new Map<number, { resolve: (r: PooledResult) => void; started: number }>();
	// The request each busy worker holds, so a worker that dies fails it.
	private holding = new Map<Worker, number>();
	private next_id = 0;

	constructor(worker_url: URL, size: number) {
		for (let i = 0; i < size; i++) {
			const worker = new Worker(worker_url);
			worker.on("message", (message: { id: number; result: CompileResult }) => {
				const entry = this.pending.get(message.id);
				this.pending.delete(message.id);
				this.holding.delete(worker);
				this.idle.push(worker);
				this.dispatch();
				entry?.resolve({ ...message.result, started: entry.started });
			});
			worker.on("error", (err: Error) => {
				// A worker that dies (out of memory, say) fails the file it
				// held and leaves the pool; the rest carry on.
				const id = this.holding.get(worker);
				this.holding.delete(worker);
				if (id === undefined) return;
				const entry = this.pending.get(id);
				this.pending.delete(id);
				entry?.resolve({
					ok: false,
					phase: "build",
					crashed: `compile worker failed: ${err.message}`,
					started: entry.started,
				});
				if (!this.idle.length && !this.holding.size) {
					// No worker left: fail what is still queued rather than hang.
					for (const queued of this.queue.splice(0)) {
						queued.resolve({ ok: false, phase: "build", crashed: "no compile worker left" });
					}
				}
			});
			this.workers.push(worker);
			this.idle.push(worker);
		}
	}

	compile = (request: CompileRequest): Promise<PooledResult> =>
		new Promise((resolve) => {
			this.queue.push({ request, resolve });
			this.dispatch();
		});

	private dispatch(): void {
		while (this.idle.length && this.queue.length) {
			const worker = this.idle.pop()!;
			const { request, resolve } = this.queue.shift()!;
			const id = this.next_id++;
			this.pending.set(id, { resolve, started: performance.now() });
			this.holding.set(worker, id);
			worker.postMessage({ id, request });
		}
	}

	async close(): Promise<void> {
		await Promise.all(this.workers.map((w) => w.terminate()));
	}
}

/** The bundled worker entry next to this module, when there is one (the
 *  published CLI; not a run from TypeScript source). */
function compile_worker_url(): URL | undefined {
	const url = new URL("./test_worker.mjs", import.meta.url);
	try {
		return fs.existsSync(fileURLToPath(url)) ? url : undefined;
	} catch {
		return undefined;
	}
}

/** How many compile workers to run: one per job, at most one per 4 GB of
 *  memory (a large compile peaks around 2.5 GB), and none for a single file. */
function compile_pool_size(jobs: number): number {
	const by_memory = Math.max(1, Math.floor(os.totalmem() / (4 * 1024 ** 3)));
	return Math.min(jobs, by_memory);
}

/** Discover, run, and report every `*.test.nm` under `root`. */
export async function runTests(root: string, options: RunTestsOptions = {}): Promise<boolean> {
	const arch = options.arch ?? "aarch64";
	const lib = resolve_lib_for(root);
	const files = collect_test_files(root).filter((f) => matches_filter(root, f, options.filter));

	console.log(`Found ${files.length} test file(s)`);
	// Announce everything that will run before the first result lands, so a
	// long suite shows its scope immediately instead of a single counter line.
	for (const file of files) {
		console.log(` ${C.dim(path.relative(process.cwd(), file))}`);
	}
	console.log("");

	const startTime = performance.now();
	// The CWD contract: test binaries run in the --in root, so relative
	// fixture paths resolve there no matter where the CLI was invoked from.
	const binary_cwd = path.resolve(root);

	// Precompiled System object for the split build: one canonical system TU
	// is built (or read from its cache) and linked into every test binary, so
	// the library half of the program is not recompiled per file. The
	// canonical build costs far more than one small test file's compile, so
	// only use it when the suite can amortize it — or when an earlier run
	// already cached the object. Debug builds compile each program whole:
	// the shared object carries no debug info.
	let system: SystemCompile | undefined;
	if (arch !== "js" && lib && files.length > 0 && !options.debug) {
		const sys_opts = {
			library: get_library(lib),
			arch: arch as "c" | "aarch64",
			audit: !!options.audit,
			release: !!options.release,
		};
		const cached = cached_system_object(sys_opts);
		if (cached) {
			system = cached;
		} else {
			// Amortization check: a suite of many files, or of large programs
			// (summed joined source — the user source + its imports), repays
			// the one canonical build; a handful of small files does not.
			let total_chars = 0;
			for (const file of files) {
				try {
					total_chars += join(file, lib).length;
				} catch {
					// unreadable file: the compile reports it
				}
			}
			if (files.length >= 16 || total_chars >= 256_000) {
				console.log(` ${C.dim("Building the shared System library object...")}`);
				system = await ensure_system_object(sys_opts);
			}
		}
	}

	// Bounded-concurrency pool: at most `jobs` files are in flight. The
	// parse/build halves are synchronous (no internal awaits), so they run
	// atomically on the main thread between the subprocess awaits — the
	// compiler's in-process state never interleaves. Results are ALSO
	// collected by file INDEX (for the discovery-order summary below), but
	// each finished file reports the moment it lands: `report_file` runs
	// synchronously on the event loop, so its lines can never interleave
	// with another worker's, and a slow file no longer hides the files that
	// finished (or failed) before it.
	const jobs = Math.max(1, Math.min(options.jobs ?? default_jobs(), files.length));
	// Compiles run on worker threads when there is more than one to do at once.
	const worker_url = jobs > 1 ? compile_worker_url() : undefined;
	const pool = worker_url ? new CompilePool(worker_url, compile_pool_size(jobs)) : undefined;
	const results: TestFileResult[] = Array.from<TestFileResult>({ length: files.length });
	let next = 0;
	let done = 0;
	const worker = async (): Promise<void> => {
		for (;;) {
			const i = next++;
			if (i >= files.length) return;
			results[i] = await run_test_file(
				files[i],
				lib,
				arch,
				options.audit,
				options.audit_runtime,
				options.release,
				binary_cwd,
				pool?.compile,
				system,
				options.debug,
			);
			done += 1;
			report_file(results[i], `[${done}/${files.length}]`);
		}
	};
	try {
		await Promise.all(Array.from({ length: jobs }, worker));
	} finally {
		await pool?.close();
	}

	const elapsed = performance.now() - startTime;
	const totalFiles = results.length;
	const totalFilesFailed = results.reduce((a, r) => a + (r.ok ? 0 : 1), 0);
	const totalFilesPassed = totalFiles - totalFilesFailed;
	// `tests[].failed` (from each test's `done` record) is the authoritative
	// failure count; `result.fails` holds the same failures' messages for
	// display, so don't sum both or failures are double-counted.
	const totalTests = results.reduce((a, r) => a + r.tests.length, 0);
	const totalFailed = results.reduce((a, r) => a + r.tests.reduce((x, t) => x + t.failed, 0), 0);
	const totalPassed = totalTests - totalFailed;
	const totalLeaks = results.reduce((a, r) => a + r.leaks.length, 0);
	// Leak attribution: the count of TESTS that leaked (the old summary
	// counted FILES — one aggregate LEAK line per file told you nothing about
	// which test to blame). The per-file report lists the leaking tests; the
	// files' exit-time totals can exceed the per-test sum when allocations
	// leak outside any test (harness/setup/teardown).
	const totalLeakingTests = results.reduce((a, r) => a + r.leaking_tests.length, 0);
	const anyFailed = results.some((r) => !r.ok);

	console.log("");
	//console.log(
	//	` ${C.dim("Files ")} ${totalFiles} ${anyFailed ? C.red("failed") : C.green("passed")} (${totalFiles})`,
	//);
	console.log(
		` ${C.dim("Files ")} ${C.green(`${totalFilesPassed} passed`)}` +
			(totalFilesFailed ? ` ${C.dim("|")} ${C.red(`${totalFilesFailed} failed`)}` : "") +
			C.dim(` (${totalFiles})`),
	);
	console.log(
		` ${C.dim("Tests ")} ${C.green(`${totalPassed} passed`)}` +
			(totalFailed ? ` ${C.dim("|")} ${C.red(`${totalFailed} failed`)}` : "") +
			C.dim(` (${totalTests})`),
	);
	if (totalLeaks) {
		console.log(
			` ${C.dim("Leaks ")} ${C.yellow(`${totalLeakingTests} leaking test(s)`)}` +
				(totalLeakingTests !== totalLeaks ? C.dim(` (${totalLeaks} leaked file(s))`) : "") +
				C.dim(" (--audit; leaking tests fail their file)"),
		);
	}
	console.log(` ${C.dim(" Time ")} ${format_duration(elapsed)}`);
	console.log("");

	return !anyFailed;
}

// Find the System library for a test run rooted at `root`. Mirrors the CLI's
// resolve_lib but also checks the repo's `core/System` layout directly.
function resolve_lib_for(root: string): string | undefined {
	let dir = path.resolve(root);
	// Climb to the filesystem root looking for the System library.
	for (;;) {
		const candidates = [
			path.join(dir, "core", "System", "package.jsonc"),
			path.join(dir, "core", "package.jsonc"),
			path.join(dir, "package.jsonc"),
		];
		for (const c of candidates) {
			if (fs.existsSync(c)) {
				try {
					const json = strip_jsonc_comments(fs.readFileSync(c, "utf8"));
					const parsed = JSON.parse(json);
					// A package with `exports` is a library: the System
					// library itself. A project that imports System names
					// the library's folder (as `nomen check`/`build` resolve
					// it) — the project is not the library.
					if (parsed.exports) {
						return path.dirname(c);
					}
					if (parsed.imports?.System) {
						return path.resolve(path.dirname(c), parsed.imports.System);
					}
					if (fs.existsSync(path.join(path.dirname(c), "System"))) {
						return path.dirname(c);
					}
				} catch {
					// ignore
				}
			}
		}
		// A bare `<dir>/System` is only the library if it has a package.jsonc;
		// otherwise we'd match macOS's `/System` on the way to the root.
		const systemDir = path.join(dir, "System");
		if (fs.existsSync(path.join(systemDir, "package.jsonc"))) return systemDir;
		const globalSystem = path.join(dir, "core", "System");
		if (fs.existsSync(globalSystem)) {
			return path.join(dir, "core");
		}
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	// Nothing local — fall back to the System library bundled with the CLI.
	return find_bundled("core");
}
