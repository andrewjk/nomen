// `ints.with(ints.with(ints.new(), a), b)` builds the array literal `[a, b]`. Write it as `ints.list(a, b)`, and the
// same for a set or a map of names.

const START = /\b(ints|strs|dicts)\.(with|with_place|add_id|set_id)\(/;
const EVERY = new RegExp(START, "g");
const HERE = new RegExp(START, "y");
const LISTS = {
	"ints.with": "ints.list",
	"strs.with": "strs.list",
	"strs.with_place": "strs.of_places",
	"dicts.add_id": "dicts.of_keys",
	"dicts.set_id": "dicts.of_pairs",
};

/** Where the string that starts at `at` ends, past its holes. */
function string_end(text, at) {
	for (let i = at + 1; i < text.length; i++) {
		if (text[i] === "\\") {
			if (text[++i] === "{") i = group_end(text, i) - 1;
		} else if (text[i] === '"') return i + 1;
	}
	throw new Error(`no end to the string at ${text.slice(at, at + 60)}`);
}

/** Where the group whose bracket is at `at` ends; `commas` gets the place of each comma directly in it. */
function group_end(text, at, commas) {
	let depth = 0;
	for (let i = at; i < text.length; i++) {
		const c = text[i];
		if (c === '"') i = string_end(text, i) - 1;
		else if (c === "'") i = text.indexOf("'", i + (text[i + 1] === "\\" ? 3 : 2));
		else if (c === "/" && text[i + 1] === "/") i = text.indexOf("\n", i) - 1;
		else if (c === "(" || c === "[" || c === "{") depth++;
		else if (c === ")" || c === "]" || c === "}") {
			if (--depth === 0) return i + 1;
		} else if (c === "," && depth === 1) commas?.push(i);
	}
	throw new Error(`no end to the group at ${text.slice(at, at + 60)}`);
}

/** The items of the literal that starts at `at`, and where it ends; nothing if it adds to an array it was given. */
function literal(text, at) {
	HERE.lastIndex = at;
	const m = HERE.exec(text);
	if (!m) return undefined;
	const commas = [];
	const open = at + m[0].length - 1;
	const end = group_end(text, open, commas);
	if (commas.length !== (m[2] === "set_id" ? 2 : 1)) return undefined;
	const list = text.slice(open + 1, commas[0]);
	const item = text.slice(commas[0] + 1, end - 1).trim();
	const kind = `${m[1]}.${m[2]}`;
	if (list === `${m[1]}.new()`) return { kind, items: [item], end };
	const before = literal(text, open + 1);
	if (before?.kind !== kind || before.end !== commas[0]) return undefined;
	return { kind, items: [...before.items, item], end };
}

/** `text` with its array literals of two or more items as one call each, and how many there were. */
export function list_literals(text) {
	let out = "";
	let from = 0;
	let count = 0;
	for (const m of text.matchAll(EVERY)) {
		if (m.index < from) continue;
		const found = literal(text, m.index);
		if (!found || found.items.length < 2) continue;
		const items = found.items.map((x) => {
			const inner = list_literals(x);
			count += inner.count;
			return inner.text;
		});
		out += `${text.slice(from, m.index)}${LISTS[found.kind]}(${items.join(", ")})`;
		from = found.end;
		count++;
	}
	return { text: out + text.slice(from), count };
}
