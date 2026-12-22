import { expect, test } from "vite-plus/test";

import {
	duplicate_loop_headers_lines,
	merge_value_tests_lines,
	set_loop_header_dup_enabled,
	set_value_tests_merge_enabled,
} from "../src/build_aarch64/asm_value_tests";

const code = (lines: string[]): string[] =>
	lines.flatMap((l) => l.split("\n")).filter((l) => l.trim() !== "");

// fibonacci's accumulator loop: `if n == 0 { return 0 }` / `if n == 1
// { return 1 }` after the tail call became a loop.
const FIB = [
	"f:",
	"mov x23, x0",
	"mov x24, #0",
	".while_1:",
	"mov x1, x23",
	"cbnz x23, end_1",
	"add x0, x24, #0",
	"b .return_0",
	"end_1:",
	"mov x1, x23",
	"cmp x23, #1",
	"b.ne end_2",
	"add x0, x24, #1",
	"b .return_0",
	"end_2:",
	"sub x0, x23, #1",
	"bl f",
	"add x24, x24, x0",
	"sub x23, x23, #2",
	"b .while_1",
	".return_0:",
	"ret",
];

test("merge_value_tests -- arms returning the tested value merge into a range test", () => {
	const out = code(merge_value_tests_lines(FIB));
	const top = out.slice(out.indexOf(".while_1:"), out.indexOf("end_2:") + 1);
	expect(top).toEqual([
		".while_1:",
		"mov x1, x23",
		"cmp x23, #2",
		"b.hs end_2",
		"add x0, x24, x23",
		"b .return_0",
		"end_2:",
	]);
});

test("merge_value_tests -- a copy only the later test has moves up, if the exit can spare it", () => {
	const lines = FIB.filter((l, i) => !(l === "mov x1, x23" && FIB[i - 1] === ".while_1:"));
	// x1 may be a second returned word, unless the function returns one.
	expect(merge_value_tests_lines(lines)).toBe(lines);
	const one = ["f:", "// one_word_return f", ...lines.slice(1)];
	const out = code(merge_value_tests_lines(one));
	expect(out.slice(out.indexOf(".while_1:") + 1, out.indexOf("end_2:"))).toEqual([
		"mov x1, x23",
		"cmp x23, #2",
		"b.hs end_2",
		"add x0, x24, x23",
		"b .return_0",
	]);
});

test("merge_value_tests -- an arm returning another value stays", () => {
	const lines = FIB.map((l) => (l === "add x0, x24, #1" ? "add x0, x24, #2" : l));
	expect(merge_value_tests_lines(lines)).toBe(lines);
});

test("merge_value_tests -- a label another jump names stays", () => {
	const lines = [...FIB, "b end_1"];
	expect(merge_value_tests_lines(lines)).toBe(lines);
});

test("merge_value_tests -- a constant arm merges into a move", () => {
	const lines = FIB.map((l) => l.replace(/^add x0, x24, #(\d)$/, "mov x0, #$1"));
	const out = code(merge_value_tests_lines(lines));
	expect(out).toContain("mov x0, x23");
	expect(out).toContain("cmp x23, #2");
});

test("merge_value_tests -- arms writing another register merge too", () => {
	// \`if n == 0 { r = a } ... if n == 1 { r = a + 1 }\` into a local held
	// in x5 rather than the return register.
	const lines = FIB.map((l) => l.replace(/^add x0, x24, #(\d)$/, "add x5, x24, #$1"));
	const out = code(merge_value_tests_lines(lines));
	expect(out).toContain("cmp x23, #2");
	expect(out).toContain("add x5, x24, x23");
	expect(out).not.toContain("add x5, x24, #1");
});

test("merge_value_tests -- arms writing different registers stay", () => {
	const lines = FIB.map((l) => (l === "add x0, x24, #1" ? "add x5, x24, #1" : l));
	expect(merge_value_tests_lines(lines)).toBe(lines);
});

test("merge_value_tests and duplicate_loop_headers -- kill switches", () => {
	set_value_tests_merge_enabled(false);
	set_loop_header_dup_enabled(false);
	try {
		expect(merge_value_tests_lines(FIB)).toBe(FIB);
		expect(duplicate_loop_headers_lines(FIB)).toBe(FIB);
	} finally {
		set_value_tests_merge_enabled(true);
		set_loop_header_dup_enabled(true);
	}
});

test("duplicate_loop_headers -- the back-edge becomes a copy of the header chain", () => {
	const out = code(duplicate_loop_headers_lines(code(merge_value_tests_lines(FIB))));
	const body = out.slice(out.indexOf("end_2:"), out.indexOf(".return_0:"));
	expect(body).toEqual([
		"end_2:",
		"sub x0, x23, #1",
		"bl f",
		"add x24, x24, x0",
		"sub x23, x23, #2",
		"mov x1, x23",
		"cmp x23, #2",
		"b.hs end_2",
		"add x0, x24, x23",
		"b .return_0",
	]);
});

test("duplicate_loop_headers -- labels inside the chain are renamed in the copy", () => {
	const lines = [
		".while_1:",
		"cbz x2, skip_1",
		"add x3, x3, #1",
		"skip_1:",
		"cmp x23, #2",
		"b.hs body_1",
		"mov x0, x3",
		"b .return_0",
		"body_1:",
		"sub x23, x23, #1",
		"b .while_1",
		".return_0:",
		"ret",
	];
	const out = code(duplicate_loop_headers_lines(lines));
	const tail = out.slice(out.indexOf("sub x23, x23, #1") + 1);
	const renamed = tail.find((l) => /^skip_1_hd\d+:$/.test(l));
	expect(renamed).toBeDefined();
	expect(tail[0]).toBe(`cbz x2, ${renamed!.slice(0, -1)}`);
	expect(tail).toContain("b.hs body_1");
	expect(tail).not.toContain("b .while_1");
	// The original chain keeps its own label.
	expect(out.filter((l) => l === "skip_1:")).toHaveLength(1);
});

test("duplicate_loop_headers -- a header testing for the exit is left to rotation", () => {
	const lines = [
		".while_1:",
		"cmp x1, x2",
		"b.ge .end_1",
		"add x1, x1, #1",
		"b .while_1",
		".end_1:",
		"ret",
	];
	expect(duplicate_loop_headers_lines(lines)).toBe(lines);
});
