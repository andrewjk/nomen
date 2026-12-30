import { describe, expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports.ts";

// Any call may reach a function that writes a global, so what is known of one
// (bounds, null checks, divisors, borrows) is dropped at a call that may write
// it. The same walk of callees finds a helper that takes a lock its caller
// already holds, and a destructor that reads a `view` field.

function codes(source: string): (string | undefined)[] {
	const { errors } = parse_program(`import System\n${source}`);
	return [...new Set(errors.map((e) => e.code))];
}

describe("a call that writes a global drops what is known of it", () => {
	test("an index", () => {
		expect(
			codes(`
var int n = 1

func bump = (out int) {
	n = 4000
	return 0
}

func pick = (int[] xs, out int) {
	if n >= 0 && n < xs.length {
		const z = bump()
		return z + xs.at(n)
	}
	return -1
}

pub func main = (Init init) {
	Console.write_line("\\{pick([7, 8, 9])}")
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("a list's length", () => {
		expect(
			codes(`
var names = List<string>()

func wipe = () {
	names = List<string>()
}

pub func main = () {
	names.push("hello")
	if names.length > 0 {
		wipe()
		Console.write_line("[\\{names.at(0)}]")
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("a borrowed element", () => {
		expect(
			codes(`
var names = List<string>()

func wipe = () {
	names = List<string>()
}

pub func main = () {
	const x = "abc"
	names.push("hello \\{x}")
	if names.length > 0 {
		ref s = names.at(0)
		wipe()
		Console.write_line("[\\{s}]")
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("a divisor", () => {
		expect(
			codes(`
var d = 5

func zero = () {
	d = 0
}

pub func main = () {
	if d != 0 {
		zero()
		Console.write_line("\\{10 / d}")
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("a null check", () => {
		expect(
			codes(`
var string? name = "hello"

func wipe = () {
	name = null
}

pub func main = () {
	if name != null {
		wipe()
		Console.write_line("[\\{name}]")
	}
}
`),
		).toEqual(["variable_may_be_null"]);
	});

	test("through another function", () => {
		expect(
			codes(`
var names = List<string>()
func wipe = () {
	names = List<string>()
}
func outer = () {
	wipe()
}
func f = () {
	if names.length > 0 {
		outer()
		Console.write_line(names.at(0))
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("through a method", () => {
		expect(
			codes(`
var names = List<string>()
struct A {
	var int x
	func go = (self) {
		names.clear()
	}
}
func f = (A a) {
	if names.length > 0 {
		a.go()
		Console.write_line(names.at(0))
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("through a trait", () => {
		expect(
			codes(`
var names = List<string>()
trait T {
	func go = (self)
}
struct A : T {
	var int x
	func go = (self) {
		names.clear()
	}
}
func f = (T a) {
	if names.length > 0 {
		a.go()
		Console.write_line(names.at(0))
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("through a function parameter", () => {
		expect(
			codes(`
var names = List<string>()
func wipe = () {
	names.clear()
}
func f = (func () g) {
	if names.length > 0 {
		g()
		Console.write_line(names.at(0))
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("through a destructor", () => {
		expect(
			codes(`
var names = List<string>()
mv struct L {
	var int x
	func #destroy = (self) {
		names.clear()
	}
}
func f = () {
	if names.length > 0 {
		{
			const l = L(1)
			Console.write_line("\\{l.x}")
		}
		Console.write_line(names.at(0))
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("a field of a global", () => {
		expect(
			codes(`
mv struct St {
	mv List<string> items
	var int n
}
var state = St(List<string>(), 1)
func wipe = () {
	state.items.clear()
}
func f = () {
	if state.items.length > 0 {
		wipe()
		Console.write_line(state.items.at(0))
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("in a loop's earlier pass", () => {
		expect(
			codes(`
var n = 1
func bump = () {
	n = 4000
}
func f = (int[] xs) {
	if n >= 0 && n < xs.length {
		for i of 0..3 {
			Console.write_line("\\{xs.at(n)}")
			bump()
		}
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("after a loop", () => {
		expect(
			codes(`
var n = 1
func bump = () {
	n = 4000
}
func f = (int[] xs) {
	if n >= 0 && n < xs.length {
		for i of 0..3 {
			bump()
		}
		Console.write_line("\\{xs.at(n)}")
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("after a branch", () => {
		expect(
			codes(`
var n = 1
func bump = () {
	n = 4000
}
func f = (int[] xs, bool c) {
	if n >= 0 && n < xs.length {
		if c {
			bump()
		}
		Console.write_line("\\{xs.at(n)}")
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("later in the same condition", () => {
		expect(
			codes(`
var n = 1
func bump = (out bool) {
	n = 4000
	return true
}
func f = (int[] xs) {
	if n >= 0 && n < xs.length && bump() {
		Console.write_line("\\{xs.at(n)}")
	}
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});
});

describe("a function starts out knowing nothing of a global others write", () => {
	test("its first value", () => {
		expect(
			codes(`
var n = 0
func set = () {
	n = 4000
}
func f = (int[] xs: xs.length > 0, out int) {
	return xs.at(n)
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("a value that isn't null at first", () => {
		expect(
			codes(`
var string? name = "hello"
func wipe = () {
	name = null
}
func f = () {
	Console.write_line("\\{name}")
}
`),
		).toEqual(["variable_may_be_null"]);
	});

	test("one that nothing writes keeps its value", () => {
		expect(
			codes(`
var n = 0
func f = (int[] xs: xs.length > 0, out int) {
	return xs.at(n)
}
`),
		).toEqual([]);
	});
});

describe("a global and a parameter that is really the same value", () => {
	test("a list", () => {
		expect(
			codes(`
var names = List<string>()
func wipe = () {
	names.clear()
}
func show = (List<string> xs) {
	if xs.length > 0 {
		wipe()
		Console.write_line(xs.at(0))
	}
}
func f = () {
	show(names)
}
`),
		).toEqual(["global_argument_changed"]);
	});

	test("a string", () => {
		expect(
			codes(`
var name = "a".copy()
func show = (string s) {
	name = "b \\{s.length}"
	Console.write_line(s)
}
func f = () {
	show(name)
}
`),
		).toEqual(["global_argument_changed"]);
	});

	test("only read, through an element", () => {
		expect(
			codes(`
mv struct Pet {
	pub mv name = ""
}
mv struct Box2<T> {
	mv items = List<T>()
	pub func add = (ref self { items }, mv T item) {
		self.items.push(mv item)
	}
	pub func at = (self, int i, ref out T) {
		return self.items.at_or_panic(i)
	}
	pub func copy = (ref self { items }, int i) {
		self.items.clear()
	}
}
var pets = Box2<Pet>()
func greeting = (string s, int i, out string) {
	const other = pets.at(i).name.copy()
	return "\\{pets.at(i).name} \\{other} \\{s}"
}
func f = () {
	Console.write_line(greeting(pets.at(0).name, 1))
}
`),
		).toEqual([]);
	});

	test("another variable is fine", () => {
		expect(
			codes(`
var names = List<string>()
func wipe = () {
	names.clear()
}
func show = (List<string> xs) {
	if xs.length > 0 {
		wipe()
		Console.write_line(xs.at(0))
	}
}
func f = () {
	var other = List<string>()
	other.push("a")
	show(other)
}
`),
		).toEqual([]);
	});
});

describe("what a call leaves alone is kept", () => {
	test("condition order", () => {
		expect(
			codes(`
var n = 1
func bump = (out bool) {
	n = 4000
	return true
}
func f = (int[] xs) {
	if bump() && n >= 0 && n < xs.length {
		Console.write_line("\\{xs.at(n)}")
	}
}
`),
		).toEqual([]);
	});

	test("other field of a global", () => {
		expect(
			codes(`
mv struct St {
	mv List<string> items
	var int n
}
var state = St(List<string>(), 1)
func count = () {
	state.n += 1
}
func f = () {
	if state.items.length > 0 {
		count()
		Console.write_line(state.items.at(0))
	}
}
`),
		).toEqual([]);
	});

	test("read only callee", () => {
		expect(
			codes(`
var names = List<string>()
func show = () {
	Console.write_line("\\{names.length}")
}
func wipe = () {
	names.clear()
}
func f = () {
	if names.length > 0 {
		show()
		Console.write_line(names.at(0))
		wipe()
	}
}
`),
		).toEqual([]);
	});

	test("callee only grows", () => {
		expect(
			codes(`
var names = List<string>()
func add = () {
	names.push("x")
}
func f = () {
	if names.length > 0 {
		add()
		Console.write_line(names.at(0))
	}
}
`),
		).toEqual([]);
	});

	test("local copy", () => {
		expect(
			codes(`
var n = 1
func bump = () {
	n = 4000
}
func f = (int[] xs) {
	const i = n
	if i >= 0 && i < xs.length {
		bump()
		Console.write_line("\\{xs.at(i)}")
	}
}
`),
		).toEqual([]);
	});

	test("shadowed", () => {
		expect(
			codes(`
var n = 1
func bump = () {
	var n = 5
	n = 6
	Console.write_line("\\{n}")
}
func f = (int[] xs) {
	if n >= 0 && n < xs.length {
		bump()
		Console.write_line("\\{xs.at(n)}")
	}
}
`),
		).toEqual([]);
	});

	test("own loop counter", () => {
		expect(
			codes(`
var n = 0
func f = (int[] xs) {
	n = 0
	while n < xs.length {
		Console.write_line("\\{xs.at(n)}")
		n += 1
	}
}
`),
		).toEqual([]);
	});
});

describe("a helper that takes a lock its caller holds", () => {
	test("the same lock", () => {
		expect(
			codes(`
func add = (Locked<List<int>> jobs) {
	with(jobs) (ref q) {
		q.push(1)
	}
}

pub func main = (Init init) {
	const jobs = Locked(List<int>())
	with(jobs) (ref q) {
		q.push(2)
		add(jobs)
	}
	Console.write_line("done")
}
`),
		).toEqual(["lock_already_held"]);
	});

	const JOBS = `
const jobs = Locked(0)
const other = Locked(0)
func work = (Locked<int> lock) {
	with(lock) (ref n) {
		n += 1
	}
}
func wait_for = (Locked<int> lock) {
	async {
		Thread(work(lock)).start()
	}
}
`;
	const in_main = (body: string) =>
		codes(`${JOBS}
pub func main = (Init init) {
${body}
}
`);

	test.each([
		["a helper that waits for a task taking it", "with(jobs) (ref n) {\nwait_for(jobs)\nn += 1\n}"],
		[
			"a task the block waits for",
			"with(jobs) (ref n) {\nasync {\nThread(work(jobs)).start()\n}\nn += 1\n}",
		],
		[
			"a named nursery",
			"with(jobs) (ref n) {\nasync pool {\npool.start(Thread(work(jobs)))\n}\nn += 1\n}",
		],
		[
			"a lambda task",
			"with(jobs) (ref n) {\nasync {\nThread(() => work(jobs)).start()\n}\nn += 1\n}",
		],
	])("%s", (_name, body) => {
		expect(in_main(body)).toEqual(["lock_already_held"]);
	});

	test.each([
		["another lock", "with(jobs) (ref n) {\nwait_for(other)\nn += 1\n}"],
		["after the with", "with(jobs) (ref n) {\nn += 1\n}\nwait_for(jobs)"],
		[
			"a with inside the async block",
			"async {\nwith(jobs) (ref n) {\nThread(work(jobs)).start()\nn += 1\n}\n}",
		],
	])("no deadlock: %s", (_name, body) => {
		expect(in_main(body)).toEqual([]);
	});

	test("through two methods", () => {
		expect(
			codes(`
mv struct Q {
	mv Locked<List<int>> jobs
	func add = (self) {
		with(self.jobs) (ref q) {
			q.push(1)
		}
	}
	func deep = (self) {
		self.add()
	}
	func go = (self) {
		with(self.jobs) (ref q) {
			self.deep()
		}
	}
}
`),
		).toEqual(["lock_already_held"]);
	});

	test("after the block", () => {
		expect(
			codes(`
func add = (Locked<List<int>> jobs) {
	with(jobs) (ref q) {
		q.push(1)
	}
}

pub func main = (Init init) {
	const jobs = Locked(List<int>())
	with(jobs) (ref q) {
		q.push(2)
	}
	add(jobs)
	Console.write_line("done")
}
`),
		).toEqual([]);
	});

	test("another lock", () => {
		expect(
			codes(`
func add = (Locked<List<int>> jobs) {
	with(jobs) (ref q) {
		q.push(1)
	}
}
func f = () {
	const a = Locked(List<int>())
	const b = Locked(List<int>())
	with(a) (ref q) {
		q.push(2)
		add(b)
	}
	add(a)
}
`),
		).toEqual([]);
	});

	test("in a thread", () => {
		expect(
			codes(`
func add = (Locked<List<int>> jobs) {
	with(jobs) (ref q) {
		q.push(1)
	}
}
func f = () {
	const a = Locked(List<int>())
	async {
		with(a) (ref q) {
			q.push(2)
			Thread(add(a)).start()
		}
	}
}
`),
		).toEqual([]);
	});

	test("a recursive helper", () => {
		expect(
			codes(`
func add = (Locked<List<int>> jobs, int n) {
	if n > 0 {
		add(jobs, n - 1)
	}
	with(jobs) (ref q) {
		q.push(1)
	}
}
`),
		).toEqual([]);
	});
});

describe("a destructor may not read a view field", () => {
	test("directly", () => {
		expect(
			codes(`
mv struct Logger {
	view int data

	func #destroy = (self) {
		for x of self.data {
			Console.write_line("bye \\{x}")
		}
	}
}

pub func main = (Init init) {
	var xs = List<int>()
	xs.push(7)
	const log = Logger(xs.slice(0, 1))
	Console.write_line("in \\{log.data.length}")
}
`),
		).toEqual(["view_field_in_destroy"]);
	});

	test("in a string", () => {
		expect(
			codes(`
mv struct Logger {
	view string data
	func #destroy = (self) {
		Console.write_line("bye \\{self.data}")
	}
}
`),
		).toEqual(["view_field_in_destroy"]);
	});

	test("through a method", () => {
		expect(
			codes(`
mv struct Logger {
	view int data
	func show = (self) {
		for x of self.data {
			Console.write_line("bye \\{x}")
		}
	}
	func #destroy = (self) {
		self.show()
	}
}
`),
		).toEqual(["view_field_in_destroy"]);
	});

	test("other fields are fine", () => {
		expect(
			codes(`
mv struct Logger {
	view int data
	mv string name
	func show = (self) {
		for x of self.data {
			Console.write_line("bye \\{x}")
		}
	}
	func #destroy = (self) {
		Console.write_line(self.name)
	}
}
`),
		).toEqual([]);
	});
});

describe("functions and types inside a function, and threads", () => {
	test("a nested function writes a global", () => {
		expect(
			codes(`
var names = List<string>()
func f = (out string) {
	func wipe = () {
		names.clear()
	}
	if names.length > 0 {
		wipe()
		return names.at(0).copy()
	}
	return ""
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("a local struct's method writes a global", () => {
		expect(
			codes(`
var names = List<string>()
func f = (out string) {
	struct Wiper {
		var int n
		func wipe = (self) {
			names.clear()
		}
	}
	const w = Wiper(1)
	if names.length > 0 {
		w.wipe()
		return names.at(0).copy()
	}
	return ""
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("a thread writes a global", () => {
		expect(
			codes(`
var names = List<string>()
func wipe = () {
	names.clear()
}
func start = () {
	const t = Thread(wipe())
}
func f = (out string) {
	if names.length > 0 {
		start()
		return names.at(0).copy()
	}
	return ""
}
`),
		).toEqual(["parameter_constraint_not_verified"]);
	});

	test("a nested function takes the caller's lock", () => {
		expect(
			codes(`
func f = (Locked<List<int>> jobs) {
	func add = (Locked<List<int>> j) {
		with(j) (ref q) {
			q.push(1)
		}
	}
	with(jobs) (ref q) {
		q.push(2)
		add(jobs)
	}
}
`),
		).toEqual(["lock_already_held"]);
	});

	test("a local struct's destructor reads a view", () => {
		expect(
			codes(`
pub func main = () {
	mv struct Logger {
		view string data
		func #destroy = (self) {
			Console.write_line("bye \\{self.data}")
		}
	}
}
`),
		).toEqual(["view_field_in_destroy"]);
	});

	test("a helper that only starts a thread", () => {
		expect(
			codes(`
const jobs = Locked(List<int>())
func add = () {
	with(jobs) (ref q) {
		q.push(1)
	}
}
func start = () {
	const t = Thread(add())
}
func f = () {
	with(jobs) (ref q) {
		q.push(2)
		start()
	}
}
`),
		).toEqual([]);
	});
});
