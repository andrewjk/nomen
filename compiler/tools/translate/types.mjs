// The type side of the translator: which record, collection or scalar each
// TypeScript type becomes.
//
// Everything JavaScript shares by reference (objects, arrays, maps, sets)
// becomes an `int` handle into a pool, 0 being `undefined`. Object types that
// flow into each other share one record; the AST node classes, and the two
// status types, form a family: a base record and one record per class.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
export const root = path.resolve(import.meta.dirname, "../../..");
export const ts = require(
	path.join(root, "node_modules/.pnpm/typescript@6.0.3/node_modules/typescript"),
);
const TF = ts.TypeFlags;
const SK = ts.SyntaxKind;

export function load(entries) {
	const cfg = ts.parseJsonConfigFileContent(
		ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile).config,
		ts.sys,
		root,
	);
	const program = ts.createProgram(
		entries.map((e) => path.join(root, e)),
		{ ...cfg.options, noEmit: true },
	);
	const checker = program.getTypeChecker();
	const src = path.join(root, "src") + "/";
	const cli = path.join(root, "cli/src") + "/";
	const files = program
		.getSourceFiles()
		.filter(
			(s) => (s.fileName.startsWith(src) || s.fileName.startsWith(cli)) && !s.isDeclarationFile,
		);
	return { program, checker, files };
}

/** A source file's name within `src`; the command line's start with `cli/`. */
export const short_name = (s) => s.fileName.slice(root.length + 1).replace(/^(cli\/)?src\//, "$1");

const BUILTIN =
	/^Stats$|^(Readonly)?(Weak)?(Map|Set|MapIterator|SetIterator)$|^RegExp|^(Big)?(Ui|I)nt\d+(Clamped)?Array$|^Error$|^Promise|Iterator|Iterable|^(Readonly)?Array|^Function$|^NodeJS|^Buffer$/;

export class Types {
	constructor(loaded) {
		Object.assign(this, loaded);
		this.parent = new Map(); // union-find over record keys
		this.info = new Map(); // key -> { types: [], name }
		this.cache = new Map();
		this.problems = new Map();
		this.loose = new Set();
		this.info.set("{}", { types: [this.checker.getAnyType()], symbol: { name: "__empty" } });
		this.parent.set("{}", "{}");
		this.collect_generics();
		this.collect_classes();
		this.collect_flows();
		this.assign_records();
		this.loosen_views();
	}

	problem(kind, node) {
		const at = node
			? `${short_name(node.getSourceFile())}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`
			: "";
		if (!this.problems.has(kind)) this.problems.set(kind, []);
		this.problems.get(kind).push(at);
	}

	is_object(t) {
		if (!(t.flags & TF.Object) && !t.isIntersection()) return false;
		if (this.checker.isArrayType(t) || this.checker.isTupleType(t)) return false;
		if (t.getCallSignatures().length && !t.getProperties().length) return false;
		if (BUILTIN.test(t.symbol?.name ?? "")) return false;
		if (this.is_dictionary(t)) return false;
		return true;
	}

	is_dictionary(t) {
		// A table of constants (the error codes) is a map, not a record.
		if (t.symbol?.name === "__object" && t.getProperties().length > 120) return true;
		if (
			/^__(object|type)$/.test(t.symbol?.name) &&
			t.getProperties().some((p) => /^[\W\d]/.test(p.name))
		)
			return true;
		return (
			!t.isIntersection() &&
			!t.getProperties().length &&
			!!this.checker.getIndexTypeOfType(t, ts.IndexKind.String)
		);
	}

	/** What each type parameter of a function stands for, over all of its calls. */
	collect_generics() {
		const c = this.checker;
		this.generics = new Map();
		const match = (declared, given) => {
			if (declared.isUnion())
				declared = declared.types.find((x) => !(x.flags & (TF.Undefined | TF.Null))) ?? declared;
			given = c.getNonNullableType(given);
			if (declared.flags & TF.TypeParameter) {
				if (given === declared) return;
				if (!this.generics.has(declared.symbol)) this.generics.set(declared.symbol, new Set());
				this.generics.get(declared.symbol).add(given);
			} else if (
				declared.flags & TF.Object &&
				given.flags & TF.Object &&
				declared.symbol === given.symbol &&
				declared.target
			) {
				const to = c.getTypeArguments(given);
				c.getTypeArguments(declared).forEach((x, i) => to[i] && match(x, to[i]));
			}
		};
		const visit = (n) => {
			ts.forEachChild(n, visit);
			if (!ts.isCallExpression(n)) return;
			const sig = c.getResolvedSignature(n);
			if (
				!sig?.declaration?.typeParameters?.length ||
				!this.files.includes(sig.declaration.getSourceFile())
			)
				return;
			sig.declaration.parameters.forEach((p, i) => {
				if (sig.parameters[i]) match(c.getTypeAtLocation(p), c.getTypeOfSymbol(sig.parameters[i]));
			});
		};
		for (const s of this.files) visit(s);
	}
	/** A type parameter that is always something kept in a table is only an id. */
	generic_rep(t) {
		const reps = [...(this.generics.get(t.symbol) ?? [])].map((x) => this.rep(x));
		if (
			reps.length &&
			reps.every((r) =>
				["obj", "node", "arr", "map", "set", "tuple", "held", "big", "handle"].includes(r.k),
			)
		)
			return { k: "handle" };
	}

	parts(t) {
		return t.isUnion() ? t.types.flatMap((x) => this.parts(x)) : [t];
	}

	/** One key per declared object type; an intersection shares its first part's. */
	key(t) {
		if (t.isIntersection()) {
			const objects = t.types.filter((x) => this.is_object(x));
			const named = objects.find((x) => this.class_of(x)) ?? objects[0];
			for (const o of objects) if (o !== named) this.unite(this.key(o), this.key(named));
			return named ? this.key(named) : "{}";
		}
		const symbol = t.symbol;
		if (!symbol || symbol.name === "Object") return "{}";
		// `Partial<T>` and the like are T. They all share one symbol, the library's.
		if (t.objectFlags & ts.ObjectFlags.Mapped && t.aliasSymbol?.name !== "Record") {
			const of = t.aliasTypeArguments?.[0] ?? t.modifiersType;
			if (of) {
				const parts = this.parts(of).filter((x) => this.is_object(x));
				for (const o of parts) this.unite(this.key(o), this.key(parts[0]));
				if (parts.length) return this.key(parts[0]);
			}
			if (process.env.LOOSE) console.log("mapped", this.checker.typeToString(t));
		}
		symbol.__id ??= Types.next++;
		const key = `${symbol.__id}`;
		if (!this.info.has(key)) {
			this.info.set(key, { types: [], symbol });
			this.parent.set(key, key);
		}
		const info = this.info.get(key);
		if (!info.types.includes(t)) info.types.push(t);
		return key;
	}

	find(k) {
		while (this.parent.get(k) !== k && this.parent.has(k)) k = this.parent.get(k);
		return k;
	}

	unite(a, b) {
		const x = this.find(a);
		const y = this.find(b);
		if (x === y) return;
		const cx = this.nominal.get(x);
		const cy = this.nominal.get(y);
		if (cx && cy) return;
		if (cx) this.parent.set(y, x);
		else this.parent.set(x, y);
	}

	/** Classes and the status types keep records of their own. */
	collect_classes() {
		this.nominal = new Map(); // key -> { name, symbol, family }
		this.classes = new Map(); // name -> class
		const roots = { BaseNode: "node" };
		const NAMED = new Set([
			"CheckStatus",
			"BuildStatus",
			"JsBuildStatus",
			"StackValue",
			"ParseStatus",
			"Library",
		]);
		for (const s of this.files) {
			s.forEachChild((d) => {
				const cls = ts.isClassDeclaration(d);
				if (!cls && !(ts.isInterfaceDeclaration(d) && NAMED.has(d.name.text))) return;
				const symbol = this.checker.getSymbolAtLocation(d.name);
				const type = this.checker.getDeclaredTypeOfSymbol(symbol);
				const name = d.name.text;
				const made = { name, decl: d, type, symbol, base: undefined, family: undefined };
				type.symbol.__id ??= Types.next++;
				made.key = this.key(type);
				this.nominal.set(made.key, made);
				this.classes.set(name, made);
			});
		}
		for (const c of this.classes.values()) {
			const ext = ts.isClassDeclaration(c.decl)
				? c.decl.heritageClauses?.find((h) => h.token === SK.ExtendsKeyword)?.types[0]
				: undefined;
			if (ext) c.base = this.classes.get(ext.expression.getText());
			for (let b = c; b; b = b.base) if (roots[b.name]) c.family = roots[b.name];
			if (c.name === "CheckStatus" || c.name === "BuildStatus" || c.name === "JsBuildStatus")
				c.family = "status";
		}
	}

	class_of(t) {
		const s = t.symbol;
		return s?.__id === undefined ? undefined : this.nominal.get(`${s.__id}`);
	}

	collect_flows() {
		const c = this.checker;
		this.edges = new Map();
		const flow = (a, b, depth = 0) => {
			if (!a || !b || depth > 3) return;
			for (const x of this.parts(a)) {
				for (const y of this.parts(b)) {
					if (x === y) continue;
					if (this.is_object(x) && this.is_object(y)) {
						const kx = this.key(x);
						const ky = this.key(y);
						if (kx === ky || kx === "{}" || ky === "{}") continue;
						const k = `${kx} ${ky}`;
						if (this.edges.has(k)) continue;
						this.edges.set(k, [kx, ky]);
						// What flows in brings its fields' types along.
						for (const p of y.getProperties()) {
							const q = x.getProperty?.(p.name);
							if (q) flow(c.getTypeOfSymbol(q), c.getTypeOfSymbol(p), depth + 1);
						}
					} else if (
						(c.isArrayType(x) || c.isTupleType(x)) &&
						(c.isArrayType(y) || c.isTupleType(y))
					) {
						const xs = c.isTupleType(x) ? c.getTypeArguments(x) : [c.getIndexTypeOfType(x, 1)];
						const ys = c.isTupleType(y) ? c.getTypeArguments(y) : [c.getIndexTypeOfType(y, 1)];
						if (c.isTupleType(x) && c.isTupleType(y))
							xs.forEach((q, i) => flow(q, ys[i], depth + 1));
						else for (const q of xs) for (const r of ys) flow(q, r, depth + 1);
					} else if (/Map|Set/.test(x.symbol?.name ?? "") && /Map|Set/.test(y.symbol?.name ?? "")) {
						const xs = c.getTypeArguments(x);
						const ys = c.getTypeArguments(y);
						xs.forEach((q, i) => flow(q, ys[i], depth + 1));
					} else if (x.getCallSignatures().length && y.getCallSignatures().length) {
						const f = x.getCallSignatures()[0];
						const g = y.getCallSignatures()[0];
						f.parameters.forEach((p, i) => {
							if (g.parameters[i])
								flow(c.getTypeOfSymbol(g.parameters[i]), c.getTypeOfSymbol(p), depth + 1);
						});
						flow(f.getReturnType(), g.getReturnType(), depth + 1);
					}
				}
			}
		};
		// The object members of one union share a record.
		const seen = new Set();
		const unions = (t) => {
			if (seen.has(t)) return;
			seen.add(t);
			if (!t.isUnion()) return;
			const objects = this.parts(t).filter((x) => this.is_object(x));
			for (const o of objects) {
				const a = this.key(objects[0]);
				const b = this.key(o);
				if (a !== b) this.edges.set(`${a} ${b} u`, [a, b, true]);
			}
		};
		for (const s of this.files) {
			const visit = (n) => {
				if (ts.isExpression(n) && !ts.isParenthesizedExpression(n)) {
					const t = c.getTypeAtLocation(n);
					unions(t);
					const p = n.parent;
					let into;
					if (!(ts.isAsExpression(p) && p.expression === n)) {
						try {
							into = c.getContextualType(n);
						} catch {}
					}
					if (into) {
						unions(into);
						flow(t, into);
					}
					if (
						ts.isBinaryExpression(p) &&
						p.operatorToken.kind === SK.EqualsToken &&
						p.right === n
					) {
						flow(t, c.getTypeAtLocation(p.left));
					}
					if (ts.isAsExpression(n)) {
						let from = n.expression;
						while (
							ts.isAsExpression(from) ||
							ts.isParenthesizedExpression(from) ||
							ts.isNonNullExpression(from)
						)
							from = from.expression;
						flow(c.getTypeAtLocation(from), c.getTypeAtLocation(n));
						flow(c.getTypeAtLocation(n.expression), c.getTypeAtLocation(n));
					}
				}
				// `(o): o is { … }`: what a filter lets through.
				if (ts.isTypePredicateNode(n) && n.type && !n.assertsModifier) {
					const p = n.parent.parameters?.find(
						(q) => q.name.getText() === n.parameterName.getText(),
					);
					if (p) flow(c.getTypeAtLocation(p), c.getTypeFromTypeNode(n.type));
				}
				if (ts.isTypeNode(n)) {
					const t = c.getTypeAtLocation(n);
					unions(t);
					for (const x of this.parts(t)) if (this.is_object(x)) this.key(x);
				}
				ts.forEachChild(n, visit);
			};
			visit(s);
		}
	}

	/** Which classes reach each structural type; then unite what shares a record. */
	assign_records() {
		const reach = new Map();
		const of = (k) => {
			if (!reach.has(k)) reach.set(k, new Set(this.nominal.has(k) ? [k] : []));
			return reach.get(k);
		};
		// Whatever has a `node_type` is an AST node, wherever it came from.
		const node = this.classes.get("BaseNode").key;
		for (const [k, i] of this.info) {
			if (k !== "{}" && !this.nominal.has(k) && i.types.some((t) => t.getProperty?.("node_type")))
				of(k).add(node);
		}
		for (let again = true; again;) {
			again = false;
			for (const [a, b, union] of this.edges.values()) {
				for (const [x, y] of union
					? [
							[a, b],
							[b, a],
						]
					: [[a, b]]) {
					if (this.nominal.has(y)) continue;
					for (const n of of(x)) {
						if (!of(y).has(n)) {
							of(y).add(n);
							again = true;
						}
					}
				}
			}
		}
		this.view = new Map(); // structural key -> set of classes
		for (const [k, set] of reach) {
			if (this.nominal.has(k) || !set.size) continue;
			const classes = [...set].map((x) => this.nominal.get(x));
			const families = new Set(classes.map((x) => x.family ?? x.name));
			if (families.size === 1 && !classes[0].family) this.unite(k, [...set][0]);
			else {
				if (families.size > 1)
					this.problem(
						`type reached by ${[...families].join("/")}: {${this.info
							.get(k)
							.types[0].getProperties()
							.map((p) => p.name)}}`,
					);
				this.view.set(k, classes);
			}
		}
		for (const [a, b] of this.edges.values()) {
			if (this.view.has(a) || this.view.has(b)) continue;
			if (this.nominal.has(a) && this.nominal.has(b)) continue;
			this.unite(a, b);
		}
	}

	/**
	 * An unnamed type no object literal ever becomes is only a way to look
	 * at objects made as something else (`(x as { value?: string }).value`):
	 * what it reads has to be asked of the object itself.
	 */
	loosen_views() {
		const built = new Set();
		// A named interface keeps its record: it may be filled from JSON.
		for (const [k, i] of this.info) if (i.symbol.name !== "__type") built.add(this.find(k));
		for (const k of this.info.keys()) {
			const at = this.find(k);
			if (k === "{}" || this.nominal.has(at) || this.view.has(at) || built.has(at)) continue;
			this.loose.add(k);
			if (process.env.LOOSE)
				console.log(
					this.info
						.get(k)
						.symbol.declarations?.map(
							(d) =>
								`${d.getSourceFile().fileName.replace(/.*src\//, "")}:${d.getSourceFile().getLineAndCharacterOfPosition(d.getStart()).line + 1}`,
						)
						.join(),
					this.info
						.get(k)
						.types[0].getProperties()
						.map((p) => p.name)
						.join(),
				);
		}
	}

	/** What a type is stored as. */
	rep(t, env) {
		const cached = !env && this.cache.get(t);
		if (cached) return cached;
		const r = this.rep_of(t, env);
		if (!env) this.cache.set(t, r);
		return r;
	}

	rep_of(t, env) {
		const c = this.checker;
		if (env?.has(t.symbol) && t.flags & TF.TypeParameter) return env.get(t.symbol);
		if (t.flags & (TF.Any | TF.Unknown | TF.NonPrimitive)) return { k: "mix", any: true };
		if (t.flags & (TF.Undefined | TF.Null | TF.Void | TF.Never)) return { k: "none" };
		if (t.isUnion()) {
			const reps = [];
			let optional = false;
			for (const p of t.types) {
				const r = this.rep(p, env);
				if (r.k === "none") optional = true;
				else if (!reps.some((x) => same(x, r))) reps.push(r);
			}
			// `list ?? []`: the empty list is a list of the same things.
			if (reps.some((r) => r.k === "arr" && r.of.k !== "none")) {
				for (let i = reps.length - 1; i >= 0; i--)
					if (reps[i].k === "arr" && reps[i].of.k === "none") reps.splice(i, 1);
			}
			if (!reps.length) return { k: "none" };
			let made = reps[0];
			if (reps.length > 1) {
				if (reps.some((r) => r.any)) made = { k: "mix", any: true };
				else if (reps.every((r) => r.k === "node")) made = { k: "node" };
				else made = { k: "mix", of: reps };
			}
			return optional ? { ...made, opt: true } : made;
		}
		if (t.flags & TF.StringLike) return { k: "str" };
		if (t.flags & TF.NumberLike) return { k: "num" };
		if (t.flags & TF.BooleanLike) return { k: "bool" };
		if (t.flags & TF.BigIntLike) return { k: "big" };
		if (t.flags & TF.TypeParameter) {
			const con = c.getBaseConstraintOfType(t);
			const known = con && con !== t ? this.rep(con, env) : { k: "mix", any: true };
			return (known.any && !con?.getProperties().length && this.generic_rep(t)) || known;
		}
		if (t.flags & (TF.Conditional | TF.IndexedAccess | TF.Index | TF.Substitution)) {
			const con = c.getBaseConstraintOfType(t);
			return con && con !== t ? this.rep(con, env) : { k: "str" };
		}
		if (t.isIntersection()) {
			const list = t.types.find((x) => c.isArrayType(x));
			if (list) return this.rep(list, env);
		}
		const name = t.symbol?.name ?? "";
		if (c.isTupleType(t)) {
			if (!c.getTypeArguments(t).length) return { k: "arr", of: { k: "none" } };
			return { k: "tuple", of: c.getTypeArguments(t).map((x) => this.rep(x, env)) };
		}
		if (/^RegExp(Match|Exec)Array$/.test(name))
			return { k: "arr", of: { k: "str", opt: true }, match: true };
		if (name === "RegExp") return { k: "regex" };
		if (/^(Big)?(Ui|I)nt\d+(Clamped)?Array$/.test(name))
			return { k: "arr", of: { k: "num" }, typed: name };
		if (c.isArrayType(t)) return { k: "arr", of: this.rep(c.getTypeArguments(t)[0], env) };
		if (/^(Readonly|Weak)?Map$/.test(name)) {
			const a = c.getTypeArguments(t);
			const weak = name === "WeakMap" ? { weak: true } : {};
			return { k: "map", key: this.rep(a[0], env), of: this.rep(a[1], env), ...weak };
		}
		if (/^(Readonly|Weak)?Set$/.test(name))
			return {
				k: "set",
				key: this.rep(c.getTypeArguments(t)[0], env),
				...(name === "WeakSet" ? { weak: true } : {}),
			};
		if (/Iterator|Iterable|Generator/.test(name)) {
			return { k: "arr", of: this.rep(c.getTypeArguments(t)[0], env), iter: true };
		}
		if (this.is_dictionary(t)) {
			const values = c.getIndexTypeOfType(t, 0);
			if (values && values.flags & (TF.Any | TF.Unknown)) return { k: "mix", any: true };
			return {
				k: "map",
				plain: true,
				key: { k: "str" },
				of: this.rep(c.getIndexTypeOfType(t, 0) ?? c.getTypeOfSymbol(t.getProperties()[0]), env),
			};
		}
		if (t.getCallSignatures().length && !t.getProperties().length) {
			const s = t.getCallSignatures()[0];
			const params = s.parameters.map((p) => this.rep(c.getTypeOfSymbol(p), env));
			const ret = this.rep(s.getReturnType(), env);
			return {
				k: "held",
				params,
				ret: ret.k === "bool" && ret.opt ? { k: "tri", opt: true } : ret,
			};
		}
		if (/^(__type|__object)?$/.test(name) && !t.getProperties().length)
			return { k: "mix", any: true };
		if (this.is_object(t)) return this.object_rep(t);
		if (t.symbol?.name === "Object" || (!t.getProperties().length && !name))
			return { k: "mix", any: true };
		return { k: "mix", any: true, odd: name };
	}

	/** Store what `rep` names as an AST node. */
	to_node(rep) {
		const k = this.find(rep.key ?? "");
		if (!rep.key || this.nominal.has(k)) return this.loosen(rep);
		if (this.view.has(k)) return false;
		this.view.set(k, [this.classes.get("BaseNode")]);
		return true;
	}
	/** A structural type several unrelated records pass for: untyped. */
	loosen(rep) {
		if (!rep.key || this.nominal.has(rep.key) || this.loose.has(rep.key)) return false;
		this.loose.add(rep.key);
		return true;
	}
	/** Make two records one. */
	join(a, b) {
		const key = (name) =>
			[...(this.names ?? [])].find(([, n]) => n === name)?.[0] ?? this.classes.get(name)?.key;
		const [x, y] = [key(a), key(b)];
		if (!x || !y || a === "Status" || b === "Status") return false;
		if (this.find(x) === this.find(y)) return true;
		if (this.nominal.has(this.find(x)) && this.nominal.has(this.find(y))) return false;
		this.unite(x, y);
		return true;
	}
	/** Forget names and reps worked out before the last `join`. */
	renew() {
		this.cache.clear();
		this.names = undefined;
		this.used = undefined;
	}

	object_rep(t) {
		const key = this.key(t);
		if (this.loose.has(key)) return { k: "mix", any: true };
		return { ...this.stored_as(this.find(key)), key };
	}
	stored_as(k) {
		const cls = this.nominal.get(k);
		if (cls?.family === "node") return { k: "node", cls: cls.base ? cls.name : undefined };
		if (cls?.family === "status") return { k: "obj", rec: "Status", cls: cls.name };
		if (cls) return { k: "obj", rec: cls.name };
		const view = this.view.get(k);
		if (view) {
			if (view.some((x) => x.family === "status")) return { k: "obj", rec: "Status" };
			return { k: "node", cls: view.length === 1 && view[0].base ? view[0].name : undefined };
		}
		return { k: "obj", rec: this.record_name(k) };
	}

	record_name(k) {
		this.names ??= new Map();
		if (this.names.has(k)) return this.names.get(k);
		const members = [...this.info].filter(([x]) => this.find(x) === k);
		let name;
		for (const [, i] of members) {
			const alias = i.types.map((t) => t.aliasSymbol?.name).find(Boolean);
			const own = i.symbol.name.startsWith("__")
				? alias
				: i.symbol.name === "default"
					? i.symbol.declarations[0].name?.text
					: i.symbol.name;
			if (own && (!name || own.length < name.length)) name = own;
		}
		if (!name) {
			const props = members.flatMap(([, i]) => i.types[0].getProperties().map((p) => p.name));
			name =
				[...new Set(props)]
					.slice(0, 3)
					.map((p) => p.replace(/(^|_)([a-z])/g, (_, _u, ch) => ch.toUpperCase()))
					.join("") + "Rec";
		}
		name = name.replace(/\W/g, "");
		this.used ??= new Set(["Status", ...this.classes.keys()]);
		let unique = name;
		for (let i = 2; this.used.has(unique); i++) unique = name + i;
		this.used.add(unique);
		this.names.set(k, unique);
		return unique;
	}
}
Types.next = 1;

export function same(a, b) {
	if (a.k !== b.k) return false;
	if (a.k === "obj") return a.rec === b.rec;
	if (a.k === "arr" || a.k === "set") return same(a.of ?? a.key, b.of ?? b.key);
	if (a.k === "map") return same(a.key, b.key) && same(a.of, b.of);
	if (a.k === "tuple") return a.of.length === b.of.length && a.of.every((x, i) => same(x, b.of[i]));
	if (a.k === "mix") return true;
	if (a.k === "fn" || a.k === "held") return a.params.length === b.params.length;
	return true;
}
