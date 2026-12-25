import add_error from "../../add_error.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { expression_to_source } from "../../nodes/expression_to_source.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import OperationNode, { type Operator } from "../../nodes/OperationNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import parse_expression from "../parse_expression.ts";
import type ParseStatus from "../ParseStatus.ts";

const OPPOSITE: Partial<Record<Operator, Operator>> = {
	"<": ">=",
	"<=": ">",
	">": "<=",
	">=": "<",
	"==": "!=",
	"!=": "==",
};

/** The expression after the `:` of a parameter, field or variable. */
export default function parse_constraint(
	status: ParseStatus,
	allow_assignment?: boolean,
): BaseNode | undefined {
	return usable_constraint(parse_expression(status, allow_assignment), status);
}

/**
 * The constraint in the form the checker proves: no parentheses, and each `!`
 * moved into the comparison it negates. Reports one that uses anything the
 * checker could never decide, whatever the value is, and drops it.
 */
export function usable_constraint(constraint: BaseNode, status: ParseStatus): BaseNode | undefined {
	if (!constraint) return constraint;
	const part = undecidable_part(constraint, true);
	if (!part) return simplify(constraint, false);
	add_error(
		status,
		"constraint_not_supported",
		`Constraint can't be checked at compile time: ${expression_to_source(part) || "this expression"}\n  A constraint can use comparisons, '&&', '||', '!', '+', '-', '*' and '/' --> check anything else in the code that needs it`,
		part.start,
	);
	return undefined;
}

/**
 * The first part of `node` that the checker has no rule for. `is_term` is for
 * a condition of its own: the whole constraint, or a side of `&&` or `||`.
 */
function undecidable_part(node: BaseNode, is_term: boolean): BaseNode | undefined {
	switch (node?.node_type) {
		case "grouped":
			return undecidable_part((node as GroupedNode).value, is_term);
		case "value":
			return undefined;
		case "access": {
			// (Nothing records whether a field that is a bool is true.)
			if (is_term) return node;
			const { target, access } = node as AccessNode;
			if (access.node_type === "access_func") {
				if ((access as AccessFunctionCallNode).params?.length) return node;
			} else if (access.node_type !== "access_field") return node;
			return undecidable_part(target, false);
		}
		case "op": {
			const { op, left_value, right_value } = node as OperationNode;
			if (op === "&&" || op === "||") {
				if (!is_term) return node;
				return undecidable_part(left_value, true) ?? undecidable_part(right_value, true);
			}
			if (op === "!") return is_term ? undecidable_part(right_value, true) : node;
			if (OPPOSITE[op]) {
				const sides = [without_groups(left_value), without_groups(right_value)];
				const is = (...names: string[]) =>
					sides.some((s) => s?.node_type === "value" && names.includes((s as ValueNode).value));
				const reads_field = sides.some((s) => s?.node_type === "access");
				if (!is_term || is("null") || (is("true", "false") && reads_field)) return node;
			} else if (op !== "+" && op !== "-" && op !== "*" && op !== "/") return node;
			return undecidable_part(left_value, false) ?? undecidable_part(right_value, false);
		}
		default:
			return node;
	}
}

function without_groups(node: BaseNode): BaseNode {
	while (node?.node_type === "grouped") node = (node as GroupedNode).value;
	return node;
}

function simplify(node: BaseNode, negate: boolean): BaseNode {
	node = without_groups(node);
	if (node?.node_type === "op") {
		const op = node as OperationNode;
		if (op.op === "!") return simplify(op.right_value, !negate);
		const joins = op.op === "&&" || op.op === "||";
		op.left_value = simplify(op.left_value, joins && negate);
		op.right_value = simplify(op.right_value, joins && negate);
		if (negate && joins) op.op = op.op === "&&" ? "||" : "&&";
		else if (negate) op.op = OPPOSITE[op.op] ?? op.op;
		return op;
	}
	if (!negate) return node;
	return new OperationNode(
		node.start,
		"==",
		node,
		new ValueNode(node.start, "false", new Type("bool")),
	);
}
