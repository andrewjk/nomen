import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";

const system = get_library(path.resolve(import.meta.dirname, "../core"));

/** Each error as `line: message`. */
function errors_of(source: string): string[] {
	return parse(source, system).errors.map(
		(e) => `${source.slice(0, e.start).split("\n").length}: ${e.message}`,
	);
}

// `with(x) { … }` / `with(x) (ref v) { … }` — the critical-section block over a
// Mutex or a Locked<T> (SPEC, "Locked"). The lowering is a block-scoped lock
// guard plus an in-place `ref` to the value's slot.

describe("with blocks", () => {
	test("tasks share a Locked list and a Locked counter", async () => {
		const input = `
import System

func worker = (Locked<List<int>> jobs, Locked<int> total, int id) {
	var i = 0
	while i < 100 {
		with(jobs) (ref q) {
			q.push(id)
		}
		with(total) (ref n) {
			n += 1
		}
		i += 1
	}
}

pub func main = () {
	const jobs = Locked(List<int>())
	const total = Locked(0)
	async {
		Thread(worker(jobs, total, 1)).start()
		Thread(worker(jobs, total, 2)).start()
		Coroutine(worker(jobs, total, 3)).start()
		Coroutine(worker(jobs, total, 4)).start()
	}
	with(jobs) (ref q) {
		with(total) (ref n) {
			Console.write_line("\\{q.length} \\{n}")
		}
	}
}
`;
		await build_and_check_output(input, "with_locked_tasks", "400 400\n", true, {
			audit: true,
			js: true,
		});
	});

	test("every way out of the block releases the lock", async () => {
		const input = `
import System

error Stop {
	case halt
}

func early = (Locked<List<int>> jobs, out int) {
	with(jobs) (ref q) {
		q.push(1)
		return q.length
	}
	return 0
}

func fails = (Locked<List<int>> jobs, out int ! Stop) {
	with(jobs) (ref q) {
		q.push(2)
		if q.length > 0 {
			return .halt
		}
	}
	return 0
}

func loops = (Locked<List<int>> jobs) {
	var i = 0
	while i < 4 {
		i += 1
		with(jobs) (ref q) {
			if i == 2 {
				continue
			}
			if i == 4 {
				break
			}
			q.push(i)
		}
	}
}

pub func main = () {
	const jobs = Locked(List<int>())
	const n = early(jobs)
	var failed = false
	match fails(jobs) {
		case .ok(v) -> failed = false
		case .fail(e) -> failed = true
	}
	loops(jobs)
	// Each exit above released the lock, or this would deadlock.
	with(jobs) (ref q) {
		q.push(9)
		Console.write_line("\\{n} \\{failed} \\{q.length}")
	}
}
`;
		await build_and_check_output(input, "with_locked_exits", "1 true 5\n", true, {
			audit: true,
			js: true,
		});
	});

	test("assigning a scalar or string stores into the locked value", async () => {
		const input = `
import System

pub func main = () {
	const count = Locked(1)
	const name = Locked("a")
	with(count) (ref n) {
		n = 7
	}
	with(name) (ref s) {
		s = s + "b"
	}
	const words = Locked(List<string>())
	with(words) (ref List<string> w) {
		w.push("x")
		w.push("y")
	}
	with(count) (ref int n) {
		with(name) (ref s) {
			with(words) (ref w) {
				Console.write_line("\\{n} \\{s} \\{w.length}")
			}
		}
	}
}
`;
		await build_and_check_output(input, "with_locked_replace", "7 ab 2\n", true, {
			audit: true,
			js: true,
		});
	});

	test("a field target and a bare Mutex", async () => {
		const input = `
import System

mv struct Bank {
	mv balance = Locked(100)
	mv log = Mutex()

	func deposit = (self, int amount) {
		with(self.balance) (ref b) {
			b += amount
		}
		with(self.log) {
			Console.write_line("deposited \\{amount}")
		}
	}

	func total = (self, out int) {
		var t = 0
		with(self.balance) (ref b) {
			t = b
		}
		return t
	}
}

func pay = (Bank bank, int amount) {
	bank.deposit(amount)
}

pub func main = () {
	const bank = Bank()
	async {
		Thread(pay(bank, 5)).start()
	}
	bank.deposit(10)
	Console.write_line("\\{bank.total()}")
}
`;
		await build_and_check_output(
			input,
			"with_locked_field",
			"deposited 5\ndeposited 10\n115\n",
			true,
			{
				audit: true,
				js: true,
			},
		);
	});
});

describe("with block errors", () => {
	test("misuse is reported at the with", () => {
		const errors = errors_of(`import System

func take = (mv List<int> l) {
	Console.write_line("\\{l.length}")
}

func misuse = (Locked<List<int>> jobs, Mutex mu, Locked<int> n) {
	with(jobs) (ref q) {
		var stolen = mv q
	}
	with(jobs) (ref q) {
		take(mv q)
	}
	with(jobs) (ref q) {
		with(jobs) (ref r) {
			r.push(1)
		}
	}
	with(mu) {
		Console.write_line("locked")
	}
	with(mu) (ref x) {
		Console.write_line("x")
	}
	with(jobs) {
		Console.write_line("no binding")
	}
	with(n) (ref string s) {
		Console.write_line(s)
	}
	const k = 5
	with(k) {
		Console.write_line("int")
	}
}

pub func main = () {
	Console.write_line("x")
}
`);
		expect(errors).toEqual([
			"9: 'q' is a ref — mv the owner instead",
			"12: 'q' is a ref — mv the owner instead",
			"15: 'jobs' is already held by an enclosing 'with' — taking it again would deadlock",
			"22: A Mutex guards no value to bind — hold a Locked<T> to work on a value ('with(mu) { … }' just locks)",
			"25: 'with' on a Locked<T> needs a binding for its value: 'with(jobs) (ref value) { … }'",
			"28: Type mismatch in declaration: int (expected string)",
			"32: 'with' takes a Mutex or a Locked<T>, but 'k' is a int",
		]);
	});

	test("a nested hold is caught inside branches and loops, not lambdas", () => {
		const errors = errors_of(`import System

pub func main = (int k) {
	const count = Locked(0)
	with(count) (ref n) {
		if k > 0 {
			with(count) (ref m) {
				m += 1
			}
		}
		for i of 0..3 {
			with(count) (ref m) {
				m += i
			}
		}
		var func () bump = func () {
			with(count) (ref m) {
				m += 1
			}
		}
		n += 1
	}
}
`);
		expect(errors).toEqual([
			"7: 'count' is already held by an enclosing 'with' — taking it again would deadlock",
			"12: 'count' is already held by an enclosing 'with' — taking it again would deadlock",
		]);
	});

	test("a binding on a Mutex reports once", () => {
		const errors = errors_of(`import System

pub func main = () {
	var mu = Mutex()
	with(mu) (ref v) {
		v = 1
		const w = v + 1
		Console.write_line("\\{v} \\{w}")
	}
	const k = 5
	with(k) (ref x) {
		x += 1
	}
}
`);
		expect(errors).toEqual([
			"5: A Mutex guards no value to bind — hold a Locked<T> to work on a value ('with(mu) { … }' just locks)",
			"11: 'with' takes a Mutex or a Locked<T>, but 'k' is a int",
		]);
	});

	test("a borrow of the locked value can't leave the block", () => {
		const errors = errors_of(`import System

func first = (Locked<List<string>> l, out view string) {
	with(l) (ref w) {
		return w.at_or(0, "")
	}
	return ""
}

func whole = (Locked<List<int>> l, out ref List<int>) {
	with(l) (ref w) {
		return w
	}
}

pub func main = () {
	const words = Locked(List<string>())
	var view string s = ""
	var func (out int) f = () => 0
	with(words) (ref w) {
		w.push("a")
		s = w.at_or(0, "")
		for ref x of w {
			s = x
		}
		f = () => w.length
	}
	Console.write_line(s.to_string())
}
`);
		const tail =
			"because the lock is released when the block ends (copy what you need out instead)";
		expect(errors).toEqual([
			`5: 'w' borrows the value a 'with' block holds — it can't be returned, ${tail}`,
			`12: 'w' borrows the value a 'with' block holds — it can't be returned, ${tail}`,
			`22: 'w' borrows the value a 'with' block holds — it can't be kept in 's', ${tail}`,
			`24: 'x' borrows the value a 'with' block holds — it can't be kept in 's', ${tail}`,
			"26: Cannot capture 'w' in a closure: it borrows the value a 'with' block holds, and the closure could run after the lock is released",
		]);
	});

	test("borrows used inside the block are fine", () => {
		const errors = errors_of(`import System

func first = (Locked<List<string>> l, out string) {
	with(l) (ref w) {
		if w.length > 0 {
			return w.at(0).copy()
		}
	}
	return ""
}

func show = (List<string> q) {
	Console.write_line("\\{q.length}")
}

pub func main = () {
	const words = Locked(List<string>())
	var kept = ""
	with(words) (ref w) {
		w.push("hello")
		var view string s = w.at_or(0, "")
		for ref x of w {
			Console.write_line(x)
		}
		kept = s.to_string()
		async {
			Thread(show(w)).start()
		}
	}
	Console.write_line(kept + first(words))
}
`);
		expect(errors).toEqual([]);
	});

	test("waiting while a lock is held warns", () => {
		const source = `import System

func work = (out int) {
	return 1
}

pub func main = () {
	const jobs = Locked(List<int>())
	const mu = Mutex()
	const ch = Channel<int>()
	ch.send(1)
	async {
		var t = Thread(work()).start()
		with(jobs) (ref q) {
			q.push(ch.receive() !! 0)
			q.push(t.result() !! 0)
			Time.sleep_ms(1)
			const func () later = func () {
				Time.sleep_ms(1)
			}
			later()
		}
	}
	with(mu) {
		for v of ch {
			Console.write_line("\\{v}")
		}
	}
	Console.write_line("\\{ch.receive() !! 0}")
}
`;
		const parsed = parse(source, system);
		expect(parsed.errors).toEqual([]);
		const tail =
			"every other task that needs the lock waits too; copy what you need out and wait after the 'with' block";
		const warnings = (parsed.warnings ?? [])
			.filter((w) => w.message.includes("is locked"))
			.map((w) => `${source.slice(0, w.start).split("\n").length}: ${w.message}`);
		expect(warnings).toEqual([
			`15: 'receive' waits while 'jobs' is locked — ${tail}`,
			`16: 'result' waits while 'jobs' is locked — ${tail}`,
			`17: 'Time.sleep_ms' waits while 'jobs' is locked — ${tail}`,
			`25: 'receive' waits while 'mu' is locked — ${tail}`,
		]);
	});

	test("the target must be a variable or field", () => {
		const errors = errors_of(`import System

func make = (out Mutex) {
	return Mutex()
}

pub func main = () {
	with(make()) {
		Console.write_line("x")
	}
}
`);
		expect(errors).toEqual([
			"8: 'with' takes a variable or field ('with(jobs)', 'with(self.jobs)'), not an expression",
		]);
	});

	test("with stays an ordinary name elsewhere", () => {
		const errors = errors_of(`import System

func with = (int x) {
	Console.write_line("\\{x}")
}

pub func main = () {
	with(3)
	const a = Array.with(0, 3)
	Console.write_line("\\{a.length}")
}
`);
		expect(errors).toEqual([]);
	});
});
