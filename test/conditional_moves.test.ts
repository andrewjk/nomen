import { output_batch } from "./output_batch";

const batch = output_batch("conditional_moves");

// A `mv struct` moved on some paths is freed on the others. Run under --audit.
batch.test(
	"a parameter moved by one arm",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func pick = (int n, mv Ow a, mv Ow b, mv out Ow) => if n > 0 -> mv a else -> mv b
func f = (int n) {
	const p = pick(n, Ow("a\\{n}"), Ow("b\\{n}"))
	Console.write_line("\\{p.s}")
}

f(1)
f(0)
`,
	"conditional_moves_p1",
	"a1\nb0\n",
	{ audit: true, js: true },
);

batch.test(
	"a parameter moved by an early return",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func pick = (int n, mv Ow a, mv Ow b, mv out Ow) {
	if n > 0 {
		return a
	}
	return b
}
func f = (int n) {
	const p = pick(n, Ow("a\\{n}"), Ow("b\\{n}"))
	Console.write_line("\\{p.s}")
}

f(1)
f(0)
`,
	"conditional_moves_p2",
	"a1\nb0\n",
	{ audit: true, js: true },
);

batch.test(
	"a parameter moved into a local",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func pick = (int n, mv Ow a, mv Ow b, mv out Ow) {
	const r = if n > 0 -> mv a else -> mv b
	return r
}
func f = (int n) {
	const p = pick(n, Ow("a\\{n}"), Ow("b\\{n}"))
	Console.write_line("\\{p.s}")
}

f(1)
f(0)
`,
	"conditional_moves_p3",
	"a1\nb0\n",
	{ audit: true, js: true },
);

batch.test(
	"a parameter passed on by one path",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func take = (mv Ow a) => Console.write_line("\\{a.s}")
func eat = (int n, mv Ow a) {
	if n > 0 {
		take(mv a)
	}
	Console.write_line("done")
}
func f = (int n) {
	eat(n, Ow("a\\{n}"))
}

f(1)
f(0)
`,
	"conditional_moves_p4",
	"a1\ndone\ndone\n",
	{ audit: true, js: true },
);

batch.test(
	"a parameter that is only lent out",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func len = (Ow a, out int) => a.s.length
func g = (mv Ow a, out int) => len(a)
func h = (mv Ow a, out int) {
	const n = len(a)
	return n + len(a)
}
func f = (int n) {
	Console.write_line("\\{g(Ow("a\\{n}"))}")
	Console.write_line("\\{h(Ow("b\\{n}"))}")
}

f(1)
f(0)
`,
	"conditional_moves_r1",
	"2\n4\n2\n4\n",
	{ audit: true, js: true },
);

batch.test(
	"a method stores its parameter on one path",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
mv struct Hold {
	mv Ow o
	mv List<Ow> l
	func #init = (ref self, mv Ow o) {
		self.o = mv o
		self.l = List<Ow>()
	}
	func put = (ref self, int n, mv Ow x) {
		if n > 0 {
			self.o = mv x
		}
	}
	func put2 = (ref self, mv Ow x) {
		if self.l.length > 5 {
			return
		}
		self.l.push(mv x)
	}
}
func f = (int n) {
	var h = Hold(Ow("a"))
	h.put(n, Ow("b\\{n}"))
	h.put2(Ow("cc\\{n}"))
	Console.write_line("\\{h.o.s} \\{h.l.length}")
}

f(1)
f(0)
`,
	"conditional_moves_r2",
	"b1 1\na 1\n",
	{ audit: true, js: true },
);

batch.test(
	"a parameter moved in a loop",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func pick = (int n, mv Ow a, mv out Ow?) => if n > 0 -> mv a else -> null
func eat = (mv Ow a) {
	Console.write_line("eat \\{a.s}")
}
func loop = (mv Ow a) {
	var i = 0
	while i < 3 {
		if i == 1 {
			eat(mv a)
			return
		}
		i += 1
	}
}
func f = (int n) {
	const x = Ow("a\\{n}")
	const y = pick(n, mv x)
	if y != null {
		Console.write_line("\\{y.s}")
	}
	loop(Ow("l\\{n}"))
}

f(1)
f(0)
`,
	"conditional_moves_r3",
	"a1\neat l1\neat l0\n",
	{ audit: true, js: true },
);

batch.test(
	"locals moved on one path, then assigned",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}

func f = (int n) {
	var a = ow(1)
	if n > 0 {
		const b = mv a
		Console.write_line("\\{b == null}")
	}
	a = ow(2)
	Console.write_line("\\{a == null}")
	if n > 0 {
		a = null
	}
	var c = Ow("c")
	if n > 0 {
		const d = mv c
		Console.write_line(d.s)
	}
	c = Ow("c2")
	Console.write_line(c.s)
}

f(1)
f(0)
`,
	"conditional_moves_r5",
	"false\nfalse\nc\nc2\nfalse\nc2\n",
	{ audit: true, js: true },
);

batch.test(
	"a nullable local moved in a loop",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func keep = (mv Ow? a, int n, mv out Ow?) {
	if n > 0 {
		return a
	}
	return null
}
func f = (int n) {
	var a = ow(1)
	var i = 0
	while i < 3 {
		if i == n {
			var l = List<Ow?>()
			l.push(mv a)
			a = Ow("again")
		}
		i += 1
	}
	const x = keep(ow(1), n)
	Console.write_line("\\{x == null}")
}

f(1)
f(0)
`,
	"conditional_moves_r6",
	"false\ntrue\n",
	{ audit: true, js: true },
);

batch.test(
	"a nullable local passed on by one path",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func eat = (mv Ow? a) {
	Console.write_line("eat \\{a == null}")
}
func f = (int n) {
	var a = ow(1)
	if n > 0 {
		eat(mv a)
		a = Ow("again")
	}
	Console.write_line("\\{a == null}")
}

f(1)
f(0)
`,
	"conditional_moves_t2",
	"eat false\nfalse\nfalse\n",
	{ audit: true, js: true },
);

batch.test(
	"a nullable parameter returned by one path",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func keep = (mv Ow? a, int n, mv out Ow?) {
	if n > 0 {
		return a
	}
	return null
}
func f = (int n) {
	const x = keep(ow(1), n)
	Console.write_line("\\{x == null}")
}

f(1)
f(0)
`,
	"conditional_moves_t3",
	"false\ntrue\n",
	{ audit: true, js: true },
);

batch.test(
	"a nullable local stored on one path",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
mv struct Hold {
	mv Ow? o
}
func f = (int n) {
	var h = Hold(null)
	const a = ow(1)
	if n > 0 {
		h.o = mv a
	}
	Console.write_line("\\{h.o == null}")
	const b = ow(1)
	if n == 0 {
		const g = Hold(mv b)
		Console.write_line("\\{g.o == null}")
	}
}

f(1)
f(0)
`,
	"conditional_moves_t4",
	"false\ntrue\nfalse\n",
	{ audit: true, js: true },
);

batch.test(
	"pushed on one path",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}

func f = (int n) {
	var l = List<Ow>()
	const a = Ow("a")
	const b = Ow("b")
	if n > 0 {
		l.push(mv a)
	} else {
		l.push(mv b)
	}
	Console.write_line("\\{l.at(0).s}")
	var m = List<Ow?>()
	const c = ow(1)
	if n > 0 {
		m.push(mv c)
	}
	Console.write_line("\\{m.length}")
}

f(1)
f(0)
`,
	"conditional_moves_u1",
	"a\n1\nb\n0\n",
	{ audit: true, js: true },
);

batch.test(
	"parameters returned by some paths",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func add = (int n, mv List<Ow> l, mv Ow x, mv out List<Ow>) {
	if n > 0 {
		l.push(mv x)
	}
	return l
}
func grow = (int n, mv Ow x, mv out Ow) {
	x.s += "!"
	if n > 0 {
		return Ow("new")
	}
	return x
}
func sw = (int n, mv Ow a, mv out Ow) {
	switch {
		case n == 0 {
			return a
		}
		case n == 1 {
			return Ow("one")
		}
	}
	return Ow("other")
}
func both = (int n, mv Ow a, mv Ow b, mv out Ow) {
	var res = mv a
	if n > 0 {
		res = mv b
	}
	return res
}
func f = (int n) {
	const l = add(n, List<Ow>(), Ow("x"))
	Console.write_line("\\{l.length}")
	const m = grow(n, Ow("y"))
	Console.write_line("\\{m.s}")
	const r = sw(n, Ow("s"))
	Console.write_line(r.s)
	const q = both(n, Ow("p"), Ow("q"))
	Console.write_line(q.s)
}

f(1)
f(0)
`,
	"conditional_moves_u2",
	"1\nnew\none\nq\n0\ny!\ns\np\n",
	{ audit: true, js: true },
);

batch.test(
	"nullable moves in arms",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}

func f = (int n) {
	const a = ow(1)
	var b = ow(1)
	if n > 0 {
		b = mv a
		Console.write_line("\\{b == null}")
	}
	const c = ow(1)
	const Ow? d = if n > 0 -> mv c else -> null
	Console.write_line("\\{d == null}")
	const e = ow(1)
	const Ow? g = match n {
		case 1 -> mv e
		case _ -> null
	}
	Console.write_line("\\{g == null}")
}

f(1)
f(0)
`,
	"conditional_moves_x1",
	"false\nfalse\nfalse\ntrue\ntrue\n",
	{ audit: true, js: true },
);

batch.test(
	"nullable moves by ??, a map, a parameter and a loop",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func three = (int n, mv Ow a, mv Ow? b, mv Ow c, mv out Ow) {
	if n == 0 {
		return c
	}
	const d = mv b
	if d == null {
		return a
	}
	return Ow("z")
}
func eat = (mv Ow? a) {
	Console.write_line("\\{a == null}")
}
func f = (int n) {
	const a = ow(1)
	var k = Ow("k")
	if n > 0 {
		k = mv a ?? Ow("d")
	}
	Console.write_line(k.s)
	const c = ow(1)
	var m = Map<int, Ow?>()
	if n > 0 {
		m.set(1, mv c)
	}
	Console.write_line("\\{m.length}")
	const x = three(n, Ow("a"), ow(1), Ow("c"))
	Console.write_line(x.s)
	var i = 0
	while i < 3 {
		const l = ow(1)
		i += 1
		if i == 2 {
			eat(mv l)
			continue
		}
	}
}

f(1)
f(0)
`,
	"conditional_moves_x2",
	"o1\n1\nz\nfalse\nk\n0\nc\nfalse\n",
	{ audit: true, js: true },
);

batch.test(
	"assigning a ?? to a struct",
	`
mv struct Ow {
	mv string s
}
func ow = (int n, out Ow?) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return null
}
func f = (int n) {
	var k = Ow("k")
	if n > 0 {
		k = Ow("k2")
	}
	Console.write_line(k.s)
}
func g = (int n) {
	var k = Ow("k")
	k = ow(n) ?? Ow("k2")
	Console.write_line(k.s)
}
func h = (int n) {
	var k = Ow("k")
	const a = ow(n)
	if n > 0 {
		k = mv a ?? Ow("k2")
	}
	Console.write_line(k.s)
}

f(1)
f(0)
g(1)
g(0)
h(1)
h(0)
`,
	"conditional_moves_y3",
	"k2\nk\no1\nk2\no1\nk\n",
	{ audit: true, js: true },
);

batch.test(
	"assigning a !! to a struct",
	`
mv struct Ow {
	mv string s
}
error Bad {
	case bad
}
func ow = (int n, mv out Ow ! Bad) {
	if n > 0 {
		return Ow("o\\{n}")
	}
	return .bad
}
func g = (int n) {
	var k = Ow("k")
	k = ow(n) !! Ow("k2")
	Console.write_line(k.s)
}
func p = (int n, out ! Bad) {
	var k = Ow("k")
	k = ow(n)!
	Console.write_line(k.s)
}
func h = (int n) {
	var k = Ow("k")
	const r = ow(n)
	k = mv r !! Ow("k3")
	Console.write_line(k.s)
}

g(1)
g(0)
const a = p(1)
const b = p(0)
h(1)
h(0)
`,
	"conditional_moves_y4",
	"o1\nk2\no1\no1\nk3\n",
	{ audit: true, js: true },
);

// A task's packed arguments also free a moved struct its function gives away,
// but not one the function frees through its local.
batch.test(
	"a moved parameter lent to a task by a spawned function",
	`
func send_one = (Channel<string> done, mv string s) {
	done.send(mv s)
}
func work = (mv Channel<string> done, out string) {
	async {
		Thread(send_one(done, "a")).start()
	}
	return done.receive() !! "?"
}

const c = Channel<string>()
const d = Channel<string>()
async {
	var f = Coroutine(work(mv c)).start()
	Console.write_line(f.result() !! "failed")
	var t = Thread(work(mv d)).start()
	Console.write_line(t.result() !! "failed")
}
`,
	"conditional_moves_spawn_lent",
	"a\na\n",
	{ audit: true },
);

batch.test(
	"a moved parameter given away by one arm of a spawned function",
	`
mv struct Ow {
	mv string s
}
func pick = (int n, mv Ow a, mv Ow b, out string) {
	const p = if n > 0 -> mv a else -> mv b
	return p.s + "!"
}

async {
	var f = Coroutine(pick(1, Ow("a\\{1}"), Ow("b\\{1}"))).start()
	Console.write_line(f.result() !! "failed")
	var t = Thread(pick(0, Ow("a\\{0}"), Ow("b\\{0}"))).start()
	Console.write_line(t.result() !! "failed")
}
`,
	"conditional_moves_spawn_arm",
	"a1!\nb0!\n",
	{ audit: true },
);
