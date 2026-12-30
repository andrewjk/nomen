import add_error from "../../add_error.ts";
import { structs_named } from "../../build_common/structs_named.ts";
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
 * Whether the function being checked is a method of `struct` — its body, an
 * `extend` in its own package, or a monomorphized clone (`func.scope` names the owner; one
 * instance's method may write another's, as `copy` does). Only those may write
 * its readonly fields.
 */
export function inside_declaring_type(
	struct: { name?: string; generic_name?: string } | undefined,
	status: CheckStatus,
): boolean {
	const enclosing_func = status.stack.findLast((n) => n.node_type === "func") as
		| FunctionNode
		| undefined;
	const owner = enclosing_func?.scope as
		| { node_type?: string; name?: string; generic_name?: string }
		| undefined;
	if (!struct || owner?.node_type !== "struct" || enclosing_func?.is_extension) return false;
	return (owner.generic_name ?? owner.name) === (struct.generic_name ?? struct.name);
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
		const struct = structs_named(status.structs, target_type.name).at(-1);
		const field = struct?.fields.find((f) => f.name === field_access.name);
		if (field?.is_readonly && !inside_declaring_type(struct, status)) {
			return { field: field.name, struct_name: struct!.name, start: field_access.start };
		}
		cursor = access.target;
	}
	return undefined;
}

/** `mv place swap value` writes `place`: an error for a `const` field, or a readonly one. */
export function reject_swapped_field(place: BaseNode, status: CheckStatus, start: number): void {
	if (place.node_type !== "access") return;
	const { target, access } = place as AccessNode;
	if (access.node_type !== "access_field") return;
	const { name } = access as AccessFieldNode;
	const owner = type_from_value_node(target, status);
	const field = status.structs
		.findLast((s) => s.name === owner.name)
		?.fields.find((f) => f.name === name);
	if (field?.declaration === "const" && !field.is_view_keyword) {
		add_error(status, "cannot_assign_const", `Cannot assign to const field: ${name}`, start);
		return;
	}
	const readonly_segment = readonly_field_on_path(place, status);
	if (!readonly_segment) return;
	add_error(
		status,
		"cannot_assign_readonly",
		`Cannot assign to readonly field '${readonly_segment.field}' from outside ${readonly_segment.struct_name}`,
		start,
	);
}
