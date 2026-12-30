// The statement and expression side of the translator: TypeScript in, Nomen
// out, one file per module. See types.mjs for how each type is stored.
import { past } from "./copies.mjs";
import { pool_of } from "./records.mjs";
import { same, short_name, ts } from "./types.mjs";
const SK = ts.SyntaxKind;
const TF = ts.TypeFlags;

const RESERVED = new Set(
	`pub private internal readonly struct class trait enum error bitset extend func var const mv ref out
	view import return if else switch match try catch case for of while break continue async panic todo
	let as swap foreign unsafe true false null self string int bool char float uint ptr type
	mixed ints strs dicts regexes hold write
	asm auto do default double extern goto inline long register restrict short signed sizeof static typedef typeof
	union unsigned void volatile INT64_MIN INT64_MAX UINT64_MAX NULL EOF`.split(/\s+/),
);
export const snake = (s) =>
	s
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
		.toLowerCase();
export const quote = (s) =>
	`"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\r/g, "\\r").replace(/\0/g, "\\0")}"`;

const handle = (r) => !["str", "num", "bool", "none", "fn"].includes(r.k);
/** The Nomen type a rep is stored in. */
export function nm_type(r) {
	if (r.k === "str") return "string";
	if (r.k === "bool") return "bool";
	if (r.k === "fn") {
		const ret = r.ret.k === "none" ? "" : `out ${nm_type(r.ret)}`;
		return `func (${[...r.params.map(nm_type), ret].filter(Boolean).join(", ")})`;
	}
	return "int";
}
export function none(r) {
	if (r.k === "str") return "NO_STR";
	if (r.k === "num") return "NO_INT";
	if (r.k === "bool") return "false";
	return "0";
}
const is_str = (r) => r.k === "str";
/** `boolean | undefined`, where the difference between the two is used. */
/** What a field holds: classes that disagree on it get a field each. */
export const slot_kind = (r) =>
	({
		str: "text",
		num: "number",
		bool: "flag",
		tri: "tri",
		mix: "mixed",
		fn: "func",
		held: "func",
	})[r.k] ??
	(r.k === "arr"
		? is_str(r.of ?? {})
			? "texts"
			: r.of?.k === "mix"
				? "items"
				: "list"
		: r.k === "map" || r.k === "set"
			? "dict"
			: "ref");
/** `[]`, which is a list of anything. */
const is_empty_list = (r) => r.k === "arr" && r.of?.k === "none";
const TRI = { k: "tri", opt: true };
/** The modules that compare and work out numbers with a fraction (runtime/fractions.nm). */
const FRACTIONAL = new Set([
	"declared_facts",
	"evaluate_const_condition",
	"flow_bounds",
	"loop_induction",
	"named_types",
	"overflow",
	"proof_note",
	"unset_values",
	"value_facts",
]);
const FRACTION_FUNCTIONS = {
	"<": "number_below",
	"<=": "number_at_most",
	">": "number_below",
	">=": "number_at_most",
	"+": "number_sum",
	"-": "number_difference",
	"*": "number_product",
	"/": "number_ratio",
};
/** A number that can only be whole, as it is written: a count, a position, or a limit with a name. */
const WHOLE =
	/^-?\d+$|^[A-Z_]+$|\b(?:i|j|dot|\w*depth|round|bits|size|length|charCodeAt\(.*\)|\w*offset)$/;
const COUNT = /\b(?:i|j|dot|\w*depth|round|bits|size|length)$/;
const wide = (r) => (r.k === "bool" && r.opt ? TRI : r);
const arr = (r) => (r.of && is_str(r.of) ? "strs" : "ints");

export class Emitter {
	constructor(types, by_hand) {
		this.types = types;
		this.by_hand = by_hand; // the names the hand-written modules use
		this.checker = types.checker;
		this.names = new Map(); // symbol -> top-level name
		this.restart();
	}
	/** Forget everything emitted, but keep the types met. */
	restart() {
		this.names.clear();
		this.taken = new Set(this.by_hand);
		this.records = new Map(); // rec -> Map(field -> rep)
		this.regexes = [];
		/** Every module's variables, which last as long as the program. */
		this.roots = [];
		this.used_ctor = new Set();
		for (const k of [
			"listers",
			"made",
			"with_fields",
			"copied",
			"assigned_all",
			"reflected",
			"entry_kinds",
			"layouts",
			"shared",
			"lifts",
			"analysed",
			"fn",
			"signatures",
		])
			this[k] = undefined;
		this.stack = [];
		this.types.cache.clear();
		this.collect_names();
		this.collect_tris();
		this.collect_held();
		this.collect_walks();
		this.collect_fields();
	}
	/**
	 * Function parameters that a nested function uses, or that are stored.
	 * Nomen can't capture or keep those, so they are passed as handles (see `hold`).
	 */
	collect_held() {
		if (this.held_params) return;
		this.held_params = new Set();
		const passed = [];
		const owner = (n) => {
			for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return p;
		};
		const visit = (n) => {
			if (ts.isIdentifier(n)) {
				const p = n.parent;
				const s = ts.isShorthandPropertyAssignment(p)
					? this.checker.getShorthandAssignmentValueSymbol(p)
					: this.checker.getSymbolAtLocation(n);
				const d = s?.valueDeclaration;
				const kept =
					ts.isShorthandPropertyAssignment(p) ||
					(ts.isPropertyAssignment(p) && p.initializer === n) ||
					ts.isArrayLiteralExpression(p) ||
					ts.isReturnStatement(p) ||
					(ts.isVariableDeclaration(p) && p.initializer === n) ||
					(ts.isBinaryExpression(p) && p.right === n && p.operatorToken.kind === SK.EqualsToken);
				if (
					d &&
					ts.isParameter(d) &&
					d.name !== n &&
					this.types.rep(this.checker.getTypeAtLocation(d)).k === "held" &&
					(kept || owner(n) !== d.parent)
				)
					this.held_params.add(s);
				// Passed on: held if where it goes is.
				if (d && ts.isParameter(d) && ts.isCallExpression(p) && p.arguments.includes(n)) {
					const to = this.checker.getResolvedSignature(p)?.parameters[p.arguments.indexOf(n)];
					if (to) passed.push([s, to]);
				}
			}
			ts.forEachChild(n, visit);
		};
		for (const s of this.types.files) visit(s);
		for (let again = true; again;) {
			again = false;
			for (const [from, to] of passed) {
				if (!this.held_params.has(to) || this.held_params.has(from)) continue;
				this.held_params.add(from);
				again = true;
			}
		}
	}
	/**
	 * Node parameters of walks that go through every key. They're given whatever
	 * a node holds (a `switch`'s cases, types), so they aren't always nodes.
	 */
	collect_walks() {
		if (this.walked) return;
		this.walked = new Set();
		const rep = (e) => this.types.rep(this.checker.getTypeAtLocation(e));
		const plain = (e) => {
			while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e))
				e = e.expression;
			return e;
		};
		const keyed = new Set();
		const calls = [];
		const visit = (n) => {
			if (ts.isCallExpression(n)) {
				if (/^Object\.(keys|values|entries)$/.test(n.expression.getText()) && n.arguments.length) {
					const d =
						ts.isIdentifier(plain(n.arguments[0])) &&
						this.checker.getSymbolAtLocation(plain(n.arguments[0]))?.valueDeclaration;
					if (d && ts.isParameter(d) && rep(d).k === "node")
						keyed.add(this.checker.getSymbolAtLocation(d.name));
				}
				const params = this.checker.getResolvedSignature(n)?.parameters ?? [];
				n.arguments.forEach((x, i) => {
					if (params[i] && plain(x) !== x && rep(plain(x)).k === "mix") calls.push(params[i]);
				});
			}
			ts.forEachChild(n, visit);
		};
		for (const s of this.types.files) visit(s);
		for (const s of calls) if (keyed.has(s)) this.walked.add(s);
		if (process.env.WALKS)
			for (const s of this.walked)
				console.log(
					s.valueDeclaration.getSourceFile().fileName.replace(/.*src\//, ""),
					s.valueDeclaration.parent.name?.text ?? s.valueDeclaration.parent.parent.name?.text,
					s.name,
				);
	}
	/** Fields and parameters whose `false` and `undefined` are told apart. */
	collect_tris() {
		if (this.tri_fields) return;
		this.tri_fields = new Set();
		this.tri_symbols = new Set();
		const note = (n) => {
			const e = this.strip(n);
			const r = this.types.rep(this.checker.getTypeAtLocation(e));
			if (r.k !== "bool") return;
			if (ts.isPropertyAccessExpression(e)) this.tri_fields.add(e.name.text);
			else if (ts.isIdentifier(e)) this.tri_symbols.add(this.checker.getSymbolAtLocation(e));
		};
		const visit = (n) => {
			if (ts.isBinaryExpression(n)) {
				const word = n.operatorToken.getText();
				if (/^[!=]==?$/.test(word)) {
					for (const [x, y] of [
						[n.left, n.right],
						[n.right, n.left],
					]) {
						const z = this.strip(y);
						if (z.kind === SK.FalseKeyword || this.is_undefined(z)) note(x);
					}
				} else if (word === "??" && this.strip(n.right).kind !== SK.FalseKeyword) note(n.left);
			}
			ts.forEachChild(n, visit);
		};
		for (const s of this.types.files) visit(s);
	}
	/** The rep of a parameter, field or variable's declaration. */
	declared_rep(node, symbol) {
		const r = this.types.rep(this.checker.getTypeAtLocation(node));
		if (
			r.k === "held" &&
			ts.isParameter(node) &&
			!r.opt &&
			!node.questionToken &&
			!node.initializer &&
			!this.held_params.has(symbol)
		)
			return { ...r, k: "fn" };
		if (
			this.walked.has(
				symbol ?? (ts.isIdentifier(node.name) && this.checker.getSymbolAtLocation(node.name)),
			)
		)
			return { k: "mix", any: true, opt: r.opt };
		return r.k === "bool" && this.tri_symbols.has(symbol) ? TRI : r;
	}
	field_rep(p) {
		const r = this.types.rep(this.checker.getTypeOfSymbol(p));
		return r.k === "bool" && this.tri_fields.has(p.name) ? TRI : r;
	}
	problem(kind, node) {
		this.types.problem(kind, node);
	}

	module_name(s) {
		const rel = short_name(s).replace(/\.ts$/, "");
		return rel
			.replace(
				/^(check|parse|build_common|build_aarch64|build_c|build_js|nodes|types)\/(utils\/)?/,
				(_, a) => (a.startsWith("build") ? a + "_" : ""),
			)
			.replace(/\//g, "_");
	}

	/** Every top-level declaration gets a name of its own across all files. */
	collect_names() {
		const wanted = new Map();
		// A variable can't share its name with a parameter, and every field is one of its `make_` function's.
		const fields = new Set();
		const visit = (n) => {
			if (
				(ts.isPropertySignature(n) ||
					ts.isPropertyDeclaration(n) ||
					ts.isPropertyAssignment(n) ||
					ts.isShorthandPropertyAssignment(n)) &&
				ts.isIdentifier(n.name)
			)
				fields.add(n.name.text);
			ts.forEachChild(n, visit);
		};
		for (const s of this.types.files) visit(s);
		for (const s of this.types.files) {
			for (const d of s.statements) {
				const list = ts.isVariableStatement(d) ? d.declarationList.declarations : [d];
				for (const x of list) {
					if (!x.name || !ts.isIdentifier(x.name)) continue;
					if (!ts.isFunctionDeclaration(x) && !ts.isVariableDeclaration(x)) continue;
					if (ts.isFunctionDeclaration(x) && !x.body) continue;
					const symbol = this.checker.getSymbolAtLocation(x.name);
					const n = x.name.text;
					if (!wanted.has(n)) wanted.set(n, []);
					const exported = !!(ts.getCombinedModifierFlags(x) & ts.ModifierFlags.Export);
					wanted.get(n).push({ symbol, exported, s, is_func: ts.isFunctionDeclaration(x) });
				}
			}
		}
		for (const [n, list] of wanted) {
			const folder = (x) => short_name(x.s).split("/")[0];
			list.sort(
				(a, b) =>
					b.exported - a.exported ||
					(folder(a) === "check" ? -1 : 0) - (folder(b) === "check" ? -1 : 0),
			);
			list.forEach((x, i) => {
				let name = RESERVED.has(n) ? `${n}_` : n;
				if (i) name = `${n}__${snake(this.module_name(x.s))}`;
				else if (fields.has(n) && !x.is_func) name = `${n}_`;
				while (this.taken.has(name)) name += "_";
				this.taken.add(name);
				this.names.set(x.symbol, name);
			});
		}
	}

	/** Fields of each record, by every type that shares it. */
	collect_fields() {
		const T = this.types;
		const add = (rec, name, rep, node) => {
			if (rep.k === "none" || this.getter(rec, name)) return;
			if (!this.records.has(rec)) this.records.set(rec, new Map());
			const fields = this.records.get(rec);
			const list = fields.get(name) ?? [];
			for (const x of list) this.unify(x, rep);
			const like = list.find((x) => slot_kind(x) === slot_kind(rep));
			if (!like) list.push({ ...rep });
			fields.set(name, list);
		};
		for (const [k, i] of T.info) {
			if (k === "{}") continue;
			for (const t of i.types) {
				const r = T.rep(t);
				if (r.k !== "obj" && r.k !== "node") continue;
				const rec = this.record_of(r);
				for (const p of t.getProperties()) {
					const d = p.valueDeclaration;
					if (
						d &&
						(ts.isMethodDeclaration(d) ||
							ts.isGetAccessor(d) ||
							ts.isSetAccessor(d) ||
							ts.isMethodSignature(d))
					)
						continue;
					add(rec, p.name, this.field_rep(p));
				}
			}
		}
		add("Node", "last_use_move_original", { k: "node" });
		add("Node", "last_use_move_param", { k: "mix", any: true });
		add("ParseStatus", "__tuple_destructure_counter", { k: "num" });
		// `value?: unknown` and `statements?: unknown[]` are ways to look at what's declared elsewhere.
		for (const fields of this.records.values()) {
			for (const [name, list] of fields) {
				const lists = list.some((x) => x.k === "arr" && slot_kind(x) !== "items");
				const filled = list.some((x) => x.k === "arr" && !is_empty_list(x));
				const typed = list.filter(
					(x) =>
						!(x.k === "mix" && !x.of) &&
						!(lists && slot_kind(x) === "items") &&
						!(filled && is_empty_list(x)),
				);
				// A field that takes a tagged value keeps all of them tagged: in a slot of
				// its own, a reader of one kind wouldn't see it.
				const tagged = typed.find((x) => x.k === "mix");
				if (typed.length) fields.set(name, tagged ? [tagged] : typed);
			}
		}
		// With other slots beside it, a flag has to be able to say it isn't set.
		for (const fields of this.records.values()) {
			for (const [name, list] of fields)
				if (list.length > 1)
					fields.set(
						name,
						list.map((x) => (x.k === "bool" ? { ...TRI } : x)),
					);
		}
		if (process.env.SLOTS)
			for (const [rec, fields] of this.records)
				for (const [name, list] of fields)
					if (list.length > 1) console.log(rec, name, list.map(slot_kind).join(" "));
		this.settle();
	}
	/** Values that meet share a record; the next pass uses it. */
	unify(a, b, node) {
		if (!a || !b) return;
		if (a.k === "mix" || b.k === "mix" || a.k === "handle" || b.k === "handle") return;
		if (a.k === "set" && b.k === "arr") return;
		if ((a.k === "obj" && b.k === "node") || (a.k === "node" && b.k === "obj")) {
			const [o, n] = a.k === "obj" ? [a, b] : [b, a];
			if (this.types.to_node(o) || this.types.loosen(n)) this.changed = true;
			else if (node) this.problem(`${o.rec} used as node`, node);
			return;
		}
		if (a.k === "obj" && b.k === "obj") {
			if (a.rec === b.rec) return;
			if (this.types.join(a.rec, b.rec)) this.changed = true;
			else if (this.types.loosen(b) || this.types.loosen(a)) this.changed = true;
			else if (node) this.problem(`${a.rec} used as ${b.rec}`, node);
			return;
		}
		if (a.k === "map" && b.k === "map") this.unify(a.key, b.key, node);
		if (["arr", "map"].includes(a.k) && a.k === b.k) return this.unify(a.of, b.of, node);
		if (a.k === "set" && b.k === "set") return this.unify(a.key, b.key, node);
		if (a.k === "tuple" && b.k === "tuple")
			return a.of.forEach((x, i) => this.unify(x, b.of[i], node));
		if (a.k !== b.k && node && handle(a) && handle(b) && a.k !== "tri" && b.k !== "tri")
			this.problem(`${a.k} used as ${b.k}`, node);
	}
	/** Types every field settled on: `any` says nothing beside a real one. */
	settle() {
		for (const fields of this.records.values()) {
			for (const [name, list] of fields) {
				const typed = list.filter((x) => !x.any);
				if (typed.length) fields.set(name, typed);
			}
		}
	}
	record_of(r) {
		if (r.k === "tuple") return this.tuple_record(r);
		return r.k === "node" ? "Node" : (r.rec ?? "Unknown");
	}
	pool(rec) {
		return `${snake(rec)}_pool`;
	}
	field(rec, name, rep) {
		const list = this.records.get(rec)?.get(name);
		const clean = RESERVED.has(name) ? `${name}_` : name.replace(/\W/g, "_");
		if (!list) return { name: clean, rep, missing: true };
		if (rep.k === "bool" && list.some((x) => x.k === "tri") && !list.some((x) => x.k === "bool"))
			rep = TRI;
		let at = list.findIndex((x) => slot_kind(x) === slot_kind(rep));
		if (is_empty_list(rep)) at = list.findIndex((x) => x.k === "arr");
		if (at < 0) {
			at = 0;
			if (list.length > 1)
				this.problem(
					`ambiguous field ${rec}.${name} as ${rep.k} of ${list.map((x) => x.k)}`,
					this.fn?.node,
				);
		}
		const suffix = at === 0 ? "" : `_${slot_kind(list[at])}`;
		return { name: clean + suffix, rep: list[at] };
	}

	// ---- files ----

	file(s) {
		this.source = s;
		this.out = [];
		this.lifted = [];
		this.inits = [];
		this.globals = [];
		for (const d of s.statements) {
			if (ts.isFunctionDeclaration(d) && d.body) {
				this.top_function(d, this.names.get(this.checker.getSymbolAtLocation(d.name)));
			} else if (ts.isVariableStatement(d)) {
				for (const v of d.declarationList.declarations) this.global(v, d);
			} else if (ts.isClassDeclaration(d)) {
				// A thrown error is a flag here (see `refuses`).
				if (!d.heritageClauses?.some((h) => /\bError$/.test(h.getText()))) this.class(d);
			} else if (ts.isIterationStatement(d) || ts.isExpressionStatement(d)) {
				// The rest of a table that is filled by a loop: a function to call for it.
				const name = `init_${snake(this.module_name(s))}_${this.inits.length}`;
				this.begin(d);
				this.analyse(d);
				this.fn.name = name;
				this.stmts([d]);
				this.finish(name, [], this.fn.ret, this.doc(d));
				this.inits.push(`${name}()`);
			}
		}
		const init = `init_${snake(this.module_name(s))}`;
		let text = "import System\n\n";
		if (this.globals.length) text += this.globals.join("\n") + "\n\n";
		if (this.inits.length) text += `pub func ${init} = () {\n${this.inits.join("\n")}\n}\n\n`;
		text += [...this.out, ...this.lifted].join("\n\n") + "\n";
		return { text, init: this.inits.length ? init : undefined };
	}

	doc(node) {
		const text = this.source.text;
		const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
		return ranges.map((r) => this.comment(text.slice(r.pos, r.end))).join("\n");
	}
	comment(c) {
		if (c.startsWith("//")) return c;
		const lines = c
			.replace(/^\/\*\*?/, "")
			.replace(/\*+\/$/, "")
			.split("\n")
			.map((l) => l.replace(/^\s*\* ?/, "").trimEnd());
		while (lines.length && !lines[0].trim()) lines.shift();
		while (lines.length && !lines.at(-1).trim()) lines.pop();
		if (lines.length) lines[0] = lines[0].trimStart();
		return lines.map((l) => `// ${l}`.trimEnd()).join("\n");
	}

	global(v, stmt) {
		const doc = this.doc(stmt);
		if (!ts.isIdentifier(v.name)) return this.problem("global destructuring", v);
		const name = this.names.get(this.checker.getSymbolAtLocation(v.name));
		const init = v.initializer && this.strip(v.initializer);
		if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)))
			return this.top_function(init, name, doc);
		const rep = this.types.rep(this.checker.getTypeAtLocation(v.name));
		if (doc) this.globals.push(doc);
		const text = init && this.literal(init);
		if (text !== undefined && stmt.declarationList.flags & ts.NodeFlags.Const) {
			this.globals.push(`pub const ${name} = ${text}`);
			return;
		}
		this.globals.push(`pub var ${name} = ${rep.k === "str" ? "NO_STR.copy()" : none(rep)}`);
		this.roots.push({ name, rep });
		if (!init) return;
		this.analyse(v);
		this.begin(v);
		this.fn.ret = { k: "none" };
		const e = this.own(this.expr(init, rep));
		this.inits.push(...this.fn.temps_out(), ...this.fn.lines, `${name} = ${e}`);
		this.end();
	}
	literal(e) {
		if (ts.isStringLiteralLike(e)) return quote(e.text);
		if (ts.isNumericLiteral(e) && /^\d+$/.test(e.text)) return e.text;
		if (
			ts.isPrefixUnaryExpression(e) &&
			e.operator === SK.MinusToken &&
			ts.isNumericLiteral(e.operand)
		)
			return `-${e.operand.text}`;
		if (e.kind === SK.TrueKeyword) return "true";
		if (e.kind === SK.FalseKeyword) return "false";
	}

	/** A class becomes a constructor function and one function per method. */
	class(d) {
		const cls = this.types.classes.get(d.name.text);
		const rec = this.types.rep(cls.type);
		const pool = this.pool(this.record_of(rec));
		const ctor = d.members.find((m) => ts.isConstructorDeclaration(m) && m.body);
		this.begin(d);
		const f = this.fn;
		f.self = "built";
		f.used.add("built");
		f.self_rep = rec;
		f.ret = { ...rec };
		const chain = [];
		for (let c = cls; c; c = c.base) chain.unshift(c);
		let owner = ctor;
		for (let c = cls; !owner && c.base;) {
			c = c.base;
			owner = c.decl.members.find((m) => ts.isConstructorDeclaration(m) && m.body);
		}
		const params = owner ? this.params(owner.parameters) : [];
		f.lines.push(`const built = ${pool}.add(${this.record_of(rec)}())`);
		const run = (c) => {
			const own = c.decl.members.find((m) => ts.isConstructorDeclaration(m) && m.body);
			const fields = () => {
				for (const m of c.decl.members) {
					if (ts.isPropertyDeclaration(m) && m.initializer) {
						const fr = this.field_rep(this.checker.getSymbolAtLocation(m.name));
						const at = this.field(this.record_of(rec), m.name.text, fr);
						f.lines.push(
							`${pool_of(this, this.record_of(rec), m.name.text)}.edit(built).${at.name} = ${this.own(this.expr(m.initializer, at.rep))}`,
						);
					}
				}
			};
			if (!own) {
				if (c.base) run(c.base);
				return fields();
			}
			let done = false;
			const start = f.lines.length;
			// `constructor(private status: Status)` declares a field and sets it.
			const own_params = () => {
				for (const p of own.parameters) {
					if (!ts.isParameterPropertyDeclaration(p, own)) continue;
					const symbol = this.checker.getSymbolsOfParameterPropertyDeclaration(p, p.name.text)[1];
					const at = this.field(this.record_of(rec), p.name.text, this.field_rep(symbol));
					f.lines.push(
						`${pool_of(this, this.record_of(rec), p.name.text)}.edit(built).${at.name} = ${this.own(this.expr(p.name, at.rep))}`,
					);
				}
			};
			if (!c.base) own_params();
			for (const st of own.body.statements) {
				this.analyse(own);
				const call =
					ts.isExpressionStatement(st) && ts.isCallExpression(st.expression) && st.expression;
				if (call && call.expression.kind === SK.SuperKeyword) {
					const base_ctor = this.ctor_of(c.base);
					if (base_ctor) {
						f.lines.push("{");
						base_ctor.parameters.forEach((p, i) => {
							const symbol = this.checker.getSymbolAtLocation(p.name);
							const pr = this.types.rep(this.checker.getTypeAtLocation(p.name));
							const a = call.arguments[i];
							const text = a ? this.expr(a, pr) : { code: none(pr), own: true };
							const local = this.local(symbol, p.name.text, pr);
							f.lines.push(`const ${local} = ${this.own(text)}`);
						});
						run(this.owner_of(c.base));
						f.lines.push("}");
					}
					fields();
					own_params();
					done = true;
				} else this.stmt(st);
			}
			if (!done && !c.base) {
				// Field initializers run before the constructor body.
				const body = f.lines.splice(start);
				fields();
				f.lines.push(...body);
			}
		};
		run(cls);
		f.lines.push("return built");
		this.finish(`new_${snake(d.name.text)}`, params, rec, this.doc(d));
		for (const m of d.members) {
			if (!(ts.isMethodDeclaration(m) || ts.isGetAccessor(m) || ts.isSetAccessor(m)) || !m.body)
				continue;
			const is_static = !!(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static);
			const name = `${snake(d.name.text)}_${ts.isSetAccessor(m) ? "set_" : ""}${m.name.text}`;
			this.top_function(m, name, undefined, is_static ? undefined : rec);
		}
	}
	owner_of(c) {
		return c;
	}
	ctor_of(c) {
		for (; c; c = c.base) {
			const own = c.decl.members.find((m) => ts.isConstructorDeclaration(m) && m.body);
			if (own) return own;
		}
	}

	// ---- functions ----

	begin(node, outer) {
		const fn = {
			node,
			outer,
			lines: [],
			temps: [],
			locals: new Map(),
			used: new Set(),
			ret: { k: "none" },
			breaks: [],
			temps_out() {
				return this.temps.splice(0);
			},
		};
		this.stack ??= [];
		this.stack.push(this.fn);
		this.fn = fn;
		return fn;
	}
	end() {
		this.fn = this.stack.pop();
	}
	unique(want) {
		let base = want.replace(/\W/g, "_").replace(/^_+(?=\d)/, "n");
		if (
			RESERVED.has(base) ||
			this.taken.has(base) ||
			base === "self" ||
			/^(new|copy|make|assign)_[a-z]/.test(base)
		)
			base += "_";
		let name = base;
		for (let i = 2; this.fn.used.has(name); i++) name = `${base}${i}`;
		this.fn.used.add(name);
		return name;
	}
	local(symbol, want, rep, extra) {
		const name = this.unique(want);
		this.fn.locals.set(symbol, { name, rep, ...extra });
		return name;
	}
	temp(rep) {
		const name = this.unique("kept");
		this.fn.temps.push(`var ${name} = ${rep.k === "str" ? '""' : none(rep)}`);
		return name;
	}

	params(list, lead = []) {
		const out = [...lead];
		for (const p of list) {
			const rep = this.declared_rep(
				p,
				ts.isIdentifier(p.name) && this.checker.getSymbolAtLocation(p.name),
			);
			const real = rep;
			if (!ts.isIdentifier(p.name)) {
				const name = this.unique("given");
				out.push(`${nm_type(real)} ${name}`);
				this.destructure(p.name, { code: name, rep: real });
				continue;
			}
			const symbol = this.checker.getSymbolAtLocation(p.name);
			const name = this.unique(p.name.text);
			const plain = p.initializer && real.k !== "tri" ? this.literal(p.initializer) : undefined;
			const optional = !!p.questionToken || !!p.initializer;
			let text = `${nm_type(real)} ${name}`;
			if (optional && real.k !== "fn") text += ` = ${plain ?? none(real)}`;
			if (p.initializer && plain === undefined) {
				const inner = this.unique(p.name.text);
				const wide = { ...real, opt: true };
				this.fn.lines.push(
					`const ${inner} = if ${this.missing({ code: name, rep: wide })} -> ${this.own(this.expr(p.initializer, real))} else -> ${is_str(real) ? `${name}.copy()` : name}`,
				);
				this.fn.locals.set(symbol, { name: inner, rep: real });
			} else if (this.assigned(symbol)) {
				const inner = this.unique(p.name.text);
				if (this.is_cell(symbol))
					this.fn.lines.push(`const ${inner} = ${this.new_cell(real, name)}`);
				else this.fn.lines.push(`var ${inner} = ${is_str(real) ? `${name}.copy()` : name}`);
				this.fn.locals.set(symbol, { name: inner, rep: real, cell: this.is_cell(symbol) });
			} else this.fn.locals.set(symbol, { name, rep: real });
			out.push(text);
		}
		return out;
	}

	return_rep(node) {
		const sig = this.checker.getSignatureFromDeclaration(node);
		const t = this.checker.getReturnTypeOfSignature(sig);
		return wide(this.types.rep(t));
	}

	top_function(node, name, doc, self_rep) {
		if (this.overrides?.has(`${this.module_name(this.source)}.${name}`)) return;
		this.begin(node);
		this.analyse(node);
		const lead = [];
		if (self_rep) {
			lead.push("int this");
			this.fn.used.add("this");
			this.fn.self = "this";
			this.fn.self_rep = self_rep;
		}
		this.fn.name = name;
		this.fn.ret = this.return_rep(node);
		const params = this.params(node.parameters, lead);
		this.body(node.body);
		this.finish(name, params, this.fn.ret, doc ?? this.doc(node));
	}

	/** A call with no value here: `() => list.push(x)` gives a length in JS. */
	gives_nothing(b) {
		const e = this.strip(b);
		return (
			this.rep(b).k === "none" ||
			(ts.isPropertyAccessExpression(e.expression) &&
				/^(push|unshift)$/.test(e.expression.name.text) &&
				this.rep(e.expression.expression).k === "arr")
		);
	}

	body(b) {
		if (ts.isBlock(b)) {
			this.stmts(b.statements);
			if (this.fn.ret.k !== "none" && this.falls_through(b.statements))
				this.fn.lines.push(`return ${this.none_value(this.fn.ret)}`);
		} else if (
			this.fn.ret.k !== "none" &&
			ts.isCallExpression(this.strip(b)) &&
			this.gives_nothing(b)
		) {
			this.flush(this.as_statement(this.expr_statement(b)));
			this.flush(`return ${this.none_value(this.fn.ret)}`);
		} else {
			const e = this.expr(b, this.fn.ret);
			this.flush(this.fn.ret.k === "none" ? this.as_statement(e) : `return ${this.own(e)}`);
		}
	}
	none_value(r) {
		return is_str(r) ? "NO_STR.copy()" : none(r);
	}
	finish(name, params, ret, doc, share) {
		const f = this.fn;
		const sig = [...params, ret.k === "none" ? "" : `out ${nm_type(ret)}`]
			.filter(Boolean)
			.join(", ");
		const body = `(${sig}) {\n${[...f.temps, ...f.lines].join("\n")}\n}`;
		const text = `${doc ? doc + "\n" : ""}pub func ${name} = ${body}`;
		this.end();
		if (share) {
			this.shared ??= new Map();
			if (this.shared.has(body)) {
				this.taken.delete(name);
				return this.shared.get(body);
			}
			this.shared.set(body, name);
		}
		if (this.fn) this.lifted.push(text);
		else {
			this.out.push(text, ...this.lifted);
			this.lifted = [];
		}
		return name;
	}

	falls_through(list) {
		const s = list.at(-1);
		if (!s) return true;
		if (ts.isReturnStatement(s) || ts.isThrowStatement(s) || ts.isContinueStatement(s))
			return false;
		if (ts.isBlock(s)) return this.falls_through(s.statements);
		if (ts.isTryStatement(s))
			return (
				this.falls_through(s.tryBlock.statements) ||
				(!!s.catchClause && this.falls_through(s.catchClause.block.statements))
			);
		if (ts.isIfStatement(s))
			return (
				!s.elseStatement ||
				this.falls_through([s.thenStatement]) ||
				this.falls_through([s.elseStatement])
			);
		return true;
	}

	// ---- captures ----

	/** What every nested function reads and writes of the ones around it. */
	analyse(root) {
		if (this.analysed === root) return;
		this.analysed = root;
		const c = this.checker;
		this.writes = new Map(); // symbol -> count of assignments
		this.captures = new Map(); // nested fn -> Map(symbol -> written)
		this.nested = new Map(); // symbol -> nested function bound to it
		this.escapes = new Set();
		const calls = new Map();
		const inside = (s) => {
			const d = s?.valueDeclaration;
			if (!d) return false;
			for (let p = d; p; p = p.parent) if (p === root) return d !== root;
			return false;
		};
		const written = (n) => {
			const p = n.parent;
			if (
				ts.isBinaryExpression(p) &&
				p.left === n &&
				p.operatorToken.kind >= SK.FirstAssignment &&
				p.operatorToken.kind <= SK.LastAssignment
			)
				return true;
			if (
				(ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) &&
				(p.operator === SK.PlusPlusToken || p.operator === SK.MinusMinusToken)
			)
				return true;
			if ((ts.isForOfStatement(p) || ts.isForInStatement(p)) && p.initializer === n) return true;
			if (ts.isArrayLiteralExpression(p) && ts.isBinaryExpression(p.parent) && p.parent.left === p)
				return true;
			if (
				ts.isShorthandPropertyAssignment(p) &&
				ts.isObjectLiteralExpression(p.parent) &&
				ts.isBinaryExpression(p.parent.parent) &&
				p.parent.parent.left === p.parent
			)
				return true;
			return false;
		};
		const visit = (n, chain) => {
			const nested = n !== root && ts.isFunctionLike(n) && n.body;
			if (nested) {
				this.captures.set(n, new Map());
				calls.set(n, new Set());
				const holder = ts.isFunctionDeclaration(n)
					? n.name
					: ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name)
						? n.parent.name
						: undefined;
				if (holder) this.nested.set(c.getSymbolAtLocation(holder), n);
				chain = [...chain, n];
			}
			if (
				ts.isIdentifier(n) &&
				!(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
				!(ts.isPropertyAssignment(n.parent) && n.parent.name === n)
			) {
				let s = c.getSymbolAtLocation(n);
				if (ts.isShorthandPropertyAssignment(n.parent))
					s = c.getShorthandAssignmentValueSymbol(n.parent);
				if (
					inside(s) &&
					!(ts.isVariableDeclaration(n.parent) && n.parent.name === n) &&
					!(ts.isParameter(n.parent) && n.parent.name === n) &&
					!(ts.isFunctionDeclaration(n.parent) && n.parent.name === n) &&
					!ts.isBindingElement(n.parent)
				) {
					const w = written(n);
					if (w) this.writes.set(s, (this.writes.get(s) ?? 0) + 1);
					const d = s.valueDeclaration;
					for (const fn of chain) {
						let own = false;
						for (let p = d; p; p = p.parent) if (p === fn) own = true;
						if (own && d !== fn) continue;
						const map = this.captures.get(fn);
						map.set(s, map.get(s) || w);
					}
					const called = ts.isCallExpression(n.parent) && n.parent.expression === n;
					if (!called) this.escapes.add(s);
				}
			}
			ts.forEachChild(n, (x) => visit(x, chain));
		};
		visit(root, []);
		// A captured nested function brings its own captures along.
		for (let again = true; again;) {
			again = false;
			for (const [fn, map] of this.captures) {
				for (const [s] of [...map]) {
					const g = this.nested.get(s);
					if (!g) continue;
					for (const [t, w] of this.captures.get(g)) {
						const d = t.valueDeclaration;
						let own = false;
						for (let p = d; p; p = p.parent) if (p === fn) own = true;
						if (own) continue;
						if (!map.has(t) || (w && !map.get(t))) {
							map.set(t, map.get(t) || w);
							again = true;
						}
					}
				}
			}
		}
		// Captured by a function used as a value, and changed: needs a cell.
		this.cells = new Set();
		const cell = (fn) => {
			for (const [s] of this.captures.get(fn))
				if (!this.nested.has(s) && this.writes.get(s)) this.cells.add(s);
		};
		for (const [s, fn] of this.nested) if (this.escapes.has(s)) cell(fn);
		for (const fn of this.captures.keys()) {
			if (ts.isFunctionDeclaration(fn)) continue;
			const p = fn.parent;
			if (ts.isVariableDeclaration(p)) continue;
			let direct = p;
			while (ts.isParenthesizedExpression(direct)) direct = direct.parent;
			if (ts.isCallExpression(direct) && this.strip(direct.expression) === fn) continue;
			if (ts.isCallExpression(p) && this.library_callback(p)) continue;
			cell(fn);
		}
	}
	assigned(s) {
		return (this.writes?.get(s) ?? 0) > 0;
	}
	is_cell(s) {
		return !!this.cells?.has(s);
	}
	new_cell(rep, code) {
		return is_str(rep)
			? `strs.with(strs.new(), ${code})`
			: `ints.with(ints.new(), ${rep.k === "bool" ? `if ${code} -> 1 else -> 0` : code})`;
	}
	library_callback(call) {
		const e = this.strip(call.expression);
		if (!ts.isPropertyAccessExpression(e)) return false;
		const r = this.types.rep(this.checker.getTypeAtLocation(e.expression));
		return ["arr", "map", "set", "str", "tuple"].includes(r.k);
	}

	/** Captured symbols of a nested function that are variables, in order. */
	captured(fn) {
		return [...(this.captures.get(fn) ?? [])]
			.filter(([s]) => !this.nested.has(s) || !this.nested_is_lifted(s))
			.map(([s, w]) => ({ s, w }));
	}
	nested_is_lifted() {
		return true;
	}

	/** Lift a nested function out; returns its name and capture list. */
	lift(node, want) {
		this.lifts ??= new Map();
		if (this.lifts.has(node)) return this.lifts.get(node);
		let name = `${this.fn.name ?? "init"}__${want}`;
		while (this.taken.has(name)) name += "_";
		this.taken.add(name);
		const caps = this.captured(node);
		const made = { name, caps };
		this.lifts.set(node, made);
		const outer = this.fn;
		this.begin(node, outer);
		this.fn.name = outer.name;
		this.fn.self = outer.self;
		this.fn.self_rep = outer.self_rep;
		const lead = this.capture_params(caps, outer);
		if (outer.self) {
			lead.unshift(`int ${outer.self}`);
			this.fn.used.add(outer.self);
			made.self = outer.self;
		}
		this.fn.ret = this.return_rep(node);
		const params = this.params(node.parameters, lead);
		this.body(node.body);
		const doc = ts.isFunctionDeclaration(node) ? this.doc(node) : "";
		this.finish(name, params, this.fn.ret, doc);
		return made;
	}
	capture_params(caps, outer) {
		return caps.map(({ s, w }) => {
			const known = outer.locals.get(s) ?? this.lookup(s, outer);
			const rep = known?.rep ?? this.types.rep(this.checker.getTypeOfSymbol(s));
			const cell = this.is_cell(s);
			const by_ref = w && !cell;
			const name = this.unique(s.name);
			this.fn.locals.set(s, { name, rep, cell, by_ref });
			return `${by_ref ? "ref " : ""}${cell ? "int" : nm_type(rep)} ${name}`;
		});
	}
	lookup(s, fn) {
		for (let f = fn ?? this.fn; f; f = f.outer) if (f.locals.has(s)) return f.locals.get(s);
	}
	capture_args(made) {
		const args = made.caps.map(({ s, w }) => {
			const l = this.lookup(s);
			if (!l) {
				this.problem(`captured before declared: ${s.name}`, s.valueDeclaration);
				return "0";
			}
			return w && !l.cell ? `ref ${l.name}` : l.name;
		});
		if (made.self) args.unshift(this.fn.self);
		return args;
	}

	/**
	 * A function used as a value. Passed straight to a parameter it is a
	 * lambda that passes the captures on; anywhere else it is held.
	 */
	fn_value(made, node, want) {
		const given = want?.k === "fn" || want?.k === "held";
		const rep = given ? want : this.types.rep(this.checker.getTypeAtLocation(node));
		if (rep.k === "fn") return { code: this.lambda(made, rep, node), rep };
		if (rep.k !== "held") {
			this.problem("function where none is wanted", node);
			return { code: "0", rep };
		}
		return { code: this.hold(made, rep, node), rep };
	}
	/**
	 * Nomen closures can only be moved, but these are shared: a held function
	 * is a handle to a record of which function it is and what it captured,
	 * and `call_held_…` picks the function to call.
	 */
	hold(made, rep, node) {
		const s = this.signature(rep);
		const args = this.capture_args(made);
		const caps = made.caps.map(({ s: symbol, w }) => {
			const l = this.lookup(symbol);
			if (w && !l.cell) this.problem("held function changes a captured variable", node);
			if (l.rep.k === "fn") this.problem("held function captures a parameter", node);
			return l.cell ? { k: "num", cell: l.rep } : l.rep;
		});
		if (made.self) {
			let cls = node;
			while (cls && !ts.isClassLike(cls)) cls = cls.parent;
			const holds = cls && this.types.rep(this.checker.getTypeAtLocation(cls));
			if (!holds) this.problem("held function of an unknown class", node);
			caps.unshift({ k: "num", holds });
		}
		let at = s.cases.findIndex((x) => x.name === made.name);
		if (at === -1) at = s.cases.push({ name: made.name, caps, node }) - 1;
		const numbers = args
			.map((a, i) =>
				is_str(caps[i]) ? undefined : caps[i].k === "bool" ? `if ${a} -> 1 else -> 0` : a,
			)
			.filter((a) => a !== undefined);
		const texts = args.filter((_, i) => is_str(caps[i]));
		return `hold(${at}, ${numbers.length ? this.list_of("ints", numbers) : "0"}, ${texts.length ? this.list_of("strs", texts) : "0"})`;
	}
	list_of(pool, items) {
		return items.reduce((made, x) => `${pool}.with(${made}, ${x})`, `${pool}.new()`);
	}
	signature(rep) {
		const kind = (r) =>
			r.k === "none"
				? "v"
				: r.k === "str"
					? "s"
					: r.k === "bool"
						? "b"
						: r.k === "mix"
							? "m"
							: r.k === "tri"
								? "t"
								: r.k === "fn"
									? "f"
									: r.k === "arr"
										? "a"
										: r.k === "set" || r.k === "map"
											? "d"
											: "n";
		const name = `call_held_${rep.params.map(kind).join("")}_${kind(rep.ret)}`;
		this.signatures ??= new Map();
		if (!this.signatures.has(name)) this.signatures.set(name, { name, rep, cases: [] });
		return this.signatures.get(name);
	}
	/** The functions that call held ones, one for each signature. */
	held_functions() {
		const out = [
			"import System",
			"",
			"mv struct HeldFunction {\n\tpub var which = 0\n\tpub var numbers = 0\n\tpub var texts = 0\n}",
			"",
			"pub var Pool<HeldFunction> held_function_pool = Pool<HeldFunction>()",
			"",
			"/** The first are for functions that capture nothing: each needs making only once. **/",
			`const PLAIN_HELD = ${Math.max(0, ...[...(this.signatures?.values() ?? [])].map((x) => x.cases.length))}`,
			"",
			"pub func init_held = () {\n\tconst zero = held_function_pool.add(HeldFunction())\n\tfor which of 0..PLAIN_HELD {\n\t\tconst made = held_function_pool.add(HeldFunction())\n\t\theld_function_pool.edit(made).which = which\n\t}\n}",
			"",
			"/** A function to call later, with what it captured. **/",
			"pub func hold = (int which, int numbers, int texts, out int) {\n\tif numbers == 0 && texts == 0 {\n\t\treturn which + 1\n\t}\n\tconst made = held_function_pool.add(HeldFunction())\n\theld_function_pool.edit(made).which = which\n\theld_function_pool.edit(made).numbers = numbers\n\theld_function_pool.edit(made).texts = texts\n\treturn made\n}",
			"",
			"/** Free one that won't be called again. **/",
			"pub func release_held = (int held) {\n\tif held <= PLAIN_HELD {\n\t\treturn\n\t}\n\tints.release(held_function_pool.at(held).numbers)\n\tstrs.release(held_function_pool.at(held).texts)\n\tif is_poisoned() {\n\t\theld_function_pool.edit(held).which = 0x7FFFFFFF\n\t\treturn\n\t}\n\theld_function_pool.release(held)\n}",
			"",
			"var List<int> brief_helds = List<int>()",
			"",
			"/** One that nothing lasting can hold, to be freed with the region it is made in (with its lists). **/",
			"pub func brief_held = (int held, out int) {\n\tif held > PLAIN_HELD {\n\t\tbrief_helds.push(held)\n\t}\n\treturn held\n}",
			"",
			"pub func brief_helds_made = (out int) => brief_helds.length",
			"",
			"pub func free_brief_helds = (int count) {\n\twhile brief_helds.length > count {\n\t\trelease_held(brief_helds.pop())\n\t}\n}",
			"",
		];
		for (const { name, rep, cases } of this.signatures?.values() ?? []) {
			const params = rep.params.map((p, i) => `${nm_type(p)} a${i}`);
			const ret = rep.ret.k === "none" ? [] : [`out ${nm_type(rep.ret)}`];
			out.push(`pub func ${name} = (${["int held", ...params, ...ret].join(", ")}) {`);
			out.push(
				"\tif held == 0 {",
				`\t\tfail("called undefined")${ret.length ? `\n\t\treturn ${none(rep.ret)}` : "\n\t\treturn"}`,
				"\t}",
			);
			if (cases.length)
				out.push(
					"\tconst numbers = held_function_pool.at(held).numbers",
					"\tconst texts = held_function_pool.at(held).texts",
					"\tmatch held_function_pool.at(held).which {",
				);
			cases.forEach((c, i) => {
				let n = 0;
				let t = 0;
				const caps = c.caps.map((r) =>
					is_str(r)
						? `strs.at(texts, ${t++})`
						: r.k === "bool"
							? `ints.at(numbers, ${n++}) != 0`
							: `ints.at(numbers, ${n++})`,
				);
				const made = this.passed(c.name, caps, rep, c.node);
				out.push(
					`\t\tcase ${i} {`,
					ret.length && !made.nothing ? `\t\t\treturn ${made.code}` : `\t\t\t${made.code}`,
					"\t\t}",
				);
			});
			if (cases.length)
				out.push("\t\tcase _ {", '\t\t\tfail("called an unknown function")', "\t\t}", "\t}");
			if (ret.length) out.push(`\treturn ${none(rep.ret)}`);
			out.push("}", "");
		}
		return out.join("\n");
	}
	/** A call of a lifted function with `a0, a1, …`, as `rep` wants it. */
	passed(name, args, rep, node) {
		const mine = node && this.return_rep(node);
		const takes = node ? node.parameters.length : rep.params.length;
		const given = rep.params.slice(0, takes).map((p, i) => {
			const want =
				node &&
				this.declared_rep(
					node.parameters[i],
					ts.isIdentifier(node.parameters[i].name) &&
						this.checker.getSymbolAtLocation(node.parameters[i].name),
				);
			return want && want.k !== "mix" ? this.coerce({ code: `a${i}`, rep: p }, want).code : `a${i}`;
		});
		let call = `${name}(${[...args, ...given].join(", ")})`;
		if (rep.ret.k !== "none" && mine?.k === "none") return { code: call, nothing: true };
		if (rep.ret.k !== "none" && mine) call = this.coerce({ code: call, rep: mine }, rep.ret).code;
		if (rep.ret.k === "none" && mine && mine.k !== "none") call = `const unused = ${call}`;
		return { code: call };
	}
	lambda(made, rep, node) {
		const mine = node && this.return_rep(node);
		const takes = node ? node.parameters.length : rep.params.length;
		const same_params =
			!node ||
			node.parameters.every(
				(p, i) =>
					!rep.params[i] ||
					nm_type(rep.params[i]) ===
						nm_type(
							this.declared_rep(
								p,
								ts.isIdentifier(p.name) && this.checker.getSymbolAtLocation(p.name),
							),
						),
			);
		const plain =
			same_params &&
			(!mine ||
				(nm_type(mine) === nm_type(rep.ret) &&
					(mine.k === "none") === (rep.ret.k === "none") &&
					takes === rep.params.length &&
					!((mine.k === "mix") ^ (rep.ret.k === "mix"))));
		if (!made.caps.length && !made.self && plain) return made.name;
		const strings = new Map();
		for (const { s } of made.caps) {
			const l = this.lookup(s);
			if (l && is_str(l.rep) && !l.cell) {
				const held = this.unique(`${l.name}_held`);
				this.fn.pre ??= [];
				this.fn.pre.push(`const ${held} = ${l.name}.copy()`);
				strings.set(l.name, held);
			}
		}
		const args = this.capture_args(made).map((a) => strings.get(a) ?? a);
		const params = rep.params.map((p, i) => ({ t: nm_type(p), n: `a${i}` }));
		const ret = rep.ret.k === "none" ? "" : `out ${nm_type(rep.ret)}`;
		const sig = [...params.map((p) => `${p.t} ${p.n}`), ret].filter(Boolean).join(", ");
		const call = this.passed(made.name, args, rep, node);
		if (call.nothing) return `func (${sig}) {\n${call.code}\nreturn ${this.none_value(rep.ret)}\n}`;
		return ret ? `(${sig}) => ${call.code}` : `func (${sig}) {\n${call.code}\n}`;
	}

	// ---- statements ----

	/** Push a statement with whatever its expressions had to put before it. */
	flush(line) {
		const f = this.fn;
		if (f.pre?.length) f.lines.push(...f.pre.splice(0));
		if (line) f.lines.push(line);
	}
	block(list) {
		const f = this.fn;
		const saved = f.lines;
		f.lines = [];
		this.stmts(Array.isArray(list) ? list : ts.isBlock(list) ? list.statements : [list]);
		const made = f.lines;
		f.lines = saved;
		return made.join("\n");
	}
	stmts(list) {
		for (const s of list) if (ts.isFunctionDeclaration(s) && s.body) continue;
		for (let i = 0; i < list.length; i++) {
			const s = list[i];
			// `if (c) { …; break; } rest` inside a switch: the rest is the else.
			if (
				this.fn.breaks.at(-1) === "switch" &&
				ts.isIfStatement(s) &&
				this.has_switch_break(s) &&
				i < list.length - 1
			) {
				if (this.ends_in_break(s.thenStatement) && !s.elseStatement) {
					const cond = this.cond(s.expression);
					this.flush();
					const then = this.block(s.thenStatement);
					const rest = this.block(list.slice(i + 1));
					this.fn.lines.push(`if ${cond} {\n${then}\n} else {\n${rest}\n}`);
					return;
				}
				this.problem("break inside a switch", s);
			}
			this.stmt(s);
		}
	}
	has_switch_break(n) {
		if (ts.isBreakStatement(n)) return !n.label;
		if (ts.isIterationStatement(n, false) || ts.isSwitchStatement(n) || ts.isFunctionLike(n))
			return false;
		return !!ts.forEachChild(n, (x) => this.has_switch_break(x) || undefined);
	}
	ends_in_break(s) {
		const last = ts.isBlock(s) ? s.statements.at(-1) : s;
		return !!last && ts.isBreakStatement(last);
	}

	stmt(s) {
		this.stmt_of(s);
		// `throw new Refused()` gives up on a whole pass: nothing unwinds, so
		// each caller looks and returns, up to the `try` around them all.
		if (
			ts.isReturnStatement(s) ||
			ts.isThrowStatement(s) ||
			ts.isTryStatement(s) ||
			ts.isBlock(s) ||
			!this.refuses(s)
		)
			return;
		const f = this.fn;
		// (Out of the function, also from a `forEach` body made into a loop.)
		const inner = f.ret;
		f.ret = f.whole_ret ?? inner;
		if (f.refused && this.in_inner_loop(s, f.refused[0]))
			// (The loop itself is looked at next, which does what the `catch` says.)
			f.lines.push("if failing() {\nbreak\n}");
		else if (f.refused) f.lines.push(`if raised() {\n${this.block(f.refused)}\n}`);
		else
			f.lines.push(
				`if failing() {\nreturn${f.ret.k === "none" ? (f.whole_ret ? " // out of the function" : "") : ` ${this.none_value(f.ret)}`}\n}`,
			);
		f.ret = inner;
	}
	/** Whether `s` is in a loop of its own inside the `try` whose `catch` goes on with the next pass. */
	in_inner_loop(s, caught) {
		if (!this.has_continue(caught)) return false;
		for (let p = s.parent; p && !ts.isTryStatement(p); p = p.parent)
			if (ts.isIterationStatement(p, false) || ts.isFunctionLike(p)) return true;
		return false;
	}
	/** Whether running `n` may throw a `Refused`. */
	refuses(n) {
		const file = n.getSourceFile();
		file.__refused ??= /^class Refused\b/m.test(file.text);
		if (!file.__refused) return false;
		if (ts.isThrowStatement(n)) return /new Refused\(/.test(n.getText());
		const known = (d) => {
			this.refusing ??= new Map();
			if (!this.refusing.has(d)) {
				this.refusing.set(d, false);
				this.refusing.set(d, !!d.body && this.refuses(d.body));
			}
			return this.refusing.get(d);
		};
		if (ts.isCallExpression(n)) {
			const d = this.checker.getResolvedSignature(n)?.declaration;
			if (d && d.getSourceFile() === file) {
				if (d.body ? known(d) : ts.isFunctionTypeNode(d)) return true;
			}
		}
		if (ts.isIdentifier(n)) {
			const d = this.symbol(n)?.valueDeclaration;
			if (
				d &&
				d !== n.parent &&
				ts.isVariableDeclaration(d) &&
				d.initializer &&
				ts.isArrowFunction(d.initializer) &&
				known(d.initializer)
			)
				return true;
		}
		return !!ts.forEachChild(n, (x) => this.refuses(x) || undefined);
	}
	stmt_of(s) {
		const f = this.fn;
		const doc = ts.isBlock(s) ? "" : this.doc(s);
		if (doc) f.lines.push(doc);
		if (ts.isBlock(s)) return void f.lines.push(`{\n${this.block(s)}\n}`);
		if (ts.isVariableStatement(s)) {
			for (const d of s.declarationList.declarations) this.declare(d);
			return;
		}
		if (ts.isExpressionStatement(s))
			return this.flush(this.as_statement(this.expr_statement(s.expression)));
		if (ts.isReturnStatement(s)) {
			if (f.finals?.length) {
				const finals = f.finals;
				const value =
					s.expression && f.ret.k !== "none" ? this.expr(s.expression, f.ret) : undefined;
				const held = value && this.unique("result");
				if (value) this.flush(`const ${held} = ${this.own(value)}`);
				else if (s.expression) this.flush(this.as_statement(this.expr_statement(s.expression)));
				f.finals = undefined;
				for (const { block } of [...finals].reverse()) f.lines.push(this.block(block));
				f.finals = finals;
				return this.flush(
					held
						? `return ${is_str(f.ret) ? `${held}.copy()` : held}`
						: f.ret.k === "none"
							? "return"
							: `return ${this.none_value(f.ret)}`,
				);
			}
			if (!s.expression)
				return this.flush(f.ret.k === "none" ? "return" : `return ${this.none_value(f.ret)}`);
			if (f.ret.k === "none") {
				this.flush(this.as_statement(this.expr_statement(s.expression)));
				return this.flush("return");
			}
			// `return restore();` where `restore` only ever gives null.
			if (ts.isCallExpression(this.strip(s.expression)) && this.rep(s.expression).k === "none") {
				this.flush(this.as_statement(this.expr_statement(s.expression)));
				return this.flush(`return ${this.none_value(f.ret)}`);
			}
			return this.flush(`return ${this.own(this.expr(s.expression, f.ret))}`);
		}
		if (ts.isIfStatement(s)) return this.if(s);
		if (ts.isWhileStatement(s)) return this.loop(s, () => this.cond(s.expression));
		if (ts.isForStatement(s)) return this.for(s);
		if (ts.isForOfStatement(s)) return this.for_of(s);
		if (ts.isForInStatement(s)) return this.for_in(s);
		if (ts.isDoStatement(s)) {
			const body = this.loop_body(s.statement);
			const cond = this.cond(s.expression);
			f.lines.push(`while true {\n${body}\nif !(${cond}) {\nbreak\n}\n}`);
			if (this.has_continue(s.statement)) this.problem("continue in do-while", s);
			return;
		}
		if (ts.isBreakStatement(s)) {
			if (s.label) this.problem("labelled break", s);
			if (f.breaks.at(-1) === "switch") return;
			this.finals_in_loop();
			return void f.lines.push("break");
		}
		if (ts.isContinueStatement(s)) {
			if (s.label) this.problem("labelled continue", s);
			this.finals_in_loop();
			const more = f.updates?.get(f.breaks.lastIndexOf("loop"));
			if (more) f.lines.push(more);
			return void f.lines.push("continue");
		}
		if (ts.isSwitchStatement(s)) return this.switch(s);
		if (ts.isThrowStatement(s)) {
			const e = this.strip(s.expression);
			const text =
				ts.isNewExpression(e) && e.arguments?.[0]
					? this.expr(e.arguments[0], { k: "str" }).code
					: '"rethrown"';
			if (this.refuses(s))
				return this.flush(
					`raise("refused")\nreturn${f.ret.k === "none" ? "" : ` ${this.none_value(f.ret)}`}`,
				);
			if (f.catching) return this.flush(`raise(${text})`);
			if (this.source.fileName.endsWith("/src/packages.ts"))
				return this.flush(
					`raise(${text})\nreturn${f.ret.k === "none" ? "" : ` ${this.none_value(f.ret)}`}`,
				);
			return this.flush(
				`fail(${text})\nreturn${f.ret.k === "none" ? "" : ` ${this.none_value(f.ret)}`}`,
			);
		}
		if (ts.isTryStatement(s)) {
			return this.try(s);
		}
		if (ts.isFunctionDeclaration(s)) return;
		if (
			s.kind === SK.EmptyStatement ||
			ts.isInterfaceDeclaration(s) ||
			ts.isTypeAliasDeclaration(s)
		)
			return;
		this.problem(`statement ${SK[s.kind]}`, s);
	}
	/** Whether running this may fail in a way a `catch` is there for. */
	may_raise(n) {
		if (ts.isThrowStatement(n)) return true;
		if (ts.isFunctionLike(n)) return false;
		if (ts.isCallExpression(n)) {
			const name = n.expression.getText();
			if (/^fs\.(read|write|append|mkdir|rename|unlink|rm)|^JSON\.parse$/.test(name)) return true;
			if (ts.isIdentifier(n.expression)) {
				const d = this.symbol(n.expression)?.valueDeclaration;
				if (
					d &&
					ts.isFunctionDeclaration(d) &&
					d.body &&
					d.getSourceFile().fileName.endsWith("/src/packages.ts")
				) {
					this.raises ??= new Map();
					if (!this.raises.has(d)) {
						this.raises.set(d, false);
						this.raises.set(d, this.may_raise(d.body));
					}
					if (this.raises.get(d)) return true;
				}
			}
		}
		return !!ts.forEachChild(n, (x) => this.may_raise(x) || undefined);
	}
	/** The `finally` blocks a `break` or `continue` leaves on its way out. */
	finals_in_loop() {
		const f = this.fn;
		const finals = f.finals ?? [];
		const loop = f.breaks.lastIndexOf("loop");
		const left = finals.filter((x) => x.depth > loop);
		if (!left.length) return;
		f.finals = finals.slice(0, finals.length - left.length);
		for (const { block } of left.reverse()) f.lines.push(this.block(block));
		f.finals = finals;
	}
	try(s) {
		const f = this.fn;
		if (s.finallyBlock) {
			f.finals = [...(f.finals ?? []), { block: s.finallyBlock, depth: f.breaks.length }];
			if (s.catchClause) this.problem("try with catch and finally", s);
			// Declared here so what follows sees them, as `let` before it does.
			this.stmts(s.tryBlock.statements);
			f.finals = f.finals.slice(0, -1);
			if (this.falls_through(s.tryBlock.statements)) f.lines.push(this.block(s.finallyBlock));
			return;
		}
		const [only] = s.catchClause.block.statements;
		if (
			only &&
			ts.isIfStatement(only) &&
			only.expression.getText().endsWith(" instanceof Refused")
		) {
			const was = f.refused;
			f.refused = [only.thenStatement];
			this.stmts(s.tryBlock.statements);
			f.refused = was;
			return;
		}
		const list = [...s.tryBlock.statements];
		if (s.catchClause.variableDeclaration) {
			const name = this.checker.getSymbolAtLocation(s.catchClause.variableDeclaration.name);
			f.locals.set(name, { name: "last_error", rep: { k: "str" } });
		}
		const was = f.catching;
		const run = (i) => {
			for (; i < list.length; i++) {
				const x = list[i];
				if (!this.may_raise(x)) {
					this.stmt(x);
					continue;
				}
				f.catching = true;
				let back;
				if (ts.isReturnStatement(x) && x.expression) {
					const v = this.expr(x.expression, f.ret);
					back = this.unique("result");
					this.flush(`const ${back} = ${this.own(v)}`);
				} else this.stmt(x);
				f.catching = was;
				const failed = this.block(s.catchClause.block);
				const lines = f.lines;
				f.lines = [];
				if (back) f.lines.push(`return ${is_str(f.ret) ? `${back}.copy()` : back}`);
				run(i + 1);
				const rest = f.lines.join("\n");
				f.lines = lines;
				f.lines.push(`if raised() {\n${failed}\n}${rest ? ` else {\n${rest}\n}` : ""}`);
				return;
			}
		};
		// A scope of its own for what the block declares.
		const lines = f.lines;
		f.lines = [];
		run(0);
		const text = f.lines.join("\n");
		f.lines = lines;
		f.lines.push(`{\n${text}\n}`);
	}
	has_continue(n) {
		if (ts.isContinueStatement(n)) return true;
		if (ts.isIterationStatement(n, false) || ts.isFunctionLike(n)) return false;
		return !!ts.forEachChild(n, (x) => this.has_continue(x) || undefined);
	}

	declare(d) {
		const f = this.fn;
		const init = d.initializer && this.strip(d.initializer);
		if (!ts.isIdentifier(d.name)) return this.destructure(d.name, this.expr(init));
		const symbol = this.checker.getSymbolAtLocation(d.name);
		if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
			if (!this.assigned(symbol)) return;
			return this.problem("reassigned function variable", d);
		}
		const rep = wide(this.types.rep(this.checker.getTypeAtLocation(d.name)));
		const value = init ? this.expr(init, rep) : undefined;
		const mutable = this.assigned(symbol);
		const cell = this.is_cell(symbol);
		const name = this.local(symbol, d.name.text, rep, { cell });
		const code = value ? this.own(value) : this.none_value(rep);
		if (cell) this.flush(`const ${name} = ${this.new_cell(rep, value?.code ?? none(rep))}`);
		else this.flush(`${mutable ? "var" : "const"} ${name} = ${code}`);
	}

	destructure(pattern, from) {
		const f = this.fn;
		let base = from.code;
		if (ts.isArrayBindingPattern(pattern) && ["map", "set"].includes(from.rep.k))
			this.problem("destructuring a map or set", pattern);
		if (!/^\w+$/.test(base)) {
			base = this.unique("parts");
			this.flush(`const ${base} = ${this.own(from)}`);
		}
		pattern.elements.forEach((e, i) => {
			if (ts.isOmittedExpression(e)) return;
			if (e.dotDotDotToken) {
				if (!ts.isArrayBindingPattern(pattern) || from.rep.k !== "arr")
					return this.problem("rest in destructuring", e);
				const name = this.local(this.checker.getSymbolAtLocation(e.name), e.name.text, from.rep);
				return this.flush(`const ${name} = ${arr(from.rep)}.slice(${base}, ${i})`);
			}
			const rep = wide(this.types.rep(this.checker.getTypeAtLocation(e.name)));
			let value;
			if (ts.isArrayBindingPattern(pattern))
				value = this.element({ code: base, rep: from.rep }, `${i}`, rep, i);
			else
				value = this.read_field(
					{ code: base, rep: from.rep },
					(e.propertyName ?? e.name).text,
					e.initializer ? { ...rep, opt: true } : rep,
					e,
				);
			if (e.initializer)
				value = {
					code: `(if ${this.missing(value)} -> ${this.own(this.expr(e.initializer, rep))} else -> ${this.own(value)})`,
					rep,
					own: true,
				};
			if (!ts.isIdentifier(e.name)) return this.destructure(e.name, value);
			// (A cast to a type written out in place says less than the field's own.)
			if (rep.k === "tri" || (rep.k === "mix") !== (value.rep.k === "mix"))
				value = this.coerce(value, rep);
			const symbol = this.checker.getSymbolAtLocation(e.name);
			const cell = this.is_cell(symbol);
			const name = this.local(symbol, e.name.text, rep, { cell });
			if (cell) this.flush(`const ${name} = ${this.new_cell(rep, value.code)}`);
			else this.flush(`${this.assigned(symbol) ? "var" : "const"} ${name} = ${this.own(value)}`);
		});
	}

	/** An if/else-if chain is one switch; Nomen has no `else if`. */
	if(s) {
		const f = this.fn;
		const arms = [];
		let n = s;
		for (; n && ts.isIfStatement(n); n = n.elseStatement) {
			const cond = this.cond(n.expression);
			this.flush();
			arms.push([cond, this.block(n.thenStatement)]);
		}
		const last = n && this.block(n);
		this.flush();
		if (arms.length === 1)
			f.lines.push(`if ${arms[0][0]} {\n${arms[0][1]}\n}${last ? ` else {\n${last}\n}` : ""}`);
		else
			f.lines.push(
				`switch {\n${arms.map(([c, b]) => `case ${c} {\n${b}\n}`).join("\n")}\n${last ? `case _ {\n${last}\n}\n` : ""}}`,
			);
	}

	/** `more` runs before the next pass, beside the `while`'s own update. */
	loop_body(b, more = "") {
		(this.fn.updates ??= new Map()).set(this.fn.breaks.length, more);
		this.fn.breaks.push("loop");
		const text = this.block(b);
		this.fn.breaks.pop();
		this.fn.updates.delete(this.fn.breaks.length);
		return text;
	}
	loop(s, cond) {
		const c = cond();
		this.flush();
		this.fn.lines.push(`while ${c} {\n${this.loop_body(s.statement)}\n}`);
	}
	for(s) {
		const f = this.fn;
		const saved = f.lines;
		f.lines = [];
		if (s.initializer) {
			if (ts.isVariableDeclarationList(s.initializer))
				for (const d of s.initializer.declarations) this.declare(d);
			else this.flush(this.as_statement(this.expr_statement(s.initializer)));
		}
		const cond = s.condition ? this.cond(s.condition) : "true";
		this.flush();
		const steps = [];
		const flat = (e) =>
			ts.isBinaryExpression(e) && e.operatorToken.kind === SK.CommaToken
				? (flat(e.left), flat(e.right))
				: steps.push(this.as_statement(this.expr_statement(e)));
		if (s.incrementor) flat(s.incrementor);
		const more = steps.slice(1).join("\n");
		f.lines.push(
			`while ${cond}${steps.length ? `; ${steps[0]}` : ""} {\n${this.loop_body(s.statement, more)}\n${more}\n}`,
		);
		const made = f.lines;
		f.lines = saved;
		if (made.length > 1) f.lines.push(`{\n${made.join("\n")}\n}`);
		else f.lines.push(...made);
	}

	/** `x` of `x ?? []`: a missing collection has no items either. */
	without_empty(e) {
		if (
			!ts.isBinaryExpression(e) ||
			e.operatorToken.kind !== SK.QuestionQuestionToken ||
			this.strip(e.right).getText() !== "[]"
		)
			return e;
		const left = this.strip(e.left);
		return ["map", "set", "arr"].includes(this.rep(left).k) ? left : e;
	}

	/** Loop over a collection; `inner(element)` writes the start of the body. */
	each(target, inner, body) {
		const f = this.fn;
		let e = this.without_empty(this.strip(target));
		let how;
		if (
			ts.isCallExpression(e) &&
			ts.isPropertyAccessExpression(e.expression) &&
			!e.arguments.length &&
			/^(keys|values|entries)$/.test(e.expression.name.text)
		) {
			const r = this.types.rep(this.checker.getTypeAtLocation(e.expression.expression));
			if (["map", "set", "arr"].includes(r.k)) {
				how = e.expression.name.text;
				e = e.expression.expression;
			}
		}
		let from = this.expr(e);
		this.flush();
		let r = from.rep;
		if (from.code.startsWith("object_entries(") && r.of?.k === "tuple")
			return this.each_entry(from, inner, body);
		if (r.k === "tuple") {
			from = { code: `${this.tuple_lister(r)}(${from.code})`, rep: this.tuple_array(r, e) };
			r = from.rep;
		}
		if (r.k === "mix") {
			from = { code: `mixed.items(${from.code})`, rep: { k: "arr", of: { k: "mix", any: true } } };
			r = from.rep;
		}
		let held = from.code;
		if (!/^\w+$/.test(held)) {
			held = this.unique("list");
			f.lines.push(`const ${held} = ${this.own(from)}`);
		}
		const saved = f.lines;
		f.lines = [];
		if (r.k === "map" || r.k === "set") {
			const at = this.unique("entry");
			const key = {
				code: is_str(r.key) ? `dicts.key(${held}, ${at})` : `dicts.key_id(${held}, ${at})`,
				rep: r.key,
			};
			const value = r.k === "set" ? key : { code: this.dict_value(r, `${held}, ${at}`), rep: r.of };
			if (r.k === "map" && !how) how = "entries";
			if (how === "entries") inner([key, value]);
			else inner(how === "values" || r.k === "set" ? value : key);
			body();
			const text = f.lines.join("\n");
			f.lines = saved;
			f.lines.push(
				`var ${at} = dicts.next(${held}, -1)\nwhile ${at} >= 0; ${at} = dicts.next(${held}, ${at}) {\n${text}\n}`,
			);
			return;
		}
		const at = this.unique("i");
		if (is_str(r)) inner({ code: `text_at(${held}, ${at})`, rep: { k: "str" }, own: true });
		else {
			if (r.k !== "arr") this.problem(`loop over ${r.k}`, target);
			const item = this.element({ code: held, rep: r }, at, r.of ?? { k: "num" });
			if (how === "entries") inner([{ code: at, rep: { k: "num" } }, item]);
			else if (how === "keys") inner({ code: at, rep: { k: "num" } });
			else inner(item);
		}
		body();
		const text = f.lines.join("\n");
		f.lines = saved;
		const length = is_str(r) ? `${held}.length` : `${arr(r)}.length(${held})`;
		f.lines.push(`var ${at} = 0\nwhile ${at} < ${length}; ${at} += 1 {\n${text}\n}`);
	}
	/** A loop over an object's entries: its keys and its values, with no pair made for each. */
	each_entry(from, inner, body) {
		const f = this.fn;
		const keys = this.unique("keys");
		const values = this.unique("values");
		const at = this.unique("i");
		const on = from.code.slice("object_entries".length);
		const whole = this.unique("whole");
		f.lines.push(
			`const ${whole} = ${on}`,
			`const ${keys} = object_keys(${whole})`,
			`const ${values} = object_values(${whole})`,
		);
		const saved = f.lines;
		f.lines = [];
		const [key, value] = from.rep.of.of;
		inner([
			{ code: `strs.at(${keys}, ${at})`, rep: key },
			this.element({ code: values, rep: { k: "arr", of: value } }, at, value),
		]);
		body();
		const text = f.lines.join("\n");
		f.lines = saved;
		f.lines.push(`var ${at} = 0\nwhile ${at} < strs.length(${keys}); ${at} += 1 {\n${text}\n}`);
	}
	dict_value(r, args) {
		if (is_str(r.of)) return `dicts.str(${args})`;
		if (r.of.k === "num") return `dicts.number(${args})`;
		if (r.of.k === "bool") return `(dicts.value(${args}) == 1)`;
		return `dicts.value(${args})`;
	}
	tuple_array(r, node) {
		if (r.of.every((x) => same(x, r.of[0]))) return { k: "arr", of: r.of[0] };
		this.problem("tuple used as an array", node);
		return { k: "arr", of: r.of[0] };
	}

	for_of(s) {
		if (this.clears(s)) return;
		const bind = (value) => {
			const d = ts.isVariableDeclarationList(s.initializer)
				? s.initializer.declarations[0]
				: undefined;
			if (!d) return this.problem("for-of over an outer variable", s);
			this.bind(d.name, value);
		};
		this.each(s.expression, bind, () => {
			this.fn.breaks.push("loop");
			this.stmts(ts.isBlock(s.statement) ? s.statement.statements : [s.statement]);
			this.fn.breaks.pop();
		});
	}
	/** `for (const k of Object.keys(x)) delete x[k];` empties `x`. */
	clears(s) {
		const m = /^Object\.keys\((\w+)\)$/.exec(s.expression.getText());
		if (!m || !new RegExp(`^delete \\(?${m[1]}\\b.*\\[key\\];$`).test(s.statement.getText()))
			return false;
		const x = this.expr(s.expression.arguments[0]);
		if (this.record_of(x.rep) !== "Node") this.problem("clearing another record", s);
		this.flush(`clear_node(${x.code})`);
		return true;
	}
	for_in(s) {
		const x = this.expr(s.expression);
		const keys =
			x.rep.k === "map"
				? `dict_keys(${x.code})`
				: `object_keys(${x.rep.k === "mix" ? x.code : this.to_mixed(x)})`;
		const f = this.fn;
		this.flush();
		const list = this.unique("keys");
		const at = this.unique("i");
		f.lines.push(`const ${list} = ${keys}`, `var ${at} = 0`);
		const saved = f.lines;
		f.lines = [];
		this.bind(s.initializer.declarations[0].name, {
			code: `strs.at(${list}, ${at})`,
			rep: { k: "str" },
		});
		f.breaks.push("loop");
		this.stmts(ts.isBlock(s.statement) ? s.statement.statements : [s.statement]);
		f.breaks.pop();
		const text = f.lines.join("\n");
		f.lines = saved;
		f.lines.push(`while ${at} < strs.length(${list}); ${at} += 1 {\n${text}\n}`);
	}
	/** Give a loop element or callback parameter its name(s). */
	bind(name, value) {
		if (Array.isArray(value)) {
			if (!ts.isArrayBindingPattern(name)) {
				const pair = { k: "tuple", of: value.map((v) => v.rep) };
				return this.bind(name, this.make_tuple(value, pair));
			}
			name.elements.forEach((e, i) => {
				if (!ts.isOmittedExpression(e)) this.bind(e.name, value[i]);
			});
			return;
		}
		if (!ts.isIdentifier(name)) return this.destructure(name, value);
		const symbol = this.checker.getSymbolAtLocation(name);
		const cell = this.is_cell(symbol);
		const local = this.local(symbol, name.text, value.rep, { cell });
		if (cell) this.fn.lines.push(`const ${local} = ${this.new_cell(value.rep, value.code)}`);
		else
			this.fn.lines.push(
				`${this.assigned(symbol) ? "var" : "const"} ${local} = ${this.own(value)}`,
			);
	}

	switch(s) {
		const f = this.fn;
		const on = s.expression.kind === SK.TrueKeyword ? undefined : this.expr(s.expression);
		this.flush();
		const clauses = s.caseBlock.clauses;
		const groups = [];
		let labels = [];
		clauses.forEach((c, i) => {
			labels.push(c);
			if (c.statements.length || i === clauses.length - 1) {
				groups.push({ labels, statements: [...c.statements], at: i });
				labels = [];
			}
		});
		f.breaks.push("switch");
		const jumps = (list) => {
			const l = list.at(-1);
			if (!l) return false;
			if (ts.isBlock(l)) return jumps(l.statements);
			if (ts.isTryStatement(l))
				return (
					jumps(l.tryBlock.statements) && (!l.catchClause || jumps(l.catchClause.block.statements))
				);
			if (ts.isIfStatement(l) && l.elseStatement)
				return jumps([l.thenStatement]) && jumps([l.elseStatement]);
			if (
				ts.isSwitchStatement(l) ||
				(ts.isWhileStatement(l) && l.expression.kind === SK.TrueKeyword)
			)
				return !this.falls_out(l);
			return (
				ts.isBreakStatement(l) ||
				ts.isReturnStatement(l) ||
				ts.isContinueStatement(l) ||
				ts.isThrowStatement(l)
			);
		};
		const arms = [];
		let other;
		groups.forEach((g, i) => {
			const list = [...g.statements];
			for (let j = i; j < groups.length - 1 && !jumps(groups[j].statements); j++)
				list.push(...groups[j + 1].statements);
			const text = this.arm(list);
			const values = g.labels
				.filter(ts.isCaseClause)
				.map((c) => (on ? this.expr(c.expression, on.rep).code : this.cond(c.expression)));
			if (g.labels.some(ts.isDefaultClause)) other = text;
			else arms.push([values, text]);
		});
		f.breaks.pop();
		const rest = other === undefined ? "" : `case _ {\n${other}\n}\n`;
		if (on && (on.rep.k === "str" || on.rep.k === "num")) {
			f.lines.push(
				`match ${on.code} {\n${arms.map(([v, b]) => `case ${v.join(", ")} {\n${b}\n}`).join("\n")}\n${rest || "case _ {\n}\n"}}`,
			);
		} else {
			const test = (v) =>
				!on ? v : on.rep.k === "mix" ? this.same_mixed(on.code, v) : `${on.code} == ${v}`;
			f.lines.push(
				`switch {\n${arms.map(([v, b]) => `case ${v.map(test).join(" || ")} {\n${b}\n}`).join("\n")}\n${rest}}`,
			);
		}
	}
	/** A case's body; one that breaks midway is a loop that runs once. */
	arm(list) {
		const simple = (xs) =>
			xs.every((s, i) => {
				if (!this.has_switch_break(s)) return true;
				if (ts.isBreakStatement(s)) return i === xs.length - 1;
				if (ts.isBlock(s)) return i === xs.length - 1 && simple(s.statements);
				if (!ts.isIfStatement(s)) return false;
				if (i < xs.length - 1)
					return (
						this.ends_in_break(s.thenStatement) &&
						!s.elseStatement &&
						simple(ts.isBlock(s.thenStatement) ? s.thenStatement.statements : [s.thenStatement])
					);
				return simple([s.thenStatement]) && (!s.elseStatement || simple([s.elseStatement]));
			});
		if (simple(list)) return this.block(list);
		if (list.some((x) => this.has_continue(x))) this.problem("break inside a switch", list[0]);
		this.fn.breaks.push("loop");
		const text = this.block(list);
		this.fn.breaks.pop();
		return `while true {\n${text}\n${this.falls_through(list) ? "break\n" : ""}}`;
	}
	falls_out(s) {
		if (!ts.isSwitchStatement(s)) return this.has_switch_break(s.statement);
		const c = s.caseBlock.clauses;
		return (
			!c.some(ts.isDefaultClause) ||
			c.some((x) => x.statements.some((y) => this.has_switch_break(y))) ||
			(c.at(-1).statements.length > 0 && this.falls_through([...c.at(-1).statements]))
		);
	}

	// ---- expressions: { code, rep, own } ----

	strip(e) {
		while (
			ts.isParenthesizedExpression(e) ||
			ts.isAsExpression(e) ||
			ts.isNonNullExpression(e) ||
			ts.isSatisfiesExpression?.(e) ||
			ts.isTypeAssertionExpression?.(e)
		)
			e = e.expression;
		return e;
	}
	/** Code for a value the receiver keeps: a borrowed string is copied. */
	own(e) {
		if (!is_str(e.rep) || e.own) return e.code;
		if (e.code === "NO_STR") return "NO_STR.copy()";
		return `${this.paren(e)}.copy()`;
	}
	as_statement(e) {
		if (!e?.code) return "";
		if (e.statement || e.rep.k === "none") return e.code;
		if (/^\w+$/.test(e.code)) return "";
		return `const ${this.unique("unused")} = ${e.code}`;
	}
	paren(e) {
		return atomic(e.code) ? e.code : `(${e.code})`;
	}

	type(e) {
		const t = this.checker.getTypeAtLocation(e);
		// TypeScript believes a field still holds the `undefined` it was given
		// before a call that may have set it.
		const gone = ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Never;
		if (!(t.flags & gone) || !(ts.isIdentifier(e) || ts.isPropertyAccessExpression(e))) return t;
		const symbol = this.checker.getSymbolAtLocation(ts.isIdentifier(e) ? e : e.name);
		return symbol?.valueDeclaration ? this.checker.getTypeOfSymbol(symbol) : t;
	}
	rep(e) {
		return this.types.rep(this.type(e));
	}

	/** Whether a value is `undefined`. */
	missing(e) {
		if (is_str(e.rep)) return `${this.paren(e)} == NO_STR`;
		if (e.rep.k === "num") return `${this.paren(e)} == NO_INT`;
		if (e.rep.k === "bool") return `!${this.paren(e)}`;
		return `${this.paren(e)} == 0`;
	}
	present(e) {
		if (is_str(e.rep)) return `${this.paren(e)} != NO_STR`;
		if (e.rep.k === "num") return `${this.paren(e)} != NO_INT`;
		if (e.rep.k === "bool") return this.paren(e);
		return `${this.paren(e)} != 0`;
	}
	truthy(e) {
		if (e.rep.k === "bool") return e.code;
		if (e.rep.k === "tri") return `${this.paren(e)} == TRI_TRUE`;
		if (is_str(e.rep)) return `has_text(${e.code})`;
		if (e.rep.k === "num") return e.rep.opt ? `has_number(${e.code})` : `${this.paren(e)} != 0`;
		if (e.rep.k === "mix") return `mixed.truthy(${e.code})`;
		if (e.rep.k === "big") return `big_truthy(${e.code})`;
		if (e.rep.k === "none") return "false";
		return `${this.paren(e)} != 0`;
	}
	cond(e) {
		const n = this.strip(e);
		if (ts.isPrefixUnaryExpression(n) && n.operator === SK.ExclamationToken) {
			const inner = this.strip(n.operand);
			const x = this.cond(inner);
			const eq = /^([^&|]*) (==|!=) ([^&|]*)$/.exec(x);
			if (eq && !/ (==|!=|<|>|<=|>=|->) /.test(eq[1] + eq[3]))
				return `${eq[1]} ${eq[2] === "==" ? "!=" : "=="} ${eq[3]}`;
			return `!${this.paren({ code: x })}`;
		}
		if (ts.isBinaryExpression(n)) {
			const op = n.operatorToken.kind;
			if (op === SK.AmpersandAmpersandToken || op === SK.BarBarToken) {
				const word = op === SK.BarBarToken ? "||" : "&&";
				const side = (x) => {
					const code = this.cond(x);
					const y = this.strip(x);
					const mixed =
						ts.isBinaryExpression(y) &&
						(y.operatorToken.kind === SK.BarBarToken ||
							y.operatorToken.kind === SK.AmpersandAmpersandToken ||
							y.operatorToken.kind === SK.QuestionQuestionToken) &&
						y.operatorToken.kind !== op;
					return mixed || code.startsWith("if ") ? `(${code})` : code;
				};
				return `${side(n.left)} ${word} ${side(n.right)}`;
			}
		}
		if (ts.isConditionalExpression(n))
			return `(if ${this.cond(n.condition)} -> ${this.cond(n.whenTrue)} else -> ${this.cond(n.whenFalse)})`;
		return this.truthy(this.expr(n));
	}

	/** Turn a value of one rep into another. */
	coerce(e, want) {
		if (!want || want.k === "none" || !e.code) return e;
		const r = e.rep;
		if (r.k === "held" && want.k === "fn") {
			const held = this.unique("held");
			this.fn.pre ??= [];
			this.fn.pre.push(`const ${held} = ${e.code}`);
			const params = want.params.map((p, i) => `${nm_type(p)} a${i}`);
			const call = `${this.signature(r).name}(${[held, ...want.params.map((_, i) => `a${i}`)].join(", ")})`;
			return {
				code:
					want.ret.k === "none"
						? `func (${params.join(", ")}) {\n${call}\n}`
						: `(${[...params, `out ${nm_type(want.ret)}`].join(", ")}) => ${call}`,
				rep: want,
			};
		}
		if (r.k === "fn" && want.k === "held") this.problem("function parameter held", this.fn?.node);
		if (r.k === "none" && /^refuse\w*\(\)$/.test(e.code))
			return {
				code: `refused_${is_str(want) ? "text" : want.k === "num" ? "number" : "handle"}()`,
				rep: { ...want, opt: true },
			};
		if (r.k === "none" && /\w\(/.test(e.code) && want.k !== "fn")
			this.problem(`dropped call ${e.code.slice(0, 60)}`, this.fn?.node ?? this.source);
		if (r.k === "none")
			return { code: want.k === "fn" ? e.code : none(want), rep: { ...want, opt: true } };
		if (
			want.k === "arr" &&
			r.k === "arr" &&
			want.of &&
			r.of &&
			(!is_str(want.of) !== !is_str(r.of)) | ((want.of.k === "mix") !== (r.of.k === "mix")) &&
			r.of.k !== "none"
		) {
			// `x as Node[]`, after a test that `x` is some array: the same array.
			const items = r.of.k === "mix" && /^mixed\.items_of\((.*)\)$/s.exec(e.code);
			return { code: this.from_mixed(items ? items[1] : this.to_mixed(e), want), rep: want };
		}
		if (want.k === "arr" && r.k === "set")
			return { code: `${is_str(r.key) ? "dict_keys" : "dict_ids"}(${e.code})`, rep: want };
		if (want.k === "tri" && r.k === "bool")
			return {
				code: e.code === "true" ? "TRI_TRUE" : e.code === "false" ? "TRI_FALSE" : `tri(${e.code})`,
				rep: TRI,
			};
		if (want.k === "bool" && r.k === "tri")
			return { code: `${this.paren(e)} == TRI_TRUE`, rep: want };
		if (want.k === "mix" && r.k !== "mix") return { code: this.to_mixed(e), rep: want };
		if (r.k === "mix" && want.k !== "mix")
			return { code: this.from_mixed(e.code, want), rep: want };
		return e;
	}

	to_mixed(e) {
		const r = e.rep;
		if (r.k === "mix") return e.code;
		if (r.k === "handle") {
			this.problem("an id of no known kind", this.fn?.node);
			return "0";
		}
		if (r.k === "str") return `mixed.text(${e.code})`;
		if (r.k === "num") return `mixed.number(${e.code})`;
		if (r.k === "bool") return `mixed.flag(${e.code})`;
		if (r.k === "tri") return `mixed.tri(${e.code})`;
		if (r.k === "node") return `mixed.node(${e.code})`;
		if (r.k === "arr") return `mixed.${arr(r)}(${e.code}, ${this.element_kind(r.of)})`;
		if (r.k === "map" || r.k === "set")
			return `mixed.${r.plain ? "dict" : "map"}(${e.code}, ${r.k === "set" ? this.element_kind(r.key) : this.element_kind(r.of)})`;
		if (r.k === "big") return `mixed.big(${e.code})`;
		if (r.k === "fn" || r.k === "held" || r.k === "regex" || r.k === "none") return "0";
		const rec = r.k === "tuple" ? this.tuple_record(r) : r.rec;
		return `mixed.object(${e.code}, ${this.record_id(rec)})`;
	}
	/** A cast says what the value should be, not what it is: another kind of thing gives 0. */
	from_mixed(code, want) {
		if (want.k === "arr") {
			if (is_str(want.of ?? {})) return `mixed.strings(${code})`;
			return !want.of || want.of.k === "mix"
				? `mixed.items_of(${code})`
				: `mixed.as_array(${code}, ${this.element_kind(want.of)})`;
		}
		if (want.k === "node") return `mixed.as_node(${code})`;
		if (want.k === "obj" || want.k === "tuple")
			return `mixed.as_object(${code}, ${this.record_id(want.k === "tuple" ? this.tuple_record(want) : want.rec)})`;
		return `mixed.${{ str: "as_text", num: "as_number", bool: "as_flag", tri: "as_tri" }[want.k] ?? "as_ref"}(${code})`;
	}
	/** What an array holds, for code that walks values it has no type for. */
	element_kind(r) {
		if (!r || r.k === "mix") return "KIND_MIXED";
		if (r.k === "num") return "KIND_NUMBER";
		if (r.k === "bool") return "KIND_FLAG";
		if (r.k === "node") return "KIND_NODE";
		if (r.k === "str") return "KIND_TEXT";
		if (r.k === "arr")
			return is_str(r.of)
				? "KIND_STRS"
				: r.of.k === "node"
					? "KIND_NODES"
					: r.of.k === "num"
						? "KIND_NUMBERS"
						: r.of.k === "obj"
							? `KIND_LISTS + ${this.record_id(r.of.rec)}`
							: "KIND_ARRAY";
		if (r.k === "map" || r.k === "set") return "KIND_MAPS";
		if (r.k === "big") return "KIND_BIG";
		if (r.k !== "obj" && r.k !== "tuple") return "KIND_MIXED";
		return `KIND_OBJECT + ${this.record_id(r.k === "tuple" ? this.tuple_record(r) : r.rec)}`;
	}
	record_id(rec) {
		(this.reflected ??= new Set()).add(rec);
		return `REC_${snake(rec).toUpperCase()}`;
	}

	expr(node, want) {
		const e = this.expr_of(node, want);
		if (want && e.rep !== want && e.rep.k !== "none") this.unify(e.rep, want, node);
		return this.coerce(e, want);
	}

	expr_of(node, want) {
		const e = this.strip(node);
		if (e !== node && !ts.isObjectLiteralExpression(e)) {
			// A cast decides how the value is read: `x as string`.
			const r = this.rep(node);
			const inner = this.expr_of(e, want);
			if (inner.rep.k === "mix" && r.k !== "mix" && r.k !== "none") return this.coerce(inner, r);
			if (r.any && ["node", "obj"].includes(inner.rep.k)) return inner;
			if (inner.rep.k === "node" && handle(r) && r.k !== "mix") return { ...inner, rep: r };
			return inner;
		}
		switch (e.kind) {
			case SK.StringLiteral:
			case SK.NoSubstitutionTemplateLiteral:
				return { code: quote(e.text), rep: { k: "str" }, own: true };
			case SK.NumericLiteral: {
				if (!/^(0[xob])?[\da-f_]+$/i.test(e.getText())) this.problem("fraction", e);
				return { code: e.getText(), rep: { k: "num" } };
			}
			case SK.BigIntLiteral:
				return { code: `big("${e.getText().replace(/[n_]/g, "")}")`, rep: { k: "big" } };
			case SK.TrueKeyword:
				return { code: "true", rep: { k: "bool" } };
			case SK.FalseKeyword:
				return { code: "false", rep: { k: "bool" } };
			case SK.NullKeyword:
				return { code: want ? none(want) : "0", rep: { k: "none" } };
			case SK.ThisKeyword:
				return { code: this.fn.self ?? "this", rep: this.fn.self_rep ?? this.rep(e) };
			case SK.RegularExpressionLiteral:
				return { code: this.regex(e.text), rep: { k: "regex" } };
			case SK.Identifier:
				return this.identifier(e, want);
			case SK.TemplateExpression:
				return this.template(e);
			case SK.TaggedTemplateExpression:
				if (e.tag.getText() === "String.raw" && ts.isNoSubstitutionTemplateLiteral(e.template))
					return {
						code: quote(e.template.rawText ?? e.template.getText().slice(1, -1)),
						rep: { k: "str" },
						own: true,
					};
				break;
			case SK.PropertyAccessExpression:
				return this.property(e);
			case SK.ElementAccessExpression:
				return this.index(e);
			case SK.CallExpression:
				return this.call(e, want);
			case SK.NewExpression:
				return this.new(e, want);
			case SK.ArrayLiteralExpression:
				return this.array(e, want);
			case SK.ObjectLiteralExpression:
				return this.object(e, want);
			case SK.ArrowFunction:
			case SK.FunctionExpression:
				return this.fn_value(this.lift(e, "each"), e, want);
			case SK.ConditionalExpression: {
				let rep = want && want.k !== "none" ? want : wide(this.rep(e));
				const c = this.cond(e.condition);
				const a = this.expr(e.whenTrue, rep);
				const b = this.expr(e.whenFalse, rep);
				if (rep.k === "none") rep = a.rep;
				return { code: `(if ${c} -> ${this.own(a)} else -> ${this.own(b)})`, rep, own: true };
			}
			case SK.PrefixUnaryExpression:
				return this.prefix(e);
			case SK.PostfixUnaryExpression:
				return this.step(e, false);
			case SK.BinaryExpression:
				return this.binary(e, want);
			case SK.TypeOfExpression: {
				const x = this.expr(e.expression);
				return {
					code: x.rep.k === "mix" ? `mixed.kind(${x.code})` : `type_kind_${x.rep.k}(${x.code})`,
					rep: { k: "str" },
					own: true,
				};
			}
			case SK.VoidExpression:
				return { code: none(want ?? { k: "num" }), rep: { k: "none" } };
			case SK.DeleteExpression:
				return this.delete(e);
		}
		this.problem(`expression ${SK[e.kind]}`, e);
		return { code: "0", rep: this.rep(e) };
	}

	symbol(e) {
		let s = this.checker.getSymbolAtLocation(e);
		if (s && s.flags & ts.SymbolFlags.Alias) s = this.checker.getAliasedSymbol(s);
		return s;
	}
	identifier(e, want) {
		if (e.text === "undefined") return { code: want ? none(want) : "0", rep: { k: "none" } };
		if (e.text === "NaN") return { code: "NOT_A_NUMBER", rep: { k: "num" } };
		if (e.text === "Infinity") return { code: "0x3FFFFFFFFFFFFFFF", rep: { k: "num" } };
		const p = e.parent;
		const s = ts.isShorthandPropertyAssignment(p)
			? this.checker.getShorthandAssignmentValueSymbol(p)
			: this.symbol(e);
		const l = this.lookup(s);
		if (l) return { code: l.cell ? this.cell_read(l) : l.name, rep: this.narrow(l.rep, e) };
		const nested = this.nested?.get(s);
		if (nested) return this.fn_value(this.lift(nested, s.name), nested, want);
		const g = this.names.get(s);
		if (g) {
			let d = s.declarations.find((x) => x.body) ?? s.valueDeclaration;
			if (ts.isVariableDeclaration(d) && d.initializer) d = this.strip(d.initializer);
			if (ts.isFunctionLike(d)) return this.fn_value({ name: g, caps: [] }, d, want);
		}
		if (g)
			return {
				code: g,
				rep:
					this.rep(e).k === "none" ? this.types.rep(this.checker.getTypeOfSymbol(s)) : this.rep(e),
			};
		this.problem(`unknown name ${e.text}`, e);
		return { code: e.text, rep: this.rep(e) };
	}
	cell_read(l) {
		if (is_str(l.rep)) return `strs.at(${l.name}, 0)`;
		if (l.rep.k === "bool") return `(ints.at(${l.name}, 0) == 1)`;
		return `ints.at(${l.name}, 0)`;
	}
	/** The stored rep, minus what narrowing at this use rules out. */
	narrow(stored, e) {
		if (stored.k === "mix") return stored;
		const now = this.rep(e);
		if (stored.k === "tri") return stored;
		if (now.k === stored.k) return { ...now, opt: now.opt };
		return stored;
	}

	template(e) {
		let text = quote(e.head.text).slice(0, -1);
		for (const s of e.templateSpans) {
			const x = this.expr(s.expression);
			if (is_str(x.rep) && /^"(?:[^"\\]|\\.)*"$/.test(x.code)) text += x.code.slice(1, -1);
			else text += `\\{${this.show(x, s)}}`;
			text += quote(s.literal.text).slice(1, -1);
		}
		return { code: `${text}"`, rep: { k: "str" }, own: true };
	}
	show(x, node) {
		if (x.rep.k === "num" && this.fractional()) return `decimal_text(${x.code})`;
		if (is_str(x.rep) || x.rep.k === "num" || x.rep.k === "bool") return x.code;
		if (x.rep.k === "tri") return `${this.paren(x)} == TRI_TRUE`;
		if (x.rep.k === "mix") return `mixed.show(${x.code})`;
		if (x.rep.k === "big") return `big_text(${x.code})`;
		if (x.rep.k === "arr") return `${arr(x.rep)}.join(${x.code}, ",")`;
		this.problem(`${x.rep.k} in a string`, node);
		return x.code;
	}

	regex(text) {
		const at = text.lastIndexOf("/");
		const source = text.slice(1, at);
		const flags = text.slice(at + 1);
		const key = `${flags}/${source}`;
		let i = this.regexes.indexOf(key);
		if (i < 0) i = this.regexes.push(key) - 1;
		return `regex(${i}, ${quote(source.replace(/\\\//g, "/"))}, "${flags}")`;
	}

	/** Whether evaluating twice costs nothing and does nothing. */
	repeatable(code) {
		return (
			/^[\w.]+$/.test(code) ||
			/^\w+_pool\.at\([\w.]+\)\.\w+$/.test(code) ||
			/^\w+_pool\.at\(\w+_pool\.at\(\w+\)\.\w+\)\.\w+$/.test(code)
		);
	}

	// ---- properties ----

	property(e) {
		const name = e.name.text;
		const target = this.strip(e.expression);
		if (/^process\.env$/.test(target.getText()))
			return { code: `environment(${quote(name)})`, rep: { k: "str", opt: true }, own: true };
		if (ts.isIdentifier(target) && target.text === "process")
			return { code: `process_${name}()`, rep: this.rep(e) };
		const enum_ = this.checker.getSymbolAtLocation(e.expression);
		if (enum_ && enum_.flags & ts.SymbolFlags.NamespaceModule) return this.identifier(e.name);
		if (ts.isIdentifier(target) && target.text === "path" && name === "sep")
			return { code: '"/"', rep: { k: "str" }, own: true };
		if (name === "MAX_SAFE_INTEGER") return { code: "9007199254740991", rep: { k: "num" } };
		if (name === "MIN_SAFE_INTEGER") return { code: "-9007199254740991", rep: { k: "num" } };
		if (name === "POSITIVE_INFINITY") return { code: "0x3FFFFFFFFFFFFFFF", rep: { k: "num" } };
		const t = this.expr(e.expression);
		const opt = !!e.questionDotToken || t.rep.opt;
		const r = t.rep;
		if (r.k === "str" && name === "length")
			return {
				code: opt ? `text_length_or_none(${t.code})` : `${this.paren(t)}.length`,
				rep: { k: "num", opt },
			};
		if (r.k === "arr" || r.k === "tuple") {
			if (name === "length") {
				if (r.k === "tuple") return { code: `${r.of.length}`, rep: { k: "num" } };
				return {
					code: `${arr(r)}.${opt ? "length_or_none" : "length"}(${t.code})`,
					rep: { k: "num", opt },
				};
			}
			if (name === "index" && r.match) return { code: `match_index(${t.code})`, rep: { k: "num" } };
		}
		if ((r.k === "map" || r.k === "set") && name === "size")
			return { code: `dicts.${opt ? "size_or_none" : "size"}(${t.code})`, rep: { k: "num", opt } };
		if (r.k === "mix" && name === "length")
			return { code: `mixed.length(${t.code})`, rep: { k: "num", opt: true } };
		if (r.k === "regex")
			return {
				code: `regexes.${snake(name)}(${t.code})`,
				rep: name === "lastIndex" ? { k: "num" } : { k: "str" },
			};
		if (r.k === "map") {
			const v = { ...r.of, opt: true };
			return { code: this.dict_get(r, t.code, quote(name)), rep: wide(v) };
		}
		return this.read_field(t, name, this.rep(e), e);
	}

	/** The records a mixed value can be, once each. */
	record_choices(r) {
		const all = r.of?.filter((x) => x.k === "node" || x.k === "obj") ?? [];
		return all.filter(
			(x, i) => all.findIndex((y) => this.record_of(y) === this.record_of(x)) === i,
		);
	}
	/** An untyped value whose field is read is an AST node, or its known member. */
	unmix(t, node) {
		const objects = this.record_choices(t.rep);
		if (objects.length > 1)
			this.problem(`one of ${objects.map((x) => this.record_of(x)).join(", ")}`, node);
		const rep = objects[0] ?? { k: "node" };
		if (!objects.length && !t.rep.any) this.problem("field of a mixed value", node);
		return { code: this.from_mixed(t.code, rep), rep };
	}

	/** The accessor behind a property, if it has one. */
	accessor(e, name, set) {
		const s = this.checker.getSymbolAtLocation(e.name ?? e);
		const d = s?.declarations?.find((x) => (set ? ts.isSetAccessor(x) : ts.isGetAccessor(x)));
		return d ? `${snake(d.parent.name.text)}_${set ? "set_" : ""}${name}` : undefined;
	}
	/** `is_array` read through a structural type is still Type's getter. */
	getter(rec, name) {
		if (rec !== "Type" && rec !== "Node") return;
		if (!this.getters) {
			this.getters = new Map();
			for (const [cls, { decl }] of this.types.classes) {
				const of = cls === "Type" ? "Type" : cls.endsWith("Node") ? "Node" : undefined;
				for (const m of decl.members)
					if (of && ts.isGetAccessor(m))
						this.getters.set(`${of}.${m.name.text}`, {
							code: `${snake(cls)}_${m.name.text}`,
							decl: m,
						});
			}
		}
		return this.getters.get(`${rec}.${name}`);
	}

	read_field(t, name, rep, node) {
		if (t.rep.k === "mix") {
			// Only the value itself knows what it is.
			if (this.record_choices(t.rep).length !== 1) return this.untyped(t.code, name, rep);
			t = this.unmix(t, node);
		}
		const r = t.rep;
		if (is_str(r) && name === "message") return t;
		if (r.k === "tuple") return this.element(t, name, rep, +name);
		if (r.k !== "obj" && r.k !== "node") {
			this.problem(`.${name} of ${r.k}${r.odd ?? ""}`, node);
			return { code: t.code, rep };
		}
		const rec = this.record_of(r);
		const get = this.getter(rec, name);
		if (get) return { code: `${get.code}(${t.code})`, rep: this.return_rep(get.decl) };
		const slots = this.records.get(rec)?.get(name) ?? [];
		if ((rep.k === "mix" || slot_kind(rep) === "items") && slots.length > 1)
			return this.untyped(this.to_mixed(t), name, rep);
		const f = this.field(rec, name, rep.k === "none" ? { k: "node" } : rep);
		if (f.missing) this.problem(`no field ${rec}.${name}`, node);
		// Narrowed to undefined, after an assignment a call may have undone.
		const out =
			f.rep.k === "mix" ||
			rep.k === "none" ||
			(rep.k === "arr" && slot_kind(rep) !== slot_kind(f.rep))
				? f.rep
				: same_kind(f.rep, rep)
					? rep
					: f.rep;
		return { code: `${pool_of(this, rec, name)}.at(${t.code}).${f.name}`, rep: out };
	}

	untyped(code, name, rep) {
		(this.named_reads ??= new Set()).add(name);
		const got = {
			code: `any_${snake(name)}(${code})`,
			rep: { k: "mix", any: true, opt: true },
		};
		if (rep.k === "bool" && rep.opt) return { code: `mixed.as_tri(${got.code})`, rep: TRI };
		return rep.k === "mix" || rep.k === "none" ? got : this.coerce(got, rep);
	}

	/** Element `i` of an array or tuple. */
	element(t, i, rep, constant) {
		const r = t.rep;
		if (r.k === "tuple") {
			const rec = this.tuple_record(r);
			if (constant === undefined) {
				this.problem("computed tuple index");
				return { code: "0", rep };
			}
			return { code: `${this.pool(rec)}.at(${t.code}).f${constant}`, rep: r.of[constant] ?? rep };
		}
		if (is_str(r))
			return { code: `text_at(${t.code}, ${i})`, rep: { k: "str", opt: true }, own: true };
		const of = r.of ?? rep;
		if (is_str(of)) return { code: `strs.at(${t.code}, ${i})`, rep: of };
		if (of.k === "num") return { code: `ints.number_at(${t.code}, ${i})`, rep: of };
		if (of.k === "bool") return { code: `(ints.at(${t.code}, ${i}) == 1)`, rep: of };
		return { code: `ints.at(${t.code}, ${i})`, rep: of };
	}
	tuple_record(r) {
		const name = `Tuple_${r.of.map((x) => ({ str: "s", num: "n", bool: "b", mix: "m" })[x.k] ?? "h").join("")}`;
		if (!this.records.has(name))
			this.records.set(name, new Map(r.of.map((x, i) => [`f${i}`, [x]])));
		return name;
	}
	/** The function that lists a tuple's elements (all of one kind). */
	tuple_lister(r) {
		const rec = this.tuple_record(r);
		(this.listers ??= new Map()).set(rec, r);
		return `${snake(rec)}_as_array`;
	}
	make_tuple(values, rep) {
		const rec = this.tuple_record(rep);
		this.used_ctor.add(rec);
		return { code: `new_${snake(rec)}(${values.map((v) => v.code).join(", ")})`, rep };
	}

	index(e) {
		const t = this.expr(e.expression);
		const a = this.strip(e.argumentExpression);
		if (t.rep.k === "map") {
			const key = this.expr(a, t.rep.key);
			return {
				code: this.dict_get(t.rep, t.code, key.code),
				rep: wide({ ...t.rep.of, opt: true }),
			};
		}
		if (t.rep.k === "tuple" || t.rep.k === "arr" || is_str(t.rep)) {
			const i = this.expr(a, { k: "num" });
			const out = this.element(
				t,
				i.code,
				this.rep(e),
				ts.isNumericLiteral(a) ? +a.text : undefined,
			);
			return out;
		}
		if (ts.isStringLiteralLike(a)) return this.read_field(t, a.text, this.rep(e), e);
		if (t.rep.k === "mix" && this.rep(a).k === "num")
			return { code: `mixed.item(${t.code}, ${this.expr(a).code})`, rep: { k: "mix", any: true } };
		if (["node", "obj", "mix"].includes(t.rep.k)) {
			const v = t.rep.k === "mix" ? t.code : this.to_mixed(t);
			const got = {
				code: `object_get(${v}, ${this.expr(a, { k: "str" }).code})`,
				rep: { k: "mix", any: true },
			};
			const as = this.rep(e);
			return as.k === "mix" ? got : this.coerce(got, as);
		}
		this.problem(`computed field of ${t.rep.rec ?? t.rep.k}`, e);
		return { code: "0", rep: this.rep(e) };
	}
	dict_get(r, map, key) {
		const id = is_str(r.key) ? "" : "_id";
		if (is_str(r.of)) return `dicts.${id ? "str_id" : "str_of"}(${map}, ${key})`;
		if (r.of.k === "num") return `dicts.${id ? "number_id" : "number_of"}(${map}, ${key})`;
		if (r.of.k === "bool") return `dicts.${id ? "tri_id" : "tri_of"}(${map}, ${key})`;
		return `dicts.get${id}(${map}, ${key})`;
	}
	stored(e, rep) {
		if (rep.k === "bool" && e.rep) e = this.coerce(e, rep);
		// A bool goes into an int collection as 0 or 1.
		return rep.k === "bool" ? `(if ${e.code} -> 1 else -> 0)` : e.code;
	}

	// ---- operators ----

	/** An operand of arithmetic. */
	number(e, want) {
		const x = this.expr(e, want);
		if (x.rep.k !== "mix") return x;
		return this.coerce(x, { k: this.rep(e).k === "big" ? "big" : "num" });
	}
	prefix(e) {
		if (e.operator === SK.PlusPlusToken || e.operator === SK.MinusMinusToken)
			return this.step(e, true);
		if (e.operator === SK.ExclamationToken) return { code: this.cond(e), rep: { k: "bool" } };
		const x = e.operator === SK.PlusToken ? this.expr(e.operand) : this.number(e.operand);
		if (x.rep.k === "big") {
			const minus = `big_negate(${x.code})`;
			const code = e.operator === SK.TildeToken ? `big_sub(${minus}, big("1"))` : minus;
			return { code, rep: x.rep };
		}
		if (e.operator === SK.MinusToken && this.fractional() && !WHOLE.test(e.operand.getText()))
			return { code: `number_difference(0, ${x.code})`, rep: { k: "num" } };
		if (e.operator === SK.MinusToken)
			return {
				code: /^\d+$/.test(x.code) ? `-${x.code}` : `(0 - ${this.paren(x)})`,
				rep: { k: "num" },
			};
		if (e.operator === SK.PlusToken)
			return is_str(x.rep) ? { code: `text_to_number(${x.code})`, rep: { k: "num" } } : x;
		return { code: `bit_not(${x.code})`, rep: { k: "num" } };
	}
	step(e, before) {
		const by = e.operator === SK.PlusPlusToken ? 1 : -1;
		const p = e.parent;
		const as_stmt =
			ts.isExpressionStatement(p) ||
			(ts.isForStatement(p) && (p.incrementor === e || p.initializer === e)) ||
			(ts.isBinaryExpression(p) && p.operatorToken.kind === SK.CommaToken);
		if (as_stmt)
			return {
				code: this.store(e.operand, { code: "1", rep: { k: "num" } }, by > 0 ? "+=" : "-="),
				rep: { k: "num" },
				statement: true,
			};
		const t = this.strip(e.operand);
		const l = ts.isIdentifier(t) && this.lookup(this.symbol(t));
		const g = ts.isIdentifier(t) && !l && this.names.get(this.symbol(t));
		const code =
			l && !l.cell
				? `bump(ref ${l.name}, ${by})`
				: l
					? `ints.bump(${l.name}, 0, ${by})`
					: g
						? `bump(ref ${g}, ${by})`
						: ts.isPropertyAccessExpression(t)
							? `bump(ref ${this.place(t).code}, ${by})`
							: undefined;
		if (!code) this.problem("step inside an expression", e);
		return {
			code: before ? `(${code} ${by > 0 ? "+" : "-"} 1)` : (code ?? "0"),
			rep: { k: "num" },
		};
	}

	/** Where an assignment to a property goes. */
	place(t) {
		let r = this.expr(t.expression);
		if (r.rep.k === "mix") r = this.unmix(r, t);
		const rec = this.record_of(r.rep);
		const f = this.field(rec, t.name.text, this.declared(t));
		if (f.missing) this.problem(`no field ${rec}.${t.name.text}`, t);
		return { code: `${pool_of(this, rec, t.name.text)}.edit(${r.code}).${f.name}`, rep: f.rep };
	}
	/** A property's declared rep, not what flow analysis narrowed it to. */
	declared(t) {
		const s = this.checker.getSymbolAtLocation(t.name ?? t);
		const r = s ? this.types.rep(this.checker.getTypeOfSymbol(s)) : this.rep(t);
		return r.k === "none" ? this.rep(t) : r;
	}

	/** Statement that stores `value` (`op` is `=` or a compound one). */
	store(target, value, op = "=") {
		const t = this.strip(target);
		const rhs = (rep) => {
			const v = typeof value === "function" ? value(rep) : value;
			return v;
		};
		if (ts.isIdentifier(t)) {
			const l = this.lookup(this.symbol(t));
			const name = l?.name ?? this.names.get(this.symbol(t));
			const rep = l?.rep ?? this.types.rep(this.checker.getTypeOfSymbol(this.symbol(t)));
			const v = rhs(rep);
			if (l?.cell) {
				const now =
					op === "=" ? v.code : `${this.cell_read(l)} ${op.slice(0, -1)} ${this.paren(v)}`;
				return is_str(rep)
					? `strs.set(${name}, 0, ${now})`
					: `ints.set(${name}, 0, ${this.stored({ code: now }, rep)})`;
			}
			return `${name} ${op} ${op === "=" ? this.own(v) : v.code}`;
		}
		if (ts.isPropertyAccessExpression(t)) {
			const name = t.name.text;
			const on = this.rep(t.expression);
			if (on.k === "arr" && name === "length") {
				const list = this.expr(t.expression).code;
				const length = rhs({ k: "num" });
				return `${arr(on)}.truncate(${list}, ${op === "=" ? length.code : `${arr(on)}.length(${list}) ${op.slice(0, -1)} ${this.paren(length)}`})`;
			}
			if (on.k === "regex")
				return `regexes.set_last_index(${this.expr(t.expression).code}, ${rhs({ k: "num" }).code})`;
			if (on.k === "map")
				return this.dict_set(on, this.expr(t.expression).code, quote(name), rhs(on.of));
			const setter = this.accessor(t, name, true);
			if (setter) return `${setter}(${this.expr(t.expression).code}, ${rhs(this.rep(t)).code})`;
			// `(x as any).name = …` still knows what `x` is.
			if (on.k === "mix" && !on.of) {
				const x = this.expr(t.expression);
				if (
					x.rep.k === "mix" ||
					(this.records.get(this.record_of(x.rep))?.get(name)?.length ?? 0) > 1
				)
					return `object_set(${this.to_mixed(x)}, ${quote(name)}, ${rhs({ k: "mix", any: true }).code})`;
			}
			const p = this.place(t);
			const v = rhs(p.rep);
			return `${p.code} ${op} ${op === "=" ? this.own(v) : v.code}`;
		}
		if (ts.isElementAccessExpression(t)) {
			const on = this.expr(t.expression);
			const r = on.rep;
			if (r.k === "map")
				return this.dict_set(r, on.code, this.expr(t.argumentExpression, r.key).code, rhs(r.of));
			if (r.k === "arr") {
				const i = this.expr(t.argumentExpression, { k: "num" });
				const v = rhs(r.of);
				const now =
					op === "="
						? v
						: {
								code: `${this.element(on, i.code, r.of).code} ${op.slice(0, -1)} ${this.paren(v)}`,
								rep: r.of,
							};
				return `${arr(r)}.set(${on.code}, ${i.code}, ${this.stored(now, r.of)})`;
			}
			if (r.k === "tuple") {
				const at = +t.argumentExpression.text;
				return `${this.pool(this.tuple_record(r))}.edit(${on.code}).f${at} ${op} ${this.own(rhs(r.of[at]))}`;
			}
			if (["node", "obj", "mix"].includes(r.k)) {
				const v = r.k === "mix" ? on.code : this.to_mixed(on);
				const key = this.expr(t.argumentExpression);
				if (key.rep.k === "num")
					return `mixed.set_item(${v}, ${key.code}, ${rhs({ k: "mix", any: true }).code})`;
				return `object_set(${v}, ${this.coerce(key, { k: "str" }).code}, ${rhs({ k: "mix", any: true }).code})`;
			}
			this.problem(`store to a computed field of ${r.rec ?? r.k}`, t);
			return "";
		}
		if (ts.isArrayLiteralExpression(t)) {
			const from = rhs(undefined);
			const held = this.unique("parts");
			this.flush(`const ${held} = ${this.own(from)}`);
			return t.elements
				.map((x, i) =>
					ts.isOmittedExpression(x)
						? ""
						: this.store(x, (rep) =>
								this.coerce(this.element({ code: held, rep: from.rep }, `${i}`, rep, i), rep),
							),
				)
				.filter(Boolean)
				.join("\n");
		}
		if (ts.isObjectLiteralExpression(t)) {
			const from = rhs(undefined);
			const held = this.unique("parts");
			this.flush(`const ${held} = ${from.code}`);
			return t.properties
				.map((p) => {
					const to = ts.isShorthandPropertyAssignment(p) ? p.name : p.initializer;
					const put = (rep) =>
						this.coerce(this.read_field({ code: held, rep: from.rep }, p.name.text, rep, p), rep);
					const symbol =
						ts.isShorthandPropertyAssignment(p) &&
						this.checker.getShorthandAssignmentValueSymbol(p);
					if (!symbol) return this.store(to, put);
					const l = this.lookup(symbol);
					const v = put(l.rep);
					if (l.cell) return `ints.set(${l.name}, 0, ${this.stored(v, l.rep)})`;
					return `${l.name} = ${this.own(v)}`;
				})
				.join("\n");
		}
		this.problem(`store to ${SK[t.kind]}`, t);
		return "";
	}
	dict_set(r, map, key, v) {
		const id = is_str(r.key) ? "" : "_id";
		return `const ${this.unique("unused")} = dicts.set${id}${is_str(r.of) ? "_str" : ""}(${map}, ${key}, ${this.stored(v, r.of)})`;
	}

	/** Whether `n` calls a function of the compiler's own. */
	calls_ours(n) {
		if (ts.isFunctionLike(n)) return false;
		if (ts.isCallExpression(n)) {
			const d = this.checker.getResolvedSignature(n)?.declaration;
			if (d && !d.getSourceFile().isDeclarationFile) return true;
		}
		return !!ts.forEachChild(n, (x) => this.calls_ours(x) || undefined);
	}
	expr_statement(node) {
		const e = this.strip(node);
		if (ts.isBinaryExpression(e)) {
			const op = e.operatorToken.kind;
			if (op === SK.EqualsToken)
				return { code: this.store(e.left, (rep) => this.expr(e.right, rep)), rep: { k: "none" } };
			if (op === SK.CommaToken) {
				this.flush(this.as_statement(this.expr_statement(e.left)));
				return this.expr_statement(e.right);
			}
			if (
				op === SK.QuestionQuestionEqualsToken ||
				op === SK.BarBarEqualsToken ||
				op === SK.AmpersandAmpersandEqualsToken
			) {
				const now = this.expr(e.left);
				const test =
					op === SK.QuestionQuestionEqualsToken
						? this.missing(now)
						: op === SK.BarBarEqualsToken
							? `!${this.paren({ code: this.truthy(now) })}`
							: this.truthy(now);
				const put = this.store(e.left, (rep) => this.expr(e.right, rep));
				return { code: `if ${test} {\n${put}\n}`, rep: { k: "none" } };
			}
			if (op >= SK.FirstAssignment && op <= SK.LastAssignment) {
				const word = e.operatorToken.getText();
				const rep = this.rep(e.left);
				if (rep.k === "big" || !/^[-+*]=$/.test(word)) {
					return {
						code: this.store(e.left, () =>
							this.arith(word.slice(0, -1), this.expr(e.left), this.expr(e.right), e),
						),
						rep: { k: "none" },
					};
				}
				if (is_str(rep)) {
					// `status.code += f(status)`: made first, or what `f` writes to
					// `code` meanwhile has all of it copied for the left side.
					let more;
					if (
						ts.isExpressionStatement(node.parent) &&
						!ts.isIdentifier(this.strip(e.left)) &&
						this.calls_ours(e.right)
					) {
						more = this.unique("more");
						this.flush(`const ${more} = ${this.own(this.as_text(e.right))}`);
					}
					return {
						code: this.store(
							e.left,
							() => (more ? { code: more, rep: { k: "str" } } : this.as_text(e.right)),
							"+=",
						),
						rep: { k: "none" },
					};
				}
				const by = this.fractional() && FRACTION_FUNCTIONS[word.slice(0, -1)];
				if (by && this.rep(e.left).k === "num" && !COUNT.test(e.left.getText())) {
					const made = () => ({
						code: `${by}(${this.expr(e.left).code}, ${this.expr(e.right).code})`,
						rep: { k: "num" },
					});
					return { code: this.store(e.left, made), rep: { k: "none" } };
				}
				return { code: this.store(e.left, () => this.expr(e.right), word), rep: { k: "none" } };
			}
			if (op === SK.AmpersandAmpersandToken || op === SK.BarBarToken) {
				const c = this.cond(e.left);
				const then = this.as_statement(this.expr_statement(e.right));
				return {
					code: `if ${op === SK.BarBarToken ? `!(${c})` : c} {\n${then}\n}`,
					rep: { k: "none" },
				};
			}
		}
		if (ts.isConditionalExpression(e)) {
			const c = this.cond(e.condition);
			const a = this.as_statement(this.expr_statement(e.whenTrue));
			const b = this.as_statement(this.expr_statement(e.whenFalse));
			return { code: `if ${c} {\n${a}\n} else {\n${b}\n}`, rep: { k: "none" } };
		}
		if (ts.isCallExpression(e)) {
			const each = this.for_each(e);
			if (each) return { code: "", rep: { k: "none" } };
			// `list?.push(x)` does nothing without a list.
			const on = ts.isPropertyAccessExpression(e.expression) && e.expression.expression;
			if (
				on &&
				/\?\./.test(e.expression.getText()) &&
				["arr", "map", "set"].includes(this.rep(on).k)
			) {
				const there = this.present(this.expr(on));
				return { code: `if ${there} {\n${this.as_statement(this.expr(e))}\n}`, rep: { k: "none" } };
			}
		}
		return this.expr(e);
	}
	as_text(node) {
		const x = this.expr(node);
		return is_str(x.rep)
			? x
			: { code: `"\\{${this.show(x, node)}}"`, rep: { k: "str" }, own: true };
	}

	/** `list.forEach(cb)` as a statement is a loop. */
	for_each(e) {
		const m = this.strip(e.expression);
		if (!ts.isPropertyAccessExpression(m) || m.name.text !== "forEach") return false;
		const cb = this.strip(e.arguments[0]);
		if (!ts.isArrowFunction(cb) || !this.library_callback(e)) return false;
		const early = ts.isBlock(cb.body) && has_return(cb.body);
		if (early && has_return_in_loop(cb.body)) return false;
		const saved_ret = this.fn.ret;
		const saved_whole = this.fn.whole_ret;
		this.fn.whole_ret ??= saved_ret;
		const r = this.rep(m.expression);
		const source = m.expression;
		const at_param = cb.parameters[1];
		let index;
		if (at_param) {
			index = this.unique(at_param.name.text);
			this.fn.lines.push(`var ${index} = -1`);
			this.fn.locals.set(this.checker.getSymbolAtLocation(at_param.name), {
				name: index,
				rep: { k: "num" },
			});
			if (r.k === "map") this.problem("forEach over a map with a key", e);
		}
		this.each(
			source,
			(v) => {
				if (index) this.fn.lines.push(`${index} += 1`);
				if (cb.parameters[0]) this.bind(cb.parameters[0].name, Array.isArray(v) ? v[1] : v);
			},
			() => {
				if (ts.isBlock(cb.body)) {
					const lines = this.fn.lines;
					this.fn.lines = [];
					this.fn.ret = { k: "none" };
					this.fn.breaks.push("loop");
					this.stmts(cb.body.statements);
					this.fn.breaks.pop();
					lines.push(
						...this.fn.lines.map((l) => (early ? l.replace(/^return$/gm, "continue") : l)),
					);
					this.fn.lines = lines;
				} else this.flush(this.as_statement(this.expr_statement(cb.body)));
			},
		);
		this.fn.ret = saved_ret;
		this.fn.whole_ret = saved_whole;
		return true;
	}

	binary(e, want) {
		const op = e.operatorToken.kind;
		if (op === SK.EqualsToken) return this.assign_value(e, want);
		if (op === SK.QuestionQuestionToken) return this.fallback(e, want, true);
		if (op === SK.BarBarToken || op === SK.AmpersandAmpersandToken) {
			const rep = this.rep(e);
			if (rep.k === "bool" && !rep.opt && !(want?.k === "tri")) return { code: this.cond(e), rep };
			if (want?.k === "bool") return { code: this.cond(e), rep: { k: "bool" } };
			if (op === SK.BarBarToken) return this.fallback(e, want, false);
			return this.guard(e, want);
		}
		if (op === SK.CommaToken) {
			const first = this.expr(e.left);
			const second = this.expr(e.right);
			if (nm_type(first.rep) !== "int" || nm_type(second.rep) !== "int") this.problem("comma", e);
			return { code: `after(${first.code}, ${second.code})`, rep: second.rep };
		}
		if (op === SK.InKeyword) {
			const key = this.strip(e.left);
			const on = this.expr(e.right);
			if (on.rep.k === "map")
				return { code: `dicts.has(${on.code}, ${this.expr(key).code})`, rep: { k: "bool" } };
			if (["node", "obj", "mix"].includes(on.rep.k)) {
				const v = on.rep.k === "mix" ? on.code : this.to_mixed(on);
				return { code: `object_has(${v}, ${this.expr(key).code})`, rep: { k: "bool" } };
			}
			this.problem(`in ${on.rep.rec ?? on.rep.k}`, e);
			return { code: "false", rep: { k: "bool" } };
		}
		if (op === SK.InstanceOfKeyword) {
			return { code: this.instance(e), rep: { k: "bool" } };
		}
		if (op === SK.QuestionQuestionEqualsToken) {
			const now = this.expr(e.left);
			const spot = this.slot(this.strip(e.left), e);
			if (!spot) return now;
			const v = this.kept(spot, this.expr(e.right, spot.rep));
			return {
				code: `(if ${this.present(now)} -> ${this.own(now)} else -> ${v.code})`,
				rep: { ...now.rep, opt: false },
				own: true,
			};
		}
		const word = e.operatorToken.getText();
		if (/^[!=]==?$/.test(word)) return this.equal(e, word[0] === "!");
		if (op >= SK.FirstAssignment && op <= SK.LastAssignment) {
			this.problem("compound assignment as a value", e);
			return this.expr(e.left);
		}
		const a = this.expr(e.left);
		const b = this.expr(e.right);
		return this.arith(word, a, b, e);
	}

	fractional() {
		return FRACTIONAL.has(this.module_name(this.source));
	}

	instance(e) {
		const name = e.right.getText();
		const x = this.expr(e.left);
		if (name === "Map" || name === "Set") {
			if (x.rep.k === "mix") return `mixed.is_map(${x.code})`;
			return x.rep.k === "map" || x.rep.k === "set" ? this.present(x) : "false";
		}
		const cls = this.types.classes.get(name);
		if (!cls) {
			this.problem("instanceof", e);
			return "false";
		}
		if (cls.family !== "node") {
			if (x.rep.k === "mix") return `mixed.is_object(${x.code}, ${this.record_id(name)})`;
			return x.rep.rec === name ? this.present(x) : "false";
		}
		const at = x.rep.k === "mix" ? this.from_mixed(x.code, { k: "node" }) : x.code;
		return `node_pool.at(${at}).node_type == ${quote(this.node_type(cls))}`;
	}
	/** The `node_type` a class gives itself. */
	node_type(cls) {
		const text = cls.decl.getText();
		const found = /node_type\s*=\s*"(\w+)"/.exec(text) ?? /super\(\s*"(\w+)"/.exec(text);
		if (!found) this.problem(`node type of ${cls.name}`, cls.decl);
		return found?.[1] ?? "";
	}

	arith(word, a, b, e) {
		if (a.rep.k === "big" || b.rep.k === "big") {
			[a, b] = [a, b].map((x) => (x.rep.k === "mix" ? this.coerce(x, { k: "big" }) : x));
			const name = {
				"+": "add",
				"-": "sub",
				"*": "mul",
				"/": "div",
				"%": "rem",
				"**": "pow",
				"<<": "shl",
				">>": "shr",
				"&": "and",
				"|": "or",
				"^": "xor",
			}[word];
			if (name) return { code: `big_${name}(${a.code}, ${b.code})`, rep: { k: "big" } };
			return { code: `big_compare(${a.code}, ${b.code}) ${word} 0`, rep: { k: "bool" } };
		}
		if (word === "+" && (is_str(a.rep) || is_str(b.rep))) {
			const side = (x) => (is_str(x.rep) ? this.paren(x) : `"\\{${this.show(x, e)}}"`);
			return {
				code: `${/^".*" \+ |^[\w.]+ \+ /.test(a.code) ? a.code : side(a)} + ${side(b)}`,
				rep: { k: "str" },
				own: true,
			};
		}
		if (word === "+" && a.rep.k === "mix" && b.rep.k === "mix" && this.rep(e).k !== "num")
			this.problem("adding untyped values", e);
		if (a.rep.k === "mix") a = this.coerce(a, { k: "num" });
		if (b.rep.k === "mix") b = this.coerce(b, { k: "num" });
		const num = { k: "num" };
		const by = this.fractional() && FRACTION_FUNCTIONS[word];
		const [l, r] = ts.isBinaryExpression(e) ? [e.left.getText(), e.right.getText()] : ["", ""];
		// (What a count is compared with or moved by is whole as well.)
		if (by && !COUNT.test(l) && !COUNT.test(r) && !(WHOLE.test(l) && WHOLE.test(r))) {
			const [x, y] = word[0] === ">" ? [b, a] : [a, b];
			return {
				code: `${by}(${x.code}, ${y.code})`,
				rep: /^[<>]/.test(word) ? { k: "bool" } : num,
			};
		}
		if (/^[<>]=?$/.test(word))
			return { code: `${this.paren(a)} ${word} ${this.paren(b)}`, rep: { k: "bool" } };
		if (/^[-+*]$/.test(word))
			return { code: `${this.paren(a)} ${word} ${this.paren(b)}`, rep: num };
		if (word === "%") return { code: `modulo(${a.code}, ${b.code})`, rep: num };
		if (word === "/") {
			// (Only a limit to count up to: its fraction makes no difference.)
			if (l.startsWith("MAX_")) return { code: `quotient(${a.code}, ${b.code})`, rep: num };
			return { code: `exact_div(${a.code}, ${b.code})`, rep: num };
		}
		const name = {
			"&": "and",
			"|": "or",
			"^": "xor",
			"<<": "shl",
			">>": "sar",
			">>>": "shr",
			"**": "power",
		}[word];
		if (!name) this.problem(`operator ${word}`, e);
		if (name === "power" && this.fractional())
			return { code: `number_power(${a.code}, ${b.code})`, rep: num };
		return { code: `bit_${name}(${a.code}, ${b.code})`, rep: num };
	}

	is_undefined(n) {
		const e = this.strip(n);
		return e.kind === SK.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined");
	}
	/** Whether two untyped values are the same; one that is a literal text isn't made a value for it. */
	same_mixed(a, b) {
		const text = (code) => {
			const inside = /^mixed\.text\((.*)\)$/s.exec(code)?.[1];
			return inside && balanced(inside) ? inside : undefined;
		};
		const [given, other] = text(b) ? [text(b), a] : [text(a), b];
		if (!given) return `mixed.same(${a}, ${b})`;
		const node = /^any_node_type\((.*)\)$/s.exec(other)?.[1];
		if (node && balanced(node) && given[0] === '"') return `has_node_type(${node}, ${given})`;
		return `mixed.says(${other}, ${given})`;
	}
	equal(e, not) {
		const bool = { k: "bool" };
		const [l, r] = [this.strip(e.left), this.strip(e.right)];
		for (const [x, y] of [
			[l, r],
			[r, l],
		]) {
			if (this.is_undefined(y)) {
				const v = this.expr(x);
				if (v.rep.k === "bool") {
					if (this.rep(x).opt) this.problem("bool compared with undefined", e);
					else return { code: not ? "true" : "false", rep: bool };
				}
				return { code: not ? this.present(v) : this.missing(v), rep: bool };
			}
			if (ts.isTypeOfExpression(x) && ts.isStringLiteralLike(y))
				return { code: this.type_test(x.expression, y.text, not, e), rep: bool };
			if (y.kind === SK.TrueKeyword) {
				const v = this.coerce(this.expr(x), bool);
				return { code: not ? `!${this.paren(v)}` : v.code, rep: bool };
			}
			if (y.kind === SK.FalseKeyword) {
				const u = this.expr(x);
				if (u.rep.k === "tri")
					return { code: `${this.paren(u)} ${not ? "!=" : "=="} TRI_FALSE`, rep: bool };
				if (u.rep.k === "mix")
					return { code: `${not ? "!" : ""}mixed.same(${u.code}, mixed.flag(false))`, rep: bool };
				const v = this.coerce(u, bool);
				if (this.rep(x).opt) this.problem("optional bool compared with false", e);
				return { code: not ? v.code : `!${this.paren(v)}`, rep: bool };
			}
			// `s[i] === "x"` compares one character.
			if (
				ts.isStringLiteralLike(y) &&
				y.text.length === 1 &&
				y.text.charCodeAt(0) < 128 &&
				ts.isElementAccessExpression(x) &&
				is_str(this.rep(x.expression))
			) {
				const s = this.expr(x.expression);
				const i = this.expr(x.argumentExpression, { k: "num" });
				return {
					code: `code_at(${s.code}, ${i.code}) ${not ? "!=" : "=="} ${y.text.charCodeAt(0)}`,
					rep: bool,
				};
			}
		}
		let a = this.expr(l);
		let b = this.expr(r, a.rep.k === "mix" ? a.rep : undefined);
		if (b.rep.k === "mix" && a.rep.k !== "mix") a = this.coerce(a, b.rep);
		if (a.rep.k === "mix")
			return { code: `${not ? "!" : ""}${this.same_mixed(a.code, b.code)}`, rep: bool };
		if (a.rep.k === "big")
			return { code: `big_compare(${a.code}, ${b.code}) ${not ? "!=" : "=="} 0`, rep: bool };
		if (a.rep.k === "tri" && b.rep.k === "bool") b = this.coerce(b, TRI);
		if (b.rep.k === "tri" && a.rep.k === "bool") a = this.coerce(a, TRI);
		if (nm_type(a.rep) !== nm_type(b.rep)) this.problem(`${a.rep.k} compared with ${b.rep.k}`, e);
		return { code: `${this.paren(a)} ${not ? "!=" : "=="} ${this.paren(b)}`, rep: bool };
	}
	type_test(x, kind, not, node) {
		const v = this.expr(x);
		if (v.rep.k === "mix") return `mixed.kind(${v.code}) ${not ? "!=" : "=="} "${kind}"`;
		const mine =
			{
				str: "string",
				num: "number",
				bool: "boolean",
				tri: "boolean",
				big: "bigint",
				fn: "function",
				none: "undefined",
			}[v.rep.k] ?? "object";
		if (kind === "undefined") return not ? this.present(v) : this.missing(v);
		if (kind === mine) return not ? this.missing(v) : this.present(v);
		if (v.rep.any) this.problem("typeof an untyped value", node);
		return not ? "true" : "false";
	}

	/** `a ?? b` and `a || b` on values. */
	fallback(e, want, nullish) {
		const rep = want && want.k !== "none" ? want : wide(this.rep(e));
		const left = this.strip(e.left);
		let a = this.expr(left);
		if (a.rep.k === "none") return this.expr(e.right, rep);
		if (a.rep.k === "bool") {
			const b = this.expr(e.right, { k: "bool" });
			if (nullish && b.code !== "false") this.problem("?? on a bool", e);
			return {
				code: b.code === "false" ? a.code : `${this.paren(a)} || ${this.paren(b)}`,
				rep: { k: "bool" },
			};
		}
		const stored = a.rep;
		const out = (x) => this.own(this.coerce({ code: x, rep: { ...stored, opt: false } }, rep));
		const b = this.own(this.expr(e.right, rep));
		const result = {
			rep: { ...rep, opt: this.rep(e.right).opt || this.rep(e.right).k === "none" },
			own: true,
		};
		if (this.repeatable(a.code)) {
			const test = nullish ? this.present(a) : this.truthy(a);
			return { code: `(if ${test} -> ${out(a.code)} else -> ${b})`, ...result };
		}
		const t = this.temp(stored);
		const test = is_str(stored)
			? `${nullish ? "keep_some" : "keep_text"}(ref ${t}, ${a.code})`
			: nullish
				? this.present({ code: `keep(ref ${t}, ${a.code})`, rep: stored })
				: this.truthy({ code: `keep(ref ${t}, ${a.code})`, rep: stored });
		return { code: `(if ${test} -> ${out(t)} else -> ${b})`, ...result };
	}
	/** `a && b` on values: `b`, or the falsy `a`. */
	guard(e, want) {
		const rep = want && want.k !== "none" ? want : wide(this.rep(e.right));
		const left = (rep.k === "mix" || rep.k === "tri") && this.expr(e.left);
		if (left && left.rep.k === "mix") {
			// What is falsy may be `false`, not only nothing.
			const kept = this.temp({ k: "mix" });
			return {
				code: `(if mixed.truthy(keep(ref ${kept}, ${left.code})) -> ${this.expr(e.right, rep).code} else -> ${kept})`,
				rep,
			};
		}
		const c = this.cond(e.left);
		const b = this.expr(e.right, rep);
		if (left && left.rep.k === "bool")
			return {
				code: `(if ${c} -> ${b.code} else -> ${rep.k === "mix" ? "mixed.flag(false)" : "TRI_FALSE"})`,
				rep,
			};
		if (left && left.rep.k === "tri" && this.repeatable(left.code))
			return { code: `(if ${c} -> ${b.code} else -> ${this.coerce(left, rep).code})`, rep };
		return {
			code: `(if ${c} -> ${this.own(b)} else -> ${this.none_value(rep)})`,
			rep: { ...rep, opt: true },
			own: true,
		};
	}

	/** `x = v` used as a value. */
	assign_value(e, want) {
		const t = this.strip(e.left);
		const spot = this.slot(t, e);
		if (!spot) return this.expr(e.right, want);
		const v = this.expr(e.right, spot.rep);
		return { ...this.kept(spot, v), rep: { ...spot.rep, opt: v.rep.opt } };
	}
	kept(spot, v) {
		if (spot.cell) {
			if (is_str(spot.rep))
				return { code: `strs.keep(${spot.cell}, ${spot.at ?? 0}, ${v.code})`, own: true };
			return {
				code: `ints.keep(${spot.cell}, ${spot.at ?? 0}, ${this.stored(v, spot.rep)})${spot.rep.k === "bool" ? " == 1" : ""}`,
			};
		}
		if (is_str(spot.rep)) return { code: `keep_str(ref ${spot.code}, ${v.code})`, own: true };
		return { code: `keep${spot.rep.k === "bool" ? "_bool" : ""}(ref ${spot.code}, ${v.code})` };
	}
	/** A variable or field an expression can store to through `ref`. */
	slot(t, e) {
		if (ts.isIdentifier(t)) {
			const l = this.lookup(this.symbol(t));
			if (!l?.cell)
				return {
					code: l?.name ?? this.names.get(this.symbol(t)),
					rep: l?.rep ?? this.types.rep(this.checker.getTypeOfSymbol(this.symbol(t))),
				};
		}
		if (ts.isPropertyAccessExpression(t)) return this.place(t);
		if (ts.isIdentifier(t)) {
			const l = this.lookup(this.symbol(t));
			return { cell: l.name, rep: l.rep };
		}
		if (ts.isElementAccessExpression(t)) {
			const on = this.expr(t.expression);
			if (on.rep.k === "arr")
				return {
					cell: on.code,
					at: this.expr(t.argumentExpression, { k: "num" }).code,
					rep: on.rep.of,
				};
		}
		this.problem("assignment as a value", e);
	}

	delete(e) {
		const t = this.strip(e.expression);
		if (ts.isElementAccessExpression(t)) {
			const on = this.expr(t.expression);
			if (on.rep.k === "map")
				return {
					code: `dicts.delete(${on.code}, ${this.expr(t.argumentExpression).code})`,
					rep: { k: "bool" },
				};
		}
		if (ts.isPropertyAccessExpression(t)) {
			if (this.rep(t.expression).any)
				return {
					code: `object_set(${this.expr(t.expression).code}, ${quote(t.name.text)}, 0)`,
					rep: { k: "none" },
				};
			const p = this.place(t);
			return { code: `${p.code} = ${this.none_value(p.rep)}`, rep: { k: "none" } };
		}
		this.problem("delete", e);
		return { code: "", rep: { k: "none" } };
	}

	// ---- literals ----

	array(e, want) {
		let rep = this.rep(e);
		const ctx = want && (want.k === "arr" || want.k === "tuple") ? want : undefined;
		if (ctx) rep = ctx;
		if (rep.k === "tuple")
			return this.make_tuple(
				e.elements.map((x, i) => this.expr(x, rep.of[i])),
				rep,
			);
		let of = rep.of;
		if (!of || of.k === "none") of = { k: "node" };
		rep = { ...rep, of };
		return { code: this.build_array(e.elements, rep), rep };
	}
	build_array(list, rep) {
		const p = arr(rep);
		let code = `${p}.new()`;
		list.forEach((x, i) => {
			if (ts.isSpreadElement(x)) {
				const from = this.as_array(x.expression, rep);
				code = i === 0 ? `${p}.duplicate(${from})` : `${p}.extend(${code}, ${from})`;
			} else code = `${p}.with(${code}, ${this.stored(this.expr(x, rep.of), rep.of)})`;
		});
		return code;
	}
	/** Anything iterable as an array handle. */
	as_array(node, want) {
		let e = this.without_empty(this.strip(node));
		if (
			ts.isCallExpression(e) &&
			ts.isPropertyAccessExpression(e.expression) &&
			!e.arguments.length
		) {
			const r = this.rep(e.expression.expression);
			const m = e.expression.name.text;
			if (r.k === "map" || r.k === "set") {
				const on = () => this.expr(e.expression.expression).code;
				if (m === "keys" || (r.k === "set" && m === "values"))
					return `${is_str(r.key) ? "dict_keys" : "dict_ids"}(${on()})`;
				if (m === "values") return `${is_str(r.of) ? "dict_strs" : "dict_values"}(${on()})`;
				if (m === "entries") return this.entries(r, on());
			}
		}
		const x = this.expr(e, want?.k === "arr" && ts.isArrayLiteralExpression(e) ? want : undefined);
		if (x.rep.k === "set") return `${is_str(x.rep.key) ? "dict_keys" : "dict_ids"}(${x.code})`;
		if (x.rep.k === "map") return this.entries(x.rep, x.code);
		if (is_str(x.rep)) return `text_chars(${x.code})`;
		if (x.rep.k === "mix")
			return want && is_str(want.of ?? {})
				? `mixed.strings(${x.code})`
				: want?.of && want.of.k !== "mix"
					? `mixed.as_array(${x.code}, ${this.element_kind(want.of)})`
					: `mixed.items(${x.code})`;
		if (x.rep.k !== "arr") this.problem(`spread of ${x.rep.k}`, node);
		return want?.k === "arr" && want.of ? this.coerce(x, want).code : x.code;
	}
	entries(r, code) {
		const rec = this.tuple_record({ k: "tuple", of: [r.key, r.of] });
		this.used_ctor.add(rec);
		(this.entry_kinds ??= new Map()).set(rec, r);
		return `${snake(rec)}_entries(${code})`;
	}

	object(e, want) {
		let rep = want && ["obj", "node", "map"].includes(want.k) ? want : this.rep(e);
		if (rep.any) rep = this.rep(e);
		if (rep.any) rep = { k: "map", key: { k: "str" }, of: { k: "mix", any: true } };
		if (rep.k === "map") {
			let code = "dicts.new()";
			for (const p of e.properties) {
				if (ts.isSpreadAssignment(p)) {
					code = `add_dict(${code}, ${this.expr(p.expression).code}, true, ${is_str(rep.of)})`;
					continue;
				}
				const key = ts.isComputedPropertyName(p.name)
					? this.expr(p.name.expression).code
					: quote(p.name.text);
				const v = ts.isShorthandPropertyAssignment(p)
					? this.identifier(p.name, rep.of)
					: this.expr(p.initializer, rep.of);
				code = `dicts.set${is_str(rep.of) ? "_str" : ""}(${code}, ${key}, ${this.stored(this.coerce(v, rep.of), rep.of)})`;
			}
			return { code, rep };
		}
		const rec = this.record_of(rep);
		const args = [];
		let base;
		for (const p of e.properties) {
			if (ts.isSpreadAssignment(p)) {
				const given = this.strip(p.expression);
				// `...(c ? { field } : {})`: a field that may be missing.
				if (
					ts.isConditionalExpression(given) &&
					this.strip(given.whenFalse).getText() === "{}" &&
					ts.isObjectLiteralExpression(this.strip(given.whenTrue))
				) {
					for (const q of this.strip(given.whenTrue).properties) {
						const f = this.field(
							rec,
							q.name.text,
							this.types.rep(
								this.checker.getTypeOfSymbol(this.checker.getSymbolAtLocation(q.name)),
							),
						);
						const v = ts.isShorthandPropertyAssignment(q)
							? this.coerce(this.identifier(q.name, f.rep), f.rep)
							: this.expr(q.initializer, f.rep);
						args.push([
							f.name,
							`(if ${this.cond(given.condition)} -> ${this.own(v)} else -> ${this.none_value(f.rep)})`,
							f.rep,
						]);
					}
					continue;
				}
				const has = new Set(
					this.type(given)
						.getProperties()
						.map((q) => q.name),
				);
				if (base || args.some((x) => has.has(x[0]))) this.problem("spread after other fields", p);
				base = this.expr(p.expression);
				if (this.record_of(base.rep) !== rec) {
					const held = this.unique("from");
					this.flush(`const ${held} = ${base.code}`);
					for (const q of this.type(given).getNonNullableType().getProperties()) {
						const from = this.read_field(
							{ code: held, rep: base.rep },
							q.name,
							this.field_rep(q),
							e,
						);
						const f = this.field(rec, q.name, from.rep);
						if (!f.missing) args.push([f.name, this.coerce(from, f.rep).code, f.rep]);
					}
					base = undefined;
				}
				continue;
			}
			if (ts.isMethodDeclaration(p) || ts.isComputedPropertyName(p.name)) {
				this.problem("method or computed name in an object", p);
				continue;
			}
			const name = p.name.text;
			const s = this.checker.getSymbolAtLocation(p.name);
			let own = this.types.rep(this.checker.getTypeOfSymbol(s));
			const f = this.field(rec, name, own.k === "none" ? { k: "node" } : own);
			const setter = !!this.getter(rec, name);
			if (f.missing && own.k !== "none" && !setter) this.problem(`no field ${rec}.${name}`, p);
			if (f.missing && !setter) continue;
			const v = ts.isShorthandPropertyAssignment(p)
				? this.coerce(this.identifier(p.name, f.rep), f.rep)
				: this.expr(p.initializer, f.rep);
			args.push([f.name, v.code, f.rep]);
		}
		for (let i = args.length - 1; i >= 0; i--)
			if (args.findLastIndex((x) => x[0] === args[i][0]) > i) args.splice(i, 1);
		if (base) {
			(this.copied ??= new Set()).add(rec);
			if (!args.length) return { code: `copy_${snake(rec)}(${base.code})`, rep };
			return {
				code: `${this.with_shape(rec, args)}(copy_${snake(rec)}(${base.code}), ${args.map((a) => a[1]).join(", ")})`,
				rep,
			};
		}
		this.used_ctor.add(rec);
		this.made ??= new Map();
		const shape = args.map((a) => a[0]);
		const key = `${rec} ${shape.join(",")}`;
		if (!this.made.has(key))
			this.made.set(key, {
				rec,
				fields: args.map((a) => [a[0], a[2]]),
				name: this.shape_name(rec, shape, "make"),
			});
		return {
			code: `${this.made.get(key).name}(${args.map((a) => `${a[0]} = ${a[1]}`).join(", ")})`,
			rep,
		};
	}
	/** One constructor per set of fields, so a literal names just its own. */
	shape_name(rec, fields, kind) {
		let base = `${kind}_${snake(rec)}`;
		if (fields.length && fields.length <= 2) base += `_${fields.join("_")}`;
		let name = base;
		for (let i = 2; this.taken.has(name); i++) name = `${base}_${i}`;
		this.taken.add(name);
		return name;
	}

	new(e, want) {
		const name = e.expression.getText();
		const rep = this.rep(e);
		const arg = e.arguments?.[0];
		if (/^(Weak)?(Map|Set)$/.test(name)) {
			let r = want && (want.k === "map" || want.k === "set") ? want : rep;
			if (!arg) {
				// Objects are told apart by handle; an `any` key may be text.
				const key = this.checker.getTypeArguments(this.checker.getTypeAtLocation(e))[0];
				if (r === rep && key.flags & ts.TypeFlags.Any) this.problem("untyped map", e);
				return { code: "dicts.new()", rep: r };
			}
			let x = this.strip(arg);
			// `new Map(x ?? [])`: nothing is as good as an empty one.
			if (
				ts.isBinaryExpression(x) &&
				x.operatorToken.kind === SK.QuestionQuestionToken &&
				this.strip(x.right).getText() === "[]"
			)
				x = this.strip(x.left);
			if (name.endsWith("Set")) {
				if (ts.isArrayLiteralExpression(x) && !x.elements.some(ts.isSpreadElement)) {
					let code = "dicts.new()";
					if (x.elements.length > 6 && is_str(r.key))
						return {
							code: `add_strs(dicts.new(), ${this.build_array(x.elements, { k: "arr", of: r.key })})`,
							rep: r,
						};
					for (const y of x.elements)
						code = `dicts.add${is_str(r.key) ? "" : "_id"}(${code}, ${this.expr(y, r.key).code})`;
					return { code, rep: r };
				}
				const from = this.expr(
					x,
					ts.isArrayLiteralExpression(x) ? { k: "arr", of: r.key } : undefined,
				);
				if (from.rep.k === "set") return { code: `dicts.duplicate(${from.code})`, rep: r };
				return {
					code: `${is_str(r.key) ? "add_strs" : "add_ids"}(dicts.new(), ${this.as_array(x)})`,
					rep: r,
				};
			}
			if (ts.isArrayLiteralExpression(x)) {
				let code = "dicts.new()";
				for (const y of x.elements) {
					if (ts.isSpreadElement(y)) {
						const from = this.expr(y.expression);
						if (from.rep.k !== "map") this.problem("map from spread", y);
						code = `add_dict(${code}, ${from.code}, ${is_str(r.key)}, ${is_str(r.of)})`;
						continue;
					}
					const pair = this.strip(y);
					if (!ts.isArrayLiteralExpression(pair)) {
						this.problem("map entry", y);
						continue;
					}
					code = `dicts.set${is_str(r.key) ? "" : "_id"}${is_str(r.of) ? "_str" : ""}(${code}, ${this.expr(pair.elements[0], r.key).code}, ${this.stored(this.expr(pair.elements[1], r.of), r.of)})`;
				}
				return { code, rep: r };
			}
			const from = this.expr(x);
			if (from.rep.k === "map") return { code: `dicts.duplicate(${from.code})`, rep: r };
			if (from.rep.k === "arr") {
				const tuple = from.rep.of.k === "tuple" ? from.rep.of : { k: "tuple", of: [r.key, r.of] };
				const rec = this.tuple_record(tuple);
				(this.entry_kinds ??= new Map()).set(rec, r);
				return { code: `${snake(rec)}_dict(${from.code})`, rep: r };
			}
			this.problem("map from something else", e);
			return { code: "dicts.new()", rep: r };
		}
		if (name === "RegExp") {
			const flags = e.arguments[1] ? this.expr(e.arguments[1]).code : '""';
			return { code: `regexes.compile(${this.expr(arg).code}, ${flags})`, rep: { k: "regex" } };
		}
		if (/^(Big)?(Ui|I)nt\d+Array$/.test(name)) {
			const x = this.expr(arg);
			return {
				code: x.rep.k === "num" ? `ints.of_length(${x.code}, 0)` : `ints.duplicate(${x.code})`,
				rep,
			};
		}
		if (name === "Array")
			return {
				code: is_str(rep.of)
					? `strs.of_length(${this.expr(arg).code}, NO_STR)`
					: `ints.of_length(${this.expr(arg).code}, ${none(rep.of)})`,
				rep: want?.k === "arr" ? want : rep,
			};
		const cls = this.types.classes.get(this.symbol(e.expression)?.declarations?.[0]?.name?.text);
		if (cls) {
			const ctor = this.ctor_of(cls);
			return {
				code: `new_${snake(cls.name)}(${ctor ? this.args(ctor.parameters, e.arguments ?? []).join(", ") : ""})`,
				rep,
			};
		}
		this.problem(`new ${name}`, e);
		return { code: "0", rep };
	}

	// ---- calls ----

	args(params, given) {
		const out = [];
		for (let i = 0; i < given.length; i++) {
			const p = params[i] ?? params.at(-1);
			if (!p) break;
			const want = this.declared_rep(
				p,
				ts.isIdentifier(p.name) && this.checker.getSymbolAtLocation(p.name),
			);
			if (p.dotDotDotToken) {
				out.push(this.build_array(given.slice(i), want));
				return out;
			}
			if (ts.isSpreadElement(given[i])) {
				this.problem("spread argument", given[i]);
				break;
			}
			out.push(this.expr(given[i], want).code);
		}
		const rest = params[given.length];
		if (rest?.dotDotDotToken)
			out.push(`${arr(this.types.rep(this.checker.getTypeAtLocation(rest)))}.new()`);
		return out;
	}

	call(e, want) {
		const callee = this.strip(e.expression);
		if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
			const made = this.lift(callee, "now");
			return {
				code: `${made.name}(${[...this.capture_args(made), ...this.args(callee.parameters, e.arguments)].join(", ")})`,
				rep: this.return_rep(callee),
				own: true,
			};
		}
		if (ts.isPropertyAccessExpression(callee)) {
			const made = this.method(e, callee, want);
			if (made) return made;
		}
		if (ts.isIdentifier(callee)) {
			const s = this.symbol(callee);
			const rep = this.rep(e);
			const nested = this.nested?.get(s);
			if (nested && !this.lookup(s)) {
				const made = this.lift(nested, s.name);
				return {
					code: `${made.name}(${[...this.capture_args(made), ...this.args(nested.parameters, e.arguments)].join(", ")})`,
					rep: this.ret_of(nested, rep),
					own: true,
				};
			}
			const l = this.lookup(s);
			if (l) {
				const ps = l.rep.params ?? [];
				if (l.rep.k === "held") {
					const f = this.identifier(callee);
					return e.questionDotToken
						? this.call_if_held(f, e.arguments)
						: this.call_held(f, e.arguments);
				}
				return {
					code: `${l.name}(${e.arguments.map((a, i) => this.expr(a, ps[i]).code).join(", ")})`,
					rep: l.rep.ret ?? rep,
					own: true,
				};
			}
			const g = this.names.get(s);
			if (g) {
				let d = s.valueDeclaration;
				if (ts.isVariableDeclaration(d)) d = this.strip(d.initializer);
				if (d.parameters) {
					const body = s.declarations.find((x) => x.body) ?? d;
					return {
						code: `${g}(${this.args(body.parameters, e.arguments).join(", ")})`,
						rep: this.ret_of(body, rep),
						own: true,
					};
				}
			}
			const special = this.global_call(callee.text, e, want);
			if (special) return special;
		}
		if (ts.isElementAccessExpression(callee)) {
			const f = this.expr(callee);
			if (f.rep.k === "held") {
				if (!e.questionDotToken && !callee.questionDotToken) return this.call_held(f, e.arguments);
				const held = this.unique("held");
				this.fn.pre ??= [];
				this.fn.pre.push(`const ${held} = ${f.code}`);
				return this.call_if_held({ code: held, rep: f.rep }, e.arguments);
			}
		}
		this.problem(`call ${callee.getText().slice(0, 50).replace(/\s+/g, " ")}`, e);
		return { code: "0", rep: this.rep(e) };
	}
	/** `f?.()`, for a plain name. */
	call_if_held(f, args) {
		const made = this.call_held(f, args);
		if (made.rep.k === "none")
			return { code: `if ${f.code} != 0 {\n${made.code}\n}`, rep: made.rep, statement: true };
		return { ...made, code: `(if ${f.code} != 0 -> ${made.code} else -> ${none(made.rep)})` };
	}
	call_held(f, args) {
		const given = f.rep.params.map((p, i) => (args[i] ? this.expr(args[i], p).code : none(p)));
		return {
			code: `${this.signature(f.rep).name}(${[f.code, ...given].join(", ")})`,
			rep: f.rep.ret,
			own: true,
		};
	}
	ret_of(node, rep) {
		const r = this.return_rep(node);
		return r.k === "none"
			? r
			: same_kind(r, rep)
				? { ...r, ...rep, opt: r.opt && rep.opt !== false ? r.opt : rep.opt }
				: r;
	}

	global_call(name, e, want) {
		const num = { k: "num" };
		const str = { k: "str" };
		const a = () => this.expr(e.arguments[0]);
		if (name === "String") {
			const x = a();
			return is_str(x.rep) ? x : { code: `"\\{${this.show(x, e)}}"`, rep: str, own: true };
		}
		if (name === "Number") {
			// `Number(text ?? 0)`: an empty text is 0 too.
			const given = this.strip(e.arguments[0]);
			if (
				ts.isBinaryExpression(given) &&
				given.operatorToken.kind === SK.QuestionQuestionToken &&
				given.right.getText() === "0"
			) {
				const x = this.expr(given.left);
				if (is_str(x.rep))
					return {
						code: `(if ${x.code} != NO_STR -> text_to_number(${x.code}) else -> 0)`,
						rep: num,
					};
			}
			const x = a();
			if (is_str(x.rep))
				return {
					code: `${this.fractional() ? "text_to_decimal" : "text_to_number"}(${x.code})`,
					rep: num,
				};
			if (x.rep.k === "big") return { code: `big_to_number(${x.code})`, rep: num };
			if (x.rep.k === "bool") return { code: `(if ${x.code} -> 1 else -> 0)`, rep: num };
			if (x.rep.k === "mix") return { code: `mixed.to_number(${x.code})`, rep: num };
			return x;
		}
		if (name === "parseInt")
			return {
				code: `digits_value(${this.expr(e.arguments[0], { k: "str" }).code}, ${e.arguments[1] ? this.expr(e.arguments[1]).code : 0})`,
				rep: num,
			};
		if (name === "parseFloat") return { code: `text_to_decimal(${a().code})`, rep: num };
		if (name === "BigInt") {
			const x = a();
			return {
				code: is_str(x.rep)
					? `big(${x.code})`
					: x.rep.k === "big"
						? x.code
						: `big_of(${this.coerce(x, { k: "num" }).code})`,
				rep: { k: "big" },
			};
		}
		if (name === "Boolean") return { code: this.cond(e.arguments[0]), rep: { k: "bool" } };
		if (name === "isFinite") return { code: `is_finite_number(${a().code})`, rep: { k: "bool" } };
		if (name === "Array")
			return { code: `ints.of_length(${a().code}, 0)`, rep: { k: "arr", of: num } };
		if (name === "isNaN") return { code: `${a().code} == NOT_A_NUMBER`, rep: { k: "bool" } };
	}

	method(e, callee, want) {
		const name = callee.name.text;
		const target = this.strip(callee.expression);
		const num = { k: "num" };
		const str = { k: "str" };
		const bool = { k: "bool" };
		const nothing = { k: "none" };
		const args = e.arguments;
		if (/^fs\.l?statSync\(/.test(target.getText()) && name === "isDirectory")
			return { code: `fs_is_folder(${this.expr(target.arguments[0]).code})`, rep: bool };
		if (target.getText() === "path.posix") {
			const made = this.static_call("path", name, e, want);
			if (made) return made;
		}
		const by_hand = {
			"ReferencedNames.has": ["names_reference", bool],
			"ScanCache.get": ["scan_file", undefined],
			"ScanCache.save": ["scan_cache_save", nothing],
		}[`${this.checker.getTypeAtLocation(target).getNonNullableType().symbol?.name}.${name}`];
		if (by_hand)
			return {
				code: `${by_hand[0]}(${[...(name === "get" ? [] : [this.expr(target).code]), ...args.map((x) => this.expr(x).code)].join(", ")})`,
				rep: by_hand[1] ?? this.rep(e),
				own: true,
			};
		if (ts.isIdentifier(target) && !this.lookup(this.symbol(target))) {
			const made = this.static_call(target.text, name, e, want);
			if (made) return made;
		}
		let t = this.expr(callee.expression);
		if (
			t.rep.k === "mix" &&
			/^(indexOf|includes)$/.test(name) &&
			["arr", "tuple"].includes(this.rep(target).k)
		) {
			const at = `mixed.index_of(${t.code}, ${this.to_mixed(this.expr(args[0]))})`;
			return name === "includes" ? { code: `${at} >= 0`, rep: bool } : { code: at, rep: num };
		}
		if (t.rep.k === "mix" && !/^(toString)$/.test(name)) {
			const as_list = /^(some|every|map|filter|find|forEach|push|flatMap|join|entries)$/.test(name);
			const known = t.rep.of?.find((x) => (as_list ? x.k === "arr" : x.k === "str"));
			if (as_list)
				t = known
					? this.coerce(t, known)
					: { code: `mixed.items(${t.code})`, rep: { k: "arr", of: { k: "mix", any: true } } };
			else t = this.coerce(t, { k: "str" });
		}
		const r = t.rep;
		const a = (i, w) => (args[i] ? this.expr(args[i], w) : undefined);
		const missing = !!callee.questionDotToken || !!r.opt;
		if (is_str(r)) {
			const s = this.paren(t);
			const w = (i) => a(i, str).code;
			switch (name) {
				case "startsWith":
				case "endsWith":
				case "includes": {
					// "undefined" is stored as text, which mustn't match.
					const there = missing ? `${this.present(t)} && ` : "";
					const test =
						name === "includes"
							? `${s}.contains(${w(0)})`
							: name === "endsWith"
								? `${s}.ends_with(${w(0)})`
								: args[1]
									? `starts_with_at(${t.code}, ${w(0)}, ${a(1).code})`
									: `${s}.starts_with(${w(0)})`;
					return { code: there ? `(${there}${test})` : test, rep: bool };
				}
				case "indexOf":
					return {
						code: args[1] ? `${s}.index_of_from(${w(0)}, ${a(1).code})` : `${s}.index_of(${w(0)})`,
						rep: num,
					};
				case "lastIndexOf":
					return {
						code: args[1]
							? `${s}.last_index_of_from(${w(0)}, ${a(1).code})`
							: `${s}.last_index_of(${w(0)})`,
						rep: num,
					};
				case "slice":
					return {
						code: `text_slice(${t.code}, ${args.length ? args.map((x) => this.expr(x, num).code).join(", ") : 0})`,
						rep: { k: "str", opt: missing },
						own: true,
					};
				case "substring":
					return {
						code: `text_substring(${t.code}, ${args.map((x) => this.expr(x, num).code).join(", ")})`,
						rep: str,
						own: true,
					};
				case "trim":
				case "trimEnd":
				case "trimStart":
					return {
						code: `text_${snake(name)}(${t.code})`,
						rep: { k: "str", opt: missing },
						own: true,
					};
				case "toLocaleLowerCase":
				case "toLowerCase":
					return { code: `${s}.to_lowercase()`, rep: str, own: true };
				case "toUpperCase":
					return { code: `${s}.to_uppercase()`, rep: str, own: true };
				case "charCodeAt":
				case "codePointAt":
					return { code: `code_at(${t.code}, ${a(0, num).code})`, rep: { k: "num", opt: true } };
				case "charAt":
				case "at":
					return {
						code: `text_${name === "at" ? "at_end" : "at"}(${t.code}, ${a(0, num).code})`,
						rep: { k: "str", opt: name === "at" },
						own: true,
					};
				case "repeat":
					return { code: `${s}.repeat(${a(0, num).code})`, rep: str, own: true };
				case "padStart":
				case "padEnd":
					return {
						code: `text_${snake(name)}(${t.code}, ${args.map((x) => this.expr(x).code).join(", ")})`,
						rep: str,
						own: true,
					};
				case "split": {
					const by = a(0);
					return {
						code:
							by.rep.k === "regex"
								? `regexes.split(${by.code}, ${t.code})`
								: `text_split(${t.code}, ${by.code})`,
						rep: { k: "arr", of: str },
					};
				}
				case "concat":
					return { code: `${s} + ${w(0)}`, rep: str, own: true };
				case "localeCompare":
					return { code: `text_compare(${t.code}, ${w(0)})`, rep: num };
				case "replace":
				case "replaceAll": {
					const by = a(0);
					const cb = this.strip(args[1]);
					if (ts.isArrowFunction(cb)) return this.replace_with(t, by, cb, e);
					const to = a(1, str);
					if (by.rep.k === "regex")
						return {
							code: `regexes.replace(${by.code}, ${t.code}, ${to.code})`,
							rep: str,
							own: true,
						};
					return {
						code: `text_replace${name === "replaceAll" ? "_all" : ""}(${t.code}, ${by.code}, ${to.code})`,
						rep: str,
						own: true,
					};
				}
				case "match": {
					const by = a(0);
					return {
						code: `regexes.match(${by.code}, ${t.code})`,
						rep: { k: "arr", of: { k: "str", opt: true }, match: true, opt: true },
					};
				}
				case "matchAll": {
					const by = a(0);
					return {
						code: `regexes.match_all(${by.code}, ${t.code})`,
						rep: { k: "arr", of: { k: "arr", of: { k: "str", opt: true }, match: true } },
					};
				}
				case "search":
					return { code: `regexes.search(${a(0).code}, ${t.code})`, rep: num };
				case "toString":
					return t;
			}
		}
		if (r.k === "regex") {
			if (name === "test") return { code: `regexes.test(${t.code}, ${a(0, str).code})`, rep: bool };
			if (name === "exec")
				return {
					code: `regexes.exec(${t.code}, ${a(0, str).code})`,
					rep: { k: "arr", of: { k: "str", opt: true }, match: true, opt: true },
				};
		}
		if (
			(r.k === "num" || r.k === "big" || r.k === "mix" || r.k === "bool") &&
			name === "toString"
		) {
			if (args[0])
				return {
					code:
						r.k === "big"
							? `big_radix(${t.code}, ${a(0).code})`
							: `number_radix(${t.code}, ${a(0).code})`,
					rep: str,
					own: true,
				};
			return { code: `"\\{${this.show(t, e)}}"`, rep: str, own: true };
		}
		if (r.k === "map" || r.k === "set") return this.dict_method(name, t, args, e);
		if (r.k === "arr") {
			// `list?.map(…)` of no list is no list.
			if (
				!ts.isOptionalChain(e) ||
				!/^(map|filter|flatMap|slice|concat|toSorted|every|join|flat)$/.test(name)
			)
				return this.array_method(name, t, args, e, want);
			let there = this.present(t);
			if (!this.repeatable(t.code)) {
				const kept = this.temp(r);
				there = this.present({ code: `keep(ref ${kept}, ${t.code})`, rep: r });
				t = { ...t, code: kept };
			}
			const made = this.array_method(name, t, args, e, want);
			if (made.rep.k === "bool") return { code: `(${there} && ${made.code})`, rep: bool };
			return {
				...made,
				code: `(if ${there} -> ${made.code} else -> ${none(made.rep)})`,
				rep: { ...made.rep, opt: true },
			};
		}
		if (r.k === "tuple") {
			const as = this.tuple_array(r, e);
			return this.array_method(
				name,
				{ code: `${this.tuple_lister(r)}(${t.code})`, rep: as },
				args,
				e,
				want,
			);
		}
		// A method of one of our own classes, or a function held in a field.
		const s = this.checker.getSymbolAtLocation(callee.name);
		const d = s?.valueDeclaration;
		if (d && ts.isMethodDeclaration(d) && ts.isClassDeclaration(d.parent)) {
			const made = {
				code: `${snake(d.parent.name.text)}_${name}(${[t.code, ...this.args(d.parameters, args)].join(", ")})`,
				rep: this.ret_of(d, this.rep(e)),
				own: true,
			};
			if (!callee.questionDotToken) return made;
			if (made.rep.k === "none")
				return { ...made, code: `if ${t.code} != 0 {\n${made.code}\n}`, statement: true };
			return { ...made, code: `(if ${t.code} != 0 -> ${made.code} else -> ${none(made.rep)})` };
		}
		if (r.k === "obj" || r.k === "node") {
			const f = this.read_field(
				t,
				name,
				this.types.rep(this.checker.getNonNullableType(this.type(callee))),
				callee,
			);
			if (f.rep.k === "held")
				return e.questionDotToken || callee.questionDotToken
					? this.call_if_held(f, args)
					: this.call_held(f, args);
		}
		return undefined;
	}

	static_call(on, name, e, want) {
		const args = e.arguments;
		const num = { k: "num" };
		const a = (i, w) => this.expr(args[i], w);
		if (on === "Math") {
			if (/^(floor|ceil|trunc|round)$/.test(name)) {
				const x = this.strip(args[0]);
				if (ts.isBinaryExpression(x) && x.operatorToken.kind === SK.SlashToken) {
					return {
						code: `${name === "trunc" && this.fractional() ? "number_quotient" : `${name}_div`}(${this.number(x.left).code}, ${this.number(x.right).code})`,
						rep: num,
					};
				}
				if (name === "floor" || name === "trunc") return this.number(args[0]);
				this.problem(`Math.${name}`, e);
				return this.number(args[0]);
			}
			if (name === "abs")
				return {
					code: `${this.fractional() ? "number_size" : "number_abs"}(${this.number(args[0]).code})`,
					rep: num,
				};
			if (
				(name === "max" || name === "min") &&
				this.fractional() &&
				!args.some(ts.isSpreadElement)
			) {
				const [x, y] = args.map((x) => this.number(x).code);
				return { code: `number_${name === "max" ? "larger" : "smaller"}(${x}, ${y})`, rep: num };
			}
			if (name === "max" || name === "min") {
				if (args.some(ts.isSpreadElement)) {
					let code;
					for (const x of args) {
						const one = ts.isSpreadElement(x)
							? `ints_${name}(${this.as_array(x.expression)})`
							: this.number(x).code;
						code = code ? `number_${name}(${code}, ${one})` : one;
					}
					return { code, rep: num };
				}
				return {
					code: args
						.slice(1)
						.reduce(
							(c, x) => `number_${name}(${c}, ${this.number(x).code})`,
							this.number(args[0]).code,
						),
					rep: num,
				};
			}
			if (name === "sign") return { code: `number_sign(${this.number(args[0]).code})`, rep: num };
			if (name === "pow") return { code: `bit_power(${a(0).code}, ${a(1).code})`, rep: num };
			if (name === "log2") return { code: `number_log2(${a(0).code})`, rep: num };
		}
		if (on === "Number" || on === "Array" || on === "BigInt" || on === "String") {
			if (name === "isArray") {
				const x = a(0);
				if (x.rep.k === "arr") return { code: this.present(x), rep: { k: "bool" } };
				if (x.rep.k === "mix") return { code: `mixed.is_array(${x.code})`, rep: { k: "bool" } };
				this.problem("Array.isArray", e);
				return { code: "false", rep: { k: "bool" } };
			}
			if (name === "isNaN")
				return { code: `${this.paren(a(0))} == NOT_A_NUMBER`, rep: { k: "bool" } };
			if (name === "isSafeInteger")
				return { code: `is_safe_number(${a(0).code})`, rep: { k: "bool" } };
			if (name === "isInteger" && this.fractional())
				return { code: `is_whole_number(${a(0).code})`, rep: { k: "bool" } };
			if (/^isInteger$|^isFinite$/.test(name))
				return { code: `is_finite_number(${a(0).code})`, rep: { k: "bool" } };
			if (name === "parseInt") return this.global_call("parseInt", e);
			if (name === "from") {
				const x = this.strip(args[0]);
				const rep = this.rep(e);
				if (ts.isObjectLiteralExpression(x)) {
					const given = x.properties[0];
					const n = (
						ts.isShorthandPropertyAssignment(given)
							? this.identifier(given.name)
							: this.expr(given.initializer)
					).code;
					if (args[1])
						return this.callback(
							"map",
							{ code: `ints.of_length(${n}, 0)`, rep: { k: "arr", of: num } },
							[args[1]],
							e,
							want,
						);
					return { code: `ints.of_length(${n}, 0)`, rep };
				}
				const from = { code: this.as_array(x), rep: this.iterated(x) };
				if (args[1]) return this.callback("map", from, [args[1]], e, want);
				return { code: from.code, rep: from.rep };
			}
			if (name === "asIntN")
				return { code: `big_signed(${a(0).code}, ${a(1).code})`, rep: { k: "big" } };
			if (name === "asUintN")
				return { code: `big_unsigned(${a(0).code}, ${a(1).code})`, rep: { k: "big" } };
			if (name === "fromCharCode")
				return { code: `text_of_code(${a(0).code})`, rep: { k: "str" }, own: true };
		}
		if (on === "Object") {
			if (name === "hasOwn") {
				const x = a(0);
				return { code: `object_has(${this.to_mixed(x)}, ${a(1).code})`, rep: { k: "bool" } };
			}
			if (name === "defineProperty") {
				const x = a(0);
				const value = args[2].properties.find((p) => p.name.text === "value");
				const v = (rep) =>
					ts.isShorthandPropertyAssignment(value)
						? this.coerce(this.identifier(value.name, rep), rep)
						: this.expr(value.initializer, rep);
				const key = this.strip(args[1]);
				if (ts.isStringLiteralLike(key)) {
					const f = this.field("Node", key.text, v().rep);
					return {
						code: `${pool_of(this, "Node", key.text)}.edit(${x.code}).${f.name} = ${v(f.rep).code}`,
						rep: { k: "none" },
					};
				}
				return {
					code: `object_set(${this.to_mixed(x)}, ${this.expr(key).code}, ${v({ k: "mix", any: true }).code})`,
					rep: { k: "none" },
				};
			}
			// `Object.assign(Object.create(Object.getPrototypeOf(x)), x)` is a copy.
			if (
				name === "assign" &&
				args[0].getText().startsWith("Object.create(Object.getPrototypeOf(")
			) {
				const x = a(1);
				const rec = this.record_of(x.rep);
				(this.copied ??= new Set()).add(rec);
				if (rec === "Unknown" || !rec) this.problem("copy of an untyped object", e);
				let made = { code: `copy_${snake(rec)}(${x.code})`, rep: x.rep };
				for (const more of args.slice(2)) made = this.assign_object(made, more, e);
				return made;
			}
			if (name === "setPrototypeOf") {
				// The `Object.assign` before it already changed the node's class.
				return { code: "", rep: { k: "none" } };
			}
			const x = a(0);
			if (x.rep.k !== "map" && /^(keys|values|entries)$/.test(name)) {
				const v = x.rep.k === "mix" ? x.code : this.to_mixed(x);
				if (name === "entries") {
					const of = { k: "tuple", of: [{ k: "str" }, { k: "mix", any: true }] };
					this.used_ctor.add(this.tuple_record(of));
					return { code: `object_entries(${v})`, rep: { k: "arr", of } };
				}
				return {
					code: `object_${name}(${v})`,
					rep: { k: "arr", of: name === "keys" ? { k: "str" } : { k: "mix", any: true } },
				};
			}
			if (x.rep.k === "map") {
				const r = x.rep;
				if (name === "keys")
					return { code: `dict_keys(${x.code})`, rep: { k: "arr", of: { k: "str" } } };
				if (name === "values")
					return {
						code: `${is_str(r.of) ? "dict_strs" : "dict_values"}(${x.code})`,
						rep: { k: "arr", of: r.of },
					};
				if (name === "entries")
					return {
						code: this.entries(r, x.code),
						rep: { k: "arr", of: { k: "tuple", of: [r.key, r.of] } },
					};
			}
			if (name === "freeze") return x;
			if (name === "assign") {
				let made = x;
				for (const more of args.slice(1)) made = this.assign_object(made, more, e);
				return made;
			}
			this.problem(`Object.${name}`, e);
			return { code: "0", rep: this.rep(e) };
		}
		if (on === "path" || on === "fs") {
			const f = `${on}_${snake(name).replace(/_sync$/, "")}`;
			const text = (x) => {
				const v = this.expr(x);
				return v.rep.k === "mix"
					? this.coerce(v, { k: "str" }).code
					: v.rep.k === "none"
						? none(num)
						: v.code;
			};
			const returns = {
				exists: { k: "bool" },
				is_absolute: { k: "bool" },
				read_file: { k: "str" },
				readdir: { k: "arr", of: { k: "str" } },
			}[f.slice(on.length + 1)];
			if (/^(join|resolve)$/.test(name))
				return {
					code: `${f}(${this.build_array(args, { k: "arr", of: { k: "str" } })})`,
					rep: { k: "str" },
					own: true,
				};
			if (
				/^(dirname|basename|extname|relative|isAbsolute|normalize|existsSync|readFileSync|writeFileSync|appendFileSync|mkdirSync|readdirSync|renameSync|unlinkSync|rmSync)$/.test(
					name,
				)
			) {
				const count =
					{ basename: 2, relative: 2, writeFileSync: 2, appendFileSync: 2, renameSync: 2 }[name] ??
					1;
				const quiet = /^(write|append|mkdir|rename|unlink|rm)/.test(name);
				return {
					code: `${f}(${args.slice(0, count).map(text).join(", ")})`,
					rep: returns ?? (quiet ? { k: "none" } : { k: "str" }),
					own: true,
				};
			}
		}
		if (name === "isDirectory" && ts.isCallExpression(e.expression.expression))
			return {
				code: `fs_is_folder(${this.expr(e.expression.expression.arguments[0]).code})`,
				rep: { k: "bool" },
			};
		// (A Nomen string's length is in bytes already.)
		if (on === "Buffer" && name === "byteLength")
			return { code: `(${a(0).code}).length`, rep: num };
		if (on === "JSON" && name === "stringify") {
			const x = a(0);
			return { code: `json_text(${this.to_mixed(x)})`, rep: { k: "str" }, own: true };
		}
		if (on === "JSON" && name === "parse")
			return { code: `json_parse(${a(0).code})`, rep: { k: "mix", any: true } };
		if (on === "console")
			return {
				code: `${name === "log" ? "print_line" : "log_line"}(${args.length ? this.as_text(args[0]).code : '""'})`,
				rep: { k: "none" },
			};
		if (on === "process" && name === "cwd")
			return { code: "working_folder()", rep: { k: "str" }, own: true };
		if (on === "process" && name === "exit")
			return { code: `process_exit(${a(0).code})`, rep: { k: "none" } };
		if (
			on === "process" ||
			on === "JSON" ||
			on === "performance" ||
			on === "Date" ||
			on === "fs" ||
			on === "path"
		) {
			this.problem(`${on}.${name}`, e);
			return {
				code: `${on}_${name}(${args.map((x) => this.expr(x).code).join(", ")})`,
				rep: this.rep(e),
				own: true,
			};
		}
	}
	/** One source of an `Object.assign`. */
	assign_object(x, node, e) {
		const y = this.strip(node);
		const rec = this.record_of(x.rep);
		if (!ts.isObjectLiteralExpression(y)) {
			const z = this.expr(y);
			// A few fields of the same record (`Pick<…>`): those that are missing count too.
			const all = this.type(y).getProperties().length;
			const part = all <= 16 && all < (this.records.get(rec)?.size ?? 0) / 2 && rec !== "Node";
			if (part || this.record_of(z.rep) !== rec) {
				// Another record: field by field, whatever each holds.
				const held = this.unique("from");
				this.flush(`const ${held} = ${z.code}`);
				const code = [];
				for (const p of this.type(y).getProperties()) {
					const from = this.read_field({ code: held, rep: z.rep }, p.name, this.field_rep(p), e);
					const f = this.field(rec, p.name, from.rep);
					if (f.missing) this.problem(`no field ${rec}.${p.name}`, e);
					code.push([f.name, this.coerce(from, f.rep).code, f.rep]);
				}
				return {
					code: `${this.with_shape(rec, code)}(${x.code}, ${code.map((c) => c[1]).join(", ")})`,
					rep: x.rep,
				};
			}
			(this.assigned_all ??= new Set()).add(rec);
			return { code: `assign_${snake(rec)}(${x.code}, ${z.code})`, rep: x.rep };
		}
		const code = [];
		for (const p of y.properties) {
			if (ts.isSpreadAssignment(p) || !p.name || ts.isComputedPropertyName(p.name)) {
				this.problem("Object.assign", e);
				continue;
			}
			const own = this.types.rep(
				this.checker.getTypeOfSymbol(this.checker.getSymbolAtLocation(p.name)),
			);
			const f = this.field(rec, p.name.text, own);
			const v = ts.isShorthandPropertyAssignment(p)
				? this.identifier(p.name, f.rep)
				: this.expr(p.initializer, f.rep);
			code.push([f.name, v.code, f.rep]);
		}
		if (!code.length) return x;
		return {
			code: `${this.with_shape(rec, code)}(${x.code}, ${code.map((c) => c[1]).join(", ")})`,
			rep: x.rep,
		};
	}
	with_shape(rec, args) {
		this.with_fields ??= new Map();
		const shape = args.map((a) => a[0]);
		const key = `${rec} ${shape.join(",")}`;
		if (!this.with_fields.has(key))
			this.with_fields.set(key, {
				rec,
				fields: args.map((a) => [a[0], a[2]]),
				name: this.shape_name(rec, shape, "with"),
			});
		return this.with_fields.get(key).name;
	}

	/** The element rep of anything iterable. */
	iterated(node) {
		const r = this.rep(this.strip(node));
		if (r.k === "arr") return { k: "arr", of: r.of };
		if (r.k === "set") return { k: "arr", of: r.key };
		if (r.k === "map") return { k: "arr", of: { k: "tuple", of: [r.key, r.of] } };
		return { k: "arr", of: { k: "str" } };
	}

	dict_method(name, t, args, e) {
		const r = t.rep;
		const id = is_str(r.key) ? "" : "_id";
		const key = () => {
			const x = this.expr(args[0], r.key);
			return r.key.k === "bool" ? this.stored(x, r.key) : x.code;
		};
		switch (name) {
			case "has":
				return { code: `dicts.has${id}(${t.code}, ${key()})`, rep: { k: "bool" } };
			case "get":
				return { code: this.dict_get(r, t.code, key()), rep: wide({ ...r.of, opt: true }) };
			case "add":
				return { code: `dicts.add${id}(${t.code}, ${key()})`, rep: r };
			case "set": {
				const k = key();
				return {
					code: `dicts.set${id}${is_str(r.of) ? "_str" : ""}(${t.code}, ${k}, ${this.stored(this.expr(args[1], r.of), r.of)})`,
					rep: r,
				};
			}
			case "delete":
				return { code: `dicts.delete${id}(${t.code}, ${key()})`, rep: { k: "bool" } };
			case "clear":
				return { code: `dicts.clear(${t.code})`, rep: { k: "none" } };
			case "keys":
			case "values":
			case "entries":
				return {
					code: this.as_array(e),
					rep: {
						k: "arr",
						of:
							name === "entries"
								? { k: "tuple", of: [r.key, r.of] }
								: name === "keys" || r.k === "set"
									? r.key
									: r.of,
					},
				};
		}
		this.problem(`${r.k}.${name}`, e);
		return { code: "0", rep: this.rep(e) };
	}

	array_method(name, t, args, e, want) {
		const r = t.rep;
		const of = r.of;
		const p = arr(r);
		const n = of.k === "num" ? "_number" : "";
		const num = { k: "num" };
		const bool = { k: "bool" };
		const a = (i, w) => this.expr(args[i], w).code;
		const item = (i) => this.stored(this.expr(args[i], of), of);
		const from_bool = (code) => (of.k === "bool" ? `(${code} == 1)` : code);
		switch (name) {
			case "push":
			case "unshift": {
				if (args.length === 1 && !ts.isSpreadElement(args[0])) {
					// `list.push(x) > n` reads the new length.
					if (
						name === "push" &&
						ts.isBinaryExpression(e.parent) &&
						/^[<>]/.test(e.parent.operatorToken.getText())
					) {
						const added = item(0);
						(this.fn.pre ??= []).push(`${p}.push(${t.code}, ${added})`);
						return { code: `${p}.length(${t.code})`, rep: num };
					}
					return {
						code:
							name === "push"
								? `${p}.push(${t.code}, ${item(0)})`
								: `${p}.insert(${t.code}, 0, ${item(0)})`,
						rep: { k: "none" },
					};
				}
				const all =
					args.length === 1 ? this.as_array(args[0].expression, r) : this.build_array(args, r);
				return {
					code:
						name === "push"
							? `${p}.extend(${t.code}, ${all})`
							: `${p}.insert_all(${t.code}, 0, ${all})`,
					rep: name === "push" ? r : { k: "none" },
				};
			}
			case "pop":
				return { code: from_bool(`${p}.pop${n}(${t.code})`), rep: { ...of, opt: true }, own: true };
			case "shift":
				return {
					code: from_bool(`${p}.shift${n}(${t.code})`),
					rep: { ...of, opt: true },
					own: true,
				};
			case "at": {
				const i = this.strip(args[0]);
				if (/^-1$/.test(i.getText()))
					return {
						code: from_bool(is_str(of) ? `strs.last(${t.code})` : `ints.last${n}(${t.code})`),
						rep: { ...of, opt: true },
					};
				if (!/^\d+$/.test(i.getText())) {
					const x = this.expr(i).code;
					const len = `${p}.length(${t.code})`;
					return this.element(t, `from_end(${x}, ${len})`, { ...of, opt: true });
				}
				return { ...this.element(t, a(0), of), rep: { ...of, opt: true } };
			}
			case "slice":
				return {
					code: args.length
						? `${p}.slice(${t.code}, ${args.map((x) => this.expr(x, num).code).join(", ")})`
						: `${p}.duplicate(${t.code})`,
					rep: { k: "arr", of, opt: r.opt },
				};
			case "concat":
				if (args.length === 1 && ts.isSpreadElement(args[0]))
					return {
						code: `${p}.extend(${p}.duplicate(${t.code}), ${is_str(of) ? "flatten_strs" : "flatten"}(${this.as_array(args[0].expression)}))`,
						rep: { k: "arr", of },
					};
				return {
					code: args.reduce(
						(c, x) =>
							this.rep(x).k === "arr"
								? `${p}.concat(${c}, ${this.expr(x, r).code})`
								: `${p}.with(${p}.duplicate(${c}), ${this.stored(this.expr(x, of), of)})`,
						t.code,
					),
					rep: { k: "arr", of },
				};
			case "set":
				return { code: `${p}.replace_with(${t.code}, ${a(0)})`, rep: { k: "none" } };
			case "splice": {
				const values =
					args.length > 2
						? args.length === 3 && ts.isSpreadElement(args[2])
							? this.as_array(args[2].expression, r)
							: this.build_array(args.slice(2), r)
						: "0";
				const count = args[1] ? a(1, num) : `${p}.length(${t.code})`;
				if (ts.isExpressionStatement(e.parent) && values === "0")
					return { code: `${p}.remove(${t.code}, ${a(0, num)}, ${count})`, rep: { k: "none" } };
				return {
					code: `${p}.splice(${t.code}, ${a(0, num)}, ${count}, ${values})`,
					rep: { k: "arr", of },
				};
			}
			case "indexOf":
				return {
					code: `${p}.index_of(${t.code}, ${item(0)}${args[1] ? `, ${a(1, num)}` : ""})`,
					rep: num,
				};
			case "lastIndexOf":
				return { code: `${p}.last_index_of(${t.code}, ${item(0)})`, rep: num };
			case "includes":
				return { code: `${p}.includes(${t.code}, ${item(0)})`, rep: bool };
			case "reverse":
				return { code: `${p}.reverse(${t.code})`, rep: r };
			case "toReversed":
				return { code: `${p}.reverse(${p}.duplicate(${t.code}))`, rep: r };
			case "fill":
				return { code: `${p}.fill(${t.code}, ${item(0)})`, rep: want?.k === "arr" ? want : r };
			case "join": {
				const by = args[0] ? a(0) : '","';
				if (of.k === "mix")
					return { code: `mixed_join(${t.code}, ${by})`, rep: { k: "str" }, own: true };
				if (!is_str(of) && of.k !== "num") this.problem(`join of ${of.k}`, e);
				return { code: `${p}.join(${t.code}, ${by})`, rep: { k: "str" }, own: true };
			}
			case "keys":
				return { code: `index_range(${p}.length(${t.code}))`, rep: { k: "arr", of: num } };
			case "values":
				return t;
			case "sort":
			case "toSorted":
				if (!args[0]) {
					const from = name === "sort" ? t.code : `${p}.duplicate(${t.code})`;
					if (!is_str(of)) this.problem("sort without a comparison", e);
					return { code: `strs.sort(${from})`, rep: r };
				}
				return this.callback(name, t, args, e, want);
			case "some":
			case "every":
			case "find":
			case "findLast":
			case "findIndex":
			case "findLastIndex":
			case "filter":
			case "map":
			case "flatMap":
			case "reduce":
			case "forEach":
				return this.callback(name, t, args, e, want);
			case "flat":
				return {
					code: is_str(of.of ?? of) ? `flatten_strs(${t.code})` : `flatten(${t.code})`,
					rep: of.k === "arr" ? of : r,
				};
			case "entries": {
				this.problem("array entries as a value", e);
				return t;
			}
		}
		this.problem(`array.${name}`, e);
		return { code: "0", rep: this.rep(e) };
	}

	/** A library call with a callback: a loop of its own, lifted out. */
	callback(kind, t, args, e, want) {
		const outer = this.fn;
		let cb = this.strip(args[0]);
		const inline = ts.isArrowFunction(cb) || ts.isFunctionExpression(cb);
		const r = t.rep;
		let name = `${outer.name ?? "init"}__${snake(kind)}`;
		for (let i = 2; this.taken.has(name); i++)
			name = `${outer.name ?? "init"}__${snake(kind)}_${i}`;
		this.taken.add(name);
		const bool = { k: "bool" };
		let out;
		if (/^(some|every)$/.test(kind)) out = bool;
		else if (kind.endsWith("Index")) out = { k: "num" };
		else if (kind.startsWith("find")) out = { ...r.of, opt: true };
		else if (/^(filter|sort|toSorted)$/.test(kind)) out = { k: "arr", of: this.rep(e).of ?? r.of };
		else if (kind === "forEach") out = { k: "none" };
		else if (kind === "reduce") out = this.rep(e);
		else out = { k: "arr", of: want?.k === "arr" && want.of ? want.of : this.rep(e).of };
		if (is_str(r.of) && kind === "filter") out.of = r.of;
		if (out.k === "arr" && !out.of) {
			out.of = { k: "mix", any: true };
		}

		// An element is one record, whatever the callback calls it.
		const takes = inline && cb.parameters[kind === "reduce" ? 1 : 0];
		if (takes) this.unify(r.of, this.types.rep(this.checker.getTypeAtLocation(takes)), e);
		if (/^(filter|sort|toSorted)$/.test(kind)) this.unify(r.of, this.rep(e).of, e);
		else if (/^find(Last)?$/.test(kind)) this.unify(r.of, this.rep(e), e);
		const caps = inline ? this.captured(cb) : [];
		const made = { name, caps };
		let init;
		if (kind === "reduce" && args[1]) init = this.expr(args[1], out);
		else if (kind === "reduce") init = this.element(t, "0", r.of);
		const skip = kind === "reduce" && !args[1] ? 1 : 0;
		// Naming a function instead of writing one: Boolean, or ours.
		let named;
		if (!inline) named = this.named_callback(cb, r.of, e);
		this.begin(e, outer);
		const f = this.fn;
		f.name = outer.name;
		f.self = outer.self;
		f.self_rep = outer.self_rep;
		f.used.add("list").add("i").add("item").add("made").add("start").add("f");
		const lead = this.capture_params(caps, outer);
		if (named?.caps) lead.push(...this.capture_params(named.caps, outer));
		if (outer.self) {
			lead.unshift(`int ${outer.self}`);
			f.used.add(outer.self);
			made.self = outer.self;
		}
		const fn_param = named?.value ? [`${nm_type(named.rep)} ${"f"}`] : [];
		const params = [
			"int list",
			...(kind === "reduce" ? [`${nm_type(out)} start`] : []),
			...lead,
			...fn_param,
		];
		const length = `${arr(r)}.length(list)`;
		const item = this.element({ code: "list", rep: r }, "i", r.of);
		let body;
		const pre = [];
		/** Lines that bind the callback's parameters, then its value's code. */
		const apply = (values, ret, use) => {
			const lines = f.lines;
			f.lines = [];
			if (!inline) {
				use(named.call(values.map((v) => v.code)));
			} else {
				if (ts.isBlock(cb.body)) {
					// A block body is a function of its own.
					const inner = this.lift(cb, `${snake(kind)}_each`);
					const given = cb.parameters.map((_, i) => (values[i] ? values[i].code : "0"));
					use({
						code: `${inner.name}(${[...this.capture_args(inner), ...given].join(", ")})`,
						rep: this.return_rep(cb),
						own: true,
					});
				} else {
					cb.parameters.forEach((p, i) => {
						if (values[i]) this.bind(p.name, values[i]);
						else this.problem(`callback parameter ${i} of ${kind}`, e);
					});
					use(kind === "forEach" ? this.expr_statement(cb.body) : this.expr(cb.body, ret));
				}
			}
			const text = f.lines;
			f.lines = lines;
			return text.join("\n");
		};
		const index = { code: "i", rep: { k: "num" } };
		const whole = { code: "list", rep: r };
		const loop = (text, back) => {
			f.lines.push(
				back
					? `var i = ${length} - 1\nwhile i >= 0; i -= 1 {\n${text}\n}`
					: `var i = ${skip}\nwhile i < ${length}; i += 1 {\n${text}\n}`,
			);
		};
		const test = (v) => {
			const c = this.truthy(v);
			this.flush();
			return c;
		};
		const wanted = inline && !ts.isBlock(cb.body) ? undefined : undefined;
		const p = out.k === "arr" ? arr(out) : "ints";
		switch (kind) {
			case "some":
				loop(
					apply([item, index, whole], wanted, (v) =>
						f.lines.push(`if ${test(v)} {\nreturn true\n}`),
					),
				);
				f.lines.push("return false");
				break;
			case "every":
				loop(
					apply([item, index, whole], wanted, (v) =>
						f.lines.push(`if !(${test(v)}) {\nreturn false\n}`),
					),
				);
				f.lines.push("return true");
				break;
			case "find":
			case "findLast":
				loop(
					apply([item, index, whole], wanted, (v) =>
						f.lines.push(`if ${test(v)} {\nreturn ${this.own(item)}\n}`),
					),
					kind === "findLast",
				);
				f.lines.push(`return ${this.none_value(out)}`);
				break;
			case "findIndex":
			case "findLastIndex":
				loop(
					apply([item, index, whole], wanted, (v) => f.lines.push(`if ${test(v)} {\nreturn i\n}`)),
					kind === "findLastIndex",
				);
				f.lines.push("return -1");
				break;
			case "filter": {
				f.lines.push(`const made = ${p}.new()`);
				let raw = is_str(r.of) ? "strs.at(list, i)" : "ints.at(list, i)";
				// `filter(is_ast_node)` on untyped values gives a list of nodes.
				if ((r.of.k === "mix") !== (out.of.k === "mix"))
					raw = this.stored(this.coerce({ code: raw, rep: r.of }, out.of), out.of);
				loop(
					apply([item, index, whole], wanted, (v) =>
						f.lines.push(`if ${test(v)} {\n${p}.push(made, ${raw})\n}`),
					),
				);
				f.lines.push("return made");
				break;
			}
			case "map":
			case "flatMap": {
				f.lines.push(`const made = ${p}.new()`);
				const each = kind === "map" ? out.of : undefined;
				// `find(x) ?? []` is one value or a list, and a handle doesn't say which.
				if (kind === "flatMap" && inline) {
					const type = this.checker.getSignatureFromDeclaration(cb).getReturnType();
					const parts = (type.isUnion() ? type.types : [type]).filter(
						(x) => !(x.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)),
					);
					const is_list = (x) => this.checker.isArrayType(x) || this.checker.isTupleType(x);
					if (parts.some(is_list) && !parts.every(is_list))
						this.problem("flatMap over one value or a list", e);
				}
				// A list (or nothing) for each item, not one more value.
				const lists =
					kind === "flatMap" &&
					inline &&
					["arr", "tuple", "mix"].includes(
						this.types.rep(this.checker.getSignatureFromDeclaration(cb).getReturnType()).k,
					);
				loop(
					apply([item, index, whole], each ?? (lists ? out : undefined), (v) => {
						const c = each ? this.coerce(v, each) : v;
						if (lists && v.rep.k !== "arr") this.problem("flatMap over what isn't a list", e);
						this.flush();
						if (kind === "map") f.lines.push(`${p}.push(made, ${this.stored(c, out.of)})`);
						else if (v.rep.k !== "arr") f.lines.push(`${p}.push(made, ${this.stored(v, out.of)})`);
						else f.lines.push(`const more = ${p}.extend(made, ${this.coerce(v, out).code})`);
					}),
				);
				f.lines.push("return made");
				break;
			}
			case "forEach":
				loop(apply([item, index, whole], undefined, (v) => this.flush(this.as_statement(v))));
				break;
			case "reduce":
				f.lines.push(`var so_far = ${this.own({ code: "start", rep: out })}`);
				loop(
					apply([{ code: "so_far", rep: out }, item, index], out, (v) => {
						this.flush();
						f.lines.push(`so_far = ${this.own(v)}`);
					}),
				);
				f.lines.push("return so_far");
				break;
			case "sort":
			case "toSorted": {
				// Insertion sort: stable, like JavaScript's.
				const at = (i) => this.element({ code: "made", rep: r }, i, r.of);
				f.lines.push(`const made = ${kind === "sort" ? "list" : `${p}.duplicate(list)`}`);
				const inner = apply([at("j"), { code: "value", rep: r.of }], undefined, (v) => {
					this.flush();
					f.lines.push(`if ${this.paren(v)} <= 0 {\nbreak\n}`);
				});
				f.lines.push(
					`var i = 1\nwhile i < ${p}.length(made); i += 1 {\nconst value = ${this.own(at("i"))}\nvar j = i - 1\nwhile j >= 0; j -= 1 {\n${inner}\nconst moved = ${this.own(at("j"))}\n${p}.set(made, j + 1, moved)\n}\n${p}.set(made, j + 1, value)\n}`,
				);
				f.lines.push("return made");
				break;
			}
		}
		name = this.finish(name, params, out, "", true);
		const given = [
			t.code,
			...(init ? [init.code] : []),
			...this.capture_args({ ...made, caps: [...caps, ...(named?.caps ?? [])] }),
		];
		if (made.self) {
			// capture_args puts the receiver first; the list goes before it.
		}
		if (named?.value) given.push(named.value);
		return { code: `${name}(${given.join(", ")})`, rep: out, own: true };
	}
	named_callback(cb, item, e) {
		if (ts.isIdentifier(cb)) {
			if (cb.text === "Boolean")
				return {
					call: ([x]) => ({ code: this.truthy({ code: x, rep: item }), rep: { k: "bool" } }),
				};
			if (cb.text === "String")
				return {
					call: ([x]) => ({
						code: `"\\{${this.show({ code: x, rep: item }, e)}}"`,
						rep: { k: "str" },
						own: true,
					}),
				};
			if (cb.text === "Number")
				return { call: ([x]) => ({ code: `text_to_number(${x})`, rep: { k: "num" } }) };
			const s = this.symbol(cb);
			const g = this.names.get(s);
			const count = (d) =>
				d.parameters.filter((p) => !p.initializer && !p.questionToken).length || 1;
			if (g) {
				let d = s.declarations.find((x) => x.body) ?? s.valueDeclaration;
				if (ts.isVariableDeclaration(d)) d = this.strip(d.initializer);
				if (d.parameters)
					return {
						call: (xs) => ({
							code: `${g}(${xs.slice(0, count(d)).join(", ")})`,
							rep: this.return_rep(d),
							own: true,
						}),
					};
			}
			const nested = this.nested?.get(s);
			if (nested) {
				const made = this.lift(nested, s.name);
				return {
					caps: made.caps,
					call: (xs) => ({
						code: `${made.name}(${[...this.capture_args(made), ...xs.slice(0, count(nested))].join(", ")})`,
						rep: this.return_rep(nested),
						own: true,
					}),
				};
			}
			const l = this.lookup(s);
			if (l?.rep.k === "held")
				return {
					value: l.name,
					rep: l.rep,
					call: (xs) => ({
						code: `${this.signature(l.rep).name}(${["f", ...l.rep.params.map((p, i) => xs[i] ?? none(p))].join(", ")})`,
						rep: l.rep.ret,
						own: true,
					}),
				};
			if (l?.rep.k === "fn")
				return {
					value: l.name,
					rep: l.rep,
					call: (xs) => ({
						code: `f(${xs.slice(0, l.rep.params.length).join(", ")})`,
						rep: l.rep.ret,
						own: true,
					}),
				};
		}
		this.problem(`callback ${cb.getText().slice(0, 40)}`, e);
		return { call: ([x]) => ({ code: x, rep: { k: "bool" } }) };
	}

	/** `s.replace(re, (m, a) => …)`: a loop over the matches. */
	replace_with(t, by, cb, e) {
		const outer = this.fn;
		if (by.rep.k !== "regex") this.problem("replace a string with a callback", e);
		let name = `${outer.name ?? "init"}__replace`;
		for (let i = 2; this.taken.has(name); i++) name = `${outer.name ?? "init"}__replace_${i}`;
		this.taken.add(name);
		const caps = this.captured(cb);
		this.begin(e, outer);
		const f = this.fn;
		f.name = outer.name;
		f.self = outer.self;
		f.self_rep = outer.self_rep;
		for (const n of ["text", "spans", "at", "made", "from", "found", "lent_found"]) f.used.add(n);
		const lead = this.capture_params(caps, outer);
		const made = { name, caps };
		if (outer.self) {
			lead.unshift(`int ${outer.self}`);
			f.used.add(outer.self);
			made.self = outer.self;
		}
		f.lines.push('var spans = List<int>()\nvar at = 0\nvar made = ""\nvar from = 0');
		const lines = f.lines;
		f.lines = [];
		f.lines.push(
			"const found = regexes.next_replaced(pattern, text, ref at, ref spans)\nif found == 0 {\nbreak\n}\nconst lent_found = LentStrs(id = found)",
		);
		const groups = cb.parameters.length;
		const values = cb.parameters.map((p, i) => {
			const r = this.types.rep(this.checker.getTypeAtLocation(p));
			return r.k === "num"
				? { code: "match_index(found)", rep: r }
				: { code: `strs.at(found, ${i})`, rep: { k: "str", opt: true } };
		});
		let value;
		if (ts.isBlock(cb.body)) {
			const inner = this.lift(cb, "replace_each");
			value = {
				code: `${inner.name}(${[...this.capture_args(inner), ...values.map((v, i) => this.coerce(v, this.declared_rep(cb.parameters[i])).code)].join(", ")})`,
				rep: this.return_rep(cb),
				own: true,
			};
		} else {
			cb.parameters.forEach((p, i) => this.bind(p.name, values[i]));
			value = this.expr(cb.body, { k: "str" });
		}
		this.flush();
		f.lines.push(
			`made += text_slice(text, from, match_index(found))\nmade += ${value.code}\nfrom = match_index(found) + strs.at(found, 0).length`,
		);
		const text = f.lines.join("\n");
		f.lines = lines;
		f.lines.push(`while true {\n${text}\n}\nmade += text_slice(text, from)\nreturn made`);
		this.finish(name, ["string text", "int pattern", ...lead], { k: "str" }, "");
		return {
			code: `${name}(${[t.code, by.code, ...this.capture_args(made)].join(", ")})`,
			rep: { k: "str" },
			own: true,
		};
	}
}

function same_kind(a, b) {
	return (
		nm_type(a) === nm_type(b) &&
		a.k !== "tri" &&
		(a.k === "num") === (b.k === "num") &&
		a.k !== "mix" &&
		b.k !== "mix"
	);
}
/** Whether no operator is outside the brackets and quotes of `s`. */
function atomic(s) {
	let depth = 0;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === '"') i = string_end(s, i);
		else if (c === "(" || c === "[") depth++;
		else if (c === ")" || c === "]") depth--;
		else if (depth === 0 && !/[\w.]/.test(c)) return false;
	}
	return !!s;
}
/** The closing quote of the string at `i`, past any interpolation. */
function string_end(s, i) {
	for (i++; i < s.length; i++) {
		if (s[i] === '"') return i;
		if (s[i] !== "\\") continue;
		i++;
		if (s[i] !== "{") continue;
		for (let depth = 1; depth > 0 && i < s.length;) {
			i++;
			if (s[i] === '"') i = string_end(s, i);
			else if (s[i] === "{") depth++;
			else if (s[i] === "}") depth--;
		}
	}
	return i;
}
function has_return(n) {
	if (ts.isReturnStatement(n)) return true;
	if (ts.isFunctionLike(n)) return false;
	return !!ts.forEachChild(n, (x) => has_return(x) || undefined);
}
function has_return_in_loop(n, inside = false) {
	if (ts.isReturnStatement(n)) return inside;
	if (ts.isFunctionLike(n)) return false;
	const deeper = inside || ts.isIterationStatement(n, false);
	return !!ts.forEachChild(n, (x) => has_return_in_loop(x, deeper) || undefined);
}

/** Indent emitted lines by their braces. */
/** A string can hold others, in what it interpolates. */
function without_strings(line) {
	let bare = "";
	for (let i = 0; i < line.length;) {
		if (line.startsWith("//", i)) break;
		if (line[i] === '"' || line[i] === "'") i = past(line, i);
		else bare += line[i++];
	}
	return bare;
}
export function indent(text) {
	let depth = 0;
	const out = [];
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (!line) {
			if (out.at(-1) !== "" && !out.at(-1)?.endsWith("{")) out.push("");
			continue;
		}
		if (line.startsWith("//")) {
			out.push("\t".repeat(Math.max(0, depth)) + line);
			continue;
		}
		const bare = without_strings(line);
		const open = (bare.match(/[{]/g) ?? []).length;
		const close = (bare.match(/[}]/g) ?? []).length;
		if (/^[}]/.test(bare)) depth--;
		out.push("\t".repeat(Math.max(0, depth)) + line);
		depth += open - close + (/^[}]/.test(bare) ? 1 : 0);
	}
	return out.join("\n");
}
/** Whether `s` has a closing bracket for each opening one, and none before it. */
function balanced(s) {
	let depth = 0;
	for (let i = 0; i < s.length; i++) {
		if (s[i] === '"') i = string_end(s, i);
		else if (s[i] === "(") depth++;
		else if (s[i] === ")" && --depth < 0) return false;
	}
	return depth === 0;
}
