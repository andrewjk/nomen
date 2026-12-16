import { afterEach, expect, test } from "vite-plus/test";

import {
	propagate_vector_copies_lines,
	set_vector_copy_prop_enabled,
} from "../src/build_aarch64/asm_vector_copies";

afterEach(() => set_vector_copy_prop_enabled(true));

const run = (lines: string[]): string[] => propagate_vector_copies_lines(lines);

test("reads of a copy read its source, and a copy rewritten unread goes", () => {
	expect(
		run([
			"mov v13.16b, v4.16b",
			"fadd v14.2d, v13.2d, v13.2d",
			"mov v13.16b, v0.16b",
			"fmul v15.2d, v14.2d, v13.2d",
			"ldr q13, [x0]",
			"str q15, [x1]",
		]),
	).toEqual([
		"fadd v14.2d, v4.2d, v4.2d",
		"fmul v15.2d, v14.2d, v0.2d",
		"ldr q13, [x0]",
		"str q15, [x1]",
	]);
});

test("a copy whose source is rewritten first goes once its own register is dead", () => {
	// (The store of v13 before the copy keeps the fadd from writing v13.)
	expect(
		run([
			"fadd v0.2d, v1.2d, v2.2d",
			"str q13, [x3]",
			"mov v13.16b, v0.16b",
			"fmul v15.2d, v14.2d, v13.2d",
			"fadd v0.2d, v15.2d, v9.2d",
			"fadd v13.2d, v5.2d, v5.2d",
			"str q13, [x1]",
			"str q0, [x2]",
		]),
	).toEqual([
		"fadd v0.2d, v1.2d, v2.2d",
		"str q13, [x3]",
		"fmul v15.2d, v14.2d, v0.2d",
		"fadd v0.2d, v15.2d, v9.2d",
		"fadd v13.2d, v5.2d, v5.2d",
		"str q13, [x1]",
		"str q0, [x2]",
	]);
});

test("a parked value is produced in its parking register", () => {
	expect(
		run([
			"fsub v15.2d, v15.2d, v14.2d",
			"mov v18.16b, v15.16b",
			"fmul v15.2d, v5.2d, v5.2d",
			"str q15, [x0]",
			"str q18, [x1]",
		]),
	).toEqual([
		"fsub v18.2d, v15.2d, v14.2d",
		"fmul v15.2d, v5.2d, v5.2d",
		"str q15, [x0]",
		"str q18, [x1]",
	]);
	// The source's own reads after the copy follow it.
	expect(
		run([
			"ldr q14, [x17, #0]",
			"mov v19.16b, v14.16b",
			"fadd v4.2d, v15.2d, v14.2d",
			"ldr q14, [x17, #16]",
			"str q19, [x1]",
			"str q4, [x2]",
			"str q14, [x3]",
		]),
	).toEqual([
		"ldr q19, [x17, #0]",
		"fadd v4.2d, v15.2d, v19.2d",
		"ldr q14, [x17, #16]",
		"str q19, [x1]",
		"str q4, [x2]",
		"str q14, [x3]",
	]);
});

test("the copy stays while its register may be read past a branch", () => {
	const lines = ["mov v13.16b, v4.16b", "fadd v4.2d, v4.2d, v4.2d", "cbz x0, L1", "str q13, [x0]"];
	expect(run(lines)).toEqual(lines);
	const label = ["mov v13.16b, v4.16b", "fadd v4.2d, v4.2d, v4.2d", "L1:", "str q13, [x0]", "b L1"];
	expect(run(label)).toEqual(label);
});

test("a partial or accumulating write keeps the copy", () => {
	for (const partial of ["mov v13.d[0], x0", "fmla v13.2d, v1.2d, v2.2d", "ins v13.d[1], x0"]) {
		const lines = ["mov v13.16b, v4.16b", partial, "str q13, [x0]"];
		expect(run(lines)).toEqual(lines);
	}
});

test("a register read between the producer and the copy blocks retargeting", () => {
	// v18 is read between the fsub and the copy: writing it at the fsub
	// would change what that read sees.
	const lines = [
		"fsub v15.2d, v15.2d, v14.2d",
		"str q18, [x2]",
		"mov v18.16b, v15.16b",
		"fmul v15.2d, v5.2d, v5.2d",
		"str q18, [x1]",
	];
	const out = run(lines);
	expect(out[0]).toBe("fsub v15.2d, v15.2d, v14.2d");
	expect(out).toContain("str q18, [x2]");
});

test("a store reads its data register", () => {
	expect(
		run([
			"mov v13.16b, v4.16b",
			"str q13, [x0]",
			"stp q13, q1, [x1]",
			"ldr q13, [x2]",
			"str q13, [x3]",
		]),
	).toEqual(["str q4, [x0]", "stp q4, q1, [x1]", "ldr q13, [x2]", "str q13, [x3]"]);
});

test("bic, bsl and friends write their first operand", () => {
	// bsl reads its destination too, so it keeps the copy.
	const lines = ["mov v13.16b, v4.16b", "bsl v13.16b, v1.16b, v2.16b", "str q13, [x0]"];
	expect(run(lines)).toEqual(lines);
	expect(run(["mov v13.16b, v4.16b", "bic v13.16b, v13.16b, v1.16b", "str q13, [x0]"])).toEqual([
		"bic v13.16b, v4.16b, v1.16b",
		"str q13, [x0]",
	]);
});

test("kill switch", () => {
	set_vector_copy_prop_enabled(false);
	const lines = ["mov v13.16b, v4.16b", "fadd v14.2d, v13.2d, v13.2d", "ldr q13, [x0]"];
	expect(run(lines)).toBe(lines);
});
