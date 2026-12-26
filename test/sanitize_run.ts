/**
 * npm run test:sanitize [-- [--address | --thread] [filter ...]]
 *
 * Runs the output tests under AddressSanitizer, then the concurrency tests
 * under ThreadSanitizer (see test/sanitize.ts). A filter keeps the test files
 * whose path contains it. Takes the shared test lock itself. Exits 1 if any
 * program was reported, or if the run stopped before its tests.
 *
 * A failed test with no report is listed but isn't a finding: a few tests expect
 * a crash or a message that the sanitizer changes.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { REPORTS_DIR, type Sanitizer } from "./sanitize";
import { with_test_lock } from "./test_lock";

const RESULTS = path.join(REPORTS_DIR, "..", "results.json");

/** Test files that build programs through the shared harness. */
const USES_HARNESS =
	/\b(output_batch|build_and_check_output|check_output|run_cached|run_snippet_cases)\(/;
/** Programs with more than one thread or coroutine. */
const CONCURRENT = /\basync\b[^\n]*\{|\bThread\(|\bCoroutine\b|\bChannel\b|\bLocked\b|\bAtomic\b/;

function test_files(san: Sanitizer, filters: string[]): string[] {
	return fs
		.readdirSync("test", { recursive: true, encoding: "utf8" })
		.filter((f) => f.endsWith(".test.ts") && !f.startsWith("out/"))
		.map((f) => path.join("test", f))
		.filter((f) => filters.length === 0 || filters.some((x) => f.includes(x)))
		.filter((f) => {
			const text = fs.readFileSync(f, "utf8");
			return USES_HARNESS.test(text) && (san === "address" || CONCURRENT.test(text));
		})
		.sort();
}

/** The reports of one run, grouped by the sanitizer's own summary line. */
function read_reports(san: Sanitizer): Map<string, string[]> {
	const dir = path.join(REPORTS_DIR, san);
	const groups = new Map<string, string[]>();
	for (const file of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
		const text = fs.readFileSync(path.join(dir, file), "utf8");
		const summaries = text.match(/^SUMMARY: .*$/gm) ?? [`(no summary) ${text.slice(0, 200)}`];
		for (const summary of new Set(summaries)) {
			// Paths and addresses differ between programs with the same fault.
			const key = summary.replace(/\S*\/([^/\s]+)/g, "$1").replace(/0x[0-9a-f]+/g, "0x…");
			groups.set(key, [...(groups.get(key) ?? []), path.join(dir, file)]);
		}
	}
	return groups;
}

interface Results {
	testResults: { assertionResults: { status: string; fullName: string }[] }[];
}

/** What the run's tests did; none passed if it stopped before them. */
function read_results(): { passed: number; failed: string[] } {
	if (!fs.existsSync(RESULTS)) return { passed: 0, failed: [] };
	const results = JSON.parse(fs.readFileSync(RESULTS, "utf8")) as Results;
	const tests = results.testResults.flatMap((file) => file.assertionResults);
	return {
		passed: tests.filter((t) => t.status === "passed").length,
		failed: tests.filter((t) => t.status === "failed").map((t) => t.fullName),
	};
}

async function run(san: Sanitizer, filters: string[]): Promise<boolean> {
	const files = test_files(san, filters);
	if (files.length === 0) {
		console.log(`${san}: no matching test files`);
		return true;
	}
	fs.rmSync(path.join(REPORTS_DIR, san), { recursive: true, force: true });
	fs.mkdirSync(path.join(REPORTS_DIR, san), { recursive: true });
	fs.rmSync(RESULTS, { force: true });
	console.log(`${san}: ${files.length} test files`);
	// Not spawnSync: a stopped run must still be able to let go of the lock.
	const tests = spawn(
		"node_modules/.bin/vp",
		[
			"test",
			"run",
			...files,
			"--testTimeout",
			"300000",
			"--reporter=default",
			"--reporter=json",
			`--outputFile.json=${RESULTS}`,
		],
		{
			stdio: "inherit",
			// Every program runs: a saved pass would hide the report it made last time.
			env: { ...process.env, NOMEN_SANITIZE: san, NOMEN_TEST_RERUN: "1" },
		},
	);
	const stop = () => tests.kill();
	process.once("exit", stop);
	await new Promise<void>((resolve, reject) => {
		tests.once("error", reject);
		tests.once("exit", () => resolve());
	});
	process.off("exit", stop);
	const reports = read_reports(san);
	for (const [summary, where] of reports) {
		console.log(`\n${summary}\n  ${where.length} program(s): ${where.slice(0, 5).join("\n  ")}`);
	}
	const verdict = reports.size ? `${reports.size} kind(s) of report` : "no reports";
	const { passed, failed } = read_results();
	if (failed.length) {
		console.log(`\nfailed, with or without a report:\n  ${failed.join("\n  ")}`);
	}
	console.log(`\n${san}: ${verdict}; ${passed} tests passed, ${failed.length} failed`);
	if (passed === 0) console.log(`${san}: no test passed, so this run says nothing`);
	return reports.size === 0 && passed > 0;
}

const args = process.argv.slice(2);
const unknown = args.find((a) => a.startsWith("-") && a !== "--address" && a !== "--thread");
if (unknown) {
	console.error(`unknown option ${unknown}; expected --address, --thread or a file filter`);
	process.exit(2);
}
const filters = args.filter((a) => !a.startsWith("-"));
if (filters.length > 0 && test_files("address", filters).length === 0) {
	console.error(`no test file that builds programs matches ${filters.join(", ")}`);
	process.exit(2);
}
const only = args.filter((a) => a.startsWith("-"));
const wanted = (san: Sanitizer) => only.length === 0 || only.includes(`--${san}`);
const ok = await with_test_lock(async () => {
	let clean = true;
	for (const san of ["address", "thread"] as const) {
		if (wanted(san) && !(await run(san, filters))) clean = false;
	}
	return clean;
});
process.exit(ok ? 0 : 1);
