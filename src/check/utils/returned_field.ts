import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type ReturnNode from "../../nodes/ReturnNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * The field path every `return` of the called method gives back
 * (`return self.name` → "name"), so a borrow from the call is known to point
 * there and nowhere else. Undefined if a return is anything but a plain path,
 * or the body isn't known here (a trait's method, a library's raw one).
 */
export function returned_field(node: AccessNode, status: CheckStatus): string | undefined {
	if (node.access.node_type !== "access_func") return undefined;
	const func = (node.access as AccessFunctionCallNode).resolved_function;
	if (!func?.has_body || func.is_library || !func.params[0]?.is_self_param) return undefined;
	if (status.traits.some((t) => t.name === func.params[0].type.name)) return undefined;
	if (status.traits.some((t) => t.functions.includes(func))) return undefined;
	const paths = returned_paths(func);
	return paths?.length && paths.every((p) => p === paths[0]) ? paths[0] : undefined;
}

/** The path of each `return`; undefined if one isn't a plain path. */
function returned_paths(func: FunctionNode): (string | undefined)[] | undefined {
	const found: (string | undefined)[] = [];
	const is_readable = (node: BaseNode): boolean => {
		if (node.node_type === "raw") return false;
		// (Its returns are its own.)
		if (node.node_type === "func") return true;
		if (node.node_type === "return") {
			const { value } = node as ReturnNode;
			const path = value && self_path(value);
			if (!path) return false;
			found.push(path);
			return true;
		}
		return child_nodes(node).every(is_readable);
	};
	return func.statements.every(is_readable) ? found : undefined;
}

/** `self.a.b` → "a.b". */
function self_path(node: BaseNode): string | undefined {
	if (node.node_type !== "access") return undefined;
	const { target, access } = node as AccessNode;
	if (access.node_type !== "access_field") return undefined;
	const { name } = access as AccessFieldNode;
	if (target.node_type === "value") {
		return (target as ValueNode).value === "self" ? name : undefined;
	}
	const before = self_path(target);
	return before && `${before}.${name}`;
}
