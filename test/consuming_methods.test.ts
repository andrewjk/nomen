import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { compile_module } from "./spec/_helpers";

const batch = output_batch("consuming_methods");

// Consuming methods (`func commit = (mv self, …)`): calling one moves the
// receiver into the call, exactly like an `mv` argument. The parser lowers
// the method to a static with an ordinary `mv` parameter named `self`, and
// the checker rewrites `t.commit(x)` to `Tx.commit(mv t, x)`.

describe("consuming methods", () => {
	batch.test(
		"the receiver moves into the call",
		`
mv struct Tx {
	var int id
	mv string name
	func commit = (mv self, int extra) {
		Console.write("commit \\{self.id} \\{self.name} \\{extra}|")
	}
	func into_name = (mv self, out string) {
		return mv self.name
	}
	func chain = (mv self) {
		Console.write("chain \\{self.id}|")
		self.commit(0)
	}
	func #destroy = (self) {
		Console.write("~\\{self.id}|")
	}
}

func make = (int id, out Tx) {
	return Tx(id, "made".to_string())
}

func maybe = (bool b) {
	const t = Tx(2, "two".to_string())
	if b {
		t.commit(9)
	}
	Console.write("end \\{b}|")
}

const t = Tx(1, "one".to_string())
t.commit(5)
maybe(true)
maybe(false)
const n = Tx(3, "three".to_string()).into_name()
Console.write("got \\{n}|")
make(4).commit(1)
const c = Tx(5, "five".to_string())
c.chain()
Console.write("end")
`,
		"consuming_receiver_moves",
		"commit 1 one 5|~1|commit 2 two 9|~2|end true|end false|~2|~3|got three|commit 4 made 1|~4|chain 5|commit 5 five 0|~5|end",
	);

	batch.test(
		"generic structs, generic functions and extends",
		`
mv struct Cell<T> {
	mv T value
	var int tag
	func into_value = (mv self, out T) {
		return mv self.value
	}
	func #destroy = (self) {
		Console.write("~cell \\{self.tag}|")
	}
}

func unwrap<T> = (mv Cell<T> c, out T) {
	return c.into_value()
}

mv struct Plain {
	var int n
}

extend struct Plain {
	func finish = (mv self, out int) {
		return self.n * 2
	}
}

const c = Cell<string>("hello".to_string(), 1)
const v = c.into_value()
Console.write("got \\{v}|")
Console.write("int \\{unwrap(Cell<int>(42, 2))}|")
const p = Plain(21)
Console.write("plain \\{p.finish()}")
`,
		"consuming_generic",
		"~cell 1|got hello|~cell 2|int 42|plain 42",
	);

	// The C backend's static-call path lacked the owning-struct owns flag a
	// free call has: a conditional `Tx.commit(mv t)` left `t` undestroyed on
	// the path that didn't move it.
	batch.test(
		"a conditional mv into a static method keeps the other path's destroy",
		`
mv struct Res {
	var int id
	func take = (mv Res r) {
		Console.write("take \\{r.id}|")
	}
	func #destroy = (self) {
		Console.write("~\\{self.id}|")
	}
}

func maybe = (bool b, int id) {
	const r = Res(id)
	if b {
		Res.take(mv r)
	}
	Console.write("end \\{id}|")
}

maybe(true, 1)
maybe(false, 2)
`,
		"static_conditional_mv",
		"take 1|~1|end 1|end 2|~2|",
	);
});

describe("consuming method errors", () => {
	const program = (body: string) => `
mv struct Tx {
	var int id
	func commit = (mv self) {
	}
	func peek = (self, out int) {
		return self.id
	}
}

${body}
`;
	const messages = (body: string) => compile_module(program(body)).map((e) => e.message);

	test("using the receiver after consuming it", () => {
		expect(
			messages(`pub func main = () {
	const t = Tx(1)
	t.commit()
	Console.write("\\{t.peek()}")
}`),
		).toEqual(["Variable 't' used after mv"]);
	});

	test("consuming a borrowed parameter", () => {
		expect(
			messages(`func f = (Tx t) {
	t.commit()
}
func g = (ref Tx t) {
	t.commit()
}
pub func main = () {
}`),
		).toEqual([
			"'commit' consumes its receiver, but 't' is borrowed — declare it 'mv' to own it",
			"'commit' consumes its receiver, but 't' is borrowed — declare it 'mv' to own it",
		]);
	});

	test("consuming self from a method that only borrows it", () => {
		const errors = compile_module(`
mv struct Tx {
	var int id
	func commit = (mv self) {
	}
	func bad = (self) {
		self.commit()
	}
}

pub func main = () {
}
`).map((e) => e.message);
		expect(errors).toEqual([
			"'commit' consumes its receiver, but 'self' is borrowed here — only a method that takes 'mv self' can consume it",
		]);
	});

	test("consuming a container's element in place", () => {
		expect(
			messages(`pub func main = () {
	var list = List<Tx>()
	list.push(Tx(1))
	list.at(0).commit()
}`),
		).toEqual([
			"'commit' consumes its receiver — a container's element can't be consumed in place; remove it from the container first",
		]);
	});

	test("consuming inside a loop", () => {
		expect(
			messages(`pub func main = () {
	const t = Tx(1)
	for i of 0..2 {
		t.commit()
	}
}`),
		).toEqual(["Variable 't' is moved inside a loop — the next iteration would use it after mv"]);
	});

	test("mv self is only for struct methods; other keywords are named", () => {
		const errors = compile_module(`
trait Closer {
	func close = (mv self)
}

mv struct Tx {
	var int id
	func bad = (var self) {
	}
}

pub func main = () {
}
`).map((e) => e.message);
		expect(errors).toEqual([
			"'mv self' is only allowed on a struct's methods",
			"'var self' is not allowed — use 'ref self' to mutate, 'mv self' to consume, or bare 'self' for read-only access",
		]);
	});
});

// Finishers (`final func`): consuming methods that END the value — its
// `#destroy` doesn't run after one (the fields it didn't move out are still
// freed). A type with finishers and no `#destroy` can't end on its own, so
// every value must reach a finisher (or be moved on) on every path.
describe("finishers", () => {
	batch.test(
		"a finisher replaces #destroy",
		`
mv struct Tx {
	var int id
	mv string name
	final func commit = (self) {
		Console.write("commit \\{self.id} \\{self.name}|")
	}
	pub final func rollback = (self, string why) {
		Console.write("rollback \\{self.id} \\{why}|")
	}
	func #destroy = (self) {
		Console.write("~\\{self.id}|")
	}
}

mv struct Lease<T> {
	mv T value
	final func release = (self, out T) {
		return mv self.value
	}
	func #destroy = (self) {
		Console.write("~lease|")
	}
}

const final = 3
const t = Tx(1, "one".to_string())
t.commit()
const u = Tx(2, "two".to_string())
u.rollback("nope")
const v = Tx(final, "three".to_string())
const l = Lease<string>("hi".to_string())
Console.write("\\{l.release()}|")
const k = Lease<string>("kept".to_string())
Console.write("end|")
`,
		"finisher_replaces_destroy",
		"commit 1 one|rollback 2 nope|hi|end|~3|~lease|",
	);

	batch.test(
		"a type without #destroy is finished on every path",
		`
mv struct Tx {
	var int id
	final func commit = (self) {
		Console.write("commit \\{self.id}|")
	}
	final func rollback = (self) {
		Console.write("rollback \\{self.id}|")
	}
}

func both = (bool b) {
	const t = Tx(1)
	if b {
		t.commit()
	} else {
		t.rollback()
	}
}

func early = (bool b) {
	const t = Tx(2)
	if b {
		t.rollback()
		return
	}
	t.commit()
}

func made = (out Tx) {
	const t = Tx(3)
	return t
}

func passed = (mv Tx t) {
	t.commit()
}

func next = (mv Tx t, out Tx) {
	const id = t.id
	t.commit()
	return Tx(id + 1)
}

both(true)
both(false)
early(true)
early(false)
made().commit()
passed(Tx(4))
next(Tx(5)).commit()
for i of 6..8 {
	const t = Tx(i)
	if i == 7 {
		t.rollback()
		continue
	}
	t.commit()
}
const d = Tx(9)
_ = mv d
Console.write("end")
`,
		"finisher_every_path",
		"commit 1|rollback 1|rollback 2|commit 2|commit 3|commit 4|commit 5|commit 6|commit 6|rollback 7|end",
	);
});

describe("finisher errors", () => {
	const program = (body: string) => `
mv struct Tx {
	var int id
	final func commit = (self) {
	}
	final func rollback = (self) {
	}
}

func make = (out Tx) {
	return Tx(1)
}

${body}
`;
	const messages = (body: string) => compile_module(program(body)).map((e) => e.message);
	const unended = (exit: string) =>
		`'t' must be finished with commit() or rollback() ${exit} — Tx has no #destroy, so it can't end on its own`;

	test("forgetting to finish", () => {
		expect(
			messages(`pub func main = () {
	const t = Tx(1)
}`),
		).toEqual([unended("before it goes out of scope")]);
	});

	test("finishing on one path only", () => {
		expect(
			messages(`func f = (bool b) {
	const t = Tx(1)
	if b {
		t.commit()
	}
}`),
		).toEqual([
			"'t' is finished on some paths but not others — every path must end it with commit() or rollback() (Tx has no #destroy)",
		]);
	});

	test("returning, breaking or owning a parameter without finishing", () => {
		expect(
			messages(`func f = (bool b) {
	const t = Tx(1)
	if b {
		return
	}
	t.commit()
}

func g = () {
	for i of 0..3 {
		const t = Tx(i)
		if i == 1 {
			break
		}
		t.commit()
	}
}

func h = (mv Tx t) {
}`),
		).toEqual([
			unended("before this return"),
			unended("before this break leaves the loop"),
			unended("before it goes out of scope"),
		]);
	});

	test("dropping a result", () => {
		const dropped =
			"This Tx is dropped without being finished — call commit() or rollback() on it, or discard it on purpose with '_ = …'";
		expect(
			messages(`pub func main = () {
	make()
	Tx(2)
}`),
		).toEqual([dropped, dropped]);
	});

	test("holding a value that must be finished", () => {
		expect(
			messages(`mv struct Holder {
	mv Tx tx
}

mv struct Kept {
	mv Tx tx
	final func done = (self) {
		const tx = mv self.tx
		tx.commit()
	}
	func #destroy = (self) {
	}
}

mv struct Forgets {
	mv Tx tx
	final func done = (self) {
	}
}

func f = (Tx[] a) {
	var Tx? n = null
	const l = StableList<Tx>()
}

func g = () {
	const t = Tx(1)
	var func (out int) f = (out int) => t.id
	f()
	t.commit()
}`),
		).toEqual([
			"Holder holds a Tx, which must be finished with commit() or rollback() — give Holder a 'final func' that moves it out and finishes it",
			"Kept holds a Tx, which must be finished with commit() or rollback() — give Kept a 'final func' that moves it out and finishes it, instead of a #destroy",
			"'self.tx' must be finished before it goes out of scope — move it out ('const tx = mv self.tx') and call commit() or rollback() on it",
			"A Tx can't be held in 'Tx[]' yet — it must be finished with commit() or rollback(), so keep it in a local, a parameter or a List",
			"A Tx can't be held in 'Tx?' yet — it must be finished with commit() or rollback(), so keep it in a local, a parameter or a List",
			"A Tx can't be held in 'StableList<Tx>' yet — it must be finished with commit() or rollback(), so keep it in a local, a parameter or a List",
			"Cannot capture 't' in a closure: a Tx must be finished with commit() or rollback(), and a closure would drop it unfinished",
		]);
	});

	test("final needs an owned receiver on a struct", () => {
		const errors = compile_module(`
mv struct Tx {
	var int id
	final func a = (ref self) {
	}
	final func b = () {
	}
	func #destroy = (self) {
	}
}

final func c = () {
}

pub func main = () {
}
`).map((e) => e.message);
		expect(errors).toEqual([
			"a 'final' func ends the value, so it takes 'self', not 'ref self'",
			"a 'final' func ends the value it's called on — declare its receiver: 'final func b = (self)'",
			"'final' is only allowed on a struct's methods",
		]);
	});
});

// A borrowed value (a bare or `ref` parameter, or a borrowed `self`) can't be
// moved whole into an `mv` parameter: its owner destroys it too.
describe("moving borrowed values", () => {
	test("a borrowed parameter or receiver can't be moved into an mv parameter", () => {
		const errors = compile_module(`
mv struct Tx {
	var int id
	func take = (mv Tx t) {
	}
	func via_ref = (ref self) {
		self.id = 2
		Tx.take(mv self)
	}
	func via_self = (self) {
		Tx.take(mv self)
	}
	func #destroy = (self) {
	}
}

func bare = (Tx t) {
	Tx.take(mv t)
}

func by_ref = (ref Tx t) {
	t.id = 3
	Tx.take(mv t)
}
`).map((e) => e.message);
		const self_error =
			"cannot move 'self' out — this method only borrows its receiver; declare it 'mv self' to consume it";
		expect(errors).toEqual([
			self_error,
			self_error,
			"cannot move 't' out — it is a parameter, so the caller still owns it; declare it 'mv' (and pass it with 'mv' at the call site), or .copy() it",
			"cannot move 't' out — it is a 'ref' parameter, so the caller still owns it; declare it 'mv' (and pass it with 'mv' at the call site), or .copy() it",
		]);
	});
});

// Partial moves: `mv root.field` takes one field out of an owned value — a
// local, an `mv` parameter, or `self` in a consuming method or finisher — and
// the root then frees only its remaining fields.
describe("partial moves", () => {
	batch.test(
		"fields move out of owned values",
		`
mv struct Cell {
	mv string text
	func #destroy = (self) {
		Console.write("~\\{self.text}|")
	}
}

func eat = (mv Cell c) {
	Console.write("eat \\{c.text}|")
}

mv struct Pair {
	mv Cell a
	mv Cell b
	var int n
	final func split = (self) {
		eat(mv self.a)
		Console.write("split \\{self.n} \\{self.b.text}|")
	}
	func #destroy = (self) {
		Console.write("~pair|")
	}
}

mv struct Plain {
	mv Cell a
	mv string s
	mv Cell b
}

func plain_split = (mv Plain p) {
	eat(mv p.b)
	Console.write("plain \\{p.s}|")
}

func local_split = () {
	var l = Plain(Cell("l1".to_string()), "t".to_string(), Cell("l2".to_string()))
	var c = Cell("tmp".to_string())
	c = mv l.a
	Console.write("c \\{c.text}|")
	const b = mv l.b
	Console.write("b \\{b.text}|")
}

const p = Pair(Cell("x".to_string()), Cell("y".to_string()), 7)
p.split()
plain_split(Plain(Cell("q".to_string()), "s".to_string(), Cell("r".to_string())))
local_split()
Console.write("end")
`,
		"partial_moves",
		"eat x|~x|split 7 y|~y|eat r|~r|plain s|~q|~tmp|c l1|b l2|~l1|~l2|end",
	);

	// A field moved out with a swap into an existing variable (C dropped the
	// variable's scope-exit destroy: the moved-in value leaked).
	batch.test(
		"a swapped-out field is owned by the variable it lands in",
		`
mv struct Cell {
	mv string text
	func #destroy = (self) {
		Console.write("~\\{self.text}|")
	}
}

mv struct Plain {
	mv Cell a
}

func f = () {
	var l = Plain(Cell("l1".to_string()))
	var c = Cell("tmp".to_string())
	c = mv l.a swap Cell("new".to_string())
	Console.write("c \\{c.text}|")
}

f()
Console.write("end")
`,
		"swap_field_into_var",
		"~tmp|c l1|~new|~l1|end",
	);

	batch.test(
		"a finisher finishes the values its fields hold",
		`
mv struct Tx {
	var int id
	final func commit = (self) {
		Console.write("commit \\{self.id}|")
	}
	final func rollback = (self) {
		Console.write("rollback \\{self.id}|")
	}
}

mv struct Session {
	mv Tx tx
	mv string user
	final func close = (self) {
		const tx = mv self.tx
		tx.commit()
		Console.write("closed \\{self.user}|")
	}
	final func abort = (self) {
		const tx = mv self.tx
		tx.rollback()
	}
}

func run = (bool ok, int id) {
	const s = Session(Tx(id), "ann".to_string())
	if ok {
		s.close()
	} else {
		s.abort()
	}
}

run(true, 1)
run(false, 2)
Console.write("end")
`,
		"finisher_holds_finishers",
		"commit 1|closed ann|rollback 2|end",
	);
});

describe("partial move errors", () => {
	test("what a partial move allows", () => {
		const errors = compile_module(`
mv struct Cell {
	mv string text
}

mv struct Plain {
	mv Cell a
	mv Cell b
	func look = (self) {
	}
}

mv struct Guarded {
	mv Cell a
	func #destroy = (self) {
	}
}

func take = (mv Plain p) {
}

func f = (mv Plain p, bool c) {
	const a = mv p.a
	const a2 = mv p.a
	Console.write(p.a.text)
	p.look()
	take(mv p)
	if c {
		const b = mv p.b
	}
}

func g = (mv Guarded g) {
	const a = mv g.a
}
`).map((e) => e.message);
		expect(errors).toEqual([
			"Variable 'p.a' used after mv",
			"Variable 'p.a' used after mv",
			"Variable 'p' used after one of its fields was moved out — only its remaining fields can be used",
			"Variable 'p' used after one of its fields was moved out — only its remaining fields can be used",
			"cannot mv 'b' out of 'p' here — a field can only be moved out in the block that declares 'p' (or use 'mv ... swap <replacement>')",
			"cannot mv 'a' out of 'g' — Guarded has a #destroy, which would run on the rest; take it apart in a 'final func' of Guarded, or use 'mv ... swap <replacement>'",
		]);
	});
});

// Nothing has a value that a call just made once its field has been read.
describe("a value that must be finished, used where it is made", () => {
	const errors_of = (body: string) =>
		compile_module(`
mv struct Tx {
	var int id
	func show = (self, out int) => self.id
	final func commit = (self) {}
}
func begin = (out Tx) => Tx(5)
func all = (out List<Tx>) => List<Tx>()
func look = (Tx t) {}
func f = (mv List<Tx> txs) {
	${body}
	for mv t of txs { t.commit() }
}`).map((e) => e.message);
	const DROPPED =
		"This Tx is dropped without being finished — keep it in a variable, so it can be finished with commit()";

	test("is an error when nothing finishes it", () => {
		expect(errors_of("_ = begin().id")).toEqual([DROPPED]);
		expect(errors_of("_ = Tx(4).id")).toEqual([DROPPED]);
		expect(errors_of("_ = begin().show()")).toEqual([DROPPED]);
		expect(errors_of("look(begin())")).toEqual([DROPPED]);
		expect(errors_of("_ = all().length")).toEqual([
			"This list of Tx is dropped without being finished — keep it in a variable, so it can be emptied with 'for mv x of it'",
		]);
	});

	test("is fine when it is finished, or something still has it", () => {
		expect(errors_of("begin().commit()")).toEqual([]);
		expect(errors_of("if txs.length > 0 { _ = txs.at(0).id + txs.at(0).show() }")).toEqual([]);
		expect(errors_of("for mv t of all() { t.commit() }")).toEqual([]);
	});
});
