/**
 * The small language the prover fuzzer generates: `int` arithmetic, two
 * lists, guards, loops and calls. Every index is a fact the checker must
 * prove. `print_unit` writes it as Nomen; interpret.ts runs it.
 */
export type Expr =
	| { k: "int"; v: bigint }
	| { k: "var"; name: string }
	| { k: "len"; list: string }
	| { k: "bin"; op: "+" | "-" | "*" | "/" | "%" | "&" | ">>"; a: Expr; b: Expr }
	/** `list.at(index)`: the read the checker must prove. */
	| { k: "at"; list: string; index: Expr }
	| { k: "call"; func: string; args: Arg[] };

export type Arg = Expr | { k: "list"; name: string; ref: boolean };

export type Cond =
	| { k: "cmp"; op: "<" | "<=" | ">" | ">=" | "==" | "!="; a: Expr; b: Expr }
	| { k: "and" | "or"; a: Cond; b: Cond }
	| { k: "not"; a: Cond };

export type Stmt =
	/** With `low`, declared as a `Least`, a named type that is at least 0. */
	| { k: "var"; name: string; value: Expr; low?: boolean }
	/**
	 * A struct of two ints. With `low`, its `i` is declared `i >= 0`. With `deep`,
	 * they are in its field `p`, which is declared `p.i >= 0`. With `tied`, `i >= 0` and
	 * `j >= i`, so both are 0 unless the fields are like that.
	 */
	| {
			k: "new";
			name: string;
			fields: [Expr, Expr];
			low?: boolean;
			deep?: boolean;
			tied?: boolean;
	  }
	/**
	 * A struct of a list `xs` and an int `pos`, which is from 0 to the list's length. It
	 * starts with `count` items, and at `at` if it can.
	 */
	| { k: "cursor"; name: string; count: number; at: Expr }
	/** A method of a `low` struct that sets `j`, but declares only what it does to `i`. */
	| { k: "touch"; name: string; value: Expr }
	| { k: "set"; name: string; op: "=" | "+=" | "-="; value: Expr }
	| { k: "if"; cond: Cond; body: Stmt[]; else?: Stmt[] }
	| { k: "while"; cond: Cond; body: Stmt[] }
	| { k: "for"; name: string; from: Expr; to: Expr; body: Stmt[] }
	| { k: "push"; list: string; value: Expr }
	/** (`by_ref` pops it through a function that declares that.) */
	| { k: "pop" | "clear"; list: string; by_ref?: boolean }
	| { k: "do"; call: Expr & { k: "call" } }
	| { k: "break" | "continue" }
	| { k: "return"; value: Expr };

export interface Param {
	name: string;
	type: "int" | "list" | "ref list";
	/** Checked against the argument at every call. */
	constraint?: Cond;
}

export interface Func {
	name: string;
	params: Param[];
	/** `out int`, with the constraint its result must meet (over `out`). */
	result?: { constraint?: Cond };
	body: Stmt[];
}

/** One generated case: its own globals and helpers, and the function to run. */
export interface Unit {
	id: number;
	/** Global ints (starting at 0) and global lists (starting empty). */
	ints: string[];
	lists: string[];
	helpers: Func[];
	main: Func;
}

export function print_expr(e: Expr): string {
	switch (e.k) {
		case "int":
			return String(e.v);
		case "var":
			return e.name;
		case "len":
			return `${e.list}.length`;
		case "bin":
			return `(${print_expr(e.a)} ${e.op} ${print_expr(e.b)})`;
		case "at":
			return `${e.list}.at(${strip(print_expr(e.index))})`;
		case "call":
			return `${e.func}(${e.args.map(print_arg).join(", ")})`;
	}
}

function print_arg(a: Arg): string {
	if (a.k === "list") return a.ref ? `ref ${a.name}` : a.name;
	return strip(print_expr(a));
}

/** Drop a pair of parentheses around the whole text. */
function strip(text: string): string {
	if (!text.startsWith("(")) return text;
	let depth = 0;
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "(") depth++;
		if (text[i] === ")" && --depth === 0) return i === text.length - 1 ? text.slice(1, -1) : text;
	}
	return text;
}

export function print_cond(c: Cond): string {
	switch (c.k) {
		case "cmp":
			return `${strip(print_expr(c.a))} ${c.op} ${strip(print_expr(c.b))}`;
		case "not":
			return `!(${print_cond(c.a)})`;
		default:
			return [c.a, c.b]
				.map((x) => (x.k === "and" || x.k === "or" ? `(${print_cond(x)})` : print_cond(x)))
				.join(c.k === "and" ? " && " : " || ");
	}
}

function print_block(body: Stmt[], indent: string): string[] {
	return body.flatMap((s) => print_stmt(s, indent));
}

function print_stmt(s: Stmt, t: string): string[] {
	const inner = `${t}\t`;
	switch (s.k) {
		case "var":
			return [`${t}var ${s.low ? "Least " : ""}${s.name} = ${strip(print_expr(s.value))}`];
		case "new":
			if (s.deep) {
				const part = s.fields.map((f) => strip(print_expr(f))).join(", ");
				return [`${t}var ${s.name}_p = Pos(${part})`, `${t}var ${s.name} = Deep(${s.name}_p)`];
			}
			if (s.tied) {
				const [i, j] = s.fields.map(print_expr);
				return [
					`${t}var ${s.name} = Span(0, 0)`,
					`${t}if ${i} >= 0 && ${j} >= ${i} {`,
					`${inner}${s.name} = Span(${strip(i)}, ${strip(j)})`,
					`${t}}`,
				];
			}
			return [
				`${t}var ${s.name} = ${s.low ? "Low" : "Pos"}(${s.fields.map((f) => strip(print_expr(f))).join(", ")})`,
			];
		case "cursor": {
			const at = print_expr(s.at);
			return [
				`${t}var ${s.name} = Cursor(List<int>())`,
				...Array.from({ length: s.count }, (_, i) => `${t}${s.name}.xs.push(${i})`),
				`${t}if ${at} >= 0 && ${at} <= ${s.name}.xs.length {`,
				`${inner}${s.name}.pos = ${strip(at)}`,
				`${t}}`,
			];
		}
		case "touch":
			return [`${t}${s.name}.touch(${strip(print_expr(s.value))})`];
		case "set":
			return [`${t}${s.name} ${s.op} ${strip(print_expr(s.value))}`];
		case "if":
			return [
				`${t}if ${print_cond(s.cond)} {`,
				...print_block(s.body, inner),
				...(s.else ? [`${t}} else {`, ...print_block(s.else, inner)] : []),
				`${t}}`,
			];
		case "while":
			return [`${t}while ${print_cond(s.cond)} {`, ...print_block(s.body, inner), `${t}}`];
		case "for":
			return [
				`${t}for ${s.name} of ${print_expr(s.from)}..${print_expr(s.to)} {`,
				...print_block(s.body, inner),
				`${t}}`,
			];
		case "push":
			return [`${t}${s.list}.push(${strip(print_expr(s.value))})`];
		case "pop":
			return [s.by_ref ? `${t}pop_ref(ref ${s.list})` : `${t}var _ = ${s.list}.pop()`];
		case "clear":
			return [`${t}${s.list}.clear()`];
		case "do":
			return [`${t}${print_expr(s.call)}`];
		case "return":
			return [`${t}return ${strip(print_expr(s.value))}`];
		default:
			return [`${t}${s.k}`];
	}
}

function print_func(f: Func): string[] {
	const params = f.params.map((p) => {
		const type = p.type === "int" ? "int" : p.type === "list" ? "List<int>" : "ref List<int>";
		return `${type} ${p.name}${p.constraint ? `: ${print_cond(p.constraint)}` : ""}`;
	});
	if (f.result) {
		params.push(`out int${f.result.constraint ? `: ${print_cond(f.result.constraint)}` : ""}`);
	}
	return [`func ${f.name} = (${params.join(", ")}) {`, ...print_block(f.body, "\t"), `}`];
}

export function print_unit(u: Unit): string {
	return [
		...u.ints.map((g) => `var ${g} = 0`),
		...u.lists.map((g) => `var ${g} = List<int>()`),
		...u.helpers.flatMap(print_func),
		...print_func(u.main),
	].join("\n");
}

/** A whole program of units, with the line range (1-based) of each. */
export function print_program(
	units: Unit[],
	main: string[] = [],
): { source: string; lines: [number, number][] } {
	const parts = [
		"import System",
		"type Least = int: self >= 0",
		"struct Pos {\n\tvar int i\n\tvar int j\n}",
		"struct Deep {\n\tvar Pos p: p.i >= 0\n}",
		"struct Span {\n\tvar int i: i >= 0\n\tvar int j: j >= i\n}",
		"mv struct Cursor {\n\tmv List<int> xs\n\tvar int pos: pos >= 0 && pos <= xs.length = 0\n}",
		"func pop_ref = (ref List<int> xs, out: xs.length -= 1) {\n\tvar _ = xs.pop()\n}",
		"struct Low {\n\tvar int i: i >= 0\n\tvar int j",
		"\tfunc touch = (ref self, int n, out: self.i += 0) {\n\t\tself.j = n\n\t}\n}",
	];
	let line = parts.join("\n").split("\n").length + 1;
	const lines: [number, number][] = [];
	for (const u of units) {
		const text = print_unit(u);
		const count = text.split("\n").length;
		lines.push([line, line + count - 1]);
		line += count;
		parts.push(text);
	}
	parts.push(`pub func main = () {`, ...main.map((l) => `\t${l}`), `}`, ``);
	return { source: parts.join("\n"), lines };
}
