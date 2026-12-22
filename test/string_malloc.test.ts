import os from "node:os";

import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { parse_raw } from "./parse_with_imports";

// String bytes are allocated through one helper, which tells macOS they hold no
// pointers. Audit builds count them with every other allocation.
const SOURCE = `
import System

pub func main = (Init init) {
	const name = init.args.at(0) + "!"
	Console.write_line(name.substring(0, 3))
}
`;

function code(arch: "aarch64" | "c", audit: boolean): string {
	const parsed = parse_raw(SOURCE, { arch });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch, audit });
	return arch === "c" ? `${result.headers ?? ""}${result.code}` : result.code;
}

test("string allocations go through nomen_string_malloc", () => {
	const asm = code("aarch64", false);
	expect(asm).toContain("bl _nomen_string_malloc");
	const helper = asm.slice(asm.indexOf("\n_nomen_string_malloc:\n"));
	const typed = process.platform === "darwin" && parseInt(os.release(), 10) >= 23;
	expect(helper.slice(0, helper.indexOf(".p2align"))).toContain(
		typed ? "b _malloc_type_malloc" : "b _malloc\n",
	);
	expect(code("c", false)).toMatch(/= \(char\s?\*\)nomen_string_malloc\(/);
});

test("audit builds count them", () => {
	const asm = code("aarch64", true);
	expect(asm).not.toContain("bl _nomen_string_malloc");
	expect(asm).toContain("bl _nomen_malloc_wrap");
	expect(code("c", true)).not.toMatch(/= \(char\s?\*\)nomen_string_malloc\(/);
});
