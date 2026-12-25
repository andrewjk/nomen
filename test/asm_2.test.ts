import fs from "node:fs";
import path from "node:path";

import { expect, test, afterEach, describe } from "vite-plus/test";

import build from "../src/build";
import { branch_cinc_lines } from "../src/build_aarch64/asm_branch_cinc";
import { eliminate_dead_cycle_moves } from "../src/build_aarch64/asm_cycle_dead_moves";
import { drop_dead_labels_lines } from "../src/build_aarch64/asm_dead_labels";
import {
	element_promote_lines,
	set_element_promote_enabled,
} from "../src/build_aarch64/asm_element_promote";
import {
	fold64_enabled,
	fold_64bit_arithmetic,
	set_fold64_enabled,
} from "../src/build_aarch64/asm_fold64";
import {
	foreign_direct_calls_lines,
	register_passthrough_foreign,
	reset_passthrough_foreign,
	set_foreign_direct_calls_enabled,
} from "../src/build_aarch64/asm_foreign_direct";
import { eliminate_dead_fp_values, set_fp_dce_enabled } from "../src/build_aarch64/asm_fp_dce";
import { thread_jumps_lines } from "../src/build_aarch64/asm_jump_thread";
import {
	convert_float_selects,
	eliminate_duplicate_fpr_loads,
	set_dup_load_cse_enabled,
	set_float_select_enabled,
} from "../src/build_aarch64/asm_load_cse";
import { find_loops, loop_carry_lines } from "../src/build_aarch64/asm_loop_carry";
import { rotate_loops_lines } from "../src/build_aarch64/asm_loop_rotate";
import {
	eliminate_dead_copy_moves,
	set_dead_move_elimination_enabled,
} from "../src/build_aarch64/asm_opt";
import { push_pop_forward_lines } from "../src/build_aarch64/asm_push_pop";
import { elide_unused_saves } from "../src/build_aarch64/asm_unused_saves";
import { validate_asm, lift_functions } from "../src/build_aarch64/lift_asm";
import { fold_asm_constants } from "../src/build_common/fold_asm_constants";
import { remove_unreferenced_blocks } from "../src/build_common/optimize_asm";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw } from "./parse_with_imports";

describe("asm_dead_moves", () => {
	/**
	 * Dead copy-mv elimination (ASM_PLAN_4 SLP follow-on): `mov xD, xS`
	 * whose destination is never read below — before redefinition, on every
	 * path — is dropped. The soundness model is the two-set backward scan
	 * (live + control-flow taint); these tests pin the cases its development
	 * got wrong: switch-arm joins, def-and-read chains, call arguments,
	 * return values, and fat returns through branches.
	 *
	 * The pass ships default-OFF (measured-loss convention: −1.3…−1.5% on
	 * nbody 5M — the removed `.at()` markers executed in the OoO shadow);
	 * every prune expectation opts in for the call and restores afterwards.
	 */
	function with_pass(run: () => void): void {
		set_dead_move_elimination_enabled(true);
		try {
			run();
		} finally {
			set_dead_move_elimination_enabled(false);
		}
	}

	test("straight-line dead staging marker is pruned", () => {
		with_pass(() => {
			const code = "mov x0, x26\nldr d0, [x26, #8]\nfmov d9, d0";
			expect(eliminate_dead_copy_moves(code)).toBe("ldr d0, [x26, #8]\nfmov d9, d0");
		});
	});

	test("a read below keeps the mv", () => {
		with_pass(() => {
			const code = "mov x0, x26\nadd x0, x0, x1\nbl _memcpy";
			expect(eliminate_dead_copy_moves(code)).toBe(code);
		});
	});

	test("def-and-read instruction keeps its own feeding mv", () => {
		with_pass(() => {
			const code = "mov x9, x19\nadd x9, x9, #16";
			expect(eliminate_dead_copy_moves(code)).toBe(code);
		});
	});

	test("switch arms are never pruned (join liveness)", () => {
		with_pass(() => {
			// x13 is defined on every arm and read at the join — a linear-scan
			// universe reset let one arm's definition kill the other arm's
			// need and corrupted switch lowering; the taint model keeps all.
			const code = [
				"mov x13, x0",
				"mov x2, x12",
				"cmp x1, x2",
				"b.hs sw_next",
				"mov x13, #1",
				"b end_switch",
				"sw_next:",
				"mov x2, x12",
				"mov x13, x28",
				"end_switch:",
				"mov x0, x13",
				"str x0, [x19]",
			].join("\n");
			expect(eliminate_dead_copy_moves(code)).toBe(code);
		});
	});

	test("call arguments keep their staging moves", () => {
		with_pass(() => {
			const code = "mov x3, x19\nmov x2, x1\nbl _snprintf";
			expect(eliminate_dead_copy_moves(code)).toBe(code);
		});
	});

	test("return-value moves survive the ret boundary", () => {
		with_pass(() => {
			const code = "mov x0, x19\nret";
			expect(eliminate_dead_copy_moves(code)).toBe(code);
			// …and nothing crosses the function boundary: a dead mv AFTER
			// the ret (the next function's body) is pruned even though the
			// same shape before the ret is kept — the ret's x0 doesn't reach
			// it.
			const two = "mov x0, x19\nret\nmov x0, x19\nstrb w2, [x19, x1]";
			expect(eliminate_dead_copy_moves(two)).toBe("mov x0, x19\nret\nstrb w2, [x19, x1]");
		});
	});

	test("fat returns through branches are kept (b flows to ret)", () => {
		with_pass(() => {
			// `mov x1, x0` feeds the ret via the branch target — pruning it
			// returned garbage length halves (the first crash receipt).
			const code = "bl _snprintf\nmov x1, x0\nb .Lend\n.Lend:\nldp x29, x30, [sp], #16\nret";
			expect(eliminate_dead_copy_moves(code)).toBe(code);
		});
	});

	test("kill-switch restores the text byte-identically", () => {
		const code = "mov x0, x26\nldr d0, [x26, #8]\nfmov d9, d0";
		set_dead_move_elimination_enabled(false);
		try {
			expect(eliminate_dead_copy_moves(code)).toBe(code);
		} finally {
			set_dead_move_elimination_enabled(true);
		}
		expect(eliminate_dead_copy_moves(code)).toBe("ldr d0, [x26, #8]\nfmov d9, d0");
		set_dead_move_elimination_enabled(false);
	});

	test("w-register siblings share fate (w write defines x view)", () => {
		with_pass(() => {
			const code = "mov w1, w9\nstrb w1, [x0]";
			expect(eliminate_dead_copy_moves(code)).toBe(code);
		});
	});
});

describe("asm_element_promote", () => {
	afterEach(() => set_element_promote_enabled(true));

	function run(lines: string[]): string[] {
		const out = element_promote_lines(lines);
		expect(validate_asm(out.join("\n"))).toEqual([]);
		return out.map((l) => l.trim()).filter((l) => l !== "");
	}

	/** The loops benchmark's kernel's inner loop after the slot passes: a[i] (int32,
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
			kernel([
				"ldr w1, [x9, x15, lsl #2]",
				"add x1, x1, #1",
				"lsl x2, x15, #2",
				"str w1, [x9, x2]",
			]),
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
		const half = kernel([
			"ldr w1, [x9, x15, lsl #1]",
			"add x1, x1, #1",
			"str w1, [x9, x15, lsl #1]",
		]);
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
// The loops benchmark's kernel and its variants: one element per inner loop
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
});

describe("asm_fold64", () => {
	const batch = output_batch("asm_fold64");

	// PERF_PLAN item 15 — the 64-bit arithmetic folds (the FOLLOWUP.md trio):
	// immediate shift counts, field-value forwarding, and constant
	// materialization. The Random.next receipt is the reference shape: splitmix64
	// is pure Nomen and the aarch64 emission paid ~40 instructions where a raw
	// `#arch` body was ~14 — a register-materialized shift count per `>>`, a
	// store-then-reload of `self.state`, and a movz + three-movk chain per 64-bit
	// literal.

	function fold(asm: string[]): string[] {
		const out = fold_64bit_arithmetic(asm.join("\n"));
		return out.split("\n");
	}

	function fold_validated(asm: string[]): string {
		// Every test transformation must still lift clean (the literal ldr form
		// is a contracted shape in asm_ir.ts).
		const out = fold_64bit_arithmetic(asm.join("\n"));
		expect(validate_asm(out)).toEqual([]);
		return out;
	}

	// --- Fold 1: immediate shift counts -----------------------------------------

	test("register shift count folds to the immediate form (count reg == dest)", () => {
		const out = fold([
			"f:",
			"mov x12, x0",
			"mov x0, #30",
			"lsr x0, x12, x0",
			"eor x0, x12, x0",
			"ret",
		]);
		expect(out).toContain("lsr x0, x12, #30");
		expect(out).not.toContain("mov x0, #30");
		// the eor still reads the pre-shift value through x12
		expect(out).toContain("eor x0, x12, x0");
	});

	test("count reg != dest folds when the count reg is redefined before its next read", () => {
		const out = fold(["f:", "mov x9, #5", "lsl x1, x2, x9", "mov x9, x3", "add x1, x1, x9", "ret"]);
		expect(out).toContain("lsl x1, x2, #5");
		expect(out).not.toContain("mov x9, #5");
	});

	test("count reg read after the shift keeps its mov; the shift takes the immediate", () => {
		const out = fold(["f:", "mov x9, #5", "lsl x1, x2, x9", "add x3, x9, x4", "ret"]);
		expect(out).toContain("mov x9, #5");
		expect(out).toContain("lsl x1, x2, #5");
		expect(out).toContain("add x3, x9, x4");
	});

	test("count reg feeding the DATA path never folds", () => {
		// xR == xS: the mov redefines the shifted source, so the register form
		// and the immediate form read different values.
		const out = fold(["f:", "mov x0, #30", "lsr x0, x0, x0", "ret"]);
		expect(out).toContain("mov x0, #30");
		expect(out).toContain("lsr x0, x0, x0");
	});

	test("out-of-range counts keep the register form", () => {
		const out = fold([
			"f:",
			"mov x0, #64",
			"lsr x0, x1, x0",
			"mov w3, #32",
			"lsl w3, w4, w3",
			"ret",
		]);
		expect(out).toContain("mov x0, #64");
		expect(out).toContain("lsr x0, x1, x0");
		expect(out).toContain("mov w3, #32");
		expect(out).toContain("lsl w3, w4, w3");
	});

	test("w-register shifts fold within the 5-bit range", () => {
		const out = fold(["f:", "mov w0, #4", "lsr w0, w2, w0", "ret"]);
		expect(out).toContain("lsr w0, w2, #4");
		expect(out).not.toContain("mov w0, #4");
	});

	test("a label between the count mov and the shift refuses", () => {
		const out = fold(["f:", "mov x0, #30", ".else_0:", "lsr x0, x12, x0", "ret"]);
		expect(out).toContain("mov x0, #30");
		expect(out).toContain("lsr x0, x12, x0");
	});

	// --- Fold 2: field-value forwarding -----------------------------------------

	test("store + receiver re-derivation + reload forwards the stored register", () => {
		// the Random.next shape: self.state = ...; var z = self.state
		const out = fold_validated([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x0, [x19, #8]",
			"mov x0, x19",
			"ldr x0, [x0, #8]",
			"mov x12, x0",
			"ret",
		]);
		expect(out).toContain("str x0, [x19, #8]");
		// xD == xV: the whole re-derivation + reload disappears
		expect(out).not.toContain("mov x0, x19");
		expect(out).not.toContain("ldr x0, [x0, #8]");
		expect(out).toContain("mov x12, x0");
	});

	test("store + direct reload forwards when the destinations differ", () => {
		const out = fold(["f:", "str x1, [x19, #16]", "ldr x2, [x19, #16]", "add x0, x2, x1", "ret"]);
		expect(out).toContain("str x1, [x19, #16]");
		expect(out).toContain("mov x2, x1");
		expect(out).not.toContain("ldr x2, [x19, #16]");
	});

	test("a call between the store and the reload refuses", () => {
		const out = fold([
			"f:",
			"str x0, [x19, #8]",
			"bl mutate",
			"mov x0, x19",
			"ldr x0, [x0, #8]",
			"ret",
		]);
		expect(out).toContain("bl mutate");
		expect(out).toContain("ldr x0, [x0, #8]");
	});

	test("a different slot offset refuses", () => {
		const out = fold(["f:", "str x1, [x19, #16]", "ldr x2, [x19, #24]", "ret"]);
		expect(out).toContain("ldr x2, [x19, #24]");
	});

	test("a different base refuses", () => {
		const out = fold(["f:", "str x1, [x19, #16]", "ldr x2, [x20, #16]", "ret"]);
		expect(out).toContain("ldr x2, [x20, #16]");
	});

	test("a width mismatch refuses", () => {
		const out = fold(["f:", "str x0, [x19, #8]", "ldr w1, [x0, #8]", "ret"]);
		expect(out).toContain("ldr w1, [x0, #8]");
	});

	test("w-store forwards to a w-reload", () => {
		const out = fold(["f:", "str w0, [x19, #12]", "mov x9, x19", "ldr w1, [x9, #12]", "ret"]);
		expect(out).toContain("str w0, [x19, #12]");
		expect(out).toContain("mov w1, w0");
		expect(out).not.toContain("ldr w1, [x9, #12]");
	});

	// --- Fold 3: constant materialization ---------------------------------------

	test("a full-width movz/movk chain becomes one literal-pool load", () => {
		const out = fold_validated([
			"f:",
			"ldr x1, [x0, #8]",
			"movz x2, #31765",
			"movk x2, #32586, lsl #16",
			"movk x2, #31161, lsl #32",
			"movk x2, #40503, lsl #48",
			"add x0, x1, x2",
			"ret",
		]);
		expect(out).toContain("ldr x2, .LC64_0");
		expect(out).not.toContain("movz");
		expect(out).not.toContain("movk");
		// the pool sits after the function's final ret, before whatever follows
		const lines = out.split("\n");
		const ret_idx = lines.findIndex((l) => l.trim() === "ret");
		expect(ret_idx).toBeGreaterThan(-1);
		expect(lines.slice(ret_idx + 1, ret_idx + 3)).toEqual([
			"\t.LC64_0:",
			"\t.quad -7046029254386353131", // 0x9E3779B97F4A7C15 signed
		]);
	});

	test("a movn-headed chain pools its inverted pattern", () => {
		const out = fold_validated([
			"f:",
			"movn x2, #1",
			"movk x2, #4660, lsl #16",
			"movk x2, #4660, lsl #32",
			"ret",
		]);
		expect(out).toContain("ldr x2, .LC64_0");
		// movn sets every bit above the inverted 16-bit field, so the pattern is
		// 0xFFFFFFFF_1234_FFFE (chunks 1 and 2 replaced by the movk links)
		expect(out).toContain(".quad -261460123648002");
	});

	test("a one-link chain keeps the movz/movk form", () => {
		const out = fold(["f:", "movz x2, #4660", "movk x2, #1, lsl #16", "add x0, x0, x2", "ret"]);
		expect(out).toContain("movz x2, #4660");
		expect(out).toContain("movk x2, #1, lsl #16");
	});

	test("identical constants in one function share a pool entry", () => {
		const out = fold_validated([
			"f:",
			"movz x2, #31765",
			"movk x2, #32586, lsl #16",
			"movk x2, #31161, lsl #32",
			"movk x2, #40503, lsl #48",
			"add x0, x0, x2",
			"movz x3, #31765",
			"movk x3, #32586, lsl #16",
			"movk x3, #31161, lsl #32",
			"movk x3, #40503, lsl #48",
			"add x0, x0, x3",
			"ret",
		]);
		expect(out).toContain("ldr x2, .LC64_0");
		expect(out).toContain("ldr x3, .LC64_0");
		expect(out.split(".quad").length - 1).toBe(1);
	});

	test("a function with no reachable ret keeps its chains", () => {
		const asm = [
			"f:",
			"movz x2, #31765",
			"movk x2, #32586, lsl #16",
			"movk x2, #31161, lsl #32",
			"movk x2, #40503, lsl #48",
			"add x0, x0, x2",
			"br x5",
		];
		const out = fold_64bit_arithmetic(asm.join("\n"));
		expect(out).toBe(asm.join("\n"));
	});

	// --- Kill switch ------------------------------------------------------------

	test("the kill switch returns the text unchanged", () => {
		const asm = [
			"f:",
			"mov x0, #30",
			"lsr x0, x12, x0",
			"movz x2, #31765",
			"movk x2, #32586, lsl #16",
			"movk x2, #31161, lsl #32",
			"movk x2, #40503, lsl #48",
			"ret",
		].join("\n");
		const was = fold64_enabled();
		set_fold64_enabled(false);
		try {
			expect(fold_64bit_arithmetic(asm)).toBe(asm);
			set_fold64_enabled(true);
			expect(fold_64bit_arithmetic(asm)).not.toBe(asm);
		} finally {
			set_fold64_enabled(was);
		}
	});

	// --- The Random.next receipt, end to end ------------------------------------

	function build_aarch64(source: string): string {
		const parsed = parse_with_imports(source, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", audit: false });
		expect(result.errors ?? []).toEqual([]);
		return result.code;
	}

	const SPLITMIX_PROGRAM = `
mv struct R {
	var uint64 state = 0

	func #init = (ref self, uint64 seed) {
		self.state = seed
	}

	func next = (ref self, out uint64) {
		self.state = self.state + 0x9E3779B97F4A7C15
		var uint64 z = self.state
		z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
		z = (z ^ (z >> 27)) * 0x94D049BB133111EB
		return z ^ (z >> 31)
	}
}

var R r = R(42)
Console.write("\\{r.next()}\\n")
Console.write("\\{r.next()}\\n")
`;

	test("the splitmix body carries all three folds", () => {
		const code = build_aarch64(SPLITMIX_PROGRAM);
		const start = code.indexOf("R_next:");
		const end = code.indexOf(".return_R_next:", start);
		const body = code.slice(start, end);
		// immediate shift counts
		expect(body).toContain("lsr x0, x12, #30");
		expect(body).toContain("lsr x0, x12, #27");
		expect(body).toContain("lsr x0, x12, #31");
		expect(body).not.toContain("movz");
		expect(body).not.toContain("movk");
		// constant materialization — one pooled load per literal
		expect(body).toContain("ldr x2, .LC64_0");
		expect(body).toContain("ldr x2, .LC64_1");
		expect(body).toContain("ldr x2, .LC64_2");
		// field-value forwarding — the store is not followed by a reload
		// Through the receiver: x19, or the spare a frameless leaf renames it to.
		expect(body).toMatch(/str x\d+, \[x\d+, #8\]/);
		expect(body).not.toContain("ldr x0, [x0, #8]");
		// the pool sits after the epilogue's ret
		const pool = code.slice(code.indexOf("\t.LC64_0:"));
		expect(pool).toContain(".quad -7046029254386353131");
		expect(pool).toContain(".quad -4658895280553007687");
		expect(pool).toContain(".quad -7723592293110705685");
		// instruction count: the receipt. Body lines before the folds: 43.
		const instrs = body
			.split("\n")
			.filter((l) => l.trim() && !l.trim().endsWith(":") && !l.trim().startsWith("."));
		expect(instrs.length).toBeLessThanOrEqual(28);
	});

	batch.test(
		"behavioral: the splitmix64 sequence is unchanged (both backends)",
		SPLITMIX_PROGRAM,
		"fold64_splitmix",
		"13679457532755275413\n2949826092126892291\n",
	);
});

describe("asm_foreign_direct", () => {
	// A call to a pass-through `foreign func` adapter calls the C symbol directly
	// (asm_foreign_direct.ts); adapters that move arguments or fix up the result
	// keep their callers.

	afterEach(() => {
		set_foreign_direct_calls_enabled(true);
		reset_passthrough_foreign();
	});

	const caller = [
		".p2align 2",
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"bl foreign_memcpy",
		"adr x9, foreign_memcpy",
		"bl foreign_memcpy_x",
		"bl foreign_strncmp",
		"ldp x29, x30, [sp], #16",
		"ret",
	];

	test("foreign direct -- a call to a pass-through adapter calls the symbol", () => {
		register_passthrough_foreign("foreign_memcpy", "_memcpy");
		const out = foreign_direct_calls_lines(caller);
		expect(out).toContain("bl _memcpy");
		expect(out).not.toContain("bl foreign_memcpy");
		// Only the exact label, and only direct calls: an address use keeps the
		// adapter, and other adapters keep their callers.
		expect(out).toContain("adr x9, foreign_memcpy");
		expect(out).toContain("bl foreign_memcpy_x");
		expect(out).toContain("bl foreign_strncmp");
	});

	test("foreign direct -- a narrow result extends right after the direct call", () => {
		register_passthrough_foreign("foreign_memcpy", "_memcpy", "sxtw x0, w0");
		const out = foreign_direct_calls_lines(caller);
		const at = out.indexOf("bl _memcpy");
		expect(at).toBeGreaterThan(-1);
		expect(out[at + 1]).toBe("sxtw x0, w0");
		// The original (unrewritten) adapter call keeps its own line.
		expect(out).not.toContain("bl foreign_memcpy");
		// Conflicting extension records disable the rewrite.
		register_passthrough_foreign("foreign_memcpy", "_memcpy", "mov w0, w0");
		expect(foreign_direct_calls_lines(caller)).toBe(caller);
	});

	test("foreign direct -- nothing registered, conflicting records, or switched off", () => {
		expect(foreign_direct_calls_lines(caller)).toBe(caller);
		register_passthrough_foreign("foreign_memcpy", "_memcpy");
		register_passthrough_foreign("foreign_memcpy", "_memmove");
		expect(foreign_direct_calls_lines(caller)).toBe(caller);
		reset_passthrough_foreign();
		register_passthrough_foreign("foreign_memcpy", "_memcpy");
		set_foreign_direct_calls_enabled(false);
		expect(foreign_direct_calls_lines(caller)).toBe(caller);
	});

	const PROGRAM = `import System

foreign func strlen = (string s, out int)
foreign func labs = (int n, out int)
foreign func strncmp = (string a, string b, int n, out int)
foreign func getenv = (string name, out string)

// The foreign call is the last thing the function does.
func len_of = (string s, out int) {
	return strlen(s)
}

pub func main = () {
	var total = 0
	var i = 0
	while i < 5; i += 1 {
		total += len_of("abc") + labs(-i) + 12
	}
	const same = strncmp("abcdef", "abcxyz", 3) == 0
	const differ = strncmp("abcdef", "abcxyz", 4) != 0
	const missing = getenv("NOMEN_SURELY_UNSET_VAR")
	Console.write_line("\\{total} \\{same} \\{differ} [\\{missing}]")
}
`;

	test("foreign direct -- pass-through adapters are called directly, others are not", () => {
		const parsed = parse_raw(PROGRAM, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", optimize: true });
		expect(result.errors ?? []).toEqual([]);
		const lines = result.code.split("\n").map((l) => l.trim());
		// strlen and labs take their arguments where the adapter would
		// hand them over and return x0 unchanged.
		for (const sym of ["_strlen", "_labs"]) expect(lines).toContain(`bl ${sym}`);
		for (const label of ["foreign_strlen", "foreign_labs"]) {
			expect(lines).not.toContain(`bl ${label}`);
			expect(lines).not.toContain(`b ${label}`);
		}
		// strncmp moves its arguments (each string is a ptr/len pair) and getenv
		// wraps its result: both keep the adapter.
		expect(lines).toContain("bl foreign_strncmp");
		expect(lines).toContain("bl foreign_getenv");
	});

	test("foreign direct -- switched off, every call goes through the adapter", () => {
		set_foreign_direct_calls_enabled(false);
		const parsed = parse_raw(PROGRAM, { arch: "aarch64" });
		const result = build(parsed.root, { arch: "aarch64", optimize: true });
		const lines = result.code.split("\n").map((l) => l.trim());
		// (len_of's call may become a tail jump to the adapter.)
		expect(lines.some((l) => /^bl? foreign_strlen$/.test(l))).toBe(true);
		expect(lines).toContain("bl foreign_labs");
		// Only the adapter itself calls the symbol.
		expect(lines.filter((l) => l === "bl _labs").length).toBe(1);
	});

	test("foreign direct -- end to end", async () => {
		await build_and_check_output(PROGRAM, "foreign_direct_calls", "85 true true []\n", true);
	});
});

describe("asm_fp_dce", () => {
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
});

describe("asm_jump_thread", () => {
	function run(lines: string[]): string[] {
		return thread_jumps_lines(lines).filter((l) => l.trim() !== "");
	}

	test("a branch to a lone `b X` goes to X", () => {
		const out = run([
			"b.lt Lelse",
			"add x0, x0, #1",
			"b Lend",
			"Lelse:",
			"b L.exit",
			"Lend:",
			"ret",
			"L.exit:",
			"ret",
		]);
		expect(out[0]).toBe("b.lt L.exit");
	});

	test("the whole if/else chain collapses with the label drop", () => {
		const lines = [
			"L.w:",
			"cmp x0, #57",
			"b.gt Lelse",
			"add x24, x24, #1",
			"b Lend",
			"Lelse:",
			"b L.end",
			"Lend:",
			"b L.w",
			"L.end:",
			"ret",
		];
		const out = thread_jumps_lines(drop_dead_labels_lines(thread_jumps_lines(lines))).filter(
			(l) => l.trim() !== "",
		);
		expect(out).toEqual([
			"L.w:",
			"cmp x0, #57",
			"b.gt L.end",
			"add x24, x24, #1",
			"b L.w",
			"L.end:",
			"ret",
		]);
	});

	test("cbz/cbnz thread, tbz does not", () => {
		const out = run(["cbz x1, La", "tbz x1, #3, La", "ret", "La:", "b Lb", "Lb:", "ret"]);
		expect(out[0]).toBe("cbz x1, Lb");
		expect(out[1]).toBe("tbz x1, #3, La");
	});

	test("a jump cycle stops threading", () => {
		const lines = ["b La", "La:", "b Lb", "Lb:", "b La"];
		const out = run(lines);
		expect(out).toContain("La:");
		expect(out).toContain("Lb:");
	});

	test("code after an unconditional branch goes up to the next label or directive", () => {
		expect(run(["b L1", "mov x0, #1", "add x0, x0, #2", "L1:", "ret"])).toEqual(["L1:", "ret"]);
		expect(run(["ret", "mov x0, #1", ".p2align 2", "f:", "ret"])).toEqual([
			"ret",
			".p2align 2",
			"f:",
			"ret",
		]);
	});

	test("a computed branch keeps the code after a b", () => {
		const lines = ["br x9", "b L1", "b L2", "L1:", "ret", "L2:", "ret"];
		expect(run(lines)).toEqual(lines);
	});

	test("a jump to the next label goes", () => {
		expect(run(["b L1", "L0:", "L1:", "ret"])).toEqual(["L0:", "L1:", "ret"]);
	});

	test("data and symbol assignments after a ret stay", () => {
		const lines = ["ret", "solar_mass: .double 39.4", "alias = target", "mov x0, #1"];
		expect(run(lines)).toEqual(lines);
	});
});

describe("asm_lift", () => {
	describe("asm lift validation", () => {
		test("clean function passes", () => {
			const asm = [
				"// header comment",
				".text",
				"_f:",
				"stp x29, x30, [sp, #-16]!",
				"mov x29, sp",
				"cmp x0, #10",
				"b.ge .Lbig",
				"add x0, x0, #1",
				"b .Ldone",
				".Lbig:",
				"sub x0, x0, #1",
				".Ldone:",
				"ldp x29, x30, [sp], #16",
				"ret",
			].join("\n");
			expect(validate_asm(asm)).toEqual([]);
		});

		test("a function named like a condition code is a branch label", () => {
			const asm = [
				"_f:",
				"stp x29, x30, [sp, #-16]!",
				"bl hi",
				"bl eq",
				"cbz x0, lo",
				"ldp x29, x30, [sp], #16",
				"ret",
				"hi:",
				"ret",
				"eq:",
				"ret",
				"lo:",
				"ret",
			].join("\n");
			expect(validate_asm(asm)).toEqual([]);
		});

		test("unknown mnemonic fails", () => {
			const errors = validate_asm(["_f:", "frobnicate x0, x1", "ret"].join("\n"));
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("unknown mnemonic 'frobnicate'");
		});

		test("wrong operand shape fails (integer op on d-registers)", () => {
			// The float compound-assignment bug class: integer add over double bits.
			const errors = validate_asm(
				["_f:", "ldr x1, [x29, #40]", "adr x0, _lit", "ldr x0, [x0]", "add x0, x1, x0", "ret"].join(
					"\n",
				),
			);
			expect(errors).toEqual([]);
			const bad = validate_asm(
				["_f:", "fmov d0, x0", "fmov d1, x1", "fadd x0, d1, d0", "ret"].join("\n"),
			);
			expect(bad.length).toBe(1);
			expect(bad[0].message).toContain("'fadd' operand shape mismatch");
		});

		test("branch to undefined label fails", () => {
			const errors = validate_asm(["_f:", "cmp x0, #0", "b.eq .Lnowhere", "ret"].join("\n"));
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("undefined label '.Lnowhere'");
		});

		test("conditional branch with no flag setter fails", () => {
			const errors = validate_asm(
				["_f:", "ldr x0, [x29, #8]", "b.eq .Lx", ".Lx:", "ret"].join("\n"),
			);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("no preceding flag-setting instruction");
		});

		test("flags survive non-flag instructions within a block", () => {
			const asm = ["_f:", "cmp x0, #0", "ldr x9, [x29, #16]", "b.ne .Lx", ".Lx:", "ret"].join("\n");
			expect(validate_asm(asm)).toEqual([]);
		});

		test("balanced frame passes and resets at function boundary", () => {
			const asm = [
				"_a:",
				"stp x29, x30, [sp, #-16]!",
				"sub sp, sp, #32",
				"add sp, sp, #32",
				"ldp x29, x30, [sp], #16",
				"ret",
				"_b:",
				"stp x29, x30, [sp, #-16]!",
				"bl _a",
				"ldp x29, x30, [sp], #16",
				"ret",
			].join("\n");
			expect(validate_asm(asm)).toEqual([]);
		});

		test("post-index push/pop pairs parse", () => {
			const asm = [
				"_f:",
				"str x0, [sp, #-16]!",
				"str x1, [sp, #-16]!",
				"ldr x1, [sp], #16",
				"ldr x0, [sp], #16",
				"ret",
			].join("\n");
			expect(validate_asm(asm)).toEqual([]);
		});

		test("ARM32-style branch aliases in raw library blocks are accepted", () => {
			const asm = ["_f:", "cmp w0, #0", "blt .Lx", ".Lx:", "ret"].join("\n");
			expect(validate_asm(asm)).toEqual([]);
		});

		test("call clobbers flags — cond after bl without cmp fails", () => {
			const asm = ["_f:", "cmp x0, #0", "bl _g", "b.lt .Lx", ".Lx:", "ret", "_g:", "ret"].join(
				"\n",
			);
			const errors = validate_asm(asm);
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("conditional 'b.lt'");
		});

		test("GNU numeric local labels (1:/2:) in raw blocks validate clean", () => {
			// The BigInt div128 shape: short branches over a push/pop call.
			const asm = [
				"_f:",
				"cmp x1, x3",
				"b.hs 1f",
				"mov x0, x2",
				"str x30, [sp, #-16]!",
				"bl ___udivti3",
				"ldr x30, [sp], #16",
				"b 2f",
				"1:",
				"mov x0, #-1",
				"2:",
				"ret",
			].join("\n");
			expect(validate_asm(asm)).toEqual([]);
		});

		test("numeric forward reference with no definition below fails", () => {
			// The only `1:` sits ABOVE the branch — `1f` looks downward only.
			const errors = validate_asm(["_f:", "1:", "cmp x0, #0", "b.hs 1f", "ret"].join("\n"));
			expect(errors.length).toBe(1);
			expect(errors[0].message).toContain("undefined label '1f'");
		});

		test("numeric backward reference resolves upward; dangling one fails", () => {
			const ok = validate_asm(["_f:", "1:", "cmp x0, #0", "b.ne 1b", "ret"].join("\n"));
			expect(ok).toEqual([]);
			const bad = validate_asm(
				["_f:", "cmp x0, #0", "b.ne 1b", "1:", "mov x0, #1", "ret"].join("\n"),
			);
			expect(bad.length).toBe(1);
			expect(bad[0].message).toContain("undefined label '1b'");
		});
	});

	describe("asm lift on real builds", () => {
		test("a representative program lifts clean, functions segmented", async () => {
			const input = `
var int total = 0
var int i = 0
while i < 5 {
	total += i * 3
	i += 1
}
Console.write(total.to_string())
Console.write("\\n")
var float f = 1.5
if f > 1.0 {
	Console.write("big\\n")
}
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			const lift = lift_functions(result.code);
			expect(lift.result.errors).toEqual([]);
			expect(lift.result.functions.length).toBeGreaterThan(1);
			// Round-trip fidelity: re-emitting the lifted lines is byte-identical.
			const rejoined = lift.result.lines.map((l) => l.text).join("\n");
			expect(rejoined).toBe(result.code);
		});

		test("a BigInt div_to build (raw numeric-label block) lifts clean", () => {
			// div128's `#arch: aarch64` body uses GNU numeric local labels
			// (`1:` / `b.hs 1f`) — the validator must resolve them, not reject.
			const input = `
var BigInt a = BigInt(100)
var BigInt b = BigInt(10)
var BigInt q = BigInt()
var BigInt rem = BigInt()
q.div_to(a, b, ref rem)
Console.write((q.get(0) as int).to_string())
Console.write("\\n")
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
		});
	});
});

describe("asm_load_cse", () => {
	/**
	 * Duplicate-FPR-load elimination + single-arm float conditional-select
	 * conversion (the mandelbrot escape check's scalar min-reduction —
	 * `s = x*x + y*y; if s < acc { acc = s }` — emitted four loads for two and
	 * a branchy fcmp+branch+fmov select). These tests pin the soundness edges:
	 * invalidation by stores/labels/register defs/calls, the single-reference
	 * label requirement, and the exact NaN-faithful condition inversion.
	 */

	function with_passes(run: () => void): void {
		set_dup_load_cse_enabled(true);
		set_float_select_enabled(true);
		try {
			run();
		} finally {
			set_dup_load_cse_enabled(false);
			set_float_select_enabled(false);
		}
	}

	test("same-destination duplicate load is deleted", () => {
		with_passes(() => {
			const code = [
				"ldr d0, [x7, x23, lsl #3]",
				"fmov d17, d0",
				"ldr d0, [x7, x23, lsl #3]",
				"fmov d18, d0",
				"fmul d16, d17, d18",
			].join("\n");
			const want = [
				"ldr d0, [x7, x23, lsl #3]",
				"fmov d17, d0",
				"fmov d18, d0",
				"fmul d16, d17, d18",
			].join("\n");
			expect(eliminate_duplicate_fpr_loads(code)).toBe(want);
		});
	});

	test("different-destination duplicate load becomes a register move", () => {
		with_passes(() => {
			const code = "ldr d6, [x9, #16]\nldr d7, [x9, #16]\nfmul d8, d6, d7";
			expect(eliminate_duplicate_fpr_loads(code)).toBe(
				"ldr d6, [x9, #16]\nfmov d7, d6\nfmul d8, d6, d7",
			);
		});
	});

	test("a store between the loads invalidates the record", () => {
		with_passes(() => {
			const code = [
				"ldr d0, [x7, x23, lsl #3]",
				"str d5, [x8, x23, lsl #3]",
				"ldr d0, [x7, x23, lsl #3]",
			].join("\n");
			expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
		});
	});

	test("a frame-slot store kills heap-load records (the base may be a frame address)", () => {
		with_passes(() => {
			// x7 points at the slot the store rewrites: the reload must stay.
			const code = ["add x7, x29, #16", "ldr d0, [x7]", "str x2, [x29, #16]", "ldr d0, [x7]"].join(
				"\n",
			);
			expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
		});
	});

	test("a push keeps heap-load records alive", () => {
		with_passes(() => {
			// `[sp, #-16]!` writes below the old sp, where no live address points.
			const code = [
				"ldr d0, [x9, x6, lsl #3]",
				"str d0, [sp, #-16]!",
				"ldr d1, [x9, x6, lsl #3]",
			].join("\n");
			const want = ["ldr d0, [x9, x6, lsl #3]", "str d0, [sp, #-16]!", "fmov d1, d0"].join("\n");
			expect(eliminate_duplicate_fpr_loads(code)).toBe(want);
		});
	});

	test("stores the pass does not model clear every record", () => {
		with_passes(() => {
			for (const store of [
				"stlr x1, [x2]",
				"ldaddal x1, x3, [x2]",
				"swpal x1, x3, [x2]",
				"st1 {v0.2d}, [x2]",
				"stnp d1, d2, [x2]",
				"stxr w4, x1, [x2]",
				"casal x1, x3, [x2]",
			]) {
				const code = ["ldr d0, [x7, #8]", store, "ldr d0, [x7, #8]"].join("\n");
				expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
			}
		});
	});

	test("a writeback load invalidates records addressed off its base", () => {
		with_passes(() => {
			const code = ["ldr d0, [x1]", "ldr x2, [x1], #8", "ldr d0, [x1]"].join("\n");
			expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
			const pre = ["ldr d0, [x1, #8]", "ldr x2, [x1, #8]!", "ldr d0, [x1, #8]"].join("\n");
			expect(eliminate_duplicate_fpr_loads(pre)).toBe(pre);
		});
	});

	test("the extend kind is part of the address", () => {
		with_passes(() => {
			const code = ["ldr d0, [x0, w1, sxtw #3]", "ldr d1, [x0, w1, uxtw #3]"].join("\n");
			expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
		});
	});

	test("redefining the address register invalidates the record", () => {
		with_passes(() => {
			const code = [
				"ldr d0, [x7, x23, lsl #3]",
				"add x23, x23, #1",
				"ldr d0, [x7, x23, lsl #3]",
			].join("\n");
			expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
		});
	});

	test("redefining the holding register invalidates the record", () => {
		with_passes(() => {
			const code = ["ldr d0, [x7, x23, lsl #3]", "fmov d0, d9", "ldr d0, [x7, x23, lsl #3]"].join(
				"\n",
			);
			expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
		});
	});

	test("a load of another address into the holding register invalidates the record", () => {
		with_passes(() => {
			// d17's [x29, #312] record dies when d17 is reloaded from #320: the
			// third load must stay (deleting it read #320's value as #312's —
			// the hand-scalarized n-body miscompile).
			const code = [
				"ldr d17, [x29, #312]",
				"fmul d16, d17, d18",
				"ldr d17, [x29, #320]",
				"fmul d16, d17, d18",
				"ldr d17, [x29, #312]",
				"fmul d16, d17, d18",
			].join("\n");
			expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
		});
	});

	test("a call clears every record", () => {
		with_passes(() => {
			const code = ["ldr d0, [x7, x23, lsl #3]", "bl _malloc", "ldr d0, [x7, x23, lsl #3]"].join(
				"\n",
			);
			expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
		});
	});

	test("a label clears the records (join-point provenance)", () => {
		with_passes(() => {
			const code = ["ldr d0, [x7, x23, lsl #3]", ".end_5:", "ldr d0, [x7, x23, lsl #3]"].join("\n");
			expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
		});
	});

	test("single-arm float select becomes fcsel", () => {
		with_passes(() => {
			const code = [
				"fmov d1, d8",
				"fmov d0, d10",
				"fcmp d0, d1",
				"b.pl end_53",
				"fmov d8, d10",
				"end_53:",
				"adrp x3, _float_op_9@PAGE",
			].join("\n");
			const want = [
				"fmov d1, d8",
				"fmov d0, d10",
				"fcmp d0, d1",
				"fcsel d8, d10, d8, mi",
				"adrp x3, _float_op_9@PAGE",
			].join("\n");
			expect(convert_float_selects(code)).toBe(want);
		});
	});

	test("the fcsel condition inverts per skip-branch code", () => {
		with_passes(() => {
			const code = "fcmp d0, d1\nb.mi end_1\nfmov d9, d11\nend_1:\nret";
			expect(convert_float_selects(code)).toBe("fcmp d0, d1\nfcsel d9, d11, d9, pl\nret");
		});
	});

	test("a multi-reference target label is left alone", () => {
		with_passes(() => {
			const code = [
				"cmp x0, x1",
				"b.eq end_2",
				"fcmp d0, d1",
				"b.pl end_2",
				"fmov d8, d10",
				"end_2:",
				"ret",
			].join("\n");
			expect(convert_float_selects(code)).toBe(code);
		});
	});

	test("a two-arm diamond (assignment not adjacent to the label) is left alone", () => {
		with_passes(() => {
			const code = [
				"fcmp d0, d1",
				"b.pl end_3",
				"fmov d8, d10",
				"b after_3",
				"end_3:",
				"fmov d8, d1",
				"after_3:",
				"ret",
			].join("\n");
			expect(convert_float_selects(code)).toBe(code);
		});
	});

	test("an instruction between fcmp and the branch blocks the rewrite", () => {
		with_passes(() => {
			const code = [
				"fcmp d0, d1",
				"fmov d2, d3",
				"b.pl end_4",
				"fmov d8, d10",
				"end_4:",
				"ret",
			].join("\n");
			expect(convert_float_selects(code)).toBe(code);
		});
	});

	test("a frame-slot store kills the records of the bytes it overwrites", () => {
		with_passes(() => {
			// The reload after the store must stay a load (the unrolled-nbody
			// receipt: copy 2 reread dy's slot and got copy 1's dy).
			const code = [
				"ldr d19, [x29, #56]",
				"str x0, [x29, #56]",
				"ldr d20, [x29, #56]",
				"ldr d21, [x29, #64]",
				"str w1, [x29, #68]",
				"ldr d22, [x29, #64]",
			].join("\n");
			expect(eliminate_duplicate_fpr_loads(code)).toBe(code);
			// A store to other bytes leaves the record alone.
			const other = ["ldr d19, [x29, #56]", "str x0, [x29, #64]", "ldr d20, [x29, #56]"].join("\n");
			expect(eliminate_duplicate_fpr_loads(other)).toBe(
				["ldr d19, [x29, #56]", "str x0, [x29, #64]", "fmov d20, d19"].join("\n"),
			);
		});
	});
});

describe("asm_loop_carry", () => {
	const batch = output_batch("asm_loop_carry");

	function clean(lines: string[]): string[] {
		return lines.map((l) => l.trim()).filter((l) => l !== "");
	}

	// ---- branch over a move → select ----

	test("a branch around a register move becomes csel", () => {
		const out = clean(branch_cinc_lines(["cmp x0, x23", "b.ge L1", "mov x23, x0", "L1:", "ret"]));
		expect(out).toEqual(["cmp x0, x23", "csel x23, x0, x23, lt", "L1:", "ret"]);
	});

	test("a branch around #0 and #1 becomes csel and csinc", () => {
		expect(
			clean(branch_cinc_lines(["cmp x0, x1", "b.ne L1", "mov x26, #0", "L1:", "ret"])),
		).toEqual(["cmp x0, x1", "csel x26, xzr, x26, eq", "L1:", "ret"]);
		expect(
			clean(branch_cinc_lines(["cmp x0, x1", "b.ne L1", "mov x26, #1", "L1:", "ret"])),
		).toEqual(["cmp x0, x1", "csinc x26, x26, xzr, ne", "L1:", "ret"]);
	});

	test("a w move is not a select", () => {
		// mov w zeroes the upper half; the select that keeps x23 would not.
		const lines = ["cmp x0, x23", "b.ge L1", "mov w23, w0", "L1:", "ret"];
		expect(clean(branch_cinc_lines(lines))).toEqual(lines);
	});

	test("a move the branch does not land after stays a branch", () => {
		const lines = ["cmp x0, x23", "b.ge L2", "mov x23, x0", "L1:", "add x1, x1, x2", "L2:", "ret"];
		expect(clean(branch_cinc_lines(lines))).toEqual(lines);
	});

	// ---- push/pop forwarding ----

	test("a push popped into another register becomes a move", () => {
		const out = clean(
			push_pop_forward_lines(["str x0, [sp, #-16]!", "mov x2, x24", "ldr x1, [sp], #16", "ret"]),
		);
		expect(out).toEqual(["mov x2, x24", "mov x1, x0", "ret"]);
	});

	test("a push popped into the same register disappears", () => {
		const out = clean(push_pop_forward_lines(["str x3, [sp, #-16]!", "ldr x3, [sp], #16", "ret"]));
		expect(out).toEqual(["ret"]);
	});

	test("a pushed pair becomes moves, in an order that keeps both sources", () => {
		const run = (mid: string[], pop: string): string[] =>
			clean(push_pop_forward_lines(["stp x0, x1, [sp, #-16]!", ...mid, pop, "ret"]));
		expect(run(["mov x3, x24"], "ldp x0, x1, [sp], #16")).toEqual(["mov x3, x24", "ret"]);
		expect(run([], "ldp x2, x3, [sp], #16")).toEqual(["mov x2, x0", "mov x3, x1", "ret"]);
		expect(run([], "ldp x1, x2, [sp], #16")).toEqual(["mov x2, x1", "mov x1, x0", "ret"]);
		// A swap needs a third register; a changed half is no longer what was
		// pushed; a single pop doesn't undo a pair.
		for (const [mid, pop] of [
			[[], "ldp x1, x0, [sp], #16"],
			[["mov w1, #3"], "ldp x2, x3, [sp], #16"],
			[[], "ldr x2, [sp], #16"],
		] as const) {
			expect(run([...mid], pop)).toEqual(["stp x0, x1, [sp, #-16]!", ...mid, pop, "ret"]);
		}
	});

	test("push/pop forwarding stops at sp traffic, redefinitions and control flow", () => {
		for (const mid of [
			"add x0, x0, #1",
			"mov w0, #3",
			"ldr x4, [sp, #8]",
			"bl _f",
			"b.eq L1",
			"L1:",
		]) {
			const lines = ["str x0, [sp, #-16]!", mid, "ldr x1, [sp], #16", "ret"];
			expect(clean(push_pop_forward_lines(lines))).toEqual(lines);
		}
	});

	test("a float pushed through a reused register is read from its own", () => {
		const push = ["fmov x1, d8", "str x1, [sp, #-16]!"];
		const run = (mid: string[]): string[] =>
			clean(push_pop_forward_lines([...push, ...mid, "ldr x1, [sp], #16", "ret"]));
		expect(run(["add x1, x2, x3"])).toEqual([
			"fmov x1, d8",
			"add x1, x2, x3",
			"fmov x1, d8",
			"ret",
		]);
		// The float changed too, before or after the register was reused.
		for (const mid of [
			["add x1, x2, x3", "fadd d8, d8, d0"],
			["fadd d8, d8, d0", "add x1, x2, x3"],
			["add x1, x2, x3", "ldr q8, [x2]"],
		]) {
			expect(run(mid)).toEqual([...push, ...mid, "ldr x1, [sp], #16", "ret"]);
		}
		// Copied from another register than the one pushed.
		const lines = ["fmov x2, d8", push[1], "mov x1, #0", "ldr x1, [sp], #16", "ret"];
		expect(clean(push_pop_forward_lines(lines))).toEqual(lines);
	});

	test("nested pushes forward inner first, then outer", () => {
		const out = clean(
			push_pop_forward_lines([
				"str x0, [sp, #-16]!",
				"str x5, [sp, #-16]!",
				"ldr x6, [sp], #16",
				"ldr x1, [sp], #16",
				"ret",
			]),
		);
		expect(out).toEqual(["mov x6, x5", "mov x1, x0", "ret"]);
	});

	// ---- loop-carried store forwarding ----

	// curr.set(i, curr.at(i - 1) + 1) over i in 1..n: a rotated loop.
	const ROW_LOOP = [
		"_f:",
		"mov x15, #1",
		"cmp x15, x24",
		"b.ge L.end",
		"L.top:",
		"sub x0, x15, #1",
		"add x9, x13, #8",
		"ldr x0, [x9, x0, lsl #3]",
		"add x23, x0, #1",
		"add x9, x13, #8",
		"str x23, [x9, x15, lsl #3]",
		"add x15, x15, #1",
		"cmp x15, x24",
		"b.lt L.top",
		"L.end:",
		"mov x0, x23",
		"ret",
	];

	test("the previous iteration's store is carried in a register", () => {
		expect(clean(loop_carry_lines(ROW_LOOP))).toEqual([
			"_f:",
			"mov x15, #1",
			"cmp x15, x24",
			"b.ge L.end",
			"add x16, x13, x15, lsl #3",
			"ldr x16, [x16]",
			"L.top:",
			"mov x0, x16",
			"add x23, x0, #1",
			"add x9, x13, #8",
			"str x23, [x9, x15, lsl #3]",
			"mov x16, x23",
			"add x15, x15, #1",
			"cmp x15, x24",
			"b.lt L.top",
			"L.end:",
			"mov x0, x23",
			"ret",
		]);
	});

	function with_body_change(from: string, to: string[]): string[] {
		const at = ROW_LOOP.indexOf(from);
		expect(at).toBeGreaterThan(0);
		return [...ROW_LOOP.slice(0, at), ...to, ...ROW_LOOP.slice(at + 1)];
	}

	test("a second store in the body keeps the reload", () => {
		const lines = with_body_change("add x23, x0, #1", ["add x23, x0, #1", "str x0, [x14]"]);
		expect(loop_carry_lines(lines)).toBe(lines);
	});

	test("a load of another element keeps the reload", () => {
		// curr.at(i - 2): the store of two iterations back.
		const lines = with_body_change("sub x0, x15, #1", ["sub x0, x15, #2"]);
		expect(loop_carry_lines(lines)).toBe(lines);
	});

	test("a load from another base keeps the reload", () => {
		const lines = with_body_change("ldr x0, [x9, x0, lsl #3]", [
			"add x10, x14, #8",
			"ldr x0, [x10, x0, lsl #3]",
		]);
		expect(loop_carry_lines(lines)).toBe(lines);
	});

	test("a base redefined in the body keeps the reload", () => {
		const lines = with_body_change("add x23, x0, #1", ["add x23, x0, #1", "ldr x13, [x29, #16]"]);
		expect(loop_carry_lines(lines)).toBe(lines);
	});

	test("an induction stepping by two keeps the reload", () => {
		const lines = with_body_change("add x15, x15, #1", ["add x15, x15, #2"]);
		expect(loop_carry_lines(lines)).toBe(lines);
	});

	test("a body that names x16 carries in the next free register", () => {
		const lines = with_body_change("add x23, x0, #1", ["add x23, x0, #1", "mov x16, x23"]);
		const out = clean(loop_carry_lines(lines));
		expect(out).toContain("ldr x17, [x17]");
		expect(out).toContain("mov x17, x23");
	});

	test("a register live after the loop is not the carry", () => {
		const lines = ROW_LOOP.map((l) => (l === "mov x0, x23" ? "add x0, x23, x16" : l));
		const out = clean(loop_carry_lines(lines));
		expect(out).toContain("ldr x17, [x17]");
		expect(out).not.toContain("mov x16, x23");
	});

	test("a header entered from elsewhere keeps the reload", () => {
		const lines = [...ROW_LOOP.slice(0, -1), "b L.top", "ret"];
		expect(loop_carry_lines(lines)).toBe(lines);
	});

	test("a call in the body keeps the reload", () => {
		const lines = with_body_change("add x23, x0, #1", ["add x23, x0, #1", "bl _g"]);
		expect(loop_carry_lines(lines)).toBe(lines);
	});

	// ---- end to end ----

	batch.test(
		"dynamic-programming rows run the same on both backends",
		`
// Prefix sums, a running minimum, and an edit distance: each reads the
// element the previous iteration stored.
func prefix = (int n, out int) {
	if n < 0 || n > 10000 { return -1 }
	const len = n + 1
	var a = Array<int>.with(0, len)
	for i of 1..len {
		a.set(i, a.at(i - 1) + i)
	}
	return a.at_or(n, -1)
}

func distance = (string s1, string s2, out int) {
	const m = s1.length
	const len = m + 1
	var prev = Array<int>.with(0, len)
	var curr = Array<int>.with(0, len)
	for i of 0..len { prev.set(i, i) }
	for j of 1..s2.length + 1 {
		curr.set(0, j)
		const c2 = s2.at(j - 1)
		for i of 1..len {
			var cost = 1
			if s1.at(i - 1) == c2 { cost = 0 }
			var best = prev.at(i) + 1
			const insertion = curr.at(i - 1) + 1
			if insertion < best { best = insertion }
			const substitution = prev.at(i - 1) + cost
			if substitution < best { best = substitution }
			curr.set(i, best)
		}
		const t = mv prev
		prev = mv curr
		curr = mv t
	}
	return prev.at_or(m, 0)
}

const d1 = distance("kitten", "sitting")
const d2 = distance("", "abc")
const d3 = distance("flaw", "lawn")
Console.write_line("\\{prefix(0)} \\{prefix(1)} \\{prefix(10)} \\{d1} \\{d2} \\{d3}")
`,
		"asm_loop_carry",
		"0 1 55 3 3 2\n",
	);
});

describe("asm_loop_folds", () => {
	const batch = output_batch("asm_loop_folds");

	// In-loop folds on the aarch64 text (asm_cycle_dead_moves.ts), the
	// both-views GPR kill in the liveness model, the raw width-dispatch folds
	// that now reach the default arm, whole-program dead-block removal, and
	// unused callee-saved elision.

	function lines(asm: string): string[] {
		return asm.split("\n").filter((l) => l.trim() !== "");
	}

	function loop(body: string[]): string {
		return [
			"f:",
			"stp x29, x30, [sp, #-16]!",
			".while_0:",
			"cmp x24, x25",
			"b.ge .end_while_0",
			...body,
			".while_update_0:",
			"add x24, x24, x23",
			"b .while_0",
			".end_while_0:",
			// The return pair is dead at the exit, so staging in x0/x1 can go.
			"mov x0, #0",
			"mov x1, #0",
			"ret",
		].join("\n");
	}

	test("a staged literal compare folds to an immediate cmp", () => {
		const out = lines(
			eliminate_dead_cycle_moves(loop(["mov x2, #0", "cmp x24, x2", "b.lt end_1", "end_1:"])),
		);
		expect(out).toContain("cmp x24, #0");
		expect(out).not.toContain("mov x2, #0");
	});

	test("a frame field read through a staged address folds into one ldr", () => {
		const out = lines(
			eliminate_dead_cycle_moves(
				loop([
					"add x0, x29, #8",
					"mov x2, #1",
					"ldr x0, [x0, #16]",
					"cmp x24, x0",
					"b.ge end_1",
					"end_1:",
				]),
			),
		);
		expect(out).toContain("ldr x0, [x29, #24]");
		expect(out).not.toContain("add x0, x29, #8");
	});

	test("a staged result lands in its home register", () => {
		const out = lines(
			eliminate_dead_cycle_moves(
				[
					"f:",
					"stp x29, x30, [sp, #-16]!",
					".while_0:",
					"cmp x24, x25",
					"b.ge .end_while_0",
					"add x0, x24, x23",
					"mov x24, x0",
					"b .while_0",
					".end_while_0:",
					"mov x0, x24",
					"ret",
				].join("\n"),
			),
		);
		expect(out).toContain("add x24, x24, x23");
		expect(out).not.toContain("mov x24, x0");
	});

	test("an address add folds into register-offset addressing", () => {
		const out = lines(
			eliminate_dead_cycle_moves(
				loop(["ldr x0, [x29, #16]", "add x0, x0, x24", "mov x2, #1", "strb w2, [x0]"]),
			),
		);
		// The mov sits between, so this shape stays; the adjacent one folds.
		expect(out).toContain("strb w2, [x0]");
		const adj = lines(
			eliminate_dead_cycle_moves(
				loop(["mov x2, #1", "ldr x0, [x29, #16]", "add x0, x0, x24", "strb w2, [x0]"]),
			),
		);
		expect(adj).toContain("strb w2, [x0, x24]");
		expect(adj).not.toContain("add x0, x0, x24");
	});

	test("storing the address register itself keeps the add", () => {
		const out = lines(eliminate_dead_cycle_moves(loop(["add x0, x0, x24", "str x0, [x0]"])));
		expect(out).toContain("add x0, x0, x24");
		expect(out).toContain("str x0, [x0]");
	});

	test("an x-def ends a w-view read below it", () => {
		// `strb w2` reads only the `mov x2, #1` def; the earlier x2 staging is
		// dead on every path.
		const out = lines(
			eliminate_dead_cycle_moves(loop(["mov x2, x25", "mov x2, #1", "strb w2, [x9, x24]"])),
		);
		expect(out).not.toContain("mov x2, x25");
		expect(out).toContain("mov x2, #1");
	});

	test("movk reads its destination, keeping the mov before it", () => {
		const out = lines(
			eliminate_dead_cycle_moves(
				loop(["mov x2, #5", "movk x2, #1, lsl #16", "str x2, [x9, x24, lsl #3]"]),
			),
		);
		expect(out).toContain("mov x2, #5");
	});

	test("a width dispatch folds through to its default store arm", () => {
		const out = lines(
			fold_asm_constants(
				[
					"mov x3, #8",
					"cmp x3, #4",
					"b.eq .Lw4",
					"str x2, [x0]",
					"b .Lend",
					".Lw4:",
					"str w2, [x0]",
					".Lend:",
				].join("\n"),
			),
		);
		expect(out).not.toContain("cmp x3, #4");
		expect(out).not.toContain("b.eq .Lw4");
	});

	test("a flag reader after the dispatch keeps the compare", () => {
		const out = lines(
			fold_asm_constants(
				["mov x3, #8", "cmp x3, #4", "b.eq .Lw4", "cset x0, gt", ".Lw4:"].join("\n"),
			),
		);
		expect(out).toContain("cmp x3, #4");
	});

	test("unreferenced local blocks after a branch are removed", () => {
		const out = lines(
			remove_unreferenced_blocks(
				[
					"f:",
					"str x2, [x0]",
					"b .Lend",
					".Lw4:",
					"str w2, [x0]",
					"b .Lend",
					".Lend:",
					"ret",
					".Lfall:",
					"g:",
				].join("\n"),
			),
		);
		// `.Lfall` is unused and behind a `ret`; `.Lw4` is unused and dead.
		expect(out).toEqual(["f:", "str x2, [x0]", "b .Lend", ".Lend:", "ret", "g:"]);
	});

	test("a local label named by data stays", () => {
		const asm = ["b .Lend", ".Lfn:", "ret", ".Lend:", "VT: .quad .Lfn"].join("\n");
		expect(remove_unreferenced_blocks(asm)).toBe(asm);
	});

	test("a callee-saved register with no use loses its save and restores", () => {
		const out = lines(
			elide_unused_saves(
				[
					"f:",
					"stp x29, x30, [sp, #-16]!",
					"str x23, [sp, #-16]!",
					"str x27, [sp, #-16]!",
					"sub sp, sp, #16",
					"mov x29, sp",
					"mov x23, x0",
					"str x23, [x29, #8]",
					"add sp, sp, #16",
					"ldr x27, [sp], #16",
					"ldr x23, [sp], #16",
					"ldp x29, x30, [sp], #16",
					"ret",
				].join("\n"),
			),
		);
		expect(out).not.toContain("str x27, [sp, #-16]!");
		expect(out).not.toContain("ldr x27, [sp], #16");
		expect(out).toContain("str x23, [sp, #-16]!");
	});

	test("an FP register with no use loses its save; one used in any width keeps it", () => {
		const out = lines(
			elide_unused_saves(
				[
					"f:",
					"stp x29, x30, [sp, #-16]!",
					"str d8, [sp, #-16]!",
					"str d9, [sp, #-16]!",
					"str x24, [sp, #-16]!",
					"mov x29, sp",
					"fadd v8.2d, v0.2d, v1.2d",
					"str q8, [x0]",
					"ldr x24, [sp], #16",
					"ldr d9, [sp], #16",
					"ldr d8, [sp], #16",
					"ldp x29, x30, [sp], #16",
					"ret",
				].join("\n"),
			),
		);
		expect(out).toContain("str d8, [sp, #-16]!");
		expect(out).toContain("ldr d8, [sp], #16");
		expect(out).not.toContain("str d9, [sp, #-16]!");
		expect(out).not.toContain("ldr d9, [sp], #16");
		expect(out).not.toContain("str x24, [sp, #-16]!");
	});

	test("a function reading its stack arguments keeps every save", () => {
		const asm = [
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x27, [sp, #-16]!",
			"sub sp, sp, #16",
			"mov x29, sp",
			"ldr x9, [x29, #48]",
			"add sp, sp, #16",
			"ldr x27, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
		].join("\n");
		expect(elide_unused_saves(asm)).toBe(asm);
	});

	batch.test(
		"behavioral: guarded sieve loop counts primes (both backends)",
		`
func sieve = (int n, out int) {
	var flags = List<int>()
	var k = 0
	while k < n; k += 1 {
		flags.push(0)
	}
	var count = 0
	var i = 2
	while i < n; i += 1 {
		if i >= 0 && i < flags.length && flags.at(i) == 0 {
			count += 1
			var j = i * 2
			while j < n; j += i {
				if j >= 0 && j < flags.length {
					flags.set(j, 1)
				}
			}
		}
	}
	return count
}

Console.write("\\{sieve(100)} \\{sieve(10000)}")
`,
		"asm_loop_folds_sieve",
		"25 1229",
	);
});

describe("asm_loop_rotate", () => {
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
});
