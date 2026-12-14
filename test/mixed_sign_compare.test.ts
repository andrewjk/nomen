import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// A signed/unsigned comparison compares the values (SPEC, Mixed-Sign
// Comparisons): every operator, both operand orders, at the edges of both
// ranges, with each side read through a call too.
const PROGRAM = `func b = (bool x, out string) {
	if x {
		return "1"
	}
	return "0"
}
func id = (int x, out int) => x
func idu = (uint64 x, out uint64) => x
func id8 = (int8 x, out int8) => x
func pure = (int s, uint64 u, out string) {
	return "\\{b(s < u)}\\{b(u < s)} \\{b(s <= u)}\\{b(u <= s)} \\{b(s > u)}\\{b(u > s)} \\{b(s >= u)}\\{b(u >= s)} \\{b(s == u)}\\{b(u == s)} \\{b(s != u)}\\{b(u != s)}"
}
func s_call = (int s, uint64 u, out string) {
	return "\\{b(id(s) < u)}\\{b(u < id(s))} \\{b(id(s) <= u)}\\{b(u <= id(s))} \\{b(id(s) > u)}\\{b(u > id(s))} \\{b(id(s) >= u)}\\{b(u >= id(s))} \\{b(id(s) == u)}\\{b(u == id(s))} \\{b(id(s) != u)}\\{b(u != id(s))}"
}
func u_call = (int s, uint64 u, out string) {
	return "\\{b(s < idu(u))}\\{b(idu(u) < s)} \\{b(s <= idu(u))}\\{b(idu(u) <= s)} \\{b(s > idu(u))}\\{b(idu(u) > s)} \\{b(s >= idu(u))}\\{b(idu(u) >= s)} \\{b(s == idu(u))}\\{b(idu(u) == s)} \\{b(s != idu(u))}\\{b(idu(u) != s)}"
}
func narrow = (int8 s, uint32 u, out string) {
	return "\\{b(s < u)}\\{b(u < s)} \\{b(s <= u)}\\{b(u <= s)} \\{b(s > u)}\\{b(u > s)} \\{b(s >= u)}\\{b(u >= s)} \\{b(s == u)}\\{b(u == s)} \\{b(s != u)}\\{b(u != s)}"
}
func narrow_call = (int8 s, uint32 u, out string) {
	return "\\{b(id8(s) < u)}\\{b(u < id8(s))} \\{b(id8(s) <= u)}\\{b(u <= id8(s))} \\{b(id8(s) > u)}\\{b(u > id8(s))} \\{b(id8(s) >= u)}\\{b(u >= id8(s))} \\{b(id8(s) == u)}\\{b(u == id8(s))} \\{b(id8(s) != u)}\\{b(u != id8(s))}"
}
const int[] ss = [-9223372036854775807 - 1, -1, 0, 5, 9223372036854775807]
const uint64[] us = [0, 5, 9223372036854775807, 9223372036854775808, 18446744073709551615]
for f of 0..3 {
	for s of ss {
		for u of us {
			switch {
				case f == 0 -> Console.write_line(pure(s, u))
				case f == 1 -> Console.write_line(s_call(s, u))
				case _ -> Console.write_line(u_call(s, u))
			}
		}
	}
}
const int8[] s8 = [-128, -1, 0, 5, 127]
const uint32[] u32 = [0, 5, 127, 4294967295]
for f of 0..2 {
	for s of s8 {
		for u of u32 {
			if f == 0 {
				Console.write_line(narrow(s, u))
			} else {
				Console.write_line(narrow_call(s, u))
			}
		}
	}
}
`;

const EXPECTED = `10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
01 01 10 10 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
01 01 10 10 00 11
01 01 10 10 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
01 01 10 10 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
01 01 10 10 00 11
01 01 10 10 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
01 01 10 10 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
01 01 10 10 00 11
01 01 10 10 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
01 01 10 10 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
01 01 10 10 00 11
01 01 10 10 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
10 10 01 01 00 11
01 01 10 10 00 11
00 11 00 11 11 00
10 10 01 01 00 11
10 10 01 01 00 11
01 01 10 10 00 11
01 01 10 10 00 11
00 11 00 11 11 00
10 10 01 01 00 11
`;

describe("mixed-sign comparisons", () => {
	test("compare the values on every backend", async () => {
		await build_and_check_output(PROGRAM, "mixed_sign_compare", EXPECTED, false, { js: true });
	});

	test("both sides computed by calls is an error", () => {
		const parsed = parse_with_imports(
			`func id = (int x, out int) => x\nfunc idu = (uint64 x, out uint64) => x\nConsole.write("\\{id(1) < idu(2)}")`,
		);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Comparing a signed int with an unsigned uint64: bind one side to a variable first, or use 'as'",
		]);
	});
});
