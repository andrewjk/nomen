import type BuildStatus from "../build_c/BuildStatus.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { clone_type } from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import type GroupedNode from "../nodes/GroupedNode.ts";
import type Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { branch_values_all_non_null, is_branch_expression } from "./branching_join.ts";
import { is_nullable_flagged_type } from "./nullable_scalar.ts";
import { is_nullable_enum_with_data } from "./nullable_struct.ts";

/**
 * The branching expression in `value` when it fills a nullable slot whose null
 * is a separate flag (`int?`, `Point?`) and an arm can be null: each arm has
 * to set the flag along with the value.
 */
export function nullable_branch_join(
	type: Type | undefined,
	value: BaseNode | null | undefined,
	status: BuildStatus,
): BaseNode | undefined {
	if (!value || !type?.is_nullable) return undefined;
	let inner = value;
	while (inner.node_type === "grouped") inner = (inner as GroupedNode).value;
	if (!is_branch_expression(inner)) return undefined;
	if (!is_nullable_flagged_type(type, status) && !is_nullable_enum_with_data(type, status)) {
		return undefined;
	}
	return branch_values_all_non_null(inner, type_from_value_node) ? undefined : inner;
}

/**
 * `const T? r = if c -> v else -> null` as `var T? r = null` and `r = if …`:
 * assignment is where the arms' flags are joined.
 */
export function split_nullable_join(
	node: DeclarationNode,
	join: BaseNode,
): [DeclarationNode, AssignmentNode] {
	const declaration = Object.assign(Object.create(Object.getPrototypeOf(node)), node, {
		value: null_value(node.start, node.type),
	}) as DeclarationNode;
	return [declaration, join_store(node.start, node.name, node.type, join)];
}

/** `return if …` as the two statements above on a new local, and its name. */
export function returned_nullable_join(
	start: number,
	type: Type,
	join: BaseNode,
	status: BuildStatus,
): { statements: [DeclarationNode, AssignmentNode]; value: ValueNode } {
	status.label_counter = (status.label_counter ?? 0) + 1;
	const name = `_ret_join_${status.label_counter}`;
	const node = new DeclarationNode(start, "private", "var", name, clone_type(type), join);
	const value = new ValueNode(start, name);
	value.type = node.type;
	return { statements: split_nullable_join(node, join), value };
}

function null_value(start: number, type: Type): ValueNode {
	const value = new ValueNode(start, "null");
	value.type = type;
	return value;
}

function join_store(start: number, name: string, type: Type, join: BaseNode): AssignmentNode {
	const target = new ValueNode(start, name);
	target.type = type;
	return new AssignmentNode(start, target, join);
}
