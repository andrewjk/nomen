// kernels.mjs [edit]: are the words of `asm_words(…)` in core/System/BigInt.nm those of library/kernels.s? With `edit` they
// are made so. Each kernel ends with a word that is all ones, which isn't part of it. (On a Mac: it uses otool.)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const here = path.dirname(import.meta.dirname);
const library = path.join(here, "../../core/System/BigInt.nm");
const object = path.join(os.tmpdir(), `kernels-${process.pid}.o`);
execFileSync("clang", ["-c", "-arch", "arm64", path.join(here, "library/kernels.s"), "-o", object]);
const lines_of = (...options) =>
	execFileSync("otool", [...options, "-X", object], { encoding: "utf8" }).split("\n");
const names = lines_of("-tv")
	.filter((line) => /^_\w+:$/.test(line))
	.map((line) => line.slice(1, -1));
const words = lines_of("-t").flatMap((line) => line.trim().split(/\s+/).slice(1));
fs.rmSync(object);

const was = fs.readFileSync(library, "utf8");
let text = was;
for (const name of names) {
	const own = words.splice(0, words.indexOf("ffffffff") + 1).slice(0, -1);
	const found = new RegExp(`(func ${name} = [^{]*\\{\\s*return asm_words\\()([^)]*)\\)`).exec(text);
	if (!found) throw new Error(`${name} isn't in BigInt.nm`);
	if (found[2].match(/0x[0-9a-f]+/g).join() === own.map((word) => `0x${word}`).join()) continue;
	console.log(`${name} differs`);
	const list = own.map((word) => `\n\t\t\t0x${word}`).join(",");
	text = text.replace(found[0], () => `${found[1]}${list},\n\t\t)`);
}
if (text === was) console.log(`all ${names.length} kernels are as in kernels.s`);
else if (process.argv[2] === "edit") fs.writeFileSync(library, text);
else process.exitCode = 1;
