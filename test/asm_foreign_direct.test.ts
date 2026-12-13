import { afterEach, expect, test } from "vite-plus/test";

import build from "../src/build";
import {
	foreign_direct_calls_lines,
	register_passthrough_foreign,
	reset_passthrough_foreign,
	set_foreign_direct_calls_enabled,
} from "../src/build_aarch64/asm_foreign_direct";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// A call to a pass-through `foreign func` adapter calls the C symbol directly
// (asm_foreign_direct.ts); adapters that move arguments or fix up the result
// keep their callers.

afterEach(() => {
	set_foreign_direct_calls_enabled(true);
	reset_passthrough_foreign();
});

const caller = [
	".p2align 2",
	"f:",
	"stp x29, x30, [sp, #-16]!",
	"mov x29, sp",
	"bl foreign_memcpy",
	"adr x9, foreign_memcpy",
	"bl foreign_memcpy_x",
	"bl foreign_strncmp",
	"ldp x29, x30, [sp], #16",
	"ret",
];

test("foreign direct -- a call to a pass-through adapter calls the symbol", () => {
	register_passthrough_foreign("foreign_memcpy", "_memcpy");
	const out = foreign_direct_calls_lines(caller);
	expect(out).toContain("bl _memcpy");
	expect(out).not.toContain("bl foreign_memcpy");
	// Only the exact label, and only direct calls: an address use keeps the
	// adapter, and other adapters keep their callers.
	expect(out).toContain("adr x9, foreign_memcpy");
	expect(out).toContain("bl foreign_memcpy_x");
	expect(out).toContain("bl foreign_strncmp");
});

test("foreign direct -- nothing registered, conflicting records, or switched off", () => {
	expect(foreign_direct_calls_lines(caller)).toBe(caller);
	register_passthrough_foreign("foreign_memcpy", "_memcpy");
	register_passthrough_foreign("foreign_memcpy", "_memmove");
	expect(foreign_direct_calls_lines(caller)).toBe(caller);
	reset_passthrough_foreign();
	register_passthrough_foreign("foreign_memcpy", "_memcpy");
	set_foreign_direct_calls_enabled(false);
	expect(foreign_direct_calls_lines(caller)).toBe(caller);
});

const PROGRAM = `import System

foreign func strlen = (string s, out int)
foreign func labs = (int n, out int)
foreign func strncmp = (string a, string b, int n, out int)
foreign func getenv = (string name, out string)

// The foreign call is the last thing the function does.
func len_of = (string s, out int) {
	return strlen(s)
}

pub func main = () {
	var total = 0
	var i = 0
	while i < 5; i += 1 {
		total += len_of("abc") + labs(-i) + 12
	}
	const same = strncmp("abcdef", "abcxyz", 3) == 0
	const differ = strncmp("abcdef", "abcxyz", 4) != 0
	const missing = getenv("NOMEN_SURELY_UNSET_VAR")
	Console.write_line("\\{total} \\{same} \\{differ} [\\{missing}]")
}
`;

test("foreign direct -- pass-through adapters are called directly, others are not", () => {
	const parsed = parse_raw(PROGRAM, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	const lines = result.code.split("\n").map((l) => l.trim());
	// strlen and labs take their arguments where the adapter would
	// hand them over and return x0 unchanged.
	for (const sym of ["_strlen", "_labs"]) expect(lines).toContain(`bl ${sym}`);
	for (const label of ["foreign_strlen", "foreign_labs"]) {
		expect(lines).not.toContain(`bl ${label}`);
		expect(lines).not.toContain(`b ${label}`);
	}
	// strncmp moves its arguments (each string is a ptr/len pair) and getenv
	// wraps its result: both keep the adapter.
	expect(lines).toContain("bl foreign_strncmp");
	expect(lines).toContain("bl foreign_getenv");
});

test("foreign direct -- switched off, every call goes through the adapter", () => {
	set_foreign_direct_calls_enabled(false);
	const parsed = parse_raw(PROGRAM, { arch: "aarch64" });
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	const lines = result.code.split("\n").map((l) => l.trim());
	// (len_of's call may become a tail jump to the adapter.)
	expect(lines.some((l) => /^bl? foreign_strlen$/.test(l))).toBe(true);
	expect(lines).toContain("bl foreign_labs");
	// Only the adapter itself calls the symbol.
	expect(lines.filter((l) => l === "bl _labs").length).toBe(1);
});

test("foreign direct -- end to end", async () => {
	await build_and_check_output(PROGRAM, "foreign_direct_calls", "85 true true []\n", true);
});
