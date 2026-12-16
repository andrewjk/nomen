import { describe, expect, test } from "vite-plus/test";

import {
	ends_straight_line,
	is_call,
	is_conditional_branch,
	is_unconditional_exit,
	line_ends_straight_line,
	line_op,
	may_read_memory,
	may_write_memory,
} from "../src/build_aarch64/asm_classify.ts";
import { MNEMONICS } from "../src/build_aarch64/asm_ir.ts";

// The assembly passes take their barriers ("a store happened", "control may
// leave here") from asm_classify. A barrier that misses an op keeps a stale
// fact and miscompiles, so every op the backend emits must be classified.
describe("asm_classify", () => {
	test("every op with a memory operand reads or writes memory", () => {
		const missed = Object.entries(MNEMONICS)
			.filter(([, sig]) => sig.shapes.some((shape) => shape.includes("m")))
			.map(([op]) => op)
			.filter((op) => !may_read_memory(op) && !may_write_memory(op));
		expect(missed).toEqual([]);
	});

	test("ops without a memory operand touch no memory, calls aside", () => {
		const wrong = Object.entries(MNEMONICS)
			.filter(([, sig]) => !sig.shapes.some((shape) => shape.includes("m")))
			.map(([op]) => op)
			.filter((op) => !is_call(op) && (may_read_memory(op) || may_write_memory(op)));
		// `ldr x0, =imm` / `ldr x0, .LC_N` read the literal pool, but `ldr`
		// also has memory shapes, so it is not in this list.
		expect(wrong).toEqual([]);
	});

	test("every branch, call and return ends a straight line", () => {
		// Every shape ends in a label: b, b.cond, cbz/cbnz, tbz/tbnz (adr,
		// adrp and the literal ldr take a label but don't branch).
		const control = Object.entries(MNEMONICS)
			.filter(([, sig]) => sig.shapes.every((shape) => shape[shape.length - 1] === "l"))
			.map(([op]) => op)
			.filter((op) => op !== "adr" && op !== "adrp");
		for (const op of [...control, "bl", "blr", "br", "ret", "svc"]) {
			expect(ends_straight_line(op), op).toBe(true);
		}
		for (const op of ["add", "ldr", "str", "cmp", "csel", "adrp"]) {
			expect(ends_straight_line(op), op).toBe(false);
		}
	});

	test("the kinds of control transfer are told apart", () => {
		for (const op of ["b.eq", "b.ne", "b.lt", "cbz", "cbnz", "tbz", "tbnz", "bne", "beq"]) {
			expect(is_conditional_branch(op), op).toBe(true);
			expect(is_unconditional_exit(op), op).toBe(false);
		}
		for (const op of ["b", "br", "ret", "retaa", "brk", "hlt"]) {
			expect(is_unconditional_exit(op), op).toBe(true);
			expect(is_conditional_branch(op), op).toBe(false);
		}
		for (const op of ["bl", "blr", "svc"]) {
			expect(is_call(op), op).toBe(true);
			expect(may_write_memory(op), op).toBe(true);
		}
	});

	test("an op the table doesn't know gets the conservative answer", () => {
		expect(may_write_memory("st1")).toBe(true);
		expect(may_read_memory("ld1")).toBe(true);
		expect(ends_straight_line("bfxil")).toBe(true);
	});

	test("lines: labels, directives and comments are not instructions", () => {
		expect(line_op("  ldr x0, [x29, #16]")).toBe("ldr");
		expect(line_op("b.ne sw_next_1_0")).toBe("b.ne");
		expect(line_op("sw_next_1_0:")).toBe(null);
		expect(line_op(".p2align 2")).toBe(null);
		expect(line_op("// splice_slots x 16")).toBe(null);
		expect(line_ends_straight_line("bne 1b")).toBe(true);
		expect(line_ends_straight_line("end_switch_1:")).toBe(false);
		expect(line_ends_straight_line("mov x0, x1")).toBe(false);
	});
});
