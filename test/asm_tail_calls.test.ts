import { afterEach, expect, test } from "vite-plus/test";

import {
	drop_leaf_frames_lines,
	drop_self_moves_lines,
} from "../src/build_aarch64/asm_leaf_param_regs";
import {
	register_foreign_arg_reads,
	reset_foreign_arg_reads,
	set_tail_targets,
	tail_targets,
} from "../src/build_aarch64/asm_liveness";
import { tail_calls_lines } from "../src/build_aarch64/asm_tail_calls";
import build_and_check_output from "./build_and_check_output";

// A call followed only by the epilogue becomes the epilogue and a jump
// (asm_tail_calls.ts); a call-free function with no frame slot left drops
// its frame (asm_leaf_param_regs.ts drop_leaf_frames_lines).

afterEach(() => {
	set_tail_targets(new Set());
	reset_foreign_arg_reads();
});

const CALLEE = [".p2align 2", "g:", "ret"];

function caller(body: string[]): string[] {
	return [
		".p2align 2",
		".globl f",
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"mov x19, x0",
		"sub sp, sp, #32",
		"mov x29, sp",
		...body,
		"L.return_f:",
		"add sp, sp, #32",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
		...CALLEE,
	];
}

const code = (lines: string[]): string[] => lines.flatMap((l) => l.split("\n")).filter((l) => l);

test("tail calls -- a call followed by the epilogue becomes the epilogue and a jump", () => {
	const out = code(tail_calls_lines(caller(["mov x0, x19", "bl g"])));
	const at = out.indexOf("b g");
	expect(at).toBeGreaterThan(0);
	expect(out.slice(at - 3, at)).toEqual([
		"add sp, sp, #32",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
	]);
	expect(out).not.toContain("bl g");
	expect(tail_targets().has("g")).toBe(true);
});

test("tail calls -- through a jump to the return label", () => {
	const out = code(tail_calls_lines(caller(["bl g", "b L.return_f", "mov x0, #1"])));
	expect(out).toContain("b g");
});

test("tail calls -- work after the call keeps it", () => {
	const lines = caller(["bl g", "mov x0, #0"]);
	expect(tail_calls_lines(lines)).toBe(lines);
});

test("tail calls -- a frame address or a stack argument keeps the call", () => {
	const addr = caller(["add x1, x29, #8", "bl g"]);
	expect(tail_calls_lines(addr)).toBe(addr);
	const stack_arg = caller(["str x9, [sp, #0]", "bl g"]);
	expect(tail_calls_lines(stack_arg)).toBe(stack_arg);
});

test("tail calls -- a callee outside the module keeps the call", () => {
	const lines = caller(["bl _malloc"]);
	expect(tail_calls_lines(lines)).toBe(lines);
});

test("frameless leaves -- a slot-free leaf drops its frame and renames its park", () => {
	const lines = code(tail_calls_lines(caller(["ldr x0, [x19, #8]", "cbz x0, L.return_f", "bl g"])));
	const out = code(drop_leaf_frames_lines(lines));
	const f = out.slice(out.indexOf("f:"), out.indexOf("g:"));
	expect(f.join("\n")).not.toMatch(/x29|x30|sp|x19/);
	// x0–x8 are no spares in a function that tail-calls: the callee may read
	// one it passes through unnamed.
	expect(f).toContain("mov x15, x0");
	expect(f).toContain("ldr x0, [x15, #8]");
	expect(f).toContain("b g");
	expect(f).toContain("ret");
});

// A frameless tail-calling leaf whose callee is `g2`, with `g2`'s body given.
function with_callee(callee: string[]): string[] {
	const lines = [
		".p2align 2",
		".globl f",
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"mov x19, x0",
		"mov x29, sp",
		"mov x15, #1",
		"mov x14, #1",
		"mov x13, #1",
		"mov x12, #1",
		"mov x11, #1",
		"mov x10, #1",
		"mov x9, #1",
		"mov x16, #1",
		"mov x17, #1",
		"mov x0, x19",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"b g2",
		".p2align 2",
		"g2:",
		...callee,
	];
	tail_targets().add("g2");
	return code(drop_leaf_frames_lines(lines));
}

test("frameless leaves -- an argument register the callee never reads is a spare", () => {
	// x9–x17 are taken; g2 reads only x0, so x7 (the first argument-register
	// spare) may park \`self\`.
	const out = with_callee(["add x0, x0, #1", "ret"]);
	expect(out).toContain("mov x7, x0");
	expect(out.join("\n")).not.toMatch(/x19|x29/);
});

test("frameless leaves -- an argument the callee passes on stays reserved", () => {
	// g2 hands x0–x7 to a foreign symbol: f might pass them through unnamed,
	// so they are no spares, but x8 is.
	register_foreign_arg_reads("_ext", ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7"]);
	expect(with_callee(["bl _ext", "ret"])).toContain("mov x8, x0");
	// An unknown outside callee reads every argument register: no spare left.
	reset_foreign_arg_reads();
	expect(with_callee(["bl _unknown", "ret"])).toContain("str x19, [sp, #-16]!");
});

test("frameless leaves -- a frame slot, a call or an FP save keeps the frame", () => {
	const slot = caller(["str x0, [x29, #8]"]);
	expect(drop_leaf_frames_lines(slot)).toBe(slot);
	const call = caller(["bl g"]);
	expect(drop_leaf_frames_lines(call)).toBe(call);
});

test("frameless leaves -- an epilogue past a mid-body .p2align goes with the rest", () => {
	// The early exit's block sits past a `.p2align`: dropping the frame on
	// the fall-through path only would pop an unpushed record on this one.
	const lines = [
		".p2align 2",
		".globl f",
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"cbz x0, Lskip_f",
		"add x0, x0, #1",
		"ldp x29, x30, [sp], #16",
		"ret",
		".p2align 4",
		"Lskip_f:",
		"mov x0, #7",
		"ldp x29, x30, [sp], #16",
		"ret",
		...CALLEE,
	];
	const out = code(drop_leaf_frames_lines(lines));
	expect(out.join("\n")).not.toMatch(/x29|x30|sp/);
	expect(out).toContain("Lskip_f:");
	// A loop header aligned mid-body is entered by fall-through.
	const loop = [
		".p2align 2",
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"mov x1, #0",
		".p2align 4",
		"Lloop_f:",
		"add x1, x1, #1",
		"cmp x1, x0",
		"b.lt Lloop_f",
		"mov x0, x1",
		"ldp x29, x30, [sp], #16",
		"ret",
		...CALLEE,
	];
	expect(code(drop_leaf_frames_lines(loop)).join("\n")).not.toMatch(/x29|x30|sp/);
	// A call past the `.p2align` keeps the frame.
	const call = lines.slice();
	call.splice(call.indexOf("mov x0, #7") + 1, 0, "bl g");
	expect(drop_leaf_frames_lines(call)).toBe(call);
});

test("tail calls -- a frame escape past a mid-body .p2align keeps the call", () => {
	// The branch past the `.p2align` hands `bl g` a frame address: the frame
	// must outlive the call.
	const lines = [
		".p2align 2",
		".globl f",
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"sub sp, sp, #32",
		"mov x29, sp",
		"cbz x0, Lesc_f",
		"Lcall_f:",
		"bl g",
		"add sp, sp, #32",
		"ldp x29, x30, [sp], #16",
		"ret",
		".p2align 4",
		"Lesc_f:",
		"add x0, x29, #8",
		"b Lcall_f",
		...CALLEE,
	];
	expect(tail_calls_lines(lines)).toBe(lines);
	expect(tail_targets().has("g")).toBe(false);
});

test("frameless leaves -- a callee's argument read past a mid-body .p2align counts", () => {
	// g2 reads x7 only on the path past its `.p2align`: x7 is no spare.
	const out = with_callee([
		"cbz x0, Lfar_g2",
		"add x0, x0, #1",
		"ret",
		".p2align 4",
		"Lfar_g2:",
		"mov x0, x7",
		"ret",
	]);
	expect(out).not.toContain("mov x7, x0");
	expect(out).toContain("mov x6, x0");
});

test("self moves -- a 64-bit self-move goes, a 32-bit one zero-extends and stays", () => {
	expect(code(drop_self_moves_lines(["mov x3, x3", "mov w3, w3", "mov x3, x4"]))).toEqual([
		"mov w3, w3",
		"mov x3, x4",
	]);
});

test("tail calls -- a map's hit and miss paths both count", async () => {
	await build_and_check_output(
		`
func bump = (ref Map<int, int> m, int k) {
	m.add(k, 1)
}

var m = Map<int, int>()
var i = 0
while i < 1000; i += 1 {
	bump(ref m, i % 37)
}
Console.write("\\{m.length} \\{m.get(0)} \\{m.get(36)}")
`,
		"asm_tail_calls_map",
		"37 28 27",
	);
});
