import BaseNode from "./BaseNode.ts";
import Type from "./Type.ts";

export default class RangeNode extends BaseNode {
	left_value: BaseNode;
	right_value: BaseNode;
	type: Type;
	/** Set by a consumer that stores the range as an array (a `return`),
	 *  where the parent isn't on the check stack. */
	is_array_value?: boolean;

	constructor(start: number, left_value: BaseNode, right_value: BaseNode) {
		super("range", start);
		this.left_value = left_value;
		this.right_value = right_value;
		this.type = new Type("");
	}
}
