import add_error from "../../add_error.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * Whether `target` is a `ref int[]` or `ref Array<int>` parameter, about to be
 * given a whole new array (`s = [9]`, `mv s swap [9]`). The parameter reaches
 * the caller's elements, not the caller's variable. Reports the error.
 */
export function replaces_ref_array(target: BaseNode | undefined, status: CheckStatus): boolean {
	if (target?.node_type !== "value") return false;
	const name = (target as ValueNode).value;
	const sv = status.values.findLast((v) => v.name === name);
	const type = sv?.type;
	if (!sv?.is_param || !type?.is_array || !type.is_ref || type.is_view) return false;
	if (type.storage_kind === "stack_array" && (type.length?.start ?? -1) >= 0) return false;
	add_error(
		status,
		"ref_array_replaced",
		`'${name}' can't be given a whole new array: a 'ref' array parameter only reaches the caller's elements --> ` +
			`set them one at a time ('${name}.set(i, value)'), take a fixed-size 'ref ${type.name}[N]', or return the new array`,
		target.start,
	);
	return true;
}
