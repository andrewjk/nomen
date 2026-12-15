import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("generic_function_args");

// Generic free functions over spawnables and other generic structs — the
// shapes a library `Task.race` needs. Each of these used to fail to check,
// miscompile, or crash.

const slow = `
func slow = (int ms, int v, out int) {
	for i of 0..ms {
		if Task.current_cancelled() {
			return -1
		}
		var _ = Task.sleep_ms(1)
	}
	return v
}
`;

describe("generic function arguments", () => {
	// A parameter whose type argument is itself generic (`List<Coroutine<T>>`)
	// binds T at any depth; the body's other `List<...>` keeps its own
	// arguments (it used to be rewritten to the parameter's instantiation).
	batch.test(
		"nested type arguments bind T",
		`import System
${slow}
func race<T> = (mv List<Coroutine<T>> jobs, out T ! Cancelled) {
	var tasks = List<Task<T>>()
	for i of 0..jobs.length {
		ref j = jobs.at(i)
		tasks.push(j.start())
	}
	var winner = -1
	while winner < 0 {
		for i of 0..tasks.length {
			ref t = tasks.at(i)
			if winner < 0 && t.is_done() {
				winner = i
			}
		}
		if winner < 0 {
			Task.sleep_ms(1)!
		}
	}
	for i of 0..tasks.length {
		if i != winner {
			ref t = tasks.at(i)
			t.cancel()
			t.wait()
		}
	}
	for i of 0..tasks.length {
		if i == winner {
			ref w = tasks.at(i)
			return w.result()!
		}
	}
	return Cancelled.cancelled
}

pub func main = () {
	var jobs = List<Coroutine<int>>()
	for k of 0..5 {
		jobs.push(Coroutine(slow(300 - k * 60, k)))
	}
	const v = race(mv jobs) !! 0
	Console.write("winner: \\{v}")
}
`,
		"generic_args_nested_race",
		"winner: 4",
		// TODO: drop `audit: false` once a `mv List<Coroutine<T>>` parameter
		// started through `ref` elements stops leaking (FOLLOWUP.md, "Spawn
		// leaks") — the non-generic form leaks the same way.
		{ raw: true, audit: false },
	);

	// T inferred from a spawn construction written straight into the call.
	batch.test(
		"T from an inline Coroutine(...) / Thread(...) argument",
		`import System

func run<T> = (mv Coroutine<T> c, out T ! Cancelled) {
	var t = c.start()
	return t.result()!
}

func run_thread<T> = (mv Thread<T> c, out T ! Cancelled) {
	var t = c.start()
	return t.result()!
}

func work = (int v, out int) => v * 2
func triple = (int v, out int) => v * 3

pub func main = () {
	const r = run(Coroutine(work(21))) !! 0
	const s = run_thread(Thread(triple(5))) !! 0
	Console.write("\\{r} \\{s}")
}
`,
		"generic_args_inline_spawn",
		"42 15",
		{ raw: true },
	);

	// Written type arguments bind in order; a return-only parameter still
	// names its own specialization; a generic-struct return is instantiated.
	batch.test(
		"explicit type arguments and a Holder<T> return",
		`import System

struct Holder<T> {
	var T value
}

func run<T> = (mv Coroutine<T> c, out T ! Cancelled) {
	var t = c.start()
	return t.result()!
}

func make<T> = (out T) {
	return T()
}

func wrap<T> = (T v, out Holder<T>) => Holder<T>(v)

func work = (int v, out int) => v * 2

pub func main = () {
	const s = run<int>(Coroutine(work(5))) !! 0
	const a = make<int>()
	const b = make<string>()
	const w = wrap<int>(3)
	const x = wrap(4)
	Console.write("\\{s} [\\{a}] [\\{b}] \\{w.value} \\{x.value}")
}
`,
		"generic_args_explicit",
		"10 [0] [] 3 4",
		{ raw: true },
	);

	// A generic trait's method through a trait-typed receiver binds the
	// trait's T (it used to keep the trait's own unknown T).
	batch.test(
		"generic trait method through a trait parameter",
		`import System

trait Maker<T> {
	func peek = (self, out T)
}

struct IntMaker : Maker<int> {
	var int n
	func peek = (self, out int) => self.n
}

func use_peek = (Maker<int> m, out int) {
	return m.peek()
}

pub func main = () {
	var im = IntMaker(7)
	Console.write("\\{use_peek(im)}")
}
`,
		"generic_args_trait_peek",
		"7",
		{ raw: true },
	);

	// T inferred through a generic trait conformance (Thread<T> and
	// Coroutine<T> are Spawnable<T>), dispatching start() through the trait.
	batch.test(
		"race over mv Spawnable<T> mixes Thread and Coroutine",
		`import System
${slow}
func race<T> = (mv Spawnable<T> a, mv Spawnable<T> b, out T ! Cancelled) {
	var ta = a.start()
	var tb = b.start()
	while !ta.is_done() && !tb.is_done() {
		Task.sleep_ms(1)!
	}
	if ta.is_done() {
		tb.cancel()
		tb.wait()
		return ta.result()!
	}
	ta.cancel()
	ta.wait()
	return tb.result()!
}

pub func main = () {
	const v = race(Thread(slow(200, 1)), Coroutine(slow(20, 2))) !! 0
	const a = Coroutine(slow(5, 3))
	const b = Thread(slow(100, 4))
	const w = race(mv a, mv b) !! 0
	Console.write("\\{v} \\{w}")
}
`,
		"generic_args_spawnable_race",
		"2 3",
		{ raw: true },
	);
});

describe("variadic parameters", () => {
	// The C for-loop over a variadic parameter used to run zero times.
	batch.test(
		"for over a variadic parameter",
		`import System

func sum = (...int xs, out int) {
	var total = 0
	for x of xs {
		total += x
	}
	return total
}

pub func main = () {
	Console.write("\\{sum(1, 2, 3)}")
}
`,
		"variadic_for_of",
		"6",
		{ raw: true },
	);

	// A generic-struct element (`...Holder<int>`) names its specialization in
	// the pack, the loop and a copy.
	batch.test(
		"variadic of a generic value struct",
		`import System

struct Holder<T> {
	var T value
}

func sum = (...Holder<int> bs, out int) {
	var total = 0
	for ref b of bs {
		total += b.value
	}
	var cs = bs
	for c of cs {
		total += c.value
	}
	return total
}

pub func main = () {
	Console.write("\\{sum(Holder<int>(3), Holder<int>(4))}")
}
`,
		"variadic_generic_value_struct",
		"14",
		{ raw: true },
	);
});

describe("generic function argument errors", () => {
	const errors_of = (source: string): string[] =>
		parse_with_imports(source).errors.map((e) => e.message);

	test("a written type argument is checked against the arguments", () => {
		expect(
			errors_of(`
func run<T> = (mv Coroutine<T> c, out T ! Cancelled) {
	var t = c.start()
	return t.result()!
}

func ident<T> = (T v, out T) => v

func work = (int v, out int) => v * 2

pub func main = () {
	const s = run<string>(Coroutine(work(5))) !! ""
	const a = ident<int, int>(3)
}
`),
		).toEqual([
			"Type mismatch in param: Coroutine<int> (expected Coroutine<string>)",
			"'ident' takes 1 type argument — got 2",
		]);
	});

	test("a variadic parameter can't take owning struct elements", () => {
		expect(
			errors_of(`
func work = (int v, out int) => v * 2

func start_all = (mv ...Coroutine<int> jobs, out int) {
	return jobs.length
}

pub func main = () {
	const a = Coroutine(work(1))
	const n = start_all(mv a)
}
`),
		).toContain(
			"variadic parameter 'jobs' can't take owning 'Coroutine<int>' elements — take a List<Coroutine<int>> instead",
		);
	});
});
