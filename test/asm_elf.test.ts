import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { elf_spellings_lines } from "../src/build_aarch64/asm_elf";
import { get_library } from "../src/lib";
import parse from "../src/parse";

function elf(code: string): string[] {
	const out = elf_spellings_lines(code.trim().split("\n"));
	// Without the fixed header and trailer.
	return out.slice(1, out.indexOf(".weak __start_nomen_lit"));
}

describe("ELF spellings", () => {
	test("relocations", () => {
		expect(
			elf(`
adrp x0, _nomen_buf@PAGE
add x0, x0, _nomen_buf@PAGEOFF // keep _this@PAGE
adrp x1, ___stdoutp@GOTPAGE
ldr x1, [x1, ___stdoutp@GOTPAGEOFF]`),
		).toEqual([
			"adrp x0, nomen_buf",
			"add x0, x0, :lo12:nomen_buf // keep _this@PAGE",
			"adrp x1, :got:__stdoutp",
			"ldr x1, [x1, :got_lo12:__stdoutp]",
		]);
	});

	test("sections, visibility and the literal section's bounds", () => {
		expect(
			elf(`
.section __DATA,__data
.private_extern _nomen_free
.weak_definition _nomen_free
.section __DATA_CONST,__nomen_lit
_lit_0: .asciz "a _b@PAGE"
adrp x16, section$start$__DATA_CONST$__nomen_lit@PAGE
add x16, x16, section$end$__DATA_CONST$__nomen_lit@PAGEOFF`),
		).toEqual([
			".data",
			".hidden nomen_free",
			".weak nomen_free",
			'.section nomen_lit,"a",@progbits',
			'lit_0: .asciz "a _b@PAGE"',
			"adrp x16, __start_nomen_lit",
			"add x16, x16, :lo12:__stop_nomen_lit",
		]);
	});

	test("an exported function is one symbol", () => {
		expect(
			elf(`
.globl add
add:
.globl _add
_add = add
bl _add
bl _malloc`),
		).toEqual([".globl add", "add:", "bl add", "bl malloc"]);
	});

	test("a function named like a register keeps its safe label", () => {
		expect(
			elf(`
.globl __nm_b1
__nm_b1:
.globl _b1
_b1 = __nm_b1
bl _b1
bl __nm_b1`),
		).toEqual([
			".globl __nm_b1",
			"__nm_b1:",
			".globl b1",
			"b1 = __nm_b1",
			"bl __nm_b1",
			"bl __nm_b1",
		]);
	});

	test("a local label makes way for a C symbol of the same name", () => {
		expect(
			elf(`
posix_spawn:
bl posix_spawn
bl _posix_spawn`),
		).toEqual(["__nm_posix_spawn:", "bl __nm_posix_spawn", "bl posix_spawn"]);
	});

	test("one of our own data labels keeps its underscore instead", () => {
		expect(
			elf(`
Foo_traits:
ret
_Foo_traits:
.quad Foo_traits
adrp x9, _Foo_traits@PAGE`),
		).toEqual(["Foo_traits:", "ret", "_Foo_traits:", ".quad Foo_traits", "adrp x9, _Foo_traits"]);
	});
});

const has_clang =
	spawnSync(
		"clang",
		["--target=aarch64-linux-gnu", "-c", "-x", "assembler", "-", "-o", os.devNull],
		{
			input: "ret\n",
		},
	).status === 0;

describe("Linux builds assemble", () => {
	const system = get_library(path.resolve("core"));
	for (const program of ["helloworld", "nbody", "lru", "trait_dispatch", "binarytrees-mt"]) {
		test.skipIf(!has_clang)(program, () => {
			const file = path.resolve(`bench/nomen/${program}.nm`);
			const target = { arch: "aarch64", platform: "linux" } as const;
			const parsed = parse(fs.readFileSync(file, "utf8"), system, file, target);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { ...target, optimize: true, local_labels: true });
			const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-elf-"));
			try {
				fs.writeFileSync(path.join(dir, "main.s"), result.code);
				const as = spawnSync(
					"clang",
					["--target=aarch64-linux-gnu", "-c", "main.s", "-o", "main.o"],
					{ cwd: dir, encoding: "utf8" },
				);
				expect(as.stderr).toBe("");
				expect(as.status).toBe(0);
				// Assembling doesn't resolve these: macOS-only libc symbols.
				expect(result.code).not.toMatch(/\bmalloc_type_malloc\b|\b__stdoutp\b/);
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		});
	}
});

test("a panic writes its message with libc's write, not macOS's syscall", () => {
	const source = 'import System\npub func main = () {\n\tpanic("stop")\n}\n';
	const options = { arch: "aarch64", platform: "linux" };
	const parsed = parse(source, get_library("core"), undefined, {
		...options,
		skip_dead_library: true,
	});
	expect(parsed.errors).toEqual([]);
	for (const debug of [false, true]) {
		const { code } = build(parsed.root, { ...options, debug });
		expect(code).toContain("bl write\n");
		expect(code).not.toContain("svc #0x80");
	}
});
