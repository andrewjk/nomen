import { expect, test } from "vite-plus/test";

import build from "../src/build";
import {
	drop_dead_frames_lines,
	set_dead_frame_drop_enabled,
} from "../src/build_aarch64/asm_dead_frame";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// A calling function whose local area nothing addresses any more drops the
// `sub sp, sp, #N` and every epilogue's `add sp, sp, #N`; the frame record,
// the callee-saved pushes and `mov x29, sp` stay.

function run(lines: string[]): string[] {
	const out = drop_dead_frames_lines(lines);
	expect(validate_asm(out.join("\n"))).toEqual([]);
	return out.filter((l) => l.trim() !== "");
}

function fn(body: string[], size = 48): string[] {
	return [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"mov x19, x0",
		`sub sp, sp, #${size}`,
		"mov x29, sp",
		...body,
		`add sp, sp, #${size}`,
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
}

test("an unaddressed local area drops, the saves stay", () => {
	expect(run(fn(["ldr x0, [x19, #8]", "bl g", "add x0, x0, x19"]))).toEqual([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"mov x19, x0",
		"mov x29, sp",
		"ldr x0, [x19, #8]",
		"bl g",
		"add x0, x0, x19",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
});

test("pushes, pops and an outgoing-argument release are frame-independent", () => {
	const out = run(
		fn([
			"str x0, [sp, #-16]!",
			"bl g",
			"add sp, sp, #16",
			"stp x1, x2, [sp, #-16]!",
			"ldp x1, x2, [sp], #16",
		]),
	);
	expect(out).not.toContain("sub sp, sp, #48");
	expect(out).not.toContain("add sp, sp, #48");
	expect(out).toContain("add sp, sp, #16");
});

test("every epilogue drops its area release, a tail-call exit included", () => {
	const out = run([
		"g:",
		"ret",
		".p2align 2",
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"stp x20, x19, [sp, #-32]!",
		"sub sp, sp, #32",
		"mov x29, sp",
		"cbz x0, L1",
		"bl g",
		"add sp, sp, #32",
		"ldp x20, x19, [sp], #32",
		"ldp x29, x30, [sp], #16",
		"ret",
		"L1:",
		"add sp, sp, #32",
		"ldp x20, x19, [sp], #32",
		"ldp x29, x30, [sp], #16",
		"b g",
	]);
	expect(out.filter((l) => /sp, sp, #32/.test(l))).toEqual([]);
});

test("any frame-relative access keeps the area", () => {
	for (const body of [
		["str x0, [x29, #8]", "bl g"],
		["add x0, x29, #16", "bl g"],
		["ldr x0, [sp]", "bl g"],
		["str x0, [sp, #8]", "bl g"],
		["mov x0, sp", "bl g"],
		["add x0, sp, #16", "bl g"],
		["ldr w0, [fp, #4]", "bl g"],
	]) {
		const lines = fn(body);
		expect(drop_dead_frames_lines(lines)).toBe(lines);
	}
});

test("a mismatched release, a stray return or a second area keeps the frame", () => {
	const mismatched = fn(["bl g"]).map((l) => (l === "add sp, sp, #48" ? "add sp, sp, #32" : l));
	expect(drop_dead_frames_lines(mismatched)).toBe(mismatched);
	const stray = fn(["cbz x0, L1", "bl g", "L1:", "ret"]);
	expect(drop_dead_frames_lines(stray)).toBe(stray);
	const twice = fn(["bl g"]);
	twice.splice(4, 0, "sub sp, sp, #16");
	expect(drop_dead_frames_lines(twice)).toBe(twice);
	const odd = fn(["bl g"], 24);
	expect(drop_dead_frames_lines(odd)).toBe(odd);
});

test("an alignment inside the body does not end the function", () => {
	// A literal jumped over mid-body: the epilogue past the `.p2align` is the
	// same function's, so its release drops with the `sub` (or neither does).
	const out = run([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"sub sp, sp, #16",
		"mov x29, sp",
		"adr x0, Lfmt",
		"bl _printf",
		"b Lend",
		'Lfmt: .asciz "%s"',
		".p2align 2",
		"Lend:",
		"add sp, sp, #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	expect(out.filter((l) => /sp, sp, #16/.test(l))).toEqual([]);
	// A frameless function after this one ends it at its alignment.
	const two = run([...fn(["bl g"]), ".p2align 2", "h:", "ldr x0, [x0]", "ret"]);
	expect(two).not.toContain("sub sp, sp, #48");
	expect(two).toContain("h:");
});

test("a rotated loop past a mid-body alignment is the same function", () => {
	// `b Lcheck_f` jumps over the `.p2align` to the loop's test, not to the
	// label right after it: the second epilogue is still this function's.
	const out = run([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"sub sp, sp, #16",
		"mov x29, sp",
		"bl g",
		"cbnz x1, Lgo_f",
		"add sp, sp, #16",
		"ldp x29, x30, [sp], #16",
		"ret",
		"Lgo_f:",
		"b Lcheck_f",
		".p2align 4",
		"Lbody_f:",
		"bl g",
		"Lcheck_f:",
		"cmp x0, #0",
		"b.ne Lbody_f",
		"add sp, sp, #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	expect(out.filter((l) => /sp, sp, #16/.test(l))).toEqual([]);
});

test("the kill switch leaves the frame", () => {
	const lines = fn(["bl g"]);
	set_dead_frame_drop_enabled(false);
	try {
		expect(drop_dead_frames_lines(lines)).toBe(lines);
	} finally {
		set_dead_frame_drop_enabled(true);
	}
});

test("a recursive tree walk keeps no local area (aarch64)", () => {
	const parsed = parse_raw(
		`
import System

mv struct Node {
	mv Box<Node>? left = null
	mv Box<Node>? right = null
}

func count = (ref Box<Node>? node, out int) {
	if node == null {
		return 0
	}
	var sum = 1
	if node.left != null {
		sum = sum + count(ref node.left)
	}
	if node.right != null {
		sum = sum + count(ref node.right)
	}
	return sum
}

pub func main = () {
	var n = Node()
	n.left = Box<Node>(Node())
	var root = Box<Node>(mv n)
	Console.write("\\{count(ref root)}")
}
`,
		{ arch: "aarch64" },
	);
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64", optimize: true }).code;
	const start = code.indexOf("\ncount:\n");
	const body = code.slice(start, code.indexOf(".p2align", start));
	expect(body).toContain("bl count");
	expect(body).not.toMatch(/sub sp, sp, #/);
	expect(body).not.toMatch(/add sp, sp, #/);
});

// Calls in every shape the pass must leave sound: recursion with values
// held across calls, more than eight arguments (outgoing stack arguments
// pushed and released around the call), a struct returned through x8, a
// string built in a callee, and early returns from several exits.
test("calling functions without a local area run correctly", async () => {
	await build_and_check_output(
		`
struct Pair {
	var int a
	var int b
}

func nine = (int a, int b, int c, int d, int e, int f, int g, int h, int i, out int) {
	return a + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8 + i * 9
}

func fib = (int n, out int) {
	if n < 2 {
		return n
	}
	return fib(n - 1) + fib(n - 2)
}

func spread = (int n, out int) {
	if n <= 0 {
		return 0
	}
	const x = nine(n, n, n, n, n, n, n, n, n)
	return x + spread(n - 1)
}

func pair_of = (int n, out Pair) {
	return Pair(n, fib(n))
}

func label = (int n, out string) {
	if n == 0 {
		return "zero"
	}
	return "n" + n.to_string()
}

func walk = (int n, out int) {
	if n == 0 {
		return 1
	}
	if n == 1 {
		return fib(10)
	}
	const p = pair_of(n)
	return p.a + p.b + walk(n - 2)
}

Console.write("\\{fib(15)} \\{spread(4)} \\{nine(1, 2, 3, 4, 5, 6, 7, 8, 9)} ")
Console.write("\\{label(0)} \\{label(12)} \\{walk(7)} \\{walk(6)}")
`,
		"asm_dead_frame",
		"610 450 285 zero n12 90 25",
	);
});
