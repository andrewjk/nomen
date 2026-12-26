import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import { C_SEMANTICS_FLAGS } from "../src/c_flags";

/**
 * Sanitizer runs: `npm run test:sanitize` (test/sanitize_run.ts) runs the
 * ordinary output tests with NOMEN_SANITIZE set, and the harness then builds
 * each program with the C backend under AddressSanitizer or ThreadSanitizer.
 * They find what the checker wrongly accepted: a read of freed memory often
 * still prints the right answer, so the ordinary run passes.
 *
 * Not seen: a read past `length` but inside a list's spare capacity, and
 * anything only the aarch64 backend gets wrong.
 *
 * The verdict comes from the reports the sanitizer writes to REPORTS_DIR,
 * not from the test: a test that expects its program to abort would swallow
 * one.
 */
export type Sanitizer = "address" | "thread";

export const REPORTS_DIR = path.resolve("test", "out", "sanitize", "reports");

export function sanitizer(): Sanitizer | undefined {
	const value = process.env.NOMEN_SANITIZE;
	if (!value) return undefined;
	if (value === "address" || value === "thread") return value;
	throw new Error(`NOMEN_SANITIZE is "${value}"; expected "address" or "thread"`);
}

/** The clang flags of a sanitizer run (with a leading space), or "". */
export function sanitize_flags(): string {
	const san = sanitizer();
	return san ? ` -fsanitize=${san} -O1 -g -fno-omit-frame-pointer` : "";
}

/** The environment that sends a program's reports to REPORTS_DIR. */
export function sanitizer_env(name: string): Record<string, string> {
	const san = sanitizer();
	if (!san) return {};
	const log = path.join(REPORTS_DIR, san, name.replace(/[^\w.-]/g, "_"));
	return san === "address"
		? {
				// Leaks are the audit runtime's job; LeakSanitizer isn't on macOS.
				ASAN_OPTIONS: `log_path=${log}:abort_on_error=0:exitcode=99:detect_leaks=0:detect_stack_use_after_return=1`,
			}
		: { TSAN_OPTIONS: `log_path=${log}:abort_on_error=0:exitcode=99:halt_on_error=0` };
}

/** A prebuilt System object and the source it came from (`system_paths`). */
type SystemPaths = { obj: string; src: string };

const objects = new Map<string, string>();

/** The instrumented copy of a prebuilt System object, compiled by
 *  `build_sanitized_objects` before the tests start. */
export function sanitized_object({ obj, src }: SystemPaths): string {
	const san = sanitizer();
	if (!san) return obj;
	const known = objects.get(obj);
	if (known) return known;
	const file = object_path(src, san);
	if (!fs.existsSync(file)) throw new Error(`no ${san} build of ${obj}: run npm run test:sanitize`);
	objects.set(obj, file);
	return file;
}

/** Where the instrumented object goes, keyed on its source and its headers. */
function object_path(src: string, san: Sanitizer): string {
	const h = crypto.createHash("sha256").update(sanitize_flags()).update(C_SEMANTICS_FLAGS.join());
	const dir = path.dirname(src);
	for (const file of [src, path.join(dir, "main.h")]) h.update(fs.readFileSync(file));
	const variant = `${path.basename(path.dirname(dir))}_${path.basename(dir)}`;
	return path.resolve("test/out/sanitize", `${variant}_${san}_${h.digest("hex").slice(0, 16)}.o`);
}

/** Compile the instrumented System objects (once, before any test). */
export async function build_sanitized_objects(systems: SystemPaths[]): Promise<void> {
	const san = sanitizer();
	if (!san) return;
	fs.mkdirSync(path.resolve("test/out/sanitize"), { recursive: true });
	await Promise.all(
		systems.map(async ({ src }) => {
			const target = object_path(src, san);
			if (fs.existsSync(target)) return;
			const flags = [...C_SEMANTICS_FLAGS, ...sanitize_flags().trim().split(" ")];
			const tmp = `${target}.tmp.${process.pid}`;
			await util.promisify(execFile)("clang", [...flags, "-c", src, "-o", tmp], {
				maxBuffer: 10 * 1024 * 1024,
			});
			fs.renameSync(tmp, target);
		}),
	);
}
