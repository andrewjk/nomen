import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * The compiled-program cache behind `output_batch` (check_output keeps its own
 * for a program built alone, by the same rules).
 *
 * Most compiler edits leave most programs' generated code as it was, and code
 * that hasn't changed can't behave differently. So a binary and the stdout of
 * its tests are keyed on what was GENERATED, not on the compiler that
 * generated it: a cold run still compiles every program, but only calls clang
 * and runs the tests whose code changed.
 *
 * The key holds everything that decides what the binary does: the generated
 * text, the clang command, the prebuilt System object, and the tools.
 * NOMEN_TEST_RERUN=1 builds and runs every program anyway.
 */

/** Bump when the harness changes what it builds or how it runs it. */
const VERSION = "1";

const KEY_FILE = ".output_key";
const OUTPUTS_FILE = ".outputs.json";

/** Whether NOMEN_TEST_RERUN asks for every program to be built and run. */
export function rerun_all(): boolean {
	return process.env.NOMEN_TEST_RERUN === "1";
}

let tools: string | undefined;

/** The versions of what builds and runs a test program. */
export function toolchain_id(): string {
	tools ??= [
		execFileSync("clang", ["--version"], { encoding: "utf8" }),
		process.version,
		process.platform,
		process.arch,
	].join("\n");
	return tools;
}

export function program_key(parts: (string | null | undefined)[]): string {
	// JSON, so that text can't move from one part to the next unnoticed.
	return crypto
		.createHash("sha256")
		.update(JSON.stringify([VERSION, toolchain_id(), ...parts.map((p) => p ?? null)]))
		.digest("hex");
}

/** The key of the binary in `folder`, or undefined if there isn't a whole one. */
export function built_key(folder: string): string | undefined {
	try {
		return fs.readFileSync(path.join(folder, KEY_FILE), "utf8");
	} catch {
		return undefined;
	}
}

/** Call before building in `folder`: an interrupted build must not look finished. */
export function forget_program(folder: string): void {
	fs.rmSync(path.join(folder, KEY_FILE), { force: true });
	fs.rmSync(path.join(folder, OUTPUTS_FILE), { force: true });
}

/** Call once the binary in `folder` is built. */
export function save_program(folder: string, key: string): void {
	write_atomic(path.join(folder, KEY_FILE), key);
}

/** The stdout of each test that passed with the program `key`, by test index. */
export function load_outputs(folder: string, key: string): Map<number, string> {
	if (rerun_all()) return new Map();
	try {
		const saved = JSON.parse(fs.readFileSync(path.join(folder, OUTPUTS_FILE), "utf8")) as {
			key: string;
			outputs: [number, string][];
		};
		return new Map(saved.key === key ? saved.outputs : []);
	} catch {
		return new Map();
	}
}

/** Only outputs that passed their test may be saved: a bad run must run again. */
export function save_outputs(folder: string, key: string, outputs: Map<number, string>): void {
	write_atomic(path.join(folder, OUTPUTS_FILE), JSON.stringify({ key, outputs: [...outputs] }));
}

function write_atomic(file: string, data: string): void {
	const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
	fs.writeFileSync(tmp, data);
	fs.renameSync(tmp, file);
}
