import { describe, expect, test } from "vite-plus/test";

import { drop_dead_labels_lines } from "../src/build_aarch64/asm_dead_labels.ts";
import { localize_labels } from "../src/build_aarch64/asm_local_labels.ts";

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
