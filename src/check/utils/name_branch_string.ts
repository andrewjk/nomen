import type BaseNode from "../../nodes/BaseNode.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import type IfElseNode from "../../nodes/IfElseNode.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { ungroup } from "./hoist_array_temp.ts";
import { clone_type } from "./tuple_struct.ts";

/**
 * A parenthesized `if`/`match`/`switch` yielding a string (`"x" + (if c ->
 * "two" else -> word(9))`) may hand back a string an arm made. Bind it to a
 * `_param_N` const, which owns it like any local, and read that instead: the
 * consumer would free nothing.
 */
export default function name_branch_string(node: GroupedNode, status: CheckStatus): void {
	const flow = node.value;
	if (flow.node_type !== "if" && flow.node_type !== "match" && flow.node_type !== "switch") return;
	const type = (flow as IfElseNode).return_type;
	const is_string = type?.name === "string" && !type.is_array && !type.is_nullable;
	const is_array = !!type?.is_array && type.storage_kind === "heap_array" && !type.is_ref;
	if ((!is_string && !is_array) || type.is_view) return;
	// A declaration or an assignment already owns its initializer's result.
	const owner = status.stack.at(-1) as
		| { node_type: string; value?: BaseNode; right_value?: BaseNode }
		| undefined;
	const initializer = owner?.node_type === "declare" ? owner.value : owner?.right_value;
	if (
		(owner?.node_type === "declare" || owner?.node_type === "assign") &&
		initializer &&
		ungroup(initializer) === flow
	) {
		become(node, flow);
		return;
	}
	const name = `_param_${status.var_name_counter.value++}`;
	status.allocations.push(
		new DeclarationNode(node.start, "private", "const", name, clone_type(type), flow),
	);
	const read = new ValueNode(node.start, name, clone_type(type));
	if (is_array) read.is_owned_chain_temp = true;
	// Read once, so a literal that keeps the string takes it over.
	else read.literal_last_use_move = true;
	become(node, read);
}

function become(node: BaseNode, other: BaseNode): void {
	for (const key of Object.keys(node)) delete (node as unknown as Record<string, unknown>)[key];
	Object.assign(node, other);
	Object.setPrototypeOf(node, Object.getPrototypeOf(other));
}
