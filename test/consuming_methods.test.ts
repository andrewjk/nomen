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

func f = (Tx[] a) {
	var Tx? n = null
	const l = List<Tx>()
}`),
		).toEqual([
			"A Tx can't be a field yet — it must be finished with commit() or rollback(), and a field can't be moved out to finish it",
			"A Tx can't be held in 'Tx[]' yet — it must be finished with commit() or rollback(), so keep it in a local or parameter",
			"A Tx can't be held in 'Tx?' yet — it must be finished with commit() or rollback(), so keep it in a local or parameter",
			"A Tx can't be held in 'List<Tx>' yet — it must be finished with commit() or rollback(), so keep it in a local or parameter",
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
