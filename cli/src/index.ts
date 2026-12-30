#! /usr/bin/env node
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import chokidar from "chokidar";

import { default_platform } from "../../src/build.ts";
import { C_SEMANTICS_FLAGS_STR, NO_OBJC_EXCEPTIONS } from "../../src/c_flags.ts";
import { build_program, parse_program } from "../../src/compile_program.ts";
import { format_source, type FormatOptions } from "../../src/format.ts";
import { apply_ownership_spellings } from "../../src/format_ownership.ts";
import join from "../../src/join.ts";
import { enable_library_scan_cache_for, get_library } from "../../src/lib.ts";
import { find_project_root, strip_jsonc_comments } from "../../src/packages.ts";
import type ParseResult from "../../src/types/ParseResult.ts";
import { parse_args, print_help, type Args } from "./args.ts";
import { JsonReport } from "./diagnostics_json.ts";
import { run_docs } from "./docs.ts";
import { fix_program, is_safe_fix, is_user_file } from "./fix_program.ts";
import render_errors, { error_location, render_warnings } from "./format_errors.ts";
import {
	find_bundled,
	find_bundled_audit_runtime,
	find_bundled_trace_runtime,
	run_init,
} from "./init.ts";
import { DependencyError, ensure_dependencies, install } from "./install.ts";
import { apple_link_flags } from "./link_flags.ts";
import { build_dir_for, outfile_for } from "./paths.ts";
import { runTests } from "./test.ts";
import type Config from "./types/Config.ts";

const SUPPORTED_EXTENSION = ".nm";

// Keep the System library's file scans between runs (src/lib.ts): most of
// a small program's library load is otherwise re-tokenizing it.
enable_library_scan_cache_for(import.meta.url);

type Mode = "check" | "build" | "run" | "debug";

// Strip `//` line and `/* */` block comments so a .jsonc file parses as JSON.
function parse_jsonc(text: string): any {
	return JSON.parse(strip_jsonc_comments(text));
}

/** Read the `format` options from the nearest package.jsonc above `start`. */
function load_format_options(start: string): Partial<FormatOptions> {
	let dir = fs.lstatSync(start).isDirectory() ? start : path.dirname(start);
	for (let i = 0; i < 20; i++) {
		const config_path = path.join(dir, "package.jsonc");
		if (fs.existsSync(config_path)) {
			try {
				const parsed = parse_jsonc(fs.readFileSync(config_path, "utf8"));
				if (parsed.format) return parsed.format as Partial<FormatOptions>;
			} catch {
				// ignore malformed package.jsonc and keep searching
			}
		}
		const lib_config = path.join(dir, "core", "package.jsonc");
		if (fs.existsSync(lib_config)) {
			try {
				const parsed = parse_jsonc(fs.readFileSync(lib_config, "utf8"));
				if (parsed.format) return parsed.format as Partial<FormatOptions>;
			} catch {
				// ignore
			}
		}
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return {};
}

/** Recursively collect every `.nm` file under `folder`. */
function collect_nm_files(folder: string): string[] {
	const out: string[] = [];
	for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
		const full = path.join(folder, entry.name);
		// Never reformat dependency checkouts (`.nomen/packages/`).
		if (entry.isDirectory()) {
			if (entry.name !== ".nomen") out.push(...collect_nm_files(full));
		} else if (shouldProcessFile(entry.name)) out.push(full);
	}
	return out;
}

/** Collects the diagnostics when `nomen check --json` asked for them. */
let json_report: JsonReport | undefined;

const args: Args = parse_args();
const command = args.command;

// `nomen lsp` speaks JSON-RPC on stdout and its stderr is an editor's log, so
// it skips the banner.
if (command !== "lsp") console.error("\n~ NOMEN ~\n");

try {
	// `nomen lsp` runs the language server until the client exits.
	if (command === "lsp") {
		await run_lsp();
	}

	// `nomen init <name>` scaffolds a new project under ./<name>.
	if (command === "init") {
		run_init(args.name);
		process.exit(0);
	}

	// `nomen lib-path` prints the absolute path to the System library
	// bundled with this CLI. Used by tooling (e.g. the VS Code extension)
	// to locate the standard library for projects without a local one.
	if (command === "lib-path") {
		const lib = find_bundled("core");
		if (lib) {
			process.stdout.write(lib + "\n");
			process.exit(0);
		}
		console.log("No bundled System library found alongside the CLI.");
		process.exit(1);
	}

	// `nomen install` fetches the project's dependencies at their locked
	// commits (resolving and locking any new ones); `nomen update [name]`
	// ignores the lock and moves every (or the named) dependency forward.
	if (command === "install" || command === "update") {
		const root = find_project_root(args.in ?? process.cwd());
		if (!root) {
			console.log("No package.jsonc found — run this inside a Nomen project.");
			process.exit(1);
		}
		try {
			const result = install(root, {
				update: command === "update" ? (args.name ? [args.name] : true) : false,
			});
			const count = Object.keys(result.lock.packages).length;
			for (const [name, entry] of Object.entries(result.lock.packages)) {
				const at = entry.branch ? `${entry.branch} @ ` : "";
				console.log(
					`  ${name}  ${entry.url}${entry.folder ? ` (${entry.folder})` : ""}  ${at}${entry.commit.slice(0, 12)}`,
				);
			}
			console.log(
				`\n${count} dependenc${count === 1 ? "y" : "ies"} installed` +
					(result.lock_changed ? "; package.lock.jsonc updated." : "."),
			);
			process.exit(0);
		} catch (err) {
			if (!(err instanceof DependencyError)) throw err;
			console.log(`Dependency error: ${err.message}`);
			process.exit(1);
		}
	}

	// `nomen docs` generates markdown documentation instead of compiling.
	if (command === "docs") {
		run_docs(args.in, { json: args.json });
		process.exit(0);
	}

	// `nomen test` discovers and runs every `*.test.nm` file under --in (or
	// the cwd), compiling each into a Tester harness and reporting results.
	if (command === "test") {
		if (args.trace) throw new Error("--trace works with run and build, not test");
		const root = args.in ?? process.cwd();
		// Finding nothing passes, so a path that can't hold tests must not.
		const root_stat = fs.statSync(root, { throwIfNoEntry: false });
		if (!root_stat) throw new Error("Path not found: " + root);
		if (!root_stat.isDirectory() && !root.endsWith(".test.nm")) {
			throw new Error("Not a test file (*.test.nm): " + root);
		}
		if (!ensure_dependencies(find_project_root(root))) process.exit(1);
		const filter = args.filter ? new RegExp(args.filter) : undefined;
		const arch = args.arch ?? "aarch64";
		const ok = await runTests(root, {
			arch,
			filter,
			audit: args.audit,
			audit_runtime: args.audit_runtime,
			release: args.release,
			debug: args.debug,
			jobs: args.jobs !== undefined ? parseInt(args.jobs, 10) : undefined,
		});
		process.exit(ok ? 0 : 1);
	}

	// `nomen format` re-indents and tidies every .nm file under a folder. The
	// ownership-spelling pass runs first: it is a check-adjacent rewrite
	// (parse + check, apply the structured quick fixes) that needs the type
	// information the token-level layout pass cannot see.
	if (command === "format") {
		const root = args.in ?? process.cwd();
		const format_options = load_format_options(root);
		const files = collect_nm_files(root);
		let changed = 0;
		for (const file of files) {
			let source = fs.readFileSync(file, "utf8");
			const lib_dir = resolve_lib(file);
			// Without a resolvable System library the spelling pass has nothing
			// to check against — run it lib-less; the layout pass is unaffected.
			const spellings = apply_ownership_spellings(source, {
				lib: lib_dir ? get_library(lib_dir) : undefined,
				file: path.resolve(file),
			});
			if (spellings.changed) {
				source = spellings.code;
				console.log(`Ownership fixes applied: ${file}`);
			}
			const result = format_source(source, format_options);
			if (result.unsafe) {
				console.log(`Skipped ${file}: ${result.unsafe}`);
				continue;
			}
			if (result.changed || spellings.changed) {
				if (!args.check) fs.writeFileSync(file, result.code);
				changed += 1;
				console.log(`Formatted ${file}`);
			}
		}
		console.log(`\nFormatted ${changed} of ${files.length} file(s).`);
		process.exit(0);
	}

	// `run`, `build` and `check` all start from parsed + checked source; `run`
	// also links and executes, `build` stops after linking, `check` stops after
	// checking. An unknown (or missing) command prints the help instead.
	let mode: Mode | undefined;
	if (command === "run") mode = "run";
	else if (command === "build") mode = "build";
	else if (command === "check") mode = "check";
	else if (command === "debug") mode = "debug";

	if (!mode) {
		print_help();
		process.exit(1);
	}
	if (args.fix && mode !== "check") throw new Error("--fix is only for `nomen check`");
	if (args.json && mode !== "check") {
		throw new Error("--json is only for `nomen check` and `nomen docs`");
	}
	if (args.watch && (args.fix || args.json)) {
		throw new Error(`--watch can't be combined with --${args.fix ? "fix" : "json"}`);
	}
	if (args.json) {
		// The report is the only thing on stdout.
		json_report = new JsonReport();
		console.log = console.error;
	}

	// An explicit --in wins; otherwise discover what to compile from the
	// working folder — a package.jsonc `entry`, or a lone .nm file.
	args.in = args.in ?? resolve_input();
	if (!args.in) {
		process.exit(0);
	}

	// Fetch any missing dependencies (at their locked commits) before compiling.
	if (fs.existsSync(args.in) && !ensure_dependencies(find_project_root(args.in))) {
		process.exit(1);
	}

	if (fs.existsSync(args.in)) {
		let config: Config = { arch: "aarch64", platform: default_platform() };
		// Load the config from a file
		if (args.config && fs.existsSync(args.config)) {
			config = JSON.parse(fs.readFileSync(args.config, "utf-8"));
		}
		// Overwrite with args
		if (args.arch) config.arch = args.arch as "aarch64" | "c" | "js";
		if (args.platform) config.platform = args.platform;
		if (args.lib) config.lib = args.lib;
		if (args.audit) config.audit = args.audit;
		if (args.audit_runtime) config.audit_runtime = args.audit_runtime;
		if (args.trace) config.trace = args.trace;
		if (args.release) config.release = args.release;
		if (args.debug !== undefined) config.debug = args.debug;
		// `nomen debug` always builds with debug info.
		if (mode === "debug") config.debug = true;
		if (args.fast_math) config.fast_math = args.fast_math;
		if (args.out) config.out = args.out;

		// Is the --in path a folder
		if (fs.lstatSync(args.in).isDirectory()) {
			if (args.watch) {
				watchPath(args.in, config, mode, args.program_args);
			} else {
				processFolder(args.in, config, mode, args.program_args);
			}
		} else {
			// Process the supplied file
			const extname = path.extname(args.in);
			if (shouldProcessFile(args.in)) {
				// NOTE: We get add notifications for all watched files immediately
				// TODO: Is this the case on Windows etc too?
				if (args.watch) {
					watchPath(args.in, config, mode, args.program_args);
				} else {
					processFile(args.in, config, mode, args.program_args);
				}
			} else {
				console.error("Unsupported file type: " + extname);
				process.exitCode = 1;
			}
		}
	} else {
		console.error("Path not found: " + args.in);
		process.exitCode = 1;
	}
	if (json_report) process.stdout.write(json_report.render() + "\n");
} catch (err) {
	console.error(err instanceof Error ? err.message : err);
	process.exitCode = 1;
}

/**
 * Run the compiled program with inherited stdio. A non-zero exit or a signal
 * becomes the CLI's own exit status (128 + signal number for a signal, as a
 * shell reports it). Returns whether the program succeeded.
 */
function run_program(file: string, args: string[], env = process.env): boolean {
	try {
		execFileSync(file, args, { stdio: "inherit", env });
		return true;
	} catch (err) {
		const e = err as { status?: number | null; signal?: NodeJS.Signals | null };
		if (e.signal) {
			console.error(`Program terminated by ${e.signal}`);
			process.exitCode = 128 + (os.constants.signals[e.signal] ?? 0);
		} else {
			process.exitCode = e.status || 1;
		}
		return false;
	}
}

/**
 * Serve the Language Server Protocol over stdio (see docs/EDITORS.md). Never
 * returns: the process ends when the client sends `exit` or closes stdin.
 */
async function run_lsp(): Promise<never> {
	// stdout is the JSON-RPC channel — route any stray logging to stderr.
	console.log = console.error;
	console.info = console.error;
	// The server itself lives in the top-level `lsp/` package (bundled in).
	const { start_server } = await import("nomen-lsp");
	const connection = start_server(process.stdin, process.stdout, {
		bundled_lib_dir: find_bundled("core"),
	});
	connection.onExit(() => process.exit(0));
	process.stdin.on("end", () => process.exit(0));
	process.stdin.on("close", () => process.exit(0));
	return new Promise<never>(() => {});
}

function resolve_input(): string | undefined {
	const cwd = process.cwd();

	// a) A package.jsonc with an `entry` field (the project's main file).
	const config_path = path.join(cwd, "package.jsonc");
	if (fs.existsSync(config_path)) {
		try {
			const raw = fs.readFileSync(config_path, "utf8");
			const json = strip_jsonc_comments(raw);
			const parsed = JSON.parse(json);
			if (parsed.entry) {
				return path.resolve(cwd, parsed.entry);
			}
		} catch {
			// ignore malformed package.jsonc and fall through
		}
	}

	// b) A single .nm file directly in the working folder.
	let nm_files: string[] = [];
	try {
		nm_files = fs.readdirSync(cwd).filter((f) => f.endsWith(".nm"));
	} catch {
		// unreadable working folder
	}
	if (nm_files.length === 1) {
		return path.resolve(cwd, nm_files[0]);
	}
	if (nm_files.length > 1) {
		console.log(
			`Found ${nm_files.length} .nm files in ${cwd}. Specify which to run with --in:\n  ` +
				nm_files.join("\n  "),
		);
		return undefined;
	}

	console.log(
		"Nothing to compile. Pass --in <file/folder>, or run inside a folder with a package.jsonc or a .nm file.",
	);
	return undefined;
}

function resolve_lib(file_path: string): string | undefined {
	let dir = path.dirname(path.resolve(file_path));
	for (let i = 0; i < 20; i++) {
		const config_path = path.join(dir, "package.jsonc");
		if (fs.existsSync(config_path)) {
			try {
				const raw = fs.readFileSync(config_path, "utf8");
				const json = strip_jsonc_comments(raw);
				const parsed = JSON.parse(json);
				if (parsed.imports?.System) {
					return path.resolve(dir, parsed.imports.System);
				}
			} catch {
				// ignore malformed package.jsonc and keep searching
			}
		}
		const lib_config = path.join(dir, "core", "package.jsonc");
		if (fs.existsSync(lib_config)) return path.join(dir, "core");
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	// Nothing local — fall back to the System library bundled with the CLI.
	return find_bundled("core");
}

function resolve_audit_runtime(config: Config, input_path: string): string | undefined {
	if (config.audit_runtime) {
		const explicit = path.resolve(config.audit_runtime);
		return fs.existsSync(explicit) ? explicit : undefined;
	}
	let dir = path.dirname(input_path);
	for (let i = 0; i < 20; i++) {
		const candidate = path.join(dir, "src", "audit_runtime.c");
		if (fs.existsSync(candidate)) return candidate;
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	// Neither the config nor the walk-up found it: fall back to the runtime
	// bundled with the CLI (live repo copy in the dev tree, shipped copy when
	// published) so `--audit` works outside the nomen checkout with no flag.
	return find_bundled_audit_runtime();
}

/**
 * The C compiler command. `NOMEN_CC` replaces it, for cross builds
 * (`NOMEN_CC="zig cc -target aarch64-linux-gnu.2.36"`). Without it, an AArch64
 * Linux build on another OS at least assembles for the right target; linking
 * needs a clang with a Linux sysroot.
 */
function c_compiler(arch: string, platform: string): { command: string; cross: boolean } {
	const custom = process.env.NOMEN_CC;
	if (custom) return { command: custom, cross: true };
	if (arch === "aarch64" && platform === "linux" && process.platform !== "linux") {
		return { command: "clang --target=aarch64-linux-gnu", cross: true };
	}
	return { command: "clang", cross: false };
}

function compile_audit_runtime(
	config: Config,
	input_path: string,
	buildDir: string,
	cc: string,
): string {
	const runtime_src = resolve_audit_runtime(config, input_path);
	if (!runtime_src) {
		throw new Error(
			"Audit enabled but audit_runtime.c was not found. Pass --audit-runtime <path/to/audit_runtime.c>.",
		);
	}
	const audit_obj = path.join(buildDir, "audit_runtime.o");
	// Under --trace it reports allocations to the trace runtime, and keeps its
	// own findings to itself unless --audit asked for them.
	let defines = "";
	if (config.trace) defines += " -DNOMEN_TRACE_RUNTIME";
	if (config.trace && !config.audit) defines += " -DNOMEN_AUDIT_QUIET";
	// `zig cc` (a NOMEN_CC) would add sanitizer calls that a release link lacks.
	execSync(`${cc}${defines} -fno-sanitize=undefined -c ${runtime_src} -o ${audit_obj}`);
	return audit_obj;
}

function compile_trace_runtime(buildDir: string, cc: string): string {
	const runtime_src = find_bundled_trace_runtime();
	if (!runtime_src) throw new Error("trace_runtime.c was not found alongside the CLI.");
	const trace_obj = path.join(buildDir, "trace_runtime.o");
	execSync(`${cc} -O2 -c "${runtime_src}" -o "${trace_obj}"`);
	return trace_obj;
}

function watchPath(p: string, config: Config, mode: Mode, program_args: string[]) {
	chokidar.watch(p).on("all", (event, filePath) => {
		if (shouldProcessFile(filePath)) {
			processFile(filePath, config, mode, program_args);
		}
	});
}

function processFolder(folder: string, config: Config, mode: Mode, program_args: string[]) {
	const dir = fs.opendirSync(folder);
	let dirent;
	while ((dirent = dir.readSync()) !== null) {
		if (shouldProcessFile(dirent.name)) {
			processFile(path.join(folder, dirent.name), config, mode, program_args);
			// @ts-ignore
			let _ = fs.watch;
		}
	}
	dir.closeSync();
}

function shouldProcessFile(filename: string) {
	return path.extname(filename) === SUPPORTED_EXTENSION;
}

/** `nomen check --fix`: write the safe fixes, and return the check that follows. */
function apply_safe_fixes(
	input: string,
	lib_dir: string | undefined,
	check: (source: string) => ParseResult,
): ParseResult {
	const { parsed, applied, undone, files } = fix_program(input, check, (f) =>
		is_user_file(f, lib_dir),
	);
	for (const [file, text] of files) fs.writeFileSync(file, text);
	json_report?.add_fixed(applied);
	for (const { diagnostic, title, source } of applied) {
		console.log(`Fixed ${error_location(source, diagnostic)}: ${title}`);
	}
	for (const { diagnostic, title, source } of undone) {
		console.log(`Undid ${error_location(source, diagnostic)}: ${title} (it led to another error)`);
	}
	const left = [...parsed.errors, ...parsed.warnings].filter((d) => d.quick_fix);
	const signatures = left.filter((d) => !is_safe_fix(d.quick_fix)).length;
	if (signatures) {
		console.log(
			`${signatures} more ${signatures === 1 ? "fix changes" : "fixes change"} a signature, so apply ${signatures === 1 ? "it" : "them"} yourself (see --json)`,
		);
	}
	return parsed;
}

function processFile(filename: string, config: Config, mode: Mode, program_args: string[]) {
	console.log("Processing", filename);

	const arch = config.arch || "aarch64";
	const platform = config.platform || default_platform();
	if (config.trace && arch === "js") {
		throw new Error("--trace needs a native build; for JS, use `node --cpu-prof`");
	}

	const resolved = path.resolve(filename);
	if (!config.lib) {
		config.lib = resolve_lib(resolved);
	}

	let startTime = performance.now();

	// Compile the file the user named (or the discovered entry). `join`
	// resolves its imports relative to its own folder and gathers the
	// project's module declarations, so an explicitly-passed `--in` is never
	// silently replaced by the `package.jsonc` `entry`.
	const input = join(resolved, config.lib);
	const library = config.lib ? get_library(config.lib) : undefined;
	// The checker skips the System library bodies nothing in the program
	// names; build_program compiles again in full should the build still
	// reach one (src/compile_program.ts).
	const parse_options = { arch, platform };
	const parsed = args.fix
		? apply_safe_fixes(input, config.lib, (source) =>
				parse_program(source, library, resolved, parse_options),
			)
		: parse_program(input, library, resolved, parse_options);

	let errors = parsed.errors;

	if (json_report) {
		json_report.add(parsed.source, errors, parsed.warnings);
		if (errors.length) process.exitCode = 1;
		return;
	}

	if (errors.length) {
		console.error(render_errors(parsed.source, errors));
		process.exitCode = 1;
		return;
	}

	// Warnings come out of the parse/check phase, so every mode reports them.
	if (parsed.warnings.length) console.log(render_warnings(parsed.source, parsed.warnings));

	// `check` stops after parsing and checking — no building, linking or running.
	if (mode === "check") {
		const checkTime = performance.now();
		console.log(`Checked in ${(checkTime - startTime).toFixed(2)}ms`);
		return;
	}

	const basename = path.basename(filename, ".nm");
	// Output lives in the project's `build/` — `build/test` for *.test.nm —
	// unless an explicit --out names the linked binary.
	const buildDir = build_dir_for(resolved, filename.endsWith(".test.nm"));
	const ext =
		arch === "js"
			? ".mjs"
			: arch === "aarch64"
				? ".s"
				: platform === "macos" || platform === "ios"
					? ".m"
					: ".c";
	const codefile = path.join(buildDir, basename + ext);

	// Debug info (docs/DEBUGGING.md) is on by default for non-release builds.
	const debug = config.debug ?? !config.release;
	const built = build_program(parsed, input, library, resolved, parse_options, {
		arch,
		platform,
		audit: config.audit,
		trace: !!config.trace,
		optimize: config.release,
		fast_math: config.fast_math,
		local_labels: true,
		debug: debug ? { generated_file: codefile } : undefined,
	});
	if (!built.result) {
		console.error(render_errors(built.parsed.source, built.parsed.errors));
		process.exitCode = 1;
		return;
	}
	const result = built.result;

	if (result.errors && result.errors.length > 0) {
		console.error(render_errors(built.parsed.source, result.errors));
		process.exitCode = 1;
		return;
	}

	// The JS backend emits a self-contained ESM module; `run` executes it with
	// Node instead of compiling and linking a native binary.
	if (arch === "js") {
		if (!fs.existsSync(buildDir)) fs.mkdirSync(buildDir, { recursive: true });
		const jsfile = codefile;
		let js_code = result.code;
		if (result.source_map) {
			const map_file = jsfile + ".map";
			fs.writeFileSync(map_file, result.source_map);
			js_code += `\n//# sourceMappingURL=${path.basename(map_file)}\n`;
		}
		fs.writeFileSync(jsfile, js_code);
		console.log(`Created ${jsfile} in ${(performance.now() - startTime).toFixed(2)}ms`);
		if (mode === "run") {
			if (!run_program(process.env.NODE ?? "node", [jsfile, ...program_args])) return;
			console.log(`Completed in ${(performance.now() - startTime).toFixed(2)}ms`);
		}
		if (mode === "debug") {
			// Pause on the first line; attach Chrome DevTools or VS Code to the
			// printed inspector URL. The source map points back at the .nm files.
			run_program(process.env.NODE ?? "node", [
				"--inspect-brk",
				"--enable-source-maps",
				jsfile,
				...program_args,
			]);
		}
		return;
	}
	if (!fs.existsSync(buildDir)) {
		fs.mkdirSync(buildDir, { recursive: true });
	}
	const headerfile = path.join(buildDir, "main.h");
	const outfile = outfile_for(resolved, filename.endsWith(".test.nm"), config.out);
	if (!fs.existsSync(path.dirname(outfile))) {
		fs.mkdirSync(path.dirname(outfile), { recursive: true });
	}
	fs.writeFileSync(headerfile, result.headers);
	fs.writeFileSync(codefile, result.code);

	let companionfile: string | undefined;
	if (result.companion) {
		const comp_ext = platform === "macos" || platform === "ios" ? ".m" : ".c";
		companionfile = path.join(buildDir, basename + "_companion" + comp_ext);
		fs.writeFileSync(companionfile, result.companion);
	}

	const compileTime = performance.now();
	console.log(`Created ${codefile} in ${(compileTime - startTime).toFixed(2)}ms`);
	console.log("");

	// `build` links the executable but does not run it; `run` links and runs.
	startTime = performance.now();

	const { command: cc, cross } = c_compiler(arch, platform);
	// The audit runtime is linked under --audit, and also whenever the
	// program references it: `Tester.audit_count` (System::Test) has a raw
	// body calling `nomen_audit_count`, so a Tester-using program run without
	// --audit still needs the (inert) counter object at link time.
	const needs_audit_runtime =
		config.audit || config.trace || result.code.includes("nomen_audit_count");
	const audit_obj = needs_audit_runtime
		? compile_audit_runtime(config, resolved, buildDir, cc)
		: undefined;
	let link_inputs = codefile;
	if (companionfile) link_inputs += ` ${companionfile}`;
	if (audit_obj) link_inputs += ` ${audit_obj}`;
	const trace_obj = config.trace ? compile_trace_runtime(buildDir, cc) : undefined;
	if (trace_obj) link_inputs += ` ${trace_obj}`;
	const framework_flags = apple_link_flags(platform, result)
		.map((flag) => ` ${flag}`)
		.join("");
	// Linux keeps the math functions, and older glibc `openpty`, outside libc.
	let lib_flags = platform === "linux" ? " -lm -lutil" : "";
	// A panic in the library unwinds to its caller. Clang links the unwinder by itself.
	if (platform === "linux" && /\bzig\b/.test(cc)) lib_flags += " -lunwind";
	// Release mode compiles the C (and aarch64 companion C) with -O3,
	// matching the optimized builds other toolchains produce by default
	// (cargo --release is opt-level 3).
	// The aarch64 .s itself is assembled verbatim — its optimizations are
	// the codegen passes enabled via `optimize` above.
	const opt_flags = config.release ? " -O3" : "";
	// Dead-strip on macOS: the aarch64 companion carries the whole fiber, pool and
	// kqueue runtime, and without stripping every binary binds its ~70 imports at
	// launch (about 0.25 ms per process). The generated .s has no
	// .subsections_via_symbols, so it stays one atom and is kept whole.
	const strip_flags = process.platform === "darwin" && !cross ? " -Wl,-dead_strip" : "";
	try {
		if (debug) {
			// Debug info (docs/DEBUGGING.md): compile each source to an object
			// in the build folder with `-g`, then link. The objects stay put,
			// so lldb/gdb read the DWARF straight from them (on macOS through
			// the binary's debug map) — no per-build dsymutil pass. The
			// aarch64 .s carries DWARF 4 records, so its line table must be
			// DWARF 4 too. The C backend's `#line`s carry no column, and the
			// columns clang would record are the generated C's, so C debug
			// info is line-only.
			const objects: string[] = [];
			for (const source of [codefile, companionfile]) {
				if (!source) continue;
				const object = source.replace(/\.[^./]+$/, ".o");
				const dwarf =
					source !== codefile ? "" : arch === "aarch64" ? " -gdwarf-4" : " -gno-column-info";
				const objc = source.endsWith(".m") ? ` ${NO_OBJC_EXCEPTIONS}` : "";
				execSync(
					`${cc}${C_SEMANTICS_FLAGS_STR}${opt_flags}${objc} -g${dwarf} -c ${source} -o ${object}`,
				);
				objects.push(object);
			}
			if (audit_obj) objects.push(audit_obj);
			if (trace_obj) objects.push(trace_obj);
			// A stale bundle from an older one-step `-g` link would shadow the
			// debug map with mismatched DWARF.
			fs.rmSync(outfile + ".dSYM", { recursive: true, force: true });
			execSync(
				`${cc}${opt_flags}${strip_flags} -o ${outfile} ${objects.join(" ")}${framework_flags}${lib_flags}`,
			);
		} else {
			execSync(
				`${cc}${C_SEMANTICS_FLAGS_STR}${opt_flags}${strip_flags} -o ${outfile} ${link_inputs}${framework_flags}${lib_flags}`,
			);
		}
	} catch {
		// clang has already printed its diagnostics to stderr.
		console.error(`Failed to compile or link ${codefile}`);
		process.exitCode = 1;
		return;
	}

	if (mode === "build") {
		const buildTime = performance.now();
		console.log(`Built ${outfile} in ${(buildTime - startTime).toFixed(2)}ms`);
		return;
	}

	// `run` executes the linked binary, forwarding any program args that
	// followed a bare `--` on the nomen command line. execFileSync runs the
	// binary directly (no shell), so the args are passed as real argv without
	// shell-escaping concerns.
	// `debug` launches lldb on the linked binary, forwarding program args.
	if (mode === "debug") {
		const debugger_bin = process.env.NOMEN_DEBUGGER ?? "lldb";
		console.log(`Debugging ${outfile} with ${debugger_bin}`);
		// gdb spells "the rest is the program's argv" as `--args`.
		const separator = path.basename(debugger_bin).startsWith("gdb") ? "--args" : "--";
		run_program(debugger_bin, [separator, outfile, ...program_args]);
		return;
	}

	if (mode === "run") {
		// The report goes to the program as NOMEN_TRACE; without one, whatever
		// the caller's environment says stands.
		const env =
			typeof config.trace === "string"
				? { ...process.env, NOMEN_TRACE: config.trace }
				: process.env;
		if (!run_program(outfile, program_args, env)) return;

		const runTime = performance.now();
		console.log("");
		console.log("");
		console.log(`Completed in ${(runTime - startTime).toFixed(2)}ms`);
	}
}
