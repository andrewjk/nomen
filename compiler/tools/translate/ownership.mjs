import fs from "node:fs";
import path from "node:path";

// How lists, maps and sets flow through the TypeScript compiler: which groups of variables, parameters, results and
// fields share one representation, so which can become owned Nomen values on their own (compiler/DATA_MODEL.md).
//   node compiler/tools/translate/ownership.mjs
import { ts } from "./types.mjs";
const root = process.cwd();
const files = fs
	.readdirSync(root + "/src", { recursive: true })
	.filter((f) => f.endsWith(".ts") && !/^(build_js|lsp|vscode)\//.test(f))
	.map((f) => root + "/src/" + f);
const cfg = ts.parseJsonConfigFileContent(
	ts.readConfigFile(root + "/tsconfig.json", ts.sys.readFile).config,
	ts.sys,
	root,
);
const p = ts.createProgram(files, { ...cfg.options, noEmit: true });
const c = p.getTypeChecker();
const S = ts.SyntaxKind;
const mine = p.getSourceFiles().filter((s) => s.fileName.startsWith(root + "/src/"));
const FRESH = new Set(
	"slice map filter concat flatMap split matchAll match toReversed toSorted splice entries keys values from".split(
		" ",
	),
);
const READS = new Set(
	"some every find findIndex findLast findLastIndex includes indexOf lastIndexOf join has get at forEach reduce keys entries map filter flatMap slice length size concat toReversed toSorted".split(
		" ",
	),
);
const kindOf = (e) => {
	const t = c.getNonNullableType(c.getTypeAtLocation(e));
	const n = t.symbol?.name;
	if (["Array", "ReadonlyArray"].includes(n) || c.isTupleType(t)) return "list";
	if (["Map", "Set", "ReadonlyMap", "ReadonlySet", "WeakMap", "WeakSet"].includes(n)) return "map";
	return undefined;
};
const strip = (e) => {
	while (
		ts.isParenthesizedExpression(e) ||
		ts.isAsExpression(e) ||
		ts.isNonNullExpression(e) ||
		ts.isSatisfiesExpression?.(e)
	)
		e = e.expression;
	return e;
};
const fresh = (e) => {
	e = strip(e);
	if (ts.isArrayLiteralExpression(e)) return true;
	if (ts.isNewExpression(e) && /^(Map|Set|Array|WeakMap|WeakSet)$/.test(e.expression.getText()))
		return true;
	if (ts.isObjectLiteralExpression(e)) return true;
	if (
		ts.isCallExpression(e) &&
		ts.isPropertyAccessExpression(e.expression) &&
		FRESH.has(e.expression.name.text)
	) {
		const k = kindOf(e);
		return !!k;
	}
	return false;
};

const par = new Map();
const find = (x) => {
	let r = x;
	while (par.has(r) && par.get(r) !== r) r = par.get(r);
	while (par.get(x) !== r && par.has(x)) {
		const n = par.get(x);
		par.set(x, r);
		x = n;
	}
	return r;
};
const add = (x) => {
	if (!par.has(x)) par.set(x, x);
	return x;
};
const join = (a, b) => {
	if (!a || !b) return;
	a = find(add(a));
	b = find(add(b));
	if (a !== b) par.set(a, b);
};
const tag = new Map(); // key -> kind
const symOf = (n) => {
	n = strip(n);
	if (ts.isIdentifier(n)) {
		return c.getSymbolAtLocation(n);
	}
	if (ts.isPropertyAccessExpression(n)) {
		return c.getSymbolAtLocation(n.name);
	}
	return undefined;
};
const inSrc = (d) => d && d.getSourceFile().fileName.startsWith(root + "/src/");
const isColl = (e) => !!kindOf(e);
function key(sym) {
	if (!sym) return;
	const d = sym.valueDeclaration ?? sym.declarations?.[0];
	if (!inSrc(d)) return;
	if (!tag.has(sym)) {
		let t = "local";
		if (ts.isParameter(d)) t = ts.isParameterPropertyDeclaration?.(d, d.parent) ? "field" : "param";
		else if (
			ts.isPropertyDeclaration(d) ||
			ts.isPropertySignature(d) ||
			ts.isPropertyAssignment(d) ||
			ts.isShorthandPropertyAssignment(d) ||
			ts.isGetAccessor(d)
		) {
			t = d.getSourceFile().fileName.includes("/nodes/")
				? "node field"
				: d.getSourceFile().fileName.endsWith("Status.ts")
					? "status field"
					: "record field";
		} else if (ts.isVariableDeclaration(d) && !ts.findAncestor(d, ts.isFunctionLike))
			t = "module table";
		tag.set(sym, t);
	}
	return add(sym);
}
const sources = (e) => {
	e = strip(e);
	if (ts.isConditionalExpression(e)) return [...sources(e.whenTrue), ...sources(e.whenFalse)];
	if (ts.isBinaryExpression(e) && ["??", "||"].includes(e.operatorToken.getText()))
		return [...sources(e.left), ...sources(e.right)];
	if (!isColl(e)) return [];
	if (fresh(e)) {
		add(e);
		tag.set(e, "made");
		return [e];
	}
	if (ts.isCallExpression(e)) {
		const d = c.getResolvedSignature(e)?.declaration;
		if (inSrc(d)) {
			add(d);
			tag.set(d, "result");
			return [d];
		} // element read of a container
		const x = e.expression;
		if (
			ts.isPropertyAccessExpression(x) &&
			["get", "at", "find", "findLast", "pop", "shift"].includes(x.name.text)
		) {
			const k = key(symOf(x.expression));
			if (k) {
				const el = elem(k);
				return [el];
			}
		}
		return [];
	}
	if (ts.isElementAccessExpression(e)) {
		const k = key(symOf(e.expression));
		return k ? [elem(k)] : [];
	}
	const k = key(symOf(e));
	return k ? [k] : [];
};
const els = new Map();
const elem = (k) => {
	if (!els.has(k)) {
		const o = { el: k };
		els.set(k, o);
		tag.set(o, "element");
		add(o);
	}
	return els.get(k);
};
const flow = (to, e) => {
	for (const s of sources(e)) join(to, s);
};
for (const s of mine) {
	const v = (n) => {
		if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name) && isColl(n.name))
			flow(key(c.getSymbolAtLocation(n.name)), n.initializer);
		if (
			ts.isBinaryExpression(n) &&
			/^(=|\?\?=|\|\|=)$/.test(n.operatorToken.getText()) &&
			isColl(n.right)
		) {
			const l = strip(n.left);
			if (ts.isElementAccessExpression(l)) {
				const k = key(symOf(l.expression));
				if (k) flow(elem(k), n.right);
			} else flow(key(symOf(n.left)), n.right);
		}
		if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) {
			const e = ts.isPropertyAssignment(n) ? n.initializer : n.name;
			if (isColl(e)) {
				const o = n.parent;
				const ct = c.getContextualType(o) ?? c.getTypeAtLocation(o);
				const ps = c.getNonNullableType(ct).getProperty?.(n.name.getText());
				const src = ts.isShorthandPropertyAssignment(n)
					? key(c.getShorthandAssignmentValueSymbol(n))
					: undefined;
				const k = key(ps);
				if (src) join(k, src);
				else flow(k, e);
			}
		}
		if (ts.isPropertyDeclaration(n) && n.initializer && isColl(n.initializer))
			flow(key(c.getSymbolAtLocation(n.name)), n.initializer);
		if (ts.isReturnStatement(n) && n.expression && isColl(n.expression)) {
			const f = ts.findAncestor(n, ts.isFunctionLike);
			add(f);
			tag.set(f, "result");
			flow(f, n.expression);
		}
		if (ts.isArrowFunction(n) && !ts.isBlock(n.body) && isColl(n.body)) {
			add(n);
			tag.set(n, "result");
			flow(n, n.body);
		}
		if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
			const d = c.getResolvedSignature(n)?.declaration;
			(n.arguments ?? []).forEach((a, i) => {
				if (!isColl(a) || ts.isSpreadElement(a)) return;
				if (inSrc(d)) {
					const pr = d.parameters[Math.min(i, d.parameters.length - 1)];
					if (pr && ts.isIdentifier(pr.name)) flow(key(c.getSymbolAtLocation(pr.name)), a);
				} else {
					const x = n.expression;
					if (
						ts.isPropertyAccessExpression(x) &&
						["push", "set", "add", "unshift"].includes(x.name.text)
					) {
						const k = key(symOf(x.expression));
						if (k) flow(elem(k), a);
					}
				}
			});
		}
		if (
			ts.isExpression(n) &&
			fresh(n) &&
			strip(n) === n &&
			!ts.isObjectLiteralExpression(n) &&
			isColl(n)
		) {
			add(n);
			tag.set(n, "made");
		}
		ts.forEachChild(n, v);
	};
	v(s);
}
const cls = new Map();
for (const k of par.keys()) {
	const r = find(k);
	let m = cls.get(r);
	if (!m) cls.set(r, (m = {}));
	const t = tag.get(k);
	m[t] = (m[t] ?? 0) + 1;
}
const sum = {};
let big = [];
for (const [r, m] of cls) {
	const what = m["node field"]
		? "touches a node field"
		: m["status field"]
			? "touches a status field"
			: m["record field"]
				? "touches a record field"
				: m["module table"]
					? "module table"
					: m.element
						? "held in a container"
						: m.result || m.param
							? "passed or returned"
							: "local";
	const o = (sum[what] ??= { classes: 0, made: 0, params: 0, results: 0 });
	o.classes++;
	o.made += m.made ?? 0;
	o.params += m.param ?? 0;
	o.results += m.result ?? 0;
	big.push([m.made ?? 0, m, r]);
}
console.table(sum);
big.sort((a, b) => b[0] - a[0]);
for (const [k, m, r] of big.slice(0, 14)) {
	const names = [];
	for (const x of par.keys())
		if (names.length < 9 && find(x) === r && /field/.test(tag.get(x)))
			names.push((x.valueDeclaration ?? x.declarations[0]).parent.name?.getText() + "." + x.name);
	console.log(JSON.stringify(m), names.join(" "));
}
