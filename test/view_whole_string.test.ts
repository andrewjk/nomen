import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// `view t = n.tag` borrows a whole string: no copy, and `n` still frees it.

const codes = (source: string): string[] => [
	...new Set(
		parse_program(`import System\n\n${TYPES}\n${source}\npub func main = () {\n}\n`).errors.map(
			(e) => e.code,
		),
	),
];

const TYPES = `mv struct N {
	mv tag = "x"
	mv string? info = null
	mv xs = List<string>()
}

mv struct O {
	mv n = N()
}
`;

describe("accepted", () => {
	test.each([
		[
			"a field",
			`func f = (N n) {
	view t = n.tag
	Console.write_line(t)
}
`,
		],
		[
			"with its type",
			`func f = (N n) {
	view string t = n.tag
	Console.write_line(t)
}
`,
		],
		[
			"a field of a field",
			`func f = (O o) {
	view t = o.n.tag
	Console.write_line(t)
}
`,
		],
		[
			"a field of `self`",
			`mv struct Q {
	mv name = "q"
	func show = (self) {
		view t = self.name
		Console.write_line(t)
	}
}
`,
		],
		[
			"a nullable field",
			`func f = (N n) {
	view i = n.info
	if i != null {
		Console.write_line(i)
	}
}
`,
		],
		[
			"a nullable field, with its type",
			`func f = (N n) {
	view string? i = n.info
	if i != null {
		Console.write_line(i)
	}
}
`,
		],
		[
			"a nullable field known to be set",
			`func f = (N n) {
	if n.info != null {
		view i = n.info
		Console.write_line(i)
	}
}
`,
		],
		[
			"a variable",
			`func f = () {
	const s = "a" + "b".copy()
	view t = s
	Console.write_line(t + s)
}
`,
		],
		[
			"a parameter",
			`func f = (string s) {
	view t = s
	Console.write_line(t)
}
`,
		],
		[
			"passed to functions and methods",
			`func a = (string s, int n) { Console.write_line("\\{s.length + n}") }
func b = (view string s) { Console.write_line("\\{s.length}") }
func f = (N n, Map<string, int> m) {
	view t = n.tag
	a(t, 1)
	b(t)
	Console.write_line("\\{m.get_or(t, -1)} \\{t}!" + t + t.trim() + t.to_uppercase())
}
`,
		],
		[
			"an element's field",
			`func f = (List<N> ns: ns.length > 0) {
	view t = ns.at(0).tag
	Console.write_line(t)
}
`,
		],
		[
			"an element",
			`func f = (List<string> xs: xs.length > 0) {
	view t = xs.at(0)
	Console.write_line(t)
}
`,
		],
		[
			"in a loop",
			`func f = (List<N> ns) {
	for n of ns {
		view t = n.tag
		Console.write_line(t)
	}
}
`,
		],
		[
			"through a `ref`",
			`func f = (ref List<N> ns: ns.length > 0) {
	ref n = ns.at(0)
	view t = n.tag
	Console.write_line(t)
}
`,
		],
		[
			"of a global",
			`var g = N()
func f = () {
	view t = g.tag
	Console.write_line(t)
}
`,
		],
		[
			"of a tuple",
			`func f = ([string, int] p) {
	view t = p._0
	Console.write_line(t)
}
`,
		],
		[
			"another field changes",
			`func f = (ref N n) {
	view t = n.tag
	n.info = "new"
	Console.write_line(t)
}
`,
		],
		[
			"another element changes",
			`func f = (ref List<N> ns: ns.length > 1) {
	view t = ns.at(0).tag
	ns.set(1, N())
	Console.write_line(t)
}
`,
		],
		[
			"another list changes",
			`mv struct R {
	mv items = List<N>()
	mv more = List<N>()
}
func f = (ref R r: r.items.length > 0) {
	view t = r.items.at(0).tag
	r.more.push(N())
	Console.write_line(t)
}
`,
		],
		[
			"returned as a copy",
			`func f = (N n, out string) {
	view t = n.tag
	return t
}
`,
		],
		[
			"returned as `ref out`",
			`mv struct Q {
	mv name = "q"
	func label = (self, ref out string) {
		view t = self.name
		return t
	}
}
`,
		],
		[
			"in a generic struct",
			`mv struct G<T> {
	mv name = "g"
	var T item
	pub func size = (self, out int) {
		view t = self.name
		return t.length
	}
}
func f = () {
	const g = G<int>(1)
	const h = G<bool>(true)
	Console.write_line("\\{g.size() + h.size()}")
}
`,
		],
		[
			"in a generic function",
			`func size<T> = (N n, T x, out int) {
	view t = n.tag
	return t.length
}
func f = (N n) {
	Console.write_line("\\{size(n, 1) + size(n, true)}")
}
`,
		],
		[
			"in a default method of a trait",
			`trait Named {
	func label = (self, ref out string)
	func size = (self, out int) {
		view t = self.label()
		return t.length
	}
}
mv struct A : Named {
	mv name = "a"
	func label = (self, ref out string) => self.name
}
func f = (A a) { Console.write_line("\\{a.size()}") }
`,
		],
	])("%s", (_, source) => {
		expect(codes(source)).toEqual([]);
	});
});

describe("the borrow ends when", () => {
	test.each([
		[
			"the field is set",
			"borrow_invalidated_mutation",
			`func f = (ref N n) {
	view t = n.tag
	n.tag = "new"
	Console.write_line(t)
}
`,
		],
		[
			"what holds it is set",
			"borrow_invalidated_mutation",
			`func f = (ref O o) {
	view t = o.n.tag
	o.n = N()
	Console.write_line(t)
}
`,
		],
		[
			"its owner is passed by `ref`",
			"borrow_invalidated_mutation",
			`func change = (ref N n) { n.tag = "z" }
func f = (ref N n) {
	view t = n.tag
	change(ref n)
	Console.write_line(t)
}
`,
		],
		[
			"its owner is moved",
			"borrow_invalidated_mutation",
			`func eat = (mv N n) { Console.write_line(n.tag) }
func f = () {
	var n = N()
	view t = n.tag
	eat(mv n)
	Console.write_line(t)
}
`,
		],
		[
			"the variable is moved",
			"borrow_invalidated_mutation",
			`func eat = (mv string n) { Console.write_line(n) }
func f = () {
	const s = "a" + "b".copy()
	view t = s
	eat(mv s)
	Console.write_line(t)
}
`,
		],
		[
			"the variable is set",
			"borrow_invalidated_mutation",
			`func f = () {
	var s = "a" + "b".copy()
	view t = s
	s = "c"
	Console.write_line(t)
}
`,
		],
		[
			"the list grows",
			"borrow_invalidated_mutation",
			`func f = (ref List<N> ns: ns.length > 0) {
	view t = ns.at(0).tag
	ns.push(N())
	Console.write_line(t)
}
`,
		],
		[
			"the element is replaced",
			"borrow_invalidated_mutation",
			`func f = (ref List<N> ns: ns.length > 1) {
	view t = ns.at(0).tag
	ns.set(0, N())
	Console.write_line(t)
}
`,
		],
		[
			"the index may name another element",
			"borrow_invalidated_mutation",
			`func f = (ref List<N> ns, int k: k >= 0 && k < ns.length) {
	var i = k
	view t = ns.at_or_panic(i).tag
	i = 0
	ns.set_or_panic(0, N())
	Console.write_line(t)
}
`,
		],
		[
			"the list in a field grows",
			"borrow_invalidated_mutation",
			`mv struct R {
	mv items = List<N>()
}
func f = (ref R r: r.items.length > 0) {
	view t = r.items.at(0).tag
	r.items.push(N())
	Console.write_line(t)
}
`,
		],
		[
			"the map changes",
			"borrow_invalidated_mutation",
			`func f = (ref Map<string, N> m) {
	view t = m.get_or_panic("a").tag
	m.set("a", N())
	Console.write_line(t)
}
`,
		],
		[
			"a call changes the global",
			"borrow_invalidated_mutation",
			`var g = N()
func change = () { g.tag = "z" }
func f = () {
	view t = g.tag
	change()
	Console.write_line(t)
}
`,
		],
		[
			"a method changes `self`",
			"borrow_invalidated_mutation",
			`mv struct Q {
	mv name = "q"
	func reset = (ref self) { self.name = "r" }
	func show = (ref self) {
		view t = self.name
		self.reset()
		Console.write_line(t)
	}
}
`,
		],
		[
			"one branch sets the field",
			"borrow_invalidated_mutation",
			`func f = (ref N n, int k) {
	view t = n.tag
	if k > 0 {
		n.tag = "z"
	}
	Console.write_line(t)
}
`,
		],
		[
			"a slice of it is read later",
			"borrow_invalidated_mutation",
			`func f = (ref N n) {
	view t = n.tag
	view u = t.slice(0, 0)
	n.tag = "z"
	Console.write_line("\\{u.length}")
}
`,
		],
		[
			"the field is taken with `swap`",
			"borrow_invalidated_mutation",
			`func f = (ref N n) {
	view t = n.tag
	var o = mv n.tag swap "z"
	Console.write_line(t + o)
}
`,
		],
		[
			"a later pass of the loop sets it",
			"borrow_invalidated_mutation",
			`func f = (ref N n) {
	view t = n.tag
	for i of 0..3 {
		Console.write_line(t)
		n.tag = "\\{i}"
	}
}
`,
		],
	])("%s", (_, code, source) => {
		expect(codes(source)).toEqual([code]);
	});
});

describe("rejected", () => {
	test.each([
		[
			"moved",
			"borrows_payload_still",
			`func f = (N n) {
	view t = n.tag
	mv u = t
	Console.write_line(u)
}
`,
		],
		[
			"passed with `mv`",
			"borrows_payload_still",
			`func f = (N n, ref List<string> xs) {
	view t = n.tag
	xs.push(mv t)
}
`,
		],
		[
			"copied without `.copy()`",
			"cannot_copy_string",
			`func f = (N n) {
	view t = n.tag
	const u = t
	Console.write_line(u)
}
`,
		],
		[
			"stored in a field",
			"cannot_store_mv",
			`func f = (N n, ref N m) {
	view t = n.tag
	m.tag = t
}
`,
		],
		[
			"captured by a closure",
			"cannot_capture_closure",
			`func g = (func (out int) h) { Console.write_line("\\{h()}") }
func f = (N n) {
	view t = n.tag
	g(() => t.length)
}
`,
		],
		[
			"set again",
			"assign_to_const",
			`func f = (N n) {
	view t = n.tag
	t = "b"
}
`,
		],
		[
			"of a new string",
			"view_binding_requires",
			`func f = (string a) {
	view t = a + "b"
	Console.write_line(t)
}
`,
		],
		[
			"of a literal",
			"view_binding_requires",
			`func f = () {
	view t = "lit"
	Console.write_line(t)
}
`,
		],
		[
			"of a new struct's field",
			"view_binding_requires",
			`func make = (out N) => N()
func f = () {
	view t = make().tag
	Console.write_line(t)
}
`,
		],
	])("%s", (_, code, source) => {
		expect(codes(source)).toContain(code);
	});
});

const { test: run } = output_batch("view_whole_string");

run(
	"nothing is copied, freed twice or leaked",
	`import System

mv struct N {
	mv tag = "x"
	mv string? info = null

	func name = (self, ref out string) {
		view t = self.tag
		return t
	}
}

mv struct O {
	mv n = N()
}

mv struct Q {
	mv o = O()
}

func make = (string tag, out N) {
	var n = N()
	n.tag = tag + "!"
	n.info = tag + "?"
	return n
}

func size = (string s, out int) => s.length
func vsize = (view string s, out int) => s.length

func maybe = (N n, out string?) {
	view i = n.info
	return i
}

func early = (N n, int k, out string) {
	view t = n.tag
	if k > 0 {
		return t
	}
	return "\\{t}\\{k}"
}

func fields = (N n, Map<string, int> m) {
	view t = n.tag
	view i = n.info
	Console.write_line(t)
	if i != null {
		Console.write_line("\\{i} \\{size(i)}")
	}
	Console.write_line("\\{size(t)} \\{vsize(t)} \\{m.get_or(t, -1)} " + t + t.trim() + t.to_uppercase())
	if t == "a!" {
		Console.write_line("same")
	}
	view part = t.slice(0, 1)
	Console.write_line("\\{part.length} \\{part.to_string()}")
}

func deep = (Q q) {
	view t = q.o.n.tag
	Console.write_line(t)
}

func copied = (N n, out string) {
	view t = n.tag
	return t
}

func element = (ref List<N> ns: ns.length > 0) {
	view t = ns.at(0).tag
	Console.write_line(t)
	for i of 0..20 {
		ns.push(make("p\\{i}"))
	}
}

func loop = (List<N> ns) {
	var total = 0
	for n of ns {
		view t = n.tag
		total += t.length
	}
	Console.write_line("\\{total}")
}

func run = (func (out int) h) {
	Console.write_line("\\{h()}")
}

func capture = (N n) {
	view t = n.tag
	const own = t.copy()
	run(() => own.length)
	Console.write_line(t)
}

func locals = (string p, int k) {
	const s = p + "z"
	view a = s
	view b = p
	Console.write_line(a + b + s)
	if k > 0 {
		view c = s
		Console.write_line(c)
	}
}

func stored = (N n, ref List<string> xs) {
	view t = n.tag
	xs.push(t.copy())
	const [string, int] pair = [t.copy(), 1]
	view first = pair._0
	Console.write_line(first)
}

func work = (string s, ref List<string> into) {
	into.push(s + "t")
}

func task = (N n) {
	view t = n.tag
	var got = List<string>()
	async {
		Thread(work(t, ref got)).start()
	}
	Console.write_line(got.at_or(0, "none"))
}

func pause = (N n, out int) {
	view t = n.tag
	var _ = Task.sleep_ms(1)
	return t.length
}

func change = (ref N n) {
	view t = n.tag
	Console.write_line(t)
	n.tag = "changed" + "."
	view u = n.tag
	Console.write_line(u)
}

pub func main = () {
	var m = Map<string, int>()
	m.set("a!", 7)
	var n = make("a")
	fields(n, m)
	var q = Q()
	q.o.n.tag = "deep" + "er"
	deep(q)
	Console.write_line((maybe(n) ?? "none") + early(n, 0) + early(n, 1))
	Console.write_line(copied(n) + n.name())
	var ns = List<N>()
	ns.push(make("one"))
	ns.push(make("two"))
	if ns.length > 0 {
		element(ref ns)
	}
	loop(ns)
	capture(n)
	locals("p", 1)
	var xs = List<string>()
	stored(n, ref xs)
	Console.write_line(xs.at_or(0, ""))
	task(n)
	async {
		var c = Coroutine(pause(n)).start()
		Console.write_line("\\{c.result() !! 0}")
	}
	change(ref n)
}
`,
	"view_whole_string",
	`a!
a? 2
2 2 7 a!a!A!
same
1 a
deeper
a?a!0a!
a!a!
one!
78
2
a!
pzppz
pz
a!
a!
a!t
2
a!
changed.`,
	{ raw: true, js: true },
);
