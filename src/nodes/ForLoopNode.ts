import BaseNode from "./BaseNode.ts";
import type BlockNode from "./BlockNode.ts";
import ValueNode from "./ValueNode.ts";

export default class ForLoopNode extends BaseNode implements BlockNode {
	item: ValueNode;
	list: BaseNode;
	index?: BaseNode;
	update?: BaseNode;
	statements: BaseNode[];
	/** `for ref x of arr` — the user wants mutable element access. For arrays
	 *  this desugars to copy-out / mutate / copy-back via .at()/.set(). */
	item_is_ref?: boolean;
	/** `for mv x of list` — the loop takes the list and owns each element. */
	item_is_moved?: boolean;
	/** `for [a, b] of pairs` — the names bound from each element (`_` skips
	 *  one). The checker lowers it: to the key and value of a `Map`, else to a
	 *  destructuring of the element at the top of the body. */
	pattern?: ValueNode[];
	/** The List-shaped container a desugared for-of iterates (the body may
	 *  not change it), and what to loop over instead when not its indices. */
	iterated_container?: { root: string; path: string[]; advice?: string };
	/** A range bound that can't change while the loop runs (a literal or a
	 *  `const` name) — the native backends may re-read it instead of
	 *  snapshotting it. Every other bound is read once, before the loop. */
	bound_is_stable?: boolean;
	/** A range loop's item's declaration token (ValueNode.decl_key). */
	item_key?: object;

	constructor(
		start: number,
		item: ValueNode,
		list: BaseNode,
		statements?: BaseNode[],
		update?: BaseNode,
	) {
		super("for", start);
		this.item = item;
		this.list = list;
		this.statements = statements || [];
		this.update = update;
	}
}
