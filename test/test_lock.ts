import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** Run `body` holding the test lock every worktree shares (AGENTS.md,
 *  "Running Tests"): waits for any other run, and always lets go. */
export async function with_test_lock<T>(body: () => T | Promise<T>): Promise<T> {
	const git_dir = execFileSync("git", ["rev-parse", "--git-common-dir"], { encoding: "utf8" });
	const lock = path.join(path.resolve(git_dir.trim()), "nomen-full-test.lock");
	for (let waited = false; ; waited = true) {
		try {
			fs.mkdirSync(lock);
			break;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
			if (!waited) console.log(`waiting for the test lock (${lock})`);
			await sleep(5000);
		}
	}
	const release = () => fs.rmSync(lock, { recursive: true, force: true });
	const stop = () => {
		release();
		process.exit(130);
	};
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	try {
		return await body();
	} finally {
		release();
		process.off("SIGINT", stop);
		process.off("SIGTERM", stop);
	}
}
