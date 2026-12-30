import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("self_constraints");

// A constraint on `self` is checked where the method is called.

batch.test(
	"calls that meet the constraint",
	`
import System
struct S {
	var int n
	pub func top = (self: self.n > 0, out int) { return self.n }
	pub func top2 = (self: self.n > 0, out int) { return self.top() }
}
mv struct Holder {
	mv List<int> xs
	mv LinkedList<int> l
	func f = (self, out int) {
		if self.l.count > 0 { return self.l.first() }
		return 0
	}
}
pub func main = () {
	var l = LinkedList<int>()
	l.add(3)
	if l.count > 0 { Console.write("\\{l.first()} ") }
	const a = [4, 5]
	Console.write("\\{a.first()} ")
	var h = Array.with(7, 2)
	if h.length > 0 { Console.write("\\{h.first()} ") }
	const s = S(2)
	if s.n > 0 { Console.write("\\{s.top()} \\{s.top2()}") }
	while l.count > 0 {
		Console.write("\\{l.first()}")
		break
	}
}
`,
	"self_constraint_met",
	"3 4 7 2 23",
	{ js: true, raw: true },
);

test("a call that may not meet it is an error", () => {
	const errors = (body: string) =>
		parse_raw(`import System
struct S {
	var int n
	pub func top = (self: self.n > 0, out int) { return self.n }
}
func first = (LinkedList<int> l, out int) { return l.first() }
func guarded = (LinkedList<int> l: l.count > 0, out int) { return l.first() }
pub func main = () {
	${body}
}
`).errors.map((e) => e.message.split("\n").slice(0, 2).join("\n"));
	const list = "Parameter constraint cannot be verified: self\n  self.count > 0";
	const top = errors('Console.write("")');
	expect(top).toEqual([list]);
	expect(errors('const s = S(0)\n\tConsole.write("\\{s.top()}")').length).toBe(2);
	expect(errors('const s = S(0)\n\tif s.n > 0 { Console.write("\\{s.top()}") }')).toEqual([list]);
	expect(errors('Console.write("\\{LinkedList<int>().first()}")')).toEqual([list, list]);
});
