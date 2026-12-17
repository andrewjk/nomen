import AccessFieldNode from "./AccessFieldNode.ts";
import AccessFunctionCallNode from "./AccessFunctionCallNode.ts";
import BaseNode from "./BaseNode.ts";

export default class AccessNode extends BaseNode {
	target: BaseNode;
	access: AccessFieldNode | AccessFunctionCallNode;
	/** On the target chain of an assignment's left value (`ns.at(0).v = …`):
	 *  a call receiver here addresses storage being written, so it must not be
	 *  hoisted into an owning `_recv_N` copy. Stamped by check_assignment_node. */
	is_assign_lhs?: boolean;
	/** `mv root.field` moves the field out of an owned root, which then
	 *  frees only its other fields (check/utils/partial_moves.ts). */
	partial_move?: boolean;

	constructor(start: number, target: BaseNode, access: AccessFieldNode | AccessFunctionCallNode) {
		super("access", start);
		this.target = target;
		this.access = access;
	}
}
