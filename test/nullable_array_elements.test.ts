import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

const opts = { audit: true, js: true };

// Nullable array ELEMENTS (`int?[]`, `Array<string?>`, `Color?[4]`): each
// slot is the generated wrapper struct a `List<int?>` is instantiated on
// (`_Wrap_int_opt { var int? value }`), so `0`/`false` stay distinct from
// `null` and every backend reuses its struct-array layout, copy and cleanup.
describe("nullable array elements", () => {
	test("scalars: literals, set, reads and for-of", async () => {
		const input = `import System
pub func main = () {
	var int?[] a = [1, null, 0]
	var o = ""
	for x of a {
		o = o + "\\{x ?? -1} "
	}
	a.set(1, 7)
	a.set(0, null)
	o = o + "| \\{a.at_or(0, 5) ?? -2} \\{a.at(1) ?? -3} \\{a.at(2) == 0} \\{a.length}"
	Console.write_line(o)
	var bool?[] bs = [false, null, true]
	Console.write_line("\\{bs.at(0) == false} \\{bs.at(1) == null} \\{bs.at_or_null(9) == null}")
	const inferred = [3, null]
	const words = ["w", null]
	Console.write_line("\\{inferred.first() ?? -1} \\{inferred.at_end() ?? -1} \\{words.at(0) ?? "-"}")
}
`;
		await build_and_check_output(
			input,
			"nullable_elems_scalars",
			"1 -1 0 | -2 7 true 3\ntrue true true\n3 -1 w\n",
			true,
			opts,
		);
	});

	test("fixed-length arrays start null and raw params iterate", async () => {
		const input = `import System
func total = (int?[] xs, out int) {
	var t = 0
	for x of xs {
		t = t + (x ?? 100)
	}
	return t
}

pub func main = () {
	var int?[4] slots
	slots.set(2, 0)
	var o = ""
	for s of slots {
		o = o + "\\{s ?? -1} "
	}
	const int?[3] fixed = [1, null, 2]
	Console.write_line(o + "| \\{fixed.at(1) ?? -1} \\{total(fixed)}")
}
`;
		await build_and_check_output(
			input,
			"nullable_elems_fixed",
			"-1 -1 0 -1 | -1 103\n",
			true,
			opts,
		);
	});

	test("strings own their slots", async () => {
		const input = `import System
func first_or = (Array<string?> xs, string d, out string) {
	return xs.at_or(0, null) ?? d
}

pub func main = () {
	const name = "n" + "1"
	var other = "o" + "2"
	var Array<string?> s = [name, null, mv other]
	const v = s.at_or(0, null)
	s.set(1, name)
	s.set(0, null)
	var w = s.at_or(1, null)
	w = "k"
	Console.write_line("\\{v ?? "-"} \\{w ?? "-"} \\{s.at_or(1, null) ?? "-"} \\{s.at_or(2, null) ?? "-"} \\{first_or(s, "d")}")
	var Array<string?> t = Array.with(null, 2)
	t.set(0, "q")
	const u = t.copy()
	t.set(0, null)
	for x of u {
		Console.write_line(x ?? "null")
	}
}
`;
		await build_and_check_output(
			input,
			"nullable_elems_strings",
			"n1 k n1 o2 d\nq\nnull\n",
			true,
			opts,
		);
	});

	test("enums, bitsets and structs", async () => {
		const input = `import System
enum Color {
	case red
	case green
}

bitset Perm {
	case read
	case write
}

struct P {
	var int n
}

func make = (out Array<Color?>) {
	return [Color.green, null]
}

pub func main = () {
	const cs = make()
	var Color?[] ds = [null, Color.red]
	Console.write_line("\\{cs.at_or(0, null) == Color.green} \\{cs.at_or(1, Color.red) == null} \\{ds.at(1) == Color.red} \\{ds.at(0) == null}")
	var Perm?[] ps = [Perm.read | Perm.write, null]
	Console.write_line("\\{ps.at(0) == null} \\{ps.at(1) == null} \\{(ps.at(0) ?? Perm.read) == Perm.read | Perm.write}")
	var P?[] qs = [P(1), null]
	qs.set(1, P(5))
	const q1 = qs.at(1)
	if q1 != null {
		Console.write_line("q1 \\{q1.n}")
	}
	const copied = qs.copy()
	qs.set(1, null)
	Console.write_line("\\{copied.at(1)?.n ?? -1} \\{qs.at(1) == null}")
}
`;
		await build_and_check_output(
			input,
			"nullable_elems_enums_structs",
			"true true true true\nfalse true true\nq1 5\n5 true\n",
			true,
			opts,
		);
	});

	test("with, constructors, operators, fields and destructuring", async () => {
		const input = `import System
mv struct Holder {
	var Array<int?> xs
	var Array<string?> names
}

pub func main = () {
	const w = Array<int?>.with(null, 3)
	const ct = Array<int?>(1, null)
	const e = [1, null] + [3, null]
	const f = Array<int?>.with(4, 2) * 2
	Console.write_line("\\{w.length} \\{w.at_or(0, 9) ?? -1} \\{ct.at_or(1, 4) ?? -1} \\{e.length} \\{f.at_or(3, null) ?? -1}")
	var h = Holder([3, null], ["x", null])
	h.xs.set(1, 4)
	Console.write_line("\\{h.xs.at_or(1, null) ?? -1} \\{h.names.at_or(1, "d") ?? "-"}")
	const int?[] pair = [null, 2]
	const [p, q] = pair
	Console.write_line("\\{p ?? -1} \\{q ?? -1}")
}
`;
		await build_and_check_output(
			input,
			"nullable_elems_ops",
			"3 -1 -1 4 4\n4 -\n-1 2\n",
			true,
			opts,
		);
	});

	test("nested arrays with nullable elements or rows", async () => {
		const input = `import System
pub func main = () {
	const int?[][] g = [[1, null], [null]]
	var o = "\\{g.length} "
	for row of g {
		for v of row {
			o = o + "\\{v ?? -1},"
		}
		o = o + ";"
	}
	const g2 = g.copy()
	Console.write_line(o + " \\{g2.at_or(0, [5]).at_or(1, 9) ?? -1}")
	var Array<Array<int>?> rows = [[1, 2], null]
	rows.set(1, [7])
	rows.set(0, null)
	const r1 = rows.at_or(1, null)
	Console.write_line("\\{rows.at_or(0, null) == null} \\{r1?.length ?? -1}")
	const rc = rows.copy()
	for r of rc {
		Console.write_line("\\{r?.at_or(0, 0) ?? -1}")
	}
}
`;
		await build_and_check_output(
			input,
			"nullable_elems_nested",
			"2 1,-1,;-1,; -1\ntrue 1\n-1\n7\n",
			true,
			opts,
		);
	});

	test("List.to_array keeps nullable elements", async () => {
		const input = `import System
enum Color {
	case red
	case green
}

pub func main = () {
	var l = List<int?>()
	l.push(null)
	l.push(0)
	const arr = l.to_array()
	var ls = List<string?>()
	ls.push("s")
	ls.push(null)
	const sarr = ls.to_array()
	ls.set(0, "t")
	var List<Color?> lc = List<Color?>()
	lc.push(Color.green)
	lc.push(null)
	const carr = lc.to_array()
	var lb = List<bool?>()
	lb.push(false)
	Console.write_line("\\{arr.length} \\{arr.at_or(0, 1) ?? -1} \\{arr.at_or(1, null) ?? -1} \\{sarr.at_or(0, null) ?? "-"} \\{sarr.at_or(1, "q") ?? "-"}")
	Console.write_line("\\{carr.at_or(0, null) == Color.green} \\{carr.at_or(1, Color.red) == null} \\{lb.to_array().at_or(0, null) == false}")
}
`;
		await build_and_check_output(
			input,
			"nullable_elems_list_to_array",
			"2 -1 0 s -\ntrue true true\n",
			true,
			opts,
		);
	});

	test("nullable structs that own heap memory", async () => {
		const input = `import System
mv struct Named {
	mv string name
}
pub func main = () {
	var Named?[] ns = [Named("a" + "b"), null, Named("cd")]
	for n of ns {
		Console.write("\\{n?.name ?? "-"} ")
	}
	const first = ns.at_or(0, null)
	Console.write("\\{first?.name ?? "-"} | ")
	ns.set(1, Named("gh"))
	ns.set(0, null)
	Console.write("\\{ns.at_or(0, null)?.name ?? "-"} \\{ns.at_or(1, null)?.name ?? "-"} | ")
	var l = List<Named?>()
	l.push(Named("ef"))
	l.push(null)
	const a = l.at_or(0, null)
	const b = l.at_or(1, null)
	const c = l.at_or_null(0)
	Console.write("\\{a?.name ?? "-"} \\{b?.name ?? "-"} \\{c?.name ?? "-"} | ")
	const arr = l.to_array()
	const dup = l.copy()
	Console.write("\\{arr.length} \\{arr.at_or(0, null)?.name ?? "-"} \\{dup.at_or(0, null)?.name ?? "-"}")
}
`;
		await build_and_check_output(
			input,
			"nullable_elems_owning_struct",
			"ab - cd ab | - gh | ef - ef | 2 ef ef",
			true,
			opts,
		);
	});
});

describe("nullable array element errors", () => {
	test("a literal of only null needs a declared element type", () => {
		const parsed = parse_with_imports(`const a = [null, null]`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Can't infer the element type of an array literal holding null — declare it (e.g. 'int?[]')",
		]);
	});

	test("ref iteration over nullable elements is rejected", () => {
		const parsed = parse_with_imports(`
var int?[] c = [1, null]
for ref v of c {
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"'ref' iteration is not supported over an array of nullable elements — index explicitly (for i of 0..xs.length) and use .set to write back",
		]);
	});

	test("types render with the element's ?", () => {
		const parsed = parse_with_imports(`
const int?[] a = [1, null]
const string s = a
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Type mismatch in declaration: Array<int?> (expected string)",
		]);
	});
});

// Pre-existing aarch64 bugs the nullable slots exposed: a function returning
// an array of value structs was called as if it returned the struct (an sret
// buffer), returned literals staged each element's ADDRESS, and returning a
// local heap array copied it from the wrong offset (and leaked it).
describe("returning struct-element arrays", () => {
	test("literal and local returns", async () => {
		const input = `import System
struct Q {
	var int n
}

func lit = (out Array<Q>) {
	return [Q(4), Q(5)]
}

func local = (out Array<Q>) {
	var Array<Q> r = [Q(6), Q(7)]
	return r
}

pub func main = () {
	const a = lit()
	const b = local()
	Console.write_line("\\{a.at_or(0, Q(0)).n} \\{a.at_or(1, Q(0)).n} \\{b.at_or(0, Q(0)).n} \\{b.at_or(1, Q(0)).n}")
}
`;
		await build_and_check_output(input, "struct_array_returns", "4 5 6 7\n", true, opts);
	});
});
