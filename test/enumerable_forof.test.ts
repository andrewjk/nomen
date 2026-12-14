import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import parse_with_imports, { parse_program } from "./parse_with_imports.ts";

// `for x of y` iterates the ELEMENTS of any `Enumerable<T>` conformer: the
// loop counts up to the field that bounds the conformer's `at` contract and
// binds `.at(i)`. LinkedList/Tree/Graph conform alongside List/StableList
// (they used to be rejected: the old index-yielding Enumerable arm couldn't
// lower their `length()` method). Set/Map don't conform.

test("Set/Map keep the must-be-array-or-Enumerable rejection", () => {
	const parsed = parse_with_imports(`
var s = Set<int>()
s.add(1)
for x of s {
	Console.write_line(x.to_string())
}
`);
	expect(parsed.errors.map((e) => e.message)).toContain(
		"For loop list must be an array or Enumerable, not Set",
	);
});

test("working shapes stay admitted (array, range, List, StableList)", () => {
	const parsed = parse_with_imports(`
var arr = [1, 2, 3]
for x of arr {
	Console.write_line(x.to_string())
}
for i of 0..2 {
	Console.write_line(i.to_string())
}
var xs = List<int>()
xs.push(1)
for x of xs {
	Console.write_line(x.to_string())
}
var ss = StableList<int>()
ss.push(1)
for x of ss {
	Console.write_line(x.to_string())
}
`);
	expect(parsed.errors).toEqual([]);
});

test("for-of over the count containers still runs (both backends)", async () => {
	await build_and_check_output(
		`
import System
pub func main = (Init init) {
	var arr = [3, 4]
	for x of arr {
		Console.write_line(x.to_string())
	}
	var xs = List<int>()
	xs.push(1)
	xs.push(2)
	for x of xs {
		Console.write_line(x.to_string())
	}
}
`,
		"forof_admitted_shapes",
		"3\n4\n1\n2\n",
		true,
	);
});

for (const arch of ["c", "aarch64"] as const) {
	test(`for-of over LinkedList, Tree and Graph yields elements (${arch})`, async () => {
		await build_and_check_output(
			`
import System
pub func main = (Init init) {
	var ll = LinkedList<int>()
	ll.add(11)
	ll.add(12)
	for x of ll {
		Console.write("\\{x} ")
	}
	var t = Tree<int>()
	t.add(21)
	t.add(22)
	for x of t {
		Console.write("\\{x} ")
	}
	var g = Graph<int>()
	g.add_node(31)
	g.add_node(32)
	for x of g {
		Console.write("\\{x} ")
	}
}
`,
			`enumerable_forof_collections_${arch}`,
			"11 12 21 22 31 32 ",
			true,
			{ arches: [arch], audit: true },
		);
	});
}

describe("for_of_call_enum_arg", () => {
	// `for x of f(Pick.one)`: the call's hoisted enum argument landed inside the
	// C loop's list-temp initializer (`struct Array_int* _list_6 = Pick _param_0
	// = Pick_one;`). The loop now binds an array-returning call to a hidden
	// declaration first, which hoists the argument ahead of it.
	test("for-of over a call with an enum case argument", async () => {
		await build_and_check_output(
			`
import System

enum Pick {
	case one
	case two
}

func nums = (Pick p, out int[]) {
	const a = match p {
		case .one -> [1, 2]
		case .two -> [3]
	}
	return a
}

pub func main = () {
	for x of nums(Pick.one) {
		Console.write("\\{x} ")
	}
	for x of nums(Pick.two) {
		Console.write("\\{x} ")
	}
}
`,
			"for_of_call_enum_arg",
			"1 2 3 ",
			true,
		);
	});
});

describe("for_of_call_result", () => {
	// `for v of make_list()` / `for v of l.copy()`: a List returned by a call is
	// bound to a hidden local before the loop, so the call runs once, the loop
	// owns the result (freed when it ends), and nothing else names it — the body
	// may change the list it was copied from.

	test("for-of over a List a call returns", async () => {
		await build_and_check_output(
			`import System

mv struct S {
	mv Map<string, int> m
	var int n
}

func make = (int count, mv out List<int>) {
	var l = List<int>()
	for i of 0..count {
		l.push(i * 10)
	}
	return l
}

func names = (mv out List<string>) {
	var l = List<string>()
	l.push("a")
	l.push("bc")
	return l
}

func structs = (mv out List<S>) {
	var l = List<S>()
	l.push(S(Map<string, int>(), 4))
	l.push(S(Map<string, int>(), 5))
	return l
}

pub func main = () {
	var total = 0
	for v of make(3) {
		total += v
	}
	var l = List<int>()
	l.push(1)
	l.push(2)
	for v of l.copy() {
		l.push(v)
	}
	var text = ""
	for s of names() {
		text = text + s
	}
	var ns = 0
	for s of structs() {
		ns += s.n
	}
	Console.write_line("\\{total} \\{l.length} \\{text} \\{ns}")
}
`,
			"for_of_call_result",
			"30 4 abc 9\n",
			true,
			{ js: true, audit: true },
		);
	});

	test("for-of over a call that takes a moved List, nested", async () => {
		await build_and_check_output(
			`import System

func make = (int count, mv out List<int>) {
	var l = List<int>()
	for i of 0..count {
		l.push(i)
	}
	return l
}

func take = (mv List<int> l, mv out List<int>) {
	return l
}

pub func main = () {
	var l = make(2)
	var t = 0
	for v of take(mv l) {
		for w of make(v + 1) {
			t += w + 1
		}
	}
	Console.write_line("\\{t}")
}
`,
			"for_of_call_result_nested",
			"4\n",
			true,
			{ js: true, audit: true },
		);
	});

	test("an error in the iterated call is reported once", () => {
		const parsed = parse_program(`import System

func make = (int count, mv out List<int>) {
	return List<int>()
}

pub func main = () {
	for v of make("x") {
		Console.write_line("\\{v}")
	}
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Type mismatch in param: string (expected int)",
		]);
	});
});

describe("for_of_container_frozen", () => {
	// A for-of over a List borrows each element, so the body may read the
	// container but not change it.

	const message = (shown: string) =>
		`cannot change '${shown}' while a for-of loop iterates it — loop over its indices instead (for i of 0..${shown}.length)`;

	const errors = (body: string): string[] =>
		parse_program(`import System

mv struct Holder {
	mv List<int> items = List<int>()
	var int count
}

func grow = (ref List<int> l) {
	l.push(1)
}

pub func main = () {
	var l = List<int>()
	l.push(2)
	var h = Holder(0)
	h.items.push(3)
	${body}
}
`).errors.map((e) => e.message);

	test("changing the iterated List in a for-of body is an error", () => {
		expect(errors("for v of l {\n\t\tl.push(v)\n\t}")).toEqual([message("l")]);
		expect(errors("for v of l {\n\t\tgrow(ref l)\n\t}")).toEqual([message("l")]);
		expect(errors("for v of l {\n\t\tl = List<int>()\n\t}")).toEqual([message("l")]);
		expect(errors("for v of h.items {\n\t\th.items.push(v)\n\t}")).toEqual([message("h.items")]);
	});

	test("reading the List, or changing something else, is allowed", () => {
		expect(errors("var n = 0\n\tfor v of l {\n\t\tn += v + l.length\n\t}")).toEqual([]);
		expect(errors("for v of h.items {\n\t\th.count += v\n\t}")).toEqual([]);
		expect(errors("for i of 0..l.length {\n\t\tl.push(i)\n\t}")).toEqual([]);
		expect(errors("const items = l.copy()\n\tfor v of items {\n\t\tl.push(v)\n\t}")).toEqual([]);
	});
});
