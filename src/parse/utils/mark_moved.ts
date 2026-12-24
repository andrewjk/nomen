import type BaseNode from "../../nodes/BaseNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";

/** Apply a leading `mv` to `node`: the whole expression is a transfer. */
export default function mark_moved(node: BaseNode): void {
	if (!mark_moved_unwrap(node)) node.is_moved = true;
}

/**
 * Unwrapping yields a new value, so in `mv r !! x` and `mv r!` what moves is
 * the result `r`. Marks it, or returns false when `node` isn't that.
 */
export function mark_moved_unwrap(node: BaseNode): boolean {
	if (node.node_type === "op" && (node as OperationNode).op === "??") {
		(node as OperationNode).moves_left = true;
	}
	let operand = node;
	while (operand.node_type === "op" && ["!!", "p!"].includes((operand as OperationNode).op)) {
		operand = (operand as OperationNode).left_value;
	}
	if (operand === node || operand.node_type !== "value") return false;
	operand.is_moved = true;
	return true;
}
