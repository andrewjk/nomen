/// <reference types="node" />
// emit_all.mts <c|aarch64|js> <list of files> <folder>: what the TypeScript compiler makes of each file.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import compile_program from "../../../src/compile_program.ts";
import join from "../../../src/join.ts";
import { get_library } from "../../../src/lib.ts";

const [arch, list, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
for (const file of readFileSync(list, "utf8").split("\n").filter(Boolean)) {
	let text = "";
	try {
		const { parsed, result } = compile_program(
			join(file, "core"),
			get_library("core"),
			file,
			{},
			{ arch: arch as "c" | "aarch64" | "js" },
		);
		for (const e of parsed.errors) text += `E ${e.line}:${e.column} ${e.code} ${e.message}\n`;
		for (const e of parsed.warnings) text += `W ${e.line}:${e.column} ${e.code} ${e.message}\n`;
		for (const e of result?.errors ?? [])
			text += `B ${e.line}:${e.column} ${e.code} ${e.message}\n`;
		for (const part of ["headers", "code", "companion"] as const)
			if (result?.[part]) text += `=== ${part}\n${result[part]}\n`;
	} catch (e) {
		text += `THROWN ${String(e)}\n`;
	}
	writeFileSync(`${out}/${file.replaceAll("/", "_")}`, text);
}
