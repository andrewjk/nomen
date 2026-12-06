import { describe, expect, test } from "vite-plus/test";

import render_errors from "../cli/src/format_errors";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// Bugs from the black-box review in docs/FABLE_REVIEW.md (one test per
// finding, named by its number there).

const helpers = `func id = (int x, out int) => x
func ids = (string x, out string) => x.copy()
`;

function program(body: string, decls = ""): string {
	return `import System

${helpers}${decls}
pub func main = () {
${body}
}
`;
}

describe("fable review", () => {
	test("15: string * a negative count is empty", async () => {
		await build_and_check_output(
			program(`	const n = id(-2)
	Console.write("[\\{"ab" * n}] [\\{"ab" * id(0)}] [\\{"ab" * id(2)}]")`),
			"fable_15_string_mul_negative",
			"[] [] [abab]",
			true,
			{ audit: true, js: true },
		);
	});

	// A float is parsed in place when a byte follows it in the text; one that
	// ends the text is copied out first.
	test("13: a JSON float that ends its text", async () => {
		await build_and_check_output(
			`import System
import System::Text

mv struct R {
	var ratio = 0.0
}

pub func main = () {
	var r = R()
	json_decode_into("{\\"ratio\\": 1.25", ref r)
	var w = R()
	json_decode_into("{\\"ratio\\": -1.2599e2}", ref w)
	Console.write("\\{r.ratio} \\{w.ratio}")
}
`,
			"fable_13_json_float_text_end",
			"1.25 -125.99",
			true,
			{ audit: true, js: true },
		);
	});

	test("13: JSON numbers with fractions and exponents", async () => {
		await build_and_check_output(
			`import System
import System::Text

mv struct A {
	var count = 0
	var ratio = 0.0
	mv user = ""
}

pub func main = () {
	var a = A()
	json_decode_into("{\\"count\\": 1.5, \\"user\\": \\"x\\"}", ref a)
	var b = A()
	json_decode_into("{\\"ratio\\": 2e3, \\"user\\": \\"y\\"}", ref b)
	var c = A()
	json_decode_into("{\\"ratio\\": 0.3, \\"count\\": 99999999999999999999, \\"user\\": \\"z\\"}", ref c)
	var d = A()
	json_decode_into("{\\"ratio\\": -1.5E-2, \\"count\\": -2e1, \\"user\\": \\"w\\"}", ref d)
	Console.write("\\{a.count} \\{a.user} \\{b.ratio} \\{b.user} \\{c.ratio} \\{c.count} \\{c.user} \\{d.ratio} \\{d.count} \\{d.user}")
}
`,
			"fable_13_json_numbers",
			"1 x 2000.0 y 0.3 9223372036854775807 z -0.015 -20 w",
			true,
			{ audit: true, js: true },
		);
	});

	test("25: JSON encodes non-finite and huge floats", async () => {
		await build_and_check_output(
			`import System
import System::Text

mv struct A {
	var ratio = 0.0
}
func fl = (float x, out float) => x

pub func main = () {
	var a = A()
	a.ratio = fl(1.0) / fl(0.0)
	Console.write("\\{json_encode(ref a)} ")
	a.ratio = fl(0.0) / fl(0.0)
	Console.write("\\{json_encode(ref a)} ")
	a.ratio = fl(1e19)
	Console.write("\\{json_encode(ref a)} ")
	a.ratio = fl(-2.5e30)
	Console.write("\\{json_encode(ref a)} ")
	a.ratio = fl(-1.5)
	Console.write("\\{json_encode(ref a)}")
}
`,
			"fable_25_json_float_encode",
			'{"ratio":null} {"ratio":null} {"ratio":1e+19} {"ratio":-2.5e+30} {"ratio":-1.500000}',
			true,
			{ audit: true, js: true },
		);
	});

	test("3: int as bool is != 0", async () => {
		await build_and_check_output(
			program(`	const t = id(5) as bool
	const u = id(1) as bool
	Console.write("\\{t == u} \\{t == true} \\{t as int} \\{id(0) as bool} \\{id(256) as bool} ")
	match t {
		case true -> Console.write("m true")
		case false -> Console.write("m false")
	}`),
			"fable_3_int_as_bool",
			"true true 1 false true m true",
			true,
			{ audit: true, js: true },
		);
	});

	test("26: int casts wrap at the target width", async () => {
		await build_and_check_output(
			program(
				`	const x = id(300)
	Console.write("\\{x as int8} \\{x as uint8} \\{id(-1) as uint} \\{(id(-100) as int8) as uint8} ")
	Console.write("\\{u32(4294967295) as int32} \\{id(-1) as int16} \\{id(70000) as uint16} \\{x as int}")`,
				`func u32 = (uint32 x, out uint32) => x\n`,
			),
			"fable_26_int_casts_wrap",
			"44 44 18446744073709551615 156 -1 -1 4464 300",
			true,
			{ audit: true, js: true },
		);
	});

	test("16: uint as float converts unsigned", async () => {
		await build_and_check_output(
			program(
				`	var uint big = 0
	big -= 1
	var uint64 big2 = 0
	big2 -= 1
	Console.write("\\{(u(big) as float) > 1.0} \\{(u64(big2) as float) > 1.0} \\{u(7) as float} \\{id(-3) as float}")`,
				`func u = (uint x, out uint) => x\nfunc u64 = (uint64 x, out uint64) => x\n`,
			),
			"fable_16_uint_as_float",
			"true true 7.0 -3.0",
			true,
			{ audit: true, js: true },
		);
	});

	test("27: float to int casts saturate", async () => {
		await build_and_check_output(
			program(
				`	Console.write("\\{fl(1e30) as int} \\{(fl(0.0) / fl(0.0)) as int} \\{fl(300.7) as uint8} \\{fl(-1.0) as uint} ")
	Console.write("\\{fl(-1e30) as int} \\{fl(-2.9) as int} \\{fl(2.9) as int32} \\{1e30 as int}")`,
				`func fl = (float x, out float) => x\n`,
			),
			"fable_27_float_to_int",
			"9223372036854775807 0 44 18446744073709551615 -9223372036854775808 -2 2 9223372036854775807",
			true,
			{ audit: true, js: true },
		);
	});

	test("5: sized arithmetic wraps before a comparison", async () => {
		await build_and_check_output(
			program(
				`	const uint8 a = 200
	const uint8 b = 100
	const int32 m = 2147483647
	const uint32 um = 4294967295
	Console.write("\\{u8(a) + u8(b)} \\{(u8(a) + u8(b)) > u8(b)} \\{(i32(m) + i32(1)) < i32(0)} ")
	Console.write("\\{(u32(um) + u32(1)) == u32(0)} \\{u32(um) * u32(um)}")`,
				`func u8 = (uint8 x, out uint8) => x
func i32 = (int32 x, out int32) => x
func u32 = (uint32 x, out uint32) => x
`,
			),
			"fable_5_sized_arithmetic_compare",
			"44 false true true 1",
			true,
			{ audit: true, js: true },
		);
	});

	test("4: sized integers wrap in a loop update", async () => {
		await build_and_check_output(
			program(`	var uint8 loop = 250
	var cnt = 0
	while loop != 4 && cnt < 1000; loop += 1 {
		cnt += 1
	}
	var int8 s = 120
	var c2 = 0
	while s > 0 && c2 < 1000; s += 1 {
		c2 += 1
	}
	var uint16 w = 65530
	var c3 = 0
	while w != 2 && c3 < 1000 {
		w += 1
		c3 += 1
	}
	var int32 q = 2147483600
	var c4 = 0
	while q > 0 && c4 < 1000; q += 16 {
		c4 += 1
	}
	var uint8 d = 3
	var c5 = 0
	while d != 250 && c5 < 1000; d -= 1 {
		c5 += 1
	}
	Console.write("\\{cnt} \\{loop} \\{c2} \\{s} \\{c3} \\{w} \\{c4} \\{q} \\{c5} \\{d}")`),
			"fable_4_sized_loop_update",
			"10 4 8 -128 8 2 3 -2147483648 9 250",
			true,
			{ audit: true, js: true },
		);
	});

	test("20: interpolating a bool[]", async () => {
		await build_and_check_output(
			program(`	const bl = [true, false]
	Console.write("\\{bl}")`),
			"fable_20_bool_array_interpolation",
			"truefalse",
			true,
			{ audit: true },
		);
	});

	test("21: exponent float literal in an interpolation", async () => {
		await build_and_check_output(
			program(`	Console.write("\\{1e20} \\{1.5e3} \\{2.5} \\{-1e3}")`),
			"fable_21_exponent_literal_interpolation",
			"1e+20 1500.0 2.5 -1000.0",
			true,
			{ audit: true, js: true },
		);
	});

	test("18: interpolating a computed or nested array", async () => {
		await build_and_check_output(
			program(`	const a = [3, 1, 2]
	const c = a * 2
	const e = c.copy()
	const f = [1.5, 2.5]
	const f2 = f * 2
	const b = [true, false] * 2
	const s = ["ab", "c"]
	const s2 = s * 2
	const lg = ["a long string that outgrows the first buffer", "and another one just like it"]
	Console.write("\\{c} \\{e} \\{f.copy()} \\{f2} \\{b} \\{s} \\{s2}\\n")
	Console.write("\\{lg}\\n")
	const grid = [[1], [2, 3]]
	const g2 = grid.copy()
	const g3 = [[1], [2, 3]] + [[4]]
	const names = [["a", "bc"], ["d"]]
	Console.write("\\{grid} \\{g2} \\{g3} \\{names} \\{names.copy()}")`),
			"fable_18_computed_array_interpolation",
			"312312 312312 1.52.5 1.52.51.52.5 truefalsetruefalse abc abcabc\na long string that outgrows the first bufferand another one just like it\n123 123 1234 abcd abcd",
			true,
			{ audit: true },
		);
	});

	test("19: array literal inside an interpolation", async () => {
		await build_and_check_output(
			program(`	const n = id(4)
	Console.write("\\{[1.5, 2.5]} \\{["x", "yy"]} \\{['a', 'b']} \\{[1, 2]} \\{[true]}")
	Console.write(" \\{[n, n + 1]} \\{[1, 2, 3].length} \\{[[1], [2]]}")`),
			"fable_19_array_literal_interpolation",
			"1.52.5 xyy ab 12 true 45 3 12",
			true,
			{ audit: true },
		);
	});

	test("14: a null final field in a `?.` chain takes the `??` fallback", async () => {
		await build_and_check_output(
			program(
				`	const p = find(2)
	Console.write("[\\{p?.nick ?? "none"} \\{p?.age ?? -1} \\{p?.score ?? -1}]")
	const q = find(3)
	Console.write("[\\{q?.nick ?? "none"} \\{q?.age ?? -1} \\{q?.score ?? -1}]")
	const r = find(1)
	Console.write("[\\{r?.nick ?? "none"} \\{r?.age ?? -1} \\{r?.score ?? -1}]")`,
				`mv struct Profile {
	var int score
	mv string? nick
	var int? age
}
func find = (int n, mv out Profile?) {
	if n == 2 {
		return Profile(0, null, null)
	}
	if n == 3 {
		return Profile(1, "bob", 30)
	}
	return null
}
`,
			),
			"fable_14_null_final_field_coalesce",
			"[none -1 0][bob 30 1][none -1 -1]",
			true,
			{ audit: true, js: true },
		);
	});

	test("17: a fixed array bound by `mv` keeps its length and elements", async () => {
		await build_and_check_output(
			program(
				`	var a = [1, 2, 3]
	a.set(0, 5)
	if id(1) == 1 {
		var m = mv a
		m.set(2, 9)
		const k = mv m
		Console.write("\\{k.length} \\{k.at(0)} \\{k.at(1)} \\{k.at(2)} \\{total([4, 5])}\\n")
	}
	var s = ["x", "yy"]
	s.set(0, "\\{s.length}q")
	const s2 = mv s
	Console.write("\\{s2.at(0)} \\{s2.at(1)} \\{s2.length}")`,
				`func total = (int[] xs, out int) {
	const taken = mv xs
	var t = 0
	for x of taken {
		t += x
	}
	return t
}
`,
			),
			"fable_17_moved_array_length",
			"3 5 2 9 9\n2q yy 2",
			true,
			{ audit: true, js: true },
		);
	});

	test("22: calling a call's result is rejected", () => {
		const parsed = parse_with_imports(`func make_adder = (int n, out func (int, out int)) {
	return (int x, out int) => x + n
}
func main = () {
	const v = make_adder(3)(1)
	make_adder(3)(1)
}`);
		const msg = "Cannot call the result of a call directly; bind it to a name first";
		expect(parsed.errors.map((e) => e.message)).toEqual([msg, msg]);
	});

	test("22: a `(` on a new line after a call starts a statement", async () => {
		await build_and_check_output(
			program(`	const a = id(1)
	Console.write("x")
	(a + 1).to_string()
	const s = a.to_string()
	(a + 2).to_string()
	Console.write(s)`),
			"fable_22_paren_statement_after_call",
			"x1",
			true,
			{ audit: true, js: true },
		);
	});

	test("23: returning `at_or` on a string array doesn't leak", async () => {
		await build_and_check_output(
			program(
				`	var l = List<string>()
	l.push("p")
	Console.write("\\{first(["x"], "d")} \\{nth(["x", "y"], 5, "d")} \\{first([4], 0)}")
	Console.write(" \\{head(["h"])} \\{head_or(["o"], "d")} \\{pick(l, 0)} \\{pick(l, 3)}")`,
				`func first<T> = (T[] xs, T fallback, out T) => xs.at_or(0, fallback)
func nth<T> = (T[] xs, int i, T fallback, out T) => xs.at_or(i, fallback)
func head = (string[] xs, out string) => xs.at_or_panic(0)
func head_or = (string[] xs, string d, out string) => xs.at_or(0, d)
func pick = (List<string> xs, int i, out string) => xs.at_or(i, "none")
`,
			),
			"fable_23_generic_at_or_leak",
			"x d 4 h o p none",
			true,
			{ audit: true, js: true },
		);
	});

	test("12: `continue` runs a `for … of` update clause", async () => {
		await build_and_check_output(
			program(`	const items = [1, 2, 3]
	var total = 0
	for item of items; total += item {
		if item == 2 {
			continue
		}
		total += 100
	}
	var n = 0
	for i of 0..5; n += 10 {
		var k = 0
		while k < 3; k += 1 {
			if k == 1 {
				continue
			}
			n += 1
		}
		if i == 1 {
			continue
		}
		if i == 3 {
			break
		}
	}
	var m = 0
	var xs = [1, 2, 3]
	for ref x of xs; m += x {
		x += 1
		if x == 3 {
			continue
		}
		m += 100
	}
	Console.write("\\{total} \\{n} \\{m}")`),
			"fable_12_for_of_continue_update",
			"206 38 209",
			true,
			{ audit: true, js: true },
		);
	});

	test("7, 8: `#destroy` runs once across a reassignment after `mv`", async () => {
		await build_and_check_output(
			program(
				`	var x = mk(1)
	take(mv x)
	x = mk(3)
	var y = mk(5)
	if id(1) == 1 {
		take(mv y)
	}
	y = mk(6)
	y = mk(7)
	var z = mk(8)
	if id(1) == 2 {
		take(mv z)
	}
	z = mk(9)
	var u = make(1)
	if id(1) == 1 {
		eat(mv u)
	}
	u = make(2)
	u = make(3)
	const t = [mk(50), "s" + "t"]
	Console.write("\\{u.name} \\{t._1} end: ")`,
				`mv struct R {
	var int id
	func #destroy = (self) {
		Console.write("~\\{self.id} ")
	}
}
func mk = (int n, mv out R) => R(n)
func take = (mv R r) {
	Console.write("take\\{r.id} ")
}
mv struct User {
	mv string name
	var int age
	mv List<string> tags = List<string>()
}
func make = (int n, mv out User) {
	var u = User("user\\{n}", n)
	u.tags.push("t\\{n}")
	return u
}
func eat = (mv User u) {
	Console.write("eat \\{u.name} ")
}
`,
			),
			"fable_7_destroy_once_after_mv",
			"take1 ~1 take5 ~5 ~6 ~8 eat user1 user3 st end: ~3 ~7 ~9 ~50 ",
			true,
			{ audit: true },
		);
	});

	test("10: an early `return a` still destroys the other owners", async () => {
		await build_and_check_output(
			program(
				`	const p = pick(1)
	const q = pick(2)
	const r = pick(9)
	Console.write("\\{p.name}\\{q.name}\\{r.name}\\{r.tags.length} ")
	const d = choose(false)
	Console.write("got \\{d.id} end: ")
	const e = choose(true)
	Console.write("got \\{e.id} end: ")`,
				`mv struct R {
	var int id
	func #destroy = (self) {
		Console.write("~\\{self.id} ")
	}
}
func choose = (bool f, mv out R) {
	const a = R(1)
	const b = R(2)
	if f {
		return a
	}
	return b
}
mv struct User {
	mv string name
	mv List<string> tags = List<string>()
}
func pick = (int n, mv out User) {
	var a = User("a")
	a.tags.push("ta")
	var b = User("b")
	b.tags.push("tb")
	if n == 1 {
		return a
	}
	for i of 0..3 {
		if i == n {
			return b
		}
	}
	return a
}
`,
			),
			"fable_10_early_return_destroys_others",
			"aba1 ~1 got 2 end: ~2 got 1 end: ~2 ~1 ",
			true,
			{ audit: true },
		);
	});

	test("9: a nullable `mv struct` local is destroyed on reassignment and `= null`", async () => {
		await build_and_check_output(
			program(
				`	var R? n = mk(20)
	n = null
	Console.write("| ")
	var R? k = null
	k = mk(21)
	k = mk(22)
	Console.write("| ")
	k = null
	Console.write("end: ")
	var User? nu = null
	nu = make(7)
	nu = make(8)
	Console.write("\\{nu?.name ?? "none"} ")
	nu = null
	Console.write("\\{nu?.name ?? "none"} ")
	for i of 0..3 {
		nu = make(i)
		if i == 1 {
			nu = null
		}
	}
	Console.write("\\{nu?.name ?? "none"}")`,
				`mv struct R {
	var int id
	func #destroy = (self) {
		Console.write("~\\{self.id} ")
	}
}
func mk = (int n, mv out R) => R(n)
mv struct User {
	mv string name
	var int age
	mv List<string> tags = List<string>()
}
func make = (int n, mv out User) {
	var u = User("user\\{n}", n)
	u.tags.push("t\\{n}")
	return u
}
`,
			),
			"fable_9_nullable_mv_struct_lifecycle",
			"~20 | ~21 | ~22 end: user8 none user2",
			true,
			{ audit: true },
		);
	});

	test("6: a reassigned `int[]` takes its new length", async () => {
		await build_and_check_output(
			program(
				`	var int[] b = [1, 2, 3, 4, 5]
	b = grow(id(2))
	Console.write("\\{b.length} \\{len_of(b)} ")
	var int[] d = []
	d = d + [1]
	d = d + [2, 3]
	Console.write("\\{d.length} \\{len_of(d)} \\{sum(d)} ")
	var int[] e = [1, 2, 3]
	e = [7, 8]
	var k = [1, 2]
	k = grow(id(4))
	var s = ["a"]
	s = s + ["bc", "d"]
	var int[] keep = [1, 2, 3]
	keep.set(0, 9)
	Console.write("\\{e.length} \\{e.at_or(1, 0)} \\{k.length} \\{s.length} \\{keep.at(0)}")`,
				`func len_of = (int[] xs, out int) => xs.length
func sum = (int[] xs, out int) {
	var t = 0
	for x of xs {
		t += x
	}
	return t
}
func grow = (int n, out int[]) {
	var l = List<int>()
	for i of 0..n {
		l.push(i)
	}
	return l.to_array()
}
`,
			),
			"fable_6_reassigned_array_length",
			"2 2 3 3 6 2 8 4 3 9",
			true,
			{ audit: true, js: true },
		);
	});

	test("30: minimum and maximum literals are in range", async () => {
		await build_and_check_output(
			program(`	const int8 c = -128
	const int16 d = -32768
	const int32 e = -2147483648
	const int64 f = -9223372036854775808
	const uint b = 18446744073709551615
	Console.write("\\{c} \\{d} \\{e} \\{f} \\{b}")`),
			"fable_30_min_max_literals",
			"-128 -32768 -2147483648 -9223372036854775808 18446744073709551615",
			true,
			{ audit: true, js: true },
		);
		const parsed = parse_with_imports(`func main = () {
	const int8 c = -129
	const int16 d = -32769
	const uint8 e = 256
	const uint f = -1
}`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Type mismatch in declaration: int (expected int8)",
			"Type mismatch in declaration: int (expected int16)",
			"Type mismatch in declaration: int (expected uint8)",
			"Type mismatch in declaration: int (expected uint)",
		]);
	});

	test("32: `s?.length` on a `string?`", async () => {
		await build_and_check_output(
			program(
				`	var string? s = null
	Console.write("\\{s?.length ?? -1} ")
	s = ids("abc")
	Console.write("\\{s?.length ?? -1} ")
	const p = P(null)
	const q = P("hello")
	Console.write("\\{p.nick?.length ?? -1} \\{q.nick?.length ?? -1}")`,
				`mv struct P {
	mv string? nick
}
`,
			),
			"fable_32_nullable_string_length",
			"-1 3 -1 5",
			true,
			{ audit: true, js: true },
		);
	});

	test("31: func variable reassigned from a call", async () => {
		await build_and_check_output(
			program(
				`	var func (int, out int) g = twice
	Console.write("\\{g(4)} ")
	g = make_adder(2)
	Console.write("\\{g(1)} ")
	for i of 0..3 {
		g = make_adder(i * 10)
	}
	Console.write("\\{g(1)} ")
	g = twice
	Console.write("\\{g(3)} ")
	const k = id(7)
	g = (int x, out int) => x + k
	Console.write("\\{g(1)} ")
	const h = make_adder(50)
	Console.write("\\{run(h)} \\{h(1)}")`,
				`func make_adder = (int n, out func (int, out int)) {
	return (int x, out int) => x + n
}
func twice = (int x, out int) => x * 2
func run = (func (int, out int) f, out int) {
	var func (int, out int) g = make_adder(100)
	g = make_adder(200)
	return f(1) + g(1)
}
`,
			),
			"fable_31_func_var_reassigned",
			"8 3 21 6 8 252 51",
			true,
			{ audit: true, js: true },
		);
	});

	test("28: generic `T[]` parameter takes a named array", async () => {
		await build_and_check_output(
			program(
				`	const xs = [id(7), 8]
	const fs = [1.5, 2.5]
	const ps = [P(id(3)), P(4)]
	const p = first(ps, P(0))
	Console.write("\\{first(xs, 0)} \\{first(fs, 0.0)} \\{p.x} \\{first([9, 8], 0)} \\{count(xs)} \\{count(ps)}")`,
				`struct P {
	var int x
}
func first<T> = (T[] xs, T fallback, out T) => xs.at_or(0, fallback)
func count<T> = (T[] xs, out int) => xs.length
`,
			),
			"fable_28_generic_array_param",
			"7 1.5 3 9 2 2",
			true,
			{ audit: true, js: true },
		);
	});

	test("29: `List<[int, string]>` takes a tuple", async () => {
		await build_and_check_output(
			program(
				`	const [int, string] p1 = [id(1), "a"]
	var pairs = List<[int, string]>()
	pairs.push(mv p1)
	pairs.push([2, "b"])
	pairs.push([3, ids("c")])
	const [int, string] p2 = [4, ids("d")]
	pairs.push(mv p2)
	for i of 0..pairs.length {
		const pr = pairs.at_or_panic(i)
		Console.write("\\{pr._0}\\{pr._1} ")
	}
	var nums = List<[int, int]>()
	nums.push([4, id(5)])
	const n = nums.at_or_panic(0)
	Console.write("\\{n._0 + n._1} \\{pairs.length} ")
	const [int, string] owned = [3, ids("c")]
	take(mv owned)
	take([4, ids("d")])
	take([5, "e"])`,
				`func take = (mv [int, string] t) {
	Console.write("\\{t._0}\\{t._1} ")
}
`,
			),
			"fable_29_list_of_tuples",
			"1a 2b 3c 4d 9 4 3c 4d 5e ",
			true,
			{ audit: true, js: true },
		);
	});

	test("35: JS format specs and string methods match native", async () => {
		await build_and_check_output(
			program(
				`	Console.write("\\{idf(0.5):0.##}|\\{idf(2.5):.0}|\\{idf(-0.5):.0}|\\{idf(-1.5):08.2}|\\{idf(3.5):.0}|\\{idf(0.125):.2}|\\{idf(-2.25):0.0}|")
	Console.write("\\{"hello".substring(-3, 2)}|\\{"abc".replace_all("", "x")}|\\{"abc".replace_first("", "x")}|\\{"a.b".replace_all(".", "$&")}|\\{"hello".substring(3, 99)}|\\{"hello".substring(4, 1)}|")`,
				`func idf = (float x, out float) => x
`,
			),
			"fable_35_js_format_and_strings",
			"0.5|2|-0|-0001.50|4|0.12|-2.2|he|abc|abc|a$&b|lo||",
			true,
			{ audit: true, js: true },
		);
	});

	test("33: a func type as a generic argument is one clear error", () => {
		const parsed = parse_with_imports(`struct Holder {
	var List<func (int, out int)> fs
}
func main = () {
	var fs = List<func (int, out int)>()
	Console.write("\\{fs.length}")
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"a func type cannot be an array or container element type",
			"a func type cannot be an array or container element type",
		]);
	});

	test("34: diagnostics point at the code and don't cascade", async () => {
		// A returned lambda takes its parameter types from the return type.
		await build_and_check_output(
			program(
				`	const g = make_adder(2)
	Console.write("\\{g(1)}")`,
				`func make_adder = (int n, out func (int, out int)) {
	return (x, out int) => x + n
}
`,
			),
			"fable_34_returned_lambda_params",
			"3",
			true,
			{ audit: true, js: true },
		);
		// An unsupported capture is reported at the reference.
		const capture =
			parse_with_imports(`func wrap = (func (int, out int) f, out func (int, out int)) {
	return (int x, out int) => f(x) + 1
}
`);
		expect(capture.errors.map((e) => e.message)).toEqual([
			"Cannot capture 'f' in a closure: capturing a function parameter by mv comes later",
		]);
		expect(capture.source.slice(capture.errors[0].start).startsWith("f(x) + 1")).toBe(true);
		// A stray brace in value position is one error, not a cascade.
		const brace = parse_with_imports(`func main = () {
	const s = "abc".copy()
	const p = { name: "n" }
	Console.write("\\{s} \\{p}")
}
`);
		expect(brace.errors.map((e) => e.message)).toEqual([
			"Unexpected '{' — a value was expected here; construct a struct with its name, e.g. Point(1, 2)",
		]);
		// An error with no source position prints without a location.
		const rendered = render_errors("// file:///tmp/main.nm\nfunc main = () { }\n", [
			{ message: "assembler failed", start: 0, line: 0, column: 1 },
		]);
		expect(rendered).toContain("Error: assembler failed");
		expect(rendered).not.toContain("File:");
	});

	test("1: `mv` inside a loop, `if` or `match` arm is tracked", async () => {
		const decls = `mv struct R {
	var int id
	func #destroy = (self) {
		Console.write("~\\{self.id} ")
	}
}
func mk = (int n, mv out R) => R(n)
func take = (mv R r) {
	Console.write("take\\{r.id} ")
}
func eat = (mv string s) {
	Console.write("eat \\{s} ")
}
`;
		const parsed = parse_with_imports(
			program(
				`	const x = mk(1)
	for i of 0..2 {
		take(mv x)
	}
	const y = mk(2)
	if id(1) == 1 {
		take(mv y)
	}
	Console.write("\\{y.id}")
	const s = ids("hello")
	for i of 0..3 {
		eat(mv s)
	}
	const w = mk(4)
	for i of 0..3 {
		if i == 1 {
			take(mv w)
			break
		}
	}
	Console.write("\\{w.id}")
	const v = mk(5)
	var n = 0
	while n < 3; n += 1 {
		if n == 1 {
			take(mv v)
			continue
		}
	}
	const u = mk(6)
	match id(1) {
		case 1 -> take(mv u)
		case _ -> Console.write("no")
	}
	take(mv u)`,
				decls,
			).replace("import System\n\n", ""),
		);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Variable 'x' is moved inside a loop — the next iteration would use it after mv",
			"Variable 'y' used after mv",
			"Variable 's' is moved inside a loop — the next iteration would use it after mv",
			"Variable 'w' used after mv",
			"Variable 'v' is moved inside a loop — the next iteration would use it after mv",
			"Variable 'u' used after mv",
		]);
		// Conditional moves with no later use, a move that leaves the loop,
		// and a move re-initialized before the next iteration stay valid.
		await build_and_check_output(
			program(
				`	const y = mk(2)
	if id(1) == 1 {
		take(mv y)
	}
	const z = mk(3)
	if id(1) == 2 {
		take(mv z)
	}
	const s = ids("hello")
	if id(1) == 1 {
		eat(mv s)
	}
	const w = mk(4)
	for i of 0..3 {
		if i == 1 {
			take(mv w)
			break
		}
	}
	var r = mk(5)
	for i of 0..2 {
		take(mv r)
		r = mk(6 + i)
	}
	Console.write("end ")`,
				decls,
			),
			"fable_1_mv_in_branches",
			"take2 ~2 eat hello take4 ~4 take5 ~5 take6 ~6 end ~3 ~7 ",
			true,
			{ audit: true },
		);
	});

	test("11: `List` element mutation through `at` is rejected; `ref` works", async () => {
		const decls = `struct Point {
	var int x
	func bump = (ref self) {
		self.x += 1
	}
}
`;
		const parsed = parse_with_imports(
			program(
				`	var l = List<Point>()
	l.push(Point(5))
	l.at(0).bump()
	l.at(0).x += 10
	Console.write("\\{l.at_or_panic(0).x}")`,
				decls,
			).replace("import System\n\n", ""),
		);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Cannot call mutating method 'bump' here: '.at(...)' returns a copy of the element; borrow it first ('ref Point item = list.at(...)') and change that",
			"Cannot assign to a field here: '.at(...)' returns a copy of the element; borrow it first ('ref Point item = list.at(...)') and change that",
		]);
		await build_and_check_output(
			program(
				`	var l = List<Point>()
	l.push(Point(id(5)))
	ref Point p = l.at(0)
	p.bump()
	p.x += 10
	var ps = [Point(id(1)), Point(2)]
	ps.at(0).bump()
	ps.at(0).x += 10
	Console.write("\\{l.at_or_panic(0).x} \\{ps.at(0).x}")`,
				decls,
			),
			"fable_11_list_element_mutation",
			"16 12",
			true,
			{ audit: true, js: true },
		);
	});

	test("2: array of payload enums", async () => {
		await build_and_check_output(
			program(
				`	const shapes = [Shape.circle(id(2)), Shape.rect(3, 4), Shape.empty]
	for s of shapes {
		Console.write("\\{area(s)} ")
	}
	var more = [Shape.empty, Shape.circle(1)]
	more.set(0, Shape.rect(2, id(5)))
	Console.write("\\{area(shapes.at(0))} \\{area(shapes.at(1))} \\{shapes.length} \\{total(shapes)} \\{area(more.at(0))} \\{area(more.at(1))}")`,
				`enum Shape {
	case circle(int radius)
	case rect(int width, int height)
	case empty
}
func area = (Shape s, out int) {
	return match s {
		case .circle(r) -> 3 * r * r
		case .rect(w, h) -> w * h
		case .empty -> 0
	}
}
func total = (Shape[] xs, out int) {
	var t = 0
	for s of xs {
		t += area(s)
	}
	return t
}
`,
			),
			"fable_2_payload_enum_array",
			"12 12 0 12 12 3 24 10 3",
			true,
			{ audit: true, js: true },
		);
	});
});
