import { describe, expect, test } from "vite-plus/test";

import { late_dce_lines } from "../src/build_aarch64/asm_late_dce";
import { output_batch } from "./output_batch";

/** A framed function whose scan loop homes x13 in the slot at x29+16. */
const fn = (body: string[], extra: string[] = []): string[] => [
	".p2align 2",
	"f:",
	"stp x29, x30, [sp, #-16]!",
	"sub sp, sp, #32",
	"mov x29, sp",
	"mov x12, #0",
	"ldr x13, [x29, #16]",
	"L.scan:",
	"ldrb w0, [x1, x12]",
	"mov x13, x0",
	"cmp x0, #32",
	"b.gt L.done",
	"add x12, x12, #1",
	"cmp x12, x2",
	"b.lt L.scan",
	"L.done:",
	"str x13, [x29, #16]",
	...body,
	"mov x0, x12",
	"add sp, sp, #32",
	"ldp x29, x30, [sp], #16",
	"ret",
	...extra,
];

describe("dead frame slots", () => {
	test("a slot only loaded and stored back goes, and the copy into it", () => {
		const out = late_dce_lines(fn([]));
		expect(out.join("\n")).not.toMatch(/x13/);
		expect(out).toContain("ldrb w0, [x1, x12]");
	});

	test("a slot something reads stays", () => {
		for (const body of [
			// Read after the store.
			["ldr x3, [x29, #16]", "add x12, x12, x3"],
			// Read in part.
			["ldrb w3, [x29, #17]", "add x12, x12, x3"],
			// Its address escapes.
			["add x0, x29, #16", "bl _g"],
			// sp addresses the same bytes.
			["ldr x3, [sp, #16]", "add x12, x12, x3"],
		]) {
			const lines = fn(body);
			expect(late_dce_lines(lines).join("\n"), body.join("; ")).toMatch(/str x13, \[x29, #16\]/);
		}
	});

	test("a read past a mid-body return keeps the slot", () => {
		const lines = fn(["cbz x0, L.late"], ["L.late:", "ldr x0, [x29, #16]", "b L.done"]);
		expect(late_dce_lines(lines)).toContain("str x13, [x29, #16]");
	});

	test("slots that only feed each other go together", () => {
		const lines = fn([
			"ldr x4, [x29, #16]",
			"str x4, [x29, #24]",
			"ldr x5, [x29, #24]",
			"str x5, [x29, #16]",
		]);
		expect(late_dce_lines(lines).join("\n")).not.toMatch(/\[x29, #(?:16|24)\]/);
		// One of them read elsewhere keeps both.
		const read = fn([
			"ldr x4, [x29, #16]",
			"str x4, [x29, #24]",
			"ldr x5, [x29, #24]",
			"add x12, x12, x5",
		]);
		const out = late_dce_lines(read).join("\n");
		expect(out).toMatch(/str x13, \[x29, #16\]/);
		expect(out).toMatch(/str x4, \[x29, #24\]/);
	});
});

describe("dead frame slots output", () => {
	const batch = output_batch("asm_dead_slots");

	batch.test(
		"inlined scans in a loop",
		`
func skip_blank = (string s, int from, out int) {
	var i = from
	while i < s.length {
		const code = s.at_or(i, 'x') as int
		if code != 32 {
			break
		}
		i += 1
	}
	return i
}

const text = "  a   bb c    ddd  "
var words = 0
var letters = 0
var i = 0
while i < text.length {
	i = skip_blank(text, i)
	if i >= text.length {
		break
	}
	words += 1
	while i < text.length {
		if text.at_or(i, ' ') == ' ' {
			break
		}
		letters += 1
		i += 1
	}
}
Console.write_line("\\{words} \\{letters}")
`,
		"dead_slot_scans",
		"4 7\n",
	);
});
