import { call_returns_borrow } from "../../build_common/string_return_analysis.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * When `node` is a `ref out` accessor call that hands a value-struct element
 * back by value (`l.at(0)` on a `List<Point>`), the accessor's name. Writing
 * through it would change the copy, not the element. An array's `at` is the
 * element itself, and a class element is a shared reference: neither counts.
 */
export function element_copy_accessor(node: BaseNode, status: CheckStatus): string | undefined {
	if (node.node_type !== "access") return undefined;
	const access = node as AccessNode;
	if (access.access.node_type !== "access_func") return undefined;
	const call = access.access as AccessFunctionCallNode;
	if (!call_returns_borrow(call)) return undefined;
	const name = call.name;
	const container = type_from_value_node(access.target, status);
	if (!container?.name || container.is_array || container.name === "string") return undefined;
	const type = type_from_value_node(node, status);
	if (!type?.name || type.is_array || type.is_ref || type.is_pointer || type.is_view) {
		return undefined;
	}
	const struct = structs_named(status.structs, type.name).find(
		(s) => !s.is_simple_type && !s.is_generic,
	);
	return struct && !struct.is_class ? name : undefined;
}

/** The fix every such error suggests. */
export function element_copy_advice(type_name: string, accessor: string): string {
	return `'.${accessor}(...)' returns a copy of the element; borrow it first ('ref ${type_name} item = list.${accessor}(...)') and change that`;
}

/**
 * When `node` is a `ref out` accessor call on a struct container
 * (`xs.at(i)` on a List, `buf.load(i)` on a Buffer, `m.get(k)` on a Map),
 * the call and the container's struct. The backends hand such an element
 * back by value, so it can't be written through (assigned to, or passed by
 * `ref`); the container's `set` stores it instead. An array's `at` is the
 * element itself and is not included.
 */
export function container_accessor_call(
	node: BaseNode,
	status: CheckStatus,
): { call: AccessFunctionCallNode; struct: StructNode } | undefined {
	if (node.node_type !== "access") return undefined;
	const access = node as AccessNode;
	if (access.access.node_type !== "access_func") return undefined;
	if (!call_returns_borrow(node)) return undefined;
	const container = type_from_value_node(access.target, status);
	if (!container?.name || container.is_array || container.is_view) return undefined;
	if (container.name === "string") return undefined;
	// The generic declaration (`Buffer` for a `Buffer<int>`) carries the
	// same method signatures as its monomorphizations.
	const struct = structs_named(status.structs, container.name).at(0);
	if (!struct || struct.is_class) return undefined;
	return { call: access.access as AccessFunctionCallNode, struct };
}

/**
 * The container's `set` that stores what `call` reads: a method named `set`
 * taking the accessor's arguments plus the value.
 */
export function matching_set_method(
	call: AccessFunctionCallNode,
	struct: StructNode,
): FunctionNode | undefined {
	return struct.functions.find(
		(f) =>
			f.name === "set" &&
			f.params.filter((p) => !p.is_self_param).length === call.params.length + 1,
	);
}
