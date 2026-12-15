import { afterEach, expect, test, describe } from "vite-plus/test";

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
import {
	minmax_reassoc_lines,
	read_update,
	set_minmax_reassoc_enabled,
} from "../src/build_aarch64/asm_minmax_reassoc";
import { pair_saves_lines } from "../src/build_aarch64/asm_pair_saves";
import { prune_unreachable_functions_lines } from "../src/build_aarch64/asm_prune_functions";
import { set_shrink_wrap_enabled, shrink_wrap_lines } from "../src/build_aarch64/asm_shrink_wrap";
import { slot_copies_lines } from "../src/build_aarch64/asm_slot_copies";
import { rewrite_slot_pushes_lines } from "../src/build_aarch64/asm_slot_push";
import {
	keep_slots_in_scratch,
	set_slot_scratch_enabled,
} from "../src/build_aarch64/asm_slot_scratch";
import { rehome_splice_slots } from "../src/build_aarch64/asm_splice_slots";
import { forward_stores_to_loads_lines } from "../src/build_aarch64/asm_store_forward";
import { tail_calls_lines } from "../src/build_aarch64/asm_tail_calls";
import { zero_branch_lines } from "../src/build_aarch64/asm_zero_branch";
import { parse_asm_instruction_shared, validate_asm } from "../src/build_aarch64/lift_asm";
import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";

describe("asm_minmax_reassoc", () => {
	afterEach(() => set_minmax_reassoc_enabled(true));

	function clean(lines: string[]): string[] {
		return lines.map((l) => l.trim()).filter((l) => l !== "");
	}

	// The edit-distance inner loop after loop_carry: x16 holds the previous
	// cell's result, x23 is `best`, x26 the substitution cost.
	const HEAD = [
		"_f:",
		"mov x15, #1",
		"cmp x15, x24",
		"b.ge L.end",
		"add x16, x13, x15, lsl #3",
		"ldr x16, [x16]",
		"L.top:",
		"mov x26, #1",
		"sub x0, x15, #1",
		"ldrb w0, [x28, x0]",
		"cmp x0, x25",
		"csel x26, xzr, x26, eq",
		"add x9, x14, #8",
		"ldr x0, [x9, x15, lsl #3]",
		"add x23, x0, #1",
	];
	// insertion = curr[i - 1] + 1: the carried candidate.
	const CARRIED = ["add x0, x16, #1", "cmp x0, x23", "csel x23, x0, x23, lt"];
	// substitution = prev[i - 1] + cost.
	const OTHER = [
		"sub x0, x15, #1",
		"add x9, x14, #8",
		"ldr x0, [x9, x0, lsl #3]",
		"add x0, x0, x26",
		"cmp x0, x23",
		"csel x23, x0, x23, lt",
	];
	const TAIL = [
		"add x9, x13, #8",
		"str x23, [x9, x15, lsl #3]",
		"mov x16, x23",
		"add x15, x15, #1",
		"cmp x15, x24",
		"b.lt L.top",
		"L.end:",
		"mov x0, x23",
		"ret",
	];

	function loop(carried: string[], other: string[], tail = TAIL): string[] {
		return [...HEAD, ...carried, ...other, ...tail];
	}

	test("the carried candidate's update moves after the other one", () => {
		expect(clean(minmax_reassoc_lines(loop(CARRIED, OTHER)))).toEqual(loop(OTHER, CARRIED));
	});

	test("the kill switch leaves the loop alone", () => {
		set_minmax_reassoc_enabled(false);
		const lines = loop(CARRIED, OTHER);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("a chain already ending in the carried candidate stays", () => {
		const lines = loop(OTHER, CARRIED);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("unreferenced labels between the updates do not block the swap", () => {
		const out = clean(minmax_reassoc_lines(loop([...CARRIED, "end_1:"], [...OTHER, "end_2:"])));
		expect(out).toEqual(loop(["end_1:", ...OTHER], [...CARRIED, "end_2:"]));
	});

	test("a referenced label between the updates blocks the swap", () => {
		const lines = loop([...CARRIED, "end_1:"], OTHER, [...TAIL.slice(0, -1), "b end_1", "ret"]);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("three candidates: the carried one bubbles to the end", () => {
		const third = ["add x1, x14, #16", "ldr x1, [x1]", "cmp x1, x23", "csel x23, x1, x23, le"];
		// The second move leaves `add x0` behind: the third block never names x0.
		expect(clean(minmax_reassoc_lines(loop(CARRIED, [...OTHER, ...third])))).toEqual(
			loop([...OTHER, CARRIED[0], ...third], CARRIED.slice(1)),
		);
	});

	test("max chains and the M-first compare normalize to one operation", () => {
		const carried = ["add x0, x16, #1", "cmp x23, x0", "csel x23, x23, x0, ge"];
		const other = ["add x1, x14, #3", "cmp x1, x23", "csel x23, x1, x23, gt"];
		expect(clean(minmax_reassoc_lines(loop(carried, other)))).toEqual(
			loop([carried[0], ...other], carried.slice(1)),
		);
	});

	test("min then max is not reassociated", () => {
		const other = OTHER.map((l) => (l === "csel x23, x0, x23, lt" ? "csel x23, x0, x23, gt" : l));
		const lines = loop(CARRIED, other);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("signed then unsigned is not reassociated", () => {
		const other = OTHER.map((l) => (l === "csel x23, x0, x23, lt" ? "csel x23, x0, x23, lo" : l));
		const lines = loop(CARRIED, other);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("a w-register select is not an update", () => {
		const carried = ["add w0, w16, #1", "cmp w0, w23", "csel w23, w0, w23, lt"];
		const lines = loop(carried, OTHER);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("the second candidate reading the first's register blocks the swap", () => {
		// x0 still holds the carried candidate when the other one reads it.
		const other = ["add x1, x0, x26", "cmp x1, x23", "csel x23, x1, x23, lt"];
		const lines = loop(CARRIED, other);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("the second block overwriting a register the first reads blocks the swap", () => {
		const carried = ["add x0, x16, x5", "cmp x0, x23", "csel x23, x0, x23, lt"];
		const other = ["add x5, x14, #1", "add x0, x5, #2", "cmp x0, x23", "csel x23, x0, x23, lt"];
		const lines = loop(carried, other);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("a shared temporary live after the chain blocks the swap", () => {
		const tail = ["add x2, x2, x0", ...TAIL];
		const lines = loop(CARRIED, OTHER, tail);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("flags read after the chain block the swap", () => {
		const tail = ["cset x3, lt", ...TAIL];
		const lines = loop(CARRIED, OTHER, tail);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("a store between the updates blocks the swap", () => {
		const lines = loop(CARRIED, ["str x26, [x14]", ...OTHER]);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("another flag reader between the updates blocks the swap", () => {
		const lines = loop(CARRIED, ["cset x3, lt", ...OTHER]);
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("a chain outside a loop stays", () => {
		const lines = ["_f:", ...HEAD.slice(7), ...CARRIED, ...OTHER, "mov x0, x23", "ret"];
		expect(minmax_reassoc_lines(lines)).toBe(lines);
	});

	test("read_update reads the four integer operations", () => {
		const read = (cmp: string, csel: string): string | undefined =>
			read_update(parse_asm_instruction_shared(cmp, 1)!, parse_asm_instruction_shared(csel, 2)!)
				?.kind;
		expect(read("cmp x0, x1", "csel x1, x0, x1, lt")).toBe("smin");
		expect(read("cmp x0, x1", "csel x1, x1, x0, ge")).toBe("smin");
		expect(read("cmp x1, x0", "csel x1, x0, x1, gt")).toBe("smin");
		expect(read("cmp x0, x1", "csel x1, x0, x1, ge")).toBe("smax");
		expect(read("cmp x0, x1", "csel x1, x0, x1, lo")).toBe("umin");
		expect(read("cmp x0, x1", "csel x1, x0, x1, hi")).toBe("umax");
		expect(read("cmp x0, x1", "csel x1, x0, x1, eq")).toBeUndefined();
		expect(read("cmp x0, x2", "csel x1, x0, x1, lt")).toBeUndefined();
		expect(read("cmp x0, x1", "csel x1, xzr, x1, lt")).toBeUndefined();
	});

	// ---- end to end ----

	test("min/max chains with a carried candidate run the same on both backends", async () => {
		const source = `
// Edit distance: the carried insertion candidate is tested second.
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

// A running maximum whose carried candidate (the last cell, which may be
// negative) comes before two others, with <= and >= mixed in.
func peaks = (int n, int seed, out int) {
	if n < 0 { return 0 }
	const len = n + 1
	var row = Array<int>.with(0, len)
	var x = seed
	var total = 0
	for i of 1..len {
		x = (x * 1103515245 + 12345) % 2147483648
		const a = x % 201 - 100
		const b = (x / 7) % 301 - 150
		var best = a + 1
		const carried = row.at(i - 1) - 3
		if carried >= best { best = carried }
		const other = b * 2
		if other > best { best = other }
		const third = a - b
		if best <= third { best = third }
		row.set(i, best)
		total += best
	}
	return total + row.at_or(n, 0)
}

// A minimum over three candidates, the carried one first, near the int range's ends.
func floors = (int n, out int) {
	if n < 0 { return 0 }
	const len = n + 1
	var row = Array<int>.with(0, len)
	row.set(0, 9223372036854775807)
	for i of 1..len {
		var best = 9223372036854775807 - i
		const carried = row.at(i - 1) - 1
		if carried < best { best = carried }
		const other = -9223372036854775807 + i * 3
		if other < best { best = other }
		row.set(i, best)
	}
	return row.at_or(n, 0)
}

const d1 = distance("kitten", "sitting")
const d2 = distance("", "abc")
const d3 = distance("flaw", "lawn")
const d4 = distance("intention", "execution")
Console.write_line("\\{d1} \\{d2} \\{d3} \\{d4}")
Console.write_line("\\{peaks(0, 1)} \\{peaks(1, 7)} \\{peaks(50, 42)} \\{peaks(1000, 99)}")
Console.write_line("\\{floors(0)} \\{floors(1)} \\{floors(5)}")
`;
		await build_and_check_output(
			source,
			"asm_minmax_reassoc",
			"3 3 2 5\n0 384 13324 248538\n9223372036854775807 -9223372036854775804 -9223372036854775808\n",
		);
	});
});

describe("asm_pair_saves", () => {
	// Two neighbouring callee-saved pushes become one `stp`, and the pops that
	// undo them one `ldp`, keeping the 32 bytes the two pushes took.

	function run(lines: string[]): string[] {
		const out = pair_saves_lines(lines);
		expect(validate_asm(out.join("\n"))).toEqual([]);
		return out.filter((l) => l.trim() !== "");
	}

	test("pair saves -- two pushes and their pops", () => {
		const out = run([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
			"str x20, [sp, #-16]!",
			"sub sp, sp, #16",
			"mov x29, sp",
			"mov x19, x0",
			"bl g",
			"add x0, x0, x19",
			"add sp, sp, #16",
			"ldr x20, [sp], #16",
			"ldr x19, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
		]);
		expect(out).toEqual([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"stp x20, x19, [sp, #-32]!",
			"sub sp, sp, #16",
			"mov x29, sp",
			"mov x19, x0",
			"bl g",
			"add x0, x0, x19",
			"add sp, sp, #16",
			"ldp x20, x19, [sp], #32",
			"ldp x29, x30, [sp], #16",
			"ret",
		]);
	});

	test("pair saves -- an odd one stays single, every epilogue changes", () => {
		const out = run([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
			"str x20, [sp, #-16]!",
			"str x21, [sp, #-16]!",
			"mov x29, sp",
			"cbz x0, L1",
			"ldr x21, [sp], #16",
			"ldr x20, [sp], #16",
			"ldr x19, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
			"L1:",
			"ldr x21, [sp], #16",
			"ldr x20, [sp], #16",
			"ldr x19, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
		]);
		expect(out.filter((l) => l.startsWith("stp x20") || l.startsWith("str x21"))).toEqual([
			"stp x20, x19, [sp, #-32]!",
			"str x21, [sp, #-16]!",
		]);
		expect(out.filter((l) => l === "ldp x20, x19, [sp], #32").length).toBe(2);
		expect(out.filter((l) => l === "ldr x21, [sp], #16").length).toBe(2);
		expect(out.some((l) => l.startsWith("ldr x19") || l.startsWith("ldr x20"))).toBe(false);
	});

	test("pair saves -- a line between two pushes keeps them apart", () => {
		const lines = [
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
			"mov x19, x0",
			"str x20, [sp, #-16]!",
			"mov x29, sp",
			"ldr x20, [sp], #16",
			"ldr x19, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
		];
		expect(pair_saves_lines(lines)).toBe(lines);
	});

	test("pair saves -- an epilogue that pops differently leaves the function alone", () => {
		const lines = [
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
			"str x20, [sp, #-16]!",
			"mov x29, sp",
			"cbz x0, L1",
			"ldr x20, [sp], #16",
			"ldr x19, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
			"L1:",
			"add sp, sp, #32",
			"ldp x29, x30, [sp], #16",
			"ret",
		];
		expect(pair_saves_lines(lines)).toBe(lines);
	});

	test("pair saves -- an integer and a float register do not pair", () => {
		const lines = [
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
			"str d8, [sp, #-16]!",
			"mov x29, sp",
			"ldr d8, [sp], #16",
			"ldr x19, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
		];
		expect(pair_saves_lines(lines)).toBe(lines);
	});
});

describe("asm_prune_functions", () => {
	const fn = (name: string, body: string[]): string[] => [
		".p2align 2",
		`${name}:`,
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		...body,
		"ldp x29, x30, [sp], #16",
		"ret",
	];

	const labels = (out: string[]): string[] =>
		out.filter((l) => /^[\w.$]+:/.test(l)).map((l) => l.replace(/:.*/, ""));

	test("functions main can't reach are dropped", () => {
		const out = prune_unreachable_functions_lines([
			...fn("main", ["bl used"]),
			...fn("used", ["bl helper"]),
			...fn("helper", []),
			...fn("unused", ["bl helper"]),
		]);
		expect(labels(out)).toEqual(["main", "used", "helper"]);
	});

	test("a recursive function nothing else calls is dropped", () => {
		const out = prune_unreachable_functions_lines([...fn("main", []), ...fn("loop", ["bl loop"])]);
		expect(labels(out)).toEqual(["main"]);
	});

	test("a unit that falls through keeps the next one", () => {
		const out = prune_unreachable_functions_lines([
			...fn("main", ["bl f"]),
			".p2align 2",
			"f:",
			"mov x0, #1",
			".p2align 2",
			"g:",
			"add x0, x0, #1",
			"ret",
		]);
		expect(labels(out)).toEqual(["main", "f", "g"]);
	});

	test("data references and companion names are roots", () => {
		const out = prune_unreachable_functions_lines(
			[
				...fn("main", []),
				...fn("vtable_fn", []),
				...fn("callback", []),
				...fn("unused", []),
				".data",
				"table: .quad vtable_fn",
			],
			"void go(void) { callback(); }",
		);
		expect(labels(out)).toEqual(["main", "vtable_fn", "callback", "table"]);
	});

	test("a string inside a function is reached on its own", () => {
		// main names f's string, not f: the string stays and f goes.
		const out = prune_unreachable_functions_lines([
			...fn("main", ["adr x0, Lstr_f"]),
			...fn("f", ["b Lend_f", 'Lstr_f: .asciz "x"']),
			".p2align 2",
			"Lend_f:",
			"ret",
		]);
		expect(labels(out)).toEqual(["main", "Lstr_f"]);
	});

	test("a reached function keeps its inline data and its tail", () => {
		const out = prune_unreachable_functions_lines([
			...fn("main", ["bl f"]),
			".p2align 2",
			"f:",
			"adr x0, Lstr_f",
			"b Lend_f",
			'Lstr_f: .asciz "x"',
			".p2align 2",
			"Lend_f:",
			"ret",
		]);
		expect(labels(out)).toEqual(["main", "f", "Lstr_f", "Lend_f"]);
	});

	test("code after a function's table falls into an aligned loop", () => {
		const out = prune_unreachable_functions_lines([
			...fn("main", ["bl f"]),
			".p2align 2",
			"f:",
			"b Lafter",
			"Ltab:",
			".quad 1",
			"Lafter:",
			"mov x0, #0",
			".p2align 4",
			"Lloop:",
			"subs x0, x0, #1",
			"b.ne Lloop",
			"ret",
		]);
		expect(labels(out)).toEqual(["main", "f", "Ltab", "Lafter", "Lloop"]);
	});

	test("constant arrays after a function are pruned apart from it", () => {
		const input = [
			...fn("main", ["bl parse", "adrp x0, KEEP@PAGE"]),
			...fn("parse", []),
			".quad 2",
			"DROP:",
			"\t.quad 7",
			"\t.quad 8",
			".quad 1",
			"KEEP:",
			"\t.quad 9",
			".quad 3",
			"DROP2: .space 24",
			...fn("unused", []),
		];
		const out = prune_unreachable_functions_lines(input);
		expect(labels(out)).toEqual(["main", "parse", "KEEP"]);
		// KEEP's length word stays in front of it.
		expect(out.slice(out.indexOf("KEEP:") - 1, out.indexOf("KEEP:") + 2)).toEqual([
			".quad 1",
			"KEEP:",
			"\t.quad 9",
		]);
		expect(out).not.toContain("\t.quad 7");
		expect(out).not.toContain("DROP2: .space 24");
	});

	test("a length word stays with the array above it", () => {
		// `.quad 1` may be KEEP's last word, not DROP's header: it stays.
		const out = prune_unreachable_functions_lines([
			...fn("main", ["adrp x0, KEEP@PAGE"]),
			".quad 2",
			"KEEP:",
			"\t.quad 7",
			".quad 1",
			"DROP:",
			"\t.quad 9",
		]);
		expect(out.slice(out.indexOf("KEEP:"))).toEqual(["KEEP:", "\t.quad 7", ".quad 1"]);
	});

	test("a program without main is unchanged", () => {
		const input = [...fn("f", []), ...fn("g", [])];
		expect(prune_unreachable_functions_lines(input)).toBe(input);
	});
});

describe("asm_shrink_wrap", () => {
	// Frameless early returns run before the prologue (asm_shrink_wrap.ts).

	afterEach(() => {
		set_shrink_wrap_enabled(true);
	});

	const PROLOGUE = [
		"stp x29, x30, [sp, #-16]!",
		"str x19, [sp, #-16]!",
		"sub sp, sp, #32",
		"mov x29, sp",
	];
	const EPILOGUE = ["add sp, sp, #32", "ldr x19, [sp], #16", "ldp x29, x30, [sp], #16", "ret"];

	function fn(body: string[], name = "f"): string[] {
		return [
			".p2align 2",
			`.globl ${name}`,
			`${name}:`,
			`.globl _${name}`,
			`_${name} = ${name}`,
			...PROLOGUE,
			...body,
			"L.return_f:",
			...EPILOGUE,
		];
	}

	const code = (lines: string[]): string[] => lines.flatMap((l) => l.split("\n")).filter((l) => l);

	// fibonacci's shape: two base cases, then the recursive body.
	const FIB = [
		"mov x9, x0",
		"cbnz x0, end_1",
		"mov x0, #0",
		"b L.return_f",
		"end_1:",
		"cmp x9, #1",
		"b.ne end_2",
		"mov x0, #1",
		"b L.return_f",
		"end_2:",
		"str x9, [x29, #16]",
		"sub x0, x9, #1",
		"bl f",
		"mov x19, x0",
		"ldr x9, [x29, #16]",
		"sub x0, x9, #2",
		"bl f",
		"add x0, x19, x0",
	];

	test("shrink wrap -- base cases return before the prologue", () => {
		const out = code(shrink_wrap_lines(fn(FIB)));
		const f = out.slice(out.indexOf("f:"));
		expect(f.slice(0, 18)).toEqual([
			"f:",
			".globl _f",
			"_f = f",
			"mov x9, x0",
			"cbnz x0, end_1",
			"mov x0, #0",
			"ret",
			"end_1:",
			"cmp x9, #1",
			"b.ne end_2",
			"mov x0, #1",
			"ret",
			"end_2:",
			...PROLOGUE,
			"str x9, [x29, #16]",
		]);
		// The epilogue stays for the body's return.
		expect(f.slice(-4)).toEqual(EPILOGUE);
	});

	test("shrink wrap -- kill switch", () => {
		set_shrink_wrap_enabled(false);
		const lines = fn(FIB);
		expect(shrink_wrap_lines(lines)).toBe(lines);
	});

	test("shrink wrap -- a prefix that touches the frame, the stack or a saved register stays", () => {
		for (const bad of [
			"ldr x9, [sp, #8]",
			"str x9, [x0], #8",
			"ldr x9, [x0, #8]!",
			"ldp x9, x10, [x0]",
			"str x0, [x29, #16]",
			"mov x19, x0",
			"add x9, sp, #8",
			"mov x9, x29",
			"bl g",
		]) {
			const lines = fn([bad, "cbnz x0, end_1", "mov x0, #0", "b L.return_f", "end_1:", "bl g"]);
			expect(shrink_wrap_lines(lines)).toBe(lines);
		}
	});

	test("shrink wrap -- an exit through a return path that does more than restore stays", () => {
		const lines = [
			".p2align 2",
			"f:",
			...PROLOGUE,
			"cbnz x0, end_1",
			"mov x0, #0",
			"b L.return_f",
			"end_1:",
			"bl g",
			"L.return_f:",
			"bl _audit_check",
			...EPILOGUE,
		];
		expect(shrink_wrap_lines(lines)).toBe(lines);
	});

	test("shrink wrap -- a branch back into the prefix or the cut stays", () => {
		// The body loops back to end_1: the prologue would run twice.
		const lines = fn([
			"cbnz x0, end_1",
			"mov x0, #0",
			"b L.return_f",
			"end_1:",
			"bl g",
			"cbnz x0, end_1",
		]);
		expect(shrink_wrap_lines(lines)).toBe(lines);
		// A loop inside the prefix itself.
		const loop = fn([
			"loop_1:",
			"sub x0, x0, #1",
			"cbnz x0, loop_1",
			"cbnz x1, end_1",
			"b L.return_f",
			"end_1:",
			"bl g",
		]);
		const out = code(shrink_wrap_lines(loop));
		// The cut can't take loop_1 (a backward branch ends the scan) — nothing moves.
		expect(out.indexOf("stp x29, x30, [sp, #-16]!")).toBeLessThan(out.indexOf("loop_1:"));
	});

	test("shrink wrap -- a branch past the cut keeps the prefix short of it", () => {
		// end_1 is the only valid cut: the cbz to end_2 jumps into the body.
		const lines = fn([
			"cbnz x0, end_1",
			"mov x0, #0",
			"b L.return_f",
			"end_1:",
			"cbz x1, end_2",
			"mov x0, #1",
			"b L.return_f",
			"bl g",
			"end_2:",
			"bl g",
		]);
		const out = code(shrink_wrap_lines(lines));
		const at = out.indexOf("end_1:");
		expect(out.slice(at, at + 5)).toEqual(["end_1:", ...PROLOGUE]);
		expect(out.filter((l) => l === "ret")).toHaveLength(2);
	});

	test("shrink wrap -- main keeps its prologue", () => {
		const lines = fn(FIB, "main");
		expect(shrink_wrap_lines(lines)).toBe(lines);
	});

	test("shrink wrap -- loads and stores through argument pointers move above the prologue", () => {
		const out = code(
			shrink_wrap_lines(
				fn([
					"ldrb w9, [x0, #48]",
					"cbz x9, end_1",
					"ldr x10, [x0, #24]",
					"str x10, [x0, x1, lsl #3]",
					"mov x0, #0",
					"b L.return_f",
					"end_1:",
					"bl g",
				]),
			),
		);
		const at = out.indexOf("end_1:");
		expect(out.slice(at - 6, at + 3)).toEqual([
			"ldrb w9, [x0, #48]",
			"cbz x9, end_1",
			"ldr x10, [x0, #24]",
			"str x10, [x0, x1, lsl #3]",
			"mov x0, #0",
			"ret",
			"end_1:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
		]);
	});

	// A parameter parked in a callee-saved register by the prologue.
	function parked(body: string[], extra: string[] = []): string[] {
		return [
			".p2align 2",
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
			"mov x19, x0",
			"sub sp, sp, #32",
			"mov x29, sp",
			...body,
			"end_1:",
			"bl g",
			"ldr x0, [x19, #8]",
			...extra,
			"L.return_f:",
			...EPILOGUE,
		];
	}

	test("shrink wrap -- a park the prefix reads rides a scratch register until the prologue", () => {
		const out = code(
			shrink_wrap_lines(
				parked(["ldr x19, [x19]", "cbnz x19, end_1", "mov x0, #0", "b L.return_f"]),
			),
		);
		expect(out.slice(out.indexOf("f:"), out.indexOf("bl g"))).toEqual([
			"f:",
			"mov x9, x0",
			"ldr x9, [x9]",
			"cbnz x9, end_1",
			"mov x0, #0",
			"ret",
			"end_1:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
			"sub sp, sp, #32",
			"mov x29, sp",
			"mov x19, x9",
		]);
	});

	test("shrink wrap -- a park the prefix leaves alone stays in the prologue", () => {
		const out = code(shrink_wrap_lines(parked(["cbnz x1, end_1", "b L.return_f"])));
		expect(out.slice(out.indexOf("f:"), out.indexOf("bl g"))).toEqual([
			"f:",
			"cbnz x1, end_1",
			"ret",
			"end_1:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
			"mov x19, x0",
			"sub sp, sp, #32",
			"mov x29, sp",
		]);
	});

	test("shrink wrap -- a park with no spare scratch register, or an unparked saved register, stays", () => {
		const spares = ["mov x9, #0", "mov x10, #0", "mov x11, #0", "mov x12, #0", "mov x13, #0"];
		const full = parked(
			["cbnz x19, end_1", "b L.return_f"],
			[...spares, "mov x14, #0", "mov x15, #0"],
		);
		expect(shrink_wrap_lines(full)).toBe(full);
		const unparked = parked(["cbnz x20, end_1", "b L.return_f"]);
		expect(shrink_wrap_lines(unparked)).toBe(unparked);
	});

	test("shrink wrap -- the scratch register is one named nowhere, past a mid-body .p2align too", () => {
		const lines = parked(
			["ldr x19, [x19]", "cbnz x19, end_1", "mov x0, #0", "b L.return_f"],
			["cbz x0, Lfar_f"],
		).concat([".p2align 4", "Lfar_f:", "mov x9, #0", "mov x0, x9", ...EPILOGUE]);
		const out = code(shrink_wrap_lines(lines));
		expect(out).toContain("mov x10, x0");
		expect(out).toContain("mov x19, x10");
		expect(out).not.toContain("mov x9, x0");
	});

	test("shrink wrap -- recursive base cases, guards and early returns", async () => {
		await build_and_check_output(
			`
func fib = (int n, out int) {
	if n == 0 {
		return 0
	}
	if n == 1 {
		return 1
	}
	return fib(n - 1) + fib(n - 2)
}

// An early return of a parameter, and a guard on two parameters.
func ack = (int m, int n, out int) {
	if m == 0 {
		return n + 1
	}
	if n == 0 {
		return ack(m - 1, 1)
	}
	return ack(m - 1, ack(m, n - 1))
}

// The base case falls through to a loop with a call in it.
func sum_to = (int n, out int) {
	if n <= 0 {
		return 0
	}
	var total = 0
	for i of 0..n {
		total += fib(i % 10)
	}
	return total + sum_to(n - 1)
}

// A string result through the early exit.
func label = (int n, out string) {
	if n < 0 {
		return "negative"
	}
	return "n=\\{fib(n)}"
}

// Base cases that load and store through a ref parameter.
mv struct Node {
	var value = 0
	var done = false
	mv Box<Node>? left = null
	mv Box<Node>? right = null
}

func make = (int depth, out Node) {
	var node = Node()
	node.value = depth
	if depth > 0 {
		node.left = Box<Node>(make(depth - 1))
		node.right = Box<Node>(make(depth - 1))
	}
	return node
}

func mark = (ref Box<Node>? node, out int) {
	if node == null {
		return 0
	}
	if node.done {
		return 0
	}
	if node.left == null {
		node.done = true
		return node.value + 1
	}
	return mark(ref node.left) + mark(ref node.right) + node.value
}

var root = Box<Node>(make(6))
const first = mark(ref root)
const second = mark(ref root)
Console.write_line("mark: \\{first} \\{second}")

var total = 0
for i of 0..25 {
	total += fib(i)
}
Console.write_line("fib: \\{total}")
Console.write_line("ack: \\{ack(2, 3)} \\{ack(3, 3)}")
Console.write_line("sum: \\{sum_to(12)}")
Console.write_line("\\{label(-1)} \\{label(10)}")
`,
			"asm_shrink_wrap_recursion",
			"mark: 184 120\nfib: 121392\nack: 9 61\nsum: 398\nnegative n=55\n",
		);
	});
});

describe("asm_slot_copies", () => {
	// A frame slot stored once in the entry block is reloaded from a register
	// that still holds it, across labels and branches, when every path agrees.

	function fn(body: string[]): string[] {
		return [
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"str x19, [sp, #-16]!",
			"sub sp, sp, #32",
			"mov x29, sp",
			"str x2, [x29, #16]",
			"mov x7, x2",
			...body,
			"add sp, sp, #32",
			"ldr x19, [sp], #16",
			"ldp x29, x30, [sp], #16",
			"ret",
		];
	}

	function run(lines: string[]): string[] {
		const out = slot_copies_lines(lines);
		expect(validate_asm(out.join("\n"))).toEqual([]);
		return out.filter((l) => l.trim() !== "");
	}

	const LOOP = ["L1:", "add x9, x9, #1", "cmp x9, #10", "b.lt L1"];

	test("slot copies -- a reload after a loop takes a register that still holds the slot", () => {
		const out = run(fn([...LOOP, "ldr x0, [x29, #16]", "ldr x0, [x0]"]));
		expect(out).toContain("mov x0, x2");
		expect(out).not.toContain("ldr x0, [x29, #16]");
	});

	test("slot copies -- a reload into a register that already holds the slot goes", () => {
		const out = run(fn([...LOOP, "ldr x7, [x29, #16]", "ldr x0, [x7]"]));
		expect(out).not.toContain("ldr x7, [x29, #16]");
		expect(out).toContain("ldr x0, [x7]");
	});

	test("slot copies -- a call clobbers caller-saved holders but not callee-saved ones", () => {
		const caller = fn([...LOOP, "bl g", "ldr x0, [x29, #16]"]);
		expect(run(caller)).toEqual(caller);
		const callee = fn(["mov x19, x7", ...LOOP, "bl g", "ldr x0, [x29, #16]"]);
		expect(run(callee)).toContain("mov x0, x19");
	});

	test("slot copies -- paths that disagree keep the reload", () => {
		const lines = fn(["cbz x9, L2", "mov x7, #0", "L2:", "ldr x0, [x29, #16]"]);
		// x2 still holds the slot on both paths; x7 only on one.
		expect(run(lines)).toContain("mov x0, x2");
		const clobbered = fn(["cbz x9, L2", "mov x2, #0", "mov x7, #0", "L2:", "ldr x0, [x29, #16]"]);
		expect(run(clobbered)).toEqual(clobbered);
	});

	test("slot copies -- an escaping frame or a second store keeps every reload", () => {
		const escape = fn(["add x0, x29, #8", "bl g", ...LOOP, "ldr x0, [x29, #16]"]);
		expect(run(escape)).toEqual(escape);
		const again = fn([...LOOP, "str x3, [x29, #16]", "ldr x0, [x29, #16]"]);
		expect(run(again)).toEqual(again);
		const sp_store = fn(["str x3, [sp, #16]", ...LOOP, "ldr x0, [x29, #16]"]);
		expect(run(sp_store)).toEqual(sp_store);
	});

	test("slot copies -- an unreachable stub does not thin the join", () => {
		const out = run(
			fn([
				"cbz x9, L2",
				...LOOP,
				"b L2",
				"Ldead:",
				"mov x2, #0",
				"b L2",
				"L2:",
				"ldr x0, [x29, #16]",
				"ldr x0, [x0]",
			]),
		);
		expect(out).toContain("mov x0, x2");
		expect(out).not.toContain("ldr x0, [x29, #16]");
	});

	test("slot copies -- a tail branch out of the function is an exit", () => {
		const out = run([
			"f:",
			"stp x29, x30, [sp, #-16]!",
			"sub sp, sp, #32",
			"mov x29, sp",
			"str x2, [x29, #16]",
			"mov x7, x2",
			...LOOP,
			"ldr x0, [x29, #16]",
			"add sp, sp, #32",
			"ldp x29, x30, [sp], #16",
			"b g",
			"g:",
			"ret",
		]);
		expect(out).toContain("mov x0, x2");
	});
});

describe("asm_slot_push", () => {
	function run(asm: string[]): string[] {
		return rewrite_slot_pushes_lines(asm).filter((l) => l !== "");
	}

	const PROLOGUE = ["f:", "stp x29, x30, [sp, #-16]!", "sub sp, sp, #64", "mov x29, sp"];

	test("a pushed slot reload pops as a reload of the slot", () => {
		const out = run([
			...PROLOGUE,
			"ldr x0, [x29, #16]",
			"str x0, [sp, #-16]!",
			"mov x0, #32",
			"bl _malloc",
			"mov x2, x0",
			"ldr x0, [sp], #16",
			"str x2, [x0, #8]",
		]);
		expect(out).not.toContain("str x0, [sp, #-16]!");
		expect(out).toContain("ldr x0, [x29, #16]");
		expect(out.slice(-2)).toEqual(["ldr x0, [x29, #16]", "str x2, [x0, #8]"]);
	});

	test("nested push/pop pairs stay balanced", () => {
		const out = run([
			...PROLOGUE,
			"ldr x0, [x29, #16]",
			"str x0, [sp, #-16]!",
			"str x1, [sp, #-16]!",
			"bl g",
			"ldr x1, [sp], #16",
			"ldr x3, [sp], #16",
		]);
		expect(out).toContain("str x1, [sp, #-16]!");
		expect(out).toContain("ldr x1, [sp], #16");
		expect(out[out.length - 1]).toBe("ldr x3, [x29, #16]");
	});

	test("a store to the slot keeps the push", () => {
		const asm = [
			...PROLOGUE,
			"ldr x0, [x29, #16]",
			"str x0, [sp, #-16]!",
			"str xzr, [x29, #16]",
			"ldr x0, [sp], #16",
		];
		expect(run(asm)).toEqual(asm);
	});

	test("a branch or label in the region keeps the push", () => {
		const branchy = [
			...PROLOGUE,
			"ldr x0, [x29, #16]",
			"str x0, [sp, #-16]!",
			"cbz x1, L1",
			"ldr x0, [sp], #16",
		];
		expect(run(branchy)).toEqual(branchy);
		const labelled = [
			...PROLOGUE,
			"ldr x0, [x29, #16]",
			"str x0, [sp, #-16]!",
			"L1:",
			"ldr x0, [sp], #16",
		];
		expect(run(labelled)).toEqual(labelled);
	});

	test("a taken frame address at or below the slot keeps the push", () => {
		const asm = [
			...PROLOGUE,
			"add x1, x29, #8",
			"ldr x0, [x29, #16]",
			"str x0, [sp, #-16]!",
			"bl g",
			"ldr x0, [sp], #16",
		];
		expect(run(asm)).toEqual(asm);
	});

	test("an sp-relative read of the pushed value keeps the push", () => {
		const asm = [
			...PROLOGUE,
			"ldr x0, [x29, #16]",
			"str x0, [sp, #-16]!",
			"ldr x2, [sp]",
			"ldr x0, [sp], #16",
		];
		expect(run(asm)).toEqual(asm);
	});

	test("a nested push's top-of-stack read does not block the rewrite", () => {
		const out = run([
			...PROLOGUE,
			"ldr x0, [x29, #16]",
			"str x0, [sp, #-16]!",
			"bl g",
			"str x0, [sp, #-16]!",
			"ldr x1, [sp]",
			"ldr x2, [sp], #16",
			"ldr x0, [sp], #16",
		]);
		expect(out[out.length - 1]).toBe("ldr x0, [x29, #16]");
		expect(out).toContain("ldr x1, [sp]");
	});

	test("an adjacent pair push and pop of the same registers goes", () => {
		const out = run([...PROLOGUE, "stp x0, x1, [sp, #-16]!", "ldp x0, x1, [sp], #16", "bl g"]);
		expect(out).toEqual([...PROLOGUE, "bl g"]);
	});

	test("a frame pair load narrows when its second register dies unread", () => {
		const out = run([
			...PROLOGUE,
			"ldp x0, x1, [x29, #0]",
			"add x0, x0, x10",
			"mov x1, #2",
			"bl g",
		]);
		expect(out).toContain("ldr x0, [x29, #0]");
		expect(out).not.toContain("ldp x0, x1, [x29, #0]");
	});

	test("a frame pair load whose second register is read stays", () => {
		const asm = [...PROLOGUE, "ldp x0, x1, [x29, #0]", "add x0, x0, x1", "bl g"];
		expect(run(asm)).toEqual(asm);
	});
});

describe("asm_slot_scratch", () => {
	/**
	 * Frame slots in scratch registers over call-free live ranges: a whole-word
	 * slot whose live range holds no call rides a caller-saved register that
	 * is dead and unwritten across that range.
	 */

	afterEach(() => set_slot_scratch_enabled(true));

	function run(asm: string[]): string[] {
		const out = keep_slots_in_scratch(asm.join("\n"));
		expect(validate_asm(out)).toEqual([]);
		return out.split("\n").filter((l) => l.trim() !== "");
	}

	const PROLOGUE = [
		".p2align 2",
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"sub sp, sp, #32",
		"mov x29, sp",
	];
	const EPILOGUE = ["add sp, sp, #32", "ldp x29, x30, [sp], #16", "ret"];

	test("a slot reloaded before the next call rides a scratch register", () => {
		const out = run([
			...PROLOGUE,
			"bl g",
			"str x0, [x29, #8]",
			"add x1, x0, #1",
			"ldr x2, [x29, #8]",
			"add x0, x1, x2",
			"bl g",
			...EPILOGUE,
		]);
		expect(out.join("\n")).not.toContain("[x29, #8]");
		expect(out).toContain("mov x9, x0");
		expect(out).toContain("mov x2, x9");
	});

	test("a slot live across a call stays in the frame", () => {
		const lines = [
			...PROLOGUE,
			"str x0, [x29, #8]",
			"bl g",
			"ldr x0, [x29, #8]",
			"bl g",
			...EPILOGUE,
		];
		expect(run(lines)).toContain("str x0, [x29, #8]");
	});

	test("the register is dead across the range: a live x9 picks x10", () => {
		const out = run([
			...PROLOGUE,
			"mov x9, #5",
			"str x0, [x29, #8]",
			"add x1, x9, #1",
			"ldr x2, [x29, #8]",
			"add x0, x1, x2",
			"add x0, x0, x9",
			...EPILOGUE,
		]);
		expect(out).toContain("mov x10, x0");
		expect(out).toContain("mov x2, x10");
	});

	test("a register written on the range is not chosen", () => {
		const out = run([
			...PROLOGUE,
			"str x0, [x29, #8]",
			"mov x9, #5",
			"add x1, x9, #1",
			"ldr x2, [x29, #8]",
			"add x0, x1, x2",
			...EPILOGUE,
		]);
		expect(out).toContain("mov x10, x0");
	});

	test("a slot read before any store on some path stays", () => {
		// The loop's first iteration reads the slot's entry contents.
		const lines = [
			...PROLOGUE,
			".L1:",
			"ldr x1, [x29, #8]",
			"add x1, x1, #1",
			"str x1, [x29, #8]",
			"subs x0, x0, #1",
			"b.ne .L1",
			...EPILOGUE,
		];
		expect(run(lines)).toContain("ldr x1, [x29, #8]");
	});

	test("a loop-carried slot stored before the loop rides a register", () => {
		const out = run([
			...PROLOGUE,
			"str xzr, [x29, #8]",
			".L1:",
			"ldr x1, [x29, #8]",
			"add x1, x1, #1",
			"str x1, [x29, #8]",
			"subs x0, x0, #1",
			"b.ne .L1",
			"ldr x0, [x29, #8]",
			...EPILOGUE,
		]);
		expect(out.join("\n")).not.toContain("[x29, #8]");
		expect(out).toContain("mov x9, #0");
		expect(out).toContain("mov x1, x9");
		expect(out).toContain("mov x9, x1");
		expect(out).toContain("mov x0, x9");
	});

	test("a store nothing reads is deleted", () => {
		const out = run([
			...PROLOGUE,
			"str x0, [x29, #8]",
			"ldr x1, [x29, #8]",
			"str x1, [x29, #8]",
			"mov x0, x1",
			...EPILOGUE,
		]);
		expect(out.join("\n")).not.toContain("[x29, #8]");
		expect(out.filter((l) => l.startsWith("mov x9"))).toEqual(["mov x9, x0"]);
	});

	test("an escaping frame address keeps every slot", () => {
		const lines = [
			...PROLOGUE,
			"str x0, [x29, #8]",
			"add x0, x29, #8",
			"bl g",
			"ldr x0, [x29, #8]",
			...EPILOGUE,
		];
		expect(run(lines)).toContain("str x0, [x29, #8]");
	});

	test("kill-switch leaves the slots alone", () => {
		set_slot_scratch_enabled(false);
		const lines = [
			...PROLOGUE,
			"str x0, [x29, #8]",
			"ldr x2, [x29, #8]",
			"add x0, x2, #1",
			...EPILOGUE,
		];
		expect(run(lines)).toContain("str x0, [x29, #8]");
	});
});

describe("asm_splice_slots", () => {
	function func(body: string): string {
		return `f:
stp x29, x30, [sp, #-16]!
sub sp, sp, #32
mov x29, sp
${body}
add sp, sp, #32
ldp x29, x30, [sp], #16
ret
`;
	}

	test("a call-free splice's frame-homed slots move into spare registers", () => {
		const out = rehome_splice_slots(
			func(`// splice_slots .inline_fn_ret_1 0 8 16
str x0, [x29, #0]
str x1, [x29, #8]
str x2, [x29, #16]
.L1:
ldp x0, x1, [x29, #0]
ldr x9, [x29, #16]
ldrb w0, [x0, x1]
cbnz w0, .L1
.inline_fn_ret_1:`),
		);
		expect(out).not.toContain("splice_slots");
		expect(out).not.toMatch(/\[x29, #(0|8|16)\]/);
		expect(out).toContain("mov x15, x0");
		expect(out).toContain("mov x0, x15\nmov x1, x14");
		expect(out).toContain("mov x9, x13");
	});

	test("a store scheduled before the marker is found", () => {
		const out = rehome_splice_slots(
			func(`str x2, [x29, #16]
// splice_slots .inline_fn_ret_1 16
ldr x9, [x29, #16]
.inline_fn_ret_1:`),
		);
		expect(out).toContain("mov x15, x2");
		expect(out).toContain("mov x9, x15");
	});

	test("a call in the region keeps the frame homes (marker still stripped)", () => {
		const out = rehome_splice_slots(
			func(`// splice_slots .inline_fn_ret_1 16
str x2, [x29, #16]
bl g
ldr x9, [x29, #16]
.inline_fn_ret_1:`),
		);
		expect(out).not.toContain("splice_slots");
		expect(out).toContain("str x2, [x29, #16]");
		expect(out).toContain("ldr x9, [x29, #16]");
	});

	test("a rewritten or address-taken slot keeps its frame home", () => {
		const out = rehome_splice_slots(
			func(`// splice_slots .inline_fn_ret_1 0 16
str x0, [x29, #0]
str x2, [x29, #16]
add x3, x29, #0
str x4, [x29, #16]
ldr x9, [x29, #16]
.inline_fn_ret_1:`),
		);
		expect(out).toContain("str x0, [x29, #0]");
		expect(out).toContain("str x2, [x29, #16]");
		expect(out).toContain("ldr x9, [x29, #16]");
	});
});

describe("asm_store_forward", () => {
	function run(lines: string[]): string[] {
		return forward_stores_to_loads_lines(lines).filter((l) => l.trim() !== "");
	}

	test("a reload into the stored register is deleted", () => {
		const out = run(["str x0, [x9, x12, lsl #3]", "add x1, x1, #1", "ldr x0, [x9, x12, lsl #3]"]);
		expect(out).toEqual(["str x0, [x9, x12, lsl #3]", "add x1, x1, #1"]);
	});

	test("a reload into another register becomes a move", () => {
		const out = run(["str x3, [x29, #16]", "ldr x5, [x29, #16]"]);
		expect(out).toEqual(["str x3, [x29, #16]", "mov x5, x3"]);
	});

	test("w, byte and half reloads keep their zero extension", () => {
		expect(run(["str w3, [x29, #16]", "ldr w5, [x29, #16]"])).toContain("mov w5, w3");
		expect(run(["strb w3, [x9, #1]", "ldrb w5, [x9, #1]"])).toContain("and w5, w3, #0xff");
		expect(run(["strh w3, [x9, #2]", "ldrh w3, [x9, #2]"])).toContain("and w3, w3, #0xffff");
		// Same-register w reload: deleting it would skip the upper-half zeroing.
		const same = ["str w3, [x29, #16]", "ldr w3, [x29, #16]"];
		expect(run(same)).toEqual(same);
	});

	test("sign-extending reloads of a sub-word store become sxtw/sxth/sxtb", () => {
		expect(run(["str w0, [x29, #96]", "ldrsw x2, [x29, #96]"])).toEqual([
			"str w0, [x29, #96]",
			"sxtw x2, w0",
		]);
		// Into the stored register too: the extension is the whole effect.
		expect(run(["str w3, [x29, #16]", "ldrsw x3, [x29, #16]"])).toContain("sxtw x3, w3");
		expect(run(["strh w3, [x9, #2]", "ldrsh w5, [x9, #2]"])).toContain("sxth w5, w3");
		expect(run(["strh w3, [x9, #2]", "ldrsh x5, [x9, #2]"])).toContain("sxth x5, w3");
		expect(run(["strb w3, [x9, #1]", "ldrsb w5, [x9, #1]"])).toContain("sxtb w5, w3");
		expect(run(["strb w3, [x29, #8]", "ldrsb x3, [x29, #8]"])).toContain("sxtb x3, w3");
	});

	test("sign-extending reloads that do not match the store are left alone", () => {
		for (const lines of [
			// Width mismatches: the load reads other bytes than the store wrote.
			["str x3, [x29, #16]", "ldrsw x5, [x29, #16]"],
			["strh w3, [x29, #16]", "ldrsw x5, [x29, #16]"],
			["str w3, [x29, #16]", "ldrsh x5, [x29, #16]"],
			["strb w3, [x29, #16]", "ldrsh w5, [x29, #16]"],
			// A float store is not a GPR value.
			["str s3, [x29, #16]", "ldrsw x5, [x29, #16]"],
			// Another address.
			["str w3, [x29, #16]", "ldrsw x5, [x29, #20]"],
			// The stored register changed in between.
			["str w3, [x29, #16]", "add w3, w3, #1", "ldrsw x5, [x29, #16]"],
			// An overlapping store in between.
			["str w3, [x29, #16]", "strb w4, [x29, #17]", "ldrsw x5, [x29, #16]"],
		]) {
			expect(run(lines)).toEqual(lines);
		}
	});

	test("float reloads become fmov", () => {
		expect(run(["str d1, [x29, #8]", "ldr d4, [x29, #8]"])).toContain("fmov d4, d1");
		expect(run(["str d1, [x29, #8]", "ldr d1, [x29, #8]"])).toEqual(["str d1, [x29, #8]"]);
	});

	test("a width mismatch is left alone", () => {
		const lines = ["str x3, [x29, #16]", "ldr w5, [x29, #16]"];
		expect(run(lines)).toEqual(lines);
	});

	test("an intervening store ends the scan", () => {
		const lines = ["str x3, [x29, #16]", "str x4, [x10]", "ldr x5, [x29, #16]"];
		expect(run(lines)).toEqual(lines);
	});

	test("a write to the stored register ends the scan", () => {
		const lines = ["str x3, [x29, #16]", "add x3, x3, #1", "ldr x5, [x29, #16]"];
		expect(run(lines)).toEqual(lines);
	});

	test("a write to an address register ends the scan", () => {
		const lines = ["str x3, [x9, x12, lsl #3]", "add x12, x12, #1", "ldr x5, [x9, x12, lsl #3]"];
		expect(run(lines)).toEqual(lines);
		const wb = ["str x3, [x9, #8]", "ldr x6, [x9], #16", "ldr x5, [x9, #8]"];
		expect(run(wb)).toEqual(wb);
	});

	test("labels, calls and unconditional branches end the scan", () => {
		for (const mid of ["L1:", "bl _f", "b L2", "ret"]) {
			const lines = ["str x3, [x29, #16]", mid, "ldr x5, [x29, #16]"];
			expect(run(lines)).toEqual(lines);
		}
	});

	test("a forwarded move that clobbers the stored register ends later forwarding", () => {
		const out = run(["str x3, [x29, #16]", "ldr x3, [x29, #24]", "ldr x5, [x29, #16]"]);
		expect(out).toContain("ldr x5, [x29, #16]");
	});

	test("other plain loads between store and reload are fine", () => {
		const out = run(["str x3, [x29, #16]", "ldr x6, [x29, #24]", "ldr x5, [x29, #16]"]);
		expect(out).toContain("mov x5, x3");
	});

	test("a frame-slot reload sees past stores to other frame slots", () => {
		// Argument staging: the slot-176 value is stored, another slot is
		// written, then 176 is reloaded for the call. Disjoint frame slots
		// cannot alias, so the reload still forwards.
		const out = run([
			"str x19, [x29, #176]",
			"str x0, [x29, #160]",
			"stp x0, x1, [x29, #192]",
			"ldr x4, [x29, #176]",
		]);
		expect(out).toContain("mov x4, x19");
		expect(out).not.toContain("ldr x4, [x29, #176]");
	});

	test("an overlapping frame store or a non-frame store still blocks forwarding", () => {
		for (const mid of ["stp x0, x1, [x29, #168]", "str w0, [x29, #180]", "str x0, [x9]"]) {
			const lines = ["str x19, [x29, #176]", mid, "ldr x4, [x29, #176]"];
			expect(run(lines)).toEqual(lines);
		}
	});

	test("the scan goes down a conditional branch's fall-through", () => {
		const lines = [
			"f:",
			"str x0, [x29, #136]",
			"cmp x0, #9",
			"b.ls L1",
			"ldr x1, [x29, #136]",
			"cmp x1, #46",
			"beq L1",
			"ldr x1, [x29, #136]",
			"cbz x2, L1",
			"ldr x3, [x29, #136]",
			"L1:",
			"ldr x4, [x29, #136]",
			"ret",
		];
		const out = run(lines);
		expect(out).toEqual([
			"f:",
			"str x0, [x29, #136]",
			"cmp x0, #9",
			"b.ls L1",
			"mov x1, x0",
			"cmp x1, #46",
			"beq L1",
			"mov x1, x0",
			"cbz x2, L1",
			"mov x3, x0",
			"L1:",
			"ldr x4, [x29, #136]",
			"ret",
		]);
	});

	test("a load seeds later loads of the same address", () => {
		const out = run([
			"ldr x2, [x19, #192]",
			"cmp x23, x2",
			"b.ge L1",
			"ldr x3, [x19, #192]",
			"ldr x2, [x19, #192]",
			"L1:",
			"ldr x4, [x19, #192]",
		]);
		expect(out).toEqual([
			"ldr x2, [x19, #192]",
			"cmp x23, x2",
			"b.ge L1",
			"mov x3, x2",
			"L1:",
			"ldr x4, [x19, #192]",
		]);
	});

	test("a store, a call or a changed base ends a load's reach", () => {
		for (const mid of ["str x5, [x9, #8]", "bl _f", "add x19, x19, #8", "mov x2, #0"]) {
			const lines = ["ldr x2, [x19, #192]", mid, "ldr x3, [x19, #192]"];
			expect(run(lines)).toEqual(lines);
		}
		const own = ["ldr x0, [x0, #8]", "ldr x1, [x0, #8]"];
		expect(run(own)).toEqual(own);
		const frame = ["ldr x2, [x29, #16]", "str x5, [x29, #24]", "ldr x3, [x29, #16]"];
		expect(run(frame)).toEqual(["ldr x2, [x29, #16]", "str x5, [x29, #24]", "mov x3, x2"]);
	});

	test("a stored constant still forwards after its register is reused", () => {
		const out = run([
			"mov x9, #1",
			"str x9, [x29, #40]",
			"ldr x9, [sp], #16",
			"str x0, [sp, #-16]!",
			"ldr x9, [x29, #40]",
		]);
		expect(out.at(-1)).toBe("mov x9, #1");
		// A later store to the slot is the value a reload sees.
		const again = run([
			"mov x9, #1",
			"str x9, [x29, #40]",
			"mov x9, #2",
			"str x9, [x29, #40]",
			"ldr x3, [x29, #40]",
		]);
		expect(again.at(-1)).toBe("mov x3, x9");
		// A push through another base than sp may write the slot.
		const other = [
			"mov x9, #1",
			"str x9, [x29, #40]",
			"ldr x9, [sp], #16",
			"str x0, [x10, #-16]!",
			"ldr x9, [x29, #40]",
		];
		expect(run(other)).toEqual(other);
	});

	test("sub-word temps round-trip the same on both backends", async () => {
		const source = `
// int32/int16/int8 arguments staged through frame temps and read back
// sign-extended: negative values must survive the forwarding.
func sums = (int32 seed, out string) {
	if seed == 0 {
		return "zero"
	}
	var int32[8] a
	var int16[8] h
	var int8[8] b
	for i of 0..8 {
		for j of 0..20 {
			a.set(i, a.at(i) - seed + (j as int32) % seed)
			h.set(i, h.at(i) - 3)
			b.set(i, b.at(i) - 1)
		}
		a.set(i, a.at(i) * -1000)
	}
	var int32 low = a.at(0)
	for i of 0..8 {
		if a.at(i) < low {
			low = a.at(i)
		}
	}
	return "\\{a.at(0)} \\{a.at(7)} \\{low} \\{h.at(3)} \\{b.at(5)}"
}

Console.write_line("\\{sums(7)} \\{sums(-3)} \\{sums(0)}")
`;
		await build_and_check_output(
			source,
			"asm_store_forward_subword",
			"83000 83000 83000 -60 -20 -79000 -79000 -79000 -60 -20 zero\n",
		);
	});
});

describe("asm_tail_calls", () => {
	const batch = output_batch("asm_tail_calls");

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
		const lines = code(
			tail_calls_lines(caller(["ldr x0, [x19, #8]", "cbz x0, L.return_f", "bl g"])),
		);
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

	batch.test(
		"tail calls -- a map's hit and miss paths both count",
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

describe("asm_zero_branch", () => {
	// `cmp xN, #0` + `b.eq`/`b.ne` becomes `cbz`/`cbnz` when the flags are dead
	// after the branch, and a single-bit `and` feeding it becomes `tbz`/`tbnz`
	// when the masked value is dead too.

	function run(lines: string[]): string[] {
		const out = zero_branch_lines(lines);
		expect(validate_asm(out.join("\n"))).toEqual([]);
		return out
			.join("\n")
			.split("\n")
			.filter((l) => l.trim() !== "");
	}

	test("zero branch -- a compare with zero becomes cbz / cbnz", () => {
		const out = run([
			"f:",
			"cmp x0, #0",
			"b.eq L1",
			"cmp x1, #0",
			"b.ne L1",
			"mov x0, #1",
			"ret",
			"L1:",
			"mov x0, #2",
			"ret",
		]);
		expect(out).toEqual([
			"f:",
			"cbz x0, L1",
			"cbnz x1, L1",
			"mov x0, #1",
			"ret",
			"L1:",
			"mov x0, #2",
			"ret",
		]);
	});

	test("zero branch -- flags read after the branch keep the compare", () => {
		const fall = [
			"f:",
			"cmp x0, #0",
			"b.eq L1",
			"b.lt L2",
			"mov x0, #1",
			"ret",
			"L1:",
			"mov x0, #2",
			"ret",
			"L2:",
			"mov x0, #3",
			"ret",
		];
		expect(zero_branch_lines(fall)).toBe(fall);
		const taken = ["f:", "cmp x0, #0", "b.ne L1", "mov x0, #1", "ret", "L1:", "cset x0, gt", "ret"];
		expect(zero_branch_lines(taken)).toBe(taken);
	});

	test("zero branch -- the walk follows branches to the next flag setter", () => {
		const out = run([
			"f:",
			"cmp x0, #0",
			"b.eq L1",
			"b L2",
			"L1:",
			"add x1, x1, #1",
			"cbz x1, L2",
			"cmp x1, #5",
			"b.lt L3",
			"L2:",
			"bl g",
			"L3:",
			"ret",
		]);
		expect(out[1]).toBe("cbz x0, L1");
	});

	test("zero branch -- a label defined twice keeps the compare", () => {
		const lines = [
			"f:",
			"cmp x0, #0",
			"b.eq L1",
			"ret",
			"L1:",
			"ret",
			"g:",
			"L1:",
			"cset x0, eq",
			"ret",
		];
		expect(zero_branch_lines(lines)).toBe(lines);
	});

	test("zero branch -- a single-bit mask becomes tbz / tbnz", () => {
		const out = run([
			"f:",
			"lsr x0, x14, x0",
			"and x0, x0, #1",
			"cmp x0, #0",
			"b.eq L1",
			"and x2, x9, #0x40",
			"cmp x2, #0",
			"b.ne L1",
			"mov x0, #1",
			"ret",
			"L1:",
			"mov x0, #2",
			"ret",
		]);
		expect(out).toEqual([
			"f:",
			"lsr x0, x14, x0",
			"tbz x0, #0, L1",
			"tbnz x9, #6, L1",
			"mov x0, #1",
			"ret",
			"L1:",
			"mov x0, #2",
			"ret",
		]);
	});

	test("zero branch -- a mask that is read later keeps the and", () => {
		const out = run([
			"f:",
			"and x2, x9, #8",
			"cmp x2, #0",
			"b.eq L1",
			"mov x0, #1",
			"ret",
			"L1:",
			"add x0, x2, #2",
			"ret",
		]);
		expect(out.slice(0, 3)).toEqual(["f:", "and x2, x9, #8", "cbz x2, L1"]);
		const multi = run([
			"f:",
			"and x2, x9, #12",
			"cmp x2, #0",
			"b.eq L1",
			"L1:",
			"mov x0, #0",
			"ret",
		]);
		expect(multi.slice(0, 3)).toEqual(["f:", "and x2, x9, #12", "cbz x2, L1"]);
	});

	test("zero branch -- a masked return value stays", () => {
		const out = run([
			"f:",
			"and x0, x9, #1",
			"cmp x0, #0",
			"b.eq L1",
			"ret",
			"L1:",
			"mov x0, #7",
			"ret",
		]);
		expect(out.slice(0, 3)).toEqual(["f:", "and x0, x9, #1", "cbz x0, L1"]);
	});

	test("zero branch -- dotless branch spellings count as flag readers", () => {
		const out = run([
			"f:",
			"cmp x0, #0",
			"beq L1",
			"mov x0, #1",
			"ret",
			"L1:",
			"mov x0, #2",
			"ret",
		]);
		expect(out[1]).toBe("cbz x0, L1");
		const read = ["f:", "cmp x0, #0", "bne L1", "blt L1", "mov x0, #1", "ret", "L1:", "ret"];
		expect(zero_branch_lines(read)).toBe(read);
	});

	test("zero branch -- a constant takes the branch its zero test would", () => {
		const out = run([
			"f:",
			"cmp x1, #5",
			"b.lt .Lno",
			"mov x0, #1",
			"b .Lret",
			".Lno:",
			"mov x0, #0",
			".Lret:",
			"cbz x0, .Lskip",
			"mov x0, #7",
			"bl g",
			".Lskip:",
			"mov x0, #0",
			"ret",
		]);
		expect(out).toEqual([
			"f:",
			"cmp x1, #5",
			"b.lt .Lno",
			"b .Lret_nz",
			".Lno:",
			"b .Lskip",
			".Lret:",
			"cbz x0, .Lskip",
			".Lret_nz:",
			"mov x0, #7",
			"bl g",
			".Lskip:",
			"mov x0, #0",
			"ret",
		]);
	});

	test("zero branch -- a constant that is still read keeps its move", () => {
		const out = run([
			"f:",
			"mov x0, #0",
			"b .Lret",
			".Lmid:",
			"mov x0, #3",
			".Lret:",
			"cbz x0, .Lskip",
			"mov x0, #7",
			".Lskip:",
			"ret",
		]);
		expect(out.slice(0, 3)).toEqual(["f:", "mov x0, #0", "b .Lskip"]);
	});

	test("zero branch -- a constant straight into its own test", () => {
		expect(run(["f:", "mov x9, #1", "cbnz x9, .Ls", "bl g", ".Ls:", "ret"])).toEqual([
			"f:",
			"b .Ls",
			"bl g",
			".Ls:",
			"ret",
		]);
		expect(run(["f:", "mov x9, #0", "cbnz x9, .Ls", "bl g", ".Ls:", "ret"])).toEqual([
			"f:",
			"bl g",
			".Ls:",
			"ret",
		]);
		// Still read where the branch lands: the move stays.
		expect(run(["f:", "mov x0, #1", "cbnz x0, .Ls", "bl g", ".Ls:", "ret"])).toEqual([
			"f:",
			"mov x0, #1",
			"b .Ls",
			"bl g",
			".Ls:",
			"ret",
		]);
	});

	test("zero branch -- a register just set to zero compares as #0", () => {
		const out = run([
			"f:",
			"mov x0, #0",
			"mov x2, x0",
			"cmp x1, x0",
			"b.eq L1",
			"mov x0, #1",
			"ret",
			"L1:",
			"mov x0, #2",
			"ret",
		]);
		expect(out).toContain("cbz x1, L1");
		expect(out).not.toContain("cmp x1, x0");
	});

	test("zero branch -- a write between the zero and the compare keeps it", () => {
		const out = run([
			"f:",
			"mov x0, #0",
			"ldr x0, [x3]",
			"cmp x1, x0",
			"b.eq L1",
			"ret",
			"L1:",
			"ret",
		]);
		expect(out).toContain("cmp x1, x0");
	});

	test("zero branch -- a label between the zero and the compare keeps it", () => {
		const out = run(["f:", "mov x0, #0", "L0:", "cmp x1, x0", "b.eq L1", "b L0", "L1:", "ret"]);
		expect(out).toContain("cmp x1, x0");
	});
});
