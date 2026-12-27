import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { compile_module } from "./spec/_helpers";

// `for mv x of list` takes the list and hands the body each element. It is
// also how a list of values that must be finished (`final func`) is emptied.

const TX = `
mv struct Tx {
	mv string name
	final func commit = (self) {
		Console.write("c\\{self.name} ")
	}
	final func rollback = (self) {
		Console.write("r\\{self.name} ")
	}
}
func begin = (int n, out Tx) {
	return Tx("t\\{n}")
}
func open_all = (int count, out List<Tx>) {
	var open = List<Tx>()
	for i of 0..count {
		open.push(begin(i))
	}
	return open
}
`;

describe("for mv", () => {
	const batch = output_batch("for_mv");

	batch.test(
		"finishes each value, first to last",
		`${TX}
func finish = (mv List<Tx> open) {
	var n = 0
	for mv t of open; n += 1 {
		if n % 2 == 0 {
			t.commit()
			continue
		}
		t.rollback()
	}
	Console.write("n=\\{n} ")
}
finish(mv open_all(5))
finish(mv open_all(0))
for mv t of open_all(2) {
	t.commit()
}
`,
		"for_mv_finish",
		"ct0 rt1 ct2 rt3 ct4 n=5 n=0 ct0 ct1 ",
		{ js: true },
	);
	batch.test(
		"a field a finisher takes apart",
		`${TX}
mv struct Batch {
	mv open = List<Tx>()
	func add = (ref self, int n) {
		self.open.push(begin(n))
	}
	final func commit = (self) {
		for mv t of self.open {
			t.commit()
		}
	}
}
var b = Batch()
b.add(7)
b.add(8)
b.commit()
`,
		"for_mv_field",
		"ct7 ct8 ",
		{ js: true },
	);
	batch.test(
		"strings, and leaving early",
		`
var names = List<string>()
for i of 0..4 {
	names.push("s\\{i}")
}
var kept = List<string>()
for mv s of names {
	if s == "s2" {
		break
	}
	kept.push(mv s)
}
for s of kept {
	Console.write("\\{s} ")
}
`,
		"for_mv_strings",
		"s0 s1 ",
		{ js: true },
	);
	batch.test(
		"each element ends with its pass, and the rest when the loop is left",
		`
mv struct Noisy {
	var int id
	func #destroy = (self) {
		Console.write("~\\{self.id} ")
	}
}
func run = () {
	var xs = List<Noisy>()
	for i of 0..4 {
		xs.push(Noisy(i))
	}
	for mv x of xs {
		Console.write("\\{x.id} ")
		if x.id == 1 {
			break
		}
	}
	Console.write("after ")
}
run()
`,
		"for_mv_destroy",
		"0 ~0 1 ~1 ~3 ~2 after ",
	);
	batch.test(
		"plain numbers",
		`
var ns = List<int>()
ns.push(3)
ns.push(4)
var total = 0
for mv n of ns {
	total += n
}
Console.write("\\{total}")
`,
		"for_mv_numbers",
		"7",
		{ js: true },
	);
	batch.test(
		"a loop inside a loop, with pop first",
		`${TX}
for round of 0..2 {
	var open = open_all(3)
	if open.length > 0 {
		const last = open.pop()
		last.rollback()
	}
	for mv t of open {
		for i of 0..3 {
			if i == 1 {
				break
			}
		}
		t.commit()
	}
}
`,
		"for_mv_nested",
		"rt2 ct0 ct1 rt2 ct0 ct1 ",
		{ js: true },
	);
});

describe("what for mv rejects", () => {
	const errors_in = (body: string) =>
		compile_module(`${TX}
pub func main = () {
	var open = open_all(2)
${body}
}`).map((e) => e.message);
	const NEEDS = "each Tx in it must be finished with commit() or rollback()";
	const EMPTY = "for mv t of open {\nt.commit()\n}";

	test.each([
		[
			"never emptied",
			"",
			`'open' must be emptied with 'for mv x of open' before it goes out of scope — ${NEEDS}`,
		],
		[
			"an element not finished",
			"for mv t of open {\n}",
			"'t' must be finished with commit() or rollback() before it goes out of scope — Tx has no #destroy, so it can't end on its own",
		],
		[
			"break",
			"for mv t of open {\nt.commit()\nbreak\n}",
			`This break would leave the rest of the list unfinished — ${NEEDS}, so let the loop reach the end`,
		],
		[
			"return from a loop inside",
			"for mv t of open {\nt.commit()\nfor i of 0..2 {\nreturn\n}\n}",
			`This return would leave the rest of the list unfinished — ${NEEDS}, so let the loop reach the end`,
		],
		[
			"clear",
			`open.clear()\n${EMPTY}`,
			"'clear' can't be used on a list of Tx: it could drop one without finishing it --> take them out with 'pop', 'remove_at' or a 'for mv' loop",
		],
		[
			"replacing the list",
			`open = open_all(1)\n${EMPTY}`,
			`'open' must be emptied with 'for mv x of open' before it is replaced — ${NEEDS}`,
		],
		[
			"using the list after",
			`${EMPTY}\nConsole.write("\\{open.length}")`,
			"Variable 'open' used after mv",
		],
		[
			"emptied on one path",
			`if open.length > 1 {\n${EMPTY}\n}`,
			`'open' is emptied on some paths but not others — it must be emptied with 'for mv x of open' on every path, because ${NEEDS}`,
		],
		[
			"a dropped call result",
			`open_all(1)\n${EMPTY}`,
			"This list of Tx is dropped without finishing what is in it — loop over it with 'for mv x of …', or discard it on purpose with '_ = …'",
		],
		[
			"a borrowing loop over a call",
			`for t of open_all(1) {\n}\n${EMPTY}`,
			`This list must be emptied with 'for mv x of …' before it goes out of scope — ${NEEDS}`,
		],
		[
			"a closure",
			`const f = () => open.length\n${EMPTY}`,
			"Cannot capture 'open' in a closure: each Tx in it must be finished with commit() or rollback(), and a closure would drop them unfinished",
		],
		[
			"an array",
			`const xs = [1, 2]\nfor mv x of xs {\n}\n${EMPTY}`,
			"'for mv' takes the elements of a List, and this isn't one --> write 'for x of …' to read them",
		],
		[
			"a pattern",
			`for mv [a, b] of open {\n}`,
			"'mv' can't take a '[a, b]' pattern apart: write 'for mv x of …' and take its parts in the loop",
		],
		[
			"replacing one value",
			`var one = begin(1)\none = begin(2)\none.commit()\n${EMPTY}`,
			"'one' must be finished with commit() or rollback() before it is replaced — Tx has no #destroy, so it can't end on its own",
		],
	])("%s", (_name, body, message) => {
		expect(errors_in(body)).toEqual([message]);
	});

	test("reading, borrowing, moving on and discarding are fine", () => {
		expect(
			compile_module(`${TX}
func count = (List<Tx> open, out int) {
	return open.length
}
func show = (ref List<Tx> open) {
	for t of open {
		Console.write(t.name)
	}
	open.push(begin(9))
}
func pass_on = (mv List<Tx> open, out List<Tx>) {
	open.reverse()
	return open
}
pub func main = () {
	var open = open_all(2)
	show(ref open)
	Console.write("\\{count(open)}")
	const rest = pass_on(mv open)
	_ = mv rest
}`).map((e) => e.message),
		).toEqual([]);
	});

	test("a field list needs a finisher that empties it", () => {
		expect(
			compile_module(`${TX}
mv struct Holder {
	mv open = List<Tx>()
}
mv struct Forgets {
	mv open = List<Tx>()
	final func done = (self) {
	}
}`).map((e) => e.message),
		).toEqual([
			"Holder holds a list of Tx, which must be finished with commit() or rollback() — give Holder a 'final func' that moves it out and finishes it",
			"'self.open' must be finished before it goes out of scope — move it out ('const open = mv self.open') and loop 'for mv x of open'",
		]);
	});
});
