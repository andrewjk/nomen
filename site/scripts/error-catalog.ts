/**
 * Reads the compiler's source for every diagnostic code (src/error_codes.ts)
 * and the message forms each one is reported with: the errors page
 * (render-errors.ts) is generated from it, and test/error_codes.test.ts uses
 * it to check that every registered code is reported somewhere.
 *
 * A diagnostic is an `add_error(status, "code", message, …)` /
 * `add_warning(…)` / `add_field_effects_error(…)` call, or an object literal
 * with a string `code` and a `message` (the backend's direct pushes). The
 * message's fixed text is kept with "…" for each interpolated part. A
 * message held in a variable or returned by a helper is followed to the
 * text that builds it.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseSync } from "vite";

import { ERROR_CODES, type ErrorCode } from "../../src/error_codes.ts";

// The oxc ESTree, loosely typed: only the shapes read below matter.
interface Node {
	type: string;
	start: number;
	end: number;
	[key: string]: any;
}

export interface CatalogEntry {
	code: ErrorCode;
	kind: "error" | "warning";
	/** The message forms, "…" marking each interpolated part. */
	messages: string[];
	/** `src/…:line` of every place that reports it. */
	sites: string[];
	/** Whether only 0.19 and before reported it (compiler/fast/codes.txt). */
	is_old?: boolean;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const REPORTERS = new Set(["add_error", "add_warning", "add_field_effects_error"]);

function source_files(dir: string, out: string[] = []): string[] {
	for (const name of fs.readdirSync(dir)) {
		const file = path.join(dir, name);
		if (fs.statSync(file).isDirectory()) source_files(file, out);
		else if (file.endsWith(".ts")) out.push(file);
	}
	return out;
}

function visit(node: unknown, cb: (node: Node) => void): void {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const child of node) visit(child, cb);
		return;
	}
	const n = node as Node;
	if (typeof n.type === "string") cb(n);
	for (const key in n) if (key !== "parent") visit(n[key], cb);
}

interface Parsed {
	file: string;
	text: string;
	program: Node;
	/** `const name = init` declarators, by name, in source order. */
	consts: Map<string, Node[]>;
}

/** Every catalog entry, in code order. */
export function error_catalog(): CatalogEntry[] {
	const parsed: Parsed[] = [];
	// Functions returning message text, by name, across the compiler.
	const functions = new Map<string, { fn: Node; owner: Parsed }[]>();
	for (const file of source_files(path.join(repo, "src"))) {
		const text = fs.readFileSync(file, "utf8");
		const program = parseSync(file, text, { lang: "ts" }).program as unknown as Node;
		const consts = new Map<string, Node[]>();
		const p: Parsed = { file, text, program, consts };
		visit(program, (n) => {
			if (n.type === "VariableDeclarator" && n.id.type === "Identifier" && n.init) {
				const list = consts.get(n.id.name) ?? [];
				list.push(n);
				consts.set(n.id.name, list);
				if (/Function|Arrow/.test(n.init.type)) add_function(n.id.name, n.init, p);
			}
			if (n.type === "FunctionDeclaration" && n.id) add_function(n.id.name, n, p);
		});
		parsed.push(p);
	}
	function add_function(name: string, fn: Node, owner: Parsed): void {
		const list = functions.get(name) ?? [];
		list.push({ fn, owner });
		functions.set(name, list);
	}

	// The fixed text of a message expression: every form it can take.
	function templates(m: Node | undefined, p: Parsed, depth = 0): string[] {
		if (!m || depth > 6) return [];
		switch (m.type) {
			case "Literal":
				return typeof m.value === "string" ? [m.value] : [];
			case "TemplateLiteral":
				return [
					m.quasis
						.map((q: Node, i: number) => q.value.cooked + (i < m.expressions.length ? "…" : ""))
						.join(""),
				];
			case "BinaryExpression": {
				const left = templates(m.left, p, depth + 1);
				const right = templates(m.right, p, depth + 1);
				const l = left.length ? left : ["…"];
				const r = right.length ? right : ["…"];
				return l.flatMap((a) => r.map((b) => a + b));
			}
			case "ConditionalExpression":
				return [...templates(m.consequent, p, depth + 1), ...templates(m.alternate, p, depth + 1)];
			case "LogicalExpression":
				return [...templates(m.left, p, depth + 1), ...templates(m.right, p, depth + 1)];
			case "ParenthesizedExpression":
			case "TSAsExpression":
				return templates(m.expression, p, depth + 1);
			case "Identifier": {
				// The nearest `const name = …` before the use, else any in the file;
				// a `let` assigned in branches contributes each assignment.
				const decls = (p.consts.get(m.name) ?? []).filter((d) => d.start < m.start);
				// An imported const: the one exported under that name elsewhere.
				const decl =
					decls[decls.length - 1] ??
					p.consts.get(m.name)?.[0] ??
					parsed.find((q) => q !== p && q.consts.has(m.name))?.consts.get(m.name)?.[0];
				const out = decl ? templates(decl.init, p, depth + 1) : [];
				visit(p.program, (n) => {
					if (
						n.type === "AssignmentExpression" &&
						n.left.type === "Identifier" &&
						n.left.name === m.name &&
						n.end <= m.start &&
						(!decl || n.start > decl.start)
					) {
						out.push(...templates(n.right, p, depth + 1));
					}
				});
				return out;
			}
			case "CallExpression":
			case "MemberExpression": {
				// A helper that builds the message: the text it returns.
				const callee = m.type === "CallExpression" ? m.callee : m;
				const name =
					callee.type === "Identifier"
						? callee.name
						: callee.type === "MemberExpression" && callee.property.type === "Identifier"
							? callee.property.name
							: undefined;
				const out: string[] = [];
				for (const { fn, owner } of (name && functions.get(name)) || []) {
					if (fn.body.type !== "BlockStatement") out.push(...templates(fn.body, owner, depth + 1));
					visit(fn.body, (n) => {
						if (n.type === "ReturnStatement") out.push(...templates(n.argument, owner, depth + 1));
					});
				}
				return out;
			}
			default:
				return [];
		}
	}

	const found = new Map<string, { messages: Set<string>; sites: string[] }>();
	const record = (code: string, message: Node | undefined, p: Parsed, at: number): void => {
		const entry = found.get(code) ?? { messages: new Set<string>(), sites: [] };
		for (const t of templates(message, p)) entry.messages.add(t.replace(/\s+/g, " ").trim());
		const line = p.text.slice(0, at).split("\n").length;
		entry.sites.push(`${path.relative(repo, p.file)}:${line}`);
		found.set(code, entry);
	};
	for (const p of parsed) {
		visit(p.program, (n) => {
			if (
				n.type === "CallExpression" &&
				n.callee.type === "Identifier" &&
				REPORTERS.has(n.callee.name) &&
				n.arguments[1]?.type === "Literal" &&
				typeof n.arguments[1].value === "string"
			) {
				record(n.arguments[1].value, n.arguments[2], p, n.start);
			}
			if (n.type === "ObjectExpression") {
				const prop = (key: string): Node | undefined =>
					n.properties.find(
						(q: Node) => q.type === "Property" && q.key.type === "Identifier" && q.key.name === key,
					)?.value;
				const code = prop("code");
				if (code?.type === "Literal" && typeof code.value === "string" && prop("message")) {
					record(code.value, prop("message"), p, n.start);
				}
			}
		});
	}

	return (Object.keys(ERROR_CODES) as ErrorCode[]).map((code) => ({
		code,
		kind: ERROR_CODES[code],
		messages: [...(found.get(code)?.messages ?? [])].sort(),
		sites: found.get(code)?.sites ?? [],
	}));
}
