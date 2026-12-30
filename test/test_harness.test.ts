import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, test, vi } from "vite-plus/test";

import {
	extract_bench_functions,
	extract_expected_errors,
	extract_test_functions,
} from "../cli/src/discover_tests.ts";
import {
	collect_test_files,
	extract_leaks,
	generate_harness,
	parse_records,
	run_test_file,
	runTests,
} from "../cli/src/test.ts";
import {
	current_lib_source_hash,
	ensure_system_lib,
	require_system_lib,
	set_system_lib_dir,
	system_lib_fresh,
	system_paths,
} from "./system_lib.ts";

// ---------------------------------------------------------------------------
// collect_test_files
// ---------------------------------------------------------------------------

test("collect_test_files discovers *.test.nm recursively and sorts", () => {
	const files = collect_test_files("cli/test/fixtures");
	expect(files.length).toBe(5);
	expect(files[0].replace(/\\/g, "/")).toMatch(/calc\.test\.nm$/);
	expect(files[1].replace(/\\/g, "/")).toMatch(/crash\.test\.nm$/);
	expect(files[2].replace(/\\/g, "/")).toMatch(/equal\.test\.nm$/);
	expect(files[3].replace(/\\/g, "/")).toMatch(/fileio\.test\.nm$/);
	expect(files[4].replace(/\\/g, "/")).toMatch(/spawn\.test\.nm$/);
});

test("collect_test_files returns [] for a missing folder", () => {
	expect(collect_test_files("does/not/exist")).toEqual([]);
});

test("collect_test_files takes a single test file", () => {
	const file = "cli/test/fixtures/calc.test.nm";
	expect(collect_test_files(file)).toEqual([file]);
	expect(collect_test_files("cli/src/bench_loop.nm")).toEqual([]);
});

// ---------------------------------------------------------------------------
// extract_test_functions
// ---------------------------------------------------------------------------

test("extract_test_functions finds pub func (ref Tester t) declarations", () => {
	const src = `
		import System
		import System::Test
		func helper = () {}
		pub func test_add = (ref Tester t) { t.expect(true, "") }
		pub func test_sub = (ref Tester t) {}
		pub func not_a_test = (int x) {}
	`;
	const tests = extract_test_functions(src);
	expect(tests.map((t) => t.name).sort()).toEqual(["test_add", "test_sub"]);
});

test("extract_test_functions returns [] when there are none", () => {
	expect(extract_test_functions("pub func main = () {}")).toEqual([]);
});

// ---------------------------------------------------------------------------
// extract_bench_functions
// ---------------------------------------------------------------------------

test("extract_bench_functions captures label, target and default samples", () => {
	const src = `
		func add_once = () {}
		pub func bench_add = (ref Tester t) {
			t.bench("add", add_once)
		}
	`;
	const benches = extract_bench_functions(src);
	expect(benches).toHaveLength(1);
	expect(benches[0]).toEqual({
		name: "bench_add",
		label: "add",
		target: "add_once",
		samples: undefined,
	});
});

test("extract_bench_functions reads an explicit sample count from bench_n", () => {
	const src = `
		func step = () {}
		pub func bench_step = (ref Tester t) {
			t.bench_n("stepping", step, 42)
		}
	`;
	const benches = extract_bench_functions(src);
	expect(benches).toHaveLength(1);
	expect(benches[0]).toMatchObject({ label: "stepping", target: "step", samples: 42 });
});

test("extract_bench_functions ignores a plain test with no t.bench call", () => {
	const src = `
		pub func test_plain = (ref Tester t) { t.expect(true, "ok") }
	`;
	expect(extract_bench_functions(src)).toEqual([]);
});

// ---------------------------------------------------------------------------
// generate_harness
// ---------------------------------------------------------------------------

test("generate_harness leaves no unsubstituted placeholders", () => {
	const tests = [{ name: "test_a" }];
	const benches = [{ name: "bench_a", label: "a", target: "run_a", samples: undefined }];
	const harness = generate_harness(tests as any, benches as any);
	expect(harness).not.toContain("__NAME__");
	expect(harness).not.toContain("__TARGET__");
	expect(harness).not.toContain("__N__");
});

test("generate_harness wires each test through begin/end_test", () => {
	const harness = generate_harness([{ name: "test_thing" } as any], []);
	expect(harness).toContain('t.begin_test("test_thing")');
	expect(harness).toContain("test_thing(ref t)");
	expect(harness).toContain("t.end_test()");
});

test("generate_harness names the bench loop bench_loop_<name> and calls the target", () => {
	const harness = generate_harness(
		[],
		[{ name: "bench_add", label: "add", target: "add_once", samples: undefined } as any],
	);
	// The generated loop function and its call site must agree on the name.
	expect(harness).toMatch(/func bench_loop_bench_add\s*=/);
	expect(harness).toContain("bench_loop_bench_add(ref t)");
	expect(harness).toContain("add_once()");
});

test("generate_harness resets has_failed/bench_pending before each bench", () => {
	const harness = generate_harness(
		[],
		[{ name: "bench_add", label: "add", target: "add_once", samples: undefined } as any],
	);
	expect(harness).toContain("t.has_failed = false");
	expect(harness).toContain("t.bench_pending = false");
});

test("generate_harness runs stdout unbuffered so crash-time records survive", () => {
	// A buffered stdout loses its pending bytes when the binary dies
	// abnormally — a mid-suite abort then reported "(crashed before
	// records)". The harness un-buffers before the first record.
	const harness = generate_harness([{ name: "test_a" } as any], []);
	expect(harness.indexOf("Console.unbuffered()")).toBeLessThan(harness.indexOf("begin_test"));
});

test("generate_harness clamps the sample count to 4096", () => {
	const huge = generate_harness(
		[],
		[{ name: "b", label: "x", target: "f", samples: 999999 } as any],
	);
	expect(huge).toContain("while __i < 4096");
	const small = generate_harness([], [{ name: "b", label: "x", target: "f", samples: 5 } as any]);
	expect(small).toContain("while __i < 5");
});

test("generate_harness excludes bench functions from the plain test list", () => {
	const harness = generate_harness(
		[{ name: "test_one" } as any],
		[{ name: "bench_one", label: "l", target: "f", samples: undefined } as any],
	);
	// bench_one must not be run as a plain test (no begin/end bracket for it).
	expect(harness).not.toContain('begin_test("bench_one")');
});

// ---------------------------------------------------------------------------
// parse_records
// ---------------------------------------------------------------------------

test("parse_records reads done/fail/bench records and forwards other lines", () => {
	const prefix = "\\nomen|";
	const stdout = [
		"some stray output",
		`${prefix}start|test_a`,
		`${prefix}done|test_a|3|0|1500`,
		`${prefix}fail|test_b|boom|with|pipes`,
		`${prefix}done|test_b|1|1|2000`,
		`${prefix}bench|add|1000|10|20|30|30.5|4.2`,
		"another stray line",
	].join("\n");
	const r = parse_records(stdout);
	expect(r.tests).toEqual([
		{ name: "test_a", passed: 3, failed: 0, ns: 1500 },
		{ name: "test_b", passed: 1, failed: 1, ns: 2000 },
	]);
	// The message keeps its embedded pipes (only split up to fixed arity).
	expect(r.fails).toEqual([{ test: "test_b", message: "boom|with|pipes" }]);
	expect(r.benches).toEqual([
		{ label: "add", n: 1000, min: 10, median: 20, max: 30, mean: 30.5, stddev: 4.2 },
	]);
	expect(r.other).toEqual(["some stray output", "another stray line"]);
});

test("parse_records treats an empty stdout as nothing", () => {
	const r = parse_records("");
	expect(r.tests).toEqual([]);
	expect(r.fails).toEqual([]);
	expect(r.benches).toEqual([]);
	expect(r.other).toEqual([]);
});

// ---------------------------------------------------------------------------
// per-test timeout policy
// ---------------------------------------------------------------------------

// A per-test timeout BELOW the global is the cold-run flake generator: the
// slowest legitimate test (an ObjC/GUI build, which cannot use the precompiled
// system object and so recompiles all of System per test, on both backends)
// costs ~1.4s warm and ~2.7s solo-cold, and 4-8x that under worker contention.
// `layout.test.ts` shipped a 10-second override on all 35 of its
// tests and failed 9 ways on a fully cold run while being green warm — so the
// budget is policed here rather than left to each file.
test("no test sets a per-test timeout below the global 60s", () => {
	const global_timeout = 60_000;
	const offenders: string[] = [];
	const walk = (dir: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (entry.name === "out") continue;
				walk(full);
				continue;
			}
			if (!entry.name.endsWith(".test.ts")) continue;
			const source = fs.readFileSync(full, "utf8");
			// vitest's per-test override is the trailing argument of a
			// test()/it() call — a trailing `}, <ms>);`.
			for (const m of source.matchAll(/\},?\s*([0-9][0-9_]*)\s*\);/g)) {
				const ms = Number(m[1].replaceAll("_", ""));
				if (ms < global_timeout) {
					offenders.push(`${path.relative(".", full)}: ${m[0].trim()}`);
				}
			}
		}
	};
	walk(path.resolve(".", "test"));
	expect(offenders).toEqual([]);
});

// ---------------------------------------------------------------------------
// extract_leaks
// ---------------------------------------------------------------------------

test("extract_leaks pulls exit-time audit leak lines out of stdout", () => {
	const stdout = ["\\nomen|done|t|1|0|5", "LEAK: 256 allocation(s)", "trailing noise"].join("\n");
	expect(extract_leaks(stdout)).toEqual(["LEAK: 256 allocation(s)"]);
});

test("extract_leaks returns [] for a clean run", () => {
	expect(extract_leaks("\\nomen|done|t|1|0|5\n")).toEqual([]);
});

// A free that matched no live audit allocation (a foreign pointer, a double
// free). Like a leak line it fails the file — and unlike the previous
// behaviour it is reported at all: the runtime no longer passes such a pointer
// to libc free, which aborted inside the allocator.
test("extract_leaks pulls unmatched-free lines out of stdout", () => {
	const stdout = [
		"\\nomen|done|t|1|0|5",
		"AUDIT-STALE-FREE: 2 pointer(s) freed that were not live audit allocations",
		"trailing noise",
	].join("\n");
	expect(extract_leaks(stdout)).toEqual([
		"AUDIT-STALE-FREE: 2 pointer(s) freed that were not live audit allocations",
	]);
});

// ---------------------------------------------------------------------------
// run_test_file (end-to-end: parse + build + link + run the calc fixture)
// ---------------------------------------------------------------------------

test("run_test_file compiles, runs and reports the calc fixture in both modes", async () => {
	// The fixture intentionally fails two asserts; both the default (debug)
	// and --release builds must agree on that and report the bench record.
	for (const release of [false, true]) {
		const result = await run_test_file(
			"cli/test/fixtures/calc.test.nm",
			"core",
			"aarch64",
			false,
			undefined,
			release,
		);
		expect(result.phase).toBeUndefined();
		expect(result.crashed).toBeUndefined();
		expect(result.ok).toBe(false);
		expect(result.tests.map((t) => t.name)).toEqual([
			"test_add",
			"test_mul",
			"test_assert_not_null",
		]);
		expect(result.fails.map((f) => f.test)).toEqual(["test_mul", "test_assert_not_null"]);
		expect(result.benches).toHaveLength(1);
		expect(result.benches[0].label).toBe("add");
		expect(result.leaks).toEqual([]);
	}
}, 60_000);

test("run_test_file links the companion C file (spawn fixture)", async () => {
	// The spawn fixture's aarch64 .s calls into the pool/fiber runtime that
	// lives in the companion C file — a regression here shows up as a link
	// failure, not a silent pass.
	for (const release of [false, true]) {
		const result = await run_test_file(
			"cli/test/fixtures/spawn.test.nm",
			"core",
			"aarch64",
			false,
			undefined,
			release,
		);
		expect(result.crashed).toBeUndefined();
		expect(result.ok).toBe(true);
		expect(result.tests.map((t) => t.name)).toEqual(["test_fiber_result", "test_thread_string"]);
		expect(result.fails).toEqual([]);
	}
}, 60_000);

test("a test can expect a panic or a compile error, and one that checks nothing fails", async () => {
	for (const arch of ["aarch64", "c"] as const) {
		const result = await run_test_file("test/fixtures/expectations.test.nm", "core", arch, true);
		expect(result.crashed).toBeUndefined();
		expect(result.leaks).toEqual([]);
		// Those that panic run first, each in a process of its own.
		expect(result.tests.map((t) => `${t.name} ${t.failed ? "fails" : "passes"}`)).toEqual([
			"test_panics passes",
			"test_wrong_panic fails",
			"test_no_panic fails",
			"test_after_panic passes",
			"test_no_compile passes",
			"test_compiles fails",
			"test_other_error fails",
			"test_not_literal fails",
			"test_empty fails",
			"test_last passes",
		]);
		expect(Object.fromEntries(result.fails.map((f) => [f.test, f.message]))).toEqual({
			test_wrong_panic:
				'expected a panic with "too old", got "negative age at test/fixtures/expectations.test.nm:8"',
			test_no_panic: "expected a panic, but the test reached its end",
			test_compiles:
				"'const n = set_age(1)': expected the error \"constraint not satisfied\", but it compiled",
			test_other_error:
				'\'set_age(-1)\': expected the error "no such message", got "Parameter constraint not satisfied: age"',
			test_not_literal:
				"'set_age(-1)' was never compiled: 't.expect_error' needs two string literals, in the test itself",
			test_empty: "nothing was checked: no 't.equal', 't.expect' or other check ran",
		});
	}
}, 120_000);

test("extract_expected_errors reads the literals of each t.expect_error", () => {
	const src = `
pub func test_a = (ref Tester t) {
	t.expect_error("f(\\"x\\")", "bad")
	t.expect_error(code, "bad")
	t.expect_error("f(\\{n})", "bad")
}`;
	expect(extract_expected_errors(src)).toEqual([
		{ test: "test_a", source: 'f("x")', message: "bad", when: undefined },
	]);
});

test("t.equal shows both sides of a failure", async () => {
	for (const arch of ["aarch64", "c"] as const) {
		const result = await run_test_file(
			"cli/test/fixtures/equal.test.nm",
			"core",
			arch,
			false,
			undefined,
			false,
		);
		expect(result.phase).toBeUndefined();
		expect(result.leaks).toEqual([]);
		expect(result.fails).toEqual([
			{ test: "test_first_only", message: "got 3, expected 2" },
			{ test: "test_uint8", message: "got 3, expected 4" },
			{ test: "test_float", message: "got 0.30000000000000004, expected 0.3" },
			{ test: "test_char", message: "got a, expected \\n" },
			{ test: "test_string", message: 'got "ab\\n|", expected "ab "' },
			{
				test: "test_struct",
				message: "the owner: got Named(name=Ann, age=3), expected Named(name=Bob, age=3)",
			},
			{ test: "test_enum", message: "got Shape.circle(r=3), expected Shape.dot" },
		]);
	}
}, 90_000);

test("run_test_file links aarch64 with System::IO and honors the CWD contract", async () => {
	// Two contracts in one fixture:
	// 1. aarch64 link: `import System::IO` pulls Tcp's
	//    `aarch64_use_c` companions into the object — the generated main
	//    references the Tcp_* thunks even though the test never calls Tcp,
	//    and the link must provide the companion C (the sibling-module
	//    foreign leak used to break the test link line).
	// 2. CWD: the fixture reads `fileio_corpus.txt` RELATIVELY; the binary
	//    runs in the --in root, so the relative path resolves even though
	//    this test process's CWD is the repo root and the fixture lives in
	//    cli/test/fixtures.
	for (const arch of ["aarch64", "c"] as const) {
		const result = await run_test_file(
			"cli/test/fixtures/fileio.test.nm",
			"core",
			arch,
			false,
			undefined,
			false,
			path.resolve("cli/test/fixtures"),
		);
		expect(result.phase).toBeUndefined();
		expect(result.crashed).toBeUndefined();
		expect(result.ok).toBe(true);
		expect(result.fails).toEqual([]);
		expect(result.leaks).toEqual([]);
	}
}, 90_000);

// ---------------------------------------------------------------------------
// run_test_file: records survive a mid-suite crash (unbuffered + file stdio)
// ---------------------------------------------------------------------------

// The crash fixture's second test recurses until the stack guard kills the
// binary (SIGSEGV). The first test's records must still arrive — the run
// reads them from the on-disk .out file, and the harness's unbuffered
// stdout had flushed them before the crash. (Before the file-stdio runner
// this shape reported zero records: a buffered stdout lost everything the
// moment the process died abnormally.)
test("run_test_file reports the records a crashing binary emitted", async () => {
	for (const arch of ["aarch64", "c"] as const) {
		const result = await run_test_file(
			"cli/test/fixtures/crash.test.nm",
			"core",
			arch,
			false,
			undefined,
			false,
		);
		expect(result.phase).toBe("run");
		expect(result.crashed).toContain("SIGSEGV");
		expect(result.tests.map((t) => t.name)).toEqual(["test_first"]);
		expect(result.tests[0].passed).toBe(2);
		expect(result.ok).toBe(false);
	}
}, 120_000);

// ---------------------------------------------------------------------------
// audit runtime auto-discovery
// ---------------------------------------------------------------------------

test("run_test_file --audit auto-discovers the bundled audit runtime", async () => {
	// A test file in a temp dir has no src/audit_runtime.c to walk up to —
	// before the bundled fallback this failed in setup ("Audit enabled but
	// audit_runtime.c was not found") and forced an explicit --audit-runtime.
	// The audit build must find the CLI-bundled runtime and stay balanced.
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-audit-"));
	const file = path.join(dir, "audit_lookup.test.nm");
	fs.writeFileSync(
		file,
		`import System
import System::Test

pub func test_ok = (ref Tester t) {
	t.expect(1 + 1 == 2, "math should math")
}
`,
	);
	try {
		for (const arch of ["aarch64", "c"] as const) {
			const result = await run_test_file(file, "core", arch, true, undefined, false);
			expect(result.phase).toBeUndefined();
			expect(result.crashed).toBeUndefined();
			expect(result.ok).toBe(true);
			expect(result.tests.map((t) => t.name)).toEqual(["test_ok"]);
			expect(result.leaks).toEqual([]);
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}, 90_000);

// ---------------------------------------------------------------------------
// runTests (parallel test-file execution + streamed reporting)
// ---------------------------------------------------------------------------

test("runTests lists files up front and streams each result as it lands", async () => {
	// Three fixtures (one intentionally failing). With jobs > 1 the
	// latency-bound clang/link/run steps overlap across files; every file
	// reports exactly once the moment it finishes (completion order), and
	// the aggregate result must be identical to the sequential run.
	const logs: string[] = [];
	const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
		logs.push(args.map(String).join(" "));
	});
	let parallel_ok: boolean;
	try {
		parallel_ok = await runTests("cli/test/fixtures", { jobs: 3 });
	} finally {
		spy.mockRestore();
	}
	// calc.test.nm intentionally fails two asserts.
	expect(parallel_ok).toBe(false);

	// `report_file` wraps marks and paths in ANSI colors; strip the escapes
	// so the assertions below match plain text. (The pattern is built at
	// runtime — a literal ESC in the regex trips the control-character lint.)
	const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
	const strip = (l: string) => l.replace(ansi, "");

	// The header announces the file count, then the pre-run listing names
	// every file BEFORE any result line.
	const found = logs.findIndex((l) => l.includes("Found 5 test file(s)"));
	expect(found).toBeGreaterThanOrEqual(0);
	const listing = logs
		.slice(found + 1, found + 7)
		.map(strip)
		.filter((l) => l.includes(".test.nm"))
		.map((l) => l.trim().replace(/.*fixtures\//, ""));
	expect(listing).toEqual([
		"calc.test.nm",
		"crash.test.nm",
		"equal.test.nm",
		"fileio.test.nm",
		"spawn.test.nm",
	]);

	// Every file reports exactly once (completion order), each header line
	// carrying a done/total progress counter.
	expect(logs.some((l) => strip(l).includes("[1/5]"))).toBe(true);
	expect(logs.some((l) => strip(l).includes("[5/5]"))).toBe(true);
	const reported = logs
		.filter((l) => strip(l).includes("/5]"))
		.map(strip)
		.map((l) =>
			l
				.trim()
				.replace(/.*fixtures\//, "")
				.replace(/ .*/, ""),
		);
	expect(reported.sort()).toEqual([
		"calc.test.nm",
		"crash.test.nm",
		"equal.test.nm",
		"fileio.test.nm",
		"spawn.test.nm",
	]);
}, 120_000);

// A test file next to a `src/` module (the `nomen init` layout): the joiner
// emits the src files after the test file, so the generated harness must be
// re-attributed to the test file — otherwise it lands in the last src file's
// namespace and every test call fails with "Namespace  is not imported".
test("run_test_file builds a test beside a src/ module", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-harness-src-"));
	fs.writeFileSync(path.join(dir, "package.jsonc"), '{ "name": "App", "entry": "src/main.nm" }');
	fs.mkdirSync(path.join(dir, "src"));
	fs.mkdirSync(path.join(dir, "test"));
	fs.writeFileSync(
		path.join(dir, "src", "main.nm"),
		'import System\n\npub func add = (int a, int b) => a + b\n\npub func main = (Init init) {\n\tConsole.write("\\{add(2, 2)}\\n")\n}\n',
	);
	fs.writeFileSync(
		path.join(dir, "src", "zz_last.nm"),
		"import System\n\npub func unused_helper = (out int) => 1\n",
	);
	const entry = path.join(dir, "test", "main.test.nm");
	fs.writeFileSync(
		entry,
		'import System\nimport System::Test\n\npub func test_add = (ref Tester t) {\n\tt.expect(add(2, 2) == 4, "2 + 2 should equal 4")\n}\n',
	);
	const result = await run_test_file(
		entry,
		path.resolve("core"),
		"c",
		false,
		undefined,
		false,
		dir,
	);
	expect(result.other.join("\n")).not.toMatch(/is not imported/);
	expect(result.ok).toBe(true);
	expect(result.tests.length).toBe(1);
});

describe("system_lib_fresh", () => {
	// The split-build stale system-object hazard (formerly FOLLOWUP.md): a
	// prebuilt system.o must only ever be LINKED into fresh user TUs when it was
	// built from the CURRENT System library source. A stale object (a library
	// edit the prebuild worker never rebuilt — failed worker, watch session) must
	// be treated exactly like a missing one: an error, never a slower build.

	test("prebuilt system objects are fresh after the globalSetup prebuild", () => {
		expect(current_lib_source_hash()).toMatch(/^[0-9a-f]{16}$/);
		for (const arch of ["c", "aarch64"] as const) {
			for (const audit of [true, false]) {
				expect(system_lib_fresh(arch, audit)).toBe(true);
			}
		}
	});

	test("a stale/missing library-source marker disables the split, and a warm rebuild self-heals it", async () => {
		// A copy: other workers are linking the real one.
		const copy = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-system-lib-"));
		for (const arch of ["c", "aarch64"]) {
			fs.cpSync(path.resolve("test/out/system_lib", arch), path.join(copy, arch), {
				recursive: true,
			});
		}
		const shared = set_system_lib_dir(copy);
		const plain = system_paths("c", false);
		try {
			// A marker from a DIFFERENT library state → not fresh.
			fs.writeFileSync(plain.libhash, "0123456789abcdef");
			expect(system_lib_fresh("c", false)).toBe(false);
			expect(() => require_system_lib("c", false)).toThrow("missing or out of date");

			// A missing marker (crash between the object rename and the marker
			// write) → not fresh too, never "trust the old object".
			fs.rmSync(plain.libhash, { force: true });
			expect(system_lib_fresh("c", false)).toBe(false);

			// A WARM rebuild rewrites the marker (the .hash already proved the
			// object was built from the current source) — no rebuild, split back.
			const rebuilt = await ensure_system_lib(false);
			expect(rebuilt).toBe(false);
			expect(fs.readFileSync(plain.libhash, "utf8")).toBe(current_lib_source_hash());
			expect(system_lib_fresh("c", false)).toBe(true);

			// A missing object is never fresh.
			const held = `${plain.obj}.held`;
			fs.renameSync(plain.obj, held);
			expect(system_lib_fresh("c", false)).toBe(false);
			fs.renameSync(held, plain.obj);
			expect(system_lib_fresh("c", false)).toBe(true);
		} finally {
			set_system_lib_dir(shared);
			fs.rmSync(copy, { recursive: true, force: true });
		}
	});
});

test("a test in an #if arm is run only where that arm is selected", () => {
	const source = `
#if META.platform == "linux" {
	pub func test_epoll = (ref Tester t) {}
} else {
	pub func test_kqueue = (ref Tester t) {}
}
#switch {
	case META.arch == "c" { pub func test_arch = (ref Tester t) {} }
	case META.arch == "js" { pub func test_js = (ref Tester t) {} }
	case _ { pub func test_arch = (ref Tester t) {} }
}
pub func test_plain = (ref Tester t) {}
`;
	const linux = '(META . platform == "linux")';
	const c = '(META . arch == "c")';
	const js = '(META . arch == "js")';
	const tests = extract_test_functions(source);
	expect(tests).toEqual([
		{ name: "test_epoll", when: linux },
		{ name: "test_kqueue", when: `!${linux}` },
		{ name: "test_arch", when: c },
		{ name: "test_js", when: `!${c} && ${js}` },
		{ name: "test_arch", when: `!${c} && !${js}` },
		{ name: "test_plain" },
	]);
	expect(generate_harness(tests, [])).toContain(`#if ${linux} {\n`);
});
