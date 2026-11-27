import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import { try_parse_generic_args } from "./parse_expression.ts";
import parse_function_call_parameter from "./parse_function_call_parameter.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import consume from "./utils/consume.ts";
import expect from "./utils/expect.ts";
import get_index from "./utils/get_index.ts";
import peek_current from "./utils/peek_current.ts";

export default function parse_access(
	target_name: string,
	status: ParseStatus,
): AccessFieldNode | AccessFunctionCallNode {
	const start = get_index(status);
	const name = consume(status);

	// `value.method<int>(...)`: written type arguments for a generic method.
	// Only a `<...>` closing right before `(` counts — anything else keeps
	// the comparison reading (`a.len < b`).
	const type_args =
		peek_current(status) === "<" ? try_parse_generic_args(status, name, true) : null;

	if (peek_current(status) === "(") {
		accept("(", status);
		const func = new AccessFunctionCallNode(start, name);
		if (type_args) func.type_args = type_args;
		if (peek_current(status) !== ")") {
			parse_function_call_parameter(func, status);
		}
		expect(")", status);
		return func;
	} else {
		return new AccessFieldNode(start, name);
	}
}
