import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { keep_leaf_slots_in_registers } from "../src/build_aarch64/asm_leaf_param_regs";
import collect_var_refs from "../src/build_aarch64/utils/collect_var_refs";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("leaf_param_regs");

// A call-free function's prologue-spilled, never-rewritten frame slot rides
// a spare caller-saved register for the whole body
// (asm_leaf_param_regs.ts). Separately, the loop planner counts method-call
// arguments as reads and treats an inline `string.at` as call-free, so
// byte-scanning loops (json_skip_ws) promote their locals.

function lines(asm: string): string[] {
	return asm.split("\n").filter((l) => l.trim() !== "");
}

function fn(body: string[]): string {
	return [
		"f:",
		"stp x29, x30, [sp, #-16]!",
		"sub sp, sp, #32",
		"mov x29, sp",
		...body,
		"add sp, sp, #32",
		"ldp x29, x30, [sp], #16",
		"ret",
	].join("\n");
}

test("a read-only prologue slot moves to a spare register", () => {
	const out = lines(
		keep_leaf_slots_in_registers(
			fn([
				"str x0, [x29, #0]",
				"str x1, [x29, #8]",
				".L1:",
				"ldr x0, [x29, #0]",
				"ldrb w0, [x0]",
				"cbz x0, .L2",
				"b .L1",
				".L2:",
			]),
		),
	);
	expect(out).toContain("mov x15, x0");
	expect(out).toContain("mov x0, x15");
	expect(out).not.toContain("ldr x0, [x29, #0]");
	// A slot nothing reads is left alone.
	expect(out).toContain("str x1, [x29, #8]");
});

test("a function that calls keeps its slots", () => {
	const asm = fn(["str x0, [x29, #0]", "bl g", "ldr x0, [x29, #0]"]);
	expect(keep_leaf_slots_in_registers(asm)).toBe(asm);
});

test("a slot stored more than once becomes the register too", () => {
	const out = lines(
		keep_leaf_slots_in_registers(
			fn(["str x0, [x29, #0]", ".L1:", "ldr x1, [x29, #0]", "str x1, [x29, #0]"]),
		),
	);
	// Every store writes the spare and every load reads it.
	expect(out).toEqual(lines(fn(["mov x15, x0", ".L1:", "mov x1, x15", "mov x15, x1"])));
});

test("a store after a label becomes the register too", () => {
	const out = lines(
		keep_leaf_slots_in_registers(fn([".L1:", "str x0, [x29, #0]", "ldr x1, [x29, #0]"])),
	);
	expect(out).toEqual(lines(fn([".L1:", "mov x15, x0", "mov x1, x15"])));
});

test("a 32-bit slot becomes a register, unless it is read at another width", () => {
	const slot = (load: string): string[] =>
		lines(
			keep_leaf_slots_in_registers(
				fn(["str w0, [x29, #8]", "mov w0, w1", "cbz x0, .L2", load, ".L2:"]),
			),
		);
	const out = slot("ldr w2, [x29, #8]").join("\n");
	expect(out).toMatch(/mov w(\d+), w0\n[^]*mov w2, w\1\n/);
	expect(out).not.toContain("[x29");
	for (const load of ["ldr x2, [x29, #8]", "ldrsw x2, [x29, #8]", "ldrb w2, [x29, #9]"]) {
		expect(slot(load)).toContain("str w0, [x29, #8]");
	}
});

test("an overlapping pair access keeps the slot", () => {
	const asm = fn([
		"str x0, [x29, #0]",
		"str x1, [x29, #8]",
		"ldp x2, x3, [x29, #4]",
		"ldr x4, [x29, #0]",
	]);
	expect(keep_leaf_slots_in_registers(asm)).toBe(asm);
});

test("an x29 address escape keeps every slot", () => {
	const asm = fn(["str x0, [x29, #0]", "add x1, x29, #0", "ldr x2, [x29, #0]"]);
	expect(keep_leaf_slots_in_registers(asm)).toBe(asm);
});

test("a source register rewritten before its store is copied where the store was", () => {
	// The `mov` sits where the store did, so it captures the same value.
	const out = lines(
		keep_leaf_slots_in_registers(fn(["mov x0, #3", "str x0, [x29, #0]", "ldr x2, [x29, #0]"])),
	);
	expect(out).toEqual(lines(fn(["mov x0, #3", "mov x15, x0", "mov x2, x15"])));
});

test("a register the function already names is not a spare", () => {
	const out = lines(
		keep_leaf_slots_in_registers(fn(["mov x15, #1", "str x0, [x29, #0]", "ldr x2, [x29, #0]"])),
	);
	expect(out).toContain("mov x14, x0");
});

test("method-call arguments count as reads; ref arguments as address-taken", () => {
	// `s.f(i, ref n)`: `i` is a read, `n` hands out its address, and the
	// receiver is address-taken.
	const access = {
		node_type: "access",
		target: { node_type: "value", value: "s" },
		access: {
			node_type: "access_func",
			name: "f",
			params: [
				{ node_type: "value", value: "i" },
				{ node_type: "value", value: "n" },
			],
			ref_param_indices: [1],
		},
	} as any;
	const refs = collect_var_refs(access);
	expect(refs.get("i")).toEqual({ reads: 1, address_taken: false });
	expect(refs.get("n")).toEqual({ reads: 1, address_taken: true });
	expect(refs.get("s")?.address_taken).toBe(true);
});

const SKIP_WS = `
func skip_ws = (string s, ref int pos, int len) {
	while pos < len {
		var int i = pos
		if i < 0 || i >= s.length {
			return
		}
		var int code = s.at(i) as int
		if code == 32 || code == 9 || code == 10 || code == 13 {
			pos = i + 1
		} else {
			return
		}
	}
}
`;

test("a json_skip_ws-shaped leaf keeps its pointers and locals in registers", () => {
	const parsed = parse_with_imports(
		SKIP_WS +
			`
var p = 0
skip_ws("   x", ref p, 4)
Console.write("\\{p}")
`,
		{ arch: "aarch64" },
	);
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	const code = result.code;
	const start = code.search(/\n\w*skip_ws:/);
	const body = code.slice(start, code.indexOf("\nret", start));
	const loop = body.slice(body.indexOf(".while_"), body.indexOf(".end_while_"));
	// The loop reads no frame slot: the string and `ref` pointers live in
	// spare registers, `len` and `i` in promoted ones.
	expect(loop).not.toMatch(/\[x29, #\d+\]/);
});

batch.test(
	"behavioral: leaf slot registers and string scans (both backends)",
	SKIP_WS +
		`
func count_words = (string s, out int) {
	var n = 0
	var p = 0
	while p < s.length {
		skip_ws(s, ref p, s.length)
		if p < 0 || p >= s.length {
			return n
		}
		n += 1
		while p < s.length && (s.at(p) as int) != 32 {
			p += 1
		}
	}
	return n
}

var p = 0
skip_ws(" \\t\\n x", ref p, 6)
Console.write("\\{p} \\{count_words("  the quick  brown fox ")}")
`,
	"leaf_param_regs",
	"4 4",
);
