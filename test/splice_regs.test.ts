import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { rehome_splice_registers } from "../src/build_aarch64/asm_splice_regs";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// Inline splices park self and params in x19–x22 behind push/pop pairs.
// rehome_splice_registers (asm_splice_regs.ts) moves a call-free,
// single-entry region onto a free caller-saved register and drops the
// pair. Separately, calls inside generic-struct mono bodies carry no
// resolved-callee stamp, so the auto-inline cost model resolves them by
// receiver type (scan_inline_candidates.ts) — Map.get_or and its
// find_slot now splice into the caller.

function lines(asm: string): string[] {
	return asm.split("\n").filter((l) => l.trim() !== "");
}

function fn(body: string[]): string {
	return [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		...body,
		"ldp x29, x30, [sp], #16",
		"ret",
	].join("\n");
}

test("a call-free splice region moves to a spare register", () => {
	const out = lines(
		rehome_splice_registers(
			fn([
				"str x20, [sp, #-16]!",
				"mov x20, x1",
				"add x0, x20, #1",
				"ldr x20, [sp], #16",
				"add x0, x0, x20",
			]),
		),
	);
	expect(out).not.toContain("str x20, [sp, #-16]!");
	expect(out).not.toContain("ldr x20, [sp], #16");
	expect(out).toContain("mov x15, x1");
	expect(out).toContain("add x0, x15, #1");
	// The host's own x20 after the region is untouched.
	expect(out).toContain("add x0, x0, x20");
});

test("a region holding a call keeps its pair", () => {
	const asm = fn([
		"str x20, [sp, #-16]!",
		"mov x20, x1",
		"bl g",
		"mov x0, x20",
		"ldr x20, [sp], #16",
	]);
	expect(rehome_splice_registers(asm)).toBe(asm);
});

test("a jump out of the region keeps its pair", () => {
	const asm = fn([
		"str x20, [sp, #-16]!",
		"mov x20, x1",
		"cbz x20, .Lout",
		"ldr x20, [sp], #16",
		".Lout:",
	]);
	expect(rehome_splice_registers(asm)).toBe(asm);
});

test("a region reading the saved value first keeps its pair", () => {
	const asm = fn(["str x20, [sp, #-16]!", "add x20, x20, #1", "mov x0, x20", "ldr x20, [sp], #16"]);
	expect(rehome_splice_registers(asm)).toBe(asm);
});

test("sp-relative addressing inside the region keeps its pair", () => {
	const asm = fn([
		"str x20, [sp, #-16]!",
		"mov x20, x1",
		"ldr x0, [sp, #16]",
		"ldr x20, [sp], #16",
	]);
	expect(rehome_splice_registers(asm)).toBe(asm);
});

test("nested self parks take different spares; disjoint ones share", () => {
	const out = lines(
		rehome_splice_registers(
			fn([
				"str x19, [sp, #-16]!",
				"mov x19, x0",
				"add x0, x19, #16",
				"str x19, [sp, #-16]!",
				"mov x19, x0",
				"ldr x0, [x19]",
				"ldr x19, [sp], #16",
				"ldr x1, [x19]",
				"ldr x19, [sp], #16",
				"str x19, [sp, #-16]!",
				"mov x19, x2",
				"ldr x3, [x19]",
				"ldr x19, [sp], #16",
			]),
		),
	);
	expect(out.filter((l) => /\[sp/.test(l) && /x19/.test(l))).toEqual([]);
	expect(out).toContain("add x0, x14, #16");
	expect(out).toContain("ldr x0, [x15]");
	expect(out).toContain("ldr x1, [x14]");
	expect(out).toContain("mov x15, x2");
});

test("a register the function already names is not a spare", () => {
	const out = lines(
		rehome_splice_registers(
			fn([
				"mov x15, #3",
				"str x20, [sp, #-16]!",
				"mov x20, x1",
				"ldr x20, [sp], #16",
				"add x0, x15, x0",
			]),
		),
	);
	expect(out).toContain("mov x14, x1");
});

test("Map.get_or splices with its probe loop", () => {
	const parsed = parse_with_imports(
		`
var m = Map<int, int>()
var i = 0
while i < 100; i += 1 {
	m.set(i, i * 2)
}
var total = 0
var k = 0
while k < 200; k += 1 {
	total += m.get_or(k, 1)
}
Console.write("\\{total}")
`,
		{ arch: "aarch64" },
	);
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	// get_or is called only from main, and every site splices.
	expect(result.code).not.toContain("bl Map_int_int_get_or");
});

test("behavioral: spliced map lookups and removals (both backends)", async () => {
	const input = `
var m = Map<int, int>()
var i = 0
while i < 500; i += 1 {
	m.set(i * 7, i)
}
var j = 0
while j < 500; j += 3 {
	m.remove(j * 7)
}
var total = 0
var k = 0
while k < 4000; k += 1 {
	total += m.get_or(k, 1)
}
Console.write("\\{m.length} \\{total}")
`;
	await build_and_check_output(input, "splice_regs_map", "333 86834");
});

test("a region whose spares are all named elsewhere takes one dead at its start", () => {
	// Every spare appears somewhere in the function; x15–x6 are live across
	// the region, but x5 is dead where it starts (only redefined later), so
	// the region takes x5.
	const asm = fn([
		"mov x15, #1",
		"mov x14, #1",
		"mov x13, #1",
		"mov x12, #1",
		"mov x7, #1",
		"mov x6, #1",
		"str x19, [sp, #-16]!",
		"mov x19, x1",
		"add x0, x0, x19",
		"ldr x19, [sp], #16",
		"add x0, x15, x14",
		"add x0, x0, x13",
		"add x0, x0, x12",
		"add x0, x0, x7",
		"add x0, x0, x6",
		"mov x5, #2",
		"mov x4, #2",
		"mov x3, #2",
		"add x0, x0, x5",
		"add x0, x0, x4",
		"add x0, x0, x3",
	]);
	const out = lines(rehome_splice_registers(asm));
	expect(out).not.toContain("str x19, [sp, #-16]!");
	expect(out).toContain("mov x5, x1");
	expect(out).toContain("add x0, x0, x5");
});

test("a spare live across the region is not taken", () => {
	const asm = fn([
		"mov x15, #1",
		"mov x14, #1",
		"mov x13, #1",
		"mov x12, #1",
		"mov x7, #1",
		"mov x6, #1",
		"mov x5, #1",
		"mov x4, #1",
		"mov x3, #1",
		"str x19, [sp, #-16]!",
		"mov x19, x1",
		"add x0, x0, x19",
		"ldr x19, [sp], #16",
		"add x0, x15, x14",
		"add x0, x0, x13",
		"add x0, x0, x12",
		"add x0, x0, x7",
		"add x0, x0, x6",
		"add x0, x0, x5",
		"add x0, x0, x4",
		"add x0, x0, x3",
	]);
	expect(rehome_splice_registers(asm)).toBe(asm);
});

test("a panic's exit call in the region does not pin the spares", () => {
	// The bounds-check panic ends in `svc` (exit). The liveness model reads
	// x0–x17 at an svc; only the syscall argument registers really are, so
	// x15 is still free for the region (it's named elsewhere, dead here).
	const asm = fn([
		"mov x15, #1",
		"mov x14, #1",
		"mov x13, #1",
		"mov x12, #1",
		"mov x7, #1",
		"mov x6, #1",
		"mov x5, #1",
		"mov x4, #1",
		"mov x3, #1",
		"add x0, x15, x14",
		"add x0, x0, x13",
		"add x0, x0, x12",
		"add x0, x0, x7",
		"add x0, x0, x6",
		"add x0, x0, x5",
		"add x0, x0, x4",
		"add x0, x0, x3",
		"str x19, [sp, #-16]!",
		"mov x19, x1",
		"cmp x19, #0",
		"b.ge .Lok",
		"mov x0, #1",
		"mov x16, #1",
		"svc #0x80",
		".Lok:",
		"add x0, x0, x19",
		"ldr x19, [sp], #16",
	]);
	const out = lines(rehome_splice_registers(asm));
	expect(out).not.toContain("str x19, [sp, #-16]!");
	expect(out).toContain("mov x15, x1");
});
