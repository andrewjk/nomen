// test_programs.mjs <folder>: writes the Nomen programs in the test files to a folder, a project each, and
// lists them in <folder>/list.txt. Many are wrong on purpose, which the programs that files.sh lists never
// are. A program without `import System` gets what test/parse_with_imports.ts puts around it. Only texts
// with nothing put into them are taken, and none that import a file of their own.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { ts } from "../translate/types.mjs";

const out = process.argv[2];
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const files = execFileSync("git", ["ls-files", "-z", "test/*.test.ts", "test/**/*.test.ts"], {
	encoding: "utf8",
})
	.split("\0")
	.filter(Boolean);
/** The program as its test compiles it. */
function whole(text) {
	if (/^\s*import System\b/m.test(text)) return text;
	return /\bfunc main = /.test(text)
		? `import System\n${text}`
		: `\nimport System\npub func main = () {\n${text}\n}\n`;
}

const seen = new Set();
const list = [];
for (const file of new Set(files)) {
	const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
	let n = 0;
	const visit = (node) => {
		if (ts.isNoSubstitutionTemplateLiteral(node)) {
			const text = node.text;
			// Generated C, assembly and JavaScript are in templates too.
			const is_nomen =
				/^\s*(?:pub |mv |import |const |var |func |struct |enum |trait )/m.test(text) &&
				/\bfunc [#\w]+ = \(|\bstruct \w+|^\s*(?:const|var) .*=/m.test(text) &&
				!/^\s*#include|;\s*$|^\s*(?:bl|ldr|str|stp) /m.test(text);
			const is_alone = !/^\s*import (?!System\b)/m.test(text);
			if (is_nomen && is_alone && !seen.has(text)) {
				seen.add(text);
				const name = `${file.replace(/^test\//, "").replace(/\W/g, "_")}_${n++}`;
				const main = path.join(out, name, "src/main.nm");
				fs.mkdirSync(path.dirname(main), { recursive: true });
				fs.writeFileSync(path.join(out, name, "package.jsonc"), `{ "name": "${name}" }\n`);
				fs.writeFileSync(main, whole(text));
				list.push(path.relative(process.cwd(), main));
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
}
fs.writeFileSync(path.join(out, "list.txt"), `${list.join("\n")}\n`);
console.log(`${list.length} programs from ${files.length} test files`);
