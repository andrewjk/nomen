// Walks over whatever a node holds.
//
// The TypeScript lists the names of a node's fields, skips `parent` and `scope`, reads each of the others by name and
// looks further only into arrays and objects. Most fields are flags, numbers and text, so where the loop does no
// more than that, it goes over the values of the others instead (`object_links`, in the same order).
import { past } from "./copies.mjs";

const LOOP = new RegExp(
	[
		/^(\t+)const (\w+) = object_keys\((.+)\)\n/,
		/\1var (\w+) = 0\n/,
		/\1while \4 < strs\.length\(\2\); \4 \+= 1 \{\n/,
		/\1\tconst (\w+) = strs\.at\(\2, \4\)\.copy\(\)\n/,
		/\1\tif \5 == "(?:parent" \|\| \5 == "scope|scope" \|\| \5 == "parent)" \{\n/,
		/\1\t\tcontinue\n/,
		/\1\t\}\n/,
		/\1\tconst (\w+) = object_get\(\3, \5\)\n/,
		/\1\tswitch \{\n/,
	]
		.map((r) => r.source)
		.join(""),
	"gm",
);

export function shorten_walks(text) {
	let count = 0;
	const made = text.replace(LOOP, (all, tabs, list, object, i, key, value, at) => {
		const open = at + all.length - 2; // the bracket of the `switch`
		const close = past(text, open);
		const body = text.slice(open, close);
		if (!text.startsWith(`\n${tabs}}\n`, close)) return all; // something follows the `switch`
		if (new RegExp(`\\b${key}\\b`).test(body)) return all;
		const cases = [...body.matchAll(new RegExp(`^${tabs}\t\tcase (.*) \\{$`, "gm"))].map(
			(m) => m[1],
		);
		const is_link = (test) =>
			test === `mixed.is_array(${value})` ||
			test.startsWith(`mixed.truthy(${value}) && mixed.kind(${value}) == "object"`) ||
			test.startsWith(`is_ast_node(${value})`) ||
			test.startsWith(`is_child(${value})`);
		if (!cases.length || !cases.every(is_link)) return all;
		count++;
		return [
			`${tabs}const ${list} = object_links(${object})`,
			`${tabs}var ${i} = 0`,
			`${tabs}while ${i} < ints.length(${list}); ${i} += 1 {`,
			`${tabs}\tconst ${value} = ints.at(${list}, ${i})`,
			`${tabs}\tswitch {\n`,
		].join("\n");
	});
	return { text: made, count };
}
