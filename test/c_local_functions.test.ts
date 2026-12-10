import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { parse_raw } from "./parse_with_imports";

// Release C builds give the program's own functions internal linkage
// (`NOMEN_LOCAL` → `static`), so clang can inline a single-call function
// such as nbody's `advance` into its caller and drop it.

const SOURCE = `
import System

func twice = (int x, out int) {
	return x * 2
}

func work = (int n, out int) {
	return n + 1
}

pub func main = () {
	const f = spawn work(1)
	Console.write("\\{twice(21)} \\{await f}")
}
`;

function release(optimize: boolean) {
	const parsed = parse_raw(SOURCE, { arch: "c" });
	const result = build(parsed.root, { arch: "c", optimize });
	expect(result.errors ?? []).toEqual([]);
	return result;
}

test("release C builds declare user functions NOMEN_LOCAL", () => {
	const { code, headers } = release(true);
	expect(headers.startsWith("#ifndef NOMEN_LOCAL\n#define NOMEN_LOCAL static\n#endif\n")).toBe(
		true,
	);
	expect(code).toMatch(/NOMEN_LOCAL long long twice\(long long x\)/);
	expect(headers).toMatch(/NOMEN_LOCAL long long twice\(long long x\);/);
	// The entry point keeps external linkage.
	expect(code).toMatch(/\nint main\(/);
	// A spawned function is declared the same way.
	expect(headers).toMatch(/NOMEN_LOCAL long long work\(long long n\);/);
	// Library functions are not the program's to hide.
	expect(code).not.toMatch(/NOMEN_LOCAL \w+ Console_write\(/);
});

test("debug C builds keep external linkage", () => {
	const { code, headers } = release(false);
	expect(code).not.toContain("NOMEN_LOCAL");
	expect(headers).not.toContain("NOMEN_LOCAL");
});
