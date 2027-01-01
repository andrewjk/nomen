// Copy the strings that a call would take out of a table it also changes.
//
// A string argument read from a global (`type_pool.at(t).name`) points into
// that global. When the function called may change it, the string could be
// freed while the function still reads it, so it gets a `.copy()`. Which
// functions change what is only known once everything is translated.

/** The index just past the bracket or quote that opens at `i`. */
export function past(text, i) {
	const c = text[i];
	if (c === '"' || c === "'") {
		for (i++; i < text.length && text[i] !== c; i++) {
			if (text[i] !== "\\") continue;
			if (text[i + 1] === "{" && c === '"') i = past(text, i + 1) - 1;
			else i++;
		}
		return i + 1;
	}
	for (i++; i < text.length;) {
		const d = text[i];
		if (d === ")" || d === "]" || d === "}") return i + 1;
		if ("([{\"'".includes(d)) i = past(text, i);
		else if (d === "/" && text[i + 1] === "/") i = line_end(text, i);
		else i++;
	}
	return i;
}
export function line_end(text, i) {
	const end = text.indexOf("\n", i);
	return end < 0 ? text.length : end;
}

/** `text` split at the commas that are in no bracket or string. */
export function split(text) {
	const parts = [];
	let start = 0;
	for (let i = 0; i < text.length;) {
		if (text[i] === ",") {
			parts.push(text.slice(start, i));
			start = ++i;
		} else if ("([{\"'".includes(text[i])) i = past(text, i);
		else i++;
	}
	parts.push(text.slice(start));
	return parts;
}

/** Call `see(name, args)` for each call in `text`; what it returns replaces the arguments. */
export function each_call(text, see) {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (text.startsWith("//", i) || text.startsWith("/*", i)) {
			const end = text[i + 1] === "/" ? line_end(text, i) : text.indexOf("*/", i) + 2;
			out += text.slice(i, end);
			i = end;
		} else if (c === "'") {
			const end = past(text, i);
			out += text.slice(i, end);
			i = end;
		} else if (c === '"') {
			const end = past(text, i);
			for (let at = i; at < end;) {
				if (text[at] === "\\" && text[at + 1] === "{") {
					const close = past(text, at + 1);
					out += `\\{${each_call(text.slice(at + 2, close - 1), see)}}`;
					at = close;
				} else if (text[at] === "\\") {
					out += text.slice(at, at + 2);
					at += 2;
				} else out += text[at++];
			}
			i = end;
		} else if (c === "(") {
			const end = past(text, i);
			let from = i;
			while (from > 0 && /[\w.]/.test(text[from - 1])) from--;
			const name = text.slice(from, i);
			const args = split(each_call(text.slice(i + 1, end - 1), see));
			const is_call = /\w$/.test(name) && !/^(if|while|switch|case|return)$/.test(name);
			out += `(${(is_call ? see(name, args) : args).join(",")})`;
			i = end;
		} else {
			out += c;
			i++;
		}
	}
	return out;
}

/** The global whose string `arg` is, if it isn't the callee's to keep. */
function borrowed_from(arg, globals, lent) {
	const root = /^\w+/.exec(arg)?.[0];
	const global = root && globals.get(root);
	if (!global) return undefined;
	let i = root.length;
	let last;
	while (i < arg.length) {
		const step = /^\.(\w+)/.exec(arg.slice(i));
		if (!step) return undefined;
		i += step[0].length;
		last = step[1];
		if (arg[i] === "(") {
			i = past(arg, i);
			if (i === arg.length && !lent.has(`${global.type}.${last}`)) return undefined;
		}
	}
	return root;
}

/** The strings that `arg` may be: itself, or either side of an `if`. */
export function leaves(arg) {
	const inner =
		arg.startsWith("(if ") && past(arg, 0) === arg.length ? arg.slice(4, -1) : undefined;
	if (!inner) return [arg];
	const parts = [];
	let start = 0;
	for (let i = 0; i < inner.length;) {
		if (inner.startsWith("-> ", i)) {
			start = i + 3;
			i += 3;
		} else if (inner.startsWith(" else ", i)) {
			parts.push(inner.slice(start, i));
			i += 6;
		} else if ("([{\"'".includes(inner[i])) i = past(inner, i);
		else i++;
	}
	parts.push(inner.slice(start));
	return parts.flatMap(leaves);
}

/** Where a declaration starts. */
const CHUNKS = /^(?=(?:pub )?(?:mv )?(?:func|struct|class|var|const) |\t(?:pub )?func )/m;

export function add_copies(made) {
	const globals = new Map(); // name -> { type }
	const funcs = new Map(); // name, or Type.name -> { params, writes, calls, unknown }
	const lent = new Set(); // methods that give a borrow
	const boxes = new Set();
	for (const text of made.values()) {
		for (const [, name, value] of text.matchAll(/^pub var (?:[\w<>]+ )?(\w+) = (.*)/gm)) {
			const type = /^([A-Z]\w*)/.exec(value)?.[1] ?? "";
			globals.set(name, { type: type === "Table" ? "Table" : type });
			if (type) boxes.add(name);
		}
	}
	for (const text of made.values()) {
		let type;
		for (const chunk of text.split(CHUNKS)) {
			const holder = /^(?:pub )?(?:mv )?(?:struct|class) (\w+)/.exec(chunk);
			if (holder) type = holder[1];
			const head = /^(\t?)(?:pub )?func (\w+)(?:<[^>]*>)? = \(/.exec(chunk);
			if (!head) continue;
			const close = past(chunk, head[0].length - 1);
			const params = split(chunk.slice(head[0].length, close - 1)).map((p) => p.trim());
			const name = head[1] ? `${type}.${head[2]}` : head[2];
			const func = {
				type: head[1] ? type : undefined,
				params: [],
				writes: new Set(),
				calls: new Set(),
				unknown: false,
				/** For each function it is given: which of the arguments of that are strings. */
				given: new Map(),
			};
			for (const p of params) {
				if (/^ref out string$/.test(p)) lent.add(name);
				if (/^(ref )?out /.test(p) || !p) continue;
				if (p.startsWith("ref self")) func.changes_self = true;
				if (/^(ref |mv )?self/.test(p)) continue;
				const given = /^func ?\((.*)\) (\w+)$/.exec(p);
				if (given) {
					func.unknown = true;
					func.given.set(
						given[2],
						split(given[1]).map((x) => /^\s*string\b/.test(x)),
					);
				}
				func.params.push({
					name: /(\w+)$/.exec(p.split(" = ")[0])?.[1],
					is_string: p.startsWith("string "),
				});
			}
			const body = chunk.slice(close);
			for (const [, g] of body.matchAll(/(?<![\w.])(\w+) (?:=|\+=|-=) /g))
				if (globals.has(g)) func.writes.add(g);
			each_call(body, (callee, args) => {
				func.calls.add(callee);
				return args;
			});
			// `texts.push(…)` in a method changes the global that holds it.
			funcs.set(name, func);
		}
	}
	const target = (callee, from) => {
		const [root, method, ...more] = callee.split(".");
		if (root === "self" && method && !more.length)
			return { func: funcs.get(`${from?.type}.${method}`) };
		if (method === undefined) return { func: funcs.get(root) };
		const g = globals.get(root);
		if (!g || more.length) return {};
		const func = funcs.get(`${g.type}.${method}`);
		return { func, changes: func?.changes_self || method === "edit" ? root : undefined };
	};
	const everything = new Set();
	for (const func of funcs.values()) {
		func.callees = [];
		for (const callee of func.calls) {
			const { func: to, changes } = target(callee, func);
			if (changes) func.writes.add(changes);
			if (to) func.callees.push(to);
		}
		for (const w of func.writes) everything.add(w);
	}
	for (const func of funcs.values()) if (func.unknown) func.writes = new Set(everything);
	for (let again = true; again;) {
		again = false;
		for (const func of funcs.values()) {
			const before = func.writes.size;
			for (const to of func.callees) for (const w of to.writes) func.writes.add(w);
			if (func.writes.size !== before) again = true;
		}
	}
	let count = 0;
	for (const [module, text] of made) {
		let from;
		const copy_strings = (callee, args) => {
			// (A function that is given can change anything.)
			const strings = from?.given.get(callee);
			if (strings)
				return args.map((arg, i) => {
					const value = arg.trimStart();
					if (!strings[i] || !leaves(value).some((x) => borrowed_from(x, globals, lent)))
						return arg;
					count++;
					return `${arg}.copy()`;
				});
			const { func, changes } = target(callee);
			if (!func) return args;
			return args.map((arg, i) => {
				const [, space, label, value] = /^(\s*)((?:\w+ = )?)([\s\S]*)$/.exec(arg);
				const p = label ? func.params.find((x) => `${x.name} = ` === label) : func.params[i];
				if (!p?.is_string) return arg;
				const roots = leaves(value).map((x) => borrowed_from(x, globals, lent));
				if (!roots.some((r) => r && (r === changes || func.writes.has(r)))) return arg;
				count++;
				return `${space}${label}${value}.copy()`;
			});
		};
		let done = "";
		for (const chunk of text.split(CHUNKS)) {
			from = funcs.get(/^(?:pub )?func (\w+)(?:<[^>]*>)? = \(/.exec(chunk)?.[1]);
			done += each_call(chunk, copy_strings);
		}
		made.set(module, done);
	}
	return count;
}
