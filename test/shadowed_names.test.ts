import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("shadowed_names");

// A declaration may reuse an outer name that its own value reads
// (`const x = x.next()`): the value reads the outer variable. The backends
// declared the new one first, so they read it before it was set
// (check/utils/shadowed_names.ts).

batch.test(
	"numbers, in an if body and a nested block",
	`
import System
func twice = (int x, out int) {
	if x > 0 {
		var x = x * 2
		x += 1
		{
			const x = x + 100
			Console.write("\\{x} ")
		}
		return x
	}
	return x
}
pub func main = () {
	Console.write("\\{twice(4)}")
}
`,
	"shadow_numbers",
	"109 9",
	{ js: true, raw: true },
);

batch.test(
	"strings",
	`
import System
pub func main = () {
	const s = "ab".to_string()
	{
		const s = s + "c"
		Console.write(s)
		{
			const s = "\\{s}d"
			Console.write(s)
		}
	}
	Console.write(s)
}
`,
	"shadow_strings",
	"abcabcdab",
	{ js: true, raw: true },
);

batch.test(
	"structs, in a loop and an if body",
	`
import System
struct Move { var int a  var int b  var int c
	func next = (self, out Move) { return Move(self.c, self.a, self.b) } }
func make = (Move m, out Move) { return Move(m.b, m.c, m.a) }
pub func main = () {
	const x = Move(1, 2, 3)
	for i of 0..2 {
		const x = x.next()
		Console.write("\\{x.a}\\{x.b}\\{x.c} ")
	}
	if x.a == 1 {
		const x = make(x)
		Console.write("\\{x.a}\\{x.b}\\{x.c} ")
	}
	Console.write("\\{x.a}")
}
`,
	"shadow_structs",
	"312 312 231 1",
	{ js: true, raw: true },
);

batch.test(
	"mv structs",
	`
import System
mv struct Node { var int v
	func up = (self, out Node) { return Node(self.v + 1) } }
pub func main = () {
	const n = Node(1)
	{
		const n = n.up()
		Console.write("\\{n.v}")
	}
	Console.write("\\{n.v}")
}
`,
	"shadow_mv_structs",
	"21",
	{ js: true, raw: true },
);

batch.test(
	"values that own memory, copied and moved",
	`
import System
mv struct Own { mv string name }
pub func main = () {
	const o = Own("abc".to_string())
	var l = List<string>()
	l.push("q".to_string())
	{
		const o = Own(o.name + "x")
		Console.write(o.name)
	}
	{
		const o = o.copy()
		Console.write(o.name)
	}
	{
		const o = mv o
		Console.write(o.name)
	}
	{
		var l = mv l
		l.push("z")
		Console.write("\\{l.length}")
	}
}
`,
	"shadow_owned",
	"abcxabcabc2",
	{ js: true, raw: true },
);

batch.test(
	"lambdas and functions",
	`
import System
func inc = (int a, out int) { return a + 1 }
pub func main = () {
	const k = 5
	const f = (int a, out int) => a + k
	{
		const k = (int a, out int) => a + k
		Console.write("\\{k(1)} ")
	}
	{
		const inc = inc(1)
		Console.write("\\{inc} ")
	}
	{
		const inc = inc
		Console.write("\\{inc(3)}")
	}
}
`,
	"shadow_lambdas",
	"6 2 4",
	{ js: true, raw: true },
);

batch.test(
	"a lambda that calls the outer one",
	`
import System
func inc = (int a, out int) { return a + 1 }
pub func main = () {
	const k = 5
	const f = (int a, out int) => a + k
	{
		const f = (int a, out int) => f(a) * 2
		Console.write("\\{f(1)} ")
	}
}
`,
	"shadow_lambda_call",
	"12 ",
	{ js: true, raw: true },
);

batch.test(
	"a lambda that calls itself",
	`
import System
pub func main = () {
	const fact = (int n, out int) => if n < 2 { let 1 } else { let n * fact(n - 1) }
	Console.write("\\{fact(4)}")
}
`,
	"shadow_recursion",
	"24",
	{ js: true, raw: true },
);

batch.test(
	"a loop item",
	`
import System
pub func main = () {
	for x of 0..3 {
		const x = x + 1
		Console.write("\\{x}") }
}
`,
	"shadow_loop_item",
	"123",
	{ js: true, raw: true },
);

batch.test(
	"loop items and match payloads",
	`
import System
enum Shape {
	case some(int v)
	case none
}
pub func main = () {
	const x = Shape.some(4)
	match x {
		case .some(x) { Console.write("\\{x} ") }
		case .none {}
	}
	const l = [1, 2, 3]
	for l of l { Console.write("\\{l}") }
	const s = [["a"], ["b"]]
	for s of s { for s of s { Console.write(s) } }
	const n = 3
	for n of 0..n { Console.write("\\{n}") }
}
`,
	"shadow_bindings",
	"4 123ab012",
	{ js: true, raw: true },
);

batch.test(
	"a match payload read by a new variable",
	`
import System
enum Shape {
	case some(int v)
	case none
}
pub func main = () {
	const y = Shape.some(4)
	match y {
		case .some(x) {
			const x = x + 1
			Console.write("\\{x} ") }
		case .none {}
	}
}
`,
	"shadow_payload",
	"5 ",
	{ js: true, raw: true },
);

batch.test(
	"a parameter",
	`
import System
func f = (int x, out int) {
	const x = x + 1
	return x
}
pub func main = () {
	Console.write("\\{f(2)}")
}
`,
	"shadow_parameter",
	"3",
	{ js: true, raw: true },
);

// Alone: they read file-scope names.
batch.test(
	"file-scope constants and functions",
	`
import System
const g = 5
func rec = (int n, out int) { return n }
pub func main = () {
	const g = g + 1
	Console.write("\\{g}")
	const rec = (int n, out int) => rec(n) + 1
	Console.write("\\{rec(1)}")
}
`,
	"shadow_globals",
	"62",
	{ alone: true, js: true, raw: true },
);

test("errors show the name as written", () => {
	const { errors } = parse_raw(`import System
pub func main = () {
	const x = 1
	{
		const x = x + 1
		x = 4
		Console.write("\\{x.nope}")
	}
}
`);
	expect(errors.length).toBeGreaterThan(0);
	for (const { message } of errors) expect(message).not.toContain("__shadow");
});

test("one scope still can't declare a name twice", () => {
	const { errors } = parse_raw(`import System
pub func main = () {
	const x = 1
	const x = x + 1
	Console.write("\\{x}")
}
`);
	expect(errors.map((e) => e.message)).toEqual(["Variable already declared in this scope: x"]);
});
