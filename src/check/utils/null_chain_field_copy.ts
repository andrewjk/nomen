import { has_null_chain, is_generic_unwrap_chain } from "../../build_common/null_chain.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type NullAccessNode from "../../nodes/NullAccessNode.ts";
import Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import { is_owning_struct_type_requiring_move } from "./ownership.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * The error for binding or assigning a null chain that ends in an owning
 * struct field (`const q = h?.p`): like the plain `h.p`, it would copy the
 * field's bytes out, and both the copy and `h` would free them. The
 * generic-unwrap chain (`<_unwrap_N>?.value`) is a view of its temp, and
 * strings are deep-copied by the chain itself.
 */
export default function null_chain_field_copy_error(
	value: BaseNode | undefined,
	status: CheckStatus,
): string | undefined {
	if (!value || is_generic_unwrap_chain(value)) return undefined;
	let field: string | undefined;
	if (value.node_type === "null_access") {
		const na = value as NullAccessNode;
		if (na.access?.node_type === "access_field") field = (na.access as AccessFieldNode).name;
	} else if (value.node_type === "access") {
		const an = value as AccessNode;
		if (an.access.node_type === "access_field" && has_null_chain(an.target)) {
			field = (an.access as AccessFieldNode).name;
		}
	}
	if (!field) return undefined;
	const chain_type = type_from_value_node(value, status);
	if (!chain_type.name || chain_type.name === "string" || chain_type.is_array) return undefined;
	if (chain_type.is_ref || chain_type.is_view) return undefined;
	const plain = new Type(chain_type.name);
	plain.type_args = chain_type.type_args;
	if (!is_owning_struct_type_requiring_move(plain, status)) return undefined;
	return `cannot copy '${chain_type.name}' out of field '${field}' by value — it owns heap resources; use ?.copy()`;
}
