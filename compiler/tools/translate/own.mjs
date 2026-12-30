// Lists that belong to the variable that holds them.
//
// The translated text passes every array as a handle into `ints`. Where one is made, used, passed and returned
// without ever being kept (in a record, a map, another array or a global), it becomes a `List<int>` instead: the
// variable owns it, a parameter borrows it and a result hands it over, so nothing has to look for it later.
//
// All that one array may flow through has to change together: the variables, parameters and results are joined into
// groups, and a group with one use that isn't recognised stays as it was.
//
// A list of text, a handle into `strs`, becomes a `List<int>` of the places of its strings, which are kept once each.
import { past, split } from "./copies.mjs";

const NAME = /^[a-zA-Z_]\w*$/;
const RUNTIME_MODULES = ["shared", "mixed", "regexes", "text", "big"];

/** What is done with a list by each `ints.` function: which arguments are lists, whether it changes the first. */
const OPS = {
	at: {}, number_at: {}, length: {}, length_or_none: {}, last: {}, last_number: {}, includes: {}, index_of: {},
	last_index_of: {}, join: {},
	push: { changes: true }, set: { changes: true }, pop: { changes: true }, pop_number: { changes: true },
	truncate: { changes: true }, insert: { changes: true }, remove: { changes: true }, shift: { changes: true },
	shift_number: { changes: true },
	insert_all: { changes: true, lists: [2] },
	// These give the list they were given.
	extend: { changes: true, lists: [1], gives: true }, reverse: { changes: true, gives: true },
	fill: { changes: true, gives: true }, with: { changes: true, gives: true },
	// These make another.
	duplicate: { makes: true }, slice: { makes: true }, concat: { makes: true, lists: [1] },
	splice: { changes: true, makes: true, lists: [3] },
}; // prettier-ignore

/** For lists of text: which arguments are strings, which operations give one, and those in the runtime. */
const TEXTS = {
	with: 1, push: 1, index_of: 1, last_index_of: 1, includes: 1, fill: 1, of_length: 1, set: 2, insert: 2,
}; // prettier-ignore
/** The functions of the runtime that give an array nothing else has, and the pool it is in. */
const MAKERS = {
	text_split: "strs", dict_keys: "strs", dict_strs: "strs", dict_ids: "ints", dict_values: "ints",
}; // prettier-ignore
/** The names that each pool's functions are given. */
const NAMED = {
	ints: /\bints\.(?!from_list\b)\w+\((\w+)[,)]/g,
	strs: /\bstrs\.(?!from_places\b|place\b|find_place\b|text\b)\w+\((\w+)[,)]/g,
	dicts: /\b(?:dicts\.\w+|add_strs|add_ids|dict_keys|dict_ids|dict_strs|dict_values)\((\w+)[,)]/g,
};
/** The same for maps and sets, with the functions of the runtime that take one. */
const adds = { changes: true, gives: true };
const DICT_OPS = {
	has: {}, has_id: {}, get: {}, get_id: {}, str_of: {}, str_id: {}, number_of: {}, number_id: {}, tri_of: {}, tri_id: {},
	size: {}, size_or_none: {}, next: {}, key: {}, key_id: {}, value: {}, str: {}, number: {},
	delete: { changes: true }, delete_id: { changes: true }, clear: { changes: true },
	set: adds, set_id: adds, set_str: adds, set_id_str: adds, add: adds, add_id: adds, add_strs: adds, add_ids: adds,
	dict_keys: {}, dict_ids: {}, dict_strs: {}, dict_values: {},
	duplicate: { makes: true },
}; // prettier-ignore
const UNPOOLS = new Set([
	"ints.duplicate",
	"strs.duplicate",
	"ints.take_list",
	"ints.to_list",
	"strs.take_places",
	"strs.places",
]);
const LOOKS_UP = new Set(["index_of", "last_index_of", "includes"]);
const GIVES_TEXT = new Set(["at", "last", "pop", "shift"]);

/** The functions of the translated modules, with where each part of their text is. */
export function read_functions(made) {
	const funcs = new Map();
	const outside = []; // what is in no function, or in the runtime
	for (const [module, text] of made) {
		if (RUNTIME_MODULES.includes(module)) {
			outside.push(text);
			continue;
		}
		let at = 0;
		for (const chunk of text.split(/^(?=(?:pub )?func )/m)) {
			const head = /^(?:pub )?func (\w+) = \(/.exec(chunk);
			if (!head) outside.push(chunk);
			else {
				const close = past(chunk, head[0].length - 1);
				const is_block = chunk.startsWith(" {", close);
				const end = is_block ? past(chunk, close + 1) : chunk.length;
				const params = split(chunk.slice(head[0].length, close - 1)).map((p) => p.trim());
				const result = params.findIndex((p) => /^((ref|mv) )?out /.test(p));
				const func = {
					module,
					name: head[1],
					at,
					head: head[0],
					params: params.map((text) => ({
						text,
						name: /(\w+)$/.exec(text.split(" = ")[0])?.[1],
						is_int: /^int \w+( = 0)?$/.test(text),
						is_optional: text.endsWith(" = 0"),
					})),
					result,
					is_block,
					body: chunk.slice(close, end),
					rest: chunk.slice(end),
				};
				outside.push(func.rest);
				if (funcs.has(head[1])) func.twice = funcs.get(head[1]).twice = true;
				else funcs.set(head[1], func);
			}
			at += chunk.length;
		}
	}
	return { funcs, outside };
}

/** Each statement of a body, a line unless a string or bracket goes on: [start, end). */
export function* statements(body) {
	let start = 0;
	for (let i = 0; i <= body.length; i++) {
		const c = body[i];
		if (c === "\n" || c === undefined) {
			yield [start, i];
			start = i + 1;
		} else if (c === "/" && body[i + 1] === "/") {
			const end = body.indexOf("\n", i);
			i = (end < 0 ? body.length : end) - 1;
		} else if (c === '"' || c === "'" || c === "(" || c === "[") i = past(body, i) - 1;
	}
}

/** The function that a text calls, when it is one call and nothing else. */
export function call_of(text) {
	const m = /^([a-zA-Z_][\w.]*)\(/.exec(text);
	if (!m || /^(if|switch|while)$/.test(m[1]) || past(text, m[0].length - 1) !== text.length)
		return undefined;
	return { callee: m[1], args: split(text.slice(m[0].length, -1)).map((a) => a.trim()) };
}

/** Without the brackets around all of it. */
export const bare = (text) => {
	let t = text.trim();
	while (t[0] === "(" && past(t, 0) === t.length) t = t.slice(1, -1).trim();
	return t;
};

/** The calls and names in a text that aren't in another call: `on(kind, text, start, end)`. */
export function parts(text, on) {
	for (let i = 0; i < text.length;) {
		const c = text[i];
		if (text.startsWith("//", i)) return;
		if (c === "'") i = past(text, i);
		else if (c === '"') {
			const end = past(text, i);
			for (let at = i + 1; at < end - 1;) {
				if (text[at] === "\\" && text[at + 1] === "{") {
					const close = past(text, at + 1);
					const from = at + 2;
					parts(text.slice(from, close - 1), (kind, t, a, b) => on(kind, t, a + from, b + from));
					at = close;
				} else at += text[at] === "\\" ? 2 : 1;
			}
			i = end;
		} else if (/[a-zA-Z_]/.test(c)) {
			const word = /^\w+(\.\w+)*/.exec(text.slice(i, i + 300))[0];
			const next = i + word.length;
			if (text[next] === "(" && !/^(if|while|switch|case|return)$/.test(word)) {
				const end = past(text, next);
				on("call", text.slice(i, end), i, end);
				i = end;
			} else {
				on("name", word.split(".")[0], i, next);
				i = next;
			}
		} else if (/[0-9]/.test(c)) i += /^[\w.]+/.exec(text.slice(i, i + 100))[0].length;
		else if (c === ".") {
			i += /^\.\w*/.exec(text.slice(i, i + 200))[0].length; // (its arguments are looked at next)
		} else i++;
	}
}

/** `if a -> b else -> c`, in pieces: [text, whether it is one of the values]. */
function branches(t) {
	const pieces = [];
	let start = 0;
	let value = false;
	const next = (i, is_value) => {
		if (i > start) pieces.push([t.slice(start, i), value]);
		start = i;
		value = is_value;
	};
	for (let i = 0; i < t.length;) {
		if (t.startsWith("-> ", i)) next((i += 3), true);
		else if (value && t.startsWith(" else ", i)) {
			next(i, false);
			i += 6;
		} else if ("([{\"'".includes(t[i])) i = past(t, i);
		else i++;
	}
	next(t.length, false);
	return pieces;
}

/** Whether a name is only there because each value needs one. */
function is_unused(func, name) {
	if (/^unused\d*$/.test(name)) return true;
	const uses = (func.uses ??= new Map());
	if (!uses.size)
		for (const m of func.body.matchAll(/\b[a-z_]\w*\b/g)) uses.set(m[0], (uses.get(m[0]) ?? 0) + 1);
	return uses.get(name) === 1;
}

/** Whether a name is one of the function's own, not a global. */
function is_local(func, name) {
	func.locals ??= new Set([
		...func.params.map((p) => p.name),
		...[...func.body.matchAll(/\b(?:const|var) (?:[\w<>]+ )?(\w+) = |\bfor (\w+) of /g)].map(
			(m) => m[1] ?? m[2],
		),
	]);
	return func.locals.has(name);
}

export function own(made, pool = "ints") {
	const { funcs, outside } = read_functions(made);
	const ops = {
		ints: OPS,
		strs: { ...OPS, sort: { changes: true, gives: true }, last_number: undefined },
		dicts: DICT_OPS,
	}[pool];
	/** What a function does to a list of this pool, if it is one of the runtime's. */
	const op_of = (callee) => {
		if (callee.startsWith(`${pool}.`)) return callee.slice(pool.length + 1);
		return pool === "dicts" && /^(add|dict)_\w+$/.test(callee) && ops[callee] ? callee : undefined;
	};
	const parent = new Map();
	const find = (x) => {
		while (parent.has(x) && parent.get(x) !== x) x = parent.get(x);
		return x;
	};
	const why = new Map(); // what a group can't be owned for
	const makers = new Set();
	const NOWHERE = "()"; // where the value of a statement goes
	const changed = new Set(); // what some operation changes
	const passes = []; // [argument, parameter]
	const fresh = new Set(); // parameters that are given something without a name
	const resets = new Set(); // names that are given another value
	const empties = new Set(); // what may be undefined, which an empty list can stand for
	const asks = new Set(); // and what is asked whether it is
	const join = (a, b) => {
		parent.set(find(a), find(b));
	};
	const keep = (x, reason) => {
		if (!why.has(x)) why.set(x, reason);
	};
	const result_of = (name) => `${name}()`;
	const param_of = (func, arg, n) => {
		const label = /^(\w+) = /.exec(arg)?.[1];
		const p = label ? func.params.find((x) => x.name === label) : func.params[n];
		return p && { id: `${func.name}.${p.name}`, value: label ? arg.slice(label.length + 3) : arg };
	};

	/** Follow a value to where it goes: into a group (`to`), or somewhere that keeps or reads it. */
	function flow(func, text, to) {
		const t = bare(text);
		if (t.startsWith("if ")) {
			for (const [text, is_value] of branches(t)) {
				if (!is_value) {
					rest(func, text.replace(/^if /, ""));
					continue;
				}
				const leaf = text;
				if (NAME.test(bare(leaf))) keep(`${func.name}.${bare(leaf)}`, "one of two");
				flow(func, leaf, to === NOWHERE ? undefined : to);
			}
			return;
		}
		if (NAME.test(t) && !/^(true|false|null)$/.test(t)) {
			if (!is_local(func, t)) keep(`${func.name}.${t}`, "a global");
			if (to && to !== NOWHERE) join(`${func.name}.${t}`, to);
			else keep(`${func.name}.${t}`, "used");
			return;
		}
		const c = call_of(t);
		if (c) return call(func, c, to);
		if (to && t === "0") return void empties.add(to);
		if (to) keep(to, `value ${t.slice(0, 40)}`);
		rest(func, t);
	}
	const rest = (func, text) =>
		parts(text, (kind, t) => {
			if (kind === "name") keep(`${func.name}.${t}`, "used");
			else call(func, call_of(t), undefined);
		});

	function call(func, { callee, args }, to) {
		const op = op_of(callee);
		const unused = to === NOWHERE;
		if (unused) to = undefined;
		if (op !== undefined) {
			const what = ops[op];
			if (op.endsWith("_or_none") && NAME.test(args[0])) asks.add(`${func.name}.${args[0]}`);
			if (op === "new") {
				if (to) makers.add(to);
				return;
			}
			if (op === "of_length" && to) makers.add(to);
			if (!what) {
				if (to && op !== "of_length") keep(to, callee);
				for (const a of args) flow(func, a, undefined);
				return;
			}
			args.forEach((a, n) => {
				const is_list = n === 0 || what.lists?.includes(n);
				if (!is_list) flow(func, a, undefined);
				else if (NAME.test(a)) {
					if (n === 0 && what.gives) {
						// It goes on as what this gives.
						if (!unused) keep(`${func.name}.${a}`, "given on");
					}
					if (n === 0 && what.changes) changed.add(`${func.name}.${a}`);
				} else if (n === 0 && what.gives) flow(func, a, to);
				else operand(func, a);
			});
			if (to && what.makes) makers.add(to);
			else if (to && !what.gives) keep(to, callee);
			return;
		}
		const target = funcs.get(callee);
		if (!target || target.twice) {
			if (to && MAKERS[callee] === pool) makers.add(to);
			else if (to) keep(to, callee);
			for (const a of args)
				flow(func, a.replace(/^\w+ = (?!=)/, "").replace(/^(ref|mv) /, ""), undefined);
			return;
		}
		const names = args.filter((a) => NAME.test(a));
		args.forEach((a, n) => {
			if (a.startsWith("ref ")) return keep(`${func.name}.${a.slice(4)}`, "ref");
			const p = param_of(target, a, n);
			if (!p) return flow(func, a, undefined);
			if (NAME.test(a) && names.filter((x) => x === a).length > 1) keep(p.id, "passed twice");
			if (NAME.test(p.value)) passes.push([`${func.name}.${p.value}`, p.id]);
			else fresh.add(p.id);
			flow(func, p.value, p.id);
		});
		for (const p of target.params) {
			// Left out: it has its default, which is no list.
			if (
				!p.is_optional ||
				args.some((a, n) => param_of(target, a, n)?.id === `${callee}.${p.name}`)
			)
				continue;
			fresh.add(`${callee}.${p.name}`);
			empties.add(`${callee}.${p.name}`);
		}
		if (to) join(result_of(callee), to);
		// It goes to the pool, where an empty list isn't `undefined`.
		else if (!unused) asks.add(result_of(callee));
	}
	/** A list that is only read where it is: a call's result, or one that something holds. */
	function operand(func, text) {
		const t = bare(text);
		const c = call_of(t);
		if (!c) return rest(func, t);
		const target = funcs.get(c.callee);
		if (target && !target.twice) call(func, c, `${result_of(c.callee)}`);
		else call(func, c, undefined);
	}

	const lists = new Set(); // names that some operation says are lists
	for (const func of funcs.values()) {
		if (func.twice) continue;
		for (const p of func.params)
			if (!p.is_int && p.name) keep(`${func.name}.${p.name}`, "not a plain parameter");
		if (func.result >= 0 && func.params[func.result].text !== "out int")
			keep(result_of(func.name), "result type");
		const locals = new Set();
		for (const [from, to] of statements(func.body)) {
			const t = func.body.slice(from, to).trim();
			if (t.startsWith("//")) continue;
			// What a function value uses, it may keep.
			const value_at = t.slice(1).search(/\) => |\bfunc \(/);
			if (value_at > 0)
				for (const m of t.slice(value_at).matchAll(/\b[a-z_]\w*\b/g))
					keep(`${func.name}.${m[0]}`, "in a function value");
			const decl = /^(const|var) (\w+) = /.exec(t);
			const set = /^(\w+) = /.exec(t);
			const back = /^return (?!$)/.exec(t);
			if (decl) {
				const id = `${func.name}.${decl[2]}`;
				if (locals.has(decl[2])) keep(id, "declared twice");
				locals.add(decl[2]);
				const value = t.slice(decl[0].length);
				if (is_unused(func, decl[2])) {
					const c = call_of(bare(value));
					if (c) call(func, c, NOWHERE);
					else rest(func, value);
				} else if (NAME.test(bare(value))) {
					keep(id, "another name");
					keep(`${func.name}.${bare(value)}`, "another name");
				} else flow(func, value, id);
			} else if (/^(const|var) \S+ (\w+) = /.test(t)) {
				// One with a type written out comes from a field or a runtime function.
				const [all, , name] = /^(const|var) \S+ (\w+) = /.exec(t);
				keep(`${func.name}.${name}`, "typed");
				locals.add(name);
				flow(func, t.slice(all.length), undefined);
			} else if (set) {
				resets.add(`${func.name}.${set[1]}`);
				const value = t.slice(set[0].length);
				if (!locals.has(set[1])) keep(`${func.name}.${set[1]}`, "a global");
				if (NAME.test(bare(value))) {
					keep(`${func.name}.${set[1]}`, "another name");
					keep(`${func.name}.${bare(value)}`, "another name");
				} else flow(func, value, `${func.name}.${set[1]}`);
			} else if (back || (!func.is_block && t.startsWith("=> "))) {
				const value = bare(back ? t.slice(7) : t.slice(3));
				if (func.params.some((p) => p.name === value))
					keep(result_of(func.name), "returns a parameter");
				flow(func, value, result_of(func.name));
			} else rest(func, t.replace(/^\} else /, ""));
			for (const m of t.matchAll(NAMED[pool])) lists.add(`${func.name}.${m[1]}`);
		}
	}
	// What is called or passed on from outside the functions.
	for (const text of outside)
		for (const m of text.matchAll(/\b[a-z_]\w*\b/g)) {
			const func = funcs.get(m[0]);
			if (!func) continue;
			keep(result_of(func.name), "outside");
			for (const p of func.params) keep(`${func.name}.${p.name}`, "outside");
		}
	for (let again = true; again;) {
		again = false;
		for (const [arg, param] of passes) {
			if (!changed.has(param) || changed.has(arg)) continue;
			changed.add(arg);
			again = true;
		}
	}
	for (const p of changed) {
		if (fresh.has(p)) keep(p, "changes what has no name");
		const [name, local] = p.split(".");
		if (resets.has(p) && funcs.get(name)?.params.some((x) => x.name === local))
			keep(p, "a parameter given another");
	}
	for (const p of resets) {
		const [name, local] = p.split(".");
		if (funcs.get(name)?.params.some((x) => x.name === local)) keep(p, "a parameter given another");
	}
	const groups = new Map();
	const add = (x) => {
		const r = find(x);
		if (!groups.has(r)) groups.set(r, { members: [], makes: false, why: undefined });
		return groups.get(r);
	};
	for (const x of new Set([...parent.keys(), ...parent.values(), ...lists, ...makers])) {
		const g = add(x);
		g.members.push(x);
		if (makers.has(x)) g.makes = true;
	}
	for (const [x, reason] of why) add(x).why ??= `${reason} (${x})`;
	for (const x of empties) add(x).may_be_empty = true;
	for (const x of asks) {
		const g = add(x);
		if (g.may_be_empty) g.why ??= `undefined (${x})`;
	}
	// The same names in both pools would be two kinds of list.
	for (const other of Object.keys(NAMED).filter((x) => x !== pool))
		for (const func of funcs.values())
			for (const m of func.body.matchAll(NAMED[other])) {
				const g = groups.get(find(`${func.name}.${m[1]}`));
				if (g) g.why ??= `in ${other} too (${func.name}.${m[1]})`;
			}
	const all = [...groups.values()].filter((g) => g.makes);
	const owned = all.filter((g) => !g.why);
	const names = new Set(owned.flatMap((g) => g.members));
	rewrite(made, funcs, names, changed, resets, pool, ops, op_of);
	return { groups: all, owned };
}

/** Write everything in `owned` as a `List<int>`, or a `Dict`. */
function rewrite(made, funcs, owned, changed, resets, pool, ops, op_of) {
	const is_text = pool === "strs";
	const is_dict = pool === "dicts";
	const TYPE = is_dict ? "Dict" : "List<int>";
	const [TO, SLICE, TAKE, FROM] = {
		ints: ["ints.to_list", "ints.slice_list", "ints.take_list", "ints.from_list"],
		strs: ["strs.places", "strs.slice_places", "strs.take_places", "strs.from_places"],
		dicts: ["dicts.to_dict", "", "", "dicts.from_dict"],
	}[pool];
	/** The function that does this to a list. */
	const doer = (op) =>
		op === "sort" || (is_text && op.endsWith("join")) ? `strs.${op}_places` : `list_${op}`;
	/** What fills a list up to an element set past its end: no string, or no number. */
	const gap = (op) => (is_text && op === "set" ? ["0"] : []);
	const edits = new Map();
	for (const func of funcs.values()) {
		if (func.twice) continue;
		const has = (name) => owned.has(`${func.name}.${name}`);
		const gives = owned.has(`${func.name}()`);
		const params = func.params.map((p, n) => {
			if (n === func.result) return gives ? `mv out ${TYPE}` : p.text;
			if (!has(p.name)) return p.text;
			return `${changed.has(`${func.name}.${p.name}`) ? "ref " : ""}${TYPE} ${p.name}`;
		});
		let body = "";
		let at = 0;
		for (const [from, to] of statements(func.body)) {
			const line = func.body.slice(from, to);
			body += func.body.slice(at, from) + statement(line);
			at = to;
		}
		body += func.body.slice(at);
		const is_changed = body !== func.body || params.some((p, n) => p !== func.params[n].text);
		if (!is_changed) continue;
		const list = edits.get(func.module) ?? [];
		const was = func.head.length + func.params.map((p) => p.text).join(", ").length + 1;
		list.push({ func, was, text: `${func.head}${params.join(", ")})${body}` });
		edits.set(func.module, list);

		function statement(line) {
			const tabs = /^\s*/.exec(line)[0];
			const t = line.slice(tabs.length);
			if (t.startsWith("//") || !t) return line;
			const decl = /^(const|var) (\w+) = /.exec(t);
			const set = /^(\w+) = /.exec(t);
			if (decl) {
				const value = t.slice(decl[0].length);
				if (is_unused(func, decl[2])) {
					const done = effect(bare(value));
					if (done) return tabs + done;
					const c = call_of(bare(value));
					if (c && owned.has(`${c.callee}()`)) return `${tabs}${decl[0]}${call(bare(value), true)}`;
				}
				if (!has(decl[2])) return `${tabs}${decl[0]}${plain(value)}`;
				const id = `${func.name}.${decl[2]}`;
				const kind = changed.has(id) || resets.has(id) ? "var" : "const";
				return `${tabs}${kind} ${decl[2]} = ${list_of(value)}`;
			}
			if (set)
				return `${tabs}${set[0]}${has(set[1]) ? list_of(t.slice(set[0].length)) : plain(t.slice(set[0].length))}`;
			const back = /^(return |=> )(?=.)/.exec(t);
			if (back && gives) {
				const value = t.slice(back[0].length);
				return `${tabs}${back[0]}${NAME.test(bare(value)) ? `mv ${bare(value)}` : list_of(value)}`;
			}
			const called = call_of(t);
			if (called && owned.has(`${called.callee}()`)) return `${tabs}${call(t, true)}`;
			const done = called && effect(t);
			return tabs + (done || plain(t));
		}
		/** A call whose result isn't used, when it changes an owned list. */
		function effect(t) {
			const c = call_of(t);
			if (!c || op_of(c.callee) === undefined || !has(c.args[0])) return undefined;
			if (is_dict) return dict_effect(c);
			const [list, ...args] = c.args;
			const op = c.callee.slice(5);
			const given = args.map((a, n) => item(op, n + 1, a));
			if (op === "push" || op === "with") return `${list}.push(${given[0]})`;
			if (op === "extend") return `list_extend(ref ${list}, ${list_from(args[0])})`;
			if (op === "splice")
				return `list_put(ref ${list}, ${plain(args[0])}, ${plain(args[1])}, ${list_from(args[2])})`;
			if (op === "insert_all")
				return `list_put(ref ${list}, ${plain(args[0])}, 0, ${list_from(args[1])})`;
			if (["set", "truncate", "insert", "remove", "reverse", "fill", "sort"].includes(op))
				return `${doer(op)}(${[`ref ${list}`, ...given, ...gap(op)].join(", ")})`;
			return undefined;
		}
		/** The same, for a map or set. */
		function dict_effect({ callee, args: [map, ...args] }) {
			const op = op_of(callee);
			if (!ops[op].changes) return undefined;
			if (!ops[op].gives) return op === "clear" ? `${map}.clear()` : undefined;
			const [name, given] = dict_change(op, args);
			return `${map}.${name}(${given.join(", ")})`;
		}
		/** The method that does what one of the pool's functions does, and what to give it. */
		function dict_change(op, args) {
			const kept = (text) => `strs.place(${plain(text)})`;
			if (op === "add_strs") return ["add_all", [list_in("strs", args[0])]];
			if (op === "add_ids") return ["add_all", [list_in("ints", args[0])]];
			const key = op.includes("_id") ? plain(args[0]) : kept(args[0]);
			if (op.startsWith("add")) return ["add_id", [key]];
			return ["set_id", [key, op.endsWith("_str") ? kept(args[1]) : plain(args[1])]];
		}
		/** An array of a pool, as a list. */
		function list_in(of, text) {
			const t = plain(text);
			const c = call_of(t);
			if (c?.callee === (of === "ints" ? "ints.from_list" : "strs.from_places")) return c.args[0];
			return `${of === "ints" ? "ints.to_list" : "strs.places"}(${t})`;
		}
		/** What a map or set is asked. */
		function dict_read(op, map, args) {
			const found = (text) => `strs.find_place(${plain(text)})`;
			const lists = { dict_keys: "strs.from_places", dict_strs: "strs.from_places" };
			if (op.startsWith("dict_"))
				return `${lists[op] ?? "ints.from_list"}(${map}.${/keys|_ids/.test(op) ? "key" : "value"}_list())`;
			switch (op) {
				case "size_or_none":
					return `${map}.size()`;
				case "key":
					return `strs.text(${map}.key_id(${plain(args[0])}))`;
				case "str":
					return `strs.text(${map}.value(${plain(args[0])}))`;
				case "str_id":
					return `strs.text(${map}.get_id(${plain(args[0])}))`;
				case "str_of":
					return `strs.text(${map}.get_id(${found(args[0])}))`;
				case "has":
				case "get":
				case "delete":
					return `${map}.${op}_id(${found(args[0])})`;
				case "number_of":
				case "tri_of":
					return `${map}.${op.slice(0, -3)}_id(${found(args[0])})`;
			}
			return `${map}.${op}(${args.map(plain).join(", ")})`;
		}
		/** An argument of an operation: a string goes in a list as its place. */
		function item(op, n, text) {
			if (!is_text || TEXTS[op] !== n) return plain(text);
			return `strs.${LOOKS_UP.has(op) ? "find_place" : "place"}(${plain(text)})`;
		}
		/** A text with each call in it rewritten. */
		function plain(text) {
			let out = "";
			let end = 0;
			parts(text, (kind, t, a, b) => {
				if (kind !== "call") return;
				out += text.slice(end, a) + call(t);
				end = b;
			});
			return out + text.slice(end);
		}
		/** Whether an operand is an owned list, or can be made as one. */
		function is_list(text) {
			const t = bare(text);
			if (NAME.test(t)) return has(t);
			if (t.startsWith("if "))
				return branches(t).every(([piece, value]) => !value || is_list(piece));
			const c = call_of(t);
			if (!c) return false;
			const op = op_of(c.callee);
			if (op === undefined) return owned.has(`${c.callee}()`);
			return op === "new" || !!ops[op]?.makes || (!!ops[op]?.gives && is_list(c.args[0]));
		}
		function list_from(text) {
			return is_list(text) ? list_of(text) : `${TO}(${plain(text)})`;
		}
		/** An expression that gives a list, as one. */
		function list_of(text) {
			const t = bare(text);
			if (t === "0") return `${TYPE}()`;
			if (NAME.test(t)) return t;
			if (t.startsWith("if ")) return each_leaf(t);
			const c = call_of(t);
			if (!c) throw new Error(`${func.name}: no list in ${t}`);
			const { callee, args } = c;
			const op = op_of(callee);
			if (op === undefined) return MAKERS[callee] === pool ? `${TAKE}(${call(t)})` : call(t, true);
			if (op === "new") return `${TYPE}()`;
			if (is_dict) {
				if (op === "duplicate") {
					if (has(args[0])) return `${args[0]}.duplicate()`;
					return is_list(args[0]) ? list_of(args[0]) : `${TO}(${plain(args[0])})`;
				}
				if (!ops[op]?.gives) throw new Error(`${func.name}: ${op} gives no map`);
				const [name, given] = dict_change(op, args.slice(1));
				const made = { set_id: "dict_with", add_id: "dict_plus", add_all: "dict_plus_all" }[name];
				return `${made}(${[list_of(args[0]), ...given].join(", ")})`;
			}
			const more = args.slice(1).map((a, n) => item(op, n + 1, a));
			if (op === "with") {
				const base = list_of(args[0]);
				if (base === "List<int>()") return `list_of(${more[0]})`;
				if (base.startsWith("list_of(")) return `${base.slice(0, -1)}, ${more[0]})`;
				return `list_with(${base}, ${more[0]})`;
			}
			if (op === "extend") return `list_joined(${list_of(args[0])}, ${list_from(args[1])})`;
			if (op === "reverse" || op === "fill" || op === "sort")
				return `${doer(op).replace(/\w+$/, (name) => name.replace(/^(list_)?/, "$1made_"))}(${[list_of(args[0]), ...more].join(", ")})`;
			if (op === "duplicate") return is_list(args[0]) ? copy(args[0]) : `${TO}(${plain(args[0])})`;
			if (op === "slice")
				return is_list(args[0])
					? `list_slice(${[list_of(args[0]), ...more].join(", ")})`
					: `${SLICE}(${args.map(plain).join(", ")})`;
			if (op === "concat")
				return `list_joined(${is_list(args[0]) ? copy(args[0]) : `${TO}(${plain(args[0])})`}, ${list_from(args[1])})`;
			if (op === "splice" && is_list(args[0]))
				return `list_splice(ref ${args[0]}, ${plain(args[1])}, ${plain(args[2])}, ${list_from(args[3])})`;
			return `${TAKE}(${call(t)})`;
		}
		function copy(text) {
			return NAME.test(bare(text)) ? `${bare(text)}.copy()` : list_of(text);
		}
		function each_leaf(t) {
			return branches(t)
				.map(([piece, is_value]) => (is_value ? list_of(piece) : plain(piece)))
				.join("");
		}
		/** A call, whose list goes to the pool unless something here will own it. */
		function call(t, is_owned) {
			const { callee, args } = call_of(t);
			if (!is_owned && owned.has(`${callee}()`)) return `${FROM}(${call(t, true)})`;
			const op = op_of(callee);
			if (op !== undefined) {
				const what = ops[op];
				if (what && !what.gives && is_list(args[0])) {
					const list = list_of(args[0]);
					if (is_dict)
						return what.makes ? `${FROM}(${list_of(t)})` : dict_read(op, list, args.slice(1));
					const more = args.slice(1).map((a, n) => item(op, n + 1, a));
					if (is_text && GIVES_TEXT.has(op)) {
						const is_kept = op === "at" || op === "last";
						if (!is_kept && !NAME.test(list)) throw new Error(`${func.name}: ${op} on ${list}`);
						const got =
							op === "at"
								? `${list}.at_or(${more[0]}, 0)`
								: `list_${op}(${is_kept ? "" : "ref "}${list})`;
						return `strs.text(${got})${is_kept ? "" : ".copy()"}`;
					}
					if (op === "at") return `${list}.at_or(${more[0]}, 0)`;
					if (op === "number_at") return `${list}.at_or(${more[0]}, NO_INT)`;
					if (op === "length" || op === "length_or_none") return `${list}.length`;
					if (op === "includes") return `${list}.contains(${more[0]})`;
					if (op === "push") return `${list}.push(${more[0]})`;
					if (what.makes) return `${FROM}(${list_of(t)})`;
					if (what.changes && !NAME.test(list)) {
						// Nothing else will see the change.
						if (op === "pop" || op === "pop_number")
							return `list_${op.replace("pop", "last")}(${list})`;
						throw new Error(`${func.name}: ${op} on ${list}`);
					}
					return `${doer(op)}(${[`${what.changes ? "ref " : ""}${list}`, ...more, ...gap(op)].join(", ")})`;
				}
				return `${callee}(${args
					.map((a, n) =>
						n > 0 && what?.lists?.includes(n) && is_list(a) && !a.startsWith(`${pool}.`)
							? `${FROM}(${list_of(a)})`
							: plain(a),
					)
					.join(", ")})`;
			}
			if (is_dict && UNPOOLS.has(callee)) {
				// To the pool and back: what was made is a list as it is.
				const pooled = plain(args[0]);
				const c = call_of(pooled);
				const is_back = c?.callee === "ints.from_list" || c?.callee === "strs.from_places";
				if (is_back && callee.endsWith(".duplicate")) return pooled;
				if (is_back && !/^(\w+$|if )/.test(c.args[0])) return c.args[0];
				return `${callee}(${pooled})`;
			}
			const target = funcs.get(callee);
			if (!target || target.twice) return `${callee}(${args.map(plain).join(", ")})`;
			const made = args.map((a, n) => {
				if (a.startsWith("ref ")) return a;
				const label = /^(\w+) = /.exec(a);
				const p = label ? label[1] : target.params[n]?.name;
				const value = label ? a.slice(label[0].length) : a;
				if (!owned.has(`${callee}.${p}`)) return `${label?.[0] ?? ""}${plain(value)}`;
				return `${label?.[0] ?? ""}${changed.has(`${callee}.${p}`) ? "ref " : ""}${list_of(value)}`;
			});
			for (const p of target.params)
				if (p.is_optional && owned.has(`${callee}.${p.name}`))
					if (!args.some((a, n) => (/^(\w+) = /.exec(a)?.[1] ?? target.params[n]?.name) === p.name))
						made.push(`${p.name} = ${TYPE}()`);
			return `${callee}(${made.join(", ")})`;
		}
	}
	for (const [module, list] of edits) {
		let text = made.get(module);
		for (const { func, was, text: now } of list.reverse())
			text = text.slice(0, func.at) + now + text.slice(func.at + was + func.body.length);
		made.set(module, text);
	}
}

if (process.argv[1]?.endsWith("own.mjs")) {
	const fs = await import("node:fs");
	const made = new Map(
		fs.readdirSync(process.argv[2]).filter((f) => f.endsWith(".nm"))
			.map((f) => [f.slice(0, -3), fs.readFileSync(`${process.argv[2]}/${f}`, "utf8")]),
	); // prettier-ignore
	const pool = process.argv[4] ?? "ints";
	if (pool !== "ints") own(made);
	if (pool === "dicts") own(made, "strs");
	const { groups, owned } = own(made, pool);
	const reasons = {};
	for (const g of groups)
		if (g.why) {
			const r = g.why.replace(/ \(.*/, "").replace(/^(value|result in|\w+\.) .*/, "$1");
			reasons[r] = (reasons[r] ?? 0) + 1;
		}
	console.log(`${groups.length} groups make a list, ${owned.length} can be owned`);
	console.log(`${owned.reduce((n, g) => n + g.members.length, 0)} names in those`);
	console.log(Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 30)); // prettier-ignore
	const shown = process.argv[3];
	if (shown) for (const g of groups.filter((g) => (shown === "owned" ? !g.why : g.why?.includes(shown))).slice(0, 25))
		console.log(g.why ?? "", g.members.slice(0, 6).join(" ")); // prettier-ignore
}
