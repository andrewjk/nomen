import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type BranchNode from "../../nodes/BranchNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type LetNode from "../../nodes/LetNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type ReturnNode from "../../nodes/ReturnNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { ungroup } from "./hoist_array_temp.ts";

/**
 * Whether `node`, being checked, is all that a `return`, declaration or
 * assignment takes, itself or through the arms of outer joins (and, for a
 * `??`, as the fallback of an outer one).
 */
export default function is_whole_value(node: BaseNode, status: CheckStatus): boolean {
	const at = status.stack.lastIndexOf(node);
	const above = at === -1 ? status.stack.slice() : status.stack.slice(0, at);
	let value = node;
	while (above.length) {
		const parent = above.pop()!;
		if (parent.node_type === "branch") {
			const last = (parent as BranchNode).statements.at(-1);
			if (last?.node_type !== "let" || !takes((last as LetNode).value, value)) return false;
			value = above.pop() ?? value;
			continue;
		}
		switch (parent.node_type) {
			case "return":
				return takes((parent as ReturnNode).value, value);
			case "declare":
				return takes((parent as DeclarationNode).value, value);
			case "assign":
				return takes((parent as AssignmentNode).right_value, value);
			default:
				return false;
		}
	}
	return false;
}

function takes(taken: BaseNode | null | undefined, value: BaseNode): boolean {
	let node = taken && ungroup(taken);
	while (node && node !== value && node.node_type === "op" && (node as OperationNode).op === "??") {
		node = ungroup((node as OperationNode).right_value);
	}
	return node === value;
}
