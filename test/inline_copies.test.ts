import { expect, test } from "vite-plus/test";

import { inline_copies_lines } from "../src/build_aarch64/asm_inline_copies";
import { output_batch } from "./output_batch";

// Small structs are copied and cleared in place (asm_inline_copies.ts).

const batch = output_batch("inline_copies");

/** A list of structs of `n` words and a flag: stored, moved as the list
 *  grows, removed from the middle, and read back. */
function program(n: number): string {
	const fields = Array.from({ length: n }, (_, i) => `f${i}`);
	return `
mv struct Wide {
	mv string name
	${fields.map((f) => `var int ${f}`).join("\n\t")}
	var bool flag
}

func sum = (Wide w, out int) {
	return ${fields.map((f, i) => `w.${f} * ${i + 1}`).join(" + ")}
}

var list = List<Wide>()
for i of 0 .. 40 {
	list.push(Wide("n\\{i}", ${fields.map((_, i) => `i + ${i}`).join(", ")}, i % 3 == 0))
}
_ = list.remove_at_or_panic(7)
list.insert_or_panic(3, Wide("mid", ${fields.map((_, i) => `${100 + i}`).join(", ")}, true))
var total = 0
var flags = 0
for w of list {
	total += sum(w)
	if w.flag {
		flags += 1
	}
}
Console.write_line("\\{total} \\{flags}")
`;
}

for (const n of [4, 5, 7, 11, 14, 17]) {
	let total = 0;
	let flags = 1;
	for (let i = 0; i < 40; i++) {
		if (i === 7) continue;
		for (let f = 0; f < n; f++) total += (i + f) * (f + 1);
		if (i % 3 === 0) flags++;
	}
	for (let f = 0; f < n; f++) total += (100 + f) * (f + 1);
	batch.test(
		`structs of ${n + 3} words keep their fields`,
		program(n),
		`inline_copies_${n}`,
		`${total} ${flags}\n`,
	);
}

const run = (...lines: string[]): string[] => inline_copies_lines(lines);

test("a copy of a known size is written out", () => {
	expect(run("f:", "mov x3, #55", "mov x2, x3", "bl _memcpy", "mov x9, x0", "ret")).toEqual([
		"f:",
		"mov x3, #55",
		"",
		"ldp q16, q17, [x1]",
		"stp q16, q17, [x0]",
		"ldr q16, [x1, #32]",
		"str q16, [x0, #32]",
		"ldr w16, [x1, #48]",
		"str w16, [x0, #48]",
		"ldrh w16, [x1, #52]",
		"strh w16, [x0, #52]",
		"ldrb w16, [x1, #54]",
		"strb w16, [x0, #54]",
		"mov x9, x0",
		"ret",
	]);
});

test("a clear of a known size is written out", () => {
	expect(run("f:", "mov x1, #0", "mov x2, #24", "bl _memset", "mov x1, #5", "ret")).toEqual([
		"f:",
		"",
		"",
		"stp xzr, xzr, [x0]",
		"str xzr, [x0, #16]",
		"mov x1, #5",
		"ret",
	]);
});

test("a size kept in a saved register is followed to the entry block", () => {
	const lines = (extra: string): string[] => [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"str x22, [sp, #-16]!",
		"mov x22, #16",
		"cbz x0, .L1",
		"bl g",
		extra,
		".L1:",
		"mov x2, x22",
		"bl _memcpy",
		"ldr x22, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
	expect(inline_copies_lines(lines("add x9, x9, #1")).join("\n")).toContain("ldr q16, [x1]");
	const written = lines("mov x22, #8");
	expect(inline_copies_lines(written)).toBe(written);
});

test("other calls stay", () => {
	for (const lines of [
		// Too big, or of a size only known when it runs.
		["f:", "mov x2, #160", "bl _memcpy", "ret"],
		["f:", "ldr x2, [x3]", "bl _memcpy", "ret"],
		// Not zeroes.
		["f:", "mov x1, #255", "mov x2, #16", "bl _memset", "ret"],
		// The constant is from before a call, or only on one path.
		["f:", "mov x3, #16", "bl g", "mov x2, x3", "bl _memcpy", "ret"],
		["f:", "mov x2, #16", ".L1:", "bl _memcpy", "ret"],
	]) {
		expect(inline_copies_lines(lines)).toBe(lines);
	}
});
