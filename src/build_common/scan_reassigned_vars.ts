import type AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";

/**
 * Collect the names written anywhere in a function body: assigned, or passed
 * by `ref`. The aarch64 string-concat constant folder (`resolve_string_value`)
 * resolves a variable operand to its DECLARATION initializer; that is only
 * sound while the variable still holds it. Once the name is written, the
 * fold must be suppressed (`var tag = ""; tag = f(); "</" + tag + ">"` folded
 * to `"</>"` using the stale `""`).
 */
export default function scan_reassigned_vars(statements: BaseNode[] | undefined): Set<string> {
	const result = new Set<string>();
	for (const stmt of statements ?? []) visit(stmt, result);
	return result;
}

function visit(node: BaseNode, result: Set<string>): void {
	if (node.node_type === "assign") add_name((node as AssignmentNode).left_value, result);
	if (node.node_type === "func_call" || node.node_type === "access_func") {
		const call = node as FunctionCallNode;
		for (const i of call.ref_param_indices ?? []) add_name(call.params[i], result);
	}
	for (const child of child_nodes(node)) visit(child, result);
}

function add_name(node: BaseNode | undefined, result: Set<string>): void {
	if (node?.node_type !== "value") return;
	const name = (node as ValueNode).value;
	if (typeof name === "string") result.add(name);
}
