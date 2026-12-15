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
	async {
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
		{ raw: true },
	);

	// T inferred from a spawn construction written straight into the call.
	batch.test(
		"T from an inline Coroutine(...) / Thread(...) argument",
		`import System

func run<T> = (mv Coroutine<T> c, out T ! Cancelled) {
	async {
		var t = c.start()
		return t.result()!
	}
}

func run_thread<T> = (mv Thread<T> c, out T ! Cancelled) {
	async {
		var t = c.start()
		return t.result()!
	}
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
	async {
		var t = c.start()
		return t.result()!
	}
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

	// A `mv ...T` pack owns its elements: the callee tears down every one
	// it doesn't move out (they used to leak on C and crash aarch64).
	batch.test(
		"mv variadic of an owning struct",
		`import System

func total = (mv ...List<string> lists, out int) {
	var n = 0
	for l of lists {
		n += l.length
	}
	return n
}

pub func main = () {
	var a = List<string>()
	a.push("x\\{1}")
	var b = List<string>()
	b.push("y\\{2}")
	b.push("z\\{3}")
	Console.write("\\{total(mv a, mv b)}")
}
`,
		"variadic_owning_struct",
		"3",
		{ raw: true },
	);

	// A variadic race over Coroutines; `for ref` keeps the element's type
	// arguments (and survives the generic clone).
	batch.test(
		"variadic race over mv Coroutine<T>",
		`import System
${slow}
func race<T> = (mv ...Coroutine<T> jobs, out T ! Cancelled) {
	async {
		var tasks = List<Task<T>>()
		for ref j of jobs {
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
}

pub func main = () {
	const v = race(Coroutine(slow(200, 1)), Coroutine(slow(20, 2)), Coroutine(slow(300, 3))) !! 0
	Console.write("\\{v}")
}
`,
		"variadic_coroutine_race",
		"2",
		{ raw: true },
	);

	// A trait pack: each element is a trait-object pointer — heap-boxed
	// when moved (the callee frees each), the caller's value when borrowed.
	batch.test(
		"variadic race over mv Spawnable<T>",
		`import System
${slow}
func race<T> = (mv ...Spawnable<T> jobs, out T ! Cancelled) {
	var tasks = List<Task<T>>()
	for ref j of jobs {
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
	const v = race(Thread(slow(200, 1)), Coroutine(slow(20, 2)), Thread(slow(300, 3))) !! 0
	Console.write("\\{v}")
}
`,
		"variadic_spawnable_race",
		"2",
		{ raw: true },
	);

	batch.test(
		"borrowed trait pack mutates the caller's values",
		`import System

trait Counter {
	func bump = (ref self, out int)
}

struct C1 : Counter {
	var int n
	func bump = (ref self, out int) {
		self.n += 1
		return self.n
	}
}

struct C2 : Counter {
	var int n
	var int pad
	func bump = (ref self, out int) {
		self.n += 10
		return self.n
	}
}

func total = (...Counter cs, out int) {
	var n = 0
	for ref c of cs {
		n += c.bump()
	}
	return n
}

pub func main = () {
	var a = C1(0)
	var b = C2(0, 0)
	const t = total(a, b)
	Console.write("\\{t} \\{a.n} \\{b.n}")
}
`,
		"variadic_borrowed_trait_pack",
		"11 1 10",
		{ raw: true },
	);
});

describe("ownership at call boundaries", () => {
	// The callee owns a moved generic container (`mv List<T>`): C never
	// tore it down (it looked up the template, not the instantiation).
	batch.test(
		"mv List<T> parameter is reclaimed",
		`import System

func run = (mv List<string> xs, out int) {
	return xs.length
}

func run2 = (mv List<int> xs, out int) {
	return xs.length
}

pub func main = () {
	var xs = List<string>()
	xs.push("a\\{1}")
	var ys = List<int>()
	ys.push(1)
	Console.write("\\{run(mv xs)} \\{run2(mv ys)}")
}
`,
		"mv_generic_container_param",
		"1 1",
		{ raw: true },
	);

	// `t.result()!` on a method call is a fresh string: the try used to
	// copy it and leak the original.
	batch.test(
		"try on a method call's string result",
		`import System

func work = (int v, out string) {
	return "v\\{v}"
}

func get = (out string ! Cancelled) {
	async {
		var th = Thread(work(3))
		var t = th.start()
		const r = t.result()!
		return r
	}
}

pub func main = () {
	Console.write(get() !! "")
}
`,
		"try_method_string_result",
		"v3",
		{ raw: true },
	);

	// A value-struct conformer to a `ref Trait` parameter: calls through the
	// parameter mutate the caller's value (it used to segfault).
	batch.test(
		"value struct to a ref Trait parameter",
		`import System

trait Maker {
	func make = (ref self, out int)
}

struct Seven : Maker {
	var int n
	func make = (ref self, out int) {
		self.n += 1
		return 7 + self.n
	}
}

func use = (ref Maker m, out int) {
	return m.make()
}

func fwd = (ref Seven s, out int) {
	return use(ref s)
}

pub func main = () {
	var s = Seven(0)
	const a = use(ref s)
	const b = fwd(ref s)
	Console.write("\\{a} \\{b} \\{s.n}")
}
`,
		"ref_trait_value_conformer",
		"8 9 2",
		{ raw: true },
	);

	batch.test(
		"detach on a moved spawnable parameter",
		`import System

func work = (int v, out int) => v * 2

func run1 = (mv Coroutine<int> a, out int) {
	a.detach()
	return 1
}

pub func main = () {
	const v = run1(Coroutine(work(1)))
	Console.write("ok\\{v}")
}
`,
		"detach_moved_spawnable",
		"ok1",
		{ raw: true },
	);
});

describe("generic and variadic static methods", () => {
	batch.test(
		"a generic static on a generic struct, with and without a variadic pack",
		`import System

pub mv struct Holder<T> {
	internal var uint64 h = 0
	internal #init = (self) {
	}
	pub func pair<U> = (mv Holder<U> x1, mv Holder<U> x2, out Holder<U>) {
		var won = Holder<U>()
		won.h = x1.h + x2.h
		return won
	}
	pub func pick<U> = (mv ...Holder<U> xs, out Holder<U>) {
		var won = Holder<U>()
		for ref x of xs {
			won.h += x.h
			x.h = 0
		}
		return won
	}
	pub func #destroy = (self) {
		Console.write_line("destroy \\{self.h}")
	}
}

pub func main = () {
	var a = Holder<int>()
	a.h = 2
	var b = Holder<int>()
	b.h = 5
	const w = Holder.pick(mv a, mv b)
	Console.write_line("got \\{w.h}")
	var c = Holder<string>()
	c.h = 1
	var d = Holder<string>()
	d.h = 3
	const p = Holder.pair(mv c, mv d)
	Console.write_line("pair \\{p.h}")
}
`,
		"generic_static_variadic",
		"destroy 0\ndestroy 0\ngot 7\ndestroy 1\ndestroy 3\npair 4\ndestroy 7\ndestroy 4\n",
		{ raw: true },
	);

	batch.test(
		"variadic statics on a plain struct",
		`import System

pub struct P {
	pub var a = 0
	pub var b = 0
}

pub struct Util {
	pub func sum = (...int xs, out int) {
		var t = 0
		for x of xs {
			t += x
		}
		return t
	}
	pub func pair = (...int xs, out P) {
		var p = P()
		p.a = xs.length
		for x of xs {
			p.b += x
		}
		return p
	}
}

pub func main = () {
	Console.write_line("\\{Util.sum(3, 4, 5)}")
	const p = Util.pair(1, 2, 3)
	Console.write_line("\\{p.a} \\{p.b}")
}
`,
		"variadic_static_plain",
		"12\n3 6\n",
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
	async {
		var t = c.start()
		return t.result()!
	}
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
});
