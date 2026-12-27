import { exec } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { rename_macho_local_functions_lines } from "../src/build_aarch64/asm_macho_labels";
import { postprocess_macos_for_user } from "../src/build_common/postprocess_macos";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";
import { postprocess_macos } from "./postprocess";

const execPromise = util.promisify(exec);

// Mach-O treats symbols starting with `L` as assembler-local: `struct LRU`'s
// methods (`LRU_put:`) had no symbol (profilers showed bare addresses, lldb
// couldn't break on them) and a free `func Lsum` failed to assemble
// (`.globl Lsum`: "non-local symbol required"). On macOS those labels are
// now `_`-prefixed (asm_macho_labels.ts).
const SRC = `
import System

trait Lookup {
	func get = (self, int key, out int)
}

struct LRU : Lookup {
	var newest = -1
	var oldest = -1
	var hits = 0
	var misses = 0

	func put = (ref self, int key) {
		if key == self.newest {
			self.hits += 1
			return
		}
		if key == self.oldest {
			self.hits += 1
		} else {
			self.misses += 1
		}
		self.oldest = self.newest
		self.newest = key
	}

	func get = (self, int key, out int) {
		if key == self.newest || key == self.oldest {
			return 1
		}
		return 0
	}
}

struct Lbox<T> {
	var T value

	func get = (self, out T) {
		return self.value
	}
}

func Lsum = (int a, int b, out int) {
	return a + b
}

func apply = (func (int, int, out int) f, int a, int b, out int) {
	return f(a, b)
}

func probe = (Lookup l, int key, out int) {
	return l.get(key)
}

pub func main = () {
	var cache = LRU()
	cache.put(1)
	cache.put(2)
	cache.put(1)
	cache.put(3)
	cache.put(3)
	const b = Lbox<int>(7)
	Console.write("LRU_put \\{cache.hits} \\{cache.misses} \\{probe(cache, 1)} \\{probe(cache, 2)}\\n")
	Console.write("\\{Lsum(4, 5)} \\{apply(Lsum, 2, 3)} \\{b.get()}\\n")
}
`;

describe("L-prefixed function labels", () => {
	test("run on both backends", async () => {
		await build_and_check_output(SRC, "l_prefixed_symbols", "LRU_put 2 3 1 0\n9 5 7\n", true);
	});

	test.runIf(process.platform === "darwin")("get symbols in the Mach-O object", async () => {
		const parsed = parse_raw(SRC, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64", platform: "macos" });
		expect(result.errors ?? []).toEqual([]);
		const code = result.code;
		// Definitions and every kind of reference follow the rename: direct
		// calls, the vtable entry, the closure thunk's branch.
		expect(code).toMatch(/^_LRU_put:$/m);
		expect(code).toMatch(/^bl _LRU_put$/m);
		expect(code).toMatch(/^\.quad _LRU_get$/m);
		expect(code).toMatch(/^_Lbox_int_get:$/m);
		expect(code).toMatch(/^\.globl _Lsum$/m);
		expect(code).toMatch(/^_Lsum:$/m);
		expect(code).toMatch(/^b _Lsum$/m);
		expect(code).not.toMatch(/^L(RU|box|sum)\w*:$/m);
		expect(code).not.toMatch(/^_Lsum = /m);
		// String data keeps its bytes.
		expect(code).toMatch(/\.asciz "LRU_put /);

		const folder = path.resolve(".", "test", "out", "aarch64", "l_prefixed_symbols_nm");
		fs.mkdirSync(folder, { recursive: true });
		const asm = path.join(folder, "main.s");
		const obj = path.join(folder, "main.o");
		fs.writeFileSync(asm, postprocess_macos(code, false, "aarch64"));
		await execPromise(`clang -c -x assembler ${asm} -o ${obj}`);
		const { stdout } = await execPromise(`nm ${obj}`);
		for (const sym of ["_LRU_init", "_LRU_put", "_LRU_get", "_Lbox_int_get", "_Lsum"]) {
			expect(stdout).toMatch(new RegExp(`^[0-9a-f]+ [tT] ${sym}$`, "m"));
		}
	});

	test("rename leaves local labels and literal data alone", () => {
		const input = [
			".p2align 2",
			".globl Lsum",
			"Lsum:",
			".globl _Lsum",
			"_Lsum = Lsum",
			"cbz x0, .Lskip_3",
			"b L.return_3",
			"adrp x0, Lnomen_rlit_0@PAGE",
			".Lskip_3:",
			"L.return_3:",
			"ret",
			'Lnomen_rlit_0: .asciz "Lsum"',
			"// calls Lsum",
		];
		expect(rename_macho_local_functions_lines(input)).toEqual([
			".p2align 2",
			".globl _Lsum",
			"_Lsum:",
			"cbz x0, .Lskip_3",
			"b L.return_3",
			"adrp x0, Lnomen_rlit_0@PAGE",
			".Lskip_3:",
			"L.return_3:",
			"ret",
			'Lnomen_rlit_0: .asciz "Lsum"',
			"// calls Lsum",
		]);
	});
});

test("a string that spells a System function's name keeps its text", () => {
	const code = `bl shown
_str_1: .asciz "shown"
_str_2: .asciz "a \\"shown\\" b"
adr x0, shown
`;
	expect(postprocess_macos_for_user(code, false, ["shown"])).toBe(`bl _shown
_str_1: .asciz "shown"
_str_2: .asciz "a \\"shown\\" b"
adrp x0, _shown@GOTPAGE
ldr x0, [x0, _shown@GOTPAGEOFF]
`);
});
