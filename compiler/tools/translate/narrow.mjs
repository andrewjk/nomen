// Store ids and names in records as `int32`: there are never two billion of
// anything, and most of what the compiler keeps in memory is ids.
//
// Works on the translated text. A field starts at 0 when it holds an id, a
// name's place or a flag that may be absent. A number starts at `NO_INT`,
// which needs all 64 bits, and so does a value of any type (see `mixed.nm`).
import { line_end, past } from "./copies.mjs";

/** The pool each record's fields are read through, and which of them are narrow. */
function narrow_fields(text, wide) {
	const pools = new Map();
	for (const m of text.matchAll(/^pub var (?:Pool<(\w+)>|(\w+)Pool) (\w+) = /gm))
		pools.set(m[1] ?? m[2], m[3]);
	const narrow = new Map();
	const out = text.replace(/^pub mv struct (\w+) \{\n([^]*?)^\}$/gm, (all, name, body) => {
		const pool = pools.get(name);
		if (!pool) return all;
		const mine = new Set();
		const lines = body.replace(/^\tpub var (\w+) = 0$/gm, (line, field) => {
			if (wide.has(`${name}.${field}`)) return line;
			mine.add(field);
			return `\tpub var int32 ${field} = 0`;
		});
		narrow.set(pool, mine);
		return `pub mv struct ${name} {\n${lines}}`;
	});
	return { out, narrow };
}

const ACCESS = /\b(\w+_pool)\.(at|edit)\(/g;

export function narrow_ids(made, wide) {
	const { out, narrow } = narrow_fields(made.get("records"), wide);
	made.set("records", out);
	let casts = 0;
	const others = [];

	/** The narrow field read or written at `i`, with where it ends. */
	const field_at = (text, m) => {
		const close = past(text, m.index + m[0].length - 1);
		const f = /^\.(\w+)/.exec(text.slice(close, close + 80));
		if (!f || !narrow.get(m[1])?.has(f[1])) return undefined;
		return { end: close + f[0].length };
	};
	const rewrite = (text, module) => {
		let done = "";
		let at = 0;
		ACCESS.lastIndex = 0;
		for (let m; (m = ACCESS.exec(text));) {
			const f = field_at(text, m);
			// What is inside the brackets is looked at next, in any case.
			if (!f) continue;
			const before = text.slice(Math.max(at, text.lastIndexOf("\n", m.index) + 1), m.index);
			const after = text.slice(f.end, f.end + 6);
			const inner = () => {
				const open = m.index + m[0].length;
				return m[0] + rewrite(text.slice(open, f.end), module);
			};
			const emit = (lead, code) => {
				done += text.slice(at, m.index) + lead + code;
				at = f.end;
				ACCESS.lastIndex = f.end;
			};
			const keeps = /\bkeep(_name)?\(ref $/.exec(before);
			if (keeps) {
				done += `${text.slice(at, m.index - keeps[0].length)}keep_id(ref ${inner()}`;
				at = f.end;
				ACCESS.lastIndex = f.end;
				continue;
			}
			if (m[2] === "edit" || / [-+*/|&]?= $/.test(after.slice(0, 3))) {
				const set = after.startsWith(" = ");
				if (!set || !/^\t*$/.test(before)) {
					others.push(`${module}: ${text.slice(m.index - before.length, line_end(text, f.end))}`);
					continue;
				}
				const from = f.end + 3;
				let end = from;
				while (end < text.length && text[end] !== "\n")
					end = /["'([{]/.test(text[end]) ? past(text, end) : end + 1;
				const value = text.slice(from, end);
				const whole = [...value.matchAll(ACCESS)][0];
				const same = whole?.index === 0 && field_at(value, whole)?.end === value.length;
				const plain = /^-?\d+$/.test(value) || same;
				const now = same
					? whole[0] + rewrite(value.slice(whole[0].length), module)
					: rewrite(value, module);
				if (!plain) casts++;
				const simple = /^[\w.]+(\(.*\))?$/s.test(now);
				emit("", `${inner()} = ${plain ? now : simple ? `${now} as int32` : `(${now}) as int32`}`);
				at = end;
				ACCESS.lastIndex = end;
				continue;
			}
			const alone = /^(\n|$)/.test(after);
			const decl = /^(\t*(?:const|var)) (\w+ = )$/.exec(before);
			if (alone && decl) {
				done += `${text.slice(at, m.index - before.length)}${decl[1]} int ${decl[2]}${inner()}`;
				at = f.end;
				ACCESS.lastIndex = f.end;
			} else if (
				(alone && /^\t*return $/.test(before)) ||
				/^ [!=]= -?\d/.test(after) ||
				(/[\w>]\($|, $/.test(before) && /^[,)]/.test(after))
			)
				emit("", inner());
			else {
				casts++;
				emit("(", `${inner()} as int)`);
			}
		}
		return done + text.slice(at);
	};
	for (const [module, text] of made) made.set(module, rewrite(text, module));
	return { fields: [...narrow.values()].reduce((n, s) => n + s.size, 0), casts, others };
}
