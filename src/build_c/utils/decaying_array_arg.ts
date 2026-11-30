import { mono_type_name } from "../../build_common/mono_name.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type BuildStatus from "../BuildStatus.ts";
import c_function_name from "./c_function_name.ts";

/**
 * True when a `ref` argument of fixed-size (stack) array type is passed as
 * the array itself. A `ref T[N]` parameter is the element pointer `T *` (see
 * classify_param), and the argument — a C array (`T a[N]` local, `h.a`
 * field) or an array parameter that already decayed to `T *` — decays to
 * exactly that. `&a` is a pointer to the whole array (`T (*)[N]`): the same
 * address, but an incompatible pointer type (-Wincompatible-pointer-types),
 * and for an already-decayed parameter it would be the address of the
 * pointer itself.
 *
 * Excluded, keeping their existing lowering: nested arrays (heap outer
 * buffers of row pointers), nullable arrays, and locals the backend
 * materializes as a heap `struct Array_<T>*` despite their stack-array type
 * (`heap_array_vars`: a copy of an array parameter, a call result).
 */
export default function is_decaying_array_arg(
	arg: BaseNode,
	arg_type: Type | undefined,
	status: BuildStatus,
): boolean {
	if (!arg_type || arg_type.storage_kind !== "stack_array") return false;
	if (arg_type.elem || arg_type.is_nullable) return false;
	if (arg.node_type === "value") {
		const value = (arg as ValueNode).value;
		const name = c_function_name(value);
		if (
			status.heap_array_vars?.has(value) ||
			status.heap_array_vars?.has(name) ||
			status.heap_nested_array_types?.has(value) ||
			status.heap_nested_array_types?.has(name)
		) {
			return false;
		}
	}
	return true;
}

/**
 * The element pointer of a heap-materialized fixed-size array passed to a
 * `ref T[N]` parameter, or undefined when `arg` is not one. Such a local
 * (`heap_array_vars`: e.g. `var int[3] b = a`, which binds `a.copy()`) is a
 * `struct Array_<T>*` whose elements follow the struct header; the `T *`
 * parameter needs that element address, not `&b` (the address of the
 * pointer itself, which the callee would scribble over).
 */
export function heap_array_ref_arg(
	arg: BaseNode,
	arg_type: Type | undefined,
	status: BuildStatus,
): string | undefined {
	if (!arg_type || arg_type.elem || arg_type.is_nullable) return undefined;
	if (arg.node_type !== "value") return undefined;
	const value = (arg as ValueNode).value;
	const name = c_function_name(value);
	// A heap `Array<T>` value (a hoisted `Array.with(…)` argument, say) is
	// the same `struct Array_<T>*` shape.
	const heap_typed = arg_type.storage_kind === "heap_array" && !arg_type.is_ref;
	if (arg_type.storage_kind !== "stack_array" && !heap_typed) return undefined;
	if (!heap_typed && !status.heap_array_vars?.has(value) && !status.heap_array_vars?.has(name)) {
		return undefined;
	}
	if (status.heap_nested_array_types?.has(value) || status.heap_nested_array_types?.has(name)) {
		return undefined;
	}
	return `(void *)((char *)${name} + sizeof(struct Array_${mono_type_name(arg_type)}))`;
}
