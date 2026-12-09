import { call_returns_borrow } from "../../build_common/string_return_analysis.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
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
	const struct = status.structs.find(
		(s) => s.name === type.name && !s.is_simple_type && !s.is_generic,
	);
	return struct && !struct.is_class ? name : undefined;
}

/** The fix every such error suggests. */
export function element_copy_advice(type_name: string, accessor: string): string {
	return `'.${accessor}(...)' returns a copy of the element; borrow it first ('ref ${type_name} item = list.${accessor}(...)') and change that`;
}
