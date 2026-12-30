import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import RangeNode from "../nodes/RangeNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import check_type_and_value_match from "./utils/check_type_and_value_match.ts";
import { coercion_value } from "./utils/fold_int_constant.ts";
import { functions_named } from "./utils/functions_named.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";

export default function check_range_node(range: RangeNode, status: CheckStatus): boolean {
	let result = check_node(range.left_value, status) && check_node(range.right_value, status);
	if (!result) {
		return false;
	}

	const left_type = type_from_value_node(range.left_value, status);
	const right_type = type_from_value_node(range.right_value, status);

	if (left_type.name !== "int") {
		check_type_and_value_match(
			new Type("int"),
			left_type,
			coercion_value(range.left_value, status, new Type("int")),
			status,
			range.left_value.start,
			"range",
		);
	}
	if (right_type.name !== "int") {
		check_type_and_value_match(
			new Type("int"),
			right_type,
			coercion_value(range.right_value, status, new Type("int")),
			status,
			range.right_value.start,
			"range",
		);
	}

	// Set the range type
	range.type = new Type(left_type.name);
	range.type.is_array = true;

	// Compute length: right - left (or right - left + 1 for inclusive)
	// For literal values, compute statically
	const left_val = get_literal_value(range.left_value);
	const right_val = get_literal_value(range.right_value);
	if (left_val !== undefined && right_val !== undefined) {
		const length = right_val - left_val;
		range.type.length = new ValueNode(-1, length.toString(), new Type("int", true));
	} else {
		// Try to evaluate constant expressions
		const left_expr_val = evaluate_expression(range.left_value);
		const right_expr_val = evaluate_expression(range.right_value);
		if (left_expr_val !== undefined && right_expr_val !== undefined) {
			const length = right_expr_val - left_expr_val;
			range.type.length = new ValueNode(-1, length.toString(), new Type("int", true));
		} else if (
			left_type.name === "int" &&
			right_type.name === "int" &&
			status.arch !== "js" &&
			(range.is_array_value || is_array_value_context(status)) &&
			functions_named(status, "range_array").length > 0
		) {
			// A runtime-bound range used as an array VALUE (`return lo .. hi`,
			// `const b = lo .. n`): no backend can lay it out as a literal, so
			// it becomes a call to `System::range_array`, which allocates and
			// owns the result like any other `Array<int>`-returning call. JS (and a
			// program without System) keeps the range: JS builds it with `__range`.
			const call = new FunctionCallNode(range.start, "range_array");
			call.params = [range.left_value, range.right_value];
			for (const key of Object.keys(range)) delete (range as any)[key];
			Object.assign(range, call);
			Object.setPrototypeOf(range, Object.getPrototypeOf(call));
			return check_node(range, status);
		} else {
			// For non-constant expressions, create an operation node for the length
			const diff = new OperationNode(
				range.right_value.start,
				"-",
				range.right_value,
				range.left_value,
				new Type("int"),
			);
			range.type.length = diff;
		}
	}

	return true;
}

/** Whether the range being checked is an array value (its parent stores,
 *  returns or passes it) rather than a loop's iteration bounds. */
function is_array_value_context(status: CheckStatus): boolean {
	const parent = status.stack.at(-1);
	switch (parent?.node_type) {
		case "declare":
		case "assign":
		case "return":
		case "func_call":
		case "access":
		case "array":
			return true;
	}
	return false;
}

function get_literal_value(node: any): number | undefined {
	if (node.node_type === "value") {
		const n = parseInt((node as ValueNode).value);
		if (!isNaN(n)) return n;
	}
	if (node.node_type === "grouped") {
		return get_literal_value((node as any).value);
	}
	return undefined;
}

function evaluate_expression(node: any): number | undefined {
	if (node.node_type === "value") {
		const n = parseInt((node as ValueNode).value);
		if (!isNaN(n)) return n;
	}
	if (node.node_type === "grouped") {
		return evaluate_expression((node as any).value);
	}
	if (node.node_type === "op") {
		const op = node as OperationNode;
		const left = evaluate_expression(op.left_value);
		const right = evaluate_expression(op.right_value);
		if (left !== undefined && right !== undefined) {
			switch (op.op) {
				case "+":
					return left + right;
				case "-":
					return left - right;
				case "*":
					return left * right;
				case "/":
					// Integer division truncates toward zero, like C (-7 / 2 is -3).
					return right === 0 ? undefined : Math.trunc(left / right);
			}
		}
	}
	return undefined;
}
