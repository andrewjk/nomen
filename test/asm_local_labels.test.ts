import { expect, test } from "vite-plus/test";

import { localize_labels } from "../src/build_aarch64/asm_local_labels";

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
