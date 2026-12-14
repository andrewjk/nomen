// Small programs checked through the NIR emission path.

import { describe, expect, test } from "vite-plus/test";

import { lower_function } from "../../src/nir/from_ast.ts";
import parse_with_imports from "../parse_with_imports.ts";
import { expect_byte_identical } from "./_helpers.ts";

describe("declare_assign_eval", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("declare/assign/eval statements emit through the NIR seam byte-identically", () => {
		// Tranche 4: the remaining statement kinds' value positions. Declares of
		// every initializer shape (literal, op, cast, grouped, call, view-free
		// struct ctor, heap array literal with RUNTIME elements riding the NIR
		// element facts), assignments (plain, compound scalar/field/float, string
		// re-concat, indexed store), and bare-expression statements (free call,
		// method call, nursery-free). Parsed raw so the struct can live at module
		// scope (a nested struct declaration would force the AST fallback).
		expect_byte_identical(
			`
import System

mv struct Counter {
    var int count
    mv string label
}

func bump = (int by, out int) {
    return by + 1
}

pub func main = () {
    var int base = 10
    var int scaled = base * 3
    var int grp = (base + 2)
    var uint64 wide = base as uint64
    var float ratio = 0.5
    var string greeting = "hi " + "there"
    var Counter c = Counter(0, "none")
    var int[3] nums = [7, 8, 5]
    c.count = base
    c.count += 4
    c.label = "set"
    base = bump(base)
    base += 2
    ratio += 0.25
    greeting = greeting + "!"
    nums.set(0, 9)
    nums.set(1, base)
    bump(base)
    Console.write("\\{base} \\{ratio} \\{greeting} \\{c.count} \\{c.label} \\{nums.at(0)} \\{nums.at(1)}")
}
`,
			true,
		);
	});
});

describe("declare_assign_eval_binaries", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("NIR-native declare/assign/eval binaries run correctly", async () => {
		// Behavioral belt-and-braces for the tranche-4 paths. base: 10 → bump →
		// 11 → +=2 → 13; scaled=30, grp=12, wide=10 at declaration time;
		// ratio 0.5+0.25 → "0.75"; greeting "hi there" + "!";
		// c.count 10+4=14; nums[0]=9. (Console.write adds no newline.)
		const { default: build_and_check_output } = await import("../build_and_check_output");
		await build_and_check_output(
			`
import System

mv struct Counter {
    var int count
    mv string label
}

func bump = (int by, out int) {
    return by + 1
}

pub func main = () {
    var int base = 10
    var int scaled = base * 3
    var int grp = (base + 2)
    var uint64 wide = base as uint64
    var float ratio = 0.5
    var string greeting = "hi " + "there"
    var Counter c = Counter(0, "none")
    var int[3] nums = [7, 8, 5]
    c.count = base
    c.count += 4
    c.label = "set"
    base = bump(base)
    base += 2
    ratio += 0.25
    greeting = greeting + "!"
    nums.set(0, 9)
    nums.set(1, base)
    bump(base)
    Console.write("\\{base} \\{ratio} \\{greeting} \\{c.count} \\{c.label} \\{nums.at(0)} \\{nums.at(1)}")
}
`,
			"emit_nir_decl_assign_eval",
			"13 0.75 hi there! 14 set 9 13",
			true,
		);
	});
});

describe("for_match_binaries", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("NIR-native for/match binaries run correctly", async () => {
		// Behavioral belt-and-braces for the tranche-2 paths: array-iteration for
		// (with nested if), for-ref writeback, and enum-with-data match arms with
		// payload bindings. nums=[3,1,2] → sum of >1 elements = 3+2 = 5; ref loop
		// decrements each element once → sum = 2+0+1 = 3; area(circle 2) = 6,
		// area(unit) = 1. (Console.write adds no newline → "536 1".)
		const { default: build_and_check_output } = await import("../build_and_check_output");
		await build_and_check_output(
			`
import System

enum MyShape {
    case circle(int radius)
    case unit
}

func area_of = (MyShape s, out int) {
    var int area = 0
    match s {
        case .circle(r) -> area = 3 * r
        case .unit -> area = 1
    	case _ -> area = 0
    }
    return area
}

pub func main = () {
    var int[] nums = [3, 1, 2]
    var int sum = 0
    for n of nums {
        if n > 1 {
            sum = sum + n
        }
    }
    Console.write("\\{sum}")
    for ref n of nums {
        n = n - 1
    }
    var int total = 0
    for n of nums {
        total = total + n
    }
    Console.write("\\{total}")
    var MyShape s = MyShape.circle(2)
    var int area = 0
    match s {
        case .circle(r) -> area = 3 * r
        case .unit -> area = 1
    	case _ -> area = 0
    }
    Console.write("\\{area} \\{area_of(MyShape.unit)}")
}
`,
			"emit_nir_for_match",
			"536 1",
			true,
		);
	});
});

describe("func_typed_declarations", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("function-typed declarations (`var func`) stay NIR-eligible byte-identically", () => {
		// A declared function variable's value IS a FunctionNode — it lowers to a
		// nameless leaf, and the seam routes build_node to it (which builds the
		// function and emits its label exactly as the AST walk did).
		const source = `
pub func main = () {
    var func (int) handler {
        Console.write_line("handled")
    }
    handler(1)
}
`;
		const parsed = parse_with_imports(source);
		expect(parsed.errors).toEqual([]);
		const walk = (n: any): any[] => {
			if (!n || typeof n !== "object") return [];
			if (Array.isArray(n)) return n.flatMap(walk);
			const found = n.node_type === "func" ? [n] : [];
			return found.concat(
				Object.keys(n).flatMap((k) => (k === "parent" || k === "scope" ? [] : walk(n[k]))),
			);
		};
		const fn = walk(parsed.root).find(
			(f) => f.name === "main" && f.statements.some((s: any) => s.node_type === "declare"),
		);
		expect(fn).toBeTruthy();
		const nir = lower_function(fn);
		expect([...nir.unknown_kinds]).toEqual([]);
		const decl = nir.body.find((s) => s.kind === "declare");
		expect(
			decl &&
				decl.kind === "declare" &&
				decl.decl.init?.kind === "leaf" &&
				decl.decl.init.node.node_type === "func",
		).toBe(true);
		expect_byte_identical(source);
	});
});

describe("match_enum_payload", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("enum-with-data match with payload bindings emits NIR-natively", () => {
		// Module-level enum + match-with-payloads: parsed raw (parse_with_imports
		// wraps the source inside main, where enums can't be declared).
		expect_byte_identical(
			`
import System

enum MyShape {
    case circle(int radius)
    case unit
}

func area_of = (MyShape s, out int) {
    var int area = 0
    match s {
        case .circle(r) -> area = 3 * r
        case .unit -> area = 1
    	case _ -> area = 0
    }
    return area
}

pub func main = () {
    Console.write("\\{area_of(MyShape.circle(2))} \\{area_of(MyShape.unit)}")
}
`,
			true,
		);
	});
});

describe("nested_struct_opaque", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("nested struct statements lower to opaque and stay NIR-eligible", () => {
		const source = `
func nested_type = (out int) {
    struct P {
        var int x
    }
    var int v = 3
    if v > 0 {
        return v
    }
    return 0
}
Console.write("\\{nested_type()}")
`;
		// White-box: the nested struct declaration lowers to `opaque` WITHOUT
		// recording (type declarations are skipped by the block loop — their IR
		// entries are never dispatched), so the function stays NIR-eligible.
		const parsed = parse_with_imports(source);
		const walk = (n: any): any[] => {
			if (!n || typeof n !== "object") return [];
			if (Array.isArray(n)) return n.flatMap(walk);
			const found = n.node_type === "func" ? [n] : [];
			return found.concat(
				Object.keys(n).flatMap((k) => (k === "parent" || k === "scope" ? [] : walk(n[k]))),
			);
		};
		const fn = walk(parsed.root).find((f) => f.name === "nested_type");
		expect(fn).toBeTruthy();
		const nir = lower_function(fn);
		expect([...nir.unknown_kinds]).toEqual([]);
		expect(nir.body.some((s) => s.kind === "opaque")).toBe(true);
		expect_byte_identical(source);
	});
});

describe("promotion_binaries", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("NIR-built binaries still run correctly", async () => {
		// Behavioral belt-and-braces: the default (NIR-on) build must produce a
		// binary whose output matches — loop promotion rides the shared helper,
		// break/continue interaction included. sum_odd_to(5) = 1+3+5 = 9;
		// sum_odd_to(20) stops at the break after i=9 → 1+3+5+7 = 16.
		const { default: build_and_check_output } = await import("../build_and_check_output");
		await build_and_check_output(
			`
func sum_odd_to = (int n, out int) {
    var int total = 0
    var int i = 0
    while i < n {
        i = i + 1
        if i % 2 == 0 {
            continue
        }
        if i > 7 {
            break
        }
        total = total + i
    }
    return total
}
Console.write("\\{sum_odd_to(5)} \\{sum_odd_to(20)}")
`,
			"emit_nir_promotion",
			"9 16",
		);
	});
});

describe("return_heavy_binaries", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("NIR-native return-heavy binaries run correctly", async () => {
		// Behavioral belt-and-braces for the return/expression tranche: returns of
		// leaf/binary/call/grouped shapes across if/while/for arms, plus float (d0,
		// %f-formatted) and string (borrow-normalized) returns — all through the
		// NIR expression seam. first_hit(10)=5 (5²>20), scan_up(2)=0, scan_up(9)=40;
		// shape_test row = 0 9 14 -9; scale row = 5.0 0.75; greet = "hi world" bob.
		const { default: build_and_check_output } = await import("../build_and_check_output");
		await build_and_check_output(
			`
func helper = (int v, out int) {
    return v * 2
}
func first_hit = (int limit, out int) {
    var int i = 0
    while i < limit {
        if i * i > 20 {
            return i
        }
        i = i + 1
    }
    return 0
}
func scan_up = (int n, out int) {
    for i of 0 .. n {
        if i > 3 {
            return i * 10
        }
    }
    return 0
}
func shape_test = (int n, out int) {
    if n == 0 {
        return 0
    }
    if n == 1 {
        return (n + 2) * 3
    }
    if n == 3 {
        return helper(n) + helper(n + 1)
    }
    return 0 - n
}
func half_of = (float v, out float) {
    return v / 2.0
}
func scale = (float x, out float) {
    if x > 1.0 {
        return x * 2.5
    }
    return half_of(x) + 0.5
}
func greet = (string who, out string) {
    if who == "world" {
        return "hi " + who
    }
    return who
}
Console.write("\\{first_hit(10)} \\{scan_up(2)} \\{scan_up(9)}")
Console.write(" \\{shape_test(0)} \\{shape_test(1)} \\{shape_test(3)} \\{shape_test(9)}")
Console.write(" \\{scale(2.0)} \\{scale(0.5)}")
Console.write(" \\{greet("world")} \\{greet("bob")}")
`,
			"emit_nir_returns",
			"5 0 40 0 9 14 -9 5.0 0.75 hi world bob",
		);
	});
});

describe("return_match", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("return match emits NIR-natively through the join-slot path", () => {
		const source = `
func pick = (int x, out int) {
    return match x {
        case 1 -> 10
    	case _ -> 20
    }
}
Console.write("\\{pick(1)} \\{pick(2)}")
`;
		// White-box: a match in return-value position lowers to a `flow` expr
		// (was: `other` → whole-function fallback). The NIR return arm descends
		// the expression seam, whose flow arm routes the ORIGINAL match node
		// through build_node to the same join-slot builders — byte-identical.
		const parsed = parse_with_imports(source);
		const walk = (n: any): any[] => {
			if (!n || typeof n !== "object") return [];
			if (Array.isArray(n)) return n.flatMap(walk);
			const found = n.node_type === "func" ? [n] : [];
			return found.concat(
				Object.keys(n).flatMap((k) => (k === "parent" || k === "scope" ? [] : walk(n[k]))),
			);
		};
		const fn = walk(parsed.root).find((f) => f.name === "pick");
		expect(fn).toBeTruthy();
		const nir = lower_function(fn);
		expect([...nir.unknown_kinds]).toEqual([]);
		const ret = nir.body.find((s) => s.kind === "return");
		expect(ret && ret.kind === "return" && ret.value?.kind === "flow").toBe(true);
		expect_byte_identical(source);
	});
});

describe("swap_address_binaries", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("NIR-native swap and address-RHS binaries run correctly", async () => {
		// Behavioral belt-and-braces for the tranche-5 paths: p = mk(3) → (3,4)
		// → 7; a = b swap Box(7) → a=2, b=7 → 27; h1.content = h2.content swap
		// Box(99) → h1=2, h2=99 → 299; var Pt c = mv w.pt swap Pt(5,5) → c.x=4,
		// w.pt.x=5 → 45.
		const { default: build_and_check_output } = await import("../build_and_check_output");
		await build_and_check_output(
			`
struct Pt {
  var int x
  var int y
}
struct Wrap {
  var Pt pt
}
mv struct Box {
  var int value
}
mv struct Holder {
  mv Box content
}
func mk = (int a, out Pt) {
  return Pt(a, a + 1)
}
func run_addr = (out int) {
  var Pt p = Pt(0, 0)
  p = mk(3)
  return p.x + p.y
}
func run_swap_var = (out int) {
  var Box a = Box(1)
  var Box b = Box(2)
  a = b swap Box(7)
  return a.value * 10 + b.value
}
func run_swap_field = (out int) {
  var Holder h1 = Holder(mv Box(1))
  var Holder h2 = Holder(mv Box(2))
  h1.content = h2.content swap Box(99)
  return h1.content.value * 100 + h2.content.value
}
func run_decl = (out int) {
  var Wrap w = Wrap(Pt(4, 4))
  var Pt c = mv w.pt swap Pt(5, 5)
  return c.x * 10 + w.pt.x
}
Console.write("\\{run_addr()} \\{run_swap_var()} \\{run_swap_field()} \\{run_decl()}")
`,
			"emit_nir_swap_addr",
			"7 27 299 45",
		);
	});
});

describe("thread_start_value_position", () => {
	// Split out of test/emit_nir.test.ts (one test per file): the shared
	// byte-identity harness lives in ./_helpers.ts.
	test("value-position Thread().start() lowers to the method_call expr and stays NIR-eligible", () => {
		const source = `
func work = (uint64 arg) {
    Console.write_line("worked")
}
pub func main = () {
    var t = Thread(work(3)).start()
    t.wait()
}
`;
		const parsed = parse_with_imports(source);
		const walk = (n: any): any[] => {
			if (!n || typeof n !== "object") return [];
			if (Array.isArray(n)) return n.flatMap(walk);
			const found = n.node_type === "func" ? [n] : [];
			return found.concat(
				Object.keys(n).flatMap((k) => (k === "parent" || k === "scope" ? [] : walk(n[k]))),
			);
		};
		// NOTE: parse_with_imports wraps the source with a synthetic main stub —
		// pick the USER main (the one holding the declare).
		const fn = walk(parsed.root).find(
			(f) => f.name === "main" && f.statements.some((s: any) => s.node_type === "declare"),
		);
		expect(fn).toBeTruthy();
		const nir = lower_function(fn);
		expect([...nir.unknown_kinds]).toEqual([]);
		const decl = nir.body.find((s) => s.kind === "declare");
		// The Thread-form spawn lowers as the standard method_call expr (the
		// spawn trampoline is emitted from the access annotations at build time).
		expect(decl && decl.kind === "declare" && decl.decl.init?.kind === "method_call").toBe(true);
		expect_byte_identical(source);
	});
});
