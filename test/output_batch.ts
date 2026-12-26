import { exec } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import { expect, test } from "vite-plus/test";

import build, { build_needs_objc, default_platform } from "../src/build";
import build_and_check_output, {
	shadows_system,
	system_type_names,
} from "./build_and_check_output";
import { compiler_source_hash } from "./build_cache";
import { ensure_audit_obj, OBJC_RE } from "./check_output";
import parse_with_imports, { parse_program, parse_raw } from "./parse_with_imports";
import { postprocess_macos, postprocess_macos_for_user } from "./postprocess";
import {
	built_key,
	forget_program,
	load_outputs,
	program_key,
	rerun_all,
	save_outputs,
	save_program,
	toolchain_id,
} from "./program_cache";
import { sanitize_flags, sanitized_object, sanitizer, sanitizer_env } from "./sanitize";
import {
	load_system_fn_names,
	current_lib_source_hash,
	load_system_struct_names,
	object_content_hash,
	require_system_lib,
	system_paths,
} from "./system_lib";

const execPromise = util.promisify(exec);

// PROTOTYPE: one program per test file instead of one per test.
//
// Each `batch.test(title, input, name, expected)` registers an ordinary vitest
// test and records its body. The first test to run builds ONE program per
// native backend holding every recorded body as its own function
// (`func batch_test_3 = () { ...body... }` — no leading underscore: the C
// backend reads `_`-prefixed type names, which a nested struct's would be,
// as compiler-internal), with a `main` that runs the function
// named by the NOMEN_TEST environment variable. Each test then runs that
// binary as its own process — so crashes, exit codes and the leak audit stay
// per test — and checks its own stdout.
//
// A program whose generated code hasn't changed since it last passed is neither
// built nor run again (program_cache.ts).
//
// Per-test costs this removes: a parse+check of the appended System library,
// a link, and macOS's first-launch scan of a fresh binary (~250 ms; a later
// launch of the same binary is cached by content).
//
// A test whose code doesn't compile inside the shared program (its errors
// land in its own lines) is dropped from it and takes the ordinary per-test
// path; the rest of the file stays shared. If errors can't be pinned to
// tests, every test falls back. The test then FAILS, saying why: a fallback
// costs every run its own build (and a broken shared program costs every test
// in the file one), so it should be fixed, in the compiler or by marking the
// test `alone` with a comment saying why. NOMEN_BATCH_STRICT=0 turns the
// failures off.
//
// A whole program (`raw`: its own imports, types and `main`) is nested in
// its test function, with its `main` called at the end.

type Arch = "aarch64" | "c" | "js";
const NATIVE: Arch[] = ["aarch64", "c"];

interface Entry {
	input: string;
	name: string;
	js: boolean;
	raw: boolean;
}

interface Built {
	/** The command that runs the program (the test index goes in NOMEN_TEST). */
	run: string;
	folder: string;
	/** Test index → this program's function index (the JS program holds only
	 *  the tests that ask for JS). */
	slots: Map<number, number>;
	/** What the binary was built from (program_cache.ts). */
	key: string;
	/** The stdout of the tests that already passed with this binary. */
	outputs: Map<number, string>;
}

/**
 * The first test to run waits for the whole file's shared program to build,
 * which passed the global 60s in a cold, loaded full run. (A program that hangs
 * is still stopped after 60s, by the run's own limit.)
 */
const BATCH_TIMEOUT = 180_000;

export interface BatchOptions {
	/** Also run the test on the JS backend. */
	js?: boolean;
	/** `input` is a whole program (imports, declarations and `main`). */
	raw?: boolean;
	/** The test's own timeout. */
	timeout?: number;
	/** Build this test as its own program (with a comment saying why). */
	alone?: boolean;
	/** Any other `build_and_check_output` option (`audit: false`, `arches`,
	 *  `platform`, …): the shared program can't honour it, so a test that
	 *  sets one runs alone with its options intact. */
	[option: string]: unknown;
}

/** How many times a shared program is rebuilt without the tests that broke it. */
const MAX_EXCLUDE_ROUNDS = 6;

export function output_batch(key: string) {
	const entries: Entry[] = [];
	const built = new Map<Arch, Promise<Built | undefined>>();
	// Tests dropped from the shared program (on any backend): they run alone.
	const excluded = new Set<number>();
	// Tests that run alone on purpose (`alone`, a per-test option, a whole
	// program that reads `init`); any other exclusion is a failure.
	const intended = new Set<number>();
	// Why a test was dropped from the shared program.
	const reasons = new Map<number, string>();
	// Why a backend's shared program failed to build.
	const build_errors = new Map<Arch, string>();

	const get_built = (arch: Arch): Promise<Built | undefined> => {
		let p = built.get(arch);
		if (!p) {
			p = build_batch(key, arch, entries, excluded, reasons).catch((e) => {
				const message = String(e?.message ?? e);
				build_errors.set(arch, message);
				console.warn(`[output_batch] ${key}/${arch} failed to build: ${message}`);
				return undefined;
			});
			built.set(arch, p);
		}
		return p;
	};

	return {
		test(
			title: string,
			input: string,
			name: string,
			expected: string,
			options: BatchOptions = {},
		): void {
			const index = entries.length;
			const { js: js_option, raw: raw_option, timeout, audit, alone, ...extra } = options;
			const js = !!js_option;
			const raw = !!raw_option;
			entries.push({ input, name, js, raw });
			const solo_options = audit === false ? { ...extra, audit } : extra;
			if (alone || Object.keys(solo_options).length > 0) {
				excluded.add(index);
				intended.add(index);
			}
			// The shared program has no `Init` to hand a test's `main`, so its
			// `(Init init)` becomes `()` (batch_source); a program that reads
			// `init` runs alone.
			if (raw && INIT_MAIN.test(input) && (input.match(INIT_USE) ?? []).length > 1) {
				excluded.add(index);
				intended.add(index);
			}
			test(title, { timeout: timeout ?? BATCH_TIMEOUT }, async () => {
				// A sanitizer run (test/sanitize.ts) covers the C backend only.
				const arches: Arch[] = sanitizer() ? ["c"] : js ? [...NATIVE, "js"] : NATIVE;
				const programs = await Promise.all(arches.map(get_built));
				if (programs.some((p) => !p) || excluded.has(index)) {
					// Not in the shared program: this test takes the ordinary
					// per-test path, which reports its own error. Unless it runs
					// alone on purpose (or NOMEN_BATCH_STRICT=0), it then fails
					// for falling back.
					await build_and_check_output(input, name, expected, raw, { js, ...solo_options });
					if (process.env.NOMEN_BATCH_STRICT === "0") return;
					const failed = arches.find((a) => build_errors.has(a));
					if (failed) {
						throw new Error(
							`the shared "${key}" program failed to build on ${failed}, so every test ` +
								`in the file built alone: ${build_errors.get(failed)}`,
						);
					}
					if (!intended.has(index)) {
						throw new Error(
							`dropped from the shared "${key}" program: ${reasons.get(index) ?? "see the warning above"}. ` +
								`Fix the cause, or pass { alone: true } with a comment saying why.`,
						);
					}
					return;
				}
				for (const program of programs) await run_one(program!, index, expected);
			});
		},
	};
}

/** A whole program's `main` taking the startup `Init`. */
const INIT_MAIN = /^([ \t]*(?:pub\s+)?func main = )\(Init init\)/m;
/** A mention of `init` (the signature's own counts as one; `#init` doesn't). */
const INIT_USE = /(?<![#\w])init\b/g;
const IMPORT_LINE = /^import\s+\S.*$/gm;

/**
 * The shared program's source: one function per test, picked by NOMEN_TEST.
 * `lines` maps each test to its line range (1-based, inclusive), so compile
 * errors can be pinned to the test that caused them.
 */
function batch_source(
	entries: Entry[],
	slots: Map<number, number>,
): { source: string; lines: Map<number, [number, number]> } {
	const indices = [...slots.keys()];
	// A whole program's imports move to the top of the shared program.
	const imports = new Set(["import System"]);
	for (const i of indices) {
		if (!entries[i].raw) continue;
		for (const m of entries[i].input.match(IMPORT_LINE) ?? []) imports.add(m.trim());
	}
	const parts = [...imports];
	let line = parts.length + 1;
	const lines = new Map<number, [number, number]>();
	for (const i of indices) {
		const e = entries[i];
		const body = e.raw
			? `${e.input.replace(IMPORT_LINE, "").replace(INIT_MAIN, "$1()")}\nmain()`
			: e.input;
		const text = `func batch_test_${i} = () {\n${body}\n}`;
		const count = text.split("\n").length;
		lines.set(i, [line, line + count - 1]);
		line += count;
		parts.push(text);
	}
	parts.push(`pub func main = () {`);
	parts.push(`\tconst which = Env.get("NOMEN_TEST") ?? ""`);
	parts.push(`\tswitch {`);
	for (const i of indices) parts.push(`\t\tcase which == "${i}" {\n\t\t\tbatch_test_${i}()\n\t\t}`);
	parts.push(`\t}`, `}`, ``);
	return { source: parts.join("\n"), lines };
}

/** The tests whose lines hold every error, or undefined if any error is outside them. */
function blame(
	errors: { line?: number }[],
	lines: Map<number, [number, number]>,
): Set<number> | undefined {
	const culprits = new Set<number>();
	for (const e of errors) {
		const hit = [...lines].find(([, [a, b]]) => e.line !== undefined && e.line >= a && e.line <= b);
		if (!hit) return undefined;
		culprits.add(hit[0]);
	}
	return culprits;
}

/** Build the shared program for one backend; undefined if it doesn't compile. */
async function build_batch(
	key: string,
	arch: Arch,
	entries: Entry[],
	excluded: Set<number>,
	reasons: Map<number, string>,
): Promise<Built | undefined> {
	const audit = true;
	const slots = new Map<number, number>();
	entries.forEach((e, i) => {
		if ((arch !== "js" || e.js) && !excluded.has(i)) slots.set(i, i);
	});
	const { source } = batch_source(entries, slots);
	const san = sanitizer();
	const folder = path.resolve("test", "out", arch, `_batch_${key}${san ? `_${san}` : ""}`);
	fs.mkdirSync(folder, { recursive: true });
	// The shared program's source, for debugging a failing test in it.
	fs.writeFileSync(path.join(folder, "main.nm"), source);

	// Warm runs reuse the built program when nothing that shapes it changed:
	// the program text, the compiler, the System library and its objects.
	const run_file = arch === "js" ? path.join(folder, "main.mjs") : path.join(folder, "main.out");
	const run = arch === "js" ? `node "${run_file}"` : `ulimit -c 0 && "${run_file}"`;
	const cache_key = crypto
		.createHash("sha256")
		.update(source)
		.update(arch)
		.update(toolchain_id())
		.update(sanitize_flags())
		.update(compiler_source_hash())
		.update(current_lib_source_hash())
		.update(arch === "js" ? "" : (object_content_hash(arch, audit) ?? ""))
		.update(fs.existsSync("src/audit_runtime.c") ? fs.readFileSync("src/audit_runtime.c") : "")
		.digest("hex");
	// The key file records the cache key, the tests the build dropped, and why.
	const key_file = path.join(folder, ".batch_key");
	const program = (built_from: string): Built => ({
		run,
		folder,
		slots,
		key: built_from,
		outputs: load_outputs(folder, built_from),
	});
	const last_built = fs.existsSync(run_file) && !rerun_all() ? built_key(folder) : undefined;
	if (last_built && fs.existsSync(key_file)) {
		const [saved_key, dropped = "", saved_reasons = "{}"] = fs
			.readFileSync(key_file, "utf8")
			.split("\n");
		if (saved_key === cache_key) {
			const why = JSON.parse(saved_reasons) as Record<string, string>;
			for (const i of dropped.split(",").filter(Boolean).map(Number)) {
				excluded.add(i);
				slots.delete(i);
				if (why[i]) reasons.set(i, why[i]);
			}
			return program(last_built);
		}
	}
	fs.rmSync(key_file, { force: true });
	const dropped = new Set<number>();
	const drop = (i: number, why: string) => {
		dropped.add(i);
		excluded.add(i);
		slots.delete(i);
		reasons.set(i, `${why} (${arch})`);
	};
	const save = (built: Built): Built => {
		const why = Object.fromEntries([...dropped].map((i) => [i, reasons.get(i) ?? ""]));
		fs.writeFileSync(key_file, `${cache_key}\n${[...dropped].join(",")}\n${JSON.stringify(why)}`);
		return built;
	};

	// Compile; drop the tests whose lines hold the errors and try again. A
	// whole program (`raw`) alone is parsed with `allow_user_raw` (parse_raw),
	// so the shared program holding one is too.
	// A test's own types are local to its `batch_test_N`. One named like a
	// System type (`Cell`) is labelled apart from it (`batch_test_N_Cell`):
	// the split build links the prebuilt System object, which declares every
	// System type, used or not.
	const allow_user_raw = [...slots.keys()].some((i) => entries[i].raw);
	const reserved_type_names = arch === "js" ? undefined : system_type_names();
	const parse_shared = (text: string, options: { skip_dead_library?: boolean } = {}) =>
		parse_program(text, { arch, allow_user_raw, reserved_type_names, ...options });
	let parsed = parse_shared(source);
	for (let round = 0; parsed.errors.length; round++) {
		const { lines } = batch_source(entries, slots);
		const culprits = round < MAX_EXCLUDE_ROUNDS ? blame(parsed.errors, lines) : undefined;
		if (!culprits || culprits.size === 0 || culprits.size === slots.size) {
			throw new Error(`compile errors: ${parsed.errors.map((e) => e.message).join("; ")}`);
		}
		for (const i of culprits) {
			const [a, b] = lines.get(i)!;
			const own = parsed.errors.filter((e) => e.line !== undefined && e.line >= a && e.line <= b);
			const messages = [...new Set(own.map((e) => e.message))].slice(0, 3).join("; ");
			drop(i, `its code doesn't compile inside a function: ${messages}`);
		}
		parsed = parse_shared(batch_source(entries, slots).source);
	}
	// One test that needs a whole-program build (a GUI/ObjC test, or one
	// declaring a type that shadows a System type) would make the whole
	// shared program one: System compiled in, nothing pruned (a 46-test
	// program: 50,000 lines of asm). Find those tests and run them alone.
	// Only a FILE-SCOPE type shadows System's: a test's own types are
	// labelled apart from System's (above), so they share the program.
	if (arch !== "js" && slots.size > 1) {
		const whole = (root: typeof parsed.root): boolean =>
			build_needs_objc(root, default_platform()) || shadows_system(root, true);
		if (whole(parsed.root)) {
			const culprits = [...slots.keys()].filter((i) => {
				const e = entries[i];
				const alone = e.raw ? parse_raw(e.input, { arch }) : parse_with_imports(e.input, { arch });
				return alone.errors.length === 0 && whole(alone.root);
			});
			if (culprits.length > 0 && culprits.length < slots.size) {
				for (const i of culprits) {
					drop(i, "it needs a whole-program build (ObjC/GUI, or a type shadowing System's)");
				}
				parsed = parse_shared(batch_source(entries, slots).source);
				if (parsed.errors.length) {
					throw new Error(`compile errors: ${parsed.errors.map((e) => e.message).join("; ")}`);
				}
			}
		}
	}
	if (arch === "js") {
		const result = build(parsed.root, { arch: "js" });
		if (result.errors?.length) throw new Error(`build errors: ${JSON.stringify(result.errors)}`);
		const js_key = program_key([result.code]);
		if (js_key !== last_built) {
			forget_program(folder);
			fs.writeFileSync(run_file, result.code);
			save_program(folder, js_key);
		}
		return save(program(js_key));
	}
	const split =
		!build_needs_objc(parsed.root, default_platform()) &&
		!shadows_system(parsed.root, true) &&
		require_system_lib(arch as "aarch64" | "c", audit);
	const options = { arch: arch as "aarch64" | "c", audit };
	const build_checked = () =>
		split
			? build(parsed.root, {
					...options,
					emit_mode: "user",
					system_struct_names: load_system_struct_names(),
				})
			: build(parsed.root, options);
	let result = build_checked();
	// The build reached a library body the check skipped: start again from a
	// full check, as compile_program does.
	if (result.skipped_reached) {
		parsed = parse_shared(batch_source(entries, slots).source, { skip_dead_library: false });
		result = build_checked();
	}
	if (result.errors?.length) throw new Error(`build errors: ${JSON.stringify(result.errors)}`);

	const system = system_paths(arch as "aarch64" | "c", audit);
	let code =
		arch === "aarch64" && split
			? postprocess_macos_for_user(result.code, audit, load_system_fn_names())
			: postprocess_macos(result.code, audit, arch);
	const ext = arch === "aarch64" ? ".s" : process.platform === "darwin" ? ".m" : ".c";
	const codefile = path.join(folder, `main${ext}`);
	const outfile = path.join(folder, "main.out");
	const audit_obj = await ensure_audit_obj();
	let links = "";
	if (split && fs.existsSync(system.obj)) links += ` ${sanitized_object(system)}`;
	if (split && arch === "aarch64" && fs.existsSync(system.companion)) {
		links += ` ${system.companion}`;
	}
	if (audit_obj) links += ` ${audit_obj}`;
	const steps: string[] = [];
	let objects = "";
	const comp_ext = process.platform === "darwin" ? ".m" : ".c";
	const companion = path.join(folder, `main_companion${comp_ext}`);
	if (result.companion) {
		// The companion carries the runtime support (futures, I/O waits).
		steps.push(`clang${sanitize_flags()} -c ${companion} -o ${folder}/main_companion.o`);
		objects += ` ${folder}/main_companion.o`;
	}
	// The Apple frameworks, when the program uses ObjC (a test that imports
	// System::Controls gets the event-loop runtime in its companion): the
	// same test check_output applies to a test built alone.
	const uses_objc =
		OBJC_RE.test(code) ||
		OBJC_RE.test(result.headers || "") ||
		(!!result.companion && OBJC_RE.test(result.companion));
	const frameworks =
		process.platform === "darwin" && uses_objc
			? " -framework CoreGraphics -framework Foundation -framework AppKit -lobjc"
			: "";
	if (arch === "aarch64") {
		steps.push(`clang -c -x assembler ${codefile} -o ${folder}/main.o`);
		steps.push(`clang ${folder}/main.o${objects}${links} -o ${outfile}${frameworks}`);
	} else {
		steps.push(`clang${sanitize_flags()} -o ${outfile} ${codefile}${objects}${links}${frameworks}`);
	}
	const cmd = steps.join(" && ");
	// The same code as last time: the binary is already here, and so are the
	// outputs of the tests that passed with it.
	const built_from = program_key([
		cmd,
		code,
		result.headers,
		result.companion,
		split ? object_content_hash(arch as "aarch64" | "c", audit) : "",
	]);
	if (built_from === last_built) return save(program(built_from));
	forget_program(folder);
	if (result.headers) fs.writeFileSync(path.join(folder, "main.h"), result.headers);
	if (arch === "c" && split && fs.existsSync(system.h)) {
		fs.copyFileSync(system.h, path.join(folder, "system.h"));
	}
	fs.writeFileSync(codefile, code);
	if (result.companion) fs.writeFileSync(companion, result.companion);
	await execPromise(cmd, { maxBuffer: 10 * 1024 * 1024 });
	save_program(folder, built_from);
	return save(program(built_from));
}

/** Run test `index` from the shared binary and check its output. A test that
 *  already passed with this binary isn't run again. */
async function run_one(program: Built, index: number, expected: string): Promise<void> {
	const passes = (stdout: string): boolean => stdout.substring(0, expected.length) === expected;
	const saved = program.outputs.get(index);
	if (saved !== undefined && passes(saved)) return;
	const rundir = path.join(
		program.folder,
		`run-${process.pid}-${crypto.randomBytes(6).toString("hex")}`,
	);
	fs.mkdirSync(rundir, { recursive: true });
	let stdout = "";
	let stderr = "";
	try {
		const run = await execPromise(program.run, {
			cwd: rundir,
			env: {
				...process.env,
				...sanitizer_env(`${path.basename(program.folder)}-${index}`),
				NOMEN_TEST: String(program.slots.get(index)),
			},
			maxBuffer: 10 * 1024 * 1024,
			// A backend bug can turn a program into an infinite loop.
			timeout: sanitizer() ? 150_000 : 60_000,
		});
		stdout = run.stdout;
		stderr = run.stderr;
	} finally {
		fs.rmSync(rundir, { recursive: true, force: true });
	}
	if (stderr.includes("error:")) expect(stderr).toBeFalsy();
	expect(stdout).not.toContain("LEAK:");
	expect(stdout).not.toContain("AUDIT-STALE-FREE:");
	expect(stdout.substring(0, expected.length)).toBe(expected);
	program.outputs.set(index, stdout);
	save_outputs(program.folder, program.key, program.outputs);
}
