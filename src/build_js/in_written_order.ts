import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { expr, next_temp } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";

/**
 * Build a call whose arguments were written in another order than its
 * parameters (`f(b = g(), a = h())`). JS builds the checker's temporaries in
 * place, so the arguments that run something are evaluated first, in the order
 * written, and passed by name:
 *
 *   ((w1, w2) => f(w2, w1))(g(), h())
 *
 * `receiver` runs before them all; `build` gets the one to call through.
 */
export default function in_written_order(
	node: FunctionCallNode | AccessFunctionCallNode,
	receiver: BaseNode | undefined,
	status: BuildStatus,
	build: (receiver: BaseNode | undefined) => string,
): string {
	const order = node.written_order;
	if (!order) return build(receiver);
	const values_at = order.filter((i) => !node.ref_param_indices?.includes(i));
	const runs = values_at.filter((i) => !is_plain_value(node.params[i], status));
	if (!runs.length) return build(receiver);
	// A variable is read in its turn too: an earlier argument may write it.
	const moved = values_at.filter((i) => runs.includes(i) || is_variable(node.params[i]));
	if (moved.length === 1 && !receiver) return build(receiver);

	const names: string[] = [];
	const values: string[] = [];
	const named = (value: BaseNode): ValueNode => {
		const name = next_temp(status, "arg");
		names.push(name);
		values.push(expr(value, status));
		const type = (value as ValueNode).type;
		return new ValueNode(value.start, name, type);
	};
	const target = receiver && runs_call(receiver, status) ? named(receiver) : receiver;
	const params = node.params;
	const passed = [...params];
	for (const i of moved) passed[i] = named(params[i]);
	node.params = passed;
	try {
		const call = build(target);
		return `((${names.join(", ")}) => ${call})(${values.join(", ")})`;
	} finally {
		node.params = params;
	}
}

/** A literal or a variable: building it runs nothing. */
function is_plain_value(node: BaseNode, status: BuildStatus): boolean {
	return node.node_type === "value" && !status.allocations?.has((node as ValueNode).value);
}

function is_variable(node: BaseNode): boolean {
	return /^[A-Za-z_]/.test(String((node as ValueNode).value ?? ""));
}

/** Whether building `node` calls anything, through the temporaries it reads. */
function runs_call(node: BaseNode, status: BuildStatus): boolean {
	if (node.node_type === "func_call" || node.node_type === "access_func") return true;
	if (node.node_type === "value") return !is_plain_value(node, status);
	return child_nodes(node).some((child) => runs_call(child, status));
}
