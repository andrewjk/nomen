import BaseNode from "./BaseNode.ts";
import Type from "./Type.ts";

export default class LetNode extends BaseNode {
	value: BaseNode;
	type: Type;

	/** An `async` expression's yield (parse_async_expression): its value is
	 *  the `_await_N` binding, waited on or lifted by the checker. */
	async_yield?: boolean;

	constructor(start: number, value: BaseNode, type?: Type) {
		super("let", start);
		this.value = value;
		this.type = type || new Type("");
	}
}
