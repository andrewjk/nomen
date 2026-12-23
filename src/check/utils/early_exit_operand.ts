import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import NullAccessNode from "../../nodes/NullAccessNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { mv_type_error } from "./mv_rule.ts";

/**
 * A `??` chain that ends in an early exit reads each operand into a hidden
 * nullable (parse/utils/lower_early_exits.ts, `var __c_N = a`). A bare string
 * variable there is copied (`a?.copy()`), as the chain only reads it: moving
 * would invalidate the caller's variable, and a by-value copy is an error.
 */
export function copy_early_exit_operand(node: BaseNode, status: CheckStatus): BaseNode {
	if (node.node_type !== "value" || !(node as ValueNode).early_exit_copy) return node;
	const name = (node as ValueNode).value;
	const t = status.values.findLast((v) => v.name === name)?.type;
	if (!t || t.name !== "string" || t.is_array || t.is_view) return node;
	const call = new AccessFunctionCallNode(node.start, "copy");
	return t.is_nullable
		? new NullAccessNode(node.start, node, call)
		: new AccessNode(node.start, node, call);
}

/**
 * The chain's binding reads the hidden nullable once, after the guard: an
 * owner transfers out of it (`const v = __c_N`), as the original rvalue
 * would have, instead of tripping the copy rule. So does the temp an `async`
 * value was hoisted into (`takes_temp`).
 */
export function mark_early_exit_transfer(node: BaseNode | undefined, status: CheckStatus): void {
	if (node?.node_type !== "value") return;
	if (!(node as ValueNode).early_exit_transfer && !(node as ValueNode).takes_temp) return;
	const name = (node as ValueNode).value;
	const t = status.values.findLast((v) => v.name === name)?.type;
	if (t?.name && !mv_type_error(t, status)) node.is_moved = true;
}
