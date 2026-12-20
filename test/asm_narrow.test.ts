import { expect, test } from "vite-plus/test";

import { narrow_dead_upper_lines } from "../src/build_aarch64/asm_narrow";

const code = (lines: string[]): string[] =>
	lines.flatMap((l) => l.split("\n")).filter((l) => l.trim() !== "");

function wrap(body: string[]): string[] {
	return [".p2align 2", "f:", ...body, "ret"];
}

test("narrow -- the loops bench's int32 accumulate drops its widenings and copies", () => {
	const lines = wrap([
		"L.top:",
		"mov w1, w13",
		"sxtw x0, w16",
		"sdiv w3, w0, w14",
		"msub w0, w3, w14, w0",
		"sxtw x0, w0",
		"add x0, x1, x0",
		"mov w13, w0",
		"add x16, x16, #1",
		"mov x0, #100",
		"cmp x16, x0",
		"b.lt L.top",
		"mov w0, w13",
		// `ret` counts x1 as a result register: clear it so only the loop
		// reads the copy.
		"mov x1, #0",
	]);
	const out = code(narrow_dead_upper_lines(lines));
	expect(out.slice(out.indexOf("L.top:") + 1, out.indexOf("add x16, x16, #1"))).toEqual([
		"sdiv w3, w16, w14",
		"msub w0, w3, w14, w16",
		"add w13, w13, w0",
	]);
});

test("narrow -- a 64-bit read keeps the widening", () => {
	const lines = wrap(["sxtw x0, w1", "add x0, x0, x2", "str x0, [x3]"]);
	expect(narrow_dead_upper_lines(lines)).toBe(lines);
});

test("narrow -- a value live out of the block keeps its width", () => {
	const lines = wrap([
		"sxtw x0, w1",
		"str w0, [x3]",
		"cbz x2, L.out",
		"nop",
		"L.out:",
		"str x0, [x4]",
	]);
	expect(code(narrow_dead_upper_lines(lines))).toContain("sxtw x0, w1");
});

test("narrow -- call arguments keep their width", () => {
	const lines = wrap(["sxtw x0, w1", "str w0, [x3]", "bl g", "mov x0, #0"]);
	expect(code(narrow_dead_upper_lines(lines))).toContain("sxtw x0, w1");
});

test("narrow -- tail-call arguments keep their width", () => {
	const lines = [".p2align 2", "f:", "mov x1, x22", "mov x0, x19", "b g"];
	expect(narrow_dead_upper_lines(lines)).toBe(lines);
});

test("narrow -- frame addresses stay 64-bit", () => {
	const lines = wrap(["add x0, x29, #48", "str w0, [x3]", "mov x0, #0"]);
	expect(narrow_dead_upper_lines(lines)).toBe(lines);
});
