import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import {
	const_remat_enabled,
	rematerialize_constants,
	set_const_remat_enabled,
} from "../src/build_aarch64/asm_remat";
import { fmov_immediate } from "../src/build_aarch64/double_text";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

describe("const_below_use", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	function check_program(source: string) {
		const parsed = parse(source, system, undefined, { allow_internal: true });
		return { errors: parsed.errors, warnings: parsed.warnings ?? [] };
	}

	describe("module-level const declared below first use", () => {
		test("check: function using a const declared later in the file", () => {
			const result = check_program(`
import System

pub func main = () {
	Console.write_line(LATE)
}

pub const LATE = "hello"
`);
			expect(result.errors).toEqual([]);
		});

		test("check: method using a const declared later in the file", () => {
			const result = check_program(`
import System

struct Greeter {
	pub func greet = (self, out string) {
		return GREETING
	}
}

pub const GREETING = "hello"

pub func main = () {
	var Greeter g = Greeter()
	Console.write_line(g.greet())
}
`);
			expect(result.errors).toEqual([]);
		});

		test("check: composed-string const declared later in the file", () => {
			const result = check_program(`
import System

pub func main = () {
	Console.write_line(LATE_COMPOSED)
}

pub const LATE_A = "hel"
pub const LATE_COMPOSED = LATE_A + "lo"
`);
			expect(result.errors).toEqual([]);
		});

		test("run: composed-string const used before declaration (both backends)", async () => {
			// Note: int const op-chains (`pub const N = 3 + 4`) at module level are
			// a pre-existing separate gap on aarch64 — the emitter reserves the
			// global's storage but cannot lower a non-literal initializer into the
			// data section (see FOLLOWUP.md). The recorded bug here is the CHECK
			// failure for string consts, which build and run correctly in both
			// declaration orders.
			const source = `
import System

pub func main = () {
	Console.write_line(LATE_COMPOSED)
	Console.write_line(FEET)
}

pub const LATE_A = "hel"
pub const LATE_COMPOSED = LATE_A + "lo"
pub const FEET = "two"
`;
			for (const arch of ["c", "aarch64"] as const) {
				const parsed = parse(source, system, undefined, { allow_internal: true, arch });
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch, audit: false });
				await check_output(`const_below_use_${arch}`, result, "hello\ntwo\n", {
					arch,
					audit: false,
				});
			}
		});
	});
});

describe("const_field_mutator", () => {
	// A `ref self` method called on a `const` variable is "Update to const",
	// whether the receiver is the variable itself (`q.bump()`) or a field path
	// the variable owns (`q.m.set(...)`). A `Box` owns its pointee, so a const
	// box is const all the way down, exactly as field assignment through it is.

	function errors(body: string): string[] {
		const parsed = parse_raw(`import System

mv struct Counter {
	var int count = 0
	mv Map<string, int> m
	pub func bump = (ref self) {
		self.count += 1
	}
}

mv struct W {
	mv Counter c
	mv Box<Counter> b
}

pub func main = () {
${body}
}
`);
		return parsed.errors.map((e) => e.message);
	}

	const counter = "Counter(mv Map<string, int>())";

	describe("mutating calls on a const", () => {
		test("a direct call is rejected", () => {
			expect(
				errors(`	const q = ${counter}\n	q.bump()\n	Console.write_line("\\{q.count}")`),
			).toEqual(["Update to const: q"]);
		});

		test("a call through a field is rejected", () => {
			expect(
				errors(`	const q = ${counter}\n	q.m.set("a", 1)\n	Console.write_line("\\{q.count}")`),
			).toEqual(["Update to const: q"]);
		});

		test("a call through nested value fields is rejected", () => {
			expect(
				errors(
					`	const w = W(${counter}, Box<Counter>(${counter}))\n	w.c.m.set("a", 1)\n	Console.write_line("\\{w.c.count}")`,
				),
			).toEqual(["Update to const: w"]);
		});

		test("a call through a Box is rejected, like assignment through it", () => {
			expect(
				errors(
					`	const b = Box<Counter>(${counter})\n	b.bump()\n	b.m.set("a", 1)\n	b.count = 3\n	Console.write_line("\\{b.count}")`,
				),
			).toEqual(["Update to const: b", "Update to const: b", "Assignment to const: b"]);
		});

		test("a call through a Box field is rejected", () => {
			expect(
				errors(
					`	const w = W(${counter}, Box<Counter>(${counter}))\n	w.b.bump()\n	Console.write_line("\\{w.b.count}")`,
				),
			).toEqual(["Update to const: w"]);
		});

		test("a var Box may be mutated", () => {
			expect(
				errors(
					`	var b = Box<Counter>(${counter})\n	b.bump()\n	b.m.set("a", 1)\n	b.count = 3\n	Console.write_line("\\{b.count}")`,
				),
			).toEqual([]);
		});

		test("a var may be mutated through a field", () => {
			expect(
				errors(`	var q = ${counter}\n	q.m.set("a", 1)\n	Console.write_line("\\{q.count}")`),
			).toEqual([]);
		});
	});
});

describe("const_remat", () => {
	const batch = output_batch("const_remat");

	/**
	 * Constant rematerialization (ASM_PLAN_7 tranche 4). The spectral-norm
	 * receipt: `adr x3, _float_op_4; ldr d18, [x3]` EVERY iteration for the
	 * literal `1.0` where clang materializes `fmov d0, #1.0` once. Three
	 * rewrites — float pair collapse (liveness-gated), in-cycle fmov hoist
	 * to the preheader under a fresh d-register, and movz-range int
	 * literal-pool loads — plus the guard rails discovered landing them:
	 * only the compiler's `_float_(op|const|lit)_N` pools qualify (a
	 * top-level `var float f` also emits a `.double` line named after the
	 * variable — collapsing its loads would freeze the variable).
	 */

	function remat(lines: string[]): string[] {
		const out = rematerialize_constants(lines.join("\n"));
		expect(validate_asm(out)).toEqual([]);
		return out.split("\n").filter((l) => l.trim() !== "");
	}

	const SPECTRAL_LOOP = [
		"f:",
		"mov x12, #1",
		"mov x24, #0",
		"mov x25, #0",
		"_float_op_4: .double 1.0",
		".while_0:",
		"cmp x24, x26",
		"b.ge .end_while_0",
		"adr x3, _float_op_4",
		"ldr d18, [x3]",
		"fmov d0, x25",
		"scvtf d0, d0",
		"fdiv d17, d18, d0",
		"ldr d0, [x9, x24, lsl #3]",
		"fmul d16, d17, d0",
		"fadd d8, d8, d16",
		".while_update_0:",
		"add x24, x24, #1",
		"b .while_0",
		".end_while_0:",
		"mov x0, x25",
		"ret",
	];

	test("the pool pair collapses and hoists once before the header", () => {
		const out = remat(SPECTRAL_LOOP);
		const text = out.join("\n");
		// The once-only materialization sits before the header label.
		const hoist_at = text.indexOf("fmov d19, #1.0");
		const header_at = text.indexOf(".while_0:");
		expect(hoist_at).toBeGreaterThan(-1);
		expect(hoist_at).toBeLessThan(header_at);
		// No pool address/load survives in the loop; the consumers read the
		// hoisted register.
		expect(text).not.toContain("adr x3");
		expect(text).not.toContain("ldr d18");
		expect(text).toContain("fdiv d17, d19, d0");
		// The .double data line itself stays (the label is still defined).
		expect(text).toContain("_float_op_4: .double 1.0");
	});

	test("the consume-and-redefine shape renames only the read operand", () => {
		// `fdiv d17, d17, d0` reads the constant into its own destination —
		// the dest position must keep d17 while the source becomes d19.
		const out = remat(SPECTRAL_LOOP);
		const fdiv = out.find((l) => l.startsWith("fdiv d17"));
		expect(fdiv).toBe("fdiv d17, d19, d0");
	});

	test("a label the loop jumps to ends the constant's reach", () => {
		// Past `.skip_0`, d18 may hold what an earlier pass left there.
		const lines = SPECTRAL_LOOP.flatMap((l) =>
			l === "adr x3, _float_op_4"
				? ["tbz x24, #0, .skip_0", l]
				: l === "fmov d0, x25"
					? [".skip_0:", l]
					: l === "fadd d8, d8, d16"
						? [l, "fadd d18, d8, d8"]
						: [l],
		);
		expect(remat(lines)).toContain("fdiv d17, d18, d0");
	});

	test("kill-switch restores the text byte-identically", () => {
		const asm = SPECTRAL_LOOP.join("\n");
		const saved = const_remat_enabled();
		set_const_remat_enabled(false);
		try {
			expect(rematerialize_constants(asm)).toBe(asm);
		} finally {
			set_const_remat_enabled(saved);
		}
	});

	test("a non-encodable literal keeps its pool load", () => {
		const asm = [
			"f:",
			"_float_op_0: .double 3.14",
			"adr x3, _float_op_0",
			"ldr d17, [x3]",
			"fdiv d17, d17, d0",
			"ret",
		].join("\n");
		expect(rematerialize_constants(asm)).toBe(asm);
	});

	test("a variable-named .double label is never treated as a constant", () => {
		// A top-level `var float f` emits `f: .double …`; its adr+ldr pair is
		// a MUTABLE load — collapsing it would freeze the variable.
		const asm = ["f:", "f: .double 1.0", "adr x0, f", "ldr d0, [x0]", "fmov d8, d0", "ret"].join(
			"\n",
		);
		expect(rematerialize_constants(asm)).toBe(asm);
	});

	test("a staging register still read after the pair refuses the collapse", () => {
		const asm = [
			"f:",
			"_float_op_0: .double 1.0",
			"adr x3, _float_op_0",
			"ldr d17, [x3]",
			"str x3, [x29, #16]",
			"ret",
		].join("\n");
		const out = rematerialize_constants(asm);
		// The address escapes into the store — the adr must stay.
		expect(out).toContain("adr x3, _float_op_0");
	});

	test("the FP immediate set gates exactly", () => {
		expect(fmov_immediate("1.0")).not.toBeNull();
		expect(fmov_immediate("0.0")).not.toBeNull();
		expect(fmov_immediate("-0.5")).not.toBeNull();
		expect(fmov_immediate("10.0")).not.toBeNull();
		expect(fmov_immediate("1.0625")).not.toBeNull();
		expect(fmov_immediate("256.0")).toBeNull();
		expect(fmov_immediate("3.14")).toBeNull();
		expect(fmov_immediate("-0.0")).toBeNull();
		expect(fmov_immediate("NaN")).toBeNull();
	});

	test("an in-cycle fmov whose consumer is split by a label refuses the hoist", () => {
		const asm = [
			"f:",
			".while_0:",
			"cmp x24, x26",
			"b.ge .end_while_0",
			"fmov d18, #1.0",
			"cbz x5, else_0",
			"fmul d16, d18, d0",
			"b end_0",
			"else_0:",
			"fmul d16, d18, d1",
			"end_0:",
			".while_update_0:",
			"add x24, x24, #1",
			"b .while_0",
			".end_while_0:",
			"ret",
		].join("\n");
		const out = rematerialize_constants(asm);
		// A path reaching each consumer may have skipped the fmov, and there
		// d18 held something else — no safe hoist.
		expect(out).toContain("fmov d18, #1.0");
		expect(out).not.toContain("fmul d16, d19");
	});

	test("movz-range literal-pool loads become mov immediates", () => {
		const out = remat([
			"f:",
			"ldr x0, =5",
			"ldr x19, =-7",
			"ldr x20, =100000",
			"add x0, x0, #1",
			"ret",
		]);
		expect(out).toContain("mov x0, #5");
		expect(out).toContain("mov x19, #-7");
		// Out of movz/movn range: the literal pool stays.
		expect(out).toContain("ldr x20, =100000");
	});

	batch.test(
		"behavioral: rematerialized float loop constants (both backends)",
		`
import System

func half_sum = (float x, int n, out float) {
	var float acc = 0.0
	var int i = 0
	while i < n; i += 1 {
		acc = acc + 0.5 * x
	}
	return acc
}

pub func main = (Init init) {
	Console.write("\\{half_sum(2.0, 4)}\\n")
}
`,
		"const_remat",
		"4.0\n",
		{ raw: true },
	);
});

describe("const_scalar_init", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	// A module-level primitive `const` with a COMPILE-TIME-CONSTANT initializer
	// (an op chain, a reference to another const) used to reserve zeroed
	// storage on aarch64 and emit the store as dead code between functions —
	// every read observed 0 (FOLLOWUP.md). The aarch64 declaration emitter now
	// folds such initializers straight into the data directive. The C backend
	// was already correct (it emits the expression and clang folds it).

	function build_const(source: string, arch: "c" | "aarch64", audit = false) {
		const parsed = parse(source, system, undefined, { allow_internal: true, arch });
		expect(parsed.errors).toEqual([]);
		return build(parsed.root, { arch, audit });
	}

	describe("module-level primitive const initializers", () => {
		test("aarch64 folds literal op chains into the data directive", () => {
			const result = build_const(
				`
import System

pub const LEVELS = 3 + 4
pub const MASK = (1 << 20) - 1
pub const NEG = 0 - 9
`,
				"aarch64",
			);
			const code = result.code;
			expect(code).toContain("LEVELS: .quad 7");
			expect(code).toContain("MASK: .quad 1048575");
			expect(code).toContain("NEG: .quad -9");
			expect(code).not.toContain("LEVELS: .space");
		});

		test("aarch64 folds references to other consts (any declaration order)", () => {
			const result = build_const(
				`
import System

pub const B = A + 1
pub const A = 40
`,
				"aarch64",
			);
			expect(result.code).toContain("B: .quad 41");
			expect(result.code).toContain("A: .quad 40");
		});

		test("both backends run the folded values (either order)", async () => {
			for (const decls of [
				`pub const LEVELS = 3 + 4\npub const MASK = (1 << 20) - 1`,
				`pub func main = () {\n\tConsole.write_line(LEVELS.to_string())\n\tConsole.write_line(MASK.to_string())\n}\n\npub const LEVELS = 3 + 4\npub const MASK = (1 << 20) - 1`,
			]) {
				const source = decls.startsWith("pub func")
					? `import System\n\n${decls}\n`
					: `import System\n\n${decls}\n\npub func main = () {\n\tConsole.write_line(LEVELS.to_string())\n\tConsole.write_line(MASK.to_string())\n}\n`;
				const name = decls.startsWith("pub func") ? "below_use" : "above_use";
				for (const arch of ["c", "aarch64"] as const) {
					const result = build_const(source, arch);
					await check_output(`const_scalar_init_${name}_${arch}`, result, "7\n1048575\n", {
						arch,
						audit: false,
					});
				}
			}
		});

		test("a runtime-only initializer is left alone (no bogus fold)", () => {
			// `f()` is not a constant expression; the emitter must not invent a
			// value for it. (Genuinely runtime module initializers are unsupported
			// on both backends — this only guards against a wrong fold.)
			const result = build_const(
				`
import System

func f = (out int) { return 5 }

pub const N = f()

pub func main = () {
	Console.write_line(N.to_string())
}
`,
				"aarch64",
			);
			expect(result.code).not.toContain("N: .quad 5");
		});
	});
});

describe("const_string_fold", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	function build_code(input: string, arch: "c" | "aarch64") {
		const parsed = parse(input, system, undefined, { allow_internal: true, arch });
		expect(parsed.errors).toEqual([]);
		return build(parsed.root, { arch, audit: false });
	}

	function main_body(code: string, arch: "c" | "aarch64"): string {
		if (arch === "c") {
			const start = code.indexOf("int main(");
			expect(start).toBeGreaterThanOrEqual(0);
			return code.slice(start);
		}
		const start = code.indexOf("_main:");
		expect(start).toBeGreaterThanOrEqual(0);
		const end = code.indexOf("\n.p2align", start);
		return code.slice(start, end === -1 ? undefined : end);
	}

	describe("composed const strings fold to one literal", () => {
		test("aarch64 use site emits no string_add chain", () => {
			const result = build_code(
				`
import System

pub const A = "abc"
pub const B = A + "def"
pub const C = B + "ghi"

func use = (string s, out int) {
	return s.length
}

pub func main = () {
	Console.write_line(use(C).to_string())
}
`,
				"aarch64",
			);
			// The library's own internals may call string_add; only main's body
			// must be chain-free — the whole point of the fold.
			expect(main_body(result.code, "aarch64")).not.toContain("string_add");
		});

		test("C use site splices the merged literal", () => {
			const result = build_code(
				`
import System

pub const GREETING = "hel" + "lo"

pub func main = () {
	Console.write_line(GREETING)
}
`,
				"c",
			);
			const body = main_body(result.code, "c");
			expect(body).toContain("hello");
			expect(body).not.toContain("string_add");
		});

		test("folded const equals the composed value on both backends", async () => {
			for (const arch of ["c", "aarch64"] as const) {
				const parsed = parse(
					`
import System

pub const PART_A = "x:"
pub const PART_B = PART_A + "y"

pub func main = () {
	Console.write_line(PART_B + "z")
}
`,
					system,
					undefined,
					{ allow_internal: true, arch },
				);
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch, audit: false });
				await check_output(`const_string_fold_${arch}`, result, "x:yz\n", {
					arch,
					audit: false,
				});
			}
		});

		test("hex escape at a part boundary keeps its 2-digit cap", async () => {
			// "\\x41" is byte 0x41 ('A'); a following '4' is ordinary text. The
			// merged token "\"\\x414\"" must decode A then 4 — the escape cap and
			// the emitters' octal re-encoding keep the boundary intact.
			for (const arch of ["c", "aarch64"] as const) {
				const parsed = parse(
					`
import System

pub const HEX = "\\x41"
pub const JOINED = HEX + "4"

pub func main = () {
	Console.write_line(JOINED + "\\{JOINED.length}")
}
`,
					system,
					undefined,
					{ allow_internal: true, arch },
				);
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch, audit: false });
				await check_output(`const_string_fold_escape_${arch}`, result, "A42\n", {
					arch,
					audit: false,
				});
			}
		});

		test("a chain with a runtime operand still builds unfolded", async () => {
			for (const arch of ["c", "aarch64"] as const) {
				const parsed = parse(
					`
import System

pub const LIT = "n="

pub func main = () {
	var string suffix = "7"
	Console.write_line(LIT + suffix)
}
`,
					system,
					undefined,
					{ allow_internal: true, arch },
				);
				expect(parsed.errors).toEqual([]);
				const result = build(parsed.root, { arch, audit: false });
				await check_output(`const_string_fold_runtime_${arch}`, result, "n=7\n", {
					arch,
					audit: false,
				});
			}
		});
	});
});
