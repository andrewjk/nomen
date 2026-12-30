/// <reference types="node" />
// errors.mts <main file>: the errors in a large program, after checking it once. (The command line checks a program
// with errors again, with every library body, which for the port can take more memory than there is.)
import join from "../../../src/join.ts";
import { get_library } from "../../../src/lib.ts";
import parse from "../../../src/parse.ts";

const from = Date.now();
const { errors } = parse(join(process.argv[2], "core"), get_library("core"), process.argv[2], {
	arch: "c",
	skip_dead_library: true,
});
for (const e of errors.slice(0, 40))
	console.log(`${e.file ?? ""}:${e.line}:${e.column} ${e.code} ${e.message.split("\n")[0]}`);
console.log(`${errors.length} errors in ${Math.round((Date.now() - from) / 1000)} s`);
