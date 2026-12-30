// Put each module in the folder its TypeScript file is in. A folder is a namespace, so each file imports the ones it
// takes names from.
//
//   node compiler/tools/translate/folders.mjs <translated> <out dir>
import fs from "node:fs";
import path from "node:path";

const DECLARED =
	/^(?:pub |mv |foreign )*(?:(?:func|struct|trait|enum) (\w+)|(?:var|const) (?:[^=\n]*? )?(\w+) =)/gm;

const LOCAL =
	/(?:\b(?:const|var|for|mv|ref|int|bool|string|float)|[\w>\]?]) (\w+)(?= = | of |, |\)|$)/gm;

/** The code of `text` with no comments, and no words but those in the holes of its strings. */
function without_text(text) {
	let out = "";
	// For each open string's hole, how many braces are open in it.
	const holes = [];
	let in_string = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (in_string) {
			if (c === "\\") {
				if (text[++i] !== "{") continue;
				holes.push(0);
				in_string = false;
				out += " ";
			} else if (c === '"') in_string = false;
			continue;
		}
		if (c === '"') {
			in_string = true;
			out += '"';
		} else if (c === "'") {
			// (A character, such as '"' or '\\'.)
			i = text.indexOf("'", i + (text[i + 1] === "\\" ? 3 : 2));
			out += "0";
		} else if (c === "/" && text[i + 1] === "/") {
			i = text.indexOf("\n", i) - 1;
		} else if (c === "/" && text[i + 1] === "*") {
			i = text.indexOf("*/", i + 2) + 1;
		} else if (holes.length && c === "}" && holes.at(-1) === 0) {
			holes.pop();
			in_string = true;
		} else {
			if (holes.length && c === "{") holes[holes.length - 1]++;
			if (holes.length && c === "}") holes[holes.length - 1]--;
			out += c;
		}
	}
	return out;
}

const [from, dir] = process.argv.slice(2);
/** The path of each module that a TypeScript file became. */
const places = new Map(
	Object.entries(
		JSON.parse(fs.readFileSync(process.env.PLACES ?? path.join(from, "places.json"), "utf8")),
	),
);
const made = new Map(
	fs
		.readdirSync(from)
		.filter((f) => f.endsWith(".nm"))
		.map((f) => [f.slice(0, -3), fs.readFileSync(path.join(from, f), "utf8")]),
);
const folder_of = new Map();
for (const [name, text] of made) {
	const folder = name === "main" ? "" : path.dirname(places.get(name) ?? "runtime/x");
	for (const m of text.matchAll(DECLARED)) folder_of.set(m[1] ?? m[2], folder);
}
fs.rmSync(dir, { recursive: true, force: true });
const taken = new Set();
for (const [name, text] of made) {
	const at = name === "main" ? "main" : (places.get(name) ?? `runtime/${name}`);
	if (taken.has(at.toLowerCase())) throw new Error(`two modules at ${at}`);
	taken.add(at.toLowerCase());
	const own = path.dirname(at) === "." ? "" : path.dirname(at);
	const used = new Set();
	const code = without_text(text);
	// (A field, a parameter or a local may have the name of something in another folder.)
	const locals = new Set();
	for (const m of code.matchAll(LOCAL)) locals.add(m[1]);
	for (const m of code.matchAll(/(?<![\w.])([A-Za-z_]\w*)(?=(\(| = )?)/g)) {
		if (m[2] !== "(" && locals.has(m[1])) continue;
		const folder = folder_of.get(m[1]);
		// (A file sees what is in its own folder and in those around it.)
		if (folder && folder !== "." && folder !== own && !own.startsWith(`${folder}/`))
			used.add(folder);
	}
	const imports = [...used].sort().map((f) => `import ${f.replaceAll("/", "::")}\n`);
	if (!text.startsWith("import System\n")) throw new Error(`${name}: no import of System`);
	const file = path.join(dir, `${at}.nm`);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(
		file,
		text.replace("import System\n", () => `import System\n${imports.join("")}`),
	);
}
