/// <reference types="node" />
// with_error.mts <code> <list of files>: the files that the TypeScript compiler reports this error in. After adding a
// check, this shows which programs it rejects.
import { readFileSync } from "node:fs";

import join from "../../../src/join.ts";
import { get_library } from "../../../src/lib.ts";
import parse from "../../../src/parse.ts";

const [code, list] = process.argv.slice(2);
let count = 0;
for (const file of readFileSync(list, "utf8").split("\n").filter(Boolean)) {
	count++;
	try {
		for (const e of parse(join(file, "core"), get_library("core"), file, { arch: "c" }).errors)
			if (e.code === code) console.log(`${file}:${e.line} ${e.message}`);
	} catch (e) {
		console.log(`${file} THROWN ${String(e)}`);
	}
}
console.log(`${count} files`);
