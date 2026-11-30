import { expect, test } from "vite-plus/test";

import { eliminate_dead_cycle_moves } from "../src/build_aarch64/asm_cycle_dead_moves";
import { elide_unused_saves } from "../src/build_aarch64/asm_unused_saves";
import { fold_asm_constants } from "../src/build_common/fold_asm_constants";
import { remove_unreferenced_blocks } from "../src/build_common/optimize_asm";
import build_and_check_output from "./build_and_check_output";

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

test("behavioral: guarded sieve loop counts primes (both backends)", async () => {
	const input = `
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
`;
	await build_and_check_output(input, "asm_loop_folds_sieve", "25 1229");
});
