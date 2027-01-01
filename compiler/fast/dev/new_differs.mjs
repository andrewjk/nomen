// The differences in build/convert_differs.txt that dev/suite.sh doesn't have: new_differs.mjs [kind]
import fs from "node:fs";
const build = new URL("../build", import.meta.url).pathname;
const plain = (text) =>
	text
		.replace(/^\s*import System\s*$/gm, "")
		.replace(/^\s*(pub )?func main = \(\) \{\n/, "")
		.replace(/\}\s*$/, "")
		.replace(/\s+/g, " ")
		.trim();
const known = new Set();
for (const line of fs.readFileSync(`${build}/suite.txt`, "utf8").split("\n").filter(Boolean)) {
	const [, name] = line.split(" ");
	known.add(plain(fs.readFileSync(`${build}/tests/${name}/src/main.nm`, "utf8")));
}
const sources = JSON.parse(fs.readFileSync(`${build}/convert_sources.json`, "utf8"));
for (const line of fs.readFileSync(`${build}/convert_differs.txt`, "utf8").split("\n")) {
	const [kind, name] = line.split(" ");
	if (!sources[name] || (process.argv[2] && kind !== process.argv[2])) continue;
	if (!known.has(plain(sources[name]))) console.log(line);
}
