// Find the arrays and maps that nothing lasting can hold, so they can be freed together.
//
// JavaScript's collector frees what the compiler has finished with. Here, whatever was made for one
// declaration goes when the next one starts, unless something that lasts may hold it: a node, a type, a
// status or a global. The types say so for records (`kinds.mjs`). For an array or map this follows where it
// goes from where it is made: into variables, parameters, results and the fields of records. If none of those
// lasts, it is made with `brief`, which notes it to be freed. Anything not recognised counts as lasting.
import { RUNTIME } from "./lend.mjs";

const HAND_WRITTEN = new Set(["shared", "mixed", "regexes", "text", "big", "regions", "held"]);
/** Those that copy fields by unknown names: from a node to a node, or from the options in a file. */
const COPY_NODES = new Set(["enum_methods", "generic_arg_wrap", "cli"]);
const ESCAPES = "!";
/** Freed at the end of a block already (`lend.mjs`). */
const LENT = "lent";

/** The tokens of a text: { k: "id" | "num" | "str" | "op" | "nl", v, at, end, parts? }. */
function tokenize(text) {
	const out = [];
	const word = /[A-Za-z_]\w*/y;
	const number = /0x[0-9A-Fa-f_]+|\d[\d_]*(?:\.\d+)?(?:e[-+]?\d+)?/y;
	const op = /\.\.|->|=>|<<|>>|&&|\|\||[-+*/%|&^]=|[=!<>]=|[-+*/%<>=!&|^~?:;,.(){}[\]#@]/y;
	const at = (re, i) => ((re.lastIndex = i), re.exec(text)?.[0]);
	const string = (i) => {
		const q = text[i];
		const parts = [];
		let j = i + 1;
		for (; text[j] !== q; j++) {
			if (j >= text.length) throw new Error("a string has no end");
			if (text[j] !== "\\") continue;
			if (text[j + 1] !== "{" || q !== '"') {
				j++;
				continue;
			}
			const from = (j += 2);
			for (let depth = 1; ; j++) {
				if (text[j] === '"' || text[j] === "'") j = string(j).end - 1;
				else if (text[j] === "{") depth++;
				else if (text[j] === "}" && --depth === 0) break;
			}
			parts.push(text.slice(from, j));
		}
		return { k: "str", v: "", at: i, end: j + 1, parts };
	};
	for (let i = 0; i < text.length;) {
		const c = text[i];
		if (c === "\n") out.push({ k: "nl", v: "\n", at: i, end: ++i });
		else if (c === " " || c === "\t" || c === "\r") i++;
		else if (c === "/" && text[i + 1] === "/") {
			while (i < text.length && text[i] !== "\n") i++;
		} else if (c === "/" && text[i + 1] === "*") i = text.indexOf("*/", i) + 2;
		else if (c === '"' || c === "'") {
			const s = string(i);
			out.push(s);
			i = s.end;
		} else {
			const id = at(word, i);
			const n = id ?? at(number, i);
			const v = n ?? at(op, i);
			if (!v) throw new Error(`what is ${JSON.stringify(text.slice(i, i + 20))}`);
			out.push({ k: id ? "id" : n ? "num" : "op", v, at: i, end: (i += v.length) });
		}
	}
	return out;
}

/** Reads the statements and expressions of a function. */
class Reader {
	constructor(text) {
		this.tokens = tokenize(text);
		this.tokens.push({ k: "end", v: "", at: text.length, end: text.length });
		this.i = 0;
	}
	get now() {
		return this.tokens[this.i];
	}
	is(v) {
		return this.now.v === v && this.now.k !== "str";
	}
	take(v) {
		if (!this.is(v)) return false;
		this.i++;
		return true;
	}
	need(v) {
		if (this.take(v)) return;
		const near = this.tokens.slice(Math.max(0, this.i - 12), this.i + 6).map((t) => t.v || '""');
		throw new Error(`needs ${v} at ${near.join(" ")}`);
	}
	lines() {
		while (this.now.k === "nl") this.i++;
	}

	block() {
		this.need("{");
		const list = [];
		for (this.lines(); !this.take("}"); this.lines()) list.push(this.statement());
		return list;
	}

	/** The arms of a `switch` or `match`, as statements or values. */
	arms() {
		this.need("{");
		const arms = [];
		for (this.lines(); !this.take("}"); this.lines()) {
			this.need("case");
			const tests = [this.expression()];
			while (this.take(",")) tests.push(this.expression());
			if (this.take("->")) {
				this.lines();
				arms.push({ tests, body: [this.statement()], value: true });
			} else arms.push({ tests, body: this.block() });
		}
		return arms;
	}

	statement() {
		if (this.is("{")) return { s: "block", body: this.block() };
		if (this.take("if")) {
			const test = this.expression();
			if (this.take("->")) return { s: "value", e: this.rest_of_if(test) };
			const body = this.block();
			const at = this.i;
			this.lines();
			if (this.take("else")) return { s: "if", test, body, other: this.block() };
			this.i = at;
			return { s: "if", test, body, other: [] };
		}
		if (this.take("while")) {
			const test = this.expression();
			const step = this.take(";") ? [this.statement()] : [];
			return { s: "if", test, body: [...this.block(), ...step], other: [] };
		}
		if (this.take("for")) {
			const name = this.now.v;
			this.i++;
			this.need("of");
			const list = this.expression();
			if (this.take("..")) this.expression();
			return { s: "for", name, list, body: this.block() };
		}
		if (this.take("return") || this.take("break") || this.take("continue")) {
			if (["nl", "end"].includes(this.now.k) || this.is("}")) return { s: "none" };
			return { s: "return", e: this.expression() };
		}
		if (this.is("const") || this.is("var") || this.is("ref")) {
			const how = this.now.v;
			this.i++;
			let name;
			let depth = 0;
			for (; !this.is("=") || depth; this.i++) {
				if (this.now.k === "nl" || this.now.k === "end")
					throw new Error("a declaration has no value");
				if (this.is("<") || this.is("(")) depth++;
				if (this.is(">") || this.is(")")) depth--;
				if (this.now.k === "id") name = this.now.v;
			}
			this.need("=");
			this.lines();
			return { s: "let", how, name, e: this.expression() };
		}
		const e = this.expression();
		if (this.take("=")) {
			this.lines();
			return { s: "set", to: e, e: this.expression() };
		}
		if (/^[-+*/%|&^]=$/.test(this.now.v) && this.now.k === "op") {
			this.i++;
			return { s: "change", to: e, e: this.expression() };
		}
		return { s: "value", e };
	}

	rest_of_if(test) {
		const yes = this.expression();
		this.lines();
		this.need("else");
		this.need("->");
		return { e: "pick", tests: [test], of: [yes, this.expression()] };
	}

	expression() {
		const first = this.now.at;
		let left = this.unary();
		while (
			this.now.k === "op" &&
			/^(\+|-|\*|\/|%|<|>|<=|>=|==|!=|&&|\|\||&|\||\^|<<|>>)$/.test(this.now.v)
		) {
			this.i++;
			this.lines();
			left = { e: "sum", of: [left, this.unary()] };
		}
		left.at ??= first;
		return left;
	}

	unary() {
		if (this.take("!") || this.take("-") || this.take("~")) return { e: "sum", of: [this.unary()] };
		if (this.take("mv")) {
			const from = this.unary();
			if (this.take("swap")) return { e: "swap", from, to: this.unary() };
			return from;
		}
		if (this.take("ref")) return { e: "ref", of: this.unary() };
		return this.after(this.primary());
	}

	/** Whether the bracket here is the parameters of a function. */
	is_function() {
		let depth = 0;
		for (let j = this.i; ; j++) {
			const t = this.tokens[j];
			if (t.k === "end") return false;
			if (t.k === "op" && t.v === "(") depth++;
			if (t.k === "op" && t.v === ")" && --depth === 0) return this.tokens[j + 1].v === "=>";
		}
	}

	primary() {
		const t = this.now;
		if (t.k === "num") return (this.i++, { e: "none", at: t.at, end: t.end });
		if (t.k === "str") {
			this.i++;
			return { e: "sum", of: t.parts.map((p) => new Reader(p).expression()), at: t.at, end: t.end };
		}
		if (t.k === "id" && t.v === "func" && this.tokens[this.i + 1].v === "(") {
			this.i += 2;
			const params = [];
			for (let depth = 1; depth; this.i++) {
				if (this.is("(")) depth++;
				if (this.is(")")) depth--;
				if (this.now.k === "id") params.push(this.now.v);
			}
			if (this.is("{")) return { e: "func", params, body: this.block() };
			this.need("=>");
			return { e: "func", params, body: [{ s: "return", e: this.expression() }] };
		}
		if (t.v === "(" && this.is_function()) {
			const params = [];
			for (; !this.is("=>"); this.i++) if (this.now.k === "id") params.push(this.now.v);
			this.need("=>");
			return {
				e: "func",
				params,
				body: this.is("{") ? this.block() : [{ s: "return", e: this.expression() }],
			};
		}
		if (this.take("(")) {
			this.lines();
			const inner = this.expression();
			this.lines();
			this.need(")");
			return inner;
		}
		if (this.take("[")) {
			const of = [];
			for (this.lines(); !this.take("]"); this.lines()) {
				of.push(this.expression());
				this.take(",");
			}
			return { e: "list", of };
		}
		if (this.take("if")) {
			const test = this.expression();
			this.need("->");
			this.lines();
			return this.rest_of_if(test);
		}
		if (this.take("switch")) return { e: "arms", tests: [], arms: this.arms() };
		if (this.take("match")) {
			const on = this.expression();
			return { e: "arms", tests: [on], arms: this.arms() };
		}
		if (t.k === "id") return (this.i++, { e: "name", name: t.v, at: t.at, end: t.end });
		this.need("a value");
	}

	after(e) {
		const at = e.at;
		for (;;) {
			if (this.take(".")) {
				e = { e: "field", of: e, name: this.now.v, at };
				this.i++;
			} else if (this.is("(")) {
				this.i++;
				const args = [];
				for (this.lines(); !this.take(")"); this.lines()) {
					const label =
						this.now.k === "id" && this.tokens[this.i + 1].v === "=" ? this.now.v : undefined;
					if (label) this.i += 2;
					args.push({ label, value: this.expression() });
					this.lines();
					this.take(",");
				}
				e = { e: "call", to: e, args, at, end: this.tokens[this.i - 1].end };
			} else if (this.is("<") && /^[A-Z]/.test(e.name ?? "") && this.type_arguments()) {
				// `List<int>()`.
			} else if (this.take("as")) {
				this.i++;
				this.take("?");
			} else return e;
		}
	}

	type_arguments() {
		let depth = 0;
		for (let j = this.i; ; j++) {
			const t = this.tokens[j];
			if (t.v === "<") depth++;
			else if (t.v === ">") depth--;
			else if (t.v === ">>") depth -= 2;
			else if (t.k !== "id" && t.v !== "," && t.v !== "?") return false;
			if (depth <= 0) {
				this.i = j + 1;
				return true;
			}
		}
	}
}

const path_of = (e) =>
	e.e === "name" ? e.name : e.e === "field" ? `${path_of(e.of) ?? "?"}.${e.name}` : undefined;

/** The pools of the records that an untyped value can be: those made into one, and what their fields then give. */
function untyped_pools(made) {
	const named = (text) => [...text.matchAll(/\bREC_(\w+)/g)].map((m) => m[1].toLowerCase());
	const pools = new Set();
	const work = [];
	for (const [module, text] of made)
		if (module !== "records")
			// (Not a record that is only asked for a field, on the spot.)
			for (const line of text.split("\n"))
				if (/\bmixed\.(object|ints)\(/.test(line))
					work.push(...named(line.replace(/object_[gs]et\(mixed\.object\(\w+, REC_\w+\)/g, "")));
	const records = made.get("records");
	while (work.length) {
		const pool = work.pop();
		if (pools.has(pool)) continue;
		pools.add(pool);
		// A status is asked for fields, but never gone through.
		const at =
			pool === "status" ? -1 : records.search(new RegExp(`^(?:pub )?func ${pool}_get = `, "m"));
		if (at >= 0) work.push(...named(records.slice(at, end_of(records, at))));
	}
	pools.delete("status");
	return pools;
}

/**
 * Mark what each module makes that nothing lasting can hold. `brief` has the names of the pools whose records
 * go between declarations, `passing` the fields of a status that are put back between them.
 */
export function regions(made, brief, passing) {
	const passes = (pool, field) => brief.has(pool) || (pool === "status" && passing.has(field));
	const funcs = new Map();
	const problems = [];
	for (const [module, text] of made) {
		if (HAND_WRITTEN.has(module) && module !== "held") continue;
		for (const m of text.matchAll(/^(?:pub )?func (\w+) = \(/gm)) {
			const reader = new Reader(text.slice(m.index, end_of(text, m.index)));
			try {
				while (!reader.is("(")) reader.i++;
				reader.i++;
				const params = [];
				let is_out = false;
				let name;
				for (let depth = 0; ; reader.i++) {
					const v = reader.now.v;
					if (depth === 0 && (v === "," || v === ")" || v === "=")) {
						if (name && !is_out) params.push(name);
						if (v === "=") while (!reader.is(",") && !reader.is(")")) reader.expression_or_skip();
						name = undefined;
						if (reader.is(")")) break;
						is_out = false;
						continue;
					}
					if ("([<".includes(v) && reader.now.k === "op") depth++;
					else if (")]>".includes(v) && reader.now.k === "op") depth--;
					else if (depth === 0 && v === "out") is_out = true;
					else if (depth === 0 && reader.now.k === "id") name = v;
				}
				reader.i++;
				const body = reader.take("=>")
					? (reader.lines(), [{ s: "return", e: reader.expression() }])
					: reader.block();
				const func = { name: m[1], module, params, body, at: m.index };
				if (funcs.has(m[1])) func.twice = funcs.get(m[1]).twice = true;
				funcs.set(func.twice ? `${m[1]} ${module}` : m[1], func);
			} catch (error) {
				problems.push(`${module}.${m[1]}: ${error.message}`);
			}
		}
	}

	const untyped = untyped_pools(made);
	const edges = new Map(); // from -> the places it goes to
	const sites = []; // { func, at, end, store, to }
	const flow = (from, to) => {
		if (to === undefined || from === to) return;
		if (!edges.has(from)) edges.set(from, new Set());
		edges.get(from).add(to);
	};
	const why = new Map();
	/** A place that lasts, with the reason. */
	const because = (reason) => {
		flow(`! ${reason}`, ESCAPES);
		return `! ${reason}`;
	};

	/** A field of a record that doesn't last. (`.*.name` is a field of that name, of whatever has one.) */
	const field_place = (pool, name) => {
		const place = `.${pool}.${name}`;
		flow(place, `.*.${name}`);
		flow(place, `.${pool}.*`);
		if (untyped.has(pool)) flow(place, ".*");
		return place;
	};

	for (const func of funcs.values()) {
		const local = (name) => `${func.name} ${func.module} ${name}`;
		const names = new Set(func.params);
		const refs = new Map(); // a name for a record -> its pools
		const result = func.twice ? ESCAPES : `${func.name}()`;
		const param_of = (to, arg, i) => {
			const name = arg.label ?? to.params[i];
			return name === undefined ? ESCAPES : `${to.name} ${to.module} ${name}`;
		};

		/** The pool a value is a record of: `x_pool.at(id)`, or a name for one. */
		const pools_of = (e) => {
			if (e.e === "name" && refs.has(e.name)) return refs.get(e.name);
			const m = e.e === "call" && /^(\w+)_pool\.(at|edit)$/.exec(path_of(e.to) ?? "");
			return m ? [m[1]] : undefined;
		};
		/** The place a target names. */
		const target = (e) => {
			if (e.e === "name") return names.has(e.name) ? local(e.name) : ESCAPES;
			if (e.e === "field") {
				const pools = pools_of(e.of);
				if (pools?.length === 1 && passes(pools[0], e.name)) return field_place(pools[0], e.name);
				return because(`put in ${pools ?? "?"}.${e.name}`);
			}
			return because(`put in ${e.name}`);
		};

		/** Follow a value to `to`: undefined when nothing takes it. */
		const give = (e, to, note) => {
			switch (e.e) {
				case "none":
					return;
				case "name":
					if (names.has(e.name)) flow(local(e.name), to);
					return;
				case "sum":
					e.of.forEach((x) => give(x));
					return;
				case "list":
					e.of.forEach((x) => give(x, ESCAPES));
					return;
				case "ref":
					give(e.of, to);
					return;
				case "swap":
					give(e.from, to);
					give(e.to, target(e.from));
					return;
				case "pick":
					e.tests.forEach((x) => give(x));
					e.of.forEach((x) => give(x, to));
					return;
				case "arms":
					e.tests.forEach((x) => give(x));
					for (const arm of e.arms) {
						arm.tests.forEach((x) => give(x));
						arm.body.forEach((s, i) =>
							s.s === "value" && i === arm.body.length - 1 ? give(s.e, to) : run(s),
						);
					}
					return;
				case "func":
					e.params.forEach((p) => names.add(p));
					e.body.forEach((s) => (s.s === "return" ? give(s.e, ESCAPES) : run(s)));
					return;
				case "field": {
					const pools = pools_of(e.of);
					if (pools) {
						for (const p of pools) if (passes(p, e.name)) flow(field_place(p, e.name), to);
						if (e.of.e === "call") e.of.args.forEach((a) => give(a.value));
						return;
					}
					give(e.of);
					return;
				}
				case "call":
					return call(e, to);
			}
			throw new Error(`no case for ${e.e}`);
		};

		const call = (e, to) => {
			const path = path_of(e.to);
			const args = e.args;
			const value = (i) => args[i]?.value;
			if (path === "keep" || path === "keep_id") {
				const place = target(value(0).e === "ref" ? value(0).of : value(0));
				give(value(1), place);
				give(value(1), to);
				return;
			}
			if (/^(ints|strs|dicts)\.brief$/.test(path ?? "")) return give(value(0), to);
			if (
				/^mixed\.(ints|strs|map|dict|node|object|as_ref|as_array|as_map|as_dict|items_of)$/.test(
					path ?? "",
				)
			) {
				give(value(0), to);
				args.slice(1).forEach((a) => give(a.value));
				return;
			}
			if (/^mixed\.\w+$/.test(path ?? "") && !/set|push|items$/.test(path)) {
				args.forEach((a) => give(a.value));
				return;
			}
			if (/^brief\d+\.hold$/.test(path ?? "")) {
				// (Held only when it is a copy: see `has_items`.)
				if (value(0).e === "call" && path_of(value(0).to) === "mixed.items_of")
					return give(value(0).args[0].value);
				return give(value(0), LENT);
			}
			// A function to call later has its captures in lists of its own, which go when it does.
			if (path === "hold") {
				args.forEach((a, i) => give(a.value, i ? LENT : undefined));
				if (to !== undefined && args.some((a, i) => i && a.value.e === "call"))
					sites.push({ func, at: e.at, end: e.end, store: "held", to });
				return;
			}
			if (/^Lent(Ints|Strs|Dict)$/.test(path ?? "")) return give(value(0), LENT);
			if (/^(ints|strs|dicts)\.renew$/.test(path ?? "")) {
				give(value(0), LENT);
				give(value(1), LENT);
				return;
			}
			// A field asked for by its name, which may not be known.
			if (path === "object_get" && args.length === 2) {
				const [of, key] = [value(0), value(1)];
				args.forEach((a) => give(a.value));
				const record =
					of.e === "call" && path_of(of.to) === "mixed.object" && of.args[1]?.value.name;
				if (key.e === "name" && key.name.startsWith("N_")) flow(`.*.${key.name.slice(2)}`, to);
				else if (record) flow(`.${record.slice(4).toLowerCase()}.*`, to);
				else if (!COPY_NODES.has(func.module)) flow(".*", to);
				return;
			}
			if (/_pool\.(at|edit)$/.test(path ?? "")) return args.forEach((a) => give(a.value));
			// (A translated function may give an owned list instead: what it does says so.)
			const known = funcs.has(path) ? undefined : RUNTIME.get(path);
			if (known) {
				args.forEach((a, i) => {
					if (known.keeps.includes(i)) give(a.value, because(`kept by ${path}`));
					else give(a.value, known.gives === i ? to : undefined);
				});
				if (known.makes && to !== undefined)
					sites.push({ func, at: e.at, end: e.end, store: known.makes, to });
				return;
			}
			const callee = funcs.get(path);
			if (callee && !callee.twice) {
				args.forEach((a, i) => {
					const p = param_of(callee, a, i);
					if (a.value.e !== "ref") return give(a.value, p);
					give(a.value.of, p);
					flow(p, target(a.value.of));
				});
				flow(`${callee.name}()`, to);
				return;
			}
			// What an owned list or a string does with what it is asked about.
			if (
				e.to.e === "field" &&
				/^(contains|index_of|at_or|at|has|has_id|length|copy|starts_with|ends_with|substring|slice|append|get_id|number_id|trim|index_of_from|last_index_of|code_at|byte_at|at_or_panic|truncate|pop|remove_at)$/.test(
					e.to.name,
				)
			) {
				give(e.to.of);
				args.forEach((a) => give(a.value));
				return;
			}
			if (e.to.e === "field") give(e.to.of);
			args.forEach((a) =>
				give(a.value.e === "ref" ? a.value.of : a.value, because(`given to ${path}`)),
			);
			if (args.length) why.set(path, (why.get(path) ?? 0) + 1);
		};

		const run = (s) => {
			switch (s.s) {
				case "none":
					return;
				case "block":
					s.body.forEach(run);
					return;
				case "if":
					give(s.test);
					s.body.forEach(run);
					s.other.forEach(run);
					return;
				case "for":
					names.add(s.name);
					give(s.list);
					s.body.forEach(run);
					return;
				case "return":
					give(s.e, result);
					return;
				case "let": {
					names.add(s.name);
					const pools = s.how === "ref" && pools_of(s.e);
					if (pools) refs.set(s.name, [...new Set([...(refs.get(s.name) ?? []), ...pools])]);
					give(s.e, /^unused\d*$/.test(s.name) ? undefined : local(s.name));
					return;
				}
				case "set":
					if (s.to.e === "field") give(s.to);
					give(s.e, target(s.to));
					return;
				case "change":
					give(s.to);
					give(s.e);
					return;
				case "value":
					give(s.e);
					return;
			}
			throw new Error(`no case for ${s.s}`);
		};
		try {
			func.body.forEach(run);
		} catch (error) {
			problems.push(`${func.module}.${func.name}: ${error.message}`);
			sites.splice(0, sites.length, ...sites.filter((x) => x.func !== func));
			for (const n of names) flow(local(n), ESCAPES);
		}
	}

	// What lasts, back from what is known to.
	const into = new Map();
	for (const [from, list] of edges)
		for (const to of list) into.set(to, [...(into.get(to) ?? []), from]);
	const lasts = new Set([ESCAPES, LENT]);
	const cause = new Map();
	for (const work = [ESCAPES, LENT]; work.length;) {
		const next = work.pop();
		for (const from of into.get(next) ?? [])
			if (!lasts.has(from)) {
				lasts.add(from);
				cause.set(from, next);
				work.push(from);
			}
	}
	const seen = new Map();
	for (const s of sites) {
		const key = `${s.func.module} ${s.func.at + s.at}`;
		const had = seen.get(key);
		if (had) had.lasts ||= lasts.has(s.to);
		else seen.set(key, { ...s, lasts: lasts.has(s.to) });
	}
	// `KEPT=<function>`: why what it makes lasts.
	if (process.env.KEPT)
		for (const x of seen.values()) {
			if (!x.lasts || !process.env.KEPT.split(",").some((n) => x.func.name.startsWith(n))) continue;
			const path = [];
			for (let p = x.to; p && path.length < 12; p = cause.get(p)) path.push(p);
			console.log(`kept: ${x.store} in ${x.func.name}: ${path.join(" > ")}`);
		}
	return { sites: [...seen.values()], problems, why, cause, lasts };
}

/** Change the text to make what is brief with `brief`. */
export function make_brief(made, brief, passing) {
	const found = regions(made, brief, passing);
	const by_module = new Map();
	for (const site of found.sites) {
		if (site.lasts) continue;
		const list = by_module.get(site.func.module) ?? [];
		list.push({ at: site.func.at + site.at, end: site.func.at + site.end, store: site.store });
		by_module.set(site.func.module, list);
	}
	let count = 0;
	for (const [module, list] of by_module) {
		let text = made.get(module);
		for (const s of list.sort((a, b) => b.at - a.at || a.end - b.end)) {
			text = `${text.slice(0, s.at)}${s.store === "held" ? "brief_held" : `${s.store}.brief`}(${text.slice(s.at, s.end)})${text.slice(s.end)}`;
			count++;
		}
		made.set(module, text);
	}
	return { ...found, count };
}

/** The functions that free what was made since a mark, as the text of a module. */
export function regions_file(records_text, brief) {
	const all = [...records_text.matchAll(/^pub var Pool<\w+> (\w+)_pool = /gm)].map((m) => m[1]);
	// A status made for a declaration goes with it too: the ones that last are made before the first region. (Not in
	// `brief`: what *those* hold lasts.)
	const some = [...brief, "status"];
	const out = [];
	// One function for each few pools: one that names them all is slow to check.
	const CHUNK = 40;
	const in_chunks = (name, params, args, lines) => {
		const calls = [];
		for (let i = 0; i < lines.length; i += CHUNK) {
			const part = `${name}_${i / CHUNK}`;
			out.push(`func ${part} = (${params}) {`, ...lines.slice(i, i + CHUNK), "}", "");
			calls.push(`\t${part}(${args})`);
		}
		return calls;
	};
	const count = in_chunks(
		"count_brief",
		"",
		"",
		some.map((n) => `\tregion_marks.push(${n}_pool.count())`),
	);
	const free = in_chunks(
		"free_brief",
		"int from",
		"from",
		some.map((n, i) => `\t${n}_pool.free_after(region_marks.at_or(from + ${i}, 0))`),
	);
	const report = in_chunks(
		"report_pools",
		"",
		"",
		["ints", "strs", "dicts"]
			.map((n) => `\treport_one("${n}", ${n}.in_use(), ${n}.count())`)
			.concat(
				all.map(
					(n) =>
						`\treport_one("${n}", ${n}_pool.count() - ${n}_pool.spare.count(), ${n}_pool.count())`,
				),
			),
	);
	return [
		"import System",
		"",
		"/** For each region that has begun, how many of each brief thing there were. **/",
		"var region_marks = List<int>()",
		`const REGION_SIZE = ${some.length + 5}`,
		"var is_reporting = false",
		"",
		"/** What is made from here on, and that nothing lasting can hold, goes at the next `free_region`. **/",
		"pub func begin_region = () {",
		...count,
		"\tregion_marks.push(ints.briefs.length)",
		"\tregion_marks.push(strs.briefs.length)",
		"\tregion_marks.push(dicts.briefs.length)",
		"\tregion_marks.push(brief_helds_made())",
		"\tregion_marks.push(brief_values_made())",
		"}",
		"",
		"/** Free what was made since the last region began, and go on with it. **/",
		"pub func free_region = () {",
		"\trelease_finished()",
		"\tconst from = region_marks.length - REGION_SIZE",
		"\tif from < 0 {",
		"\t\treturn",
		"\t}",
		...free,
		`\tints.free_briefs(region_marks.at_or(from + ${some.length}, 0))`,
		`\tstrs.free_briefs(region_marks.at_or(from + ${some.length + 1}, 0))`,
		`\tdicts.free_briefs(region_marks.at_or(from + ${some.length + 2}, 0))`,
		`\tfree_brief_helds(region_marks.at_or(from + ${some.length + 3}, 0))`,
		`\tfree_brief_values(region_marks.at_or(from + ${some.length + 4}, 0))`,
		"}",
		"",
		"pub func end_region = () {",
		"\tfree_region()",
		"\tconst length = region_marks.length - REGION_SIZE",
		"\twhile region_marks.length > length {",
		"\t\tconst gone = region_marks.pop()",
		"\t}",
		"}",
		"",
		"pub func report_pools_used = () {",
		"\tis_reporting = true",
		"}",
		"",
		"func report_one = (string name, int used, int count) {",
		"\tif count > 20000 {",
		'\t\tConsole.write_error_line("\\{name}: \\{used} of \\{count}")',
		"\t}",
		"}",
		"",
		"/** Print how much each large pool holds, to see where memory goes (`NOMEN_POOLS=1`). **/",
		"pub func report_memory = (string when) {",
		"\tif !is_reporting {",
		"\t\treturn",
		"\t}",
		'\tConsole.write_error_line("== \\{when}")',
		...report,
		"}",
		"",
		...out,
	].join("\n");
}

/** Where a function that starts at `at` ends. */
function end_of(text, at) {
	const close = /\n\}(?=\n|$)|\n(?=\n|$)/g;
	const line = text.slice(at, text.indexOf("\n", at));
	if (/=>/.test(line) && !line.endsWith("{")) {
		close.lastIndex = at;
		const m = close.exec(text);
		return m[0] === "\n}" ? m.index + 2 : m.index;
	}
	return text.indexOf("\n}", at) + 2;
}

/** Skips a parameter's default. */
Reader.prototype.expression_or_skip = function () {
	if (this.take("=")) this.expression();
	else this.i++;
};
