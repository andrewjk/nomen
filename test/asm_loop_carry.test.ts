import { expect, test } from "vite-plus/test";

import { branch_cinc_lines } from "../src/build_aarch64/asm_branch_cinc";
import { loop_carry_lines } from "../src/build_aarch64/asm_loop_carry";
import { push_pop_forward_lines } from "../src/build_aarch64/asm_push_pop";
import build_and_check_output from "./build_and_check_output";

function clean(lines: string[]): string[] {
	return lines.map((l) => l.trim()).filter((l) => l !== "");
}

// ---- branch over a move → select ----

test("a branch around a register move becomes csel", () => {
	const out = clean(branch_cinc_lines(["cmp x0, x23", "b.ge L1", "mov x23, x0", "L1:", "ret"]));
	expect(out).toEqual(["cmp x0, x23", "csel x23, x0, x23, lt", "L1:", "ret"]);
});

test("a branch around #0 and #1 becomes csel and csinc", () => {
	expect(clean(branch_cinc_lines(["cmp x0, x1", "b.ne L1", "mov x26, #0", "L1:", "ret"]))).toEqual([
		"cmp x0, x1",
		"csel x26, xzr, x26, eq",
		"L1:",
		"ret",
	]);
	expect(clean(branch_cinc_lines(["cmp x0, x1", "b.ne L1", "mov x26, #1", "L1:", "ret"]))).toEqual([
		"cmp x0, x1",
		"csinc x26, x26, xzr, ne",
		"L1:",
		"ret",
	]);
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

test("dynamic-programming rows run the same on both backends", async () => {
	const source = `
// Prefix sums, a running minimum, and an edit distance: each reads the
// element the previous iteration stored.
func prefix = (int n, out int) {
	if n < 0 { return -1 }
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
`;
	await build_and_check_output(source, "asm_loop_carry", "0 1 55 3 3 2\n");
});
