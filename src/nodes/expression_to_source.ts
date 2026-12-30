import type AccessFieldNode from "./AccessFieldNode.ts";
import type AccessFunctionCallNode from "./AccessFunctionCallNode.ts";
import type AccessNode from "./AccessNode.ts";
import type BaseNode from "./BaseNode.ts";
import type CastNode from "./CastNode.ts";
import type FunctionCallNode from "./FunctionCallNode.ts";
import type GroupedNode from "./GroupedNode.ts";
import type OperationNode from "./OperationNode.ts";
import type ValueNode from "./ValueNode.ts";

/** How tightly each operator that a constraint may use binds. */
const PRECEDENCE: Partial<Record<OperationNode["op"], number>> = {
	"||": 1,
	"&&": 2,
	"<": 3,
	"<=": 3,
	">": 3,
	">=": 3,
	"==": 3,
	"!=": 3,
	"+": 4,
	"-": 4,
	"*": 5,
	"/": 5,
	"%": 5,
};

/** Render a constraint expression AST back to a source-like string. */
export function expression_to_source(node: BaseNode | null | undefined): string {
	if (!node) return "";
	if (node.node_type === "value") return (node as ValueNode).value;
	if (node.node_type === "grouped") return `(${expression_to_source((node as GroupedNode).value)})`;
	if (node.node_type === "func_call") return call_source(node as FunctionCallNode);
	if (node.node_type === "access") {
		const access = node as AccessNode;
		const target = expression_to_source(access.target);
		if (access.access.node_type === "access_field") {
			const name = (access.access as AccessFieldNode).name;
			return target ? `${target}.${name}` : name;
		}
		if (access.access.node_type === "access_func") {
			const call = call_source(access.access as AccessFunctionCallNode);
			return target ? `${target}.${call}` : call;
		}
		return target;
	}
	if (node.node_type === "cast") {
		const { value, target_type } = node as CastNode;
		return `${expression_to_source(value)} as ${target_type.name}`;
	}
	if (node.node_type === "op") {
		const { op, left_value, right_value } = node as OperationNode;
		if (op === "!") return `!${expression_to_source(right_value)}`;
		if (op === "u-") return `-${expression_to_source(right_value)}`;
		// (The parser drops a constraint's parentheses, so put back the ones that count.)
		const own = PRECEDENCE[op] ?? 6;
		const side = (value: BaseNode, is_right: boolean): string => {
			const text = expression_to_source(value);
			if (value?.node_type === "cast") return `(${text})`;
			if (value?.node_type !== "op") return text;
			const inner = PRECEDENCE[(value as OperationNode).op] ?? 6;
			const joins = op === "&&" || op === "||";
			return inner < own || (inner === own && is_right && !joins) ? `(${text})` : text;
		};
		return `${side(left_value, false)} ${op} ${side(right_value, true)}`;
	}
	return "";
}

function call_source(call: FunctionCallNode | AccessFunctionCallNode): string {
	return `${call.name}(${(call.params ?? []).map(expression_to_source).join(", ")})`;
}
