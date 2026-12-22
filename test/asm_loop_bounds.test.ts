import { describe, expect, test } from "vite-plus/test";

import { private_frame_top } from "../src/build_aarch64/asm_call_slot_regs";
import { element_forward_lines } from "../src/build_aarch64/asm_element_forward";
import { late_dce_lines } from "../src/build_aarch64/asm_late_dce";
import { loop_bounds_lines } from "../src/build_aarch64/asm_loop_bounds";
import { output_batch } from "./output_batch";

const clean = (lines: string[]): string[] => lines.filter((l) => l !== "");

/** A rotated loop over x6 with `head` under its label and `body` after. */
const loop = (head: string[], body: string[], bottom: string[]): string[] => [
	"step:",
	"mov x6, #0",
	"L.top:",
	...head,
	...body,
	"add x6, x6, #1",
	...bottom,
	"L.end:",
	"mov x0, #0",
	"ret",
];
const chain = ["cmp x6, x13", "b.ge L.end", "cmp x6, x12", "b.ge L.end"];
const body_of = (out: string[]): string[] =>
	out.slice(out.indexOf("L.top:"), out.indexOf("L.end:"));

describe("loop bounds", () => {
	const run = (lines: string[]): string[] => clean(loop_bounds_lines(lines));

	test("a chain of length tests becomes one compare at the bottom", () => {
		const out = run(loop(chain, ["str x6, [x9, x6, lsl #3]"], ["cmp x6, x10", "b.lt L.top"]));
		expect(body_of(out).filter((l) => l.startsWith("cmp"))).toHaveLength(1);
		// The way in never ran the bottom test, so x10 joins after its exit.
		const exit = out.indexOf("b.ge L.end");
		expect(exit).toBeGreaterThan(0);
		expect(out.slice(0, exit).join("\n")).not.toContain("x10");
		expect(out.slice(exit, out.indexOf("L.top:")).join("\n")).toContain("x10");
	});

	test("a countdown tests both ends with one unsigned compare", () => {
		const out = run(loop(chain, [], ["cmp x6, #0", "b.ge L.top"]));
		expect(body_of(out)).toContain("b.lo L.top");
		// A negative start still enters the loop, as before.
		expect(out.slice(0, out.indexOf("L.top:"))).toContain("b.ge L.end");
	});

	test("a countdown entered at zero or above keeps its bound as it is", () => {
		const raise = /^csel x\d+, x\d+, xzr, gt$/;
		const entered = (above: string[]): boolean => {
			const lines = loop(chain, [], ["cmp x6, #0", "b.ge L.top"]);
			lines.splice(2, 0, ...above);
			const out = run(lines);
			expect(body_of(out)).toContain("b.lo L.top");
			return out.some((l) => raise.test(l));
		};
		expect(entered(["cmp x6, #0", "b.lt L.end"])).toBe(false);
		expect(entered(["cmp x6, #0", "b.lt L.end", "ldr x3, [x9]"])).toBe(false);
		// Not proven: written since, another register, a way in below the test.
		expect(entered(["cmp x6, #0", "b.lt L.end", "sub x6, x6, #1"])).toBe(true);
		expect(entered(["cmp x3, #0", "b.lt L.end"])).toBe(true);
		expect(entered(["cmp x6, #0", "b.lt L.end", "L.in:"])).toBe(true);
		expect(entered(["cmp x6, #0", "b.le L.end"])).toBe(true);
	});

	test("a raised bound moves above every loop that leaves the length alone", () => {
		const nested = (...in_outer: string[]): string[] =>
			run([
				"step:",
				"mov x5, #0",
				"L.outer:",
				"ldr x6, [x9, x5, lsl #3]",
				...in_outer,
				"L.top:",
				"ldr x1, [x9, x6, lsl #3]",
				"cmp x1, #0",
				"b.lt L.skip",
				"cmp x1, x10",
				"b.ge L.skip",
				"str x1, [x9, x1, lsl #3]",
				"L.skip:",
				"add x6, x6, #1",
				"cmp x6, x12",
				"b.lt L.top",
				"add x5, x5, #1",
				"cmp x5, x13",
				"b.lt L.outer",
				"mov x0, #0",
				"ret",
			]);
		const raise = (out: string[]): number => out.findIndex((l) => l.endsWith(", x10, xzr, gt"));
		const free = nested();
		expect(free).toContain("b.hs L.skip");
		expect(raise(free)).toBeGreaterThan(0);
		expect(raise(free)).toBeLessThan(free.indexOf("L.outer:"));
		// The outer loop writes the length, or calls: raised just outside L.top.
		for (const line of ["ldr x10, [x11, #8]", "bl _f"]) {
			const out = nested(line);
			expect(raise(out)).toBeGreaterThan(out.indexOf(line));
			expect(raise(out)).toBeLessThan(out.indexOf("L.top:"));
		}
	});

	test("bounds the loop writes, and other exits, stay as they are", () => {
		const bottom = ["cmp x6, x10", "b.lt L.top"];
		const same = (lines: string[]): void => expect(run(lines)).toEqual(lines);
		same(loop(["cmp x6, x13", "b.ge L.end"], ["add x13, x13, #1"], bottom));
		same(loop(["cmp x6, x13", "b.ge L.far"], ["nop"], [...bottom, "b L.end", "L.far:"]));
		same(loop(chain, ["bl _f"], bottom));
	});

	test("a pair of tests on an index inside the loop", () => {
		const pair = ["cmp x1, #0", "b.lt L.skip", "cmp x1, x10", "b.ge L.skip"];
		const body = ["ldr x1, [x9, x6, lsl #3]", ...pair, "str x1, [x9, x1, lsl #3]", "L.skip:"];
		const out = run(loop([], body, ["cmp x6, x12", "b.lt L.top"]));
		expect(out).toContain("b.hs L.skip");
		expect(out).not.toContain("b.lt L.skip");
		const apart = body.map((l) => l.replace("b.lt L.skip", "b.lt L.other"));
		const lines = loop([], [...apart, "L.other:"], ["cmp x6, x12", "b.lt L.top"]);
		expect(run(lines)).toEqual(lines);
	});
});

describe("element forward", () => {
	const facts = "// param_fields step x0 16 32* 48 72*";
	const bottom = ["cmp x6, x12", "b.lt L.top"];
	const run = (body: string[], above: string[] = []): string[] => {
		const lines = loop([], body, bottom);
		lines.splice(1, 0, facts, "ldr x16, [x0, #32]", ...above, "ldr x17, [x0, #72]");
		return clean(element_forward_lines(lines));
	};
	const loads = (out: string[]): number => body_of(out).filter((l) => l.startsWith("ldr d")).length;
	const again = ["ldr d0, [x16, x6, lsl #3]", "fadd d2, d0, d0", "str d2, [x17, x6, lsl #3]"];
	const first = ["str d3, [x16, x6, lsl #3]"];

	test("a stored element is read from a register", () => {
		expect(loads(run([...first, ...again]))).toBe(0);
	});

	test("a store to another Buffer of the parameter keeps it", () => {
		const between = ["str d4, [x17, x6, lsl #3]"];
		expect(loads(run([...first, ...between, ...again]))).toBe(0);
	});

	test("a store that may overlap forgets it", () => {
		for (const store of [
			"str d4, [x9, x6, lsl #3]",
			"str d4, [x16, x7, lsl #3]",
			"str x4, [x9]",
			"stp x4, x5, [x9]",
		]) {
			expect(loads(run([...first, store, ...again]))).toBe(1);
		}
		expect(loads(run([...first, "add x6, x6, #1", ...again]))).toBe(1);
	});

	test("header stores between the pointer loads leave them unrelated", () => {
		const between = ["str d4, [x17, x6, lsl #3]"];
		expect(loads(run([...first, ...between, ...again], ["str x9, [x0, #72]"]))).toBe(1);
		expect(loads(run([...first, ...between, ...again], ["bl _swap"]))).toBe(1);
	});

	test("frame stores count once a frame address is taken", () => {
		const frame = (above: string[]): number => {
			const body = ["str d3, [x9, x6, lsl #3]", "str x4, [x29, #24]"];
			const reload = ["ldr d0, [x9, x6, lsl #3]", "fadd d2, d0, d0", "fadd d0, d2, d2"];
			return loads(run([...body, ...reload], above));
		};
		expect(frame([])).toBe(0);
		expect(frame(["add x9, x29, #16"])).toBe(1);
	});

	test("only a value known on every way in survives a label", () => {
		const skip = ["cbz x4, L.skip", "str d5, [x9, x6, lsl #3]", "L.skip:"];
		expect(loads(run([...first, ...skip, ...again]))).toBe(1);
		const harmless = ["cbz x4, L.skip", "fadd d5, d5, d5", "L.skip:"];
		expect(loads(run([...first, ...harmless, ...again]))).toBe(0);
	});

	test("the path after a conditional branch counts where the two meet", () => {
		// Each side stores its own value: neither is known after.
		const sides = [
			"b.lt L.else",
			"str d5, [x16, x6, lsl #3]",
			"b L.both",
			"L.else:",
			"str d7, [x16, x6, lsl #3]",
			"L.both:",
		];
		const cmp = ["fcmp d9, d10"];
		expect(loads(run([...cmp, ...sides, "ldr d0, [x16, x6, lsl #3]", "str d0, [x9]"]))).toBe(1);
	});

	test("a float op on a forwarded element stays in the loop", () => {
		const out = run([
			...first,
			"ldr d0, [x16, x6, lsl #3]",
			"fmul d1, d0, d9",
			"fadd d1, d1, d9",
			"fmov d0, d1",
		]);
		expect(body_of(out).some((l) => l.startsWith("fmul"))).toBe(true);
	});

	test("a float op on values the loop never writes moves out", () => {
		const out = run([
			"fmul d1, d8, d9",
			"fadd d1, d1, d3",
			"str d1, [x16, x6, lsl #3]",
			"ldr d1, [x9]",
		]);
		expect(body_of(out).some((l) => l.startsWith("fmul"))).toBe(false);
	});
});

describe("late dce", () => {
	const run = (...body: string[]): string[] =>
		late_dce_lines([".p2align 2", "f:", ...body, "ret"]).slice(2, -1);

	test("deletes unread values and what only they read", () => {
		expect(run("mov x3, #8", "mul x4, x3, x1", "mov x0, x2")).toEqual(["mov x0, x2"]);
	});

	test("keeps flags, stores, writeback and callee-saved registers", () => {
		const kept = [
			"subs x3, x1, #1",
			"cset x0, eq",
			"str x1, [x2]",
			"ldr x4, [x2], #8",
			"mov x19, x1",
		];
		expect(run(...kept)).toEqual(kept);
	});

	test("x1 at ret counts unless the function returns one word", () => {
		expect(run("mov x1, x2")).toEqual(["mov x1, x2"]);
		expect(run("// one_word_return f", "mov x1, x2")).toEqual([]);
		expect(run("// one_word_return g", "mov x1, x2")).toEqual(["mov x1, x2"]);
	});

	test("a function that returns nothing leaves x0 unread too", () => {
		expect(run("// one_word_return f", "mov x0, x2")).toEqual(["mov x0, x2"]);
		expect(run("// no_return_value f", "mov x0, x2", "mov x1, x2")).toEqual([]);
		// Another function's line, copied in.
		expect(run("// no_return_value g", "mov x0, x2")).toEqual(["mov x0, x2"]);
	});

	test("a call reads only the arguments its callee does", () => {
		const callee = [".p2align 2", "g:", "// one_word_return g", "add x0, x0, #1", "ret"];
		const out = late_dce_lines([
			".p2align 2",
			"f:",
			"mov x1, #5",
			"mov x0, #1",
			"bl g",
			"ret",
			...callee,
		]);
		expect(out).not.toContain("mov x1, #5");
		const outside = [".p2align 2", "f:", "mov x1, #5", "mov x0, #1", "bl _other", "ret"];
		expect(late_dce_lines(outside)).toContain("mov x1, #5");
	});
});

test("private frame slots end below the lowest address taken", () => {
	const top = (...body: string[]): number | null => private_frame_top(body, 0, 0, body.length);
	expect(top("str x0, [x29, #24]", "ldr x1, [x29]")).toBe(Infinity);
	expect(top("add x0, x29, #64", "add x1, x29, #40", "str x0, [x29, #8]")).toBe(32);
	expect(top("mov x0, x29")).toBe(null);
	expect(top("sub x0, x29, #16")).toBe(null);
});

describe("loop bounds output", () => {
	const batch = output_batch("asm_loop_bounds");

	batch.test(
		"lists of different lengths, swapped and indexed both ways",
		`
mv struct Trio {
	mv a = List<int>()
	mv b = List<int>()
	mv c = List<int>()
}
func mix = (ref Trio t, int start, out int) {
	var i = start
	var n = 0
	while i < t.a.length && i < t.b.length && i < t.c.length {
		if i >= 0 {
			t.a.set(i, t.b.at(i) + 1)
			t.b.set(i, t.a.at(i) * 2)
			t.c.set(i, t.a.at(i) + t.b.at(i))
			t.a.set(i, t.c.at(i) - t.a.at(i))
		}
		n += 1
		i += 1
	}
	return n
}
func down = (ref Trio t, int from, out int) {
	var i = from
	var sum = 0
	while i >= 0 && i < t.a.length && i < t.c.length {
		sum = sum * 3 + t.a.at(i) - t.c.at(i)
		i -= 1
	}
	return sum
}
func scatter = (ref Trio t, out int) {
	var hits = 0
	for i of 0..t.a.length {
		const k = t.a.at(i) - 4
		if k >= 0 && k < t.b.length {
			t.b.set(k, t.b.at(k) + 100)
			hits += 1
		}
	}
	return hits
}
var t = Trio()
for i of 0..6 {
	t.a.push(i)
	if i < 5 {
		t.b.push(i)
	}
	if i < 4 {
		t.c.push(i)
	}
}
Console.write_line("\\{mix(ref t, 0)} \\{mix(ref t, 4)} \\{mix(ref t, -2)}")
for i of 0..6 {
	Console.write_line("\\{t.a.at_or(i, -1)} \\{t.b.at_or(i, -1)} \\{t.c.at_or(i, -1)}")
}
Console.write_line("\\{down(ref t, 3)} \\{down(ref t, 9)} \\{down(ref t, -1)}")
Console.write_line("\\{scatter(ref t)} \\{t.b.at_or(0, -1)} \\{t.b.at_or(1, -1)} \\{t.b.at_or(2, -1)}")
`,
		"loop_bounds_lists",
		"4 0 6\n6 6 9\n10 10 15\n14 14 21\n18 18 27\n4 4 -1\n5 -1 -1\n-324 0 0\n3 106 110 114\n",
	);

	batch.test(
		"an element each side of an if stores is read back right",
		`
func sides = (ref List<float> a { items }, float k) {
	var i = 0
	while i < a.length; i += 1 {
		if a.at(i) < k {
			a.set(i, a.at(i) * 2.0)
		} else {
			a.set(i, k - a.at(i))
		}
		a.set(i, a.at(i) + 1.0)
	}
}
var a = List<float>()
for i of 0..6 {
	a.push(i as float)
}
sides(ref a, 2.5)
for i of 0..a.length {
	Console.write("\\{a.at(i)} ")
}
Console.write("\\n")
`,
		"loop_bounds_sides",
		"1.0 3.0 5.0 0.5 -0.5 -1.5 \n",
	);
});
