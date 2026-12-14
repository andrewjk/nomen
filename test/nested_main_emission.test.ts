import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { set_prune_functions_enabled } from "../src/build_aarch64/asm_prune_functions.ts";
import { validate_stack_balance } from "../src/build_aarch64/lift_asm.ts";
import { set_prune_c_functions_enabled } from "../src/build_c/prune_c_functions";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_program, parse_raw } from "./parse_with_imports.ts";

const batch = output_batch("nested_main_emission");

// These inspect functions the test programs never call.
beforeAll(() => {
	set_prune_functions_enabled(false);
	set_prune_c_functions_enabled(false);
});
afterAll(() => {
	set_prune_functions_enabled(true);
	set_prune_c_functions_enabled(true);
});

// A `main` declared inside another function body (the parse_with_imports
// harness wrapping a pasted full program — the shape behind the retired
// FOLLOWUP "aarch64: an early bare `return` in `main` emits invalid
// assembly") is an ordinary nested function under its uniquified
// `label_name`. Nesting used to exclude `main`: the nested main emitted
// INLINE in the enclosing body with a SECOND global `_main` label (clang:
// "symbol '_main' is already defined") and its prologue/epilogue rode the
// enclosing function's code stream (the enclosing epilogue sat unreachable
// after the nested `ret`). The C backend had the same trigger and emitted
// TWO `int main()` definitions — clang rejects the redefinition. These
// tests pin: one entry main per TU, the nested main under its label, clean
// stack balance, and the generated code actually compiles — for the entry
// main and its early bare `return` too.

function assemble(arch: string, code: string): void {
	const dir = tmpdir();
	const file = path.join(dir, `nomen_assemble_check_${Date.now()}.s`);
	writeFileSync(file, code);
	execFileSync(
		"clang",
		["-arch", arch, "-x", "assembler", "-c", file, "-o", path.join(dir, "nomen_assemble_check.o")],
		{ stdio: "pipe" },
	);
}

test("a nested pub func main emits under its uniquified label (single _main)", () => {
	const input = `
pub func main = () {
	var e = 1
	if e < 0 { return }
	Console.write("\\{e}\\n")
}
`;
	const parsed = parse_with_imports(input, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", audit: true });
	expect(result.errors ?? []).toEqual([]);
	// Exactly one global `_main` label — the wrapper's.
	const defs = (result.code as string).match(/^_main:/gm) ?? [];
	expect(defs.length).toBe(1);
	expect(result.code as string).toContain("main_main:");
	expect(validate_stack_balance(result.code as string)).toEqual([]);
	assemble("arm64", result.code as string);
});

test("a bare return in main (harness-wrapped) still builds and assembles", () => {
	const input = `
var e = 1
if e < 0 { return }
Console.write("ok\\n")
`;
	const parsed = parse_with_imports(input, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", audit: true });
	expect(result.errors ?? []).toEqual([]);
	expect(validate_stack_balance(result.code as string)).toEqual([]);
	assemble("arm64", result.code as string);
});

test("top-level main keeps its entry epilogue (audit check, x0 = 0)", () => {
	const input = `
import System
pub func main = () {
	var e = 1
	if e < 0 { return }
	Console.write("done\\n")
}
`;
	const parsed = parse_program(input, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", audit: true });
	expect(result.errors ?? []).toEqual([]);
	expect(result.code as string).toContain("bl _nomen_audit_check");
	assemble("arm64", result.code as string);
});

// The full-program-pasted-into-the-harness shape: the C backend used to
// emit `int main()` twice (the nested main at its declaration point plus
// the wrapper's) — clang rejects the redefinition. The nested main is an
// ordinary function (`main_main`) on both backends; the wrapper main is
// the entry, so its (empty) body runs.
batch.test(
	"a nested pub func main compiles and runs on both backends (single entry)",
	`
pub func main = () {
	var e = 1
	if e < 0 { return }
	Console.write("\\{e}\\n")
}
`,
	"nested_main_emission",
	"",
);

describe("nested_function_splice", () => {
	// A function declared inside another function's body emits under its
	// uniquified label (`main_add3`), but the inline candidates are keyed by
	// source name, so the call-site lookup by label never found it and every
	// nested callee kept its `bl`. The lookup now goes by the resolved
	// function's own name and only takes that same function.
	const NESTED = `import System

pub func main = () {
	func add3 = (int a, out int) {
		return a + 3
	}
	var t = 0
	var i = 0
	while i < 5; i += 1 {
		t += add3(i)
	}
	Console.write_line("\\{t}")
}
`;

	test("a nested free function splices on aarch64", () => {
		const parsed = parse_raw(NESTED, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", optimize: true });
		expect(result.errors ?? []).toEqual([]);
		// A real call, not the `.globl main_add3` symbol line.
		expect(result.code).not.toMatch(/^bl main_add3$/m);
	});

	batch.test(
		"a spliced nested free function computes the same result",
		NESTED,
		"nested_function_splice",
		"25\n",
		{ raw: true, js: true },
	);
});
