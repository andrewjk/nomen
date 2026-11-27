import BaseNode from "./BaseNode.ts";
import type BlockNode from "./BlockNode.ts";

/**
 * A branch such as the result of an IfElseNode, or the arm of a SwitchNode
 */
export default class BranchNode extends BaseNode implements BlockNode {
	statements: BaseNode[];
	/**
	 * The exit arm of an early-exit coalesce (`x ?? return`, `r !! break`):
	 * parsed in place of the fallback value and lowered to a guard after
	 * parsing (parse/utils/lower_early_exits.ts).
	 */
	is_early_exit?: boolean;

	constructor(start: number, statements?: BaseNode[]) {
		super("branch", start);
		this.statements = statements || [];
	}
}
