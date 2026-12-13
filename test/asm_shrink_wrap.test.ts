import { afterEach, expect, test } from "vite-plus/test";

import { set_shrink_wrap_enabled, shrink_wrap_lines } from "../src/build_aarch64/asm_shrink_wrap";
import build_and_check_output from "./build_and_check_output";

// Frameless early returns run before the prologue (asm_shrink_wrap.ts).

afterEach(() => {
	set_shrink_wrap_enabled(true);
});

const PROLOGUE = [
	"stp x29, x30, [sp, #-16]!",
	"str x19, [sp, #-16]!",
	"sub sp, sp, #32",
	"mov x29, sp",
];
const EPILOGUE = ["add sp, sp, #32", "ldr x19, [sp], #16", "ldp x29, x30, [sp], #16", "ret"];

function fn(body: string[], name = "f"): string[] {
	return [
		".p2align 2",
		`.globl ${name}`,
		`${name}:`,
		`.globl _${name}`,
		`_${name} = ${name}`,
		...PROLOGUE,
		...body,
		"L.return_f:",
		...EPILOGUE,
	];
}

const code = (lines: string[]): string[] => lines.flatMap((l) => l.split("\n")).filter((l) => l);

// fibonacci's shape: two base cases, then the recursive body.
const FIB = [
	"mov x9, x0",
	"cbnz x0, end_1",
	"mov x0, #0",
	"b L.return_f",
	"end_1:",
	"cmp x9, #1",
	"b.ne end_2",
	"mov x0, #1",
	"b L.return_f",
	"end_2:",
	"str x9, [x29, #16]",
	"sub x0, x9, #1",
	"bl f",
	"mov x19, x0",
	"ldr x9, [x29, #16]",
	"sub x0, x9, #2",
	"bl f",
	"add x0, x19, x0",
];

test("shrink wrap -- base cases return before the prologue", () => {
	const out = code(shrink_wrap_lines(fn(FIB)));
	const f = out.slice(out.indexOf("f:"));
	expect(f.slice(0, 18)).toEqual([
		"f:",
		".globl _f",
		"_f = f",
		"mov x9, x0",
		"cbnz x0, end_1",
		"mov x0, #0",
		"ret",
		"end_1:",
		"cmp x9, #1",
		"b.ne end_2",
		"mov x0, #1",
		"ret",
		"end_2:",
		...PROLOGUE,
		"str x9, [x29, #16]",
	]);
	// The epilogue stays for the body's return.
	expect(f.slice(-4)).toEqual(EPILOGUE);
});

test("shrink wrap -- kill switch", () => {
	set_shrink_wrap_enabled(false);
	const lines = fn(FIB);
	expect(shrink_wrap_lines(lines)).toBe(lines);
});

test("shrink wrap -- a prefix that touches the frame, the stack or a saved register stays", () => {
	for (const bad of [
		"ldr x9, [sp, #8]",
		"str x9, [x0], #8",
		"ldr x9, [x0, #8]!",
		"ldp x9, x10, [x0]",
		"str x0, [x29, #16]",
		"mov x19, x0",
		"add x9, sp, #8",
		"mov x9, x29",
		"bl g",
	]) {
		const lines = fn([bad, "cbnz x0, end_1", "mov x0, #0", "b L.return_f", "end_1:", "bl g"]);
		expect(shrink_wrap_lines(lines)).toBe(lines);
	}
});

test("shrink wrap -- an exit through a return path that does more than restore stays", () => {
	const lines = [
		".p2align 2",
		"f:",
		...PROLOGUE,
		"cbnz x0, end_1",
		"mov x0, #0",
		"b L.return_f",
		"end_1:",
		"bl g",
		"L.return_f:",
		"bl _audit_check",
		...EPILOGUE,
	];
	expect(shrink_wrap_lines(lines)).toBe(lines);
});

test("shrink wrap -- a branch back into the prefix or the cut stays", () => {
	// The body loops back to end_1: the prologue would run twice.
	const lines = fn([
		"cbnz x0, end_1",
		"mov x0, #0",
		"b L.return_f",
		"end_1:",
		"bl g",
		"cbnz x0, end_1",
	]);
	expect(shrink_wrap_lines(lines)).toBe(lines);
	// A loop inside the prefix itself.
	const loop = fn([
		"loop_1:",
		"sub x0, x0, #1",
		"cbnz x0, loop_1",
		"cbnz x1, end_1",
		"b L.return_f",
		"end_1:",
		"bl g",
	]);
	const out = code(shrink_wrap_lines(loop));
	// The cut can't take loop_1 (a backward branch ends the scan) — nothing moves.
	expect(out.indexOf("stp x29, x30, [sp, #-16]!")).toBeLessThan(out.indexOf("loop_1:"));
});

test("shrink wrap -- a branch past the cut keeps the prefix short of it", () => {
	// end_1 is the only valid cut: the cbz to end_2 jumps into the body.
	const lines = fn([
		"cbnz x0, end_1",
		"mov x0, #0",
		"b L.return_f",
		"end_1:",
		"cbz x1, end_2",
		"mov x0, #1",
		"b L.return_f",
		"bl g",
		"end_2:",
		"bl g",
	]);
	const out = code(shrink_wrap_lines(lines));
	const at = out.indexOf("end_1:");
	expect(out.slice(at, at + 5)).toEqual(["end_1:", ...PROLOGUE]);
	expect(out.filter((l) => l === "ret")).toHaveLength(2);
});

test("shrink wrap -- main keeps its prologue", () => {
	const lines = fn(FIB, "main");
	expect(shrink_wrap_lines(lines)).toBe(lines);
});

test("shrink wrap -- loads and stores through argument pointers move above the prologue", () => {
	const out = code(
		shrink_wrap_lines(
			fn([
				"ldrb w9, [x0, #48]",
				"cbz x9, end_1",
				"ldr x10, [x0, #24]",
				"str x10, [x0, x1, lsl #3]",
				"mov x0, #0",
				"b L.return_f",
				"end_1:",
				"bl g",
			]),
		),
	);
	const at = out.indexOf("end_1:");
	expect(out.slice(at - 6, at + 3)).toEqual([
		"ldrb w9, [x0, #48]",
		"cbz x9, end_1",
		"ldr x10, [x0, #24]",
		"str x10, [x0, x1, lsl #3]",
		"mov x0, #0",
		"ret",
		"end_1:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
	]);
});

// A parameter parked in a callee-saved register by the prologue.
function parked(body: string[], extra: string[] = []): string[] {
	return [
		".p2align 2",
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"mov x19, x0",
		"sub sp, sp, #32",
		"mov x29, sp",
		...body,
		"end_1:",
		"bl g",
		"ldr x0, [x19, #8]",
		...extra,
		"L.return_f:",
		...EPILOGUE,
	];
}

test("shrink wrap -- a park the prefix reads rides a scratch register until the prologue", () => {
	const out = code(
		shrink_wrap_lines(parked(["ldr x19, [x19]", "cbnz x19, end_1", "mov x0, #0", "b L.return_f"])),
	);
	expect(out.slice(out.indexOf("f:"), out.indexOf("bl g"))).toEqual([
		"f:",
		"mov x9, x0",
		"ldr x9, [x9]",
		"cbnz x9, end_1",
		"mov x0, #0",
		"ret",
		"end_1:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"sub sp, sp, #32",
		"mov x29, sp",
		"mov x19, x9",
	]);
});

test("shrink wrap -- a park the prefix leaves alone stays in the prologue", () => {
	const out = code(shrink_wrap_lines(parked(["cbnz x1, end_1", "b L.return_f"])));
	expect(out.slice(out.indexOf("f:"), out.indexOf("bl g"))).toEqual([
		"f:",
		"cbnz x1, end_1",
		"ret",
		"end_1:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"mov x19, x0",
		"sub sp, sp, #32",
		"mov x29, sp",
	]);
});

test("shrink wrap -- a park with no spare scratch register, or an unparked saved register, stays", () => {
	const spares = ["mov x9, #0", "mov x10, #0", "mov x11, #0", "mov x12, #0", "mov x13, #0"];
	const full = parked(
		["cbnz x19, end_1", "b L.return_f"],
		[...spares, "mov x14, #0", "mov x15, #0"],
	);
	expect(shrink_wrap_lines(full)).toBe(full);
	const unparked = parked(["cbnz x20, end_1", "b L.return_f"]);
	expect(shrink_wrap_lines(unparked)).toBe(unparked);
});

test("shrink wrap -- the scratch register is one named nowhere, past a mid-body .p2align too", () => {
	const lines = parked(
		["ldr x19, [x19]", "cbnz x19, end_1", "mov x0, #0", "b L.return_f"],
		["cbz x0, Lfar_f"],
	).concat([".p2align 4", "Lfar_f:", "mov x9, #0", "mov x0, x9", ...EPILOGUE]);
	const out = code(shrink_wrap_lines(lines));
	expect(out).toContain("mov x10, x0");
	expect(out).toContain("mov x19, x10");
	expect(out).not.toContain("mov x9, x0");
});

test("shrink wrap -- recursive base cases, guards and early returns", async () => {
	await build_and_check_output(
		`
func fib = (int n, out int) {
	if n == 0 {
		return 0
	}
	if n == 1 {
		return 1
	}
	return fib(n - 1) + fib(n - 2)
}

// An early return of a parameter, and a guard on two parameters.
func ack = (int m, int n, out int) {
	if m == 0 {
		return n + 1
	}
	if n == 0 {
		return ack(m - 1, 1)
	}
	return ack(m - 1, ack(m, n - 1))
}

// The base case falls through to a loop with a call in it.
func sum_to = (int n, out int) {
	if n <= 0 {
		return 0
	}
	var total = 0
	for i of 0..n {
		total += fib(i % 10)
	}
	return total + sum_to(n - 1)
}

// A string result through the early exit.
func label = (int n, out string) {
	if n < 0 {
		return "negative"
	}
	return "n=\\{fib(n)}"
}

// Base cases that load and store through a ref parameter.
mv struct Node {
	var value = 0
	var done = false
	mv Box<Node>? left = null
	mv Box<Node>? right = null
}

func make = (int depth, out Node) {
	var node = Node()
	node.value = depth
	if depth > 0 {
		node.left = Box<Node>(make(depth - 1))
		node.right = Box<Node>(make(depth - 1))
	}
	return node
}

func mark = (ref Box<Node>? node, out int) {
	if node == null {
		return 0
	}
	if node.done {
		return 0
	}
	if node.left == null {
		node.done = true
		return node.value + 1
	}
	return mark(ref node.left) + mark(ref node.right) + node.value
}

var root = Box<Node>(make(6))
const first = mark(ref root)
const second = mark(ref root)
Console.write_line("mark: \\{first} \\{second}")

var total = 0
for i of 0..25 {
	total += fib(i)
}
Console.write_line("fib: \\{total}")
Console.write_line("ack: \\{ack(2, 3)} \\{ack(3, 3)}")
Console.write_line("sum: \\{sum_to(12)}")
Console.write_line("\\{label(-1)} \\{label(10)}")
`,
		"asm_shrink_wrap_recursion",
		"mark: 184 120\nfib: 121392\nack: 9 61\nsum: 398\nnegative n=55\n",
	);
});
