// Keep names as numbers.
//
// JavaScript engines keep one copy of each short string, so passing, storing
// and comparing a name costs them nothing. Here a `string` field is a block of
// memory of its own in every record. So the string fields of records become
// the string's place in `strs` (0 is `undefined`, 1 is ""), and so do the keys
// and values of maps, and the parameters and locals that are only stored,
// looked up and compared. A literal's place is a constant: `N_value`.
//
// Works on the translated text, after `lend.mjs`:
//
//   strs.text(E)          the string at a place, wherever one is wanted
//   strs.place(X)         the place of any string, keeping it if it's new
//   strs.find_place(X)    the same for a lookup: -1 if it isn't kept at all
import { line_end, past, split } from "./copies.mjs";

/** Fields that hold whole texts, or that grow: a copy of each would stay forever. */
const LONG =
	/^(code|source|text|content|headers|companion|asm|body|output|data|input|temp|indent|message|scope_text|file_scope_c|vtable_data|function_data|nested_functions|library_code|\w+_definitions|c_runtime_defs|system_file_scope_code|source_map|replacement|rest|line)_?$/;
const NAMES_ONLY = new Set(["Node", "NodeShared", "NodeExtra", "Type", "Token"]);

/** What each string argument of a runtime function becomes: [index, how], and the new name. */
const RULES = new Map(
	Object.entries({
		"dicts.has": ["dicts.has_id", [1, "find"]],
		"dicts.get": ["dicts.get_id", [1, "find"]],
		"dicts.number_of": ["dicts.number_id", [1, "find"]],
		"dicts.tri_of": ["dicts.tri_id", [1, "find"]],
		"dicts.delete": ["dicts.delete_id", [1, "find"]],
		"dicts.add": ["dicts.add_id", [1, "keep"]],
		"dicts.set": ["dicts.set_id", [1, "keep"]],
		"dicts.set_str": ["dicts.set_id", [1, "keep"], [2, "keep"]],
		"dicts.set_id_str": ["dicts.set_id", [2, "keep"]],
		"mixed.text": ["mixed.text_at", [0, "keep"]],
		"mixed.says": ["mixed.says_at", [1, "find"]],
		"mixed.entry": ["mixed.entry", [1, "find"]],
		"mixed.put": ["mixed.put", [1, "keep"]],
	}),
);
/** The same where it only pays if the argument has a place already. */
const CHEAP = new Map(
	Object.entries({
		"strs.push": ["strs.push_place", 1, "keep"],
		"strs.with": ["strs.with_place", 1, "keep"],
		"strs.set": ["strs.set_place", 2, "keep"],
		"strs.index_of": ["strs.index_of_place", 1, "find"],
		"strs.includes": ["strs.includes_place", 1, "find"],
		has_text: ["has_name", 0],
	}),
);
/** Functions that gave a string out of a map or an untyped value. */
const SOURCES = new Map(
	Object.entries({
		"dicts.key": "dicts.key_id",
		"dicts.str": "dicts.value",
		"dicts.str_id": "dicts.get_id",
		"mixed.as_text": "mixed.text_place",
		"mixed.kind": "mixed.kind_at",
	}),
);

/** `text` with its comments and strings blanked, but for what they interpolate. */
function mask(text) {
	const out = [];
	let from = 0;
	const blank = (a, b) => {
		out.push(text.slice(from, a), " ".repeat(b - a));
		from = b;
	};
	const walk = (i, end) => {
		while (i < end) {
			const c = text[i];
			if (c === "/" && text[i + 1] === "/") {
				const to = Math.min(line_end(text, i), end);
				blank(i, to);
				i = to;
			} else if (c === "/" && text[i + 1] === "*") {
				const to = text.indexOf("*/", i) + 2;
				blank(i, to);
				i = to;
			} else if (c === "'") {
				const to = past(text, i);
				blank(i, to);
				i = to;
			} else if (c === '"') {
				const to = past(text, i);
				let start = i;
				for (let at = i + 1; at < to - 1;) {
					if (text[at] === "\\" && text[at + 1] === "{") {
						const close = past(text, at + 1);
						blank(start, at + 2);
						walk(at + 2, close - 1);
						start = close - 1;
						at = close;
					} else at += text[at] === "\\" ? 2 : 1;
				}
				blank(start, to);
				i = to;
			} else i++;
		}
	};
	walk(0, text.length);
	out.push(text.slice(from));
	return out.join("");
}

export function intern(made) {
	const places = new Map(); // a literal as written, quotes and all -> its place
	const names = new Map(); // -> its constant
	const constant = (literal) => {
		if (literal === '""') return "1";
		if (!places.has(literal)) {
			const place = places.size + 2;
			const word = literal.slice(1, -1);
			const taken = new Set(names.values());
			const name = /^\w+$/.test(word) ? `N_${word}` : `N_${place}`;
			places.set(literal, place);
			names.set(literal, taken.has(name) ? `N_${place}_` : name);
		}
		return names.get(literal);
	};

	// Which fields: those of the records in `records.nm`, by pool.
	const pools = new Map(); // pool -> Set of fields
	const all = [...made.values()].join("\n");
	const grows = new Set(
		[...all.matchAll(/\b(\w+_pool)\.edit\([^\n]*?\)\.(\w+) \+= /g)].map((m) => `${m[1]}.${m[2]}`),
	);
	{
		const text = made.get("records");
		const pool_of = new Map();
		for (const m of text.matchAll(/^pub var (?:Pool<(\w+)>|(\w+)Pool) (\w+_pool) =/gm))
			pool_of.set(m[1] ?? m[2], m[3]);
		made.set(
			"records",
			text.replace(/^pub mv struct (\w+) \{\n([\s\S]*?)^\}/gm, (whole, rec, body) => {
				const pool = pool_of.get(rec);
				if (!pool) return whole;
				const fields = new Set();
				const done = body.replace(/^\tpub mv (\w+) = "\\t\\tundefined"$/gm, (line, field) => {
					const node = NAMES_ONLY.has(rec) || rec.endsWith("NodePart");
					if (grows.has(`${pool}.${field}`) || (!node && LONG.test(field))) return line;
					fields.add(field);
					return `\tpub var ${field} = 0`;
				});
				pools.set(pool, fields);
				return `pub mv struct ${rec} {\n${done}}`;
			}),
		);
	}

	// (A record's list of keys borrows it.)
	made.set(
		"records",
		made
			.get("records")
			.replace(/ref seen = (\w+)\.edit\(id\)\n(?:\t\t.*\n)*/g, (block, pool) =>
				block.replace(/seen\.(\w+) != NO_STR/g, (test, field) =>
					pools.get(pool)?.has(field) ? `seen.${field} != 0` : test,
				),
			),
	);

	const literal_at = (text, i) => {
		if (text[i] !== '"') return undefined;
		const end = past(text, i);
		const literal = text.slice(i, end);
		return /(?<!\\)(?:\\\\)*\\\{/.test(literal) ? undefined : literal;
	};
	const whole_call = (text, name) =>
		text.startsWith(`${name}(`) && past(text, name.length) === text.length
			? text.slice(name.length + 1, -1)
			: undefined;
	/** The place of a string that has one already, or undefined. */
	const cheap = (value) => {
		let v = value.trim();
		if (v.endsWith(".copy()")) v = v.slice(0, -7);
		if (v === "NO_STR") return "0";
		if (literal_at(v, 0) === v) return v === '"\\t\\tundefined"' ? "0" : constant(v);
		const place = whole_call(v, "strs.text");
		if (place !== undefined) return place;
		const at = whole_call(v, "strs.at");
		if (at !== undefined) return `strs.place_at(${at})`;
		return undefined;
	};
	/** An `if` between values, with `each` done to every value it may give. */
	const each_side = (value, each) => {
		const v = value.trim();
		const inner = v.startsWith("(if ") && past(v, 0) === v.length ? v.slice(1, -1) : v;
		if (!inner.startsWith("if ")) return undefined;
		const parts = [];
		let depth = 0;
		for (let i = 0; i < inner.length;) {
			if (inner.startsWith("-> ", i) && !depth) {
				parts.push({ at: i + 3 });
				i += 3;
			} else if (inner.startsWith(" else -> ", i) && parts.length === 1) {
				parts[0].end = i;
				i += 6;
			} else if ("([{\"'".includes(inner[i])) i = past(inner, i);
			else i++;
		}
		if (parts.length !== 2) return undefined;
		const [a, b] = parts;
		const sides = [inner.slice(a.at, a.end), inner.slice(b.at)].map(each);
		if (sides.some((x) => x === undefined)) return undefined;
		return `(${inner.slice(0, a.at)}${sides[0]} else -> ${sides[1]})`;
	};
	const to_place = (value, how) => {
		const known = cheap(value);
		if (known !== undefined) return known;
		let v = value.trim();
		const sides = each_side(v, (x) => to_place(x, how));
		if (sides) return sides;
		if (v.endsWith(".copy()") && !v.startsWith("if ")) v = v.slice(0, -7);
		return how === "find" ? `strs.find_place(${v})` : `strs.place(${v})`;
	};
	const cheap_place = (value) => cheap(value) ?? each_side(value, cheap_place);

	/** The end of the statement that `i` is in. */
	const statement_end = (text, i) => {
		while (i < text.length && text[i] !== "\n")
			i = "([{\"'".includes(text[i]) ? past(text, i) : i + 1;
		return i;
	};

	// The functions with string parameters, by name.
	const funcs = new Map(); // name -> [{ name, is_string }]
	const defined = /^(?:pub )?func (\w+)(?:<[^>]*>)? = \(/gm;
	for (const text of made.values()) {
		for (const m of text.matchAll(defined)) {
			const open = m.index + m[0].length - 1;
			const params = split(text.slice(open + 1, past(text, open) - 1)).map((p) => p.trim());
			funcs.set(m[1], {
				params: params
					.filter((p) => p && !/^(ref )?out /.test(p) && !p.startsWith("mv out "))
					.map((p) => ({
						name: /(\w+)$/.exec(p.split(" = ")[0])?.[1],
						is_string: p.startsWith("string "),
					})),
			});
		}
	}
	// One used as a value keeps the type its callers expect.
	const masked = mask(all);
	for (const m of masked.matchAll(/(?<![\w.])([a-z_]\w*)(?!\w| = \(|\(|<)/g)) {
		const func = funcs.get(m[1]);
		if (func && !masked.slice(m.index + m[1].length, m.index + m[1].length + 3).startsWith(" = "))
			func.held = true;
	}

	/**
	 * First: fields, maps and untyped values, with a mark on each string that
	 * is an argument of a translated function (`@f#0(…)`).
	 */
	function convert(text) {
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
						out += `\\{${convert(text.slice(at + 2, close - 1))}}`;
						at = close;
					} else if (text[at] === "\\") {
						out += text.slice(at, at + 2);
						at += 2;
					} else out += text[at++];
				}
				i = end;
			} else if (/[a-zA-Z_]/.test(c) && !/[\w.]/.test(text[i - 1] ?? " ")) {
				const m = /^[\w.]+/.exec(text.slice(i, i + 200))[0];
				const open = i + m.length;
				if (
					text[open] !== "(" ||
					/^(if|while|switch|case|return|func)$/.test(m) ||
					m.endsWith(".")
				) {
					out += m;
					i = open;
					continue;
				}
				const end = past(text, open);
				const args = split(text.slice(open + 1, end - 1)).map(convert);
				i = end;
				const [root, method] = m.split(".");
				const fields = pools.get(root);
				if (fields && (method === "at" || method === "edit")) {
					const field = /^\.(\w+)(?![\w(])/.exec(text.slice(i, i + 100))?.[1];
					if (!field || !fields.has(field)) {
						out += `${m}(${args.join(",")})`;
						continue;
					}
					i += field.length + 1;
					const slot = `${m}(${args.join(",")}).${field}`;
					if (method === "at") {
						out += `strs.text(${slot})`;
						continue;
					}
					if (out.endsWith("ref ")) {
						out += slot;
						continue;
					}
					if (!text.startsWith(" = ", i))
						throw new Error(`odd use of ${m}.${field}: ${text.slice(i, i + 40)}`);
					const stop = statement_end(text, i);
					out += `${slot} = ${to_place(convert(text.slice(i + 3, stop)), "keep")}`;
					i = stop;
					continue;
				}
				const source = SOURCES.get(m);
				const rule = RULES.get(m);
				const maybe = CHEAP.get(m);
				const lent = m === "keep_str" && /^ref (\w+)\.edit\(.*\)\.(\w+)$/s.exec(args[0]);
				if (lent && pools.get(lent[1])?.has(lent[2])) {
					out += `strs.text(keep_name(${args[0]}, ${to_place(args[1], "keep")}))`;
				} else if (m === "dicts.str_of") {
					out += `strs.text(dicts.get_id(${args[0]}, ${to_place(args[1], "find")}))`;
				} else if (m === "strs.place" || m === "strs.find_place") {
					out += to_place(args[0], m === "strs.place" ? "keep" : "find");
				} else if (source) out += `strs.text(${source}(${args.join(",")}))`;
				else if (rule) {
					for (const [n, how] of rule.slice(1))
						args[n] = `${n ? " " : ""}${to_place(args[n], how)}`;
					out += `${rule[0]}(${args.join(",")})`;
				} else if (maybe) {
					const arg = args[maybe[1]]?.trim() ?? "";
					const place =
						cheap_place(arg) ??
						(/^\w+(\.copy\(\))?$/.test(arg) && m !== "has_text"
							? to_place(arg, maybe[2])
							: undefined);
					if (place !== undefined) args[maybe[1]] = `${maybe[1] ? " " : ""}${place}`;
					out += `${place === undefined ? m : maybe[0]}(${args.join(",")})`;
				} else {
					const func = m === "text_to_number" ? undefined : funcs.get(m);
					const marked = args.map((arg, n) => {
						const label = /^\s*(\w+) = /.exec(arg);
						const at = label ? func?.params.findIndex((p) => p.name === label[1]) : n;
						if (!func?.params[at]?.is_string) return arg;
						const head = label ? label[0] : /^\s*/.exec(arg)[0];
						return `${head}@${m}#${at}(${arg.slice(head.length)})`;
					});
					out += `${m}(${marked.join(",")})`;
				}
			} else {
				out += c;
				i++;
			}
		}
		return out;
	}
	const literals_only = (block) => {
		// The cases right inside the block, or undefined if one isn't a literal.
		const cases = [];
		for (let i = 1; i < block.length - 1;) {
			if (/^case\s/.test(block.slice(i, i + 5)) && /\s/.test(block[i - 1])) {
				let end = i + 5;
				while (!/^( \{| ->)/.test(block.slice(end, end + 3))) {
					if (end >= block.length) return undefined;
					end = "([{\"'".includes(block[end]) ? past(block, end) : end + 1;
				}
				const patterns = split(block.slice(i + 5, end)).map((p) => p.trim());
				if (patterns.join() !== "_") {
					if (patterns.some((p) => literal_at(p, 0) !== p)) return undefined;
					cases.push({ at: i + 5, end, patterns });
				}
				i = end + 1;
				// Past the arm's body, whose own cases are another match's.
				if (block[i] === "{") i = past(block, i);
			} else if (block.startsWith("//", i)) i = line_end(block, i);
			else i = "([{\"'".includes(block[i]) ? past(block, i) : i + 1;
		}
		return cases;
	};
	/** `block` with its literal cases as constants. */
	const number_cases = (block, cases) => {
		for (const c of cases.toReversed())
			block = `${block.slice(0, c.at)}${c.patterns.map(constant).join(", ")}${block.slice(c.end)}`;
		return block;
	};

	/** Then: comparisons between strings with places compare those. */
	function compare(text) {
		const see = /strs\.(?:text|at)\(/g;
		let out = "";
		let from = 0;
		for (let m; (m = see.exec(text));) {
			if (m.index < from) continue;
			const end = past(text, m.index + m[0].length - 1);
			const left = text.slice(m.index, end);
			const rest = text.slice(end, end + 12);
			const op = /^(?:\.copy\(\))?( [!=]= )/.exec(rest);
			const place = () =>
				left.startsWith("strs.text(")
					? compare(left.slice(10, -1))
					: `strs.place_at(${compare(left.slice(8, -1))})`;
			if (
				/(?:^|[^\w.])match $/.test(text.slice(Math.max(0, m.index - 7), m.index)) &&
				rest.startsWith(" {")
			) {
				const stop = past(text, end + 1);
				const cases = literals_only(text.slice(end + 1, stop));
				if (cases) {
					out += `${text.slice(from, m.index)}${place()} ${compare(number_cases(text.slice(end + 1, stop), cases))}`;
					see.lastIndex = from = stop;
					continue;
				}
			}
			const at = op ? end + op[0].length : 0;
			const other = op && (literal_at(text, at) ?? /^NO_STR\b/.exec(text.slice(at, at + 7))?.[0]);
			if (other) {
				out += text.slice(from, m.index) + place() + op[1] + cheap(other);
				see.lastIndex = from = at + other.length;
				continue;
			}
			// The other way round, a name on the left may turn out to be a place.
			const name = op && /^\w+(?![\w.(])/.exec(text.slice(at, at + 60))?.[0];
			if (name && !/[\w.]$/.test(text.slice(from, m.index))) {
				out += `${text.slice(from, m.index)}${name}${op[1]}strs.text(${place()})`;
				see.lastIndex = from = at + name.length;
				continue;
			}
			const call = op && /^strs\.(?:text|at)\(/.exec(text.slice(at, at + 10));
			if (call) {
				const stop = past(text, at + call[0].length - 1);
				if (!/^\.(?!copy\(\))/.test(text.slice(stop, stop + 8))) {
					const right = cheap(text.slice(at, stop));
					out += text.slice(from, m.index) + place() + op[1] + compare(right);
					see.lastIndex = from = text.startsWith(".copy()", stop) ? stop + 7 : stop;
					continue;
				}
			}
			out += text.slice(from, m.index + m[0].length);
			from = m.index + m[0].length;
		}
		return out + text.slice(from);
	}

	/** Every use of `name` in `text`: its extent, and what sort of use it is. */
	function uses(text, blank, name, from, to) {
		const found = [];
		const see = new RegExp(`(?<![\\w.@#])${name}(?!\\w)`, "g");
		see.lastIndex = from;
		for (let m; (m = see.exec(blank)) && m.index < to;) {
			const start = m.index;
			const end = start + name.length;
			// The label of an argument is no use.
			if (
				blank.slice(end, end + 3).startsWith(" = ") &&
				/[(,]\s*$/.test(blank.slice(0, start).slice(-3))
			)
				continue;
			const before = text.slice(Math.max(0, start - 90), start);
			const copied = text.startsWith(".copy()", end) ? 7 : 0;
			const after = text.slice(end + copied, end + copied + 5);
			const wrap = /(?:strs\.(place|find_place)|has_text|(text_to_number)|@(\w+)#(\d+))\($/.exec(
				before,
			);
			if (wrap && after[0] === ")") {
				found.push({
					kind: wrap[1] ?? (wrap[2] ? "number" : wrap[3] ? "argument" : "has"),
					start: start - wrap[0].length,
					end: end + copied + 1,
					func: wrap[3],
					param: Number(wrap[4]),
				});
				continue;
			}
			const op = !copied && /^ [!=]= /.exec(after)?.[0];
			if (op) {
				const at = end + 4;
				const other = literal_at(text, at) ?? /^NO_STR\b/.exec(text.slice(at, at + 7))?.[0];
				if (other) {
					found.push({ kind: "literal", start, end: at + other.length, op, other });
					continue;
				}
				if (text.slice(at, at + 10).startsWith("strs.text(")) {
					const stop = past(text, at + 9);
					if (/^(\.copy\(\)|(?!\.))/.test(text.slice(stop, stop + 7))) {
						found.push({ kind: "place_of", start, length: name.length, end: at, op, stop });
						continue;
					}
				}
			}
			if (/\bmatch $/.test(before) && after.startsWith(" {")) {
				const stop = past(text, end + 1);
				const cases = literals_only(text.slice(end + 1, stop));
				if (cases) {
					found.push({ kind: "match", start, end, block: end + 1, cases });
					continue;
				}
			}
			found.push({ kind: "string", start, end });
		}
		return found;
	}

	const chunks = []; // { module, text } split at each function
	for (const [module, text] of made) {
		// The runtime tables themselves work on strings.
		const own = module === "shared" || module === "mixed";
		for (const chunk of (own ? text : convert(text)).split(/^(?=(?:pub )?func \w)/m)) {
			const m = /^(?:pub )?func (\w+)(?:<[^>]*>)? = \(/.exec(chunk);
			const t = own ? chunk : compare(chunk);
			chunks.push({ module, own, text: t, name: m?.[1], open: m ? m[0].length - 1 : 0 });
		}
	}

	// Which parameters are only stored, looked up, compared or passed on to one
	// that is. Assume all are, then take away what isn't until nothing changes.
	const by_name = new Map(chunks.filter((c) => c.name && !c.own).map((c) => [c.name, c]));
	for (const [name, func] of funcs) {
		const chunk = by_name.get(name);
		if (!chunk || func.held) {
			for (const p of func.params) p.is_place = false;
			continue;
		}
		const body = past(chunk.text, chunk.open);
		const blank = mask(chunk.text);
		func.params.forEach((p) => {
			p.is_place = p.is_string;
			p.how = "find";
			if (!p.is_string) return;
			p.uses = uses(chunk.text, blank, p.name, body, chunk.text.length);
			if (p.uses.some((u) => u.kind === "string") || !p.uses.length) p.is_place = false;
			if (p.uses.some((u) => u.kind === "place" || u.kind === "number")) p.how = "keep";
			// `var` with the same name, or written to: leave it alone.
			if (new RegExp(`(?<![\\w.])${p.name} (?:\\+)?= `).test(blank.slice(body))) p.is_place = false;
		});
	}
	for (let again = true; again;) {
		again = false;
		for (const func of funcs.values()) {
			for (const p of func.params) {
				if (!p.is_place) continue;
				for (const u of p.uses) {
					if (u.kind !== "argument") continue;
					const to = funcs.get(u.func).params[u.param];
					if (!to.is_place) {
						p.is_place = false;
						again = true;
					} else if (to.how === "keep" && p.how !== "keep") {
						p.how = "keep";
						again = true;
					}
				}
			}
		}
	}

	/** A use of a name that is now a place. */
	const placed = (u, name, text) => {
		if (u.kind === "literal") return `${name}${u.op}${cheap(u.other)}`;
		if (u.kind === "has") return `has_name(${name})`;
		if (u.kind === "number") return `text_to_number(strs.text(${name}))`;
		// An argument keeps its mark, for the end.
		if (u.kind === "argument") return `@${u.func}#${u.param}(strs.text(${name}))`;
		return name;
	};
	const rewrite = (text, list) => {
		// From the end, so that what comes before stays where it is.
		const edits = list.flatMap(({ use, name }) => {
			if (use.kind !== "place_of") return [{ use, name }];
			// `name == strs.text(P)`: P may use other names, so only what is around it goes.
			const last = text.startsWith(".copy()", use.stop) ? use.stop + 7 : use.stop;
			return [
				{ use: { ...use, kind: "gone", start: use.stop - 1, end: last }, name: "" },
				{ use: { ...use, kind: "gone", start: use.end, end: use.end + 10 }, name: "" },
				{ use: { ...use, kind: "name", end: use.start + use.length }, name },
			];
		});
		for (const { use, name } of edits.sort((a, b) => b.use.start - a.use.start)) {
			if (use.kind === "match") {
				const stop = past(text, use.block);
				const block = number_cases(
					text.slice(use.block, stop),
					literals_only(text.slice(use.block, stop)),
				);
				text = `${text.slice(0, use.start)}${name} ${block}${text.slice(stop)}`;
			} else text = text.slice(0, use.start) + placed(use, name, text) + text.slice(use.end);
		}
		return text;
	};

	let params = 0;
	let locals = 0;
	for (const chunk of chunks) {
		if (chunk.own) continue;
		const func = chunk.name && funcs.get(chunk.name);
		const now = func ? func.params.filter((p) => p.is_place) : [];
		if (now.length) {
			params += now.length;
			chunk.text = rewrite(
				chunk.text,
				now.flatMap((p) => p.uses.map((use) => ({ use, name: p.name }))),
			);
			const close = past(chunk.text, chunk.open);
			const head = split(chunk.text.slice(chunk.open + 1, close - 1)).map((p) => {
				const of = now.find((x) => new RegExp(`^\\s*string ${x.name}(?!\\w)`).test(p));
				if (!of) return p;
				const [left, value] = p.split(" = ");
				return `${left.replace("string ", "int ")}${value === undefined ? "" : ` = ${cheap(value)}`}`;
			});
			chunk.text = `${chunk.text.slice(0, chunk.open + 1)}${head.join(",")}${chunk.text.slice(close - 1)}`;
		}
		// Locals read from a place: keep the place, and the string if it's wanted.
		const declared = /^(\t+)const (\w+) = (?=strs\.(?:text|at)\()/gm;
		for (let m; (m = declared.exec(chunk.text));) {
			const [line_start, indent, name] = [m.index, m[1], m[2]];
			const value_at = m.index + m[0].length;
			const end = statement_end(chunk.text, value_at);
			const value = chunk.text.slice(value_at, end);
			const place = cheap(value);
			if (place === undefined) continue;
			// To the end of the block it is in.
			let stop = end;
			while (stop < chunk.text.length && chunk.text[stop] !== "}")
				stop = "([{\"'".includes(chunk.text[stop])
					? past(chunk.text, stop)
					: chunk.text.startsWith("//", stop)
						? line_end(chunk.text, stop)
						: stop + 1;
			const list = uses(chunk.text, mask(chunk.text), name, end, stop);
			const good = list.filter(
				(u) =>
					u.kind !== "string" &&
					!(u.kind === "argument" && !funcs.get(u.func)?.params[u.param].is_place),
			);
			if (!good.length) continue;
			locals++;
			const alone = good.length === list.length;
			const spare = funcs.has(`${name}_place`) ? `${name}_text_place` : `${name}_place`;
			const at = alone ? name : spare;
			const text = rewrite(
				chunk.text,
				good.map((use) => ({ use, name: at })),
			);
			const decl = alone
				? `${indent}const ${name} = ${place}`
				: `${indent}const ${at} = ${place}\n${indent}const ${name} = strs.text(${at})${value.endsWith(".copy()") ? ".copy()" : ""}`;
			chunk.text = text.slice(0, line_start) + decl + text.slice(end);
			declared.lastIndex = line_start + decl.length;
		}
	}

	/** Last: what each marked argument turned out to be. */
	const settle = (text) => {
		let out = "";
		let from = 0;
		const see = /@(\w+)#(\d+)\(/g;
		for (let m; (m = see.exec(text));) {
			if (m.index < from) continue;
			const end = past(text, m.index + m[0].length - 1);
			const inner = settle(text.slice(m.index + m[0].length, end - 1));
			const p = funcs.get(m[1]).params[Number(m[2])];
			out += text.slice(from, m.index) + (p.is_place ? to_place(inner, p.how) : inner);
			see.lastIndex = from = end;
		}
		return out + text.slice(from);
	};
	const parts = new Map();
	for (const c of chunks)
		parts.set(c.module, (parts.get(c.module) ?? "") + (c.own ? c.text : settle(c.text)));
	for (const [module, text] of parts) made.set(module, text);

	const list = [...places];
	made.set(
		"names",
		[
			"import System",
			"",
			"// The places in `strs` of the strings the compiler itself names.",
			...list.map(([literal, place]) => `pub const ${names.get(literal)} = ${place}`),
			"",
			"func at_place = (int place, string value) {",
			"\tif strs.place(value) != place {",
			'\t\tpanic("a name is out of place")',
			"\t}",
			"}",
			"",
			"pub func init_names = () {",
			...list.map(([literal]) => `\tat_place(${names.get(literal)}, ${literal})`),
			"}",
			"",
		].join("\n"),
	);
	return { names: list.length, params, locals };
}
