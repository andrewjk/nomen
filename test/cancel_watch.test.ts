import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A cancelled task that never checks
// Task.current_cancelled() never finishes. The runtime's cancel watchdog
// turns the hang of whatever waits for it into a report naming the task,
// after NOMEN_CANCEL_GRACE_MS (set short here; the programs inherit it).
process.env.NOMEN_CANCEL_GRACE_MS = "300";

// A bounded `for` loop gets no cancellation checkpoint (a `while` would
// unwind by itself — docs/CANCEL_UNWIND.md), so this one runs on, cancelled.
const spin_decl = `
func spin = (int n, out int) {
	var i = n
	for k of 0..2000000000000 {
		i = (i + k) % 1000
	}
	return i
}
`;

async function expect_report(input: string, name: string, arch: "c" | "aarch64") {
	let failed = false;
	try {
		await build_and_check_output(input, name, "", true, { audit: false, arches: [arch] });
	} catch (e) {
		failed = true;
		const err = e as { stderr?: string; message?: string };
		const text = (err.stderr ?? "") + (err.message ?? "");
		expect(text).toContain("task 'spin' was cancelled but has not stopped");
	}
	expect(failed).toBe(true);
}

describe("stuck cancellation report", () => {
	for (const arch of ["c", "aarch64"] as const) {
		test(`a thread waiting on a cancelled spinning task (${arch})`, async () => {
			const input = `
import System
${spin_decl}
pub func main = () {
	var t = Thread(spin(1)).start()
	t.cancel()
	t.wait()
}
`;
			await expect_report(input, `cancel_watch_thread_${arch}`, arch);
		});

		test(`a coroutine's nursery joining a timed-out spinning task (${arch})`, async () => {
			const input = `
import System
${spin_decl}
func outer = (int n) {
	async(timeout = 50) {
		Thread(spin(n)).start()
	}
}

pub func main = () {
	var o = Coroutine(outer(1)).start()
	o.wait()
}
`;
			await expect_report(input, `cancel_watch_fiber_${arch}`, arch);
		});
	}

	test("a task that checks its cancellation is never reported", async () => {
		const input = `
import System

func polite = (int n, out int) {
	var i = n
	while !Task.current_cancelled() {
		i = (i + 1) % 1000
	}
	return i
}

pub func main = () {
	var p = Coroutine(polite(1)).start()
	p.cancel()
	p.wait()
	async(timeout = 20) {
		Thread(polite(2)).start()
	}
	Time.sleep_ms(400)
	Console.write_line("stopped")
}
`;
		await build_and_check_output(input, "cancel_watch_polite", "stopped\n", true);
	});
});
