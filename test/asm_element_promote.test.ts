import { afterEach, expect, test } from "vite-plus/test";

import {
	element_promote_lines,
	set_element_promote_enabled,
} from "../src/build_aarch64/asm_element_promote";
import { find_loops } from "../src/build_aarch64/asm_loop_carry";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import build_and_check_output from "./build_and_check_output";

afterEach(() => set_element_promote_enabled(true));

function run(lines: string[]): string[] {
	const out = element_promote_lines(lines);
	expect(validate_asm(out.join("\n"))).toEqual([]);
	return out.map((l) => l.trim()).filter((l) => l !== "");
}

/** The bench2 loops kernel's inner loop after the slot passes: a[i] (int32,
 *  base x9, invariant index x15) accumulates `j % u`. `body` replaces the
 *  default body lines. */
function kernel(body?: string[], back = "b.lt L.top"): string[] {
	return [
		"_f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"cmp x16, x0",
		"b.ge L.end",
		"L.top:",
		...(body ?? [
			"lsl x1, x15, #2",
			"ldr w1, [x9, x1]",
			"sdiv x3, x16, x14",
			"msub x0, x3, x14, x16",
			"add x0, x1, x0",
			"sxtw x0, w0",
			"sxtw x17, w0",
			"mov x2, x17",
			"lsl x1, x15, #2",
			"str w2, [x9, x1]",
		]),
		"add x16, x16, #1",
		"mov x0, #100",
		"cmp x16, x0",
		back,
		"L.end:",
		"mov x0, #0",
		"mov x1, #0",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
}

test("an invariant element lives in a register across the loop", () => {
	expect(run(kernel())).toEqual([
		"_f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"cmp x16, x0",
		"b.ge L.end",
		// Loaded once, after the entry test.
		"ldr w13, [x9, x15, lsl #2]",
		"L.top:",
		"mov w1, w13",
		"sdiv x3, x16, x14",
		"msub x0, x3, x14, x16",
		"add x0, x1, x0",
		// The store keeps the add's low word; the copies and the
		// extension feeding it are gone.
		"mov w13, w0",
		"add x16, x16, #1",
		"mov x0, #100",
		"cmp x16, x0",
		"b.lt L.top",
		// Stored once, on the loop's exit only (not on the skip path).
		"str w13, [x9, x15, lsl #2]",
		"L.end:",
		"mov x0, #0",
		"mov x1, #0",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
});

test("64-bit elements and immediate addresses promote too", () => {
	const out = run(kernel(["ldr x1, [x9, #16]", "add x1, x1, x16", "str x1, [x9, #16]"]));
	// The body does not name x17, the first free carry.
	expect(out).toContain("ldr x17, [x9, #16]");
	expect(out).toContain("mov x1, x17");
	expect(out).toContain("mov x17, x1");
	expect(out).toContain("str x17, [x9, #16]");
	// A direct shifted index needs no temp.
	const shifted = run(
		kernel(["ldr x1, [x9, x15, lsl #3]", "add x1, x1, x16", "str x1, [x9, x15, lsl #3]"]),
	);
	expect(shifted).toContain("ldr x17, [x9, x15, lsl #3]");
});

test("loads keep their own extension and zero stores become zero moves", () => {
	const out = run(
		kernel([
			"ldrsw x1, [x9, x15, lsl #2]",
			"add x2, x1, x16",
			"str w2, [x9, x15, lsl #2]",
			"ldr w3, [x9, x15, lsl #2]",
			"add x4, x4, x3",
			"str wzr, [x9, x15, lsl #2]",
		]),
	);
	expect(out).toContain("sxtw x1, w17");
	expect(out).toContain("mov w17, w2");
	expect(out).toContain("mov w3, w17");
	expect(out).toContain("mov w17, #0");
});

test("a self-extension another instruction reads stays", () => {
	const out = run(
		kernel([
			"ldr w1, [x9, x15, lsl #2]",
			"add x0, x1, x16",
			"sxtw x0, w0",
			"str w0, [x9, x15, lsl #2]",
			"add x4, x4, x0",
		]),
	);
	expect(out).toContain("sxtw x0, w0");
	expect(out).toContain("mov w17, w0");
});

test("anything else touching memory keeps the element in memory", () => {
	const load = "ldr w1, [x9, x15, lsl #2]";
	const store = "str w1, [x9, x15, lsl #2]";
	for (const body of [
		// Another load (a frame slot, another element, another base).
		[load, "ldrsw x2, [x29, #16]", "add x1, x1, x2", store],
		[load, "ldr w2, [x9, x16, lsl #2]", "add x1, x1, x2", store],
		[load, "ldr w2, [x10, x15, lsl #2]", "add x1, x1, x2", store],
		// Another store, or a push.
		[load, "add x1, x1, #1", "str x1, [x29, #24]", store],
		[load, "str x1, [sp, #-16]!", "ldr x1, [sp], #16", store],
		// Mixed widths.
		[load, "add x1, x1, #1", "str x1, [x9, x15, lsl #2]"],
		// Loads only (nothing to carry).
		[load, "add x4, x4, x1"],
	]) {
		const lines = kernel(body);
		expect(run(lines)).toEqual(lines.map((l) => l.trim()));
	}
});

test("one address spelled directly and through a shift temp is one element", () => {
	const out = run(
		kernel(["ldr w1, [x9, x15, lsl #2]", "add x1, x1, #1", "lsl x2, x15, #2", "str w1, [x9, x2]"]),
	);
	expect(out).toContain("ldr w17, [x9, x15, lsl #2]");
	expect(out).toContain("mov w17, w1");
	expect(out).not.toContain("lsl x2, x15, #2");
});

test("an address that can change between iterations keeps the element in memory", () => {
	for (const body of [
		// The base is redefined in the body.
		["ldr w1, [x9, x15, lsl #2]", "add x9, x9, #4", "str w1, [x9, x15, lsl #2]"],
		// The index advances.
		["ldr w1, [x9, x16, lsl #2]", "add x1, x1, #1", "str w1, [x9, x16, lsl #2]"],
		// The index temp is not a shift/copy of an invariant register.
		[
			"add x1, x15, x16",
			"ldr w2, [x9, x1]",
			"add x2, x2, #1",
			"add x1, x15, x16",
			"str w2, [x9, x1]",
		],
		// The index temp is used before the body defines it.
		["ldr w2, [x9, x1]", "add x2, x2, #1", "str w2, [x9, x1]", "lsl x1, x15, #2"],
	]) {
		const lines = kernel(body);
		expect(run(lines)).toEqual(lines.map((l) => l.trim()));
	}
});

test("unencodable addresses, unconditional loops and outside entries are refused", () => {
	// A shift the entry load cannot spell for a 32-bit access.
	const half = kernel(["ldr w1, [x9, x15, lsl #1]", "add x1, x1, #1", "str w1, [x9, x15, lsl #1]"]);
	expect(run(half)).toEqual(half.map((l) => l.trim()));
	// No exit: nowhere to put the sync store.
	const forever = kernel(undefined, "b L.top");
	expect(run(forever)).toEqual(forever.map((l) => l.trim()));
	// The header is also a jump target from outside the loop.
	const entered = kernel();
	entered.splice(3, 0, "cbz x5, L.top");
	expect(run(entered)).toEqual(entered.map((l) => l.trim()));
});

test("a numeric label in the body is a jump target (`b 1f` from outside)", () => {
	// `cbz x16, 1f` enters the body past the header: promoting would skip
	// the entry load. Numeric labels are referenced as `1f`/`1b`.
	const lines = kernel(["ldr x1, [x9, #16]", "1:", "add x1, x1, x16", "str x1, [x9, #16]"]);
	lines.splice(3, 0, "cbz x16, 1f");
	expect(run(lines)).toEqual(lines.map((l) => l.trim()));
	expect(find_loops(lines)).toEqual([]);
});

test("the carry is a register the body never names and nothing reads after", () => {
	// x13 is live through the loop (read after it): the next free one carries.
	const lines = kernel();
	lines.splice(lines.indexOf("ldp x29, x30, [sp], #16"), 0, "add x0, x13, #1");
	const out = run(lines);
	expect(out).toContain("ldr w12, [x9, x15, lsl #2]");
	expect(out).toContain("add x0, x13, #1");
	expect(out).not.toContain("ldr w13, [x9, x15, lsl #2]");
});

test("the kill switch leaves the loop alone", () => {
	set_element_promote_enabled(false);
	const lines = kernel();
	expect(element_promote_lines(lines)).toBe(lines);
});

test("accumulating into one element runs the same on both backends", async () => {
	const source = `
// The bench2 loops kernel and its variants: one element per inner loop
// carried in a register, loops that run zero times (the sync store must
// not run on the skip path), 64-bit elements, and elements whose index
// changes (no promotion).
func loops = (int32 u, int n, int m, out int32) {
	if u == 0 || n < 0 || n > 100 {
		return -1
	}
	var int32[100] a
	for i of 0..100 {
		a.set(i, (i as int32) - 50)
	}
	for i of 0..100 {
		if i >= n {
			break
		}
		for j of 0..m {
			a.set(i, a.at(i) + (j as int32) % u)
		}
		a.set(i, a.at(i) * 3)
	}
	var int32 sum = 0
	for i of 0..100 {
		sum = sum + a.at(i)
	}
	return sum
}

func wide = (int m, out int) {
	var int[4] a
	for k of 0..4 {
		a.set(k, k * 1000000000)
		for j of 0..m {
			a.set(k, a.at(k) - j * 7)
		}
	}
	var int[16] h
	for j of 0..m {
		h.set(j % 16, h.at(j % 16) + j)
	}
	return a.at(0) + a.at(3) + h.at(5) + h.at(15)
}

Console.write_line("\\{loops(7, 100, 1000)} \\{loops(-5, 3, 10)} \\{loops(3, 10, 0)} \\{loops(0, 1, 1)}")
Console.write_line("\\{wide(100)} \\{wide(0)}")
`;
	await build_and_check_output(
		source,
		"asm_element_promote",
		"898950 -164 -960 -1\n2999931300 3000000000\n",
	);
});
