import { afterEach, expect, test } from "vite-plus/test";

import {
	drop_leaf_frames_lines,
	drop_self_moves_lines,
} from "../src/build_aarch64/asm_leaf_param_regs";
import { set_tail_targets, tail_targets } from "../src/build_aarch64/asm_liveness";
import { tail_calls_lines } from "../src/build_aarch64/asm_tail_calls";
import build_and_check_output from "./build_and_check_output";

// A call followed only by the epilogue becomes the epilogue and a jump
// (asm_tail_calls.ts); a call-free function with no frame slot left drops
// its frame (asm_leaf_param_regs.ts drop_leaf_frames_lines).

afterEach(() => set_tail_targets(new Set()));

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

test("frameless leaves -- a frame slot, a call or an FP save keeps the frame", () => {
	const slot = caller(["str x0, [x29, #8]"]);
	expect(drop_leaf_frames_lines(slot)).toBe(slot);
	const call = caller(["bl g"]);
	expect(drop_leaf_frames_lines(call)).toBe(call);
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
