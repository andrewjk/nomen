import { describe, expect, test } from "vite-plus/test";

import { page_loops_lines, set_page_loops_enabled } from "../src/build_aarch64/asm_page_loops";

// Small innermost loops are padded clear of 4 KB boundaries.
describe("asm_page_loops", () => {
	test("a small loop may skip to the boundary it would cross", () => {
		const loop = ["L1:", "add x0, x0, #1", "", "// step", "cmp x0, x1", "b.lt L1", "ret"];
		// Three instructions: it crosses when the boundary is 4 or 8 bytes in.
		expect(page_loops_lines(loop)).toEqual([".p2align 12,,8", ...loop]);
	});

	test("only the innermost loop, up to its last branch back", () => {
		const lines = [
			"L1:",
			"mov x2, #0",
			"L2:",
			"add x2, x2, #1",
			"cbz x3, L2",
			"cmp x2, x1",
			"b.lt L2",
			"cbnz x0, L1",
			"ret",
		];
		const out = page_loops_lines(lines);
		expect(out.filter((l) => l.startsWith(".p2align"))).toEqual([".p2align 12,,12"]);
		expect(out[out.indexOf("L2:") - 1]).toBe(".p2align 12,,12");
	});

	test("long loops, forward branches and other functions' labels are left alone", () => {
		const long = ["L1:", ...Array.from({ length: 40 }, () => "add x0, x0, #1"), "cbnz x0, L1"];
		expect(page_loops_lines(long)).toBe(long);
		const forward = ["cbz x0, L1", "mov x0, #1", "L1:", "ret"];
		expect(page_loops_lines(forward)).toBe(forward);
		const apart = ["f:", "ret", ".p2align 2", "g:", "cbz x0, f", "ret"];
		expect(page_loops_lines(apart)).toBe(apart);
	});

	test("the kill switch adds nothing", () => {
		const loop = ["L1:", "subs x0, x0, #1", "b.ne L1", "ret"];
		set_page_loops_enabled(false);
		try {
			expect(page_loops_lines(loop)).toBe(loop);
		} finally {
			set_page_loops_enabled(true);
		}
	});
});
