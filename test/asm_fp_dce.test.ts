import fs from "node:fs";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { eliminate_dead_fp_values, set_fp_dce_enabled } from "../src/build_aarch64/asm_fp_dce";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import { get_library } from "../src/lib";
import parse from "../src/parse";

/**
 * Dead FP-value and dead frame-store elimination (PERFORMANCE §7 item 16):
 * whole-function liveness over the FP registers and the private frame's
 * slots deletes pinned-float home-slot syncs, never-read lane syncs, and
 * folds the d0 staging copies.
 */

function run(asm: string[]): string[] {
	const out = eliminate_dead_fp_values(asm.join("\n"));
	expect(validate_asm(out)).toEqual([]);
	return out.split("\n").filter((l) => l.trim() !== "");
}

const PROLOGUE = [
	"f:",
	"stp x29, x30, [sp, #-16]!",
	"str d8, [sp, #-16]!",
	"sub sp, sp, #32",
	"mov x29, sp",
];
const EPILOGUE = ["add sp, sp, #32", "ldr d8, [sp], #16", "ldp x29, x30, [sp], #16", "ret"];

test("home-slot syncs of a pinned float die: prologue load, exit store", () => {
	const out = run([
		...PROLOGUE,
		"ldr d24, [x29, #8]",
		"mov x0, #0",
		".while_0:",
		"cmp x0, #4",
		"b.ge .end_while_0",
		"ldr d24, [x1, #16]",
		"fadd d0, d24, d24",
		"str d0, [x1, #24]",
		"add x0, x0, #1",
		"b .while_0",
		".end_while_0:",
		"str d24, [x29, #8]",
		...EPILOGUE,
	]);
	const text = out.join("\n");
	expect(text).not.toContain("ldr d24, [x29, #8]");
	expect(text).not.toContain("str d24, [x29, #8]");
	// The real work stays.
	expect(text).toContain("ldr d24, [x1, #16]");
	expect(text).toContain("str d0, [x1, #24]");
});

test("a never-read lane sync dies with its extract", () => {
	const out = run([
		...PROLOGUE,
		"ldur q10, [x1, #8]",
		"mov d0, v10.d[1]",
		"str d0, [x29, #16]",
		"fadd v10.2d, v10.2d, v10.2d",
		"stur q10, [x1, #8]",
		// d0 is the return register: redefine it so the extract is dead.
		"ldr d0, [x2]",
		...EPILOGUE,
	]);
	const text = out.join("\n");
	expect(text).not.toContain("mov d0, v10.d[1]");
	expect(text).not.toContain("str d0, [x29, #16]");
	expect(text).toContain("stur q10, [x1, #8]");
});

test("a slot read around the loop back-edge keeps its store", () => {
	const out = run([
		...PROLOGUE,
		"mov x0, #0",
		".while_0:",
		"cmp x0, #4",
		"b.ge .end_while_0",
		"ldr d1, [x29, #16]",
		"fadd d1, d1, d1",
		"str d1, [x1]",
		"fmov d2, #1.0",
		"str d2, [x29, #16]",
		"add x0, x0, #1",
		"b .while_0",
		".end_while_0:",
		...EPILOGUE,
	]);
	expect(out).toContain("str d2, [x29, #16]");
	expect(out).toContain("fmov d2, #1.0");
});

test("an escaping frame address keeps every frame store", () => {
	const out = run([
		...PROLOGUE,
		"fmov d1, #2.0",
		"str d1, [x29, #16]",
		"add x0, x29, #16",
		"bl _consume",
		...EPILOGUE,
	]);
	expect(out).toContain("str d1, [x29, #16]");
	expect(out).toContain("fmov d1, #2.0");
});

test("never-read GPR frame stores die; read ones stay", () => {
	const out = run([
		...PROLOGUE,
		"str x0, [x29, #0]",
		"str x1, [x29, #8]",
		"str xzr, [x29, #24]",
		"bl _work",
		"ldr x0, [x29, #8]",
		...EPILOGUE,
	]);
	expect(out).not.toContain("str x0, [x29, #0]");
	expect(out).not.toContain("str xzr, [x29, #24]");
	expect(out).toContain("str x1, [x29, #8]");
});

test("an escape at k keeps stores from k - 8 up and frees the slots below", () => {
	const out = run([
		...PROLOGUE,
		"str x2, [x29, #0]",
		// A stack array's length word, read as [ptr, #-8].
		"str x5, [x29, #8]",
		"str x3, [x29, #16]",
		"str x4, [x29, #24]",
		"add x0, x29, #16",
		"bl _consume",
		...EPILOGUE,
	]);
	expect(out).not.toContain("str x2, [x29, #0]");
	expect(out).toContain("str x5, [x29, #8]");
	expect(out).toContain("str x3, [x29, #16]");
	expect(out).toContain("str x4, [x29, #24]");
});

test("a frame address redefined before any read does not escape", () => {
	const out = run([
		...PROLOGUE,
		"str x2, [x29, #16]",
		"add x0, x29, #16",
		"str x1, [x29, #8]",
		"ldp x0, x1, [x29, #0]",
		"bl _consume",
		...EPILOGUE,
	]);
	expect(out).not.toContain("str x2, [x29, #16]");
	expect(out).toContain("str x1, [x29, #8]");
});

test("a function without its own frame keeps [x29] stores (the caller's frame)", () => {
	const out = run(["f:", "fmov d1, #2.0", "str d1, [x29, #16]", "ret"]);
	expect(out).toContain("str d1, [x29, #16]");
});

test("a lane insert reads its destination: the earlier def stays", () => {
	const out = run([
		...PROLOGUE,
		"ldr d1, [x2]",
		"ldr d2, [x3]",
		"mov v1.d[1], v2.d[0]",
		"str q1, [x1]",
		...EPILOGUE,
	]);
	expect(out).toContain("ldr d1, [x2]");
});

test("the return value and callee-saved registers stay live at ret", () => {
	const out = run([
		...PROLOGUE,
		"ldr d0, [x1]",
		"fmov d8, #1.0",
		"add sp, sp, #32",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	expect(out).toContain("ldr d0, [x1]");
	expect(out).toContain("fmov d8, #1.0");
});

test("call arguments stay live: d0-d7 are read by bl", () => {
	const out = run([...PROLOGUE, "fmov d3, #1.0", "bl _f", ...EPILOGUE]);
	expect(out).toContain("fmov d3, #1.0");
});

test("staging folds: ldr d0 + fmov, and the fsqrt shuttle", () => {
	const out = run([
		...PROLOGUE,
		"ldr d0, [x1, #24]",
		"fmov d28, d0",
		"fmov d0, d29",
		"fsqrt d0, d0",
		"fmov d30, d0",
		"fadd d1, d28, d30",
		"str d1, [x1]",
		...EPILOGUE,
	]);
	const text = out.join("\n");
	expect(text).toContain("ldr d28, [x1, #24]");
	// The shuttle collapses: fsqrt reads d29 directly, and its result
	// feeds the add without the d30 copy.
	expect(text).toMatch(/fsqrt (d0|d30), d29/);
	expect(text).not.toMatch(/fmov d\d+, d\d+/);
});

test("no fold when the staging register is still read", () => {
	const out = run([
		...PROLOGUE,
		"ldr d0, [x1, #24]",
		"fmov d28, d0",
		"fadd d1, d28, d0",
		"str d1, [x1]",
		...EPILOGUE,
	]);
	// d0 is still read, so the load keeps its d0 destination (the copy
	// may fold forward into the add instead).
	expect(out).toContain("ldr d0, [x1, #24]");
	expect(out.join("\n")).toMatch(/fadd d1, d0, d0|fmov d28, d0\nfadd d1, d28, d0/);
});

test("kill-switch returns the text unchanged", () => {
	const asm = [...PROLOGUE, "ldr d24, [x29, #8]", "str d24, [x29, #8]", ...EPILOGUE].join("\n");
	set_fp_dce_enabled(false);
	try {
		expect(eliminate_dead_fp_values(asm)).toBe(asm);
	} finally {
		set_fp_dce_enabled(true);
	}
});

test("nbody advance: no home-slot or lane-sync frame stores remain", () => {
	const system_lib = get_library(path.resolve("core"));
	const src = fs.readFileSync(path.resolve("bench/nomen/nbody.nm"), "utf8");
	const parsed = parse(src, system_lib, undefined, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64", optimize: true }).code;
	const advance = code.slice(code.indexOf("\nadvance:"), code.indexOf("\noffset_momentum:"));
	// A float frame store stays only for a slot the function reads back
	// (mass_i, staged once per outer iteration): none is a dead home-slot
	// or lane sync.
	for (const m of advance.matchAll(/str d\d+, \[x29, #(\d+)\]/g)) {
		expect(advance).toMatch(new RegExp(`ldr d\\d+, \\[x29, #${m[1]}\\]`));
	}
	expect(advance).not.toMatch(/ldr d0, \[x\d+, #\d+\]\n+fmov d\d+, d0\n/);
});

test("a vector copy folds into its source's def (loop-carried accumulator)", () => {
	const out = run([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		".L1:",
		"fadd v20.2d, v16.2d, v9.2d",
		"mov v16.16b, v20.16b",
		"subs x0, x0, #1",
		"b.ne .L1",
		"str q16, [x1]",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	expect(out).toContain("fadd v16.2d, v16.2d, v9.2d");
	expect(out).not.toContain("mov v16.16b, v20.16b");
});

test("vector copy folding renames only the reads of a line that redefines the source", () => {
	const out = run([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"fadd v20.2d, v17.2d, v9.2d",
		"mov v16.16b, v20.16b",
		"fmul v20.2d, v20.2d, v18.2d",
		"str q20, [x0]",
		"str q16, [x1]",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	expect(out).toContain("fadd v16.2d, v17.2d, v9.2d");
	expect(out).toContain("fmul v20.2d, v16.2d, v18.2d");
	expect(out).not.toContain("mov v16.16b, v20.16b");
});

test("a vector copy stays when the source is read after the copy's dest is rewritten", () => {
	const lines = [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"fadd v20.2d, v17.2d, v9.2d",
		"mov v16.16b, v20.16b",
		"fmul v16.2d, v16.2d, v18.2d",
		"str q20, [x0]",
		"str q16, [x1]",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
	// The copy is forwarded instead: the fmul reads v20 and the copy dies.
	const out = run(lines);
	expect(out).toContain("fmul v16.2d, v20.2d, v18.2d");
	expect(out).toContain("str q20, [x0]");
	expect(out).not.toContain("mov v16.16b, v20.16b");
});

test("d4-d7 are dead at ret (no HFA returns past four members)", () => {
	const out = run([
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"fadd v4.2d, v1.2d, v2.2d",
		"fadd v3.2d, v1.2d, v2.2d",
		"ldp x29, x30, [sp], #16",
		"ret",
	]);
	expect(out).not.toContain("fadd v4.2d, v1.2d, v2.2d");
	// d3 may still carry a four-member HFA return.
	expect(out).toContain("fadd v3.2d, v1.2d, v2.2d");
});

// F4: FP frame slots ride a dead caller-saved FP register over their
// call-free live range.
const LEAF = ["f:", "stp x29, x30, [sp, #-16]!", "sub sp, sp, #32", "mov x29, sp"];
const LEAF_END = ["add sp, sp, #32", "ldp x29, x30, [sp], #16", "ret"];

test("a spilled float reloaded before any call rides v16", () => {
	const out = run([
		...LEAF,
		"ldr d0, [x0]",
		"str d0, [x29, #8]",
		"fmul d0, d0, d0",
		"ldr d2, [x29, #8]",
		"fadd d0, d0, d2",
		...LEAF_END,
	]);
	expect(out.join("\n")).not.toContain("[x29, #8]");
	expect(out.join("\n")).toMatch(/d16/);
});

test("a float slot live across a call stays in the frame", () => {
	const out = run([
		...LEAF,
		"ldr d0, [x0]",
		"str d0, [x29, #8]",
		"bl g",
		"ldr d1, [x29, #8]",
		"fadd d0, d0, d1",
		...LEAF_END,
	]);
	expect(out).toContain("str d0, [x29, #8]");
});

test("a register named on the range is skipped (lane writes kill nothing)", () => {
	const out = run([
		...LEAF,
		"ldr d0, [x0]",
		"str d0, [x29, #8]",
		"ldr d16, [x1]",
		"mov v16.d[1], v0.d[0]",
		"str q16, [x2]",
		"fmul d0, d0, d0",
		"ldr d2, [x29, #8]",
		"fadd d0, d0, d2",
		...LEAF_END,
	]);
	const text = out.join("\n");
	expect(text).not.toContain("[x29, #8]");
	expect(text).toMatch(/fmov d17, d0|d17/);
	expect(text).toContain("mov v16.d[1], v0.d[0]");
});

test("a GPR-staged float slot converts through fmov", () => {
	const out = run([
		...LEAF,
		"ldr d0, [x0]",
		"fmov x3, d0",
		"str x3, [x29, #8]",
		"fmul d0, d0, d0",
		"ldr d1, [x29, #8]",
		"fadd d0, d0, d1",
		...LEAF_END,
	]);
	expect(out.join("\n")).not.toContain("[x29, #8]");
});

test("a float slot read before any store stays", () => {
	const out = run([
		...LEAF,
		"ldr d1, [x29, #8]",
		"fadd d1, d1, d1",
		"str d1, [x29, #8]",
		"ldr d0, [x29, #8]",
		...LEAF_END,
	]);
	expect(out).toContain("ldr d1, [x29, #8]");
});

// F5/F6: memory forwarding and dead stores over same-identity bases.
const FN = ["f:", "stp x29, x30, [sp, #-16]!", "mov x29, sp"];
const FN_END = ["ldp x29, x30, [sp], #16", "ret"];

test("a reload through a copied base forwards the stored register", () => {
	const out = run([
		...FN,
		"str d1, [x0, #8]",
		"mov x3, x0",
		"ldr d2, [x3, #8]",
		"fadd d0, d2, d2",
		...FN_END,
	]);
	expect(out).toContain("fmov d2, d1");
	expect(out).not.toContain("ldr d2, [x3, #8]");
});

test("a reload through an offset base forwards the stored register", () => {
	const out = run([
		...FN,
		"str d1, [x0, #8]",
		"add x3, x0, #8",
		"ldr d2, [x3]",
		"fadd d0, d2, d2",
		...FN_END,
	]);
	expect(out).toContain("fmov d2, d1");
});

test("a store through an unrelated base blocks forwarding", () => {
	const out = run([
		...FN,
		"str d1, [x0, #8]",
		"str d3, [x5]",
		"ldr d2, [x0, #8]",
		"fadd d0, d2, d2",
		...FN_END,
	]);
	expect(out).toContain("ldr d2, [x0, #8]");
});

test("a store overwritten before any overlapping read dies", () => {
	const out = run([
		...FN,
		"str d1, [x0, #8]",
		"ldr d4, [x0, #16]",
		"str d2, [x0, #8]",
		"fadd d0, d4, d4",
		...FN_END,
	]);
	expect(out).not.toContain("str d1, [x0, #8]");
	expect(out).toContain("str d2, [x0, #8]");
});

test("a store read back before the overwrite forwards, then dies", () => {
	const out = run([
		...FN,
		"str d1, [x0, #8]",
		"ldr d4, [x0, #8]",
		"str d2, [x0, #8]",
		"fadd d0, d4, d4",
		...FN_END,
	]);
	expect(out).toContain("fmov d4, d1");
	expect(out).not.toContain("str d1, [x0, #8]");
});

test("a call between two stores keeps the first", () => {
	const out = run([...FN, "str d1, [x0, #8]", "bl g", "str d2, [x0, #8]", ...FN_END]);
	expect(out).toContain("str d1, [x0, #8]");
});
