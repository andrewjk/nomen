import { expect, test } from "vite-plus/test";

import { eliminate_dead_cycle_moves_lines } from "../src/build_aarch64/asm_cycle_dead_moves";
import { global_copy_prop_lines } from "../src/build_aarch64/asm_global_copy_prop";
import { remove_inline_rebinds_lines } from "../src/build_aarch64/asm_inline_rebind";
import { optimize_float_forwarding_lines } from "../src/build_aarch64/asm_opt";
import build_and_check_output from "./build_and_check_output";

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
	const out = code(remove_inline_rebinds_lines(rebind(["str x0, [sp, #0]", "ldr x0, [x19, #8]"])));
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

test("copy prop and rebinding -- a map program keeps its output", async () => {
	await build_and_check_output(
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
});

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
