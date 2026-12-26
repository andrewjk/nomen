import { expect, test, describe } from "vite-plus/test";

import build from "../src/build";
import { fold_address_arithmetic } from "../src/build_aarch64/asm_addr_fold";
import { arith_fuse_lines } from "../src/build_aarch64/asm_arith_fuse";
import { branch_cinc_lines } from "../src/build_aarch64/asm_branch_cinc";
import { invert_branch_over_branch_lines } from "../src/build_aarch64/asm_branch_invert";
import { keep_call_slots_in_registers } from "../src/build_aarch64/asm_call_slot_regs";
import { fold_constant_indexes_lines } from "../src/build_aarch64/asm_const_index";
import { copy_fold_lines } from "../src/build_aarch64/asm_copy_fold";
import {
	eliminate_dead_cycle_moves_lines,
	eliminate_dead_cycle_moves,
	set_cycle_dead_moves_enabled,
	set_function_dead_moves_enabled,
} from "../src/build_aarch64/asm_cycle_dead_moves";
import {
	drop_dead_frames_lines,
	set_dead_frame_drop_enabled,
} from "../src/build_aarch64/asm_dead_frame";
import { drop_dead_labels_lines } from "../src/build_aarch64/asm_dead_labels.ts";
import { global_copy_prop_lines } from "../src/build_aarch64/asm_global_copy_prop";
import { remove_inline_rebinds_lines } from "../src/build_aarch64/asm_inline_rebind";
import { localize_labels } from "../src/build_aarch64/asm_local_labels.ts";
import { optimize_float_forwarding_lines } from "../src/build_aarch64/asm_opt";
import { pair_stores_lines, set_pair_stores_enabled } from "../src/build_aarch64/asm_pair_stores";
import { validate_asm, validate_stack_balance } from "../src/build_aarch64/lift_asm";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw } from "./parse_with_imports";

describe("asm_addr_fold", () => {
	// Address arithmetic folds into the access's addressing mode: a field
	// address `add` feeding a load that overwrites it, and a scaled index
	// `lsl` + `add` feeding a zero-offset access.

	function fold(lines: string[]): string[] {
		const out = fold_address_arithmetic(lines.join("\n"));
		expect(validate_asm(out)).toEqual([]);
		return out.split("\n").filter((l) => l.trim() !== "");
	}

	test("a field address feeding its own load folds into the offset", () => {
		const out = fold(["f:", "add x0, x19, #40", "ldr x2, [x29, #8]", "ldr x0, [x0, #8]", "ret"]);
		expect(out).toContain("ldr x0, [x19, #48]");
		expect(out).not.toContain("add x0, x19, #40");
	});

	test("a field address still used after the load stays", () => {
		const lines = ["f:", "add x0, x19, #40", "ldr x1, [x0, #8]", "mov x2, x0", "ret"];
		expect(fold(lines)).toEqual(lines);
	});

	test("a base redefined between the add and the load blocks the fold", () => {
		const lines = ["f:", "add x0, x19, #40", "mov x19, x3", "ldr x0, [x0, #8]", "ret"];
		expect(fold(lines)).toEqual(lines);
	});

	test("a register copy feeding an access folds like a zero-offset add", () => {
		const out = fold([
			"f:",
			"mov x0, x19",
			"ldr x2, [x19, #16]",
			"str x2, [x0, #8]",
			"mov x0, #0",
			"ret",
		]);
		expect(out).toContain("str x2, [x19, #8]");
		expect(out).not.toContain("mov x0, x19");
	});

	test("a register copy still read after the access stays", () => {
		const lines = ["f:", "mov x0, x19", "str x2, [x0, #8]", "mov x1, x0", "ret"];
		expect(fold(lines)).toEqual(lines);
	});

	test("a frame-pointer copy is left alone", () => {
		const lines = ["f:", "mov x0, x29", "str x2, [x0, #8]", "mov x0, #0", "ret"];
		expect(fold(lines)).toEqual(lines);
	});

	test("a scaled index feeding a zero-offset access folds into the address", () => {
		const out = fold([
			"f:",
			"ldr x0, [x19, #48]",
			"lsl x1, x25, #3",
			"add x0, x0, x1",
			"ldr x0, [x0]",
			"mov x1, #0",
			"ret",
		]);
		expect(out).toContain("ldr x0, [x0, x25, lsl #3]");
		expect(out).not.toContain("lsl x1, x25, #3");
		expect(out).not.toContain("add x0, x0, x1");
	});

	test("a 4-byte access takes a shift of 2", () => {
		const out = fold([
			"f:",
			"lsl x3, x4, #2",
			"add x5, x6, x3",
			"ldr w0, [x5]",
			"mov x3, #0",
			"ret",
		]);
		expect(out).toContain("ldr w0, [x6, x4, lsl #2]");
	});

	test("a mismatched shift, a live scaled index, or an in-place lsl stays", () => {
		const mismatch = ["f:", "lsl x1, x2, #3", "add x0, x0, x1", "ldr w0, [x0]", "ret"];
		expect(fold(mismatch)).toEqual(mismatch);
		// x1 is read after: the lsl stays, but the add+load still fold.
		const live = fold([
			"f:",
			"lsl x1, x2, #3",
			"add x0, x0, x1",
			"ldr x0, [x0]",
			"add x0, x0, x1",
			"ret",
		]);
		expect(live).toContain("lsl x1, x2, #3");
		expect(live).toContain("ldr x0, [x0, x2, lsl #3]");
		const in_place = ["f:", "lsl x1, x1, #3", "add x0, x0, x1", "ldr x0, [x0]", "ret"];
		expect(fold(in_place)).toEqual(in_place);
	});

	test("an access into another register folds when the address dies", () => {
		const out = fold([
			"f:",
			"add x0, x5, #16",
			"mov x1, x20",
			"ldr x8, [x0, #8]",
			"mov x0, #0",
			"ret",
		]);
		expect(out).toContain("ldr x8, [x5, #24]");
		expect(out).not.toContain("add x0, x5, #16");
		const st = fold(["f:", "add x0, x19, #40", "str x2, [x0, #8]", "mov x0, #0", "ret"]);
		expect(st).toContain("str x2, [x19, #48]");
		const live = ["f:", "add x0, x5, #16", "ldr x8, [x0, #8]", "ldr x9, [x0, #16]", "ret"];
		expect(fold(live)).toEqual(live);
	});

	test("an address the next instruction overwrites unread is dropped", () => {
		const out = fold(["f:", "add x0, x29, #16", "ldr x0, [x29, #16]", "ret"]);
		expect(out).toEqual(["f:", "ldr x0, [x29, #16]", "ret"]);
		const reads = ["f:", "add x0, x29, #16", "ldr x0, [x0]", "ret"];
		expect(fold(reads)).toEqual(reads);
		const label = ["f:", "add x0, x29, #16", "L1:", "ldr x0, [x29, #16]", "ret"];
		expect(fold(label)).toEqual(label);
		const wb = ["f:", "add x0, x29, #16", "ldr x0, [x1], #8", "ret"];
		// Write-back forms are left alone (conservative).
		expect(fold(wb)).toEqual(wb);
	});
});

describe("asm_arith_fuse", () => {
	const batch = output_batch("asm_arith_fuse");

	function fuse(lines: string[]): string[] {
		return arith_fuse_lines(lines).filter((l) => l.trim() !== "");
	}

	function cinc(lines: string[]): string[] {
		return branch_cinc_lines(lines).filter((l) => l.trim() !== "");
	}

	test("a right shift then a low mask is a ubfx", () => {
		expect(fuse(["asr x0, x0, #8", "and x0, x0, #255", "ret"])).toEqual([
			"ubfx x0, x0, #8, #8",
			"ret",
		]);
		expect(fuse(["lsr x1, x2, #4", "and x0, x1, #0xf", "mov x1, #0", "ret"])).toEqual([
			"ubfx x0, x2, #4, #4",
			"mov x1, #0",
			"ret",
		]);
	});

	test("a ubfx needs the shifted value dead and the field inside 64 bits", () => {
		const live = ["lsr x1, x2, #4", "and x0, x1, #15", "add x0, x0, x1", "ret"];
		expect(fuse(live)).toEqual(live);
		const wide = ["lsr x0, x0, #60", "and x0, x0, #255", "ret"];
		expect(fuse(wide)).toEqual(wide);
		const not_low = ["lsr x0, x0, #4", "and x0, x0, #6", "ret"];
		expect(fuse(not_low)).toEqual(not_low);
	});

	test("a product added or subtracted once is a madd or msub", () => {
		expect(fuse(["mul x0, x1, x0", "add x5, x5, x0", "mov x0, x5", "ret"])).toEqual([
			"madd x5, x1, x0, x5",
			"mov x0, x5",
			"ret",
		]);
		expect(fuse(["mul x0, x1, x2", "add x0, x0, x3", "ret"])).toEqual([
			"madd x0, x1, x2, x3",
			"ret",
		]);
		expect(fuse(["mul x0, x1, x2", "sub x3, x4, x0", "mov x0, #1", "ret"])).toEqual([
			"msub x3, x1, x2, x4",
			"mov x0, #1",
			"ret",
		]);
	});

	test("constant loads into other registers may sit between the mul and the add", () => {
		// An LCG step: the addend's constant is loaded after the multiply.
		expect(
			fuse(["mul x0, x0, x24", "mov x2, #12345", "add x0, x0, x2", "and x24, x0, #255", "ret"]),
		).toEqual(["mov x2, #12345", "madd x0, x0, x24, x2", "and x24, x0, #255", "ret"]);
		expect(
			fuse(["mul x0, x1, x2", "movz x3, #1", "movk x3, #2, lsl #16", "add x0, x0, x3", "ret"]),
		).toEqual(["movz x3, #1", "movk x3, #2, lsl #16", "madd x0, x1, x2, x3", "ret"]);
		// A load into a multiply source or the product blocks the fusion.
		const src = ["mul x0, x1, x2", "mov x1, #7", "add x0, x0, x1", "ret"];
		expect(fuse(src)).toEqual(src);
		const prod = ["mul x0, x1, x2", "mov x0, #7", "add x3, x3, x0", "ret"];
		expect(fuse(prod)).toEqual(prod);
	});

	test("the product minus something is not an msub", () => {
		const lines = ["mul x0, x1, x2", "sub x3, x0, x4", "mov x0, #1", "ret"];
		expect(fuse(lines)).toEqual(lines);
	});

	test("a product read again keeps its mul", () => {
		const lines = ["mul x0, x1, x2", "add x5, x5, x0", "ret"];
		expect(fuse(lines)).toEqual(lines);
	});

	test("a multiply by 2^k, 2^k + 1 or 2^k - 1 needs no mul", () => {
		expect(fuse(["mov x0, #33", "mul x1, x13, x0", "mov x0, #0", "ret"])).toEqual([
			"add x1, x13, x13, lsl #5",
			"mov x0, #0",
			"ret",
		]);
		expect(fuse(["mov x2, #8", "mul x0, x2, x3", "ret"])).toEqual(["lsl x0, x3, #3", "ret"]);
		expect(fuse(["mov x2, #31", "mul x0, x3, x2", "mov x2, #0", "ret"])).toEqual([
			"lsl x0, x3, #5",
			"sub x0, x0, x3",
			"mov x2, #0",
			"ret",
		]);
		// The constant still read afterwards stays in its register.
		expect(fuse(["mov x2, #9", "mul x0, x3, x2", "add x0, x0, x2", "ret"])).toEqual([
			"mov x2, #9",
			"add x0, x3, x3, lsl #3",
			"add x0, x0, x2",
			"ret",
		]);
		// 2^k - 1 overwrites the destination before the source is read again.
		const in_place = ["mov x2, #7", "mul x3, x3, x2", "mov x2, #0", "ret"];
		expect(fuse(in_place)).toEqual(in_place);
		const other = ["mov x2, #10", "mul x0, x3, x2", "mov x2, #0", "ret"];
		expect(fuse(other)).toEqual(other);
	});

	test("a conditional branch around one increment is a cinc", () => {
		expect(cinc(["cmp x1, #10", "b.hi L1", "add x16, x16, #1", "L1:", "ret"])).toEqual([
			"cmp x1, #10",
			"cinc x16, x16, ls",
			"L1:",
			"ret",
		]);
		expect(cinc(["cmp x1, x2", "bge L1", "add x3, x3, #1", "L0:", "L1:", "ret"])).toEqual([
			"cmp x1, x2",
			"cinc x3, x3, lt",
			"L0:",
			"L1:",
			"ret",
		]);
	});

	test("zero and bit tests take a compare when the flags are dead", () => {
		expect(cinc(["cbz x0, L1", "add x2, x2, #1", "L1:", "ret"])).toEqual([
			"cmp x0, #0",
			"cinc x2, x2, ne",
			"L1:",
			"ret",
		]);
		expect(cinc(["tbnz x0, #3, L1", "add x2, x2, #1", "L1:", "ret"])).toEqual([
			"tst x0, #8",
			"cinc x2, x2, eq",
			"L1:",
			"ret",
		]);
		const flags_live = [
			"cmp x5, x6",
			"cbz x0, L1",
			"add x2, x2, #1",
			"L1:",
			"b.lt L0",
			"L0:",
			"ret",
		];
		expect(cinc(flags_live)).toEqual(flags_live);
	});

	test("a short sum under a compare of two registers is worked out either way", () => {
		const sum = (compare: string): string[] => [
			compare,
			"b.le L1",
			"sub x0, x1, x0",
			"add x5, x5, x0",
			"L1:",
			"mov x0, x5",
			"ret",
		];
		expect(cinc(sum("cmp x1, x0"))).toEqual([
			"cmp x1, x0",
			"sub x0, x1, x0",
			"add x15, x5, x0",
			"csel x5, x15, x5, gt",
			"L1:",
			"mov x0, x5",
			"ret",
		]);
		expect(cinc(sum("cmp x1, #9"))).toEqual(sum("cmp x1, #9"));
		// x0 is read after the label: its sum can't be worked out for nothing.
		const read = sum("cmp x1, x0").map((l) => (l === "mov x0, x5" ? "add x0, x0, x5" : l));
		expect(cinc(read)).toEqual(read);
	});

	test("anything but one instruction or a sum before the label keeps the branch", () => {
		const two = ["b.eq L1", "add x2, x2, #1", "add x3, x3, #1", "L1:", "ret"];
		expect(cinc(two)).toEqual(two);
		const other = ["b.eq L1", "add x2, x3, #1", "L1:", "ret"];
		expect(cinc(other)).toEqual(["csinc x2, x2, x3, eq", "L1:", "ret"]);
		const elsewhere = ["b.eq L2", "add x2, x2, #1", "L1:", "ret", "L2:", "ret"];
		expect(cinc(elsewhere)).toEqual(elsewhere);
	});

	const LOOPS = `
import System

func dot = (int[] a, int[] b, out int) {
	var t = 0
	if a.length == b.length {
		for i of 0..a.length {
			t += a.at(i) * b.at(i)
		}
	}
	return t
}

func bytes = (int[] a, out int) {
	var t = 0
	for i of 0..a.length {
		t += (a.at(i) >> 8) & 255
	}
	return t
}

func in_range = (int[] a, out int) {
	var n = 0
	for i of 0..a.length {
		const v = a.at(i)
		if v >= 100 && v <= 600 {
			n += 1
		}
	}
	return n
}

func hash = (string s, out int) {
	var h = 5381
	for i of 0..s.length {
		h = h * 33 + (s.at(i) as int)
	}
	return h
}

pub func main = (Init init) {
	const a = [init.argc * 50, 300, 1000, 2047, 601, 600, -5]
	Console.write_line("\\{dot(a, a)} \\{bytes(a)} \\{in_range(a)} \\{hash("abc")}")
}
`;

	test("the loop kernels take the fused forms in a release build", () => {
		const parsed = parse_raw(LOOPS, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64", optimize: true }).code;
		expect(code).toMatch(/madd x\d+, x\d+, x\d+, x\d+/);
		expect(code).toMatch(/ubfx x\d+, x\d+, #8, #8/);
		expect(code).toMatch(/cinc x\d+, x\d+, ls/);
		expect(code).toMatch(/add x\d+, x\d+, x\d+, lsl #5/);
	});

	batch.test(
		"the loop kernels compute the same values",
		LOOPS,
		"asm_arith_fuse",
		"6003935 270 2 193485963\n",
		{ raw: true },
	);
});

describe("asm_balance", () => {
	/**
	 * Stack-balance validation (the deferred ASM_PLAN phase-1 check, now landed
	 * as per-block sp dataflow): every function's sp must return to its entry
	 * value at each `ret`. Diamond joins with unequal path deltas become UNKNOWN
	 * (never error) — the classic epilogue-diamond pattern stays clean while
	 * straight-line imbalance fails loudly.
	 */

	function balance(code: string): string[] {
		return validate_stack_balance(code).map((e) => e.message);
	}

	function offset_of(messages: string[]): number {
		expect(messages.length).toBeGreaterThan(0);
		const m = /offset (-?\d+)/.exec(messages[0]);
		expect(m).not.toBeNull();
		return Number(m![1]);
	}

	test("balanced straight-line function is clean", () => {
		expect(
			balance(`
f:
	stp x29, x30, [sp, #-16]!
	str x19, [sp, #-16]!
	sub sp, sp, #32
	add sp, sp, #32
	ldr x19, [sp], #16
	ldp x29, x30, [sp], #16
	ret
`),
		).toEqual([]);
	});

	test("missing pop is reported with the sp offset at ret", () => {
		const msgs = balance(
			`
f:
	stp x29, x30, [sp, #-16]!
	str x19, [sp, #-16]!
	ldp x29, x30, [sp], #16
	ret
`,
		);
		expect(offset_of(msgs)).toBe(-16);
	});

	test("unbalanced early ret is reported", () => {
		const msgs = balance(
			`
f:
	stp x29, x30, [sp, #-16]!
	cbz x0, .slow
	str x19, [sp, #-16]!
	ret
.slow:
	ldp x29, x30, [sp], #16
	ret
`,
		);
		expect(offset_of(msgs)).toBe(-32);
	});

	test("diamond with equal path deltas is clean", () => {
		expect(
			balance(`
f:
	stp x29, x30, [sp, #-16]!
	cbz x0, .else
	sub sp, sp, #32
	add sp, sp, #32
	b .epi
.else:
	sub sp, sp, #32
	add sp, sp, #32
.epi:
	ldp x29, x30, [sp], #16
	ret
`),
		).toEqual([]);
	});

	test("diamond with unequal join deltas becomes unknown, never a false positive", () => {
		// The bool_to_string shape: one path reaches the epilogue with an extra
		// adjustment — the join is unknown and the ret is NOT reported.
		expect(
			balance(`
f:
	stp x29, x30, [sp, #-16]!
	cbz x0, .else
	sub sp, sp, #32
	b .epi
.else:
	sub sp, sp, #32
	add sp, sp, #32
.epi:
	add sp, sp, #32
	ldp x29, x30, [sp], #16
	ret
`),
		).toEqual([]);
	});

	test("numeric local labels (1: / b.hs 1f) resolve forward and stay clean", () => {
		expect(
			balance(`
f:
	stp x29, x30, [sp, #-16]!
	cmp x0, #1
	b.hs 1f
	ldp x29, x30, [sp], #16
	ret
1:
	ldp x29, x30, [sp], #16
	ret
`),
		).toEqual([]);
	});

	test("numeric local label balance: an imbalanced taken path fails loudly", () => {
		// The `1:` path double-pops — resolution of `1f` must FEED the dataflow
		// (an unresolved target would leave the block unreached and silent).
		const messages = balance(
			`
f:
	stp x29, x30, [sp, #-16]!
	cmp x0, #1
	b.hs 1f
	ldp x29, x30, [sp], #16
	ret
1:
	ldr x19, [sp], #16
	ldp x29, x30, [sp], #16
	ret
`,
		);
		expect(messages.length).toBe(1);
		expect(messages[0]).toContain("unbalanced stack: sp offset 16 at ret");
	});

	test("mov sp, xN poisons the delta and is never reported", () => {
		expect(
			balance(`
f:
	mov sp, x9
	ret
`),
		).toEqual([]);
	});

	test("bl preserves sp (the callee rebalances under the ABI)", () => {
		expect(
			balance(`
f:
	stp x29, x30, [sp, #-16]!
	bl something
	ldp x29, x30, [sp], #16
	ret
`),
		).toEqual([]);
	});

	test("br x17 tail-jump ends propagation without a check", () => {
		expect(
			balance(`
f:
	stp x29, x30, [sp, #-16]!
	bl prep
	ldp x29, x30, [sp], #16
	br x17
`),
		).toEqual([]);
	});

	test("a duplicated entry label starts a fresh root, not the stub's delta", () => {
		// The parse_with_imports shape: a user TU whose text opens with the
		// wrapper's no-arg `_main` stub (prologue, no frame, no ret — it falls
		// through) followed by the user's own `_main` with the real frame. The
		// second entry must re-root at delta 0 instead of inheriting the stub's
		// `stp …, [sp, #-16]!` through the fall-through edge (which reported
		// the real entry's ret at `sp offset -16`).
		expect(
			balance(`
.p2align 2
.globl _main
_main:
	stp x29, x30, [sp, #-16]!
	// no stack needed
	mov x29, sp
.p2align 2
.globl _main
_main:
	stp x29, x30, [sp, #-16]!
	sub sp, sp, #16
	mov x29, sp
	mov x0, #42
	str x0, [x29, #0]
.return_1:
	bl _nomen_audit_check
	mov x0, #0
	add sp, sp, #16
	ldp x29, x30, [sp], #16
	ret
.return_0:
	bl _nomen_audit_check
	mov x0, #0
	ldp x29, x30, [sp], #16
	ret
`),
		).toEqual([]);
	});

	test("the re-rooted real entry is still checked when it is imbalanced", () => {
		// Re-rooting must not blind the check: the stub's delta is gone, but the
		// second entry's own imbalance (a missing pop here) still reports — at
		// ITS offset, not the stub's.
		const messages = balance(
			`
.p2align 2
.globl _main
_main:
	stp x29, x30, [sp, #-16]!
	mov x29, sp
.p2align 2
.globl _main
_main:
	stp x29, x30, [sp, #-16]!
	ret
`,
		);
		expect(messages.length).toBe(1);
		expect(messages[0]).toContain("unbalanced stack: sp offset -16 at ret");
	});

	test("a globl'd entry after another function's ret is checked as its own root", () => {
		// Only bl-target / marker-preceded labels cut the lift, so `g` shares
		// f's lifted body — unreachable through f's ret, so without re-rooting
		// its imbalance would sit in the silent null zone forever.
		const messages = balance(
			`
f:
	stp x29, x30, [sp, #-16]!
	ldp x29, x30, [sp], #16
	ret
.p2align 2
.globl g
g:
	stp x29, x30, [sp, #-16]!
	ret
`,
		);
		expect(messages.length).toBe(1);
		expect(messages[0]).toContain("unbalanced stack: sp offset -16 at ret");
	});

	test("mid-function non-dot labels (branch joins) keep flowing — no re-root", () => {
		// A plain label under instructions (`end_N:`-style) is a control-flow
		// join, not an entry: the conditional branch's fall-through must still
		// feed it, and its ret stays checkable.
		expect(
			balance(`
f:
	stp x29, x30, [sp, #-16]!
	cbz x0, end_1
	str x19, [sp, #-16]!
	ldr x19, [sp], #16
end_1:
	ldp x29, x30, [sp], #16
	ret
`),
		).toEqual([]);
	});

	test("real emitted programs pass the balance check", () => {
		// Integration: a real build's assembly (System library + user code, the
		// same text the phase-1 validator sees) must be balance-clean.
		const parsed = parse_raw(
			`
import System

func mix = (ref Buffer<float> a, ref Buffer<float> b, int n) {
	if n <= a.cap && n <= b.cap {
		var i = 0
		while i < n; i += 1 {
			b.store_float(i, a.load_float(i) * 2.0 + 1.0)
		}
	}
}
pub func main = () {}
`,
			{ arch: "aarch64" },
		);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		expect(balance(result.code as string)).toEqual([]);
	});

	test("two mains in a split user TU stay balance-clean", () => {
		// The FOLLOWUP repro: a test program declaring its own `func main`
		// inside the parse_with_imports wrapper (the wrapper's no-arg main plus
		// the user's — two `_main:` labels in one TU), built for aarch64 with
		// audit on in the split user-TU mode build_and_check_output uses. The
		// wrapper stub opens the TU (block 0), so the balance check used to
		// seed it at 0 and hand its `stp …, [sp, #-16]!` delta to the real
		// entry: `asm: unbalanced stack: sp offset -16 at ret — ret`.
		const parsed = parse_with_imports(
			`
func main = () {
	var x = 42
	Console.write("\\{x}\\n")
}
`,
			{ arch: "aarch64" },
		);
		const result = build(parsed.root, { arch: "aarch64", audit: true, emit_mode: "user" });
		expect(result.errors ?? []).toEqual([]);
		expect(balance(result.code as string)).toEqual([]);
	});
});

describe("asm_branch_invert", () => {
	function run(lines: string[]): string[] {
		return invert_branch_over_branch_lines(lines).filter((l) => l.trim() !== "");
	}

	test("a conditional branch over an unconditional one inverts", () => {
		const out = run(["L.top:", "cmp x0, x1", "b.lt Lskip", "b L.top", "Lskip:", "ret"]);
		expect(out).toEqual(["L.top:", "cmp x0, x1", "b.ge L.top", "Lskip:", "ret"]);
	});

	test("the skip target may be any label in the run after the b", () => {
		const out = run(["L.out:", "cmp x0, #0", "b.ne Lb", "b L.out", "La:", "Lb:", "ret"]);
		expect(out).toContain("b.eq L.out");
		expect(out).not.toContain("b L.out");
	});

	test("cbz and cbnz swap", () => {
		const out = run(["L.out:", "cbz x3, Lskip", "b L.out", "Lskip:", "ret"]);
		expect(out).toContain("cbnz x3, L.out");
	});

	test("tbz and tbnz swap when the far target is close", () => {
		const out = run(["L.out:", "tbz x3, #0, Lskip", "b L.out", "Lskip:", "ret"]);
		expect(out).toEqual(["L.out:", "tbnz x3, #0, L.out", "Lskip:", "ret"]);
	});

	test("tbz is left alone past its short reach", () => {
		const pad = Array.from({ length: 1600 }, () => "add x1, x1, #1");
		const lines = ["L.out:", ...pad, "tbz x3, #0, Lskip", "b L.out", "Lskip:", "ret"];
		expect(run(lines)).toEqual(lines);
		const near = ["L.out:", ...pad, "cbz x3, Lskip", "b L.out", "Lskip:", "ret"];
		expect(run(near)).toContain("cbnz x3, L.out");
	});

	test("an instruction between the b and the label blocks the rewrite", () => {
		const lines = ["L.out:", "b.lt Lskip", "b L.out", "mov x0, #1", "Lskip:", "ret"];
		expect(run(lines)).toEqual(lines);
	});

	test("a b whose target is not defined here keeps the pair", () => {
		const lines = ["b.lt Lskip", "b _elsewhere", "Lskip:", "ret"];
		expect(run(lines)).toEqual(lines);
	});

	test("a skip target that is not in the following label run keeps the pair", () => {
		const lines = ["L.out:", "b.lt Lother", "b L.out", "Lskip:", "ret", "Lother:", "ret"];
		expect(run(lines)).toEqual(lines);
	});

	test("every condition maps to its complement", () => {
		const pairs = [
			["eq", "ne"],
			["lt", "ge"],
			["gt", "le"],
			["hi", "ls"],
			["hs", "lo"],
			["mi", "pl"],
			["vs", "vc"],
		];
		for (const [a, b] of pairs) {
			for (const [c, d] of [
				[a, b],
				[b, a],
			]) {
				const out = run(["L.out:", `b.${c} Ls`, "b L.out", "Ls:", "ret"]);
				expect(out).toContain(`b.${d} L.out`);
			}
		}
	});
});

describe("asm_call_slot_regs", () => {
	// Read-only prologue slots of a function that calls move to a callee-saved
	// register the function never names, saved and restored around the frame.

	function run(lines: string[], validate = true): string[] {
		const out = keep_call_slots_in_registers(lines.join("\n"));
		if (validate) expect(validate_asm(out)).toEqual([]);
		return out.split("\n").filter((l) => l.trim() !== "");
	}

	const base = [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"sub sp, sp, #32",
		"mov x29, sp",
		"str x0, [x29, #0]",
		"str x1, [x29, #8]",
		"str x2, [x29, #16]",
		"L1:",
		"ldp x0, x1, [x29, #0]",
		"ldr x2, [x29, #16]",
		"bl g",
		"ldr x2, [x29, #16]",
		"ldp x3, x4, [x29, #0]",
		"cbnz x0, L1",
		"add sp, sp, #32",
		"ldr x19, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	];

	// A pair written after a call and read in the loop, with the address of
	// another frame object taken as well.
	const pair = (objects: string, address: number, before: string[] = []): string[] => [
		...before,
		"f:",
		"// no_return_value f",
		"stp x29, x30, [sp, #-16]!",
		"sub sp, sp, #64",
		objects,
		"mov x29, sp",
		`add x0, x29, #${address}`,
		"bl g",
		"stp x0, x1, [x29, #32]",
		"L1:",
		"ldp x0, x1, [x29, #32]",
		"bl g",
		"cbnz x0, L1",
		"add sp, sp, #64",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
	const in_memory = (out: string[]): number => out.filter((l) => l.includes("[x29, #32]")).length;

	test("a pair written after a call moves when no address reaches its object", () => {
		const out = run(pair("// frame_objects 0:24 32:16", 0));
		expect(in_memory(out)).toBe(0);
		expect(out).toContain("mov x28, x0");
		expect(out).toContain("mov x1, x27");
	});

	test("an address that may reach the pair keeps it in memory", () => {
		// Its own object, one that shares its space, a one-word object just
		// below it, and an address nothing is known about.
		for (const [objects, address] of [
			["// frame_objects 0:24 32:16", 32],
			["// frame_objects 0:64 32:16", 0],
			["// frame_objects 24:8 32:16", 24],
			["// frame_objects 32:16", 0],
			["", 0],
		] as const) {
			expect(in_memory(run(pair(objects, address)))).toBe(2);
		}
	});

	test("a fact line before the prologue doesn't hide the function or the one before it", () => {
		const first = pair("// frame_objects 0:24 32:16", 0).map((l) => l.replace(/\b(f|L1)\b/, "$1a"));
		const out = run(pair("// frame_objects 0:24 32:16", 0, first));
		expect(in_memory(out)).toBe(0);
	});

	test("slots read across a call in a loop move to callee-saved registers", () => {
		const out = run(base);
		expect(out.slice(0, 5)).toEqual([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x28, [sp, #-16]!",
			"str x27, [sp, #-16]!",
			"str x26, [sp, #-16]!",
		]);
		expect(out).toContain("mov x28, x0");
		expect(out).toContain("mov x26, x2");
		expect(out).not.toContain("ldp x0, x1, [x29, #0]");
		expect(out).toContain("mov x3, x28");
		expect(out).toContain("mov x4, x27");
		expect(out).not.toContain("ldr x2, [x29, #16]");
		expect(out).toContain("mov x2, x26");
		// The stores stay; restores sit before the frame pop, in reverse.
		expect(out).toContain("str x0, [x29, #0]");
		expect(out.slice(-6)).toEqual([
			"ldr x19, [sp], #16",
			"ldr x26, [sp], #16",
			"ldr x27, [sp], #16",
			"ldr x28, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
		]);
	});

	test("an escaping frame address or no loop stays; a slot written again is a local", () => {
		// Written twice, the slot is no read-only parameter home: it moves to
		// the register as a written local, stores included.
		const rewritten = base.slice();
		rewritten.splice(12, 0, "str x0, [x29, #16]");
		const out = run(rewritten);
		expect(out.some((l) => l.includes("[x29, #16]"))).toBe(false);
		expect(out).toContain("mov x26, x2");
		expect(out).toContain("mov x26, x0");
		expect(out).toContain("mov x2, x26");
		const escape = base.slice();
		escape.splice(11, 0, "add x3, x29, #16");
		// Slots the address may reach stay; the one well below it moves.
		const kept = run(escape);
		expect(kept).toContain("ldr x2, [x29, #16]");
		expect(kept).toContain("ldr x1, [x29, #8]");
		expect(kept).toContain("mov x0, x28");
		const no_loop = base.filter((l) => l !== "L1:" && l !== "cbnz x0, L1");
		expect(run(no_loop)).toEqual(no_loop);
	});

	test("a leaf, a tail branch out, or incoming stack arguments stay", () => {
		const leaf = base.map((l) => (l === "bl g" ? "add x0, x0, #1" : l));
		expect(run(leaf)).toEqual(leaf);
		const tail = base.map((l) => (l === "cbnz x0, L1" ? "cbnz x0, other" : l));
		expect(run(tail, false)).toEqual(tail);
		const stack_arg = base.slice();
		stack_arg.splice(11, 0, "ldr x5, [x29, #48]");
		expect(run(stack_arg)).toEqual(stack_arg);
	});

	test("an address the next instruction overwrites does not count as an escape", () => {
		const dead = base.slice();
		dead.splice(10, 0, "add x2, x29, #16");
		expect(run(dead)).toContain("mov x2, x26");
	});

	// Written locals: a slot whose every access is a whole `str`/`ldr` and that
	// a loop keeps coming back to lives in the register outright.
	const local = [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"sub sp, sp, #48",
		"mov x29, sp",
		"str xzr, [x29, #16]",
		"L1:",
		"ldr x0, [x29, #16]",
		"bl g",
		"ldr x1, [x29, #16]",
		"add x1, x1, x0",
		"str x1, [x29, #16]",
		"cmp x1, #100",
		"b.lt L1",
		"ldr x0, [x29, #16]",
		"add sp, sp, #48",
		"ldp x29, x30, [sp], #16",
		"ret",
	];

	test("a local a loop reads and writes across a call lives in a callee-saved register", () => {
		expect(run(local)).toEqual([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x28, [sp, #-16]!",
			"sub sp, sp, #48",
			"mov x29, sp",
			"mov x28, #0",
			"L1:",
			"mov x0, x28",
			"bl g",
			"mov x1, x28",
			"add x1, x1, x0",
			"mov x28, x1",
			"cmp x1, #100",
			"b.lt L1",
			"mov x0, x28",
			"add sp, sp, #48",
			"ldr x28, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
		]);
	});

	test("a local touched only outside loops, or by another width, stays in the frame", () => {
		// Straight-line accesses are often a rarely-run arm: the save and
		// restore would cost every call.
		const straight = local.filter((l) => l !== "L1:" && l !== "b.lt L1");
		expect(run(straight)).toEqual(straight);
		const narrow = local.slice();
		narrow.splice(13, 0, "ldr w2, [x29, #16]");
		expect(run(narrow)).toEqual(narrow);
		const wide = local.slice();
		wide.splice(13, 0, "ldr q2, [x29, #16]");
		expect(run(wide)).toEqual(wide);
		const pair = local.slice();
		pair.splice(13, 0, "ldp x2, x3, [x29, #8]");
		const split = run(pair);
		expect(split).toContain("ldr x2, [x29, #8]");
		expect(split).toContain("mov x3, x28");
	});

	test("a frame reachable off sp or through x29 keeps its locals", () => {
		// sp sits at x29 here, so `[sp, #16]` IS the slot.
		const off_sp = local.slice();
		off_sp.splice(13, 0, "ldr x2, [sp, #16]");
		expect(run(off_sp)).toEqual(off_sp);
		const address = local.slice();
		address.splice(13, 0, "add x2, sp, #0", "bl g");
		expect(run(address)).toEqual(address);
		const copy = local.slice();
		copy.splice(13, 0, "mov x2, x29", "bl g");
		expect(run(copy)).toEqual(copy);
		// Below a push, sp-relative scratch is not the frame.
		const scratch = local.slice();
		scratch.splice(
			7,
			0,
			"sub sp, sp, #32",
			"str x0, [sp, #8]",
			"ldr x0, [sp, #8]",
			"add sp, sp, #32",
		);
		expect(run(scratch)).toContain("mov x28, x1");
	});

	test("a stack argument read off sp in the prologue pins the frame layout", () => {
		// `[sp, #16]` counts the pushes so far: a save added here would shift it.
		const stack_arg = base.slice();
		stack_arg.splice(3, 0, "ldr x20, [sp, #32]");
		expect(run(stack_arg)).toEqual(stack_arg);
		const local_arg = local.slice();
		local_arg.splice(2, 0, "ldr x9, [sp, #16]");
		expect(run(local_arg)).toEqual(local_arg);
	});
});

describe("asm_const_index", () => {
	/** Wrap body lines in a minimal function the CFG analysis accepts. */
	function fn(body: string[]): string[] {
		return [
			".p2align 2",
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"mov x29, sp",
			...body,
			"ldp x29, x30, [sp], #16",
			"ret",
		];
	}

	function run(body: string[]): string[] {
		return fold_constant_indexes_lines(fn(body)).filter((l) => l.trim() !== "");
	}

	test("a constant index folds into the immediate form and its mov dies", () => {
		const out = run(["mov x1, #2", "ldr x0, [x9, x1, lsl #3]", "mov x1, x0"]);
		expect(out).toContain("ldr x0, [x9, #16]");
		expect(out).not.toContain("mov x1, #2");
	});

	test("a frame base folds to x29 and its add dies", () => {
		const out = run([
			"mov x1, #1",
			"add x9, x29, #192",
			"ldr x0, [x9, x1, lsl #3]",
			"str x0, [x29, #16]",
			"mov x9, #0",
			"mov x1, #0",
		]);
		expect(out).toContain("ldr x0, [x29, #200]");
		expect(out).not.toContain("add x9, x29, #192");
		expect(out).not.toContain("mov x1, #1");
	});

	test("the mov stays when the index register is read later", () => {
		const out = run(["mov x1, #2", "ldr x0, [x9, x1, lsl #3]", "add x0, x0, x1"]);
		expect(out).toContain("ldr x0, [x9, #16]");
		expect(out).toContain("mov x1, #2");
	});

	test("an intervening write of the index register blocks the fold", () => {
		const out = run(["mov x1, #2", "add x1, x1, x3", "ldr x0, [x9, x1, lsl #3]"]);
		expect(out).toContain("ldr x0, [x9, x1, lsl #3]");
	});

	test("a load into the index register's w view blocks later folds", () => {
		const out = run(["mov x1, #2", "ldr w1, [x5]", "ldr x0, [x9, x1, lsl #3]"]);
		expect(out).toContain("ldr x0, [x9, x1, lsl #3]");
	});

	test("a label ends the constant's run", () => {
		const out = run(["mov x1, #2", "L1:", "ldr x0, [x9, x1, lsl #3]", "cbnz x0, L1"]);
		expect(out).toContain("ldr x0, [x9, x1, lsl #3]");
	});

	test("a call ends the constant's run", () => {
		const out = run(["mov x1, #2", "bl g", "ldr x0, [x9, x1, lsl #3]"]);
		expect(out).toContain("ldr x0, [x9, x1, lsl #3]");
	});

	test("an unscaled offset that is not size-aligned does not fold", () => {
		const out = run(["mov x1, #3", "ldr x0, [x9, x1]"]);
		expect(out).toContain("ldr x0, [x9, x1]");
	});

	test("an offset past the scaled encoding does not fold", () => {
		const out = run(["mov x1, #4096", "ldr x0, [x9, x1, lsl #3]"]);
		expect(out).toContain("ldr x0, [x9, x1, lsl #3]");
	});

	test("byte and halfword accesses scale by their own size", () => {
		const out = run(["mov x1, #5", "strb w2, [x9, x1]", "ldrh w3, [x9, x1, lsl #1]", "mov x1, x0"]);
		expect(out).toContain("strb w2, [x9, #5]");
		expect(out).toContain("ldrh w3, [x9, #10]");
	});

	test("a constant-index address add folds into its memory users", () => {
		const out = run(["mov x1, #3", "add x2, x9, x1, lsl #4", "ldr d0, [x2, #8]", "str d0, [x0]"]);
		expect(out).toContain("ldr d0, [x9, #56]");
		expect(out.some((l) => l.includes("add x2"))).toBe(false);
	});

	test("an address add read as a value stays, as an immediate add", () => {
		const out = run(["mov x1, #3", "add x2, x9, x1, lsl #4", "ldr d0, [x2, #8]", "str x2, [x0]"]);
		expect(out).toContain("add x2, x9, #48");
		expect(out).toContain("ldr d0, [x9, #56]");
	});

	test("a folded offset no load form reaches keeps the add's base", () => {
		const out = run(["mov x1, #40", "add x2, x9, x1, lsl #3", "ldr d0, [x2, #4]", "str d0, [x0]"]);
		expect(out).toContain("add x2, x9, #320");
		expect(out).toContain("ldr d0, [x2, #4]");
	});
});

describe("asm_copy_fold", () => {
	// A copy whose register the next instruction redefines folds into that
	// instruction, and a result that is copied on at once is computed where it
	// is going.

	function run(lines: string[]): string[] {
		const out = copy_fold_lines(lines);
		expect(validate_asm(out.join("\n"))).toEqual([]);
		return out.filter((l) => l.trim() !== "");
	}

	test("copy fold -- a load through a copied base reads the source", () => {
		const out = run([
			"f:",
			"mov x0, x19",
			"ldr x0, [x0, #208]",
			"mov x1, x20",
			"ldrb w1, [x1, x2]",
			"mov x3, x19",
			"add x3, x3, #16",
			"ret",
		]);
		expect(out).toEqual([
			"f:",
			"ldr x0, [x19, #208]",
			"ldrb w1, [x20, x2]",
			"add x3, x19, #16",
			"ret",
		]);
	});

	test("copy fold -- a copy that is not redefined stays", () => {
		const kept = ["f:", "mov x0, x19", "ldr x1, [x0, #8]", "ret"];
		expect(copy_fold_lines(kept)).toBe(kept);
		const wb = ["f:", "mov x1, x19", "ldr x1, [x1], #8", "ret"];
		expect(copy_fold_lines(wb)).toBe(wb);
		const store = ["f:", "mov x0, x19", "str x0, [x0, #8]", "ret"];
		expect(copy_fold_lines(store)).toBe(store);
	});

	test("copy fold -- a result copied on at once is computed in place", () => {
		const out = run([
			"f:",
			"L1:",
			"add x0, x22, #1",
			"mov x22, x0",
			"mov x0, #0",
			"mov x23, x0",
			"ldrb w0, [x9, x22]",
			"mov x1, x0",
			"bl g",
			"cbnz x0, L1",
			"ret",
		]);
		expect(out).toEqual([
			"f:",
			"L1:",
			"add x22, x22, #1",
			"mov x23, #0",
			"ldrb w0, [x9, x22]",
			"mov x1, x0",
			"bl g",
			"cbnz x0, L1",
			"ret",
		]);
	});

	test("copy fold -- a result that is still read keeps its register", () => {
		const ret = ["f:", "add x0, x22, #1", "mov x22, x0", "cbz x9, f", "ret"];
		expect(copy_fold_lines(ret)).toBe(ret);
		// Read after the copy has changed, and the copy goes on to `f`: both are needed.
		const read = [
			"f:",
			"add x2, x22, #1",
			"mov x22, x2",
			"cbz x9, f",
			"add x22, x22, #1",
			"add x0, x2, x22",
			"ret",
		];
		expect(copy_fold_lines(read)).toBe(read);
		const taken = [
			"f:",
			"add x2, x22, #1",
			"mov x22, x2",
			"cbz x22, L1",
			"mov x2, #0",
			"cbz x9, f",
			"L1:",
			"mov x0, x2",
			"ret",
		];
		expect(copy_fold_lines(taken)).toBe(taken);
	});

	test("copy fold -- write-back loads and frame registers are left alone", () => {
		const wb = ["f:", "ldr x2, [x1], #8", "mov x1, x2", "mov x2, #0", "ret"];
		expect(copy_fold_lines(wb)).toBe(wb);
		const fp = ["f:", "add x2, sp, #16", "mov x29, x2", "mov x2, #0", "ret"];
		expect(copy_fold_lines(fp)).toBe(fp);
	});

	test("copy fold -- readers between the result and its copy move with it", () => {
		const out = run([
			"f:",
			"L1:",
			"add x0, x16, #1",
			"cmp x0, x12",
			"mov x16, x0",
			"b.lt L2",
			"mov x16, #0",
			"L2:",
			"ldr x0, [x9, x16, lsl #3]",
			"cbnz x0, L1",
			"ret",
		]);
		expect(out.slice(2, 5)).toEqual(["add x16, x16, #1", "cmp x16, x12", "b.lt L2"]);
		// A reader of the copy's old value in between keeps the pair.
		const old = [
			"f:",
			"add x0, x16, #1",
			"cmp x0, x16",
			"mov x16, x0",
			"cbz x9, f",
			"mov x0, #0",
			"ret",
		];
		expect(copy_fold_lines(old)).toBe(old);
	});

	test("copy fold -- a value pushed and popped around untouched code stays put", () => {
		const out = run([
			"f:",
			"ldr x1, [x19, #216]",
			"str x1, [sp, #-16]!",
			"ldr x2, [x19, #8]",
			"ldr x1, [sp], #16",
			"cmp x1, x2",
			"cset x0, lt",
			"ret",
		]);
		expect(out).toEqual([
			"f:",
			"ldr x1, [x19, #216]",
			"ldr x2, [x19, #8]",
			"cmp x1, x2",
			"cset x0, lt",
			"ret",
		]);
	});

	test("copy fold -- a push whose register or stack is used in between stays", () => {
		for (const mid of ["add x1, x1, x2", "ldr x2, [sp, #16]", "bl g", "L1:", "cbz x2, L9"]) {
			const lines = ["f:", "str x1, [sp, #-16]!", mid, "ldr x1, [sp], #16", "L9:", "ret"];
			expect(copy_fold_lines(lines)).toBe(lines);
		}
		const other = ["f:", "str x1, [sp, #-16]!", "mov x3, #0", "ldr x2, [sp], #16", "ret"];
		expect(copy_fold_lines(other)).toBe(other);
	});

	test("copy fold -- an immediate add chain becomes one add", () => {
		const out = run(["f:", "add x0, x19, #8", "add x0, x0, #16", "bl g", "ret"]);
		expect(out).toEqual(["f:", "add x0, x19, #24", "bl g", "ret"]);
	});

	test("copy fold -- an add chain past the immediate range stays", () => {
		const asm = ["f:", "add x0, x19, #4000", "add x0, x0, #200", "bl g", "ret"];
		expect(run(asm)).toEqual(asm);
	});

	test("copy fold -- an add chain into another register stays", () => {
		const asm = ["f:", "add x0, x19, #8", "add x1, x0, #16", "bl g", "ret"];
		expect(run(asm)).toEqual(asm);
	});

	test("copy fold -- a pop straight back into a push reads the stack top", () => {
		const out = run(["f:", "ldr x0, [sp], #16", "str x0, [sp, #-16]!", "bl g", "ret"]);
		expect(out).toEqual(["f:", "ldr x0, [sp]", "bl g", "ret"]);
	});

	test("copy fold -- a pop and a push of different registers stay", () => {
		const asm = ["f:", "ldr x0, [sp], #16", "str x1, [sp, #-16]!", "bl g", "ret"];
		expect(run(asm)).toEqual(asm);
	});

	test("copy fold -- a push read straight back keeps the push alone", () => {
		const out = run([
			"f:",
			"str x0, [sp, #-16]!",
			"ldr x0, [sp]",
			"bl g",
			"ldr x0, [sp], #16",
			"ret",
		]);
		expect(out).toEqual(["f:", "str x0, [sp, #-16]!", "bl g", "ldr x0, [sp], #16", "ret"]);
	});

	test("copy fold -- a pushed address bump folds into its stores", () => {
		const out = run([
			"f:",
			"str x0, [sp, #-16]!",
			"add x0, x0, #8",
			"mov x9, #1",
			"str x9, [x0]",
			"str xzr, [x0, #8]",
			"strb wzr, [x0, #17]",
			"ldr x0, [sp], #16",
			"ret",
		]);
		expect(out).toEqual([
			"f:",
			"mov x9, #1",
			"str x9, [x0, #8]",
			"str xzr, [x0, #16]",
			"strb wzr, [x0, #25]",
			"ret",
		]);
	});

	test("copy fold -- a pushed address bump read by a load stays", () => {
		const asm = [
			"f:",
			"str x0, [sp, #-16]!",
			"add x0, x0, #8",
			"ldr x1, [x0]",
			"ldr x0, [sp], #16",
			"ret",
		];
		expect(run(asm)).toEqual(asm);
	});

	test("copy fold -- a pushed address bump storing its own register stays", () => {
		const asm = [
			"f:",
			"str x0, [sp, #-16]!",
			"add x0, x0, #8",
			"str x0, [x0]",
			"ldr x0, [sp], #16",
			"ret",
		];
		expect(run(asm)).toEqual(asm);
	});
});

describe("asm_copy_rebind", () => {
	const batch = output_batch("asm_copy_rebind");

	// Copies carried across labels (asm_global_copy_prop.ts), inlined-method
	// receiver rebinding without the save (asm_inline_rebind.ts), and float
	// bits staged through a general register for a store (asm_opt.ts).

	const code = (lines: string[]): string[] =>
		lines
			.flatMap((l) => l.split("\n"))
			.map((l) => l.trim())
			.filter((l) => l);

	function func(body: string[]): string[] {
		return [
			".p2align 2",
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
			"mov x19, x0",
			"str x20, [sp, #-16]!",
			"mov x20, x1",
			"sub sp, sp, #32",
			"mov x29, sp",
			...body,
			"add sp, sp, #32",
			"ldr x20, [sp], #16",
			"ldr x19, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
		];
	}

	test("global copy prop -- a copy made before a loop is read through its source inside it", () => {
		const out = code(
			global_copy_prop_lines(
				func([
					"mov x12, x5",
					"mov x3, #0",
					"L.loop:",
					"ldr x0, [x12, #8]",
					"add x3, x3, x0",
					"cmp x3, #100",
					"b.lt L.loop",
					"mov x0, x3",
				]),
			),
		);
		expect(out).toContain("ldr x0, [x5, #8]");
	});

	test("global copy prop -- a copy redefined on one incoming edge stays", () => {
		const out = code(
			global_copy_prop_lines(
				func(["mov x12, x5", "cbz x0, L.join", "mov x12, x6", "L.join:", "ldr x0, [x12, #8]"]),
			),
		);
		expect(out).toContain("ldr x0, [x12, #8]");
	});

	test("global copy prop -- a source written in the loop ends the copy", () => {
		const out = code(
			global_copy_prop_lines(
				func(["mov x12, x5", "L.loop:", "ldr x0, [x12, #8]", "add x5, x5, #1", "cbnz x0, L.loop"]),
			),
		);
		expect(out).toContain("ldr x0, [x12, #8]");
	});

	test("global copy prop -- a call ends every copy", () => {
		const out = code(
			global_copy_prop_lines(
				func(["mov x12, x19", "bl g", "L.next:", "ldr x0, [x12, #8]"]).concat([
					".p2align 2",
					"g:",
					"ret",
				]),
			),
		);
		expect(out).toContain("ldr x0, [x12, #8]");
	});

	function rebind(body: string[]): string[] {
		return func([
			"str x19, [sp, #-16]!",
			"mov x19, x20",
			...body,
			"ldr x19, [sp], #16",
			"mov x0, x19",
		]);
	}

	test("inline rebind -- a stable source replaces the rebound receiver", () => {
		const out = code(
			remove_inline_rebinds_lines(rebind(["ldr x0, [x19, #8]", "str x0, [x19, #16]"])),
		);
		expect(out).toContain("ldr x0, [x20, #8]");
		expect(out).toContain("str x0, [x20, #16]");
		expect(out).not.toContain("mov x19, x20");
		// The caller's own x19 after the region is untouched.
		expect(out).toContain("mov x0, x19");
		expect(out.filter((l) => l === "str x19, [sp, #-16]!")).toHaveLength(1);
	});

	test("inline rebind -- a caller-saved source across a call gets a register of its own", () => {
		const lines = func([
			"str x19, [sp, #-16]!",
			"mov x19, x0",
			"ldr x1, [x19, #8]",
			"bl g",
			"str x0, [x19, #16]",
			"ldr x19, [sp], #16",
		]).concat([".p2align 2", "g:", "ret"]);
		const out = code(remove_inline_rebinds_lines(lines));
		expect(out).toContain("mov x28, x0");
		expect(out).toContain("str x0, [x28, #16]");
		const entry = out.indexOf("stp x29, x30, [sp, #-16]!");
		expect(out[entry + 1]).toBe("str x28, [sp, #-16]!");
		const at = out.indexOf("ldp x29, x30, [sp], #16");
		expect(out[at - 1]).toBe("ldr x28, [sp], #16");
	});

	test("inline rebind -- the added register is restored past a mid-body .p2align too", () => {
		// The early exit's epilogue sits past a `.p2align`: it needs the restore
		// as much as the fall-through one (an unpopped push returns with sp off).
		const lines = func([
			"str x19, [sp, #-16]!",
			"mov x19, x0",
			"bl g",
			"str x0, [x19, #16]",
			"ldr x19, [sp], #16",
			"cbz x0, Learly_f",
		]).concat([
			".p2align 4",
			"Learly_f:",
			"mov x0, #1",
			"add sp, sp, #32",
			"ldr x20, [sp], #16",
			"ldr x19, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
			".p2align 2",
			"g:",
			"ret",
		]);
		const out = code(remove_inline_rebinds_lines(lines));
		expect(out).toContain("mov x28, x0");
		const pops = out.flatMap((l, k) => (l === "ldp x29, x30, [sp], #16" ? [k] : []));
		expect(pops).toHaveLength(2);
		for (const at of pops) expect(out[at - 1]).toBe("ldr x28, [sp], #16");
	});

	test("inline rebind -- disjoint regions share the added register", () => {
		const region = [
			"str x19, [sp, #-16]!",
			"mov x19, x0",
			"bl g",
			"str x0, [x19, #16]",
			"ldr x19, [sp], #16",
		];
		const lines = func([...region, ...region]).concat([".p2align 2", "g:", "ret"]);
		const out = code(remove_inline_rebinds_lines(lines));
		expect(out.filter((l) => l === "mov x28, x0")).toHaveLength(2);
		expect(out).not.toContain("mov x27, x0");
	});

	test("inline rebind -- a branch out of the region keeps the save", () => {
		const lines = rebind(["ldr x0, [x19, #8]", "cbz x0, L.out", "str x0, [x19, #16]"]);
		lines.splice(lines.indexOf("add sp, sp, #32"), 0, "L.out:");
		const out = code(remove_inline_rebinds_lines(lines));
		expect(out).toContain("mov x19, x20");
	});

	test("inline rebind -- an sp-relative access keeps the save", () => {
		const out = code(
			remove_inline_rebinds_lines(rebind(["str x0, [sp, #0]", "ldr x0, [x19, #8]"])),
		);
		expect(out).toContain("mov x19, x20");
	});

	test("float forwarding -- a staged float store stores the d register", () => {
		const out = code(
			eliminate_dead_cycle_moves_lines(
				optimize_float_forwarding_lines(
					func(["fadd d0, d1, d2", "fmov x0, d0", "str x0, [x19, #8]", "mov x0, #0"]),
				),
			),
		);
		expect(out).toContain("str d0, [x19, #8]");
		expect(out).not.toContain("fmov x0, d0");
	});

	batch.test(
		"copy prop and rebinding -- a map program keeps its output",
		`
struct Acc {
	var total = 0
	var count = 0

	func add = (ref self, int v) {
		self.total += v
		self.count += 1
	}
}

func fill = (ref Acc a, ref StringBuilder sb, int n) {
	var i = 0
	while i < n; i += 1 {
		a.add(i)
		sb.append_char('x')
	}
}

var a = Acc()
var sb = StringBuilder()
fill(ref a, ref sb, 300)
var m = Map<int, int>()
var j = 0
while j < 500; j += 1 {
	m.set(j % 41, j)
}
m.remove(3)
Console.write("\\{a.total} \\{a.count} \\{sb.length()} \\{m.length} \\{m.get_or(40, -1)}")
`,
		"asm_copy_rebind",
		"44850 300 300 40 491",
	);

	test("global copy prop -- a shifted-register operand reads the copy's source", () => {
		const out = code(
			global_copy_prop_lines(
				func([
					"mov x9, x20",
					"mov x3, #0",
					"L.loop:",
					"add x7, x9, x3, lsl #6",
					"ldr x2, [x7, #8]",
					"add x3, x3, #1",
					"cmp x3, #5",
					"b.lt L.loop",
				]),
			),
		);
		// (x20 is itself a copy of x1, so the chain may resolve to x1)
		expect(out.join("\n")).toMatch(/add x7, x(1|20), x3, lsl #6/);
	});
});

describe("asm_cycle_dead_moves", () => {
	const batch = output_batch("asm_cycle_dead_moves");

	/**
	 * Dead staging-mv elimination inside validated cycles (ASM_PLAN_6
	 * tranche 4): a `mov xD, xS` whose destination exact-CFG liveness proves
	 * dead is deleted — but only inside innermost call-free loop cycles. The
	 * D4-multiply cycle's five staging leftovers are the reference shape.
	 */

	function prune(asm: string[]): string[] {
		const out = eliminate_dead_cycle_moves(asm.join("\n"));
		expect(validate_asm(out)).toEqual([]);
		return out.split("\n").filter((l) => l.trim() !== "");
	}

	const MI_LIKE_LOOP = [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		".while_0:",
		"mov x2, x23",
		"ldr x1, [x29, #336]",
		"cmp x1, x23",
		"b.ge .end_while_0",
		"ldr x10, [x29, #336]",
		"add x9, x22, #24",
		"ldr x9, [x9, #8]",
		"ldr x0, [x9, x10, lsl #3]",
		"mov x12, x0",
		"mul x0, x27, x0",
		"mov x1, x27",
		"mov x0, x19",
		"umulh x0, x27, x12",
		"mov x14, x0",
		"adds x12, x13, x28",
		"cinc x28, x0, hs",
		"mov x2, x12",
		"ldr x3, [x29, #336]",
		"add x10, x16, x3",
		"mov x11, x9",
		"str x12, [x9, x10, lsl #3]",
		".while_update_0:",
		"add x1, x29, #336",
		"ldr x1, [x29, #336]",
		"mov x0, #1",
		"add x0, x1, x0",
		"add x1, x29, #336",
		"str x0, [x29, #336]",
		"b .while_0",
		".end_while_0:",
		"str x14, [x29, #512]",
		"ret",
	];

	test("mi-loop staging leftovers are pruned, live staging kept", () => {
		const out = prune(MI_LIKE_LOOP);
		const text = out.join("\n");
		// The guard compare reads x23 directly; the umulh reads x27; the
		// store reads x12; x11 is never read at all.
		expect(text).not.toContain("mov x2, x23");
		expect(text).not.toContain("mov x1, x27");
		expect(text).not.toContain("mov x0, x19");
		expect(text).not.toContain("mov x2, x12");
		expect(text).not.toContain("mov x11, x9");
		// These feed real consumers — they stay.
		// x12's load: `ldr x0, …; mov x12, x0`, or retargeted to load x12
		// directly with x0 still copied for the `mul` reading it.
		expect(text).toMatch(/mov x12, x0|ldr x12, \[x9, x10, lsl #3\]/);
		expect(text).toContain("mov x14, x0");
		expect(text).toContain("str x12, [x9, x10, lsl #3]");
	});

	test("a value escaping through the loop exit keeps its mv", () => {
		// x14 is read just after the exit label (the si2 base read): the
		// exact CFG liveness must keep the defining mv while a dead
		// neighbor dies.
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			".while_0:",
			"cmp x28, x23",
			"b.ge .end_while_0",
			"umulh x0, x27, x12",
			"mov x14, x0",
			"mov x11, x9",
			"adds x12, x13, x28",
			"cinc x28, x0, hs",
			"str x12, [x9, x10, lsl #3]",
			".while_update_0:",
			"add x28, x28, #1",
			"b .while_0",
			".end_while_0:",
			"str x14, [x29, #512]",
			"ret",
		]);
		const text = out.join("\n");
		expect(text).toContain("mov x14, x0");
		expect(text).not.toContain("mov x11, x9");
	});

	test("chained dead moves die through the fixpoint", () => {
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			".while_0:",
			"cmp x28, x23",
			"b.ge .end_while_0",
			"mov x5, x6",
			"mov x4, x5",
			"add x28, x28, #1",
			"b .while_0",
			".end_while_0:",
			"ret",
		]);
		const text = out.join("\n");
		expect(text).not.toContain("mov x4, x5");
		expect(text).not.toContain("mov x5, x6");
	});

	test("a w-sibling read keeps the x-def staging mov", () => {
		// The buffer_uint32 receipt: `str w2, [...]` consumes the x2 def's
		// low half — pruning `mov x2, x0` stored garbage every iteration.
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			".while_0:",
			"mov x2, #4",
			"cmp x24, x2",
			"b.ge .end_while_0",
			"mov x0, #7",
			"mul x0, x24, x0",
			"and x0, x0, #0xFFFFFFFF",
			"mov x2, x0",
			"str w2, [x23, x24, lsl #2]",
			".while_update_0:",
			"add x24, x24, #1",
			"b .while_0",
			".end_while_0:",
			"ret",
		]);
		expect(out.join("\n")).toContain("mov x2, x0");
	});

	test("a call inside the cycle refuses the whole cycle", () => {
		// Cycle-only mode: with the function-wide sweep on, the exact liveness
		// (the call clobbers x11) deletes the move anyway.
		set_function_dead_moves_enabled(false);
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			".while_0:",
			"mov x11, x9",
			"bl _helper",
			"str x12, [x9, x10, lsl #3]",
			".while_update_0:",
			"add x28, x28, #1",
			"b .while_0",
			".end_while_0:",
			"ret",
		]);
		set_function_dead_moves_enabled(true);
		expect(out.join("\n")).toContain("mov x11, x9");
	});

	test("numeric local labels (1f/1b) resolve and the cycle still prunes", () => {
		// validate_asm has a pre-existing gap on raw-block numeric labels, so
		// this shape checks the pass directly.
		const asm = [
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"1:",
			"mov x11, x9",
			"cmp x1, x2",
			"b.hs 2f",
			"str x12, [x9, x10, lsl #3]",
			"b 1b",
			"2:",
			"ret",
		].join("\n");
		const out = eliminate_dead_cycle_moves(asm);
		expect(out).not.toContain("mov x11, x9");
		expect(out).toContain("str x12, [x9, x10, lsl #3]");
	});

	test("fall-through marker labels inside the cycle do not block pruning", () => {
		// `.while_update_N:` is not a jump target — the cycle survives it.
		const out = prune(MI_LIKE_LOOP);
		expect(out.join("\n")).toContain(".while_update_0:");
		expect(out.join("\n")).not.toContain("mov x11, x9");
	});

	test("an interior label targeted from outside the loop blocks the cycle", () => {
		set_function_dead_moves_enabled(false);
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"cbz x3, .inner",
			".while_0:",
			"mov x11, x9",
			"cmp x1, x2",
			"b.hs .inner",
			"str x12, [x9, x10, lsl #3]",
			".inner:",
			"add x28, x28, #1",
			"b .while_0",
			".end_while_0:",
			"ret",
		]);
		set_function_dead_moves_enabled(true);
		expect(out.join("\n")).toContain("mov x11, x9");
	});

	test("an if-join inside the loop keeps the cycle (natural loop)", () => {
		// The guarded-store shape (nsieve's `if j >= 0 && j < cap { store }`):
		// the guard's exits land on a label inside the loop, which no longer
		// disqualifies it, and the exact CFG liveness prices both paths.
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			".while_0:",
			"mov x2, x25",
			"mov x3, x24",
			"cmp x24, x25",
			"b.ge .end_while_0",
			"cmp x24, #0",
			"b.lt end_1",
			"mov x2, #1",
			"strb w2, [x9, x24]",
			"end_1:",
			".while_update_0:",
			"add x24, x24, x23",
			"b .while_0",
			".end_while_0:",
			"ret",
		]);
		const text = out.join("\n");
		expect(text).not.toContain("mov x2, x25");
		expect(text).not.toContain("mov x3, x24");
		expect(text).toContain("mov x2, #1");
		expect(text).toContain("strb w2, [x9, x24]");
	});

	test("kill-switch restores the text byte-identically", () => {
		const asm = MI_LIKE_LOOP.join("\n");
		set_cycle_dead_moves_enabled(false);
		try {
			expect(eliminate_dead_cycle_moves(asm)).toBe(asm);
		} finally {
			set_cycle_dead_moves_enabled(true);
		}
		// Sanity: the enabled pass still transforms.
		expect(eliminate_dead_cycle_moves(asm)).not.toBe(asm);
	});

	// The buffer_uint32 receipt as a program: the store's value staging
	// rides a w-sibling read inside the promoted cycle.
	batch.test(
		"behavioral: uint32 store loop keeps staging through w views (both backends)",
		`
import System

pub func main = () {
	var Buffer<uint32> b = Buffer<uint32>()
	b.alloc(4)
	var i = 0
	while i < 4; i += 1 {
		b.store(i, (i * 7) as uint32)
	}
	Console.write("\\{b.load(3)}\\n")
	Console.write("\\{b.load(0)}\\n")
}
`,
		"cycle_dead_moves_uint32",
		"21\n0\n",
		{ raw: true },
	);

	// A long multiply-accumulate over a Buffer<uint64>: every cycle in
	// the lowering gets staging-leftover pruning, so the arithmetic must
	// stay exact through hundreds of iterations.
	batch.test(
		"behavioral: bigint-style multiply loop prints exact digits (both backends)",
		`
import System

pub func main = () {
	var Buffer<uint64> buf = Buffer<uint64>()
	buf.alloc_int(4)
	buf.store_int(0, 0)
	buf.store_int(1, 0)
	buf.store_int(2, 0)
	buf.store_int(3, 0)
	var carry = 0
	var i = 0
	while i < 300; i += 1 {
		const uint64 v = buf.load_int(0) as uint64
		const uint64 sum = v + (4294967295 as uint64)
		if sum < v {
			carry += 1
		}
		buf.store_int(0, sum as int)
		buf.store_int(1, (buf.load_int(1) as uint64 + 3 as uint64) as int)
	}
	Console.write("\\{carry} \\{buf.load_int(0)} \\{buf.load_int(1)}")
}
`,
		"cycle_dead_moves_muladd",
		"0 1288490188500 900",
		{ raw: true },
	);

	test("a staging load copied into a home register loads it directly", () => {
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			".while_0:",
			"cmp x27, x15",
			"b.ge .end_while_0",
			"ldr x0, [x9, x27, lsl #3]",
			"mov x16, x0",
			"ldr x0, [x9, x15, lsl #3]",
			"mov x17, x0",
			"str x17, [x9, x27, lsl #3]",
			"str x16, [x9, x15, lsl #3]",
			"add x27, x27, #1",
			"sub x15, x15, #1",
			"b .while_0",
			".end_while_0:",
			// x0 is the return register: written here, so dead in the loop.
			"mov x0, #0",
			"ret",
		]);
		const text = out.join("\n");
		expect(text).toContain("ldr x16, [x9, x27, lsl #3]");
		expect(text).toContain("ldr x17, [x9, x15, lsl #3]");
		expect(text).not.toMatch(/mov x1[67], x0|mov x0, x1[67]/);
	});

	test("a staging load whose register stays live keeps its shape", () => {
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			".while_0:",
			"cmp x27, x15",
			"b.ge .end_while_0",
			"ldr x0, [x9, x27, lsl #3]",
			"mov x16, x0",
			"add x14, x14, x0",
			"str x16, [x9, x15, lsl #3]",
			"add x27, x27, #1",
			"b .while_0",
			".end_while_0:",
			"str x14, [x29, #16]",
			"ret",
		]);
		const text = out.join("\n");
		expect(text).toContain("ldr x0, [x9, x27, lsl #3]");
		expect(text).toContain("mov x16, x0");
	});

	test("a loop-invariant frame address hoists above the header", () => {
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			".while_0:",
			"cmp x27, x15",
			"b.ge .end_while_0",
			"add x9, x29, #328",
			"ldr x16, [x9, x27, lsl #3]",
			"add x9, x29, #328",
			"str x16, [x9, x15, lsl #3]",
			"add x27, x27, #1",
			"b .while_0",
			".end_while_0:",
			"ret",
		]);
		const text = out.join("\n");
		expect(text).toMatch(/add x9, x29, #328\n\.while_0:/);
		expect(text.match(/add x9, x29, #328/g)?.length).toBe(1);
	});

	test("a frame address register written otherwise in the cycle stays put", () => {
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			".while_0:",
			"cmp x27, x15",
			"b.ge .end_while_0",
			"add x9, x29, #328",
			"ldr x16, [x9, x27, lsl #3]",
			"add x9, x29, #64",
			"str x16, [x9, x15, lsl #3]",
			"add x27, x27, #1",
			"b .while_0",
			".end_while_0:",
			"ret",
		]);
		const text = out.join("\n");
		expect(text).toMatch(/\.while_0:\ncmp x27, x15\nb\.ge \.end_while_0\nadd x9, x29, #328/);
		expect(text).toContain("add x9, x29, #64");
	});

	test("dead moves outside a cycle go too; a move a call or the return reads stays", () => {
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"mov x9, x19",
			"mov x2, x20",
			"mov x1, x21",
			"bl g",
			"mov x3, x0",
			"mov x1, x22",
			"ldp x29, x30, [sp], #16",
			"ret",
		]);
		// x9 is no argument register and is clobbered by the call; x3 is never
		// read. x2 and x1 feed the call, and the last x1 is a return register.
		expect(out).not.toContain("mov x9, x19");
		expect(out).not.toContain("mov x3, x0");
		expect(out).toContain("mov x2, x20");
		expect(out).toContain("mov x1, x21");
		expect(out).toContain("mov x1, x22");
	});

	test("an atomic add reads its operand register", () => {
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"mov x1, x20",
			"add x8, x19, #8",
			"ldaddal x1, x0, [x8]",
			"ldp x29, x30, [sp], #16",
			"ret",
		]);
		expect(out).toContain("mov x1, x20");
	});

	test("an indirect call reads its target; a dead load or constant goes", () => {
		const out = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"ldr x10, [x19]",
			"ldr x10, [x10, #8]",
			"ldr x3, [x19, #16]",
			"lsl x4, x20, #3",
			"mov x0, x19",
			"blr x10",
			"ldp x29, x30, [sp], #16",
			"ret",
		]);
		expect(out).toContain("ldr x10, [x19]");
		expect(out).toContain("ldr x10, [x10, #8]");
		// x3 and x4 are argument registers a call may read: they stay.
		expect(out).toContain("ldr x3, [x19, #16]");
		const dead = prune([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"ldr x11, [x19, #16]",
			"lsl x12, x20, #3",
			"ldr x9, [x19], #8",
			"mov x0, x19",
			"bl g",
			"ldp x29, x30, [sp], #16",
			"ret",
		]);
		expect(dead).not.toContain("ldr x11, [x19, #16]");
		expect(dead).not.toContain("lsl x12, x20, #3");
		// A write-back load also moves its base: it stays.
		expect(dead).toContain("ldr x9, [x19], #8");
	});
});

describe("asm_dead_frame", () => {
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
});

describe("asm_dead_labels", () => {
	function run(lines: string[]): string[] {
		return drop_dead_labels_lines(lines).filter((l) => l.trim() !== "");
	}

	test("an unreferenced local label is dropped", () => {
		expect(run(["Lend_4:", "add x0, x0, #1", "L.while_update_2:", "ret"])).toEqual([
			"add x0, x0, #1",
			"ret",
		]);
	});

	test("the return label of an inlined body goes once nothing branches to it", () => {
		for (const label of [".inline_fn_ret_92:", ".inline_ret_3:"]) {
			expect(run(["add x0, x0, #1", label, "ret"])).toEqual(["add x0, x0, #1", "ret"]);
		}
		const lines = ["cbz x0, .inline_fn_ret_92", ".inline_fn_ret_92:", "ret"];
		expect(run(lines)).toEqual(lines);
	});

	test("labels named by a branch, adr or data stay", () => {
		const lines = [
			"L.w:",
			"cbz x0, L.end",
			"adr x1, L.str",
			"b L.w",
			"L.end:",
			"ret",
			"L.str:",
			".quad L.tab",
			"L.tab:",
		];
		expect(run(lines)).toEqual(lines);
	});

	test("non-local labels stay even when unreferenced", () => {
		const lines = ["_main:", "uint_hash:", "1:", "ret"];
		expect(run(lines)).toEqual(lines);
	});

	test("a label is not a reference to itself or a longer name", () => {
		expect(run(["L.a:", "b L.ab", "L.ab:"])).toEqual(["b L.ab", "L.ab:"]);
	});

	test("a label line with trailing data is left alone", () => {
		const lines = ['L.fmt: .asciz "%f"', "ret"];
		expect(run(lines)).toEqual(lines);
	});

	test("a function entry after a directive stays", () => {
		const lines = ["ret", ".p2align 2", "List_Op_reserve:", "ret"];
		expect(run(lines)).toEqual(lines);
	});

	describe("asm_local_labels", () => {
		// Internal control-flow labels move to the assembler-local prefix (Mach-O
		// `L`, ELF `.L`) with every reference; function labels never change.

		const SRC = [
			"advance:",
			".globl _advance",
			"_advance = advance",
			".while_3:",
			"cbz x0, end_4",
			"b .Lcb_2",
			".Lcb_2:",
			"adrp x1, .Lfmt_1@PAGE",
			".Lfmt_1:",
			"end_4:",
			"sw_next_1_7:",
			"else_9:",
			"b .while_3",
			"bl string_trim",
			"send_4:",
			"b send_4",
			"string_trim:",
			"ret",
		].join("\n");

		test("macOS: internal labels and their references take the L prefix", () => {
			expect(localize_labels(SRC, "macos").split("\n")).toEqual([
				"advance:",
				".globl _advance",
				"_advance = advance",
				"L.while_3:",
				"cbz x0, Lend_4",
				"b Lcb_2",
				"Lcb_2:",
				"adrp x1, Lfmt_1@PAGE",
				"Lfmt_1:",
				"Lend_4:",
				"Lsw_next_1_7:",
				"Lelse_9:",
				"b L.while_3",
				"bl string_trim",
				"send_4:",
				"b send_4",
				"string_trim:",
				"ret",
			]);
		});

		test("linux: .L labels stay; the rest take the .L prefix", () => {
			const out = localize_labels(SRC, "linux").split("\n");
			expect(out[3]).toBe(".Lwhile_3:");
			expect(out[4]).toBe("cbz x0, .Lend_4");
			expect(out[5]).toBe("b .Lcb_2");
			expect(out[10]).toBe(".Lsw_next_1_7:");
		});

		test("a rename that would collide keeps the old name", () => {
			const src = [".Lend_4:", "b .Lend_4", "end_4:", "b end_4"].join("\n");
			expect(localize_labels(src, "macos").split("\n")).toEqual([
				"Lend_4:",
				"b Lend_4",
				"end_4:",
				"b end_4",
			]);
		});
	});
});

describe("asm_pair_stores", () => {
	test("merges adjacent 64-bit stores to consecutive words into one stp", () => {
		const lines = ["f:", "str x0, [x9, #0]", "str x1, [x9, #8]", "ret"];
		const out = pair_stores_lines(lines);
		expect(out).toEqual(["f:", "stp x0, x1, [x9]", "", "ret"]);
	});

	test("merges non-zero offsets, blank lines and comments between stores", () => {
		const lines = [
			"f:",
			"str x2, [x19, #16] // second field",
			"// paired field",
			"str xzr, [x19, #24]",
			"ret",
		];
		const out = pair_stores_lines(lines);
		expect(out[1]).toBe("stp x2, xzr, [x19, #16] // second field");
		expect(out[3]).toBe("");
	});

	test("leaves non-consecutive, mismatched-base and unencodable stores alone", () => {
		const gap = ["f:", "str x0, [x9, #0]", "str x1, [x9, #16]", "ret"];
		expect(pair_stores_lines(gap)).toBe(gap);
		const bases = ["f:", "str x0, [x9, #0]", "str x1, [x10, #8]", "ret"];
		expect(pair_stores_lines(bases)).toBe(bases);
		const label = ["f:", "str x0, [x9, #0]", "L1:", "str x1, [x9, #8]", "ret"];
		expect(pair_stores_lines(label)).toBe(label);
		const wide = ["f:", "str w0, [x9, #0]", "str x1, [x9, #8]", "ret"];
		expect(pair_stores_lines(wide)).toBe(wide);
		const tooFar = ["f:", "str x0, [x9, #504]", "str x1, [x9, #512]", "ret"];
		expect(pair_stores_lines(tooFar)).toBe(tooFar);
		const writeback = ["f:", "str x0, [x9], #8", "str x1, [x9, #8]", "ret"];
		expect(pair_stores_lines(writeback)).toBe(writeback);
	});

	test("kill switch leaves the text unchanged", () => {
		const lines = ["f:", "str x0, [x9, #0]", "str x1, [x9, #8]", "ret"];
		set_pair_stores_enabled(false);
		try {
			expect(pair_stores_lines(lines)).toBe(lines);
		} finally {
			set_pair_stores_enabled(true);
		}
	});
});
