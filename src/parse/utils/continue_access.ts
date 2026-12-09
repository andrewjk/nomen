import { has_null_chain } from "../../build_common/null_chain.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import NullAccessNode from "../../nodes/NullAccessNode.ts";

/**
 * A `.member` after `target`. After a nullable chain (`a?.b.m()`), an
 * ordinary `.` continues the chain's value path: a field read is a plain
 * step the chain flattens, and a METHOD call is a guarded call — the same
 * hop as `a?.b?.m()` (its receiver is non-null exactly when the chain is),
 * so it is built as one. A plain access would call the method on the
 * chain's nullable value.
 */
export default function continue_access(
	target: BaseNode,
	member: AccessFieldNode | AccessFunctionCallNode,
): AccessNode | NullAccessNode {
	if (member.node_type === "access_func" && has_null_chain(target)) {
		return new NullAccessNode(target.start, target, member);
	}
	return new AccessNode(target.start, target, member);
}
