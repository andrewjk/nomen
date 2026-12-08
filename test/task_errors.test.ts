import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// A spawned fallible function (`out T ! E` / `out ! E`) hands its Result to
// the Task: `.result()` yields it composed with Cancelled (the waiting task
// may be cancelled first), and the caller handles it like any other Result.
// The spawn forms that would drop it unseen are compile errors, the same rule
// a discarded direct call meets.

const fetch_decl = `
error FetchError {
	case notfound
}

func fetch = (int n, out int ! FetchError) {
	if n == 0 {
		return .notfound
	}
	return n + 1
}
`;

describe("fallible tasks", () => {
	test("a Coroutine's Result propagates with ! and coalesces with !!", async () => {
		const input = `
import System
${fetch_decl}
func run = (int n, out int ! FetchError, Cancelled) {
	var t = Coroutine(fetch(n)).start()
	const r = t.result()!
	return r
}

pub func main = () {
	Console.write_line("\\{run(41) !! 0}")
	Console.write_line("\\{run(0) !! 99}")
}
`;
		await build_and_check_output(input, "task_error_coroutine_result", "42\n99\n", true);
	});

	test("a unit-result task fails into try/catch", async () => {
		const input = `
import System

error SaveError {
	case full
}

func save = (int n, out ! SaveError) {
	if n == 0 {
		return .full
	}
}

func run = (int n, out ! SaveError, Cancelled) {
	var t = Thread(save(n)).start()
	t.result()!
}

pub func main = () {
	try run(0) catch {
		case .full { Console.write_line("full") }
		case .cancelled { Console.write_line("cancelled") }
	}
	try run(1) catch {
		case .full { Console.write_line("unexpected") }
		case .cancelled { Console.write_line("cancelled") }
	}
	Console.write_line("done")
}
`;
		await build_and_check_output(input, "task_error_unit_result", "full\ndone\n", true);
	});

	test("closure-form and nursery spawns carry the Result too", async () => {
		const input = `
import System
${fetch_decl}
pub func main = () {
	var base = 41
	var t = Thread(() => fetch(base)).start()
	Console.write_line("\\{t.result() !! 0}")
	async pool {
		var u = pool.start(Thread(fetch(0)))
		Console.write_line("\\{u.result() !! 99}")
	}
}
`;
		await build_and_check_output(input, "task_error_closure_nursery", "42\n99\n", true);
	});

	test("a payload-less enum result crosses the task boundary", async () => {
		const input = `
import System

enum Color {
	case red
	case green
}

func pick = (int n, out Color) {
	if n == 0 {
		return .red
	}
	return .green
}

pub func main = () {
	var t = Thread(pick(1)).start()
	if (t.result() !! .red) == .green {
		Console.write_line("green")
	}
}
`;
		await build_and_check_output(input, "task_enum_result", "green\n", true);
	});
});

describe("dropping a fallible task's error", () => {
	const save_decl = `
error SaveError {
	case full
}

func save = (int n, out ! SaveError) {
	if n == 0 {
		return .full
	}
}
`;
	const discarded =
		"The task's UnitResult<SaveError> result is discarded; keep the Task and handle `.result()` (or `var _ = …` to ignore it)";

	const errors_of = (body: string): string[] =>
		parse_with_imports(save_decl + body).errors.map((e) => e.message);

	test("a statement .start() is an error", () => {
		expect(errors_of(`pub func main = () {\n\tThread(save(0)).start()\n}`)).toEqual([discarded]);
	});

	test("a bare start inside an async block is an error", () => {
		expect(
			errors_of(`pub func main = () {\n\tasync {\n\t\tCoroutine(save(0)).start()\n\t}\n}`),
		).toEqual([discarded]);
	});

	test("a statement pool.start(...) is an error", () => {
		expect(
			errors_of(`pub func main = () {\n\tasync pool {\n\t\tpool.start(Thread(save(0)))\n\t}\n}`),
		).toEqual([discarded]);
	});

	test(".detach() is an error", () => {
		expect(errors_of(`pub func main = () {\n\tCoroutine(save(0)).detach()\n}`)).toEqual([
			"`.detach()` discards the task's UnitResult<SaveError> result; use `.start()` and handle `.result()` instead",
		]);
	});

	test("keeping the Task, or discarding it deliberately, is fine", () => {
		expect(
			errors_of(`pub func main = () {
	var t = Thread(save(0)).start()
	try t.result() catch {
		case .full { Console.write_line("full") }
		case .cancelled { Console.write_line("cancelled") }
	}
	var _ = Coroutine(save(1)).start()
}`),
		).toEqual([]);
	});

	test("an infallible task still starts as a statement", () => {
		expect(
			errors_of(
				`func work = (int n) {\n}\n\npub func main = () {\n\tThread(work(0)).start()\n\tCoroutine(work(1)).detach()\n}`,
			),
		).toEqual([]);
	});
});

// A kept fallible Task whose error is never read: the handle's #destroy
// arms a watch, and the future's last release stops the program if the
// task failed and nothing read the Result. `discard()` (and `var _ =`) opt
// out; a cancelled task is never reported.
describe("unread task errors", () => {
	const save_decl = `
error SaveError {
	case full
}

func save = (int n, out ! SaveError) {
	if n == 0 {
		return .full
	}
}

func calc = (int n, out int ! SaveError) {
	if n == 0 {
		return .full
	}
	return n
}
`;

	for (const arch of ["c", "aarch64"] as const) {
		test(`a failed task whose error is never read aborts (${arch})`, async () => {
			const input = `
import System
${save_decl}
pub func main = () {
	var t = Thread(save(0)).start()
	t.wait()
	Console.write_line("waited")
}
`;
			let failed = false;
			try {
				await build_and_check_output(input, `task_error_unread_${arch}`, "waited\n", true, {
					audit: false,
					arches: [arch],
				});
			} catch (e) {
				failed = true;
				const err = e as { stderr?: string; message?: string };
				const text = (err.stderr ?? "") + (err.message ?? "");
				expect(text).toContain("its error was never read");
			}
			expect(failed).toBe(true);
		});
	}

	test("reading, discarding, succeeding or cancelling never reports", async () => {
		const input = `
import System
${save_decl}
pub func main = () {
	var a = Thread(calc(0)).start()
	const ra = a.result() !! 7
	Console.write_line("\\{ra}")
	var _ = Thread(save(0)).start()
	var c = Coroutine(calc(0)).start()
	c.discard()
	c.wait()
	var d = Thread(calc(5)).start()
	d.wait()
	var e = Thread(save(0)).start()
	e.cancel()
	e.wait()
	Console.write_line("done")
}
`;
		await build_and_check_output(input, "task_error_unread_ok", "7\ndone\n", true);
	});
});
