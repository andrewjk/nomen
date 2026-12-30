// Free the arrays, maps and sets that never leave the function that made them.
//
// JavaScript's collector does this for the original. Here each is a handle into
// a pool, so without help they all stay until the program ends. An array is
// freed at the end of its block when it was made there and every use of it is
// one that keeps no hold of it: a call that only reads or changes it, or a
// comparison with 0. Whatever isn't recognised counts as keeping it.
//
// Works on the translated text, where a statement is a line.
import { each_call, leaves, line_end, past, split } from "./copies.mjs";

/**
 * What the runtime's functions do with the arrays they are given: which
 * arguments they keep, which one they return, and what they make.
 */
export const RUNTIME = new Map();
const says = (names, what) => {
	for (const n of names.split(" ")) RUNTIME.set(n, { keeps: [], ...what });
};
says("ints.at ints.length ints.length_or_none ints.number_at ints.last ints.last_number", {});
says("ints.pop ints.pop_number ints.truncate ints.remove ints.shift ints.bump ints.join", {});
says("ints.insert_all ints.replace_with ints.index_of ints.last_index_of ints.includes", {});
says("ints.push", { keeps: [1] });
says("ints.set ints.insert ints.keep", { keeps: [2] });
says("ints.with ints.fill", { keeps: [1], gives: 0 });
says("ints.extend ints.reverse", { gives: 0 });
says("ints.new ints.concat ints.duplicate ints.slice ints.splice index_range", { makes: "ints" });
says("ints.of_length", { keeps: [1], makes: "ints" });
says("ints_max ints_min ints.to_list ints.slice_list", {});
says("ints.from_list", { makes: "ints" });
says("strs.from_places", { makes: "strs" });
says("dicts.to_dict", {});
says("dicts.from_dict", { makes: "dicts" });
says("strs.push_place strs.set_place strs.place_at strs.index_of_place strs.includes_place", {});
says("strs.at strs.length strs.length_or_none strs.last strs.set strs.push strs.pop", {});
says("strs.truncate strs.remove strs.insert strs.insert_all strs.shift strs.index_of", {});
says(
	"strs.last_index_of strs.includes strs.keep strs.join strs.places strs.slice_places match_index",
	{},
);
says("strs.with_place strs.with strs.extend strs.reverse strs.fill strs.sort", { gives: 0 });
says("strs.new strs.of_length strs.splice strs.concat strs.duplicate strs.slice", {
	makes: "strs",
});
says("regexes.exec regexes.match regexes.split text_split text_chars", { makes: "strs" });
says("regexes.match_all", { makes: "ints" });
says("dicts.size dicts.size_or_none dicts.has_id dicts.has", {});
says("dicts.add dicts.set_str", { gives: 0 });
says("dicts.get_id dicts.get dicts.number_id dicts.number_of dicts.str_id dicts.str_of", {});
says("dicts.delete_id dicts.delete dicts.clear dicts.tri_id dicts.tri_of dicts.next", {});
says("dicts.key_id dicts.key dicts.is_set dicts.value dicts.number dicts.str", {});
says("dicts.add_id dicts.set_id_str", { keeps: [1], gives: 0 });
says("dicts.set", { keeps: [2], gives: 0 });
says("dicts.set_id", { keeps: [1, 2], gives: 0 });
says("dicts.new dicts.duplicate", { makes: "dicts" });
says("dict_keys dict_strs object_keys", { makes: "strs" });
says("dict_ids dict_values", { makes: "ints" });
says("add_strs add_ids add_dict", { gives: 0 });
says("mixed.items", { makes: "ints" });

const LEASE = { ints: "LentInts", strs: "LentStrs", dicts: "LentDict" };
const NAME = /^[a-zA-Z_]\w*$/;

/** The function a text calls, when it is one call and nothing else. */
function call_of(text) {
	let t = text.trim();
	while (t.startsWith("(") && past(t, 0) === t.length && !t.startsWith("(if ")) {
		t = t.slice(1, -1).trim();
	}
	const m = /^([a-zA-Z_][\w.]*)\(/.exec(t);
	if (!m || past(t, m[0].length - 1) !== t.length) return undefined;
	return { name: m[1], args: split(t.slice(m[0].length, -1)).map((a) => a.trim()) };
}

/** A value with each one it may give changed: those of `(if a -> b else -> c)`, or all of it. */
function map_leaves(text, on) {
	const t = text.trim();
	if (!t.startsWith("(if ") || past(t, 0) !== t.length) return on(t);
	let out = "";
	let start = 0;
	let is_value = false;
	const end = t.length - 1;
	for (let i = 1; i < end;) {
		if (t.startsWith("-> ", i)) {
			i += 3;
			out += t.slice(start, i);
			start = i;
			is_value = true;
		} else if (is_value && t.startsWith(" else ", i)) {
			out += map_leaves(t.slice(start, i), on);
			start = i;
			is_value = false;
			i += 6;
		} else if ("([{\"'".includes(t[i])) i = past(t, i);
		else i++;
	}
	return `${out}${map_leaves(t.slice(start, end), on)})`;
}

/** Each statement line of a body: a string or bracket may run over several. */
function* statements(body) {
	let start = 0;
	let depth_end = 0;
	for (let i = 0; i <= body.length; i++) {
		if (i < depth_end) continue;
		const c = body[i];
		if (c === "\n" || c === undefined) {
			yield { text: body.slice(start, i), at: start, end: i };
			start = i + 1;
		} else if (c === "/" && body[i + 1] === "/") {
			i = line_end(body, i) - 1;
		} else if (c === '"' || c === "'" || c === "(" || c === "[") {
			i = past(body, i) - 1;
		}
	}
}

/** The names in a text outside its strings, but for those the callbacks take. */
function scan(text, on_call, on_name) {
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (text.startsWith("//", i)) i = line_end(text, i);
		else if (c === "'") i = past(text, i);
		else if (c === '"') {
			const end = past(text, i);
			for (let at = i + 1; at < end - 1;) {
				if (text[at] === "\\" && text[at + 1] === "{") {
					const close = past(text, at + 1);
					scan(text.slice(at + 2, close - 1), on_call, on_name);
					at = close;
				} else at += text[at] === "\\" ? 2 : 1;
			}
			i = end;
		} else if (/[a-zA-Z_]/.test(c)) {
			const m = /^[\w.]+/.exec(text.slice(i, i + 200))[0];
			const next = i + m.length;
			if (text[next] === "(" && /\w$/.test(m) && !/^(if|while|switch|case|return)$/.test(m)) {
				const end = past(text, next);
				const args = split(text.slice(next + 1, end - 1));
				const root = m.split(".")[0];
				if (m.includes(".")) on_name(root, "root");
				args.forEach((arg, n) => {
					const a = arg.trim();
					const label = /^(\w+) = /.exec(a)?.[1];
					const value = label ? a.slice(label.length + 3) : a;
					if (NAME.test(value)) on_call(value, m, label ?? n, args);
					else if (/^ref \w+$/.test(value)) on_call(value.slice(4), m, n, args, true);
					else scan(value, on_call, on_name);
				});
				i = end;
			} else {
				const same =
					/^ [!=]= /.test(text.slice(next, next + 4)) ||
					/[!=]= $/.test(text.slice(Math.max(0, i - 4), i));
				// One of the values a conditional may give.
				const leaf =
					text.slice(i - 3, i) === "-> " && /^( else |\))/.test(text.slice(next, next + 6));
				if (!same) on_name(m.split(".")[0], "name", leaf && !m.includes(".") ? text : undefined);
				i = next;
			}
		} else if (/[0-9]/.test(c)) i += /^[\w.]+/.exec(text.slice(i))[0].length;
		else if (c === ".") {
			// A field or method of what came before; its arguments still count.
			const m = /^\.\w*/.exec(text.slice(i, i + 200))[0];
			i += m.length;
			if (text[i] === "(") {
				const end = past(text, i);
				scan(text.slice(i + 1, end - 1), on_call, on_name);
				i = end;
			}
		} else i++;
	}
}

export function lend(made) {
	const funcs = new Map();
	const chunks = [];
	for (const [module, text] of made) {
		if (["shared", "mixed", "regexes", "text", "big"].includes(module)) continue;
		let at = 0;
		for (const chunk of text.split(/^(?=(?:pub )?func )/m)) {
			const head = /^(?:pub )?func (\w+) = \(/.exec(chunk);
			if (head) {
				const close = past(chunk, head[0].length - 1);
				const params = split(chunk.slice(head[0].length, close - 1)).map((p) => p.trim());
				const names = params
					.filter((p) => p && !/^(ref )?out /.test(p))
					.map((p) => /(\w+)$/.exec(p.split(" = ")[0])?.[1]);
				// The body only: what follows it is the next declaration.
				const end = chunk.startsWith(" {", close) ? past(chunk, close + 1) : line_end(chunk, close);
				const func = {
					module,
					name: head[1],
					names,
					keeps: new Set(),
					at: at + close,
					body: chunk.slice(close, end),
				};
				read(func);
				if (funcs.has(head[1])) func.twice = funcs.get(head[1]).twice = true;
				funcs.set(head[1], func);
				chunks.push(func);
			}
			at += chunk.length;
		}
	}

	/** Note every use of each name, and what each local is given. */
	function read(func) {
		func.uses = new Map(); // name -> [{ callee, arg }]
		func.loose = new Set(); // names used in some other way
		func.reset = new Set(); // names assigned to
		func.gives = []; // what each `return` gives
		func.locals = new Map(); // name -> { kind, values, at }
		// `const made = list`: a sort's other name for what it was given.
		const other = /\n\tconst (made) = (\w+)\n/.exec(func.body);
		const real = (name) => (other && name === other[1] ? other[2] : name);
		for (const s of statements(func.body)) {
			const t = s.text.trim();
			let rest = t;
			const decl = /^(const|var) (\w+) = /.exec(t);
			const set = /^(\w+) = /.exec(t);
			const back = /^return (.+)$/s.exec(t);
			let bare = false;
			if (decl && other && t === other[0].trim()) continue;
			if (decl) {
				rest = t.slice(decl[0].length);
				bare = true;
				if (func.locals.has(decl[2])) func.loose.add(decl[2]);
				else func.locals.set(decl[2], { kind: decl[1], values: [rest], end: s.end });
			} else if (set) {
				rest = t.slice(set[0].length);
				const local = func.locals.get(set[1]);
				func.reset.add(set[1]);
				if (local) local.values.push(rest);
				else func.loose.add(set[1]);
			} else if (back) {
				func.gives.push(real(back[1]));
				if (NAME.test(back[1])) continue;
				rest = back[1];
			}
			scan(
				rest,
				(used, callee, arg, args, by_ref) => {
					const name = real(used);
					if (by_ref) {
						const local = func.locals.get(name);
						if (callee === "keep" && arg === 0 && local) local.values.push(args[1].trim());
						else func.loose.add(name);
						return;
					}
					const list = func.uses.get(name);
					// What it returns goes nowhere if the name it is given has no use.
					const use = { callee, arg, given: bare && call_of(rest)?.name === callee && decl[2] };
					if (list) list.push(use);
					else func.uses.set(name, [use]);
				},
				(name, _, text) => {
					// `const x = if a -> b else -> name`: another name for it.
					if (decl?.[1] !== "const" || text !== rest) func.loose.add(real(name));
					else {
						const use = { alias: decl[2], of: real(name) };
						func.uses.set(real(name), [...(func.uses.get(real(name)) ?? []), use]);
					}
				},
			);
		}
	}

	const does = (callee) => {
		const known = RUNTIME.get(callee);
		if (known) return known;
		const func = funcs.get(callee);
		return func && !func.twice ? func : undefined;
	};
	/** Whether a use leaves nothing holding the array. */
	const harmless = (use, func) => {
		if (use.alias) {
			// Not if the name is given something else while the alias still has this.
			if (func.reset.has(use.of) || func.gives.includes(use.alias)) return false;
			return stays(func, use.alias);
		}
		const bare = use.given && !func.loose.has(use.given) && !func.uses.has(use.given);
		const to = does(use.callee);
		if (!to) return false;
		if (to.names) {
			if (bare && to.passes !== undefined && to.passes === use.arg) return true;
			const name = typeof use.arg === "number" ? to.names[use.arg] : use.arg;
			return name !== undefined && !to.keeps.has(name);
		}
		if (typeof use.arg !== "number" || to.keeps.includes(use.arg)) return false;
		return to.gives !== use.arg || bare;
	};
	const stays = (func, name) =>
		!func.loose.has(name) && (func.uses.get(name) ?? []).every((use) => harmless(use, func));

	// Which parameters each function keeps, from the callees up.
	for (let again = true; again;) {
		again = false;
		for (const func of chunks) {
			for (const p of func.names) {
				if (func.keeps.has(p)) continue;
				if (stays(func, p) && !func.gives.includes(p)) continue;
				func.keeps.add(p);
				again = true;
			}
		}
	}

	// A function that only ever returns the array it was given, as a sort does.
	for (const func of chunks) {
		const at = func.names.indexOf(func.gives[0]);
		if (at < 0 || func.gives.some((g) => g !== func.gives[0])) continue;
		if (stays(func, func.gives[0]) && !func.locals.has(func.gives[0])) func.passes = at;
	}

	/** What an expression makes: "ints", "strs" or "dicts", "none" for 0. */
	const makes = (text) => {
		const parts = leaves(text.trim());
		if (parts.length > 1) return join(parts.map(makes));
		if (/^0$/.test(text.trim())) return "none";
		const call = call_of(text);
		if (!call) return undefined;
		const to = does(call.name);
		if (!to) return undefined;
		if (to.gives !== undefined && !to.names) return makes(call.args[to.gives]);
		if (to.passes !== undefined) return makes(call.args[to.passes]);
		return to.makes;
	};
	const join = (kinds) => {
		const real = [...new Set(kinds)].filter((k) => k !== "none");
		return real.length === 1 ? real[0] : real.length ? undefined : "none";
	};
	const makes_of = (func, name) => {
		const local = func.locals.get(name);
		if (!local || func.names.includes(name) || !stays(func, name)) return undefined;
		return join(local.values.map(makes));
	};
	for (let again = true; again;) {
		again = false;
		for (const func of chunks) {
			if (func.makes || !func.gives.length) continue;
			const kind = join(func.gives.map((g) => (NAME.test(g) ? makes_of(func, g) : makes(g))));
			if (!kind || kind === "none") continue;
			func.makes = kind;
			again = true;
		}
	}

	let count = 0;
	const edits = new Map();
	for (const func of chunks) {
		const body = rewrite(func);
		if (body === func.body) continue;
		const list = edits.get(func.module) ?? [];
		list.push({ at: func.at, length: func.body.length, body });
		edits.set(func.module, list);
	}
	for (const [module, list] of edits) {
		let text = made.get(module);
		for (const e of list.reverse()) {
			text = text.slice(0, e.at) + e.body + text.slice(e.at + e.length);
		}
		made.set(module, text);
	}
	return { count, funcs, chunks, makes_of };

	function rewrite(func) {
		const kinds = new Map();
		for (const name of func.locals.keys()) {
			const kind = makes_of(func, name);
			if (kind && kind !== "none" && !/^unused\d*$/.test(name)) kinds.set(name, kind);
		}
		let briefs = 0;
		let out = "";
		let at = 0;
		for (const s of statements(func.body)) {
			const tabs = /^\t*/.exec(s.text)[0];
			const t = s.text.slice(tabs.length);
			const before = [];
			// A `case` can't have a statement in front of it.
			const can_hold = !/^(case |\}|\/\/|=)/.test(t) && s.at > 0;
			/** Hold what a value makes, when it may give something else instead: `list ?? []`. */
			const hold_some = (value) =>
				map_leaves(value, (leaf) => {
					const items = /^mixed\.items_of\((\w+)\)$/.exec(leaf)?.[1];
					const kind = items ? "ints" : makes(leaf);
					if (!kind || kind === "none") return leaf;
					const brief = `brief${++briefs}`;
					before.push(`var ${brief} = ${LEASE[kind]}(id = 0)`);
					count++;
					const held = `${brief}.hold(${leaf})`;
					return items ? `(if mixed.has_items(${items}) -> ${leaf} else -> ${held})` : held;
				});
			let line = each_call(t, (callee, args) => {
				const name = /^ref (\w+)$/.exec(args[0]?.trim() ?? "")?.[1];
				if (callee === "keep" && kinds.has(name)) {
					// The match of the last round goes when the next one comes.
					count++;
					return [args[0], ` ${kinds.get(name)}.renew(${name}, ${args[1].trim()})`];
				}
				if (!can_hold) return args;
				return args.map((arg, n) => {
					const value = arg.trim();
					if (!value.endsWith(")") || !harmless({ callee, arg: n })) return arg;
					const kind = makes(value);
					if (!kind) return `${/^\s*/.exec(arg)[0]}${hold_some(value)}`;
					if (kind === "none") return arg;
					const brief = `brief${++briefs}`;
					before.push(`var ${brief} = ${LEASE[kind]}(id = 0)`);
					count++;
					return `${/^\s*/.exec(arg)[0]}${brief}.hold(${value})`;
				});
			});
			const decl = /^(const|var) (\w+) = /.exec(t);
			const set = /^(\w+) = /.exec(t)?.[1];
			if (kinds.has(set)) {
				line = `${set} = ${kinds.get(set)}.renew(${set}, ${line.slice(set.length + 3)})`;
				count++;
			}
			let after = "";
			if (
				decl?.[1] === "const" &&
				can_hold &&
				makes_of(func, decl[2]) === undefined &&
				func.locals.get(decl[2])?.values.length === 1 &&
				!func.gives.includes(decl[2]) &&
				!func.names.includes(decl[2]) &&
				stays(func, decl[2])
			)
				line = `${decl[0]}${hold_some(line.slice(decl[0].length))}`;
			if (decl?.[1] === "const" && kinds.has(decl[2]) && !func.gives.includes(decl[2])) {
				after = `\n${tabs}const lent_${decl[2]} = ${LEASE[kinds.get(decl[2])]}(id = ${decl[2]})`;
				count++;
			}
			out += func.body.slice(at, s.at);
			for (const b of before) out += `${tabs}${b}\n`;
			out += tabs + line + after;
			at = s.end;
		}
		return out + func.body.slice(at);
	}
}
