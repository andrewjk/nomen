import { expect, test } from "vite-plus/test";

import { drop_dead_labels_lines } from "../src/build_aarch64/asm_dead_labels";

function run(lines: string[]): string[] {
	return drop_dead_labels_lines(lines).filter((l) => l.trim() !== "");
}

test("an unreferenced local label is dropped", () => {
	expect(run(["Lend_4:", "add x0, x0, #1", "L.while_update_2:", "ret"])).toEqual([
		"add x0, x0, #1",
		"ret",
	]);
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
