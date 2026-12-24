import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import parse_expression from "./parse_expression.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import { mark_moved_unwrap } from "./utils/mark_moved.ts";
import peek_current from "./utils/peek_current.ts";
import peek_next from "./utils/peek_next.ts";

export default function parse_function_call_parameter(
	node: FunctionCallNode | AccessFunctionCallNode,
	status: ParseStatus,
) {
	// A named argument: `name = value`. Assignment is a statement, so an `=`
	// right after a bare name inside a call's parentheses always names the
	// parameter.
	let param_name: string | undefined;
	const current = peek_current(status);
	if (current && /^[A-Za-z_][A-Za-z0-9_]*$/.test(current) && peek_next(status) === "=") {
		param_name = current;
		status.i += 2;
	}
	const is_ref = accept("ref", status);
	const is_move = accept("mv", status);
	const param = parse_expression(status);
	node.params.push(param);
	const param_index = node.params.length - 1;
	if (param_name !== undefined) {
		if (!node.param_names) node.param_names = [];
		node.param_names[param_index] = param_name;
	}
	if (is_ref) {
		if (!node.ref_param_indices) node.ref_param_indices = [];
		node.ref_param_indices.push(param_index);
	}
	if (is_move && !mark_moved_unwrap(param)) {
		if (!node.move_param_indices) node.move_param_indices = [];
		node.move_param_indices.push(param_index);
	}
	if (peek_current(status) === "swap") {
		accept("swap", status);
		if (!node.swap_params) node.swap_params = new Map();
		const swap_expr = parse_expression(status);
		node.swap_params.set(param_index, swap_expr);
	}

	if (accept(",", status)) {
		if (peek_current(status) === ")") {
			return;
		}
		parse_function_call_parameter(node, status);
	}
}
