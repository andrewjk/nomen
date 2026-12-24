import { is_branch_expression } from "../../build_common/branching_join.ts";
import { collect_expression_branch_values } from "../../build_common/string_return_analysis.ts";
import { is_float_type, is_int_type } from "../../built_in_types.ts";
import { is_int_literal, parse_int_literal_bigint } from "../../int_literal.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type ReturningNode from "../../nodes/ReturningNode.ts";
import Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import { fits_int_type } from "./fold_int_constant.ts";
import { ungroup } from "./hoist_array_temp.ts";

/** Whether `node` is a bare number that `type` can hold. */
function literal_fits(node: BaseNode, type: Type): boolean {
	const literal = node.node_type === "value" ? (node as ValueNode).value : undefined;
	if (typeof literal !== "string") return false;
	if (is_int_type(type.name) && is_int_literal(literal)) {
		const value = parse_int_literal_bigint(literal);
		return value !== null && fits_int_type(value, type.name);
	}
	return is_float_type(type.name) && /^[+-]?\d[\d_]*\.\d[\d_]*$/.test(literal);
}

/**
 * Give a bare number, or an inline `if`, `match` or `switch` whose arms are
 * all bare numbers, the numeric type of the place it's used in, as a typed
 * declaration gives its literal. Returns whether it did: not for any other
 * value, or for a number the type can't hold.
 */
export function lift_literals(node: BaseNode, type: Type | undefined): boolean {
	if (!type?.name || type.is_array || type.is_nullable || type.is_ref || type.is_view) return false;
	const value = ungroup(node);
	const literals = is_branch_expression(value)
		? (collect_expression_branch_values(value) as BaseNode[])
		: [value];
	if (literals.length === 0 || !literals.every((l) => literal_fits(l, type))) return false;
	for (const literal of literals) (literal as ValueNode).type = new Type(type.name, true);
	if (is_branch_expression(value)) (value as ReturningNode).return_type = new Type(type.name, true);
	return true;
}

/** `lift_literals` for an inline `if`, `match` or `switch` only: the type
 *  check already takes a bare number that fits. */
export function lift_literal_arms(node: BaseNode, type: Type | undefined): void {
	if (is_branch_expression(ungroup(node))) lift_literals(node, type);
}

/** Whether `node` is a bare integer, or a choice with one in an arm. */
export function holds_literal(node: BaseNode): boolean {
	const value = ungroup(node);
	const values = is_branch_expression(value)
		? (collect_expression_branch_values(value) as BaseNode[])
		: [value];
	return values.some((v) => v.node_type === "value" && is_int_literal((v as ValueNode).value));
}
