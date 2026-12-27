import type BaseNode from "./nodes/BaseNode.ts";
import type BitsetNode from "./nodes/BitsetNode.ts";
import type EnumNode from "./nodes/EnumNode.ts";
import type RootNode from "./nodes/RootNode.ts";
import type StructNode from "./nodes/StructNode.ts";
import type TraitNode from "./nodes/TraitNode.ts";

export interface DocComment {
	start: number;
	end: number;
	raw: string;
}

/** Find every documentation block comment in `source`, with positions. */
export function extract_doc_comments(source: string): DocComment[] {
	const docs: DocComment[] = [];
	for (let i = 0; i < source.length; i++) {
		if (source[i] === "/" && source[i + 1] === "*" && source[i + 2] === "*") {
			const end = find_block_end(source, i);
			docs.push({ start: i, end, raw: source.substring(i, end) });
			i = end - 1;
		}
	}
	return docs;
}

// Depth-counted scan (mirrors the tokenizer's block-comment consumer, so nested
// `/* */` inside a doc comment is handled). Returns the index just past the close.
function find_block_end(source: string, start: number): number {
	let depth = 0;
	for (let j = start; j < source.length; j++) {
		if (source[j] === "/" && source[j + 1] === "*") depth += 1;
		else if (source[j] === "*" && source[j + 1] === "/") {
			depth -= 1;
			if (depth === 0) return j + 2;
		}
	}
	return source.length;
}

/**
 * Turn a raw documentation block into clean text: strip the delimiters and the
 * per-line ` * ` prefixes, and trim leading/trailing blank lines. The `@tag`
 * lines (e.g. `@param`, `@out`) are preserved verbatim.
 */
export function clean_doc_comment(raw: string): string {
	let body = raw.replace(/^\/\*+/, "").replace(/\*+\/\s*$/, "");
	const lines = body.split("\n").map((line) => line.replace(/^\s*\* ?/, ""));
	while (lines.length && lines[0].trim() === "") lines.shift();
	while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
	return lines.join("\n").trim();
}

/**
 * Attach each doc comment to the declaration node it immediately precedes. A
 * doc comment applies to the next documentable node (struct/trait/enum/bitset/
 * func/declare, or an enum case or bitset flag) whose `start` is at or after
 * the comment's end; when several precede a node, the nearest one wins.
 */
export function attach_doc_comments(root: RootNode, source: string): void {
	const docs = extract_doc_comments(source);
	if (!docs.length) return;
	const nodes: BaseNode[] = [];
	collect_documentable(root, nodes);
	for (const node of nodes) {
		// Nearest doc comment ending at or before this node's start. The
		// docs come out of a left-to-right scan, so their ends strictly
		// increase: binary-search the last one at or before `start`.
		let lo = 0;
		let hi = docs.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (docs[mid].end <= node.start) lo = mid + 1;
			else hi = mid;
		}
		const best: DocComment | undefined = lo > 0 ? docs[lo - 1] : undefined;
		// ...but only if nothing but whitespace, line comments, attributes and
		// declaration modifiers sits between them — otherwise the doc belongs
		// to an earlier declaration and would falsely leak across the
		// concatenated library source. (A declaration's `start` can sit past
		// its modifiers: `pub mv struct List` starts at `struct`.)
		if (best && is_declaration_prefix(source.substring(best.end, node.start))) {
			node.doc = clean_doc_comment(best.raw);
		}
	}
}

// Words that may sit between a doc comment and the token a declaration node
// starts at.
const DECLARATION_MODIFIERS = new Set([
	"pub",
	"internal",
	"mv",
	"inline",
	"unsafe",
	"async",
	"foreign",
	"readonly",
	"checked",
]);

function is_declaration_prefix(gap: string): boolean {
	// Without a `//` comment or an `@attribute` nothing is stripped, so the
	// gap's own words decide — and the first non-modifier settles it (the
	// gap to a far-off doc comment spans whole declarations).
	if (!gap.includes("/") && !gap.includes("@")) {
		const re = /\S+/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(gap)) !== null) {
			if (!DECLARATION_MODIFIERS.has(m[0])) return false;
		}
		return true;
	}
	const words = gap
		.replace(/\/\/[^\n]*/g, "")
		.replace(/@[A-Za-z_]\w*(\([^)]*\))?/g, "")
		.split(/\s+/)
		.filter((w) => w !== "");
	return words.every((w) => DECLARATION_MODIFIERS.has(w));
}

// Gather every declaration node that can carry a doc comment: top-level
// declarations plus struct/trait methods and fields. Order doesn't matter —
// attachment is by position.
function collect_documentable(root: RootNode, out: BaseNode[]): void {
	for (const stmt of root.statements) collect_node(stmt, out);
	for (const type of root.named_types ?? []) collect_node(type, out);
}

function collect_node(node: BaseNode, out: BaseNode[]): void {
	switch (node.node_type) {
		case "struct": {
			const s = node as unknown as StructNode;
			out.push(s);
			for (const f of s.functions) collect_node(f, out);
			for (const field of s.fields) out.push(field);
			break;
		}
		case "trait": {
			const t = node as unknown as TraitNode;
			out.push(t);
			for (const f of t.functions) collect_node(f, out);
			for (const field of t.fields) out.push(field);
			break;
		}
		case "enum": {
			out.push(node);
			// Cases carry a doc comment too: they aren't nodes, but attachment
			// only reads `start` and writes `doc`.
			for (const c of (node as unknown as EnumNode).cases) {
				if (c.start !== undefined) out.push(c as unknown as BaseNode);
			}
			for (const f of (node as unknown as EnumNode).functions) collect_node(f, out);
			break;
		}
		case "bitset": {
			out.push(node);
			// Flags too, through their parallel `case_info` records.
			for (const c of (node as unknown as BitsetNode).case_info ?? []) {
				out.push(c as unknown as BaseNode);
			}
			break;
		}
		case "func":
		case "declare":
		case "named_type":
			out.push(node);
			break;
	}
}
