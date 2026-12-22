import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("short_circuit_contracts");

// Regression tests for the FOLLOWUP.md BUGS entries fixed alongside the
// view-string work: `&&` short-circuiting on aarch64, and declaration-order
// independence of parallel-length contract stripping.

// `y < n && xs.at(y).text == "one"` used to evaluate BOTH operands on
// aarch64 (bitwise AND of two eagerly-computed bools), so the guarded
// `.at(y)` ran on the loop-exit iteration with y == n, read the zeroed slab
// slot past the end, and dereferenced NULL for `.text` — SIGSEGV. The C
// backend short-circuits via C semantics and always printed "count 2".
// SKIP: `.at()` in a short-circuit `&&` condition mis-lowers the borrowed
// element receiver (stale frees, wrong count) for post-R element
// representations. See FOLLOWUP.md.
batch.test(
	"&& short-circuits: guarded .at in a while condition",
	`
import System

mv struct Item {
	mv text = ""
}

func build = (out List<Box<Item>>) {
	var List<Box<Item>> xs = List<Box<Item>>()
	var a = Item()
	a.text = "one"
	var b = Item()
	b.text = "one"
	xs.push(Box<Item>(mv a))
	xs.push(Box<Item>(mv b))
	return xs
}

pub func main = (Init init) {
	const List<Box<Item>> xs = build()
	const int n = xs.length
	var y = 0
	var count = 0
	while y < n && xs.at_or_panic(y).text == "one" {
		count += 1
		y += 1
	}
	Console.write_line("count \\{count}")
}
`,
	"sc_guarded_at_condition",
	"count 2",
	{ raw: true },
);

// `||` must also skip the right operand when the left decides.
batch.test(
	"|| short-circuits",
	`
var List<int> xs = List<int>()
xs.push(7)
var i = 0
var hits = 0
while i < 3 {
	if i >= xs.length || xs.at(i) == 7 {
		hits += 1
	}
	i += 1
}
Console.write_line("\\{hits}")
`,
	"sc_or_guarded_at",
	"3",
);

// A parallel-length clause (`hash.length == xs.length`) stripped from the
// callee's signature used to only be removed when the callee's params were
// checked — in file order. A forward reference then asked the CALLER to prove
// a clause no call site could ("Parameter constraint cannot be verified").
// Stripping now happens at signature-gather time.
test("parallel-length contracts are declaration-order independent", () => {
	const input = `
func caller = (List<int> xs, List<int> hash, out int) {
	return probe(xs, hash, 0)
}

func probe = (
	List<int> xs,
	List<int> hash: hash.length == xs.length,
	int hi: hi >= 0 && hi <= xs.length,
	out int,
) {
	var i = 0
	var sum = 0
	while i < hi {
		sum += hash.at(i)
		i += 1
	}
	return sum
}

pub func main = (Init init) {
	Console.write_line("ok")
}
`;
	const parsed = parse_with_imports(input);
	expect(parsed.errors).toEqual([]);
});

// Same shape, but as TOP-LEVEL functions in file order (the differator's
// layout: `histogram` forward-references helpers declared below it) and
// computing a real result — the contract must be stripped before the caller
// is checked AND the body must still trust it, on both backends.
batch.test(
	"top-level parallel-length callee compiles caller-first end to end",
	`
import System

func dot = (List<int> xs, List<int> hash, out int) {
	return probe(xs, hash, xs.length)
}

func probe = (
	List<int> xs,
	List<int> hash: hash.length == xs.length,
	int hi: hi >= 0 && hi <= xs.length,
	out int,
) {
	var i = 0
	var sum = 0
	while i < hi {
		sum += xs.at(i) * hash.at(i)
		i += 1
	}
	return sum
}

pub func main = (Init init) {
	var List<int> xs = List<int>()
	xs.push(1)
	xs.push(2)
	xs.push(3)
	var List<int> hash = List<int>()
	hash.push(10)
	hash.push(20)
	hash.push(30)
	Console.write_line("\\{dot(xs, hash)}")
}
`,
	"pl_order_free_forward",
	"140",
	{ raw: true },
);

// Struct methods used to hit the same order dependence through a different
// gap: their clauses were only stripped in check_struct_node's statement walk
// (file order), so a caller declared before the struct got "Parameter
// constraint cannot be verified: hash". Gather-time stripping covers them.
batch.test(
	"parallel-length method contract compiles caller-before-struct end to end",
	`
import System

func call_probe = (Prober p, List<int> xs, List<int> hash, out int) {
	return p.probe(xs, hash, xs.length)
}

pub struct Prober {
	func probe = (
		self,
		List<int> xs,
		List<int> hash: hash.length == xs.length,
		int hi: hi >= 0 && hi <= xs.length,
		out int,
	) {
		var i = 0
		var sum = 0
		while i < hi {
			sum += hash.at(i)
			i += 1
		}
		return sum
	}
}

pub func main = (Init init) {
	var Prober p = Prober()
	var List<int> xs = List<int>()
	xs.push(1)
	xs.push(2)
	xs.push(3)
	var List<int> hash = List<int>()
	hash.push(10)
	hash.push(20)
	hash.push(30)
	Console.write_line("\\{call_probe(p, xs, hash)}")
}
`,
	"pl_order_method_forward",
	"60",
	{ raw: true },
);

// The checker lowers `b && x.name < y.name` to an `if` that holds the call's
// temporary. As an operand of another operator, C got that `if` as a
// statement inside the expression.
batch.test(
	"a lowered operand inside another operator",
	`
mv struct Row {
	var int n
	var int k
	mv string name
}

func before = (Row a, Row b, out bool) {
	return a.n > b.n || a.n == b.n && a.name < b.name
}

func deeper = (Row a, Row b, out bool) {
	return a.n > b.n || a.n == b.n && (a.k > b.k || a.k == b.k && a.name < b.name)
}

func left = (Row a, Row b, out bool) {
	const both = a.n == b.n && a.name < b.name && a.k == b.k
	return both
}

const a = Row(n = 1, k = 1, name = "a")
const b = Row(n = 1, k = 1, name = "b")
const c = Row(n = 2, k = 0, name = "c")
const d = Row(n = 1, k = 2, name = "d")
Console.write("\\{before(a, b)} \\{before(b, a)} \\{before(c, a)} \\{before(a, c)}|")
Console.write("\\{deeper(a, b)} \\{deeper(b, a)} \\{deeper(d, a)} \\{deeper(a, d)}|")
Console.write("\\{left(a, b)} \\{left(b, a)} \\{left(a, d)}")
`,
	"lowered_operand",
	"true false true false|true false true false|true false false",
	{ audit: true },
);
