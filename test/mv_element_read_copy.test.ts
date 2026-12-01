import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_program } from "./parse_with_imports";

// Reading an element of an array of `mv` structs (`const s = a.at(0)`, a
// chained `a.at(0).m.get_or(...)`, `s = a.at(1)`, `return xs.at(0)`) used
// to bind a bitwise image of the slot: the new owner shared the element's
// Map and freed it a second time at scope exit (AUDIT-STALE-FREE), and a
// write through it showed in the array. Binding one as an owner is now an
// error that asks for `.copy()`; the chained read's internal temp still
// takes a deep copy.
// On JS a `List`/`Map` read handed back the container's own object, and a
// chained `map.get_or_panic(k).field` read hit an unsupported `get_ptr`.

const S = `mv struct S {
	mv Map<string, int> m
}`;

test("binding an array element .copy()", async () => {
	await build_and_check_output(
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	var s = a.at(0).copy()
	s.m.set("b", 2)
	Console.write_line("\\{s.m.get_or("b", 0)} \\{a.at(0).m.get_or("b", 0)} \\{a.at(1).m.get_or("a", 0)}")
}
`,
		"mv_element_read_stack",
		"2 0 1\n",
		true,
		{ js: true, audit: true },
	);
});

test("binding a heap Array element .copy()", async () => {
	await build_and_check_output(
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	var b = Array<S>.with(S(m.copy()), 2)
	const s = b.at(1).copy()
	Console.write_line("\\{s.m.get_or("a", 0)} \\{b.at(0).m.get_or("a", 0)}")
}
`,
		"mv_element_read_heap",
		"1 1\n",
		true,
		{ js: true, audit: true },
	);
});

test("binding a List element .copy() before a later push", async () => {
	await build_and_check_output(
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	var l = List<S>()
	l.push(S(m.copy()))
	const s = l.at(0).copy()
	l.push(S(m.copy()))
	Console.write_line("\\{s.m.get_or("a", 0)} \\{l.length}")
}
`,
		"mv_element_read_list",
		"1 2\n",
		true,
		{ js: true, audit: true },
	);
});

test("assigning an array element .copy()", async () => {
	await build_and_check_output(
		`import System

${S}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	var s = S(Map<string, int>())
	s = a.at(1).copy()
	Console.write_line("\\{s.m.get_or("a", 0)}")
}
`,
		"mv_element_read_assign",
		"1\n",
		true,
		{ js: true, audit: true },
	);
});

test("returning an array element .copy()", async () => {
	await build_and_check_output(
		`import System

${S}

func pick = (S[] xs: xs.length == 2, mv out S) {
	return xs.at(0).copy()
}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	const a = [S(m.copy()), S(m.copy())]
	const s = pick(a)
	Console.write_line("\\{s.m.get_or("a", 0)}")
}
`,
		"mv_element_read_return",
		"1\n",
		true,
		{ js: true, audit: true },
	);
});

test("List and Map element .copy() reads on every target", async () => {
	await build_and_check_output(
		`import System

mv struct S {
	mv Map<string, int> m
	var int n
}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	var l = List<S>()
	l.push(S(m.copy(), 1))
	var s = l.at(0).copy()
	s.m.set("b", 2)
	s.n = 5
	var t = l.at_or(0, S(Map<string, int>(), 0))
	t.n = 7
	var mm = Map<string, S>()
	mm.set("k", S(m.copy(), 1))
	var u = mm.get_or_panic("k").copy()
	u.n = 9
	Console.write_line("\\{s.m.get_or("b", 0)} \\{l.at(0).m.get_or("b", 0)} \\{l.at(0).n} \\{mm.get_or_panic("k").n}")
}
`,
		"mv_element_read_containers",
		"2 0 1 1\n",
		true,
		{ js: true, audit: true },
	);
});

const COPY_ERROR = "cannot copy 'S' out of an array by value — it owns heap resources; use .copy()";

test("binding, assigning or returning an array element without .copy() is an error", () => {
	for (const body of ["const s = a.at(0)", "var s = S(Map<string, int>())\n\ts = a.at(1)"]) {
		const parsed = parse_program(`import System

${S}

pub func main = () {
	const a = [S(Map<string, int>()), S(Map<string, int>())]
	${body}
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([COPY_ERROR]);
	}
	const parsed = parse_program(`import System

${S}

func pick = (S[] xs: xs.length == 2, mv out S) {
	return xs.at(0)
}
`);
	expect(parsed.errors.map((e) => e.message)).toEqual([COPY_ERROR]);
});

test("binding, assigning or returning a List or Map element without .copy() is an error", () => {
	const message = (container: string, binding: boolean) =>
		`cannot copy 'S' out of a ${container} by value — it owns heap resources; use .copy()` +
		(binding ? ", or bind the element in place with 'ref'" : "");
	const cases: [string, string[]][] = [
		["const s = l.at(0)", [message("List", true)]],
		["var s = S(Map<string, int>())\n\ts = l.at(0)", [message("List", false)]],
		['const s = mm.get_or_panic("k")', [message("Map", true)]],
		// The spelled forms: a copy, or the slot itself.
		["const s = l.at(0).copy()\n\tref r = l.at(0)", []],
	];
	for (const [body, errors] of cases) {
		const parsed = parse_program(`import System

${S}

pub func main = () {
	var l = List<S>()
	l.push(S(Map<string, int>()))
	var mm = Map<string, S>()
	${body}
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual(errors);
	}
});

// A chained read through an element borrows the slot: `a.at(0).m.copy()`
// copies only the Map, `a.at(0).m.get_or(...)` copies nothing, and a write
// through the chain lands in the array.
test("chained reads through an array element borrow it", async () => {
	await build_and_check_output(
		`import System

mv struct S {
	mv Map<string, int> m
	var int n
}

func sum = (S[] xs: xs.length == 2, out int) {
	return xs.at(0).m.get_or("a", 0) + xs.at(1).m.copy().length
}

pub func main = () {
	var m = Map<string, int>()
	m.set("a", 1)
	var a = [S(m.copy(), 1), S(m.copy(), 2)]
	const x = a.at(0).m.get_or("a", 0)
	const c = a.at(1).m.copy()
	a.at(0).m.set("b", 2)
	Console.write_line("\\{x} \\{c.get_or("a", 0)} \\{a.at(0).m.get_or("b", 0)} \\{a.at(1).n} \\{sum(a)}")
	const h = Array<S>.with(S(m.copy(), 3), 2)
	Console.write_line("\\{h.at(1).m.get_or("a", 0)} \\{h.at(1).m.copy().length} \\{h.at(0).copy().n}")
}
`,
		"mv_element_chain_borrow",
		"1 1 2 2 2\n1 1 3\n",
		true,
		{ js: true, audit: true },
	);
});

// An `Array<S>` FIELD read (`h.items` passed as an argument):
// aarch64 took the field's ADDRESS as if it were an embedded `S` (the
// array type is named by its element), so the callee read garbage. C and
// JS were right; a local `Array<S>` always worked.
test("an Array<S> field passed as an argument", async () => {
	await build_and_check_output(
		`import System

mv struct S {
	mv Map<string, int> m
	var int n
}

mv struct Holder {
	mv Array<S> items
}

func whole = (Array<S> xs: xs.length == 2, out int) {
	return xs.at(1).n
}

func count = (Array<S> xs, out int) {
	return xs.length
}

func through = (Holder h, out int) {
	return count(h.items)
}

func through_ref = (ref Holder h, out int) {
	return count(h.items)
}

pub func main = () {
	var h = Holder(Array<S>.with(S(Map<string, int>(), 3), 2))
	Console.write_line("\\{whole(h.items)} \\{through(h)} \\{through_ref(ref h)}")
}
`,
		"mv_array_field_argument",
		"3 2 2\n",
		true,
		{ js: true, audit: true },
	);
});
