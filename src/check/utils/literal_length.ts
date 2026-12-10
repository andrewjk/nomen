import type BaseNode from "../../nodes/BaseNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type_from_value_node from "./type_from_value_node.ts";

/** The literal element count of a fixed-size (non-nested) array type. */
export function literal_array_length(t: Type | undefined): number | undefined {
	if (!t?.is_array || t.elem || t.length?.node_type !== "value") return undefined;
	const value = (t.length as ValueNode).value;
	return /^\d+$/.test(value) ? Number(value) : undefined;
}

/**
 * The literal length of the array an expression names, for evaluating a
 * return contract's `out.length == self.length + other.length` at a call
 * site. Call arguments are usually hoisted into `_param_N` temps typed
 * without a length, so a bare name is read through its hoist's initializer.
 */
export function literal_length_of(
	node: BaseNode | undefined,
	status: CheckStatus,
): number | undefined {
	let n = node;
	let seen = 0;
	while (n?.node_type === "value" && seen++ < 8) {
		const direct = literal_array_length(type_from_value_node(n, status));
		if (direct !== undefined) return direct;
		const name = (n as ValueNode).value;
		const hoisted = status.allocations.findLast((d) => d.name === name)?.value;
		if (!hoisted) return undefined;
		n = hoisted;
	}
	return n ? literal_array_length(type_from_value_node(n, status)) : undefined;
}
