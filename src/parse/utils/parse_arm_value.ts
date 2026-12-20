import type BaseNode from "../../nodes/BaseNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import parse_expression from "../parse_expression.ts";
import type ParseStatus from "../ParseStatus.ts";

/**
 * The value of a one-line arm (`-> value`). A whole expression, so one that
 * starts with parentheses carries on after them (`-> (a + b) * c`);
 * parentheses around all of it are dropped.
 */
export default function parse_arm_value(status: ParseStatus): BaseNode {
	let value = parse_expression(status);
	while (value.node_type === "grouped") value = (value as GroupedNode).value;
	return value;
}
