import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { coalesce_copies_lines } from "../src/build_aarch64/asm_coalesce";
import { global_copy_prop_lines } from "../src/build_aarch64/asm_global_copy_prop";
import { set_prune_functions_enabled } from "../src/build_aarch64/asm_prune_functions";
import { set_w32_divide_enabled } from "../src/build_aarch64/build_operation_node";
import { set_prune_c_functions_enabled } from "../src/build_c/prune_c_functions";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// Narrowing casts on aarch64. Sub-word integers ride x registers in a
// canonical form — sign-extended when signed (`ldrsw` loads, the `sxtw`
// after int32 arithmetic), zero-extended when unsigned — and the 64-bit
// `sdiv`/`cmp` consumers rely on it. A cast to a signed sub-word target
// used to zero-extend (`and x0, x0, #0xFFFFFFFF`), so
// `(3000000005 as int32) % 7` was 2 on aarch64 and -2 on C.

// These inspect functions the test programs never call.
beforeAll(() => {
	set_prune_functions_enabled(false);
	set_prune_c_functions_enabled(false);
});
afterAll(() => {
	set_prune_functions_enabled(true);
	set_prune_c_functions_enabled(true);
});

function build_aarch64(source: string): string {
	const parsed = parse_with_imports(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	return build(parsed.root, { arch: "aarch64", audit: false }).code;
}

/** The asm lines of one (main-nested) function, from its label to the next `.p2align`. */
function function_body(code: string, name: string): string[] {
	const lines = code.split("\n").map((l) => l.trim());
	// Top-level test programs wrap their functions in `main`.
	const start = lines.findIndex((l) => l === `main_${name}:`);
	expect(start).toBeGreaterThanOrEqual(0);
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((l) => l.startsWith(".p2align"));
	return (end < 0 ? rest : rest.slice(0, end)).filter((l) => l !== "");
}

const CAST_SHAPES = `
func to_i32 = (int x, out int32) {
	return x as int32
}

func to_i16 = (int x, out int16) {
	return x as int16
}

func to_i8 = (int x, out int8) {
	return x as int8
}

func to_u32 = (int x, out uint32) {
	return x as uint32
}

func flip_u32 = (int32 x, out uint32) {
	return x as uint32
}

func flip_i32 = (uint32 x, out int32) {
	return x as int32
}

func mod32 = (int32 a, int32 b, out int32) {
	if b == 0 {
		return 0
	}
	return a % b
}

func div32 = (int32 a, int32 b, out int32) {
	if b == 0 {
		return 0
	}
	return a / b
}

func udiv32 = (uint32 a, uint32 b, out uint32) {
	if b == 0 {
		return 0
	}
	return a / b
}

Console.write("\\{to_i32(1)}\\{to_i16(1)}\\{to_i8(1)}\\{to_u32(1)}\\{flip_u32(1)}\\{flip_i32(1)}")
Console.write("\\{mod32(1, 1)}\\{div32(1, 1)}\\{udiv32(1, 1)}")
`;

describe("narrowing cast codegen", () => {
	test("signed targets sign-extend, unsigned targets zero-extend", () => {
		const code = build_aarch64(CAST_SHAPES);
		expect(function_body(code, "to_i32")).toContain("sxtw x0, w0");
		expect(function_body(code, "to_i16")).toContain("sxth x0, w0");
		expect(function_body(code, "to_i8")).toContain("sxtb x0, w0");
		expect(function_body(code, "to_u32")).toContain("and x0, x0, #0xFFFFFFFF");
		expect(function_body(code, "to_i32")).not.toContain("and x0, x0, #0xFFFFFFFF");
		// Same-width signedness flips re-canonicalize too.
		expect(function_body(code, "flip_u32")).toContain("and x0, x0, #0xFFFFFFFF");
		expect(function_body(code, "flip_i32")).toContain("sxtw x0, w0");
	});

	test("int32/uint32 division uses the 32-bit form; the kill switch restores the 64-bit one", () => {
		const code = build_aarch64(CAST_SHAPES);
		const mod = function_body(code, "mod32").join("\n");
		expect(mod).toMatch(/sdiv w3, w\d+, w\d+\nmsub w0, w3, w\d+, w\d+\nsxtw x0, w0/);
		expect(function_body(code, "div32").join("\n")).toMatch(/sdiv w\d+, w\d+, w\d+\nsxtw x/);
		// A w write already zero-extends: no canonicalizing extend for uint32.
		const udiv = function_body(code, "udiv32").join("\n");
		expect(udiv).toMatch(/udiv w\d+, w\d+, w\d+/);
		expect(udiv).not.toMatch(/udiv w\d+, w\d+, w\d+\n(sxtw|and)/);
		set_w32_divide_enabled(false);
		try {
			const off = build_aarch64(CAST_SHAPES);
			expect(function_body(off, "mod32").join("\n")).toMatch(/sdiv x3, x\d+, x\d+/);
			expect(function_body(off, "div32").join("\n")).toMatch(/sdiv x\d+, x\d+, x\d+/);
			expect(off).not.toMatch(/[su]div w/);
		} finally {
			set_w32_divide_enabled(true);
		}
	});
});

describe("copy passes and w-register reads", () => {
	test("coalescer keeps a copy whose destination is still read as a w register", () => {
		// `add` reads x1 (substituted, which flags the mov) and `str w1`
		// reads the w view below it: the mov must survive or the w read is
		// substituted with the source's w view — never left dangling.
		const out = coalesce_copies_lines([
			"mov x1, x0",
			"add x2, x1, #1",
			"str w1, [x29, #16]",
			"str x2, [x29, #24]",
			"mov x0, #0",
			"mov x1, #0",
			"ret",
		]).filter((l) => l.trim() !== "");
		const w_store = out.find((l) => l.startsWith("str w"));
		expect(w_store === "str w0, [x29, #16]" || out.includes("mov x1, x0")).toBe(true);
	});

	test("coalescer substitutes a w read of an x copy with the source's w view", () => {
		const out = coalesce_copies_lines([
			"mov x1, x0",
			"sdiv w3, w1, w2",
			"msub w0, w3, w2, w1",
			"mov x1, #0",
			"ret",
		]).filter((l) => l.trim() !== "");
		expect(out).toContain("sdiv w3, w0, w2");
		expect(out).toContain("msub w0, w3, w2, w0");
		expect(out).not.toContain("mov x1, x0");
	});

	test("an x write ends a w view's liveness: the dead copy still goes", () => {
		// `strb w2` reads the value `mov x2, #1` wrote, not the copy's —
		// straight-line, and through a branch target's exposed reads.
		const straight = coalesce_copies_lines([
			"mov x2, x0",
			"add x3, x2, #1",
			"mov x2, #1",
			"strb w2, [x19, #48]",
			"mov x0, x3",
			"mov x1, #0",
			"ret",
		]).map((l) => l.trim());
		expect(straight).not.toContain("mov x2, x0");
		expect(straight).toContain("add x3, x0, #1");
		const joined = coalesce_copies_lines([
			"mov x2, x0",
			"add x20, x2, #1",
			"cbz x20, L.skip",
			"str x20, [x19, #8]",
			"L.skip:",
			"mov x2, #1",
			"strb w2, [x19, #48]",
			"bl f",
			"ldr w2, [x19, #16]",
			"str w2, [x19, #24]",
			"mov x0, x20",
			"mov x1, #0",
			"ret",
		]).map((l) => l.trim());
		expect(joined).not.toContain("mov x2, x0");
	});

	test("coalescer never serves an x read from a w copy", () => {
		const out = coalesce_copies_lines(["mov w1, w0", "add x2, x1, #1", "ret"]).filter(
			(l) => l.trim() !== "",
		);
		expect(out).toContain("add x2, x1, #1");
	});

	test("global copy prop substitutes a w read through a loop", () => {
		const out = global_copy_prop_lines([
			".p2align 2",
			"f:",
			"mov x12, x5",
			"mov x3, #0",
			"L.loop:",
			"ldr w0, [x29, #16]",
			"sdiv w4, w0, w12",
			"add x3, x3, x4",
			"cmp x3, #100",
			"b.lt L.loop",
			"mov x0, x3",
			"ret",
		]).map((l) => l.trim());
		expect(out).toContain("sdiv w4, w0, w5");
	});
});

describe("narrowing cast behaviour (both backends)", () => {
	test("casts, division, modulo and comparison of narrowed values", async () => {
		const input = `
import System

struct Box {
	var int32 a
	var int16 b
	var uint32 c
	var int8 d
}

func to_i32 = (int x, out int32) {
	return x as int32
}

func flip_u32 = (int32 x, out uint32) {
	return x as uint32
}

func flip_i32 = (uint32 x, out int32) {
	return x as int32
}

func mod32 = (int32 a, int32 b, out int32) {
	if b == 0 {
		return 0
	}
	return a % b
}

func div32 = (int32 a, int32 b, out int32) {
	if b == 0 {
		return 0
	}
	return a / b
}

func umod32 = (uint32 a, uint32 b, out uint32) {
	if b == 0 {
		return 0
	}
	return a % b
}

func udiv32 = (uint32 a, uint32 b, out uint32) {
	if b == 0 {
		return 0
	}
	return a / b
}

func mixed = (int32 a, int16 b, out int32) {
	if b == 0 {
		return 0
	}
	return a / b
}

pub func main = () {
	const j = parse_int("3000000005")
	const k = parse_int("40000")
	const m = parse_int("200")
	const n = parse_int("-1")
	const u = parse_int("4294967295")
	const f = parse_int("300") as float + 0.7

	// int32: the low word 0xB2D05E05 is negative
	Console.write_line("\\{(j as int32) % 7} \\{(j as int32) / 7} \\{(j as int32) < 0}")
	Console.write_line("\\{(j as int32) == -1294967291} \\{to_i32(j) / 7} \\{to_i32(j) as int}")
	// int16 / int8
	Console.write_line("\\{(k as int16) / 3} \\{(k as int16) % 3} \\{(k as int16) < 0}")
	Console.write_line("\\{(m as int8) / 3} \\{(m as int8) % 3} \\{(m as int8) as int}")
	// unsigned targets stay zero-extended
	Console.write_line("\\{(m as uint8) / 3} \\{(k as uint16) / 3} \\{(j as uint32) / 7}")
	// same-width signedness flips
	const n32 = n as int32
	const u32 = u as uint32
	Console.write_line("\\{flip_u32(n32)} \\{(n32 as uint32) / 2} \\{(n32 as uint32) > 5}")
	Console.write_line("\\{flip_i32(u32)} \\{(u32 as int32) / 2} \\{(u32 as int32) < 0}")
	// widening a negative signed value into a wider unsigned sub-word type
	Console.write_line("\\{(n as int8) as uint16} \\{((n as int8) as uint32) / 2}")
	Console.write_line("\\{((n as int16) as uint8) / 2} \\{((255 + n + 1) as uint8) as int8}")
	// float to sub-word ints narrow like an int cast
	Console.write_line("\\{f as uint8} \\{(f - 100.7) as int8} \\{((f - 400.0) as int16) / 7}")
	Console.write_line("\\{((f - 1.0e10) as int32) % 1000}")
	// struct fields
	var bx = Box(0, 0, 0, 0)
	bx.a = j as int32
	bx.b = k as int16
	bx.c = n32 as uint32
	bx.d = m as int8
	Console.write_line("\\{bx.a / 7} \\{bx.b / 3} \\{bx.c / 2} \\{bx.d / 3}")
	Console.write_line("\\{bx.a < 0} \\{bx.b < 0} \\{bx.c > 5} \\{bx.d < 0}")
	// 32-bit division edge cases
	const a7 = to_i32(parse_int("-7"))
	const b2 = to_i32(parse_int("2"))
	Console.write_line("\\{div32(a7, b2)} \\{mod32(a7, b2)} \\{div32(7, -2)} \\{mod32(7, -2)}")
	Console.write_line("\\{div32(a7, -1)} \\{mod32(2147483647, -2)} \\{mixed(a7, -2 as int16)}")
	const big = parse_int("4000000000") as uint32
	const mid = parse_int("3000000000") as uint32
	Console.write_line("\\{udiv32(big, mid)} \\{umod32(big, mid)} \\{udiv32(u32, 2)}")
	// a loop over narrowed values (register-resident operands)
	var total = 0
	var neg = 0
	var int32 acc = 0
	for i of 0..1000 {
		const v = (i * 3000000 + j) as int32
		total += v % 7
		acc += v / 1000
		if v < 0 {
			neg += 1
		}
	}
	Console.write_line("\\{total} \\{neg} \\{acc}")
	var ut = 0
	for i of 0..1000 {
		ut += (((i * 3000000 + j) as uint32) % 7) as int
	}
	Console.write_line("\\{ut}")
}
`;
		await build_and_check_output(
			input,
			"narrow_cast_semantics",
			[
				"-2 -184995327 true",
				"true -184995327 -1294967291",
				"-8512 0 true",
				"-18 -2 -56",
				"66 13333 428571429",
				"4294967295 2147483647 true",
				"-1 0 true",
				"65535 2147483647",
				"127 -1",
				"255 127 -14",
				"-648",
				"-184995327 -8512 2147483647 -18",
				"true true true true",
				"-3 -1 -3 1",
				"7 1 3",
				"1 1000000000 2147483647",
				"411 432 203532432",
				"3000",
			].join("\n"),
			true,
		);
	});
});
