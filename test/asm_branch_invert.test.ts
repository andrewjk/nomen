import { expect, test } from "vite-plus/test";

import { invert_branch_over_branch_lines } from "../src/build_aarch64/asm_branch_invert";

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
