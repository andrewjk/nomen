import type CheckStatus from "../check/CheckStatus.ts";
import BaseNode from "./BaseNode.ts";
import Type from "./Type.ts";

export default class LetNode extends BaseNode {
	value: BaseNode;
	type: Type;

	/** An `async` expression's yield (parse_async_expression): its value is
	 *  the `_await_N` binding, waited on or lifted by the checker. */
	async_yield?: boolean;

	/** This is an arm of a value stored where a constraint applies: proves it
	 *  from what the arm knows, and sets `is_proved` (assigned_constraint.ts). */
	on_value?: (value: BaseNode, status: CheckStatus) => void;
	is_proved?: boolean;

	constructor(start: number, value: BaseNode, type?: Type) {
		super("let", start);
		this.value = value;
		this.type = type || new Type("");
	}
}
