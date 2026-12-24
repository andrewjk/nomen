import type ParameterNode from "../../nodes/ParameterNode.ts";

/**
 * A `mv T[]` parameter without a length takes over a buffer of any length:
 * it is the dynamic `Array<T>`, as an unsized array field is. (A borrowed
 * `T[]` parameter stays the caller's element pointer.)
 */
export default function own_array_param(param: ParameterNode): void {
	const { type } = param;
	if (
		param.is_moved &&
		!param.is_variadic &&
		type.storage_kind === "stack_array" &&
		!type.length &&
		!type.elem &&
		!type.is_ref
	) {
		type.storage_kind = "heap_array";
	}
}
