// private.mjs <folder>: names used in another folder than the one that declares them, but not `pub`. A folder is a
// namespace, so the compiler rejects these.
import fs from "node:fs";
import path from "node:path";

const root = process.argv[2];
const files = fs
	.readdirSync(root, { recursive: true })
	.filter((f) => f.endsWith(".nm"))
	.map((f) => ({
		folder: path.dirname(f),
		file: f,
		text: fs.readFileSync(path.join(root, f), "utf8"),
	}));
const hidden = new Map();
for (const { folder, text } of files)
	for (const m of text.matchAll(/^(?:mv )?(?:func|var|const|struct|enum)(?: List<\w+>)? (\w+)/gm))
		if (folder !== ".") hidden.set(m[1], folder);
for (const { folder, file, text } of files)
	for (const [name] of new Set(
		[...text.matchAll(/(?<![\w.])[a-zA-Z_]\w*(?=\()/g)].map((m) => m[0]),
	).entries())
		if (
			hidden.has(name) &&
			hidden.get(name) !== folder &&
			!folder.startsWith(`${hidden.get(name)}/`)
		)
			console.log(`${name} of ${hidden.get(name)} in ${file}`);
