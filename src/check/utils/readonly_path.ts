import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type_from_value_node from "./type_from_value_node.ts";

/** A `readonly` field on a written path, and the struct that declares it. */
export interface ReadonlySegment {
	field: string;
	struct_name: string;
	start: number;
}

/**
 * Whether the function being checked is a method of the struct named
 * `struct_name` — its body, an `extend`, or a monomorphized clone
 * (`func.scope` names the owner). Only those may write its readonly fields.
 */
export function inside_declaring_type(
	struct_name: string | undefined,
	status: CheckStatus,
): boolean {
	const enclosing_func = status.stack.findLast((n) => n.node_type === "func") as
		| FunctionNode
		| undefined;
	const owner = enclosing_func?.scope as { node_type?: string; name?: string } | undefined;
	return !!owner && owner.node_type === "struct" && owner.name === struct_name;
}

/**
 * The first `readonly` field (from the leaf toward the root) on the field
 * path `node` that the current function may not write: `obj.ro` and
 * `obj.ro.inner` both name `ro` outside its declaring type. A write to the
 * path — an assignment, a `ref` argument, or a mutating (`ref self`) call on
 * it — writes the readonly field's storage. The walk stops at a call
 * segment (`obj.ro.at(0)`): its result is a separate value.
 */
export function readonly_field_on_path(
	node: BaseNode,
	status: CheckStatus,
): ReadonlySegment | undefined {
	let cursor = node;
	while (cursor.node_type === "access") {
		const access = cursor as AccessNode;
		if (access.access.node_type !== "access_field") return undefined;
		const field_access = access.access as AccessFieldNode;
		const target_type = type_from_value_node(access.target, status);
		const struct = status.structs.findLast((s) => s.name === target_type.name);
		const field = struct?.fields.find((f) => f.name === field_access.name);
		if (field?.is_readonly && !inside_declaring_type(struct?.name, status)) {
			return { field: field.name, struct_name: struct!.name, start: field_access.start };
		}
		cursor = access.target;
	}
	return undefined;
}
