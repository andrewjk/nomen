import { describe, expect, test } from "vite-plus/test";

import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";

const batch = output_batch("tuples");

// PARSE
describe("tuple parse", () => {
	test("parse tuple type declaration", () => {
		const input = `
var [int, string] things
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("parse tuple value inference", () => {
		const input = `
var things = [1, "first"]
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("parse tuple with three elements", () => {
		const input = `
var [int, string, bool] triple = [42, "hello", true]
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("parse tuple destructuring", () => {
		const input = `
func get_person = (int id, out [string, int]) {
	return ["Andrew", 42]
}
var [name, age] = get_person(1)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("parse variadic tuple parameter", () => {
		const input = `
func sum_pairs = (...[int, int] pairs, out int) {
	return 0
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});
});

// TYPE CHECK
describe("tuple type checking", () => {
	test("reject mismatched tuple element type", () => {
		const input = `
var [int, string] things = [42, 99]
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBe(1);
		expect(parsed.errors[0].message).toBe("Type mismatch in tuple: int (expected string)");
	});

	test("reject wrong tuple arity (too few)", () => {
		const input = `
var [int, string, bool] things = [42, "hi"]
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("reject wrong tuple arity (too many)", () => {
		const input = `
var [int, string] things = [42, "hi", true]
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("reject tuple destructure out of bounds", () => {
		const input = `
var [a, b, c] = [1, "two"]
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThanOrEqual(1);
		expect(
			parsed.errors.some((e) => e.message.includes("Cannot destructure index 2 of a tuple")),
		).toBe(true);
	});

	test("homogeneous array still works as array (not tuple)", () => {
		const input = `
var Array<int> nums = [1, 2, 3]
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("tuple type as function return type", () => {
		const input = `
func make_pair = (int a, int b, out [int, int]) {
	return [a, b]
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("tuple + array is rejected", () => {
		const input = `
var t = [1, "a"] + [2, 3]
`;
		const parsed = parse(input);
		expect(parsed.errors.some((e) => e.message.includes("No operator + defined"))).toBe(true);
	});
});

// BUILD & RUN
describe("tuple build and run", () => {
	batch.test(
		"declare tuple and access fields",
		`
var [int, string] things = [42, "answer"]
Console.write("\\{things._0} \\{things._1}")
`,
		"tuple_decl_access",
		"42 answer",
	);

	batch.test(
		"infer tuple type from heterogeneous value",
		`
var things = [1, "first"]
Console.write("\\{things._0} \\{things._1}")
`,
		"tuple_infer_access",
		"1 first",
	);

	batch.test(
		"tuple with three different types",
		`
var triple = [42, "hello", true]
Console.write("\\{triple._0} \\{triple._1} \\{triple._2}")
`,
		"tuple_triple",
		"42 hello true",
	);

	batch.test(
		"tuple returned from function",
		`
func make_pair = (int a, int b, out [int, int]) {
	return [a, b]
}
const p = make_pair(10, 20)
Console.write("\\{p._0} \\{p._1}")
`,
		"tuple_returned",
		"10 20",
	);

	batch.test(
		"tuple reassignment",
		`
var [int, string] things = [1, "old"]
things = [2, "new"]
Console.write("\\{things._0} \\{things._1}")
`,
		"tuple_reassign",
		"2 new",
	);

	test("tuple concatenation with +", async () => {
		const input = `
var pair = [1, "a"]
var quad = pair + [2, true]
Console.write("\\{quad._0} \\{quad._1} \\{quad._2} \\{quad._3} \\{pair._1}")
`;
		// The trailing pair._1 proves the SOURCE tuple survives the concat —
		// the result's string field is a copy, not an alias (the audit run
		// would flag a double free otherwise).
		await build_and_check_output(input, "tuple_concat", "1 a 2 true a");
	});

	batch.test(
		"tuple concatenation chained",
		`
var t = [1, "a"] + [2, "b"] + [3, "c"]
Console.write("\\{t._0} \\{t._2} \\{t._4}")
`,
		"tuple_concat_chain",
		"1 2 3",
	);

	test("call-result string elements own heap storage", async () => {
		const input = `
func make_str = (out string) {
	return "zz"
}
var t = [1, make_str()]
Console.write("\\{t._0} \\{t._1}")
`;
		// aarch64 regression: a literal-returning callee used to hand the
		// tuple ctor a rodata pointer that the field teardown freed.
		await build_and_check_output(input, "tuple_call_result_string", "1 zz");
	});

	batch.test(
		"call-result string elements in several positions",
		`
func make_str = (out string) {
	return "zz"
}
var a = [make_str(), 1]
var b = [1, make_str(), true]
Console.write("\\{a._0} \\{a._1} \\{b._0} \\{b._1} \\{b._2}")
`,
		"tuple_call_result_string_mix",
		"zz 1 1 zz true",
	);

	batch.test(
		"tuple concatenation under tuple annotation",
		`
var [int, string, int] t = [1, "a"] + [2]
Console.write("\\{t._0} \\{t._1} \\{t._2}")
`,
		"tuple_concat_annotated",
		"1 a 2",
	);
});

// DESTRUCTURING
describe("tuple destructuring", () => {
	batch.test(
		"destructure tuple from function call",
		`
func get_person = (int id, out [string, int]) {
	return ["Andrew", id + 100]
}
var [name, id] = get_person(12)
Console.write("\\{name} \\{id}")
`,
		"tuple_destructure_call",
		"Andrew 112",
	);

	batch.test(
		"destructure three-element tuple",
		`
func get_record = (int id, out [int, string, bool]) {
	return [id, "rec", true]
}
var [num, label, active] = get_record(7)
Console.write("\\{num} \\{label} \\{active}")
`,
		"tuple_destructure_three",
		"7 rec true",
	);

	batch.test(
		"destructure tuple literal directly",
		`
var [a, b] = [11, "hello"]
Console.write("\\{a} \\{b}")
`,
		"tuple_destructure_literal",
		"11 hello",
	);

	batch.test(
		"discard tuple element with underscore",
		`
var [a, _, c] = [10, "mid", true]
Console.write("\\{a} \\{c}")
`,
		"tuple_destructure_discard",
		"10 true",
	);

	// Each element shape owns differently: a fresh call result and a
	// concatenation are owned by the binding, a literal stays static, a
	// moved local transfers, and a borrowed call result stays a view.
	batch.test(
		"destructure tuple literal string element shapes",
		`
func make_str = (out string) {
	return "z" + "z"
}
func borrow = (string s, out string) {
	return s
}
var [a, b] = [1, make_str()]
var [c, d] = [2, "lit"]
var s = make_str()
var [e, f] = [3, mv s]
var keep = make_str()
var [g, h] = [4, borrow(keep)]
var [i, j] = [5, "x" + make_str()]
Console.write("\\{a} \\{b} \\{c} \\{d} \\{e} \\{f} \\{g} \\{h} \\{keep} \\{i} \\{j}")
`,
		"tuple_destructure_element_shapes",
		"1 zz 2 lit 3 zz 4 zz zz 5 xzz",
	);
});

// VARIADIC TUPLES
describe("variadic tuples", () => {
	batch.test(
		"variadic tuple parameter sum",
		`
func sum_pairs = (...[int, int] pairs, out int) {
	var total = 0
	var i = 0
	while i < pairs.length {
		total = total + pairs.at(i)._0 + pairs.at(i)._1
		i = i + 1
	}
	return total
}
const result = sum_pairs([1, 2], [3, 4])
Console.write("\\{result}")
`,
		"vtuple_sum",
		"10",
	);

	batch.test(
		"variadic tuple with mixed types",
		`
func first_parts = (...[string, int] pairs, out string) {
	var result = ">"
	var i = 0
	while i < pairs.length {
		result = result + pairs.at(i)._0
		i = i + 1
	}
	return result
}
const out_str = first_parts(["count", 1], ["sum", 2])
Console.write("\\{out_str}")
`,
		"vtuple_mixed",
		">countsum",
	);

	batch.test(
		"variadic tuple with zero args",
		`
func count_pairs = (...[int, int] pairs, out int) {
	return pairs.length
}
const n = count_pairs()
Console.write("\\{n}")
`,
		"vtuple_zero",
		"0",
	);

	batch.test(
		"variadic tuple mixed with fixed param",
		`
func sum_with_base = (int base, ...[int, int] pairs, out int) {
	var total = base
	var i = 0
	while i < pairs.length {
		total = total + pairs.at(i)._0 + pairs.at(i)._1
		i = i + 1
	}
	return total
}
const result = sum_with_base(100, [1, 2], [3, 4])
Console.write("\\{result}")
`,
		"vtuple_with_base",
		"110",
	);
});

// COMPOSITION
describe("tuple composition", () => {
	batch.test(
		"nested tuple access",
		`
func swap = ([int, int] pair, out [int, int]) {
	return [pair._1, pair._0]
}
const p = swap([1, 2])
Console.write("\\{p._0} \\{p._1}")
`,
		"tuple_swap",
		"2 1",
	);

	batch.test(
		"tuple as struct field",
		`
struct Container {
	mv [int, string] payload
}
const c = Container([99, "bottles"])
Console.write("\\{c.payload._0} \\{c.payload._1}")
`,
		"tuple_as_field",
		"99 bottles",
	);
});

// NESTED TUPLES
describe("nested tuples", () => {
	batch.test(
		"nested tuple in var declaration",
		`
var [[int, string], bool] x = [[1, "a"], true]
Console.write("\\{x._0._0} \\{x._0._1} \\{x._1}")
`,
		"nested_tuple_var",
		"1 a true",
	);

	batch.test(
		"nested tuple as struct field",
		`
mv struct Container {
	mv [[int, string], bool] payload
}
const c = Container([[99, "bottles"], true])
Console.write("\\{c.payload._0._0} \\{c.payload._0._1} \\{c.payload._1}")
`,
		"nested_tuple_field",
		"99 bottles true",
	);

	batch.test(
		"triple nested tuple",
		`
var [[[int, string], bool], float] deep = [[[1, "a"], true], 3.14]
Console.write("\\{deep._0._0._0} \\{deep._0._0._1} \\{deep._0._1} \\{deep._1}")
`,
		"triple_nested_tuple",
		"1 a true 3.14",
	);

	batch.test(
		"nested tuple as function return type",
		`
func make_nested = (out [[int, string], bool]) {
	return [[42, "nested"], false]
}
const r = make_nested()
Console.write("\\{r._0._0} \\{r._0._1} \\{r._1}")
`,
		"nested_tuple_return",
		"42 nested false",
	);

	batch.test(
		"nested tuple two-step access",
		`
var [[int, string], bool] x = [[1, "a"], true]
// B1 cutover: the inner tuple is mv (string element) — the field read
// transfers with a revalidating swap replacement.
var inner = mv x._0 swap [0, ""]
Console.write("\\{inner._0} \\{inner._1} \\{x._1}")
`,
		"nested_tuple_two_step",
		"1 a true",
	);

	batch.test(
		"anon struct inside tuple",
		`
var t = [[ name = "x", n = 1 ], true]
Console.write("\\{t._0.name} \\{t._0.n} \\{t._1}")
`,
		"anon_in_tuple",
		"x 1 true",
	);

	test("tuple literal transfers ownership by last-use inference", async () => {
		// No `mv` written anywhere: the return literal's elements are at
		// their last use, so the literal TRANSFERS them (the check's
		// literal-element last-use stamp + tuple-element ownership rule) —
		// and the destructuring bindings off the returned temp own their
		// lists (the temp dies after the bindings). Runs under audit on
		// both backends: any double-free or leak of the transferred buffers
		// fails the test.
		const input = `
import System

func make = (out [List<string>, List<int>]) {
	var t = List<string>()
	t.push("hello")
	var c = List<int>()
	c.push(7)
	return [t, c]
}

pub func main = (Init init) {
	var [a, b] = make()
	Console.write_line("\\{a.length} \\{a.at_or_panic(0)} \\{b.at_or_panic(0)}")
}
`;
		await build_and_check_output(input, "tuple_move_destructure", "1 hello 7\n", true);
	});

	test("explicit mv destructuring from a named source", async () => {
		// A NAMED source keeps the explicit form: plain bindings would be
		// views into a live local (dangling), so `mv` transfers.
		const input = `
import System

pub func main = (Init init) {
	var t = List<string>()
	t.push("hello")
	var c = List<int>()
	c.push(7)
	var pair = [mv t, mv c]
	var [mv a, mv b] = pair
	Console.write_line("\\{a.length} \\{a.at_or_panic(0)} \\{b.at_or_panic(0)}")
}
`;
		await build_and_check_output(input, "tuple_move_named_source", "1 hello 7\n", true);
	});

	test("partial mv destructuring keeps the source usable", async () => {
		// The moved element transfers (t is at its last use — nothing reads it
		// after the literal); the scalar element stays a plain copy. The
		// source `t` must not be read after the transfer — and it is not.
		const input = `
import System

pub func main = (Init init) {
	var t = List<string>()
	t.push("hello")
	var [mv a, n] = [mv t, 42]
	Console.write_line("\\{a.at_or_panic(0)} \\{n}")
}
`;
		await build_and_check_output(input, "tuple_move_partial", "hello 42\n", true);
	});
});

describe("tuple_raw_block", () => {
	// A tuple-returning free function whose body is a raw `#arch:` block (C source
	// shared by the `c` backend and the `aarch64` companion via `aarch64_use_c`).
	// The raw body references the auto-generated tuple struct by its TAG
	// (`struct _Tuple_int_int`), which is unmangled on both backends — the mangled
	// typedef (`nm__Tuple_int_int`) only exists in the aarch64 companion, so the
	// tag is the portable form. Regression test for the gap that previously kept
	// `Container.intrinsic_size` returning a single `int` per axis instead of an
	// `[int, int]` tuple (see GUI.md).

	describe("tuple-returning raw-block free function", () => {
		batch.test(
			"returns [int, int] from a #arch raw block on both backends",
			`
import System

func dims = (int a, int b, out [int, int]) {
	#if META.platform == "macos" {
		#raw("c") {
			struct _Tuple_int_int r;
			r._0 = a * 2;
			r._1 = b * 3;
			return r;
		}
	}
}

pub func main = () {
	var [w, h] = dims(4, 5)
	Console.write("\\{w} \\{h}")
}
`,
			"tuple_raw_free_fn",
			"8 15",
			{ raw: true },
		);

		batch.test(
			"tuple result is destructured and each field used",
			`
import System

func dims = (int a, out [int, int]) {
	#if META.platform == "macos" {
		#raw("c") {
			struct _Tuple_int_int r;
			r._0 = a + 1;
			r._1 = a + 2;
			return r;
		}
	}
}

pub func main = () {
	var [w, h] = dims(10)
	Console.write("\\{w} \\{h}")
}
`,
			"tuple_raw_free_fn_destructure",
			"11 12",
			{ raw: true },
		);
	});
});
