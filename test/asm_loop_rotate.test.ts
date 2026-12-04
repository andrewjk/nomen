import { expect, test } from "vite-plus/test";

import { rotate_loops_lines } from "../src/build_aarch64/asm_loop_rotate";

function run(lines: string[]): string[] {
	return rotate_loops_lines(lines)
		.flatMap((l) => l.split("\n"))
		.filter((l) => l.trim() !== "");
}

test("a top-tested loop moves its test to the bottom", () => {
	const out = run([
		"L.w:",
		"cmp x1, x2",
		"b.ge L.end",
		"add x0, x0, x1",
		"add x1, x1, #1",
		"b L.w",
		"L.end:",
		"ret",
	]);
	expect(out).toEqual([
		"cmp x1, x2",
		"b.ge L.end",
		"L.w_rot:",
		"add x0, x0, x1",
		"add x1, x1, #1",
		"L.w:",
		"cmp x1, x2",
		"b.lt L.w_rot",
		"L.end:",
		"ret",
	]);
});

test("cbz exits rotate to cbnz", () => {
	const out = run(["L.w:", "ldr x3, [x9]", "cbz x3, L.end", "mov x9, x3", "b L.w", "L.end:"]);
	expect(out).toEqual([
		"ldr x3, [x9]",
		"cbz x3, L.end",
		"L.w_rot:",
		"mov x9, x3",
		"L.w:",
		"ldr x3, [x9]",
		"cbnz x3, L.w_rot",
		"L.end:",
	]);
});

test("a continue jump to the header still reaches the moved test", () => {
	const out = run([
		"L.w:",
		"cmp x1, #9",
		"b.gt L.end",
		"add x1, x1, #1",
		"cbz x4, L.w",
		"add x0, x0, #1",
		"b L.w",
		"L.end:",
	]);
	// The header label now sits on the bottom copy; `cbz x4, L.w` jumps there.
	expect(out.indexOf("L.w:")).toBeGreaterThan(out.indexOf("cbz x4, L.w"));
	expect(out).toContain("b.le L.w_rot");
});

test("nested loops both rotate", () => {
	const out = run([
		"L.o:",
		"cmp x1, #4",
		"b.ge L.oend",
		"mov x2, #0",
		"L.i:",
		"cmp x2, #4",
		"b.ge L.iend",
		"add x2, x2, #1",
		"b L.i",
		"L.iend:",
		"add x1, x1, #1",
		"b L.o",
		"L.oend:",
	]);
	expect(out).toContain("b.lt L.i_rot");
	expect(out).toContain("b.lt L.o_rot");
	expect(out).not.toContain("b L.i");
	expect(out).not.toContain("b L.o");
});

test("an exit that is not right after the back-edge is left alone", () => {
	const lines = [
		"L.w:",
		"cmp x1, #4",
		"b.ge L.far",
		"add x1, x1, #1",
		"b L.w",
		"mov x0, #1",
		"L.far:",
	];
	expect(run(lines)).toEqual(lines);
});

test("a header with a call or label is left alone", () => {
	const call = ["L.w:", "bl _f", "cbz x0, L.end", "b L.w", "L.end:"];
	expect(run(call)).toEqual(call);
	const lab = ["L.w:", "cmp x1, #4", "L.mid:", "b.ge L.end", "b L.w", "L.end:"];
	expect(run(lab)).toEqual(lab);
});

test("tbz exits are left alone", () => {
	const lines = ["L.w:", "tbz x1, #0, L.end", "add x1, x1, #1", "b L.w", "L.end:"];
	expect(run(lines)).toEqual(lines);
});
