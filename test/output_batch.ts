import { exec } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import { expect, test } from "vite-plus/test";

import build, { build_needs_objc, default_platform } from "../src/build";
import build_and_check_output, { shadows_system } from "./build_and_check_output";
import { compiler_source_hash } from "./build_cache";
import { ensure_audit_obj } from "./check_output";
import { parse_program } from "./parse_with_imports";
import { postprocess_macos, postprocess_macos_for_user } from "./postprocess";
import {
	load_system_fn_names,
	current_lib_source_hash,
	load_system_struct_names,
	object_content_hash,
	system_lib_fresh,
	system_paths,
} from "./system_lib";

const execPromise = util.promisify(exec);

// PROTOTYPE: one program per test file instead of one per test.
//
// Each `batch.test(title, input, name, expected)` registers an ordinary vitest
// test and records its body. The first test to run builds ONE program per
// native backend holding every recorded body as its own function
// (`func __t_3 = () { ...body... }`), with a `main` that runs the function
// named by the NOMEN_TEST environment variable. Each test then runs that
// binary as its own process — so crashes, exit codes and the leak audit stay
// per test — and checks its own stdout.
//
// Per-test costs this removes: a parse+check of the appended System library,
// a link, and macOS's first-launch scan of a fresh binary (~250 ms; a later
// launch of the same binary is cached by content).
//
// If the shared program fails to compile, every test falls back to the
// ordinary per-test path, so a broken test reports its own error.

type Arch = "aarch64" | "c" | "js";
const NATIVE: Arch[] = ["aarch64", "c"];

interface Entry {
	input: string;
	name: string;
	js: boolean;
}

interface Built {
	/** The command that runs the program (the test index goes in NOMEN_TEST). */
	run: string;
	folder: string;
	/** Test index → this program's function index (the JS program holds only
	 *  the tests that ask for JS). */
	slots: Map<number, number>;
}

export interface BatchOptions {
	/** Also run the test on the JS backend. */
	js?: boolean;
}

export function output_batch(key: string) {
	const entries: Entry[] = [];
	const built = new Map<Arch, Promise<Built | undefined>>();

	const get_built = (arch: Arch): Promise<Built | undefined> => {
		let p = built.get(arch);
		if (!p) {
			p = build_batch(key, arch, entries).catch((e) => {
				console.warn(`[output_batch] ${key}/${arch} failed to build: ${e?.message ?? e}`);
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
			const js = !!options.js;
			entries.push({ input, name, js });
			test(title, async () => {
				const arches = js ? [...NATIVE, "js" as Arch] : NATIVE;
				const programs = await Promise.all(arches.map(get_built));
				if (programs.some((p) => !p)) {
					// The shared program didn't build: this test takes the
					// ordinary per-test path, which reports its own error.
					await build_and_check_output(input, name, expected, false, { js });
					return;
				}
				for (const program of programs) await run_one(program!, index, expected);
			});
		},
	};
}

/** The shared program's source: one function per test, picked by NOMEN_TEST. */
function batch_source(entries: Entry[], slots: Map<number, number>): string {
	const parts = ["import System"];
	const indices = [...slots.keys()];
	for (const i of indices) parts.push(`func __t_${i} = () {\n${entries[i].input}\n}`);
	parts.push(`pub func main = () {`);
	parts.push(`\tconst which = Env.get("NOMEN_TEST") ?? ""`);
	parts.push(`\tswitch {`);
	for (const i of indices) parts.push(`\t\tcase which == "${i}" {\n\t\t\t__t_${i}()\n\t\t}`);
	parts.push(`\t}`, `}`, ``);
	return parts.join("\n");
}

/** Build the shared program for one backend; undefined if it doesn't compile. */
async function build_batch(key: string, arch: Arch, entries: Entry[]): Promise<Built | undefined> {
	const audit = true;
	const slots = new Map<number, number>();
	entries.forEach((e, i) => {
		if (arch !== "js" || e.js) slots.set(i, i);
	});
	const source = batch_source(entries, slots);
	const folder = path.resolve("test", "out", arch, `_batch_${key}`);
	fs.mkdirSync(folder, { recursive: true });

	// Warm runs reuse the built program when nothing that shapes it changed:
	// the program text, the compiler, the System library and its objects.
	const run_file = arch === "js" ? path.join(folder, "main.mjs") : path.join(folder, "main.out");
	const run = arch === "js" ? `node "${run_file}"` : `ulimit -c 0 && "${run_file}"`;
	const cache_key = crypto
		.createHash("sha256")
		.update(source)
		.update(arch)
		.update(compiler_source_hash())
		.update(current_lib_source_hash())
		.update(arch === "js" ? "" : (object_content_hash(arch, audit) ?? ""))
		.update(fs.existsSync("src/audit_runtime.c") ? fs.readFileSync("src/audit_runtime.c") : "")
		.digest("hex");
	const key_file = path.join(folder, ".batch_key");
	if (
		fs.existsSync(run_file) &&
		fs.existsSync(key_file) &&
		fs.readFileSync(key_file, "utf8") === cache_key
	) {
		return { run, folder, slots };
	}
	fs.rmSync(key_file, { force: true });
	const save = (built: Built): Built => {
		fs.writeFileSync(key_file, cache_key);
		return built;
	};

	const parsed = parse_program(source, { arch });
	if (parsed.errors.length) {
		throw new Error(`compile errors: ${parsed.errors.map((e) => e.message).join("; ")}`);
	}
	if (arch === "js") {
		const result = build(parsed.root, { arch: "js" });
		if (result.errors?.length) throw new Error(`build errors: ${JSON.stringify(result.errors)}`);
		const codefile = path.join(folder, "main.mjs");
		fs.writeFileSync(codefile, result.code);
		return save({ run, folder, slots });
	}
	const split =
		!build_needs_objc(parsed.root, default_platform()) &&
		!shadows_system(parsed.root) &&
		system_lib_fresh(arch as "aarch64" | "c", audit);
	const options = { arch: arch as "aarch64" | "c", audit };
	const result = split
		? build(parsed.root, {
				...options,
				emit_mode: "user",
				system_struct_names: load_system_struct_names(),
			})
		: build(parsed.root, options);
	if (result.errors?.length) throw new Error(`build errors: ${JSON.stringify(result.errors)}`);

	const system = system_paths(arch as "aarch64" | "c", audit);
	let code =
		arch === "aarch64" && split
			? postprocess_macos_for_user(result.code, audit, load_system_fn_names())
			: postprocess_macos(result.code, audit, arch);
	const ext = arch === "aarch64" ? ".s" : process.platform === "darwin" ? ".m" : ".c";
	const codefile = path.join(folder, `main${ext}`);
	const outfile = path.join(folder, "main.out");
	if (result.headers) fs.writeFileSync(path.join(folder, "main.h"), result.headers);
	if (arch === "c" && split && fs.existsSync(system.h)) {
		fs.copyFileSync(system.h, path.join(folder, "system.h"));
	}
	fs.writeFileSync(codefile, code);
	const audit_obj = await ensure_audit_obj();
	let links = "";
	if (split && fs.existsSync(system.obj)) links += ` ${system.obj}`;
	if (split && arch === "aarch64" && fs.existsSync(system.companion)) {
		links += ` ${system.companion}`;
	}
	if (audit_obj) links += ` ${audit_obj}`;
	const steps: string[] = [];
	let objects = "";
	if (result.companion) {
		// The companion carries the runtime support (futures, I/O waits).
		const comp_ext = process.platform === "darwin" ? ".m" : ".c";
		const companion = path.join(folder, `main_companion${comp_ext}`);
		fs.writeFileSync(companion, result.companion);
		steps.push(`clang -c ${companion} -o ${folder}/main_companion.o`);
		objects += ` ${folder}/main_companion.o`;
	}
	if (arch === "aarch64") {
		steps.push(`clang -c -x assembler ${codefile} -o ${folder}/main.o`);
		steps.push(`clang ${folder}/main.o${objects}${links} -o ${outfile}`);
	} else {
		steps.push(`clang -o ${outfile} ${codefile}${objects}${links}`);
	}
	const cmd = steps.join(" && ");
	await execPromise(cmd, { maxBuffer: 10 * 1024 * 1024 });
	return save({ run, folder, slots });
}

/** Run test `index` from the shared binary and check its output. */
async function run_one(program: Built, index: number, expected: string): Promise<void> {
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
			env: { ...process.env, NOMEN_TEST: String(program.slots.get(index)) },
			maxBuffer: 10 * 1024 * 1024,
			// A backend bug can turn a program into an infinite loop.
			timeout: 60_000,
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
}
