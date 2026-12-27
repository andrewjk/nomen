import { describe, expect, test } from "vite-plus/test";

import { arith_fuse_lines } from "../src/build_aarch64/asm_arith_fuse";
import { last_sign_fixups_lines, sign_fixups_lines } from "../src/build_aarch64/asm_sign_fixups";

const f = (body: string[]): string[] => ["f:", ...body, "ret"];

describe("a remainder by a power of two", () => {
	const by_16 = [
		"asr x2, x1, #63",
		"add x2, x1, x2, lsr #60",
		"and x2, x2, #-16",
		"sub x0, x1, x2",
	];
	const picked = ["negs x2, x1", "and x0, x1, #15", "and x2, x2, #15", "csneg x0, x0, x2, mi"];

	test("takes the low bits of n or -n, in the last run only", () => {
		expect(last_sign_fixups_lines(f(by_16))).toEqual(f(picked));
		expect(sign_fixups_lines(f(by_16))).toEqual(f(by_16));
	});

	test("is a mask when n can't be negative", () => {
		expect(last_sign_fixups_lines(f(["ldrb w1, [x3]", ...by_16]))).toEqual(
			f(["ldrb w1, [x3]", "and x0, x1, #15"]),
		);
	});

	test("stays where the flags are still to be read, or its scratch is", () => {
		const flags = f(["cmp x4, x5", ...by_16, "cset x3, lt", "add x0, x0, x3"]);
		expect(last_sign_fixups_lines(flags)).toEqual(flags);
		const scratch = f([...by_16, "add x0, x0, x2"]);
		expect(last_sign_fixups_lines(scratch)).toEqual(scratch);
	});
});

describe("a product and a constant from the multiplier's register", () => {
	const sum = ["mul x0, x0, x2", "mov x2, #12345", "add x0, x0, x2"];

	test("fuse through a free register", () => {
		expect(arith_fuse_lines(f(sum))).toEqual(f(["mov x9, #12345", "madd x0, x0, x2, x9"]));
	});

	test("skip a register that is read later", () => {
		const out = arith_fuse_lines(f([...sum, "add x0, x0, x9"]));
		expect(out).toContain("madd x0, x0, x2, x10");
	});

	test("stay when the constant is read again", () => {
		const again = f([...sum, "eor x0, x0, x2"]);
		expect(arith_fuse_lines(again)).toEqual(again);
	});
});
