import { array_row_type } from "../check/utils/array_row_types.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import { has_copy_protocol } from "./copy_protocol.ts";
import { call_returns_borrow } from "./string_return_analysis.ts";
import { structs_named } from "./structs_named.ts";

/**
 * The value struct whose own `copy()` deep-copies an `Array<T>` element of
 * type `name`, or undefined when the element byte-copies. Only its deep-copy
 * method counts: the synthesized `copy` or a `Copyable` conformer's own.
 * `Array.copy()` calls it per element (`T_HAS_COPY` / `T_copy` in the
 * library body, and the backends' inline nested-row copies).
 */
export function element_copy_struct(
	name: string | undefined,
	structs: StructNode[],
): StructNode | undefined {
	if (!name) return undefined;
	// A nested array's row (`Array_Rec` in `Array_Array_Rec`) is a buffer
	// pointer; its copy ABI differs from a value struct's (row-T copy is
	// docs/ARRAY_NESTED_MONO.md step 2 — nested `copy()` lowers inline).
	if (array_row_type(name)) return undefined;
	const st = structs_named(structs, name).find(
		(s) => !s.is_class && !s.is_simple_type && !s.is_generic,
	);
	if (!st) return undefined;
	return has_copy_protocol(st) ? st : undefined;
}

/** True for a call whose result is a fresh heap array it hands to the
 *  caller: any call (method or free function, library or user) whose
 *  resolved return type is an array, other than a `ref out` borrow or a
 *  view. `xs.copy()`, `xs + ys` / `xs * n` (lowered to `add` / `mul`),
 *  `Array.with(v, n)` and `List.to_array()` are library instances. A plain
 *  `out` result is owned, elements included (fresh strings, rows, and
 *  struct copies), so its cleanup destroys them like a literal-built
 *  array's. The rule is the return type, not the method's name. */
export function returns_owned_array(node: BaseNode | undefined): boolean {
	if (!node) return false;
	let call: (BaseNode & { resolved_function?: FunctionNode }) | undefined;
	if (node.node_type === "func_call") call = node as FunctionCallNode;
	if (node.node_type === "access") {
		const af = (node as AccessNode).access;
		if (af.node_type === "access_func") call = af as AccessFunctionCallNode;
	}
	const return_type = call?.resolved_function?.return_type;
	if (!return_type || return_type.is_view || return_type.is_ref) return false;
	if (!return_type.is_array && return_type.storage_kind !== "heap_array") return false;
	return !call_returns_borrow(node);
}

/**
 * True for a data-enum binding read out of an array slot
 * (`const t = xs.at(i)`, a `for t of xs` iterator): the slot keeps owning
 * the payloads, so the binding is a borrow — its scope exit frees nothing.
 */
export function is_enum_element_read(
	decl: { type?: { name?: string; is_array?: boolean }; value?: BaseNode },
	enums: { name: string; has_associated_data?: boolean }[],
): boolean {
	if (!decl.type?.name || decl.type.is_array) return false;
	if (!enums.some((e) => e.name === decl.type!.name && e.has_associated_data)) return false;
	return is_array_element_read_value(decl.value) || is_local_field_read(decl.value);
}

/** A field read off a named local (`const r = holder.r`, or a destructured
 *  `_tuple_dst_N._1`): the struct keeps owning the field and frees it. */
function is_local_field_read(value: BaseNode | undefined): boolean {
	if (!value || value.node_type !== "access") return false;
	const access = value as AccessNode;
	return access.access.node_type === "access_field" && access.target.node_type === "value";
}

/** Whether `value` reads an element of an array in place (`arr.at(i)`,
 *  `arr.first()`, … — any `ref out` accessor): the result borrows the
 *  array's slot. */
export function is_array_element_read_value(value: BaseNode | undefined): boolean {
	if (!value || value.node_type !== "access") return false;
	if (!call_returns_borrow(value)) return false;
	const target_type = ((value as AccessNode).target as { type?: { is_array?: boolean } }).type;
	return !!target_type?.is_array;
}
