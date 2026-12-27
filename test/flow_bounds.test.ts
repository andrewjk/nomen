import { expect, describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports, { parse_program } from "./parse_with_imports";

const batch = output_batch("flow_bounds");

// Flow-sensitive bounds checking: when an enclosing if/while/for establishes
// `j < list.length`, the compiler knows `list.at(j)` satisfies its
// `i: i >= 0 && i < self.length` constraint. The constraint `self.length`
// resolves to `list.length` (self = list), matching the known bound on `j`.
// Reassignment of `j` invalidates the bound.

describe("flow-sensitive bounds checking", () => {
	batch.test(
		"list.at(j) inside while j < list.length compiles clean",
		`
var List<int> list = List<int>()
list.push(10)
list.push(20)
list.push(30)
var int sum = 0
var int j = 0
while j < list.length {
	sum = sum + list.at(j)
	j = j + 1
}
Console.write("\\{sum}\\n")
`,
		"flow_while",
		"60\n",
	);

	batch.test(
		"list.at(i) inside for i of 0..list.length compiles clean",
		`
var List<int> list = List<int>()
list.push(1)
list.push(2)
list.push(3)
var int product = 1
for i of 0 .. list.length {
	product = product * list.at(i)
}
Console.write("\\{product}\\n")
`,
		"flow_for",
		"6\n",
	);

	batch.test(
		"if j < list.length guard allows list.at(j)",
		`
var List<int> list = List<int>()
list.push(10)
list.push(20)
var int j = 1
if j < list.length {
	var int x = list.at(j)
	Console.write("\\{x}\\n")
}
`,
		"flow_if",
		"20\n",
	);

	batch.test(
		"compound condition j >= 0 && j < list.length",
		`
var List<int> list = List<int>()
list.push(10)
list.push(20)
var int j = 1
if j >= 0 && j < list.length {
	Console.write("\\{list.at(j)}\\n")
}
`,
		"flow_compound",
		"20\n",
	);

	batch.test(
		"nested while loops with different containers",
		`
var List<int> outer = List<int>()
outer.push(0)
outer.push(1)
var int oi = 0
while oi < outer.length {
	var List<int> inner = List<int>()
	inner.push(10)
	inner.push(20)
	var int ii = 0
	while ii < inner.length {
		Console.write("\\{outer.at(oi)}\\{inner.at(ii)} ")
		ii = ii + 1
	}
	oi = oi + 1
}
Console.write("\\n")
`,
		"flow_nested",
		"010 020 110 120 \n",
	);
});

// Literal-on-left bounds: `if list.count > 0` establishes a lower bound on
// list.count, so a constraint like `idx < self.count` (i.e. `0 < list.count`
// when idx is a literal/const) verifies via the symmetric (flipped) comparison.

describe("literal-on-left bounds", () => {
	test("list.at(0) verifies inside if list.count > 0", () => {
		const input = `
var LinkedList<int> list = LinkedList<int>()
list.add(1)
list.add(2)
if list.count > 0 {
	var int a = list.at(0)
	Console.write("\\{a}")
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	test("list.at(1) verifies inside if list.count > 1", () => {
		const input = `
var LinkedList<int> list = LinkedList<int>()
list.add(1)
list.add(2)
if list.count > 1 {
	var int b = list.at(1)
	Console.write("\\{b}")
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	test("list.at(0) still errors when count could be zero", () => {
		const input = `
var LinkedList<int> list = LinkedList<int()
list.add(1)
var int a = list.at(0)
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.some((m) => m.message.includes("cannot be verified"))).toBe(true);
	});
});

// Variable-to-variable bound propagation: assigning `x = y` should copy y's
// flow-sensitive bounds onto x, so downstream uses of x can verify against
// those bounds (e.g. proving `x >= 0` for `Array.with(0, x)`).

describe("variable-to-variable bound propagation", () => {
	test("bounds propagate from source to target on assignment", () => {
		const input = `
var int y = 0
if y > 0 {
	var int x = y
	var Array<int> a = Array.with(0, x)
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	batch.test(
		"bounds propagate through reassignment in a loop",
		`
var List<int> list = List<int>()
list.push(10)
list.push(20)
list.push(30)
var int j = 0
while j < list.length {
	var int k = j
	Console.write("\\{list.at(k)}\\n")
	j = j + 1
}
`,
		"flow_var_to_var",
		"10\n20\n30\n",
	);
});

// Return-contract propagation: a method whose return type carries a contract
// (e.g. Graph.edge_target `out int: out >= 0 && out < self.node_count`) gives
// the result a tracked bound. The bound flows both to a named variable and to
// an inline (nested) call argument, so a downstream `.at(...)` constraint
// verifies without a runtime guard.

describe("return-contract propagation", () => {
	batch.test(
		"return contract binds the LHS variable",
		`
var Graph<int> g = Graph<int>()
g.add_node(10)
g.add_node(20)
g.add_edge(0, 1)
var int e = g.edges_of(0)
var int target = g.edge_target(e)
var int v = g.at(target)
Console.write("\\{v}\\n")
`,
		"rc_lhs",
		"20\n",
	);

	batch.test(
		"return contract propagates through a nested call argument",
		`
var Graph<int> g = Graph<int>()
g.add_node(10)
g.add_node(20)
g.add_edge(0, 1)
var int e = g.edges_of(0)
var int v = g.at(g.edge_target(e))
Console.write("\\{v}\\n")
`,
		"rc_nested",
		"20\n",
	);

	// `zero` declares `out int: out == 0`. Propagated as an inclusive
	// two-sided bound, that satisfies `slot`'s `i >= 0 && i <= 0` (i.e. i
	// must be exactly 0) — something a strict `<`/`>` contract couldn't.
	// Before `==` return contracts were handled, the bound was dropped and
	// this failed with "cannot be verified".
	batch.test(
		"return contract with == pins an exact value (both bounds)",
		`
struct Const {
  func zero = (self, out int: out == 0) {
    return 0
  }
  func slot = (self, int i: i == 0, out int) {
    return i
  }
}
var Const c = Const()
var int v = c.slot(c.zero())
Console.write("\\{v}")
`,
		"rc_eq",
		"0",
	);

	test("return contract does not cross different receivers", () => {
		// edge_target's bound is on g1, but .at is called on g2 — the bound
		// doesn't transfer, so this must error rather than silently pass.
		const input = `
var Graph<int> g1 = Graph<int>()
var Graph<int> g2 = Graph<int>()
g1.add_node(1)
g1.add_node(2)
g1.add_edge(0, 1)
g2.add_node(3)
var int e = g1.edges_of(0)
var int v = g2.at(g1.edge_target(e))
Console.write("\\{v}\\n")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.some((m) => m.message.includes("cannot be verified"))).toBe(true);
	});
});

// Non-negative container-size family: `.length` / `.cap` / `.count` / `.size`
// are always >= 0, and a variable that aliases one of these accesses (or an
// argument that IS such an access) carries that non-negativity through to
// constraint verification. Without this, three concrete shapes all errored
// with "cannot be verified":
//   1. `Array.with(0, list.length)` — the count arg is `list.length`; the
//      constraint `count >= 0` couldn't see through the parameter name.
//   2. `var int e = text.length; text.slice(0, e)` — after the assignment,
//      `e >= 0` (for slice's `end >= start`) wasn't provable.
//   3. `if e > text.length { e = text.length }; text.slice(s, e)` — the clamp
//      guard's post-if state didn't carry `e <= text.length` over to the slice.
// All three are now discharged by recognizing the non-negative access
// (directly or through an alias) and by applying the negated condition's
// bounds to the parent for a no-else fall-through `if`.

describe("non-negative container size", () => {
	batch.test(
		"Array.with(0, list.length) verifies count >= 0",
		`
var List<int> xs = List<int>()
xs.push(1)
xs.push(2)
var Array<int> a = Array<int>.with(0, xs.length)
Console.write("\\{a.length}")
`,
		"nonneg_with_list_length",
		"2",
	);

	test("Array.with(0, runtime string.length) verifies count >= 0", () => {
		const input = `
var string a = "ab"
var string b = "cd"
var string s = a + b
var Array<int> z = Array<int>.with(0, s.length)
Console.write("\\{z.length}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	batch.test(
		"var int e = text.length; slice(0, e) verifies end bounds",
		`
var string text = "hello"
var int e = 100
e = text.length
var view string v = text.slice(0, e)
Console.write("\\{v.length}")
`,
		"nonneg_assign_then_slice",
		"5",
	);

	// The headline ROADBLOCKS case. `if e > text.length { e = text.length }`
	// is a clamp: both fall-through paths agree on `e <= text.length`, and
	// the negated-bound application on the parent (plus the alias-based
	// explicit bounds from the assignment) make the slice verify.
	batch.test(
		"clamp guard establishes e <= text.length for slice",
		`
var string text = "hello world"
var int s = 0
var int e = 100
if e > text.length {
	e = text.length
}
var view string v = text.slice(s, e)
Console.write("\\{v.length}")
`,
		"nonneg_clamp_guard",
		"11",
	);

	batch.test(
		"clamp guard with literal 0 start also verifies",
		`
var string text = "hello world"
var int e = 100
if e > text.length {
	e = text.length
}
var view string v = text.slice(0, e)
Console.write(v.to_string())
`,
		"nonneg_clamp_guard_lit0",
		"hello world",
	);

	test("Array.with(0, n) where n aliases list.length", () => {
		// Variable-to-alias propagation: `var int n = list.length` records
		// `n.range_lower = 0` via the non-negative-field assignment rule, so
		// `Array.with(0, n)`'s `count >= 0` constraint verifies through n.
		const input = `
var List<int> xs = List<int>()
xs.push(1)
var int n = xs.length
var Array<int> a = Array<int>.with(0, n)
Console.write("\\{a.length}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});
});

// ── Variable-shift index discharge (`load(j + d)` vs `while j < n - d`) ────
// The offset operand is a runtime variable: the arg's stored fact cancels
// token-for-token (`j < n - d` + `d` => `j + d < n`), the numeric ranges do
// NOT transfer (the shift is a runtime value — transferring them would
// understate the arg's reach), and any reassignment/shadow/ref-binding of
// the offset variable sweeps every stored fact referencing it.

// buf[k] = k+5 (cap 64); shift-left by 3; sum = sum(3..65) = 2144.
batch.test(
	"variable-shift load verifies under a sound guard (both backends)",
	`
var Buffer<int> buf = Buffer<int>()
buf.grow_int(64)
var int i = 0
while i < 64; i += 1 {
	buf.store_int(i, i + 5)
}
var int d = 3
if buf.cap >= d {
	var int j = 0
	while j < buf.cap - d; j += 1 {
		buf.store_int(j, buf.load_int(j + d))
	}
}
var int total = 0
var int k = 0
while k < 64; k += 1 {
	if k >= 0 && k < buf.cap {
		total += buf.load_int(k)
	}
}
Console.write("\\{total}\\n")
`,
	"bounds_varshift",
	"2519",
);

test("offset variable reassigned in the loop body invalidates the fact", () => {
	const parsed = parse_with_imports(`
pub func main = (Init init) {
	var Buffer<int> buf = Buffer<int>()
	buf.grow_int(100)
	var int d = 3
	if buf.cap >= d {
		var int j = 0
		while j < buf.cap - d; j += 1 {
			d = d + 10
			buf.store_int(j, buf.load_int(j + d))
		}
	}
	Console.write("done")
}
`);
	// The mutation PRECEDES the use: the fact `j < buf.cap - d` is stale for
	// `j + d` after `d` grows — the access must refuse to verify.
	expect(parsed.errors.length).toBeGreaterThan(0);
	expect(parsed.errors[0].message).toContain("cannot be verified");
});

test("offset variable shadowed before the use invalidates the fact", () => {
	const parsed = parse_with_imports(`
pub func main = (Init init) {
	var Buffer<int> buf = Buffer<int>()
	buf.grow_int(100)
	var int d = 3
	if buf.cap >= d {
		var int j = 0
		while j < buf.cap - d; j += 1 {
			var int d = 9
			buf.store_int(j, buf.load_int(j + d))
		}
	}
	Console.write("done")
}
`);
	expect(parsed.errors.length).toBeGreaterThan(0);
	expect(parsed.errors[0].message).toContain("cannot be verified");
});

// The condition re-establishes `j < buf.cap - d` with the CURRENT d at
// every body entry, so a trailing mutation is sound: the use sees the
// freshly-checked fact.
batch.test(
	"mutation AFTER the use in body order is sound and compiles",
	`
var Buffer<int> buf = Buffer<int>()
buf.grow_int(32)
var int d = 3
if buf.cap >= d {
	var int j = 0
	while j < buf.cap - d; j += 1 {
		buf.store_int(j, buf.load_int(j + d))
		if d > 0 {
			d = d - 1
		}
	}
}
Console.write("done")
`,
	"bounds_varshift_after",
	"done",
);

// ── Frame-slot store-store kill (optimize_frame_slots) ─────────────────────
// A pending store whose source register is clobbered materializes eagerly —
// unless the block's NEXT access to the slot is another store (no read
// between, straight line), in which case the orphaned store is
// unobservable and drops. mul_to's carry-flag residue (`str x0, [x29,
// #144]` twice per iteration of the hottest pidigits loop, the value
// living in registers between) is the shape.

const STORE_STORE_SHAPE = `
var Buffer<int> buf = Buffer<int>()
buf.grow_int(32)
var int i = 0
while i < 32; i += 1 {
	buf.store_int(i, i * 3)
}
var int total = 0
var int k = 0
while k < 32; k += 1 {
	if k >= 0 && k < buf.cap {
		total += buf.load_int(k)
	}
}
Console.write_line(total.to_string())
`;

batch.test(
	"frame-slot store-store kill keeps behavior identical (both backends)",
	STORE_STORE_SHAPE,
	"fslots_store_store",
	"1488\n",
);

// A Buffer's known capacity (from `alloc(8)` / `grow_int(8)`) belongs to the
// buffer the variable holds at that point: it doesn't survive replacing the
// buffer or its parent, isn't seen by a shadowing declaration, and holds
// after an if or a loop only if every path established it.
describe("known buffer capacity is scoped to the buffer", () => {
	const store_errors = (body: string) =>
		parse_program(`import System
mv struct Holder {
	mv Buffer<int> items
}
pub func main = (Init init) {
	const n = init.args.length
	${body}
	Console.write("done")
}
`).errors.map((e) => e.message.split("\n")[0]);
	const UNVERIFIED = ["Parameter constraint cannot be verified: i"];

	test("an alloc'd buffer verifies within its capacity", () => {
		expect(store_errors(`var b = Buffer<int>()\n\tb.alloc(8)\n\tb.store(7, 1)`)).toEqual([]);
		expect(
			store_errors(
				`var b = Buffer<int>()\n\tb.alloc(8)\n\tif n > 0 && n <= b.cap {\n\t\tb.store(n - 1, 1)\n\t}`,
			),
		).toEqual([]);
	});

	test.each([
		["replaced", `var b = Buffer<int>()\n\tb.alloc(8)\n\tb = Buffer<int>()\n\tb.store(0, 1)`],
		[
			"replaced inside the guard",
			`var b = Buffer<int>()\n\tb.alloc(8)\n\tif n > 0 && n <= b.cap {\n\t\tb = Buffer<int>()\n\t\tb.store(n - 1, 1)\n\t}`,
		],
		[
			"replaced in one arm",
			`var b = Buffer<int>()\n\tb.alloc(8)\n\tif init.argc > 3 {\n\t\tb = Buffer<int>()\n\t}\n\tb.store(7, 1)`,
		],
		[
			"alloc'd in one arm",
			`var b = Buffer<int>()\n\tif init.argc > 3 {\n\t\tb.alloc(8)\n\t}\n\tb.store(7, 1)`,
		],
		[
			"alloc'd in a loop",
			`var b = Buffer<int>()\n\tfor i of 0..n {\n\t\tb.alloc(8)\n\t}\n\tb.store(7, 1)`,
		],
		[
			"shadowed",
			`var b = Buffer<int>()\n\tb.alloc(8)\n\t{\n\t\tvar b = Buffer<int>()\n\t\tb.store(7, 1)\n\t}`,
		],
		[
			"field replaced",
			`var h = Holder(Buffer<int>())\n\th.items.alloc(8)\n\th.items = Buffer<int>()\n\th.items.store(7, 1)`,
		],
		[
			"parent replaced",
			`var h = Holder(Buffer<int>())\n\th.items.alloc(8)\n\th = Holder(Buffer<int>())\n\th.items.store(7, 1)`,
		],
	])("the capacity is forgotten when %s", (_name, body) => {
		expect(store_errors(body)).toEqual(UNVERIFIED);
	});
});

// An `if` decides nothing it can't prove, and the code after a no-else `if`
// sees both paths: the arm's and the one where the condition was false.
describe("facts after an if hold on every path", () => {
	const at_errors = (body: string) =>
		parse_program(`import System
pub func main = (Init init) {
	const n = init.args.length
	const c = init.argc > 1
	${body}
}
`).errors.map((e) => e.message.split("\n")[0]);

	test.each([
		[
			"a clamp keeps the bound",
			`var e = n\n\tif e > 3 {\n\t\te = 3\n\t}\n\tConsole.write("\\{[1, 2, 3, 4].at(e)}")`,
		],
		[
			"a clamp then a guard",
			`var e = init.argc\n\tif e < 0 {\n\t\te = 0\n\t}\n\tif e >= 4 {\n\t\treturn\n\t}\n\tConsole.write("\\{[1, 2, 3, 4].at(e)}")`,
		],
		["a guard clause", `if n > 3 {\n\t\treturn\n\t}\n\tConsole.write("\\{[1, 2, 3, 4].at(n)}")`],
	])("verifies: %s", (_name, body) => {
		expect(at_errors(body)).toEqual([]);
	});

	test.each([
		[
			"a var set in an arm with no else",
			`var i = 10\n\tif c {\n\t\ti = 0\n\t}\n\tConsole.write("\\{[1, 2, 3].at(i)}")`,
		],
		[
			"a one-sided range doesn't make the arm dead",
			`var i = 0\n\tif n > 3 {\n\t\ti = 10\n\t}\n\tConsole.write("\\{[1, 2, 3].at(i)}")`,
		],
		[
			"a const's negated condition holds on one path only",
			`if n > 3 {\n\t\tConsole.write("big")\n\t}\n\tConsole.write("\\{[1, 2, 3, 4].at(n)}")`,
		],
	])("doesn't verify: %s", (_name, body) => {
		expect(at_errors(body)).toContainEqual(
			expect.stringMatching(/cannot be verified|not satisfied/),
		);
	});
});

// `return` on a failed length test leaves the test's negation true, whether
// the length is read off a variable, a field or a parameter.
describe("a guard clause on a length", () => {
	const at_errors = (body: string) =>
		parse_program(`import System
mv struct Holder {
	pub var Array<string> items
}
func probe = (Array<int> xs, string s, Holder h, int n, out int) {
	${body}
}
pub func main = () {
	Console.write_line("\\{probe([1, 2, 3], "abc", Holder(["a"]), 1)}")
}
`).errors.map((e) => e.message.split("\n")[0]);
	const guard = (cond: string, use: string) => `if ${cond} {\n\t\treturn 0\n\t}\n\treturn ${use}`;

	test.each([
		["length < k", guard("xs.length < 3", "xs.at(2)")],
		["length <= k", guard("xs.length <= 2", "xs.at(2)")],
		["k > length", guard("3 > xs.length", "xs.at(2)")],
		["length == 0", guard("xs.length == 0", "xs.at(0)")],
		["length != k", guard("xs.length != 3", "xs.at(2)")],
		["a string", guard("s.length < 3", "s.char_code_at(2)")],
		["a field", guard("h.items.length < 3", "h.items.at(2).length")],
		["in a ||", guard("n > 5 || xs.length < 3", "xs.at(2)")],
		[
			"the else of a length test",
			`if xs.length < 3 {\n\t\treturn 0\n\t} else {\n\t\treturn xs.at(2)\n\t}`,
		],
	])("verifies: %s", (_name, body) => {
		expect(at_errors(body)).toEqual([]);
	});

	test.each([
		["one short", guard("xs.length < 2", "xs.at(2)")],
		["the test the other way round", guard("xs.length > 3", "xs.at(2)")],
		["only not empty", guard("xs.length == 0", "xs.at(1)")],
		["another array", guard("h.items.length < 3", "xs.at(2)")],
		["in a &&", guard("n > 5 && xs.length < 3", "xs.at(2)")],
		[
			"an arm that doesn't exit",
			`var k = 0\n\tif xs.length < 3 {\n\t\tk = 1\n\t}\n\treturn xs.at(2) + k`,
		],
	])("doesn't verify: %s", (_name, body) => {
		expect(at_errors(body)).toContainEqual(
			expect.stringMatching(/cannot be verified|not satisfied/),
		);
	});

	test("shrinking the list drops the fact", () => {
		const errors = (between: string) =>
			parse_program(`import System
func probe = (ref List<int> xs, out int) {
	if xs.length < 3 {
		return 0
	}
	${between}
	return xs.at(2)
}
pub func main = () {
	var xs = List<int>()
	Console.write_line("\\{probe(ref xs)}")
}
`).errors.map((e) => e.message.split("\n")[0]);
		expect(errors("")).toEqual([]);
		expect(errors('const last = xs.pop()\n\tConsole.write_line("\\{last}")')).toContainEqual(
			expect.stringMatching(/cannot be verified|not satisfied/),
		);
	});
});

// An integer that is at least zero and isn't zero is at least one.
describe("not zero raises a floor of zero to one", () => {
	const at_errors = (body: string) =>
		parse_program(`import System
func probe = (string s, int n, out int) {
	var total = 0
	${body}
	return total
}
pub func main = () {
	Console.write_line("\\{probe("a bc", 2)}")
}
`).errors.map((e) => e.message.split("\n")[0]);
	const loop = (start: string, inner: string) =>
		`var i = ${start}\n\twhile i < s.length; i += 1 {\n\t\t${inner}\n\t}`;

	test.each([
		[
			"i == 0 || at(i - 1)",
			loop("0", "if i == 0 || s.char_code_at(i - 1) == 32 {\n\t\t\ttotal += 1\n\t\t}"),
		],
		[
			"i != 0 && at(i - 1)",
			loop("0", "if i != 0 && s.char_code_at(i - 1) == 32 {\n\t\t\ttotal += 1\n\t\t}"),
		],
		[
			"0 == i || at(i - 1)",
			loop("0", "if 0 == i || s.char_code_at(i - 1) == 32 {\n\t\t\ttotal += 1\n\t\t}"),
		],
		[
			"the body of if i != 0",
			loop("0", "if i != 0 {\n\t\t\ttotal += s.char_code_at(i - 1)\n\t\t}"),
		],
		[
			"the update in the body",
			`var i = 0\n\twhile i < s.length {\n\t\tif i == 0 || s.char_code_at(i - 1) == 32 {\n\t\t\ttotal += 1\n\t\t}\n\t\ti += 1\n\t}`,
		],
		[
			"a for loop",
			`for i of 0..s.length {\n\t\tif i == 0 || s.char_code_at(i - 1) == 32 {\n\t\t\ttotal += 1\n\t\t}\n\t}`,
		],
		["length != 0", `if s.length != 0 {\n\t\ttotal = s.char_code_at(0)\n\t}`],
	])("verifies: %s", (_name, body) => {
		expect(at_errors(body)).toEqual([]);
	});

	test.each([
		["two back", loop("0", "if i == 0 || s.char_code_at(i - 2) == 32 {\n\t\t\ttotal += 1\n\t\t}")],
		[
			"the wrong way round",
			loop("0", "if i != 0 || s.char_code_at(i - 1) == 32 {\n\t\t\ttotal += 1\n\t\t}"),
		],
		[
			"after the condition",
			loop(
				"0",
				"if i == 0 || n > 1 {\n\t\t\ttotal += 1\n\t\t}\n\t\ttotal += s.char_code_at(i - 1)",
			),
		],
		[
			"a counter that may be negative",
			loop("n", "if i == 0 || s.char_code_at(i - 1) == 32 {\n\t\t\ttotal += 1\n\t\t}"),
		],
	])("doesn't verify: %s", (_name, body) => {
		expect(at_errors(body)).toContainEqual(
			expect.stringMatching(/cannot be verified|not satisfied/),
		);
	});
});

test("an alias set before an if doesn't survive a reassignment in its arm", () => {
	const errors = (arms: string) =>
		parse_program(`import System
func probe = (string text, bool c, out string) {
	var e = text.length
	${arms}
	return text.slice(0, e).to_string()
}
Console.write(probe("abc", true))
`).errors.map((e) => e.message.split("\n")[0]);
	expect(errors(``)).toEqual([]);
	expect(errors(`if c {\n\t\te = 100\n\t}`)).toContainEqual(
		expect.stringMatching(/cannot be verified|not satisfied/),
	);
	expect(errors(`if c {\n\t\te = 100\n\t} else {\n\t\te = 50\n\t}`)).toContainEqual(
		expect.stringMatching(/cannot be verified|not satisfied/),
	);
});

// A loop that ends because its condition failed leaves the negated condition
// true, but a `break` leaves it while the condition still holds: the
// negation is only a fact when nothing breaks out of this loop.
describe("facts after a while loop", () => {
	const at_errors = (body: string) =>
		parse_program(`import System
pub func main = (Init init) {
	const c = init.argc > 1
	var j = init.argc + 100
	${body}
}
`).errors.map((e) => e.message.split("\n")[0]);
	const tail = `\n\tif j >= 0 {\n\t\tConsole.write("\\{[1, 2, 3, 4].at(j)}")\n\t}`;

	test.each([
		["a loop with no break", `while j >= 4 {\n\t\tj -= 1\n\t}`],
		[
			"a break that leaves an inner loop",
			`while j >= 4 {\n\t\tfor k of 0..2 {\n\t\t\tif c {\n\t\t\t\tbreak\n\t\t\t}\n\t\t}\n\t\tj -= 1\n\t}`,
		],
	])("verifies: %s", (_name, loop) => {
		expect(at_errors(loop + tail)).toEqual([]);
	});

	test.each([
		["a break", `while j >= 4 {\n\t\tif c {\n\t\t\tbreak\n\t\t}\n\t\tj -= 1\n\t}`],
		[
			"a break in a switch arm",
			`while j >= 4 {\n\t\tswitch {\n\t\t\tcase c {\n\t\t\t\tbreak\n\t\t\t}\n\t\t}\n\t\tj -= 1\n\t}`,
		],
		[
			"a '?? break'",
			`while j >= 4 {\n\t\tconst v = [1, 2].at_or_null(init.argc) ?? break\n\t\tj -= v\n\t}`,
		],
	])("doesn't verify: %s", (_name, loop) => {
		expect(at_errors(loop + tail)).toContainEqual(
			expect.stringMatching(/cannot be verified|not satisfied/),
		);
	});
});

// A counter stepped by exactly 1 once per iteration can't pass its loop's
// bound by more than one step: after `while j < 3; j += 1`, j <= 3.
describe("unit-step counter after a loop", () => {
	const errors = (fn: string) =>
		parse_program(`import System\n${fn}\npub func main = () {}\n`).errors.map(
			(e) => e.message.split("\n")[0],
		);
	const counter = (loop: string) => `
func f = (ref int[4] ps, out int) {
	var j = 0
	var n = 3
${loop}
	return ps.at(j)
}`;

	test("the exit value indexes a one-larger array", () => {
		expect(errors(counter(`\twhile j < 3; j += 1 {\n\t}`))).toEqual([]);
		// A break leaves earlier, never later.
		expect(
			errors(
				counter(`\twhile j < 3 {\n\t\tif ps.at(j) == 2 {\n\t\t\tbreak\n\t\t}\n\t\tj += 1\n\t}`),
			),
		).toEqual([]);
	});

	test("no bound when the step or the limit isn't fixed", () => {
		for (const loop of [
			// the bound changes in the loop
			`\twhile j < n; j += 1 {\n\t\tn = 9\n\t}`,
			// two steps per iteration
			`\twhile j < 3; j += 1 {\n\t\tj += 1\n\t}`,
			// `<=` lets it reach 4
			`\twhile j <= 3; j += 1 {\n\t}`,
		]) {
			expect(errors(counter(loop))).toHaveLength(1);
		}
	});
});

// A guard over a sum (`base + words > v.length` returning) bounds an index
// `base + k` in a loop with `k < words` (Scrypt's copy loops).
describe("sum guard before a loop", () => {
	const errors = (guard: string, between: string, hi: string) =>
		parse_program(`import System
func save = (ref List<uint32> v, List<uint32> x, int base, int words) {
	var w = words
	if ${guard} {
		return
	}
${between}
	for k of 0 .. ${hi} {
		v.set(base + k, x.at_or(k, 0))
	}
}
pub func main = () {}
`).errors.map((e) => e.message.split("\n")[0]);

	test("proves the shifted index", () => {
		for (const [guard, hi] of [
			["base < 0 || w > v.length - base", "w"],
			["base < 0 || x.length > v.length - base", "x.length"],
			["base < 0 || base > v.length - x.length", "x.length"],
			// Parts that are each small enough can't overflow the sum.
			["base < 0 || base > v.length || w > v.length || base + w > v.length", "w"],
			["base < 0 || base > v.length || base + x.length > v.length", "x.length"],
		]) {
			expect(errors(guard, "", hi)).toEqual([]);
			// Growing v keeps the bound.
			expect(errors(guard, "\tv.push(1)", hi)).toEqual([]);
		}
	});

	test("doesn't prove it when the sum may have wrapped", () => {
		expect(errors("base < 0 || base + w > v.length", "", "w")).toHaveLength(1);
		expect(errors("base < 0 || base + x.length > v.length", "", "x.length")).toHaveLength(1);
	});

	test("doesn't prove it when a fact is missing or stale", () => {
		for (const [guard, between, hi] of [
			// k can reach w
			["base < 0 || w > v.length - base", "", "w + 1"],
			// base may be negative
			["w > v.length - base", "", "w"],
			// w changed after the guard
			["base < 0 || w > v.length - base", "\tw = w + 5", "w"],
			// v shrank after the guard
			["base < 0 || w > v.length - base", "\tv.clear()", "w"],
		]) {
			expect(errors(guard, between, hi)).toHaveLength(1);
		}
	});
});

// Rules the prover needs once a loop counter's starting value no longer
// stands in for its real range. Each is checked
// on parameters, which carry no starting value to fall back on.
describe("bounds from related facts", () => {
	const messages = (params: string, body: string): string[] => {
		const args = params
			.split(",")
			.map((p) => (p.trim().startsWith("string") ? '"ab"' : "3"))
			.join(", ");
		return parse_program(`import System
func f = (${params}, out int) {
${body}
	return 0
}
pub func main = () {
	Console.write_line("\\{f(${args})}")
}
`).errors.map((e) => e.message.split("\n")[0]);
	};

	const string_param = "string src, int q";
	const int_params = "int d, int j";

	test("x < s.length proves s.slice(x, x + 1)", () => {
		expect(
			messages(
				string_param,
				`	if q >= 0 && q < src.length {
		Console.write_line(src.slice(q, q + 1).to_string())
	}`,
			),
		).toEqual([]);
		expect(
			messages(
				string_param,
				`	for i of 0..src.length {
		Console.write_line(src.slice(i, i + 1).to_string())
	}`,
			),
		).toEqual([]);
	});

	test("x <= s.length or a wider slice is still rejected", () => {
		for (const body of [
			`	if q >= 0 && q <= src.length {
		Console.write_line(src.slice(q, q + 1).to_string())
	}`,
			`	if q >= 0 && q < src.length {
		Console.write_line(src.slice(q, q + 2).to_string())
	}`,
			`	if q >= 0 && q < src.length {
		Console.write_line(src.slice(q + 1, q).to_string())
	}`,
		]) {
			expect(messages(string_param, body)).toEqual([
				"Parameter constraint cannot be verified: end",
			]);
		}
	});

	test("x < E - d with d >= 0 proves x < E", () => {
		const body = (guard: string, use: string) => `	var buf = Buffer<int>()
	buf.grow_int(64)
	if ${guard} {
		${use}
	}`;
		expect(
			messages(int_params, body("d >= 0 && j >= 0 && j < buf.cap - d", "buf.store_int(j, 1)")),
		).toEqual([]);
		expect(
			messages(
				int_params,
				body("d >= 0 && j >= 0 && j < buf.cap - d", "buf.store_int(j, buf.load_int(j + d))"),
			),
		).toEqual([]);
		// An unknown sign, or an added d, proves nothing.
		for (const guard of ["j >= 0 && j < buf.cap - d", "d >= 0 && j >= 0 && j < buf.cap + d"]) {
			expect(messages(int_params, body(guard, "buf.store_int(j, 1)"))).toEqual([
				"Parameter constraint cannot be verified: i",
			]);
		}
	});

	test("reassigning d under x < E - d drops the fact", () => {
		expect(
			messages(
				int_params,
				`	var buf = Buffer<int>()
	buf.grow_int(64)
	var e = d
	if e >= 0 && j >= 0 && j < buf.cap - e {
		e = e - 10
		buf.store_int(j, 1)
	}`,
			),
		).toEqual(["Parameter constraint cannot be verified: i"]);
	});

	test("x <= v and v < a.length prove x < a.length", () => {
		const body = (guard: string) => `	var a = Array<int>.with(0, 8)
	if ${guard} {
		Console.write_line("\\{a.at(j)}")
	}`;
		expect(messages(int_params, body("j >= 0 && d < a.length && j <= d"))).toEqual([]);
		for (const guard of [
			"j >= 0 && d <= a.length && j <= d",
			"j >= 0 && d < a.length && j <= d + 1",
		]) {
			expect(messages(int_params, body(guard))).toEqual([
				"Parameter constraint cannot be verified: index",
			]);
		}
	});

	test("a counter with an open upper end is unknown, not out of range", () => {
		// After the loop `j` is anywhere in [0, n]: "not satisfied" would
		// claim every value is out of range.
		expect(
			messages(
				"int n",
				`	var a = Array<int>.with(0, 8)
	var j = 0
	while j < n {
		j += 1
	}
	Console.write_line("\\{a.at(j)}")`,
			),
		).toEqual(["Parameter constraint cannot be verified: index"]);
		// A for range takes every value in it, so this one really is.
		expect(
			messages(
				"int n",
				`	var a = Array<int>.with(0, 4)
	for i of 0..10 {
		a.set(i, 1)
	}`,
			),
		).toEqual(["Parameter constraint not satisfied: index"]);
	});
});

batch.test(
	"a number minus an index, and guards on fields",
	`
import System
struct Pair {
	var int a
	var int b
	func low = (self: self.a < 10, out int) { return self.a }
}
struct Holder { var Pair p }
func want = (Pair p: p.a < 10, out int) { return p.a }
func both = (Pair p: p.a < 10 && p.b > p.a, out int) { return p.a }
pub func main = () {
	var xs = List<int>()
	xs.push(1)
	xs.push(2)
	xs.push(3)
	xs.push(4)
	const q = Pair(5, 10)
	const h = Holder(q)
	for i of 0..4 {
		Console.write("\\{xs.at(3 - i)}")
		const k = 3 - i
		Console.write("\\{xs.at(k)}")
	}
	if q.a < 10 { Console.write(" \\{want(q)}\\{q.low()}") }
	if h.p.a < 10 { Console.write(" \\{want(h.p)}\\{h.p.low()}") }
	if q.a < 10 && q.b > q.a { Console.write(" \\{both(q)}") }
	const ys = [1, 2, 3]
	for i of 0..3 { Console.write("\\{ys.at(2 - i)}") }
}
`,
	"flow_bounds_subtracted_index",
	"44332211 55 55 5321",
	{ js: true, raw: true },
);

test("a number minus an index isn't bounded by the index", () => {
	const parsed = parse_with_imports(`
func f = (List<int> xs, int i, out int) {
	if i >= 5 && i < xs.length { return xs.at(5 - i) }
	const j = 5 - i
	if i >= 5 && i < 9 && j < xs.length { return xs.at(j) }
	return 0
}
`);
	expect(parsed.errors.map((e) => e.code)).toEqual([
		"parameter_constraint_not_verified",
		"parameter_constraint_not_verified",
	]);
});

test("a guard on one field doesn't prove another's constraint", () => {
	const parsed = parse_with_imports(`
struct Pair {
	var int a
	var int b
	func low = (self: self.a < 10, out int) { return self.a }
}
func want = (Pair p: p.a < 10, out int) { return p.a }
func f = (Pair q, out int) {
	if q.b < 10 { return want(q) + q.low() }
	return 0
}
`);
	expect(parsed.errors.map((e) => e.code)).toEqual([
		"parameter_constraint_not_verified",
		"parameter_constraint_not_verified",
	]);
});

// Found by the prover fuzzer (seed 14303987): a condition that the range of `a`
// allows but doesn't prove was taken to be false, and its body never to run.
describe("a branch that may run changes what is known after it", () => {
	const read_after = (condition: string, change = "xs.clear()") =>
		parse_with_imports(`
func read = (ref List<int> xs, int a, out int) {
	if a < 0 || a >= xs.length { return 0 }
	if ${condition} { ${change} }
	return xs.at(a)
}
pub func main = () {
	var xs = List<int>()
	Console.write_line("\\{read(ref xs, 0)}")
}
`).errors.map((e) => e.message.split("\n")[0]);

	test.each([
		"a >= 1",
		"a >= 2",
		"a > 0",
		"a != 0",
		"a < 3",
		"1 <= a",
		"a >= 1 && a < 9",
		"!(a < 1)",
		"!(a >= 1)",
	])("%s", (condition) => {
		expect(read_after(condition)).toEqual(["Parameter constraint cannot be verified: i"]);
		expect(read_after(condition, 'Console.write_line("kept")')).toEqual([]);
	});

	test("a condition no value meets", () => {
		expect(read_after("a >= 0 && a <= -1")).toEqual([]);
	});
});
