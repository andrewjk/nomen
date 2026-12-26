import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_copy_fold_enabled } from "../src/build_aarch64/asm_copy_fold";
import { set_push_loops_enabled } from "../src/build_aarch64/asm_push_loops";
import { set_push_pop_forward_enabled } from "../src/build_aarch64/asm_push_pop";
import {
	elide_stack_staging,
	set_staging_elide_enabled,
	staging_elide_enabled,
} from "../src/build_aarch64/asm_staging_elide";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("staging_elide");

/**
 * Stack-staging elision (ASM_PLAN_7 tranche 5). The spectral-norm
 * receipt: around every computed index the emitter staged the value
 * through a stack round-trip (`mov x1, x25` + `str x1, [sp, #-16]!` …
 * `ldr x1, [sp], #16` + read) even though it sat in a register — three
 * instructions of pure staging per index, ×2 paths. Two elision forms:
 * the mov-form (triple delete + consumer rename, verdict-gated on exact
 * liveness of the staging register) and the bare-pair form (a semantic
 * identity around a clean middle, deleted unconditionally).
 */

function elide(lines: string[]): string[] {
	const out = elide_stack_staging(lines.join("\n"));
	expect(validate_asm(out)).toEqual([]);
	return out.split("\n").filter((l) => l.trim() !== "");
}

test("the mov-form receipt elides to a direct register read", () => {
	const out = elide([
		"f:",
		".while_0:",
		"cmp x24, x26",
		"b.ge .end_while_0",
		"mov x1, x25",
		"str x1, [sp, #-16]!",
		"add x0, x13, x24",
		"ldr x1, [sp], #16",
		"add x0, x1, x0",
		"mov x25, x0",
		".while_update_0:",
		"add x24, x24, #1",
		"b .while_0",
		".end_while_0:",
		"ret",
	]);
	const text = out.join("\n");
	expect(text).not.toContain("str x1, [sp, #-16]!");
	expect(text).not.toContain("ldr x1, [sp], #16");
	expect(text).not.toContain("mov x1, x25");
	// The consumer reads the register-resident source directly.
	expect(text).toContain("add x0, x25, x0");
	// The index computation is untouched.
	expect(text).toContain("add x0, x13, x24");
});

test("a bare pair around a clean middle is a pure identity deletion", () => {
	// The value comes from a SLOT load (no staging mov) — the pair still
	// elides; the register keeps its value across the untouched middle.
	const out = elide([
		"f:",
		"add x1, x29, #32",
		"ldr x1, [x29, #32]",
		"str x1, [sp, #-16]!",
		"add x0, x16, x23",
		"ldr x1, [sp], #16",
		"add x0, x1, x0",
		"str x0, [x29, #32]",
		"ret",
	]);
	const text = out.join("\n");
	expect(text).not.toContain("[sp, #-16]!");
	expect(text).not.toContain("[sp], #16");
	expect(text).toContain("ldr x1, [x29, #32]");
	expect(text).toContain("add x0, x1, x0");
});

test("a pair whose middle touches the register stays", () => {
	const asm = [
		"f:",
		"str x1, [sp, #-16]!",
		"mov x1, x5",
		"ldr x1, [sp], #16",
		"add x0, x1, x0",
		"ret",
	].join("\n");
	expect(elide_stack_staging(asm)).toBe(asm);
});

test("a pair whose middle contains a call stays", () => {
	const asm = ["f:", "str x0, [sp, #-16]!", "bl _free", "ldr x0, [sp], #16", "ret"].join("\n");
	expect(elide_stack_staging(asm)).toBe(asm);
});

test("a pair whose middle spans a label stays", () => {
	const asm = [
		"f:",
		"str x1, [sp, #-16]!",
		"cbz x5, skip",
		"ldr x1, [sp], #16",
		"skip:",
		"ret",
	].join("\n");
	expect(elide_stack_staging(asm)).toBe(asm);
});

test("a w-sibling redefinition of the source register refuses the rename", () => {
	// `ldrb w0` rewrites x0's low half after the staging mov — the staged
	// value differs from the live x0 at the consumer, and the naive rename
	// would compare a register with itself (the regex character-class
	// receipt).
	const out = elide([
		"f:",
		"and x0, x25, #0xFF",
		"mov x1, x0",
		"str x1, [sp, #-16]!",
		"ldrb w0, [x29, #208]",
		"mov x2, x0",
		"ldr x1, [sp], #16",
		"cmp x1, x0",
		"b.lt end_0",
		"end_0:",
		"ret",
	]);
	const text = out.join("\n");
	// The pair may still elide (bare identity), but the cmp must NOT
	// become `cmp x0, x0`.
	expect(text).not.toContain("cmp x0, x0");
	expect(text).toContain("cmp x1, x0");
});

test("a staging register still read after the consumer refuses the rename", () => {
	const asm = [
		"f:",
		"mov x1, x25",
		"str x1, [sp, #-16]!",
		"add x0, x13, x24",
		"ldr x1, [sp], #16",
		"add x0, x1, x0",
		"str x1, [x29, #8]",
		"ret",
	].join("\n");
	const out = elide_stack_staging(asm);
	// The pair itself is an identity and may elide, but x1's post-consumer
	// value is observable — the consumer must keep reading x1, never the
	// renamed x25.
	expect(out).toContain("add x0, x1, x0");
	expect(out).not.toContain("add x0, x25, x0");
	expect(out).toContain("str x1, [x29, #8]");
});

test("a redefinition of the source register in the middle refuses the rename", () => {
	const asm = [
		"f:",
		"mov x1, x0",
		"str x1, [sp, #-16]!",
		"mov x0, #1",
		"add x0, x23, x0",
		"ldr x1, [sp], #16",
		"mul x0, x1, x0",
		"ret",
	].join("\n");
	const out = elide_stack_staging(asm);
	// x0 is recomputed between the staging and the consumer — the staged
	// (old) value differs from the live x0, so the consumer must keep
	// reading the staging register.
	expect(out).toContain("mul x0, x1, x0");
	expect(out).not.toContain("mul x0, x0, x0");
});

test("kill-switch restores the text byte-identically", () => {
	const asm = [
		"f:",
		"mov x1, x25",
		"str x1, [sp, #-16]!",
		"add x0, x13, x24",
		"ldr x1, [sp], #16",
		"add x0, x1, x0",
		"ret",
	].join("\n");
	const saved = staging_elide_enabled();
	set_staging_elide_enabled(false);
	try {
		expect(elide_stack_staging(asm)).toBe(asm);
	} finally {
		set_staging_elide_enabled(saved);
	}
});

test("real-build staging pairs elide while prologue spills survive", () => {
	const src = `
import System

func pick = (int base, int other, int n, bool t) {
	var acc = 0
	var i = 0
	while i < n; i += 1 {
		if t {
			acc += base + i
		} else {
			acc += other + i
		}
	}
	Console.write("\\{acc} ")
}

pub func main = (Init init) {
	pick(10, 100, 3, true)
	pick(10, 100, 3, false)
}
`;
	const compile = (): string => {
		const parsed = parse_raw(src, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		return result.code;
	};
	const on = compile();
	// The copy fold, push/pop forwarding and push_loops drop an untouched push/pop pair
	// too: off for the baseline, so the pairs this pass removes are still
	// there to count.
	set_staging_elide_enabled(false);
	set_copy_fold_enabled(false);
	set_push_pop_forward_enabled(false);
	set_push_loops_enabled(false);
	const off = compile();
	set_staging_elide_enabled(true);
	set_copy_fold_enabled(true);
	set_push_pop_forward_enabled(true);
	set_push_loops_enabled(true);
	// Both arm pairs are gone; prologue/callee-saved spills (here and in
	// the library) stay.
	const pushes = (code: string): number => (code.match(/\[sp, #-16\]!/g) ?? []).length;
	expect(pushes(on)).toBeLessThan(pushes(off));
	// Scope to pick's own function: its staged pairs are gone.
	const fn_slice = (code: string): string => {
		const m = /\n(?:pick|_pick):/.exec(code);
		if (!m) return "";
		const end = code.indexOf(".p2align", m.index);
		return code.slice(m.index, end > m.index ? end : undefined);
	};
	expect(fn_slice(on)).not.toContain("str x1, [sp, #-16]!");
	expect(fn_slice(off)).toContain("str x1, [sp, #-16]!");
	expect(on).not.toBe(off);
});

batch.test(
	"behavioral: elided staging in a computed-index loop (both backends)",
	`
import System

func pick = (int base, int other, int n, bool t) {
	var acc = 0
	var i = 0
	while i < n; i += 1 {
		if t {
			acc += base + i
		} else {
			acc += other + i
		}
	}
	Console.write("\\{acc} ")
}

pub func main = (Init init) {
	pick(10, 100, 3, true)
	pick(10, 100, 3, false)
}
`,
	"staging_elide",
	"33 303 ",
	{ raw: true },
);

test("an address push is recomputed at the pop (the Map add receipt)", () => {
	const out = elide([
		"f:",
		"add x0, x19, #40",
		"str x0, [sp, #-16]!",
		"add x0, x19, #40",
		"ldr x0, [x0, #8]",
		"ldr x0, [x0]",
		".Lunreferenced_end:",
		"ldr x2, [x29, #8]",
		"add x2, x0, x2",
		"ldr x0, [sp], #16",
		"ldr x0, [x0, #8]",
		"str x2, [x0]",
		"ret",
	]);
	const text = out.join("\n");
	expect(text).not.toContain("[sp, #-16]!");
	expect(text).not.toContain("[sp], #16");
	expect(text).toContain("add x2, x0, x2\nadd x0, x19, #40\nldr x0, [x0, #8]");
});

test("a register-copy push is recomputed at the pop (the headerless Box receipt)", () => {
	// `node.hash = node.value` through a headerless Box: `__value` is the box
	// itself, so the staged address is a plain copy of the box register.
	const out = elide([
		"f:",
		"mov x0, x19",
		"str x0, [sp, #-16]!",
		"mov x0, x19",
		"ldr x0, [x0, #16]",
		"mov x2, x0",
		"ldr x0, [sp], #16",
		"str x2, [x0, #8]",
		"ret",
	]);
	const text = out.join("\n");
	expect(text).not.toContain("[sp, #-16]!");
	expect(text).not.toContain("[sp], #16");
	expect(text).toContain("mov x2, x0\nmov x0, x19\nstr x2, [x0, #8]");
});

test("a register-copy push stays when its source changes in the middle", () => {
	const out = elide([
		"f:",
		"mov x0, x19",
		"str x0, [sp, #-16]!",
		"ldr x0, [x19]",
		"ldr x19, [x0, #8]",
		"ldr x0, [sp], #16",
		"str x2, [x0, #8]",
		"ret",
	]).join("\n");
	expect(out).toContain("str x0, [sp, #-16]!");
	expect(out).toContain("ldr x0, [sp], #16");
});

test("an address push stays when the base changes or a label is a target", () => {
	const base_changes = elide([
		"f:",
		"add x0, x19, #40",
		"str x0, [sp, #-16]!",
		"ldr x0, [x19]",
		"ldr x19, [x0, #8]",
		"ldr x0, [sp], #16",
		"str x2, [x0]",
		"ret",
	]).join("\n");
	expect(base_changes).toContain("str x0, [sp, #-16]!");
	const joined = elide([
		"f:",
		"cbz x3, .Lmid",
		"add x0, x19, #40",
		"str x0, [sp, #-16]!",
		"mov x0, #1",
		".Lmid:",
		"add x2, x0, #1",
		"ldr x0, [sp], #16",
		"str x2, [x0]",
		"ret",
	]).join("\n");
	expect(joined).toContain("str x0, [sp, #-16]!");
});

test("a staging pair around a whole spliced body elides (the Map get_or receipt)", () => {
	// `sum = sum + m.get_or(k, d)`: the caller's sum is staged around an
	// inlined body with labels, branches and its own push/pop pair. The
	// pair goes, the consumer reads x25, and the mov stays for the body.
	const out = elide([
		"f:",
		"mov x1, x25",
		"str x1, [sp, #-16]!",
		"str x20, [sp, #-16]!",
		"mov x20, x0",
		"ldr x0, [x20, #8]",
		"cbnz x0, .Lskip",
		"mov x0, x1",
		"b .inline_ret_1",
		".Lskip:",
		"add x0, x20, #1",
		".inline_ret_1:",
		"ldr x20, [sp], #16",
		"ldr x1, [sp], #16",
		"add x0, x1, x0",
		"mov x25, x0",
		"ret",
	]);
	const text = out.join("\n");
	expect(text).not.toContain("str x1, [sp, #-16]!");
	expect(text).not.toContain("ldr x1, [sp], #16");
	expect(text).toContain("add x0, x25, x0");
	// The body's read of x1 still sees the staged value.
	expect(text).toContain("mov x1, x25");
	expect(text).toContain("str x20, [sp, #-16]!");
});

test("a spliced body with a jump out, an sp access, or an xV write keeps the pair", () => {
	const body = (middle: string[]): string[] => [
		"f:",
		"mov x1, x25",
		"str x1, [sp, #-16]!",
		...middle,
		"ldr x1, [sp], #16",
		"add x0, x1, x0",
		"mov x25, x0",
		".Lout:",
		"ret",
	];
	for (const middle of [
		["cbz x0, .Lout", "mov x0, #1"],
		["ldr x0, [sp, #16]", "cbz x0, .Lin", ".Lin:"],
		["cbz x0, .Lin", "add x25, x25, #1", ".Lin:"],
	]) {
		const text = elide(body(middle)).join("\n");
		expect(text).toContain("ldr x1, [sp], #16");
	}
});
