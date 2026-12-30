import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import in_function from "./in_function.ts";

/** With fewer globals than this, leaving some out isn't worth the search. */
const MANY_GLOBALS = 64;

/** Links to nodes that belong somewhere else. */
const LINKS = new Set(["parent", "scope", "resolved_function"]);

/** What a function returns when it can't be a borrow of a global. */
const PLAIN_TYPES = new Set([
	"bool",
	"char",
	"int",
	"int8",
	"int16",
	"int32",
	"int64",
	"uint",
	"uint8",
	"uint16",
	"uint32",
	"uint64",
	"float",
	"float32",
	"float64",
	"string",
]);

const named_outside = new WeakMap<object, Set<string>>();

/**
 * The values a top-level function's body starts with: all of them, but for the
 * globals it can have nothing to do with. Every branch copies the list and
 * every name is looked up in it, so in a program with thousands of globals
 * that is most of the time its check takes.
 *
 * A global matters when the function names it, or when it can meet it through
 * something it calls or a type it uses: a contract, a default value, or a
 * function that may return a borrow of it.
 */
export default function visible_globals(func: FunctionNode, status: CheckStatus): StackValue[] {
	const { values } = status;
	if (values.length < MANY_GLOBALS || in_function(status)) return values;
	const outside = names_outside_bodies(status.stack[0]);
	const own = new Set<string>();
	add_names(func, own, true);
	return values.filter((v) => !v.is_global || own.has(v.name) || outside.has(v.name));
}

function names_outside_bodies(root: BaseNode): Set<string> {
	let names = named_outside.get(root);
	if (!names) {
		names = new Set();
		for (const node of (root as unknown as FunctionNode).statements) {
			if (node.node_type !== "declare") {
				add_names(node, names, false);
				continue;
			}
			// Its own name says nothing.
			const decl = node as DeclarationNode;
			add_names(decl.type, names, false);
			add_names(decl.value, names, false);
			add_names(decl.constraint, names, false);
		}
		named_outside.set(root, names);
	}
	return names;
}

/** Every word in `node`, which may be a name. Some of what nodes hold isn't a
 *  node itself: a type, a `switch`'s cases, a pattern. */
function add_names(node: unknown, names: Set<string>, bodies: boolean): void {
	if (typeof node === "string") {
		for (const word of node.match(/[A-Za-z_]\w*/g) ?? []) names.add(word);
		return;
	}
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const item of node) add_names(item, names, bodies);
		return;
	}
	if (!bodies && (node as BaseNode).node_type === "func") {
		const func = node as FunctionNode;
		if (!may_lend(func)) {
			add_names(func.params, names, bodies);
			add_names(func.return_type, names, bodies);
			add_names(func.return_constraint, names, bodies);
			return;
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (!LINKS.has(key)) add_names(value, names, bodies);
	}
}

function may_lend(func: FunctionNode): boolean {
	const type = func.return_type;
	return !!type.name && !!(type.is_ref || type.is_view || !PLAIN_TYPES.has(type.name));
}
