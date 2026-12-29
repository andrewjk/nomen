import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";

const CHECKED = new WeakSet<BaseNode>();

/**
 * Check an operator rewritten as a method call (`a < b` as `a.cmp(b) < 0`),
 * whose `operands` have already been checked here. The arguments of a call in
 * one may be temporaries by now (`xs.at(i - 1)` as `xs.at(_param_0)`), with
 * nothing known about them, so its constraints aren't checked a second time:
 * the first check proved or reported them.
 */
export function with_checked_operands<R>(operands: BaseNode[], check: () => R): R {
	const added: BaseNode[] = [];
	const seen = new Set<BaseNode>();
	const add = (node: BaseNode): void => {
		if (seen.has(node)) return;
		seen.add(node);
		if (
			(node.node_type === "access_func" || node.node_type === "func_call") &&
			!CHECKED.has(node)
		) {
			CHECKED.add(node);
			added.push(node);
		}
		child_nodes(node).forEach(add);
	};
	operands.forEach(add);
	try {
		return check();
	} finally {
		for (const node of added) CHECKED.delete(node);
	}
}

/** Whether `call` is in an operand whose constraints were already checked. */
export function is_checked_operand(call: BaseNode): boolean {
	return CHECKED.has(call);
}
