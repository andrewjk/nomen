import { afterEach, expect, test } from "vite-plus/test";

import build from "../src/build";
import { accumulator_tre, set_accumulator_tre_enabled } from "../src/build_aarch64/accumulator_tre";
import type BaseNode from "../src/nodes/BaseNode";
import type FunctionNode from "../src/nodes/FunctionNode";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// Accumulator tail-recursion elimination (build_aarch64/accumulator_tre.ts):
// `return L op f(args)` folds L into an accumulator and loops with the
// call's arguments, so a self-recursive sum makes one call per return.

afterEach(() => set_accumulator_tre_enabled(true));

function parse(source: string) {
	const parsed = parse_raw(`import System\n${source}\npub func main = () {}\n`, {
		arch: "aarch64",
	});
	expect(parsed.errors).toEqual([]);
	return parsed;
}

function func(source: string, name: string): FunctionNode {
	const parsed = parse(source);
	const f = parsed.root.statements.find(
		(s: BaseNode) => s.node_type === "func" && (s as FunctionNode).name === name,
	);
	expect(f).toBeDefined();
	return f as FunctionNode;
}

/** The function's text in the aarch64 build. */
function asm(source: string, name: string): string {
	const result = build(parse(source).root, { arch: "aarch64" });
	expect(result.errors ?? []).toEqual([]);
	const code = result.code;
	const start = code.indexOf(`\n${name}:\n`);
	expect(start).toBeGreaterThanOrEqual(0);
	const end = code.indexOf(".p2align", start);
	return code.slice(start, end < 0 ? undefined : end);
}

function calls(text: string, name: string): number {
	return text.split("\n").filter((l) => new RegExp(`^\\s*bl? ${name}$`).test(l)).length;
}

const FIB = `
func fib = (int n, out int) {
	if n < 2 {
		return n
	}
	return fib(n - 1) + fib(n - 2)
}
`;

test("accumulator tre -- fib keeps one call and loops", () => {
	const on = asm(FIB, "fib");
	expect(calls(on, "fib")).toBe(1);
	// The call sits in a loop: a branch after it jumps back to a label
	// defined before it (the back-edge, or the duplicated header's test).
	const lines = on.split("\n").map((l) => l.trim());
	const call = lines.indexOf("bl fib");
	const before = new Set(
		lines
			.slice(0, call)
			.filter((l) => l.endsWith(":"))
			.map((l) => l.slice(0, -1)),
	);
	const back = lines
		.slice(call + 1)
		.some((l) => /^(b|b\.\w+|cbz|cbnz) /.test(l) && before.has(l.split(/[ ,]+/).pop()!));
	expect(back).toBe(true);
	set_accumulator_tre_enabled(false);
	expect(calls(asm(FIB, "fib"), "fib")).toBe(2);
});

test("accumulator tre -- a linear sum becomes a call-free loop", () => {
	const src = `
func sum_to = (int n, out int) {
	if n == 0 {
		return 0
	}
	return n + sum_to(n - 1)
}
`;
	expect(calls(asm(src, "sum_to"), "sum_to")).toBe(0);
});

test("accumulator tre -- the rewrite leaves the shared AST alone", () => {
	const f = func(FIB, "fib");
	const before = JSON.stringify({ params: f.params, statements: f.statements });
	const out = accumulator_tre(f);
	expect(out).not.toBeNull();
	expect(out).not.toBe(f);
	expect(out!.params[0].name).toBe("_tre_p0");
	expect(out!.statements.map((s) => s.node_type)).toEqual(["declare", "declare", "while"]);
	expect(JSON.stringify({ params: f.params, statements: f.statements })).toBe(before);
});

test("accumulator tre -- refused shapes", () => {
	const refused: [string, string][] = [
		// a float accumulator (not associative)
		[
			`func g = (float x, int n, out float) {
	if n == 0 { return 0.0 }
	return x + g(x, n - 1)
}`,
			"g",
		],
		// string concatenation
		[
			`func g = (int n, out string) {
	if n == 0 { return "" }
	return "a" + g(n - 1)
}`,
			"g",
		],
		// subtraction is not associative
		[
			`func g = (int n, out int) {
	if n < 2 { return n }
	return g(n - 1) - g(n - 2)
}`,
			"g",
		],
		// the call on the left with an operand that could panic
		[
			`func g = (int n, int d, out int) {
	if n == 0 { return 0 }
	return g(n - 1, d) + n / 3
}`,
			"g",
		],
		// a method call (side effects through a receiver) in the body
		[
			`func g = (int n, out int) {
	Console.write("x")
	if n == 0 { return 0 }
	return n + g(n - 1)
}`,
			"g",
		],
		// a loop in the body (a continue would bind to it)
		[
			`func g = (int n, out int) {
	if n == 0 { return 0 }
	var i = 0
	while i < 2 {
		i += 1
	}
	return n + g(n - 1)
}`,
			"g",
		],
		// a ref parameter
		[
			`func g = (ref int k, int n, out int) {
	if n == 0 { return 0 }
	return n + g(ref k, n - 1)
}`,
			"g",
		],
		// a struct-typed operand (operator overloads, ownership)
		[
			`struct V {
	var int x

	func #op_add = (self, V other, out V) {
		return V(self.x + other.x)
	}
}
func g = (int n, out V) {
	if n == 0 { return V(0) }
	return V(n) + g(n - 1)
}`,
			"g",
		],
		// a tail argument computed by a call (its hoisted temp cannot sink)
		[
			`func h = (int n, out int) {
	return n - 1
}
func g = (int n, out int) {
	if n <= 0 { return 0 }
	return n + g(h(n))
}`,
			"g",
		],
		// no base case: the recursion overflows its stack, a loop would spin
		[
			`func g = (int n, out int) {
	return g(n + 1) + 1
}`,
			"g",
		],
		// a plain tail call only: nothing to accumulate (asm_tail_calls' job)
		[
			`func g = (int n, out int) {
	if n == 0 { return 0 }
	return g(n - 1)
}`,
			"g",
		],
		// the commuted operand reads a global the recursion writes: it must be
		// read after the call returns, not before the loop runs the call's work
		[
			`var counter = 0
func g = (int n, out int) {
	counter = counter + 1
	if n == 0 { return 0 }
	return g(n - 1) + counter
}`,
			"g",
		],
		// the tail call's argument reads a global the left call writes
		[
			`var bump = 0
func g = (int n, out int) {
	bump = bump + 1
	if n <= 0 { return 1 }
	return g(n - 1) + g(n - 2 - bump)
}`,
			"g",
		],
	];
	for (const [src, name] of refused) {
		expect(accumulator_tre(func(src, name)), src).toBeNull();
	}
});

test("accumulator tre -- globals keep the recursion's results", async () => {
	await build_and_check_output(
		`
import System

var counter = 0
func f = (int n, out int) {
	counter = counter + 1
	if n == 0 {
		return 0
	}
	return f(n - 1) + counter
}
var bump = 0
func h = (int n, out int) {
	bump = bump + 1
	if n <= 0 {
		return 1
	}
	return h(n - 1) + h(n - 2 - bump)
}
pub func main = () {
	Console.write_line("\\{f(3)} \\{h(12)} \\{bump}")
}
`,
		"accumulator_tre_globals",
		"12 38 75\n",
		true,
	);
});

test("accumulator tre -- kill switch", () => {
	set_accumulator_tre_enabled(false);
	expect(accumulator_tre(func(FIB, "fib"))).toBeNull();
});

test("accumulator tre -- results and call order match the recursion", async () => {
	const built = await build_and_check_output(
		`
func fib = (int n, out int) {
	if n < 2 {
		return n
	}
	return fib(n - 1) + fib(n - 2)
}

func trib = (int n, out int) {
	if n < 3 {
		return 1
	}
	return trib(n - 1) + trib(n - 2) + trib(n - 3)
}

func sum_to = (int n, out int) {
	if n == 0 {
		return 0
	}
	return n + sum_to(n - 1)
}

func count_down = (int n, out int) {
	if n <= 0 {
		return 0
	}
	return count_down(n - 1) + 1
}

// wraps past 2^63
func fact = (int n, out int) {
	if n <= 1 {
		return 1
	}
	return n * fact(n - 1)
}

func note = (int n, out int) {
	Console.write("\\{n} ")
	return n
}

// every call prints on entry: the order must be the recursion's
func trace = (int n, out int) {
	const t = note(n)
	if t < 2 {
		return t
	}
	return trace(n - 1) + trace(n - 2)
}

func left_note = (int n, out int) {
	if n <= 0 {
		return 0
	}
	return note(n) + left_note(n - 1)
}

// arguments read each other's parameters
func pairs = (int a, int b, int n, out int) {
	if n == 0 {
		return a
	}
	return a + pairs(b, a + b, n - 1)
}

// a non-associative return, a plain tail call and an accumulating return
func mixed = (int n, out int) {
	if n < 2 {
		return n
	}
	if n % 3 == 0 {
		return mixed(n - 1) - mixed(n - 2)
	}
	if n % 5 == 0 {
		return mixed(n - 3)
	}
	return mixed(n - 1) + mixed(n - 2)
}

func xors = (int n, out int) {
	if n == 0 {
		return 7
	}
	return (n * 31) ^ xors(n - 1)
}

func usum = (uint n, out uint) {
	if n == 0 {
		return 0
	}
	return n + usum(n - 1)
}

func flag_sum = (int n, bool odd, out int) {
	if n == 0 {
		return 0
	}
	if odd {
		return n + flag_sum(n - 1, false)
	}
	return flag_sum(n - 1, true)
}

func fsum = (float x, int n, out float) {
	if n == 0 {
		return 0.0
	}
	return x + fsum(x, n - 1)
}

Console.write_line("fib \\{fib(25)}")
Console.write_line("trib \\{trib(20)}")
Console.write_line("sum \\{sum_to(1000)}")
Console.write_line("count \\{count_down(500)}")
Console.write_line("fact \\{fact(25)}")
const tr = trace(5)
Console.write_line("trace \\{tr}")
const ln = left_note(4)
Console.write_line("left \\{ln}")
Console.write_line("pairs \\{pairs(0, 1, 30)}")
Console.write_line("mixed \\{mixed(20)}")
Console.write_line("xors \\{xors(100)}")
Console.write_line("usum \\{usum(100)}")
Console.write_line("flag \\{flag_sum(10, true)}")
Console.write_line("fsum \\{fsum(0.5, 10)}")
`,
		"accumulator_tre",
		`fib 75025
trib 85525
sum 500500
count 500
fact 7034535277573963776
5 4 3 2 1 0 1 2 1 0 3 2 1 0 1 trace 5
4 3 2 1 left 10
pairs 2178308
mixed 1
xors 903
usum 5050
flag 30
fsum 5.0
`,
	);
	// The nested functions were rewritten too: one call left in fib.
	const code = built.aarch64.code;
	const label = /\n(\w*fib\w*):\n/.exec(code)![1];
	const start = code.indexOf(`\n${label}:\n`);
	const text = code.slice(start, code.indexOf(".p2align", start));
	expect(calls(text, label)).toBe(1);
});
