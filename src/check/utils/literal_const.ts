import { is_int_literal } from "../../int_literal.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * A `const` whose initializer is a literal (number, bool, char, or a string
 * without interpolation): the literal's source text. A nested function may
 * read such a const of an enclosing function — the reference is the value
 * itself, not a closure capture — so check_value_node inlines the literal.
 */
export function const_literal(decl: DeclarationNode): string | undefined {
	if (decl.declaration !== "const") return undefined;
	const value = decl.value;
	if (!value || value.node_type !== "value") return undefined;
	const text = (value as ValueNode).value;
	if (typeof text !== "string") return undefined;
	if (text === "true" || text === "false") return text;
	if (is_int_literal(text)) return text;
	if (/^[+-]?\d[\d_]*\.\d[\d_]*([eE][+-]?\d+)?$/.test(text)) return text;
	if (/^[+-]?\d[\d_]*[eE][+-]?\d+$/.test(text)) return text;
	if (/^'(\\.|[^'\\])+'$/.test(text)) return text;
	if (text.startsWith('"') && text.endsWith('"') && text.length >= 2 && !text.includes("\\{")) {
		return text;
	}
	return undefined;
}

/**
 * A literal `const` declared in the body of a function enclosing the one
 * being checked (not the innermost function itself), found by name in
 * source: a nested function may read one declared below it, as a root
 * function reads a root const declared below it.
 */
export function enclosing_const_declaration(
	name: string,
	status: CheckStatus,
): DeclarationNode | undefined {
	const funcs = status.stack.filter((n) => n.node_type === "func") as FunctionNode[];
	// The innermost function's own consts are in scope only once declared.
	for (let i = funcs.length - 2; i >= 0; i--) {
		for (const child of funcs[i].statements ?? ([] as BaseNode[])) {
			if (child.node_type !== "declare") continue;
			const decl = child as DeclarationNode;
			if (decl.name === name && const_literal(decl) !== undefined) return decl;
		}
	}
	return undefined;
}
