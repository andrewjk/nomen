import BaseNode from "./BaseNode.ts";
import Type from "./Type.ts";

export default class ArrayValuesNode extends BaseNode {
	values: BaseNode[];
	type: Type;
	/** The packed arguments of a variadic parameter that isn't `mv`: the callee
	 *  borrows them, so an owning variable stays its owner's. */
	borrows_elements?: boolean;

	constructor(start: number, values?: BaseNode[], type?: Type) {
		super("array", start);
		this.values = values || [];
		this.type = type || new Type("");
	}
}
