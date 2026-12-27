import type BaseNode from "../../nodes/BaseNode.ts";
import type BlockNode from "../../nodes/BlockNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type IfElseNode from "../../nodes/IfElseNode.ts";
import type MatchNode from "../../nodes/MatchNode.ts";
import type PragmaIfNode from "../../nodes/PragmaIfNode.ts";
import type SwitchNode from "../../nodes/SwitchNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type WhileLoopNode from "../../nodes/WhileLoopNode.ts";

/**
 * Whether some path runs off the end of `statements` instead of returning. (A
 * raw block returns in its own way, so nothing is said of a body with one.)
 */
export default function reaches_end(statements: BaseNode[]): boolean {
	return !statements.some(always_leaves);
}

function always_leaves(node: BaseNode): boolean {
	const leaves = (branch: { statements?: BaseNode[] } | undefined) =>
		!!branch && !reaches_end(branch.statements ?? []);
	switch (node.node_type) {
		case "return":
		case "break":
		case "continue":
		case "panic":
		case "todo":
		case "raw":
			return true;
		case "block":
		case "unsafe":
		case "async_block":
			return leaves(node as unknown as BlockNode);
		case "if": {
			const { if_branch, else_branch } = node as IfElseNode;
			return leaves(if_branch) && leaves(else_branch);
		}
		case "switch": {
			const { cases, else_branch } = node as SwitchNode;
			return leaves(else_branch) && cases.every((c) => leaves(c.branch));
		}
		case "match": {
			// (One that misses a value is an error of its own.)
			const { cases, else_branch } = node as MatchNode;
			return cases.every((c) => leaves(c.branch)) && (!else_branch || leaves(else_branch));
		}
		case "pragma_if":
			return (node as PragmaIfNode).branches.every((b) => leaves(b.block));
		case "while": {
			const { condition, statements } = node as WhileLoopNode;
			const is_endless =
				condition?.node_type === "value" && (condition as ValueNode).value === "true";
			return is_endless && !statements.some(breaks_out);
		}
	}
	return false;
}

/** Whether a `break` in `node` leaves the loop that `node` is in. */
function breaks_out(node: BaseNode): boolean {
	if (node.node_type === "break") return true;
	if (["while", "for", "func"].includes(node.node_type)) return false;
	return child_nodes(node).some(breaks_out);
}
