import { has_null_chain } from "../../build_common/null_chain.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * Whether a checked value that a binding or field takes MAY BE NULL: a `null`
 * literal, or a nullable value produced by a call (`find(id)`,
 * `grid.at_or_null(i)`) or a `?.` chain — read only after a `!= null` guard
 * or through `??` / `?.`, exactly like a nullable parameter.
 */
export function value_may_be_null(value: BaseNode, status: CheckStatus): boolean {
	if (value.node_type === "value") {
		const name = (value as ValueNode).value;
		if (name === "null") return true;
		// A copy of a may-be-null binding may be null too.
		return !!status.values.findLast((v) => v.name === name)?.is_null;
	}
	const is_call =
		value.node_type === "func_call" ||
		value.node_type === "null_access" ||
		(value.node_type === "access" && (value as AccessNode).access.node_type === "access_func") ||
		// A read after a `?.` hop (`a?.b.c`) is null whenever the chain is.
		(value.node_type === "access" && has_null_chain((value as AccessNode).target));
	if (!is_call) return false;
	// The PRODUCER's type decides: `var string? s = own.copy()` never holds
	// null, whatever the declared type allows.
	const t = type_from_value_node(value, status);
	return !!t && (!!t.is_nullable_array || (!!t.is_nullable && !t.is_array));
}

/**
 * After a branch: a variable or path may be null when it may be on ANY arm
 * that reaches the code after it (pass the parent for a path that skips every
 * arm). A guard that always exits contributes nothing, so
 * `if x == null { return }` leaves `x` non-null.
 */
export function merge_null_state(status: CheckStatus, arms: CheckStatus[]): void {
	if (arms.length === 0) return;
	const paths = new Set<string>();
	for (const arm of arms) for (const path of arm.null_paths ?? []) paths.add(path);
	for (const [i, value] of status.values.entries()) {
		const states = arms.map((a) => a.values[i].is_null);
		value.is_null = states.some(Boolean) ? true : states[0];
	}
	status.null_paths = paths.size > 0 ? paths : undefined;
}
