import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";
import build_and_check_output from "./build_and_check_output.ts";
import check_output from "./check_output.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports, { parse_program } from "./parse_with_imports.ts";

const batch = output_batch("ref_param");

// Assert the checker (run as part of `parse`) accepts the program.
function expect_parse_ok(input: string) {
	const parsed = parse_with_imports(input);
	expect(parsed.errors).toEqual([]);
}

// BUILD
describe("ref param dereference", () => {
	batch.test(
		"reading ref int param returns correct value",
		`
func read_ref = (ref int x, out int) {
  return x
}

var int num = 42
Console.write("\\{read_ref(ref num)}")
`,
		"ref_param_read",
		"42",
	);

	batch.test(
		"ref int param used in comparison",
		`
func count_up = (ref int limit, out int) {
  var int count = 0
  var int i = 0
  while i < limit {
    count = count + 1
    i = i + 1
  }
  return count
}

var int n = 5
Console.write("\\{count_up(ref n)}")
`,
		"ref_param_comparison",
		"5",
	);

	batch.test(
		"ref int param used in arithmetic",
		`
func add_one = (ref int x, out int) {
  return x + 1
}

var int num = 10
Console.write("\\{add_one(ref num)}")
`,
		"ref_param_arithmetic",
		"11",
	);

	batch.test(
		"writing to ref int param modifies caller variable",
		`
func set_val = (ref int x) {
  x = 99
}

var int num = 1
set_val(ref num)
Console.write("\\{num}")
`,
		"ref_param_write",
		"99",
	);

	batch.test(
		"multiple ref params read correctly",
		`
func swap_check = (ref int a, ref int b, out int) {
  var int tmp = a
  a = b
  return tmp + b
}

var int x = 3
var int y = 7
Console.write("\\{swap_check(ref x, ref y)}")
`,
		"ref_param_multiple",
		"10",
	);

	// Compound / read-modify-write writes through a ref param. `n = n + 1`
	// reads `n` (re-deriving the caller's pointer from the slot) and writes the
	// sum back; the write path must not rely on a pointer parked across the RHS
	// build (it gets clobbered), and `+=` must combine the old value with the
	// RHS rather than just storing the RHS.
	batch.test(
		"read-modify-write to ref int param persists",
		`
func bump = (ref int x) {
  x = x + 1
}

var int num = 41
bump(ref num)
Console.write("\\{num}")
`,
		"ref_param_rmw_int",
		"42",
	);

	batch.test(
		"+= on ref int param persists",
		`
func incr = (ref int x) {
  x += 5
}

var int num = 10
incr(ref num)
Console.write("\\{num}")
`,
		"ref_param_compound_int",
		"15",
	);

	batch.test(
		"read-modify-write to ref int in a loop persists",
		`
func count = (ref int acc) {
  var int i = 0
  while i < 5 {
    acc = acc + 1
    i = i + 1
  }
}

var int total = 0
count(ref total)
Console.write("\\{total}")
`,
		"ref_param_rmw_loop",
		"5",
	);
});

describe("ref bool as condition", () => {
	test("checker accepts ref bool directly in an if condition", () => {
		const input = `
func put = (ref bool flag, out int) {
  if flag {
    return 1
  }
  return 0
}
`;
		expect_parse_ok(input);
	});

	batch.test(
		"ref bool directly in an if condition (C runtime)",
		`
func put = (ref bool flag, out int) {
  if flag {
    return 1
  }
  return 0
}

var bool on = true
Console.write("\\{put(ref on)}")
`,
		"ref_bool_if",
		"1",
	);

	test("checker accepts ref bool directly in a while condition", () => {
		const input = `
func countdown = (ref bool keep_going, out int) {
  var int n = 0
  while keep_going {
    n = n + 1
    if n >= 3 {
      keep_going = false
    }
  }
  return n
}
`;
		expect_parse_ok(input);
	});

	batch.test(
		"ref bool in a while condition (C runtime)",
		`
func countdown = (ref bool keep_going, out int) {
  var int n = 0
  while keep_going {
    n = n + 1
    if n >= 3 {
      keep_going = false
    }
  }
  return n
}

var bool go = true
Console.write("\\{countdown(ref go)}")
`,
		"ref_bool_while",
		"3",
	);

	batch.test(
		"ref bool flipped by callee is observed by caller (C runtime)",
		`
func clear = (ref bool flag) {
  flag = false
}

var bool on = true
clear(ref on)
var int result = 0
if on {
  result = 1
}
Console.write("\\{result}")
`,
		"ref_bool_flip",
		"0",
	);

	test("checker accepts ref bool in a switch case condition", () => {
		const input = `
func classify = (ref bool flag, out int) {
  var int result = 0
  switch {
    case flag {
      result = 1
    }
  	case _ {
      result = 0
    }
  }
  return result
}
`;
		expect_parse_ok(input);
	});

	test("checker rejects a non-bool ref type as a condition", () => {
		const input = `
func bad = (ref int n, out int) {
  if n {
    return 1
  }
  return 0
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.some((e) => e.message.includes("must be a bool"))).toBe(true);
	});
});

describe("ref small-type params (bool/uint8 deref width)", () => {
	batch.test(
		"ref uint8 zero-extends on read",
		`
func get = (ref uint8 n, out int) {
  return n
}

var uint8 v = 250
Console.write("\\{get(ref v)}")
`,
		"ref_uint8_read",
		"250",
	);

	batch.test(
		"ref int8 sign-extends on read",
		`
func get_neg = (ref int8 n, out int) {
  return n
}

var int8 v = -5
Console.write("\\{get_neg(ref v)}")
`,
		"ref_int8_signext",
		"-5",
	);

	// Small-type writes through a ref param must store with the pointee's width
	// (`strb` for bool/uint8), not an 8-byte `str` that clobbers adjacent
	// memory. Writing `true` (1) with `str x0` would splat zeros/ones across
	// neighbouring stack slots.
	batch.test(
		"ref bool set true persists without corrupting neighbours",
		`
func turn_on = (ref bool flag) {
  flag = true
}

var bool on = false
turn_on(ref on)
var int result = 0
if on {
  result = 1
}
Console.write("\\{result}")
`,
		"ref_bool_write_true",
		"1",
	);

	batch.test(
		"ref uint8 read-modify-write persists",
		`
func grow = (ref uint8 n) {
  n = n + 5
}

var uint8 v = 3
grow(ref v)
Console.write("\\{v}")
`,
		"ref_uint8_rmw",
		"8",
	);

	batch.test(
		"+= on ref uint8 param persists",
		`
func add = (ref uint8 n) {
  n += 5
}

var uint8 v = 3
add(ref v)
Console.write("\\{v}")
`,
		"ref_uint8_compound",
		"8",
	);

	batch.test(
		"ref int16 write persists with correct width",
		`
func set = (ref int16 n) {
  n = 32000
}

func fetch = (ref int16 n, out int) {
  return n
}

var int16 v = 0
set(ref v)
Console.write("\\{fetch(ref v)}")
`,
		"ref_int16_write",
		"32000",
	);
});

describe("ref arg lvalue requirement", () => {
	// A `ref` argument must be a mutable lvalue — caller storage the callee
	// can borrow. Literals and computed expressions have no storage: both
	// backends used to materialize an address for them anyway (aarch64
	// emitted `adr x0, 5` — caught by the asm validator; C emitted
	// `&(a * 2L)` / `&5L`, an rvalue address clang rejects).
	test("literal ref arg is a compile error", () => {
		const parsed = parse_with_imports(`
func incr = (ref int v) {
	v = v + 1
}
incr(ref 5)
`);
		expect(
			parsed.errors.some((e) =>
				e.message.includes("Cannot pass a literal value to ref parameter 'v'"),
			),
		).toBe(true);
	});

	test("computed ref arg is a compile error", () => {
		const parsed = parse_with_imports(`
func incr = (ref int v) {
	v = v + 1
}
var a = 5
var b = 3
incr(ref a * b)
`);
		expect(
			parsed.errors.some((e) =>
				e.message.includes("Cannot pass a computed value to ref parameter 'v'"),
			),
		).toBe(true);
	});

	batch.test(
		"field-access ref arg still works",
		`
struct P {
	var int f
}

func incr = (ref int v) {
	v = v + 1
}

var P p = P(7)
incr(ref p.f)
Console.write("\\{p.f}")
`,
		"ref_field_lvalue",
		"8",
	);
});

describe("local_ref_var", () => {
	test("local ref var -- field access and assignment", async () => {
		const input = `
import System

struct Character {
    var int gold
    var int health = 100
    var int experience = 0
}

func setGold = (ref Character c, int val) {
    c.gold = val
}

func levelUp = (ref Character c, int xp) {
    c.experience = c.experience + xp
}

pub func main = () {
    var Character glorp = Character(30)

    var Character glorp_access1 = glorp
    glorp_access1.gold = 111
    Console.write("1:\\{glorp.gold == glorp_access1.gold}!. ")

    var ref Character glorp_access2 = glorp
    glorp_access2.gold = 222
    Console.write("2:\\{glorp.gold == glorp_access2.gold}!. ")

    var ref Character glorp_access3 = glorp
    glorp_access3.gold = 333
    Console.write("3:\\{glorp.gold == glorp_access3.gold}!. ")

    Console.write("XP before:\\{glorp.experience}, ")
    levelUp(ref glorp, 200)
    Console.write("after:\\{glorp.experience}.\\n")
}
`;
		const parsed = parse_program(input);
		expect(parsed.errors).toEqual([]);
		await build_and_check_output(
			input,
			"local_ref1",
			"1:false!. 2:true!. 3:true!. XP before:0, after:200.\n",
			true,
		);
	});

	test("local ref var -- reassignment updates pointer", async () => {
		const input = `
import System

struct Elephant {
    var char letter
    var bool visited = false
}

pub func main = () {
    var Elephant elephantA = Elephant('A')
    var Elephant elephantB = Elephant('B')

    var ref Elephant current = elephantA
    Console.write("\\{current.letter} ")
    current.visited = true

    current = elephantB
    Console.write("\\{current.letter} ")
    current.visited = true

    Console.write("A:\\{elephantA.visited} B:\\{elephantB.visited}\\n")
}
`;
		const parsed = parse_program(input);
		expect(parsed.errors).toEqual([]);
		await build_and_check_output(input, "local_ref2", "A B A:true B:true\n", true);
	});

	test("local ref var -- passed to function", async () => {
		const input = `
import System

struct Point {
    var int x = 0
    var int y = 0
}

func bump = (ref Point p) {
    p.x = p.x + 1
    p.y = p.y + 1
}

pub func main = () {
    var Point a = Point()
    var Point b = Point()
    a.x = 5
    b.x = 10
    var ref Point current = a
    bump(ref current)
    Console.write("a:\\{a.x},\\{a.y} ")

    current = b
    bump(ref current)
    Console.write("b:\\{b.x},\\{b.y}\\n")
}
`;
		const parsed = parse_program(input);
		expect(parsed.errors).toEqual([]);
		await build_and_check_output(input, "local_ref3", "a:6,1 b:11,1\n", true);
	});
});

describe("ref_arg_eval", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));
	const opts = { arch: "aarch64", audit: false } as const;

	function run(source: string, name: string, expected: string) {
		return async () => {
			const parsed = parse(source, system, undefined, { arch: "aarch64", allow_internal: true });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			await check_output(name, result, expected, opts);
		};
	}

	describe("ref args survive sibling argument evaluation", () => {
		test(
			"Regex.find with a composed-const pattern and a ref struct arg",
			run(
				`
import System

pub const PART_A = "^("
pub const PART_B = "[a-z]+"
pub const COMPOSED = PART_A + PART_B + ")$"

pub func main = () {
	var RegexMatch m = RegexMatch()
	Regex.find(COMPOSED, "hello", ref m)
	Console.write("\\{m.found} [\\{m.text}]\\n")
}
`,
				"ref_arg_composed_const",
				"true [hello]\n",
			),
		);

		test(
			"ref arg address survives a calling scalar sibling",
			run(
				`
import System

struct Box {
	var value = 0
}

func fill = (ref Box b, int v) {
	b.value = v
}

func next = (int base, out int) {
	return base + 1
}

pub func main = () {
	var Box box = Box()
	fill(ref box, next(41))
	Console.write("\\{box.value}\\n")
}
`,
				"ref_arg_calling_sibling",
				"42\n",
			),
		);
	});
});

describe("ref_arg_marshal_c", () => {
	/**
	 * Scalar `ref` arguments through the C backend's METHOD-call path lost their
	 * address-of: build_access_node's argument loop only emitted `&` inside the
	 * struct/trait branch, so a `ref int` param (lowered to `long *r`) received
	 * the raw value — clang rejected with -Wint-conversion. Free-function calls
	 * (build_function_call_node) always staged `&` correctly; the aarch64 backend
	 * stages `&slot` through its arg loop's ref branch.
	 *
	 * The interpolation shape additionally exercises the checker's hoisted
	 * `_param_N` temp (`int_to_string(Counter_take(c, &box))`).
	 */

	const SRC = `
import System

mv struct Counter {
	var int n
	func take = (ref self, ref int r, out int) {
		r = r + 1
		return self.n
	}
}

pub func main = () {
	var Counter c = Counter(0)
	var int box = 41
	c.take(ref box)
	Console.write("\\{box} ")
	var int box2 = 9
	Console.write("\\{c.take(ref box2)}\\{box2}\\n")
}
`;

	test("scalar ref method args marshal with & on C (statement + hoisted)", async () => {
		await build_and_check_output(SRC, "ref_arg_marshal_c", "42 010", true);
	});
});

describe("ref_scalar_inferred_copy", () => {
	// An inferred binding of a `ref` scalar parameter (`var i = pos` over
	// `ref int pos`) copies the value, like the annotated `var int i = pos`.
	// The inferred type used to keep the `ref`, so the binding aliased the
	// parameter — and on aarch64 held the pointer itself as its value.

	test("an inferred copy of a ref int/float/bool is a value copy", async () => {
		await build_and_check_output(
			`import System

func skip_spaces = (string s, ref int pos) {
	var i = pos
	while i >= 0 && i < s.length {
		const code = s.at(i) as int
		if code != 32 {
			break
		}
		i += 1
	}
	pos = i
}

func bump = (ref int n, out int) {
	var c = n
	c += 1
	return c * 10 + n
}

func half = (ref float f) {
	var g = f
	g = g / 2.0
	f = g
}

func flip = (ref bool b) {
	var c = b
	b = !c
}

pub func main = () {
	const s = "   x"
	var p = 0
	skip_spaces(s, ref p)
	var n = 4
	const r = bump(ref n)
	var f = 3.0
	half(ref f)
	var b = false
	flip(ref b)
	Console.write_line("\\{p} \\{r} \\{n} \\{f} \\{b}")
}
`,
			"ref_scalar_inferred_copy",
			"3 54 4 1.5 true\n",
			true,
			{ js: true, audit: true },
		);
	});

	// The same holds for a value struct (`var c = p` over `ref P p`); an owning
	// struct's copy from a `ref` source must be spelled, like any bare copy.
	test("an inferred copy of a ref struct is a value copy", async () => {
		await build_and_check_output(
			`import System

struct P {
	var int x
}

func bump = (ref P p, out int) {
	var c = p
	c.x += 1
	return c.x * 100 + p.x
}

pub func main = () {
	var p = P(5)
	Console.write_line(bump(ref p).to_string())
}
`,
			"ref_struct_inferred_copy",
			"605\n",
			true,
			{ js: true, audit: true },
		);
	});

	test("copying an owning struct out of a ref param must be spelled", () => {
		const parsed = parse_with_imports(`mv struct Named {
	mv string name
}
func f = (ref Named n) {
	var a = n
	var Named b = n
	var c = Named("x")
	c = n
	var d = n.copy()
}`);
		const msg = "cannot copy 'Named' by value — it owns heap resources; use .copy() or mv";
		expect(parsed.errors.map((e) => e.message)).toEqual([msg, msg, msg]);
	});
});
