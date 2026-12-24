import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * Whether calling `func` may give its `ref` parameter `name` a new value: the
 * body stores to it, moves out of it, or lends it on by `ref`. A function
 * value and a trait method have no one body to look in, so they may.
 */
export function may_store_param(func: FunctionNode, name: string, status: CheckStatus): boolean {
	if (!func.statements?.length) return true;
	if (status.traits.some((t) => t.functions.includes(func))) return true;
	const is_param = (node: BaseNode | undefined): boolean =>
		node?.node_type === "value" && (node as ValueNode).value === name;
	const seen = new Set<BaseNode>();
	const visit = (node: BaseNode): boolean => {
		if (seen.has(node)) return false;
		seen.add(node);
		if (node.node_type === "raw") return true;
		if (is_param(node) && node.is_moved) return true;
		if (node.node_type === "assign" && is_param((node as AssignmentNode).left_value)) return true;
		if (node.node_type === "declare") {
			const decl = node as DeclarationNode;
			if ((decl.is_ref_binding || decl.declaration === "ref") && is_param(decl.value)) return true;
		}
		const call = node as FunctionCallNode;
		if (call.ref_param_indices?.some((i) => is_param(call.params?.[i]))) return true;
		return child_nodes(node).some(visit);
	};
	return func.statements.some(visit);
}
