import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import check_node from "../check_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import { ungroup } from "./hoist_array_temp.ts";

/**
 * `xs ?? fallback` on arrays borrows whichever side is live. Where its value
 * is kept (returned, stored, yielded by an arm) the owner frees it as well,
 * so it is handed a copy.
 */
export default function copy_borrowed_coalesce(value: BaseNode, status: CheckStatus): BaseNode {
	const read = ungroup(value) as ValueNode;
	if (read.node_type !== "value") return value;
	const borrows =
		read.is_borrowed_coalesce ||
		status.values.findLast((v) => v.name === read.value)?.is_borrowed_coalesce;
	if (!borrows) return value;
	const copy = new AccessNode(
		value.start,
		ungroup(value),
		new AccessFunctionCallNode(value.start, "copy"),
	);
	return check_node(copy, status) ? copy : value;
}
