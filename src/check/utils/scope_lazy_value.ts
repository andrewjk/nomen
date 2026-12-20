import collect_allocations from "../../build_common/collect_allocations.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import BranchNode from "../../nodes/BranchNode.ts";
import IfElseNode from "../../nodes/IfElseNode.ts";
import LetNode from "../../nodes/LetNode.ts";
import type Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * Take the temporaries hoisted since `at` off the statement, for a checked
 * operand that only runs on some paths (`x ?? f(g(y))`, `x?.m(g(y))`,
 * `a && h(y).m()`): they belong to the operand, not ahead of the statement.
 * In a condition, check_node has already attached them inside the operand.
 */
export function take_allocations(operand: BaseNode, at: number, status: CheckStatus): BaseNode[] {
	return [...collect_allocations(operand, { take: true }), ...status.allocations.splice(at)];
}

/**
 * `value` with `temps` in a scope of their own: an `if` that always runs, its
 * arm holding them. They are built, and freed, only when the value is.
 */
export default function scope_lazy_value(value: BaseNode, temps: BaseNode[], type: Type): BaseNode {
	if (!temps.length) return value;
	const scoped = new IfElseNode(
		value.start,
		new ValueNode(value.start, "true"),
		lazy_arm(value, temps, type),
		undefined,
		type,
	);
	scoped.lazy_scope = true;
	return scoped;
}

/** The arm of a value `if` that yields `value`, building `temps` first. */
export function lazy_arm(value: BaseNode, temps: BaseNode[], type: Type): BranchNode {
	const result = new LetNode(value.start, value, type);
	if (temps.length) result.allocations = [...temps, ...(result.allocations ?? [])];
	return new BranchNode(value.start, [result]);
}
