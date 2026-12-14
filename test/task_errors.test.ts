import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import parse_with_imports from "./parse_with_imports.ts";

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

describe("task_anon_error", () => {
	// A task whose function has an anonymous error set (`! [.a, .b]`) can't join
	// its errors with `Cancelled` (anonymous sets don't compose), so `result()`
	// returns the function's whole Result as its value: `t.result()!` is an
	// `int ! [.missing, .slow]`. On aarch64 a declaration from that `!` stored the
	// inner Result's ADDRESS instead of copying it (garbage tag and payload).
	describe("unwrapping a Result whose value is an enum with data", () => {
		test("a task with an anonymous error set hands back its Result", async () => {
			const input = `
import System

func fetch = (int id, out int ! [.missing, .slow]) {
	if id == 0 {
		return .missing
	}
	return id * 10
}

func load = (int id, out int ! Cancelled) {
	var t = Coroutine(fetch(id)).start()
	const r = t.result()!
	return r !! -1
}

func reload = (int id, out int ! Cancelled) {
	var t = Coroutine(fetch(id)).start()
	var r = t.result()!
	var u = Coroutine(fetch(id + 1)).start()
	r = u.result()!
	return r !! -1
}

pub func main = () {
	Console.write_line("\\{load(4) !! 0} \\{load(0) !! 0} \\{reload(4) !! 0}")
}
`;
			await build_and_check_output(input, "task_anon_error", "40 -1 50\n", true, {
				audit: true,
				js: true,
			});
		});

		test("const x = f()! keeps an enum-with-data value", async () => {
			const input = `
import System

enum Shape {
	case dot
	case circle(int radius)
}

error ShapeError {
	case bad
}

func make = (int r, out Shape ! ShapeError) {
	if r < 0 {
		return ShapeError.bad
	}
	return Shape.circle(r)
}

func area = (int r, out int ! ShapeError) {
	const s = make(r)!
	match s {
		case .dot {
			return 0
		}
		case .circle(radius) {
			return radius * radius * 3
		}
	}
}

pub func main = () {
	Console.write_line("\\{area(2) !! -1} \\{area(-1) !! -1}")
}
`;
			await build_and_check_output(input, "result_unwrap_enum_value", "12 -1\n", true, {
				audit: true,
				js: true,
			});
		});
	});
});

describe("task_struct_result", () => {
	// A Thread whose function returns a STRUCT: the spawn trampoline named the
	// result by its bare typedef (`Pair`), which the aarch64 companion spells
	// `nm_Pair` (clang: "must use 'struct' tag"), and a GENERIC result
	// (`Cell<int>`) instantiated `Task<Cell>` — dropping the type arguments —
	// so both backends named a `struct Cell` that doesn't exist. The result is
	// now named by its mono struct tag and `Task<T>` keeps `T`'s arguments.
	test("a struct-typed Task result", async () => {
		await build_and_check_output(
			`import System

struct Pair {
	var int a
	var int b
}

struct Cell<T> {
	var T v
}

func make_pair = (int n, out Pair) {
	return Pair(n, n * 2)
}

func make_cell = (int n, out Cell<int>) {
	return Cell<int>(n + 1)
}

pub func main = () {
	var t = Thread(make_pair(3)).start()
	const p = t.result() !! return
	var u = Thread(() => make_pair(5)).start()
	const q = u.result() !! return
	var v = Thread(make_cell(7)).start()
	const c = v.result() !! return
	Console.write_line("\\{p.a} \\{p.b} \\{q.a} \\{q.b} \\{c.v}")
}
`,
			"task_struct_result",
			"3 6 5 10 8\n",
			true,
			{ js: true, audit: true },
		);
	});

	// A generic System container result: `Buffer<float>` emitted a bare
	// `Buffer` (no such struct) on both backends.
	test("a Buffer<float> Task result", async () => {
		await build_and_check_output(
			`import System

func make_buf = (int n, mv out Buffer<float>) {
	var b = Buffer<float>()
	b.alloc_float(n)
	if 0 < b.cap {
		b.store_float(0, 1.5)
	}
	return b
}

pub func main = () {
	var t = Thread(make_buf(4)).start()
	const b = t.result() !! return
	if 0 < b.cap {
		Console.write_line("\\{b.load_float(0) == 1.5} \\{b.cap}")
	}
}
`,
			"task_buffer_result",
			"true 4\n",
			true,
			{ js: true, audit: true },
		);
	});

	// The aarch64 companion's typedef must match the aarch64 layout, since its
	// spawn trampoline copies the result struct by value. It wrote a fixed-array
	// field as one element (no length header, no inline elements) and dropped a
	// nullable field's `_has` flag, so the typedef was smaller than the struct
	// and the copy into the result cell overran it (a bus error or segfault).
	test("a Task result with fixed-array and nullable fields", async () => {
		await build_and_check_output(
			`import System

struct Band {
	var lo = 0
	var float[4] vals = [0.0, 0.0, 0.0, 0.0]
}

struct Inner {
	var int a
	var int b
}

struct Holder {
	var int? x
	var Inner? inner
	var int y
}

func make_band = (int lo, out Band) {
	var b = Band()
	b.lo = lo
	b.vals.set(3, 2.5)
	return b
}

func make_holder = (int v, out Holder) {
	return Holder(v, Inner(v, v + 1), v * 3)
}

pub func main = () {
	var tb = Thread(make_band(7)).start()
	const b = tb.result() !! return
	var th = Thread(make_holder(4)).start()
	const h = th.result() !! return
	Console.write_line("\\{b.lo} \\{b.vals.at(3) == 2.5} \\{h.x ?? -1} \\{h.inner?.b ?? -1} \\{h.y}")
}
`,
			"task_layout_result",
			"7 true 4 5 12\n",
			true,
			{ js: true, audit: true },
		);
	});
});
