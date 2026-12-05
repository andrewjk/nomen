import type BuildStatus from "../../build_c/BuildStatus.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import { emit_asm } from "./code_buffer.ts";
import { emit_var_load } from "./stack_var.ts";

/**
 * Emit the element pointer for an argument bound to a fixed-size array
 * parameter (`T[N]` or `ref T[N]` — both take the address of element 0),
 * when the argument's slot holds a pointer rather than the inline elements.
 * Returns false (emitting nothing) for every other argument.
 *
 * - A heap-materialized local (`heap_array_vars`, e.g. `var int[3] b = a`,
 *   which binds `a.copy()`): the slot holds the `Array_<T>` struct pointer,
 *   whose elements follow its 8-byte length header. Passing the struct
 *   pointer aliased the callee's element 0 with the length word.
 * - A fixed-array parameter (`function_array_params`, by value or `ref`)
 *   forwarded to a by-value one: the slot already holds the element
 *   pointer, which the value builder would pass by address.
 */
export function fixed_array_arg_kind(
	arg: BaseNode,
	callee_type: Type | undefined,
	is_ref: boolean,
	status: BuildStatus,
): "heap" | "param" | undefined {
	if (
		callee_type?.storage_kind !== "stack_array" ||
		callee_type.is_array_heap ||
		callee_type.is_view ||
		callee_type.elem
	) {
		return undefined;
	}
	if (arg.node_type !== "value") return undefined;
	const name = (arg as ValueNode).value;
	if (status.heap_array_vars?.has(name)) {
		return status.heap_nested_array_types?.has(name) ? undefined : "heap";
	}
	// A heap `Array<T>` value (a hoisted `Array.with(…)` argument filling an
	// `int[N]` constructor field): the same struct pointer.
	const decl_type =
		status.scoped_declarations?.findLast((d) => d.name === name)?.type ?? (arg as ValueNode).type;
	if (
		decl_type?.storage_kind === "heap_array" &&
		!decl_type.is_ref &&
		!decl_type.elem &&
		!decl_type.is_nullable &&
		!status.function_array_params?.has(name) &&
		!status.function_ref_params?.has(name)
	) {
		return "heap";
	}
	// A `ref T[N]` parameter's slot holds the element pointer too (a fixed-array
	// ref passes the address of element 0, not of the caller's slot).
	if (!is_ref && status.function_array_params?.has(name)) {
		return "param";
	}
	return undefined;
}

export default function emit_fixed_array_arg(
	arg: BaseNode,
	callee_type: Type | undefined,
	is_ref: boolean,
	status: BuildStatus,
): boolean {
	const kind = fixed_array_arg_kind(arg, callee_type, is_ref, status);
	if (!kind) return false;
	emit_var_load(status, "x0", (arg as ValueNode).value, 8);
	if (kind === "heap") emit_asm(status, `add x0, x0, #8\n`);
	return true;
}
