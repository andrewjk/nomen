import { has_copy_protocol } from "../../build_common/copy_protocol.ts";
import { mono_type_name } from "../../build_common/mono_name.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import built_in_types from "../../built_in_types.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type Type from "../../nodes/Type.ts";
import { element_slot_load } from "../check_declaration_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import { is_owning_struct_type_requiring_move, struct_owns_non_string_heap } from "./ownership.ts";
import type_from_value_node from "./type_from_value_node.ts";

/** Array reads that hand back a bitwise image of the slot itself. (The
 *  bounds-checked `at_or*` accessors keep their own conventions.) */
const ELEMENT_READS = new Set(["at", "first", "at_end"]);

/**
 * The error for binding `value` (of `type`) as a new owner when it is an
 * element read of an owning `mv` struct out of an array, or undefined when
 * it is not one. The read is a bitwise image of the slot, so an owner built
 * from it would share the element's heap state (and free it a second time
 * at scope exit). The language never copies such a value silently: the
 * caller spells `.copy()`.
 */
export function element_read_owner_error(
	value: BaseNode | undefined,
	type: Type | undefined,
	status: CheckStatus,
	binding = false,
): string | undefined {
	const struct = owning_element_read_struct(value, type, status);
	if (!struct) {
		// A `List`/`Map` read (`l.at(0)`, `m.get_or_panic(k)`) deep-copies
		// through `Buffer.load`: the copy is real, but it must be spelled
		// too — or the slot bound in place with `ref`.
		const container = owning_container_read(value, type, status);
		if (!container) return undefined;
		const owner = owning_mv_struct(type!, status);
		const has_copy = !!owner?.functions.some((f) => f.name === "copy");
		const ref_hint = "bind the element in place with 'ref'";
		const fix = has_copy
			? binding
				? `${ref_hint}, or use .copy()`
				: "use .copy()"
			: `it has no copy() — ${binding ? ref_hint : "read its fields in place"}`;
		return `cannot copy '${type!.name}' out of a ${container} by value — it owns heap resources; ${fix}`;
	}
	const has_copy = struct.functions.some((f) => f.name === "copy");
	return has_copy
		? `cannot copy '${type!.name}' out of an array by value — it owns heap resources; ${binding ? "read its fields in place, or " : ""}use .copy()`
		: `cannot copy '${type!.name}' out of an array by value — it owns heap resources and has no copy(); read its fields in place`;
}

/**
 * Whether an internal receiver temp over `value` (`a.at(0).m.get(...)`)
 * needs a deep copy: the same element reads `element_read_owner_error`
 * rejects for user bindings, where the struct has a `copy()` to call.
 */
export function element_read_needs_copy(
	value: BaseNode | undefined,
	type: Type | undefined,
	status: CheckStatus,
): boolean {
	const struct = owning_element_read_struct(value, type, status);
	return has_copy_protocol(struct);
}

/**
 * Whether `value` is an element read of an owning `mv` struct out of an
 * array: a borrow of the slot. A chained read through it
 * (`a.at(0).m.get_or(...)`, `a.at(0).m.copy()`) reads the element in place
 * rather than through an owning temp.
 */
export function is_array_element_borrow(
	value: BaseNode | undefined,
	type: Type | undefined,
	status: CheckStatus,
): boolean {
	return !!owning_element_read_struct(value, type, status);
}

/**
 * The container kind (`List`, `Map`) when `value` is a slot-borrowable
 * element read (`l.at(i)`, `m.get_or_panic(k)`) of an owning `mv` struct.
 */
function owning_container_read(
	value: BaseNode | undefined,
	type: Type | undefined,
	status: CheckStatus,
): string | undefined {
	if (!value || !type?.name) return undefined;
	if (type.is_array || type.is_nullable || type.is_view || type.is_ref) return undefined;
	const call = element_slot_load(value, status);
	if (!call || call.owned_return || call.is_element_slot_load) return undefined;
	if (!owning_mv_struct(type, status)) return undefined;
	const target_type = type_from_value_node((value as AccessNode).target, status);
	return target_type.name?.split("_")[0] || "container";
}

function owning_mv_struct(type: Type, status: CheckStatus) {
	if (built_in_types.includes(type.name)) return undefined;
	if (!is_owning_struct_type_requiring_move(type, status)) return undefined;
	const struct_name = type.type_args?.length ? mono_type_name(type) : type.name;
	const struct = structs_named(status.structs, struct_name).at(0);
	if (!struct?.is_owning || struct.is_simple_type || struct.is_class) return undefined;
	if (!struct_owns_non_string_heap(struct, status, new Set())) return undefined;
	return struct;
}

function owning_element_read_struct(
	value: BaseNode | undefined,
	type: Type | undefined,
	status: CheckStatus,
) {
	if (!value || value.node_type !== "access" || !type?.name) return undefined;
	const access = value as AccessNode;
	if (access.access.node_type !== "access_func") return undefined;
	const call = access.access as AccessFunctionCallNode;
	if (call.owned_return || call.is_element_slot_load || !ELEMENT_READS.has(call.name))
		return undefined;
	if (type.is_array || type.is_nullable || type.is_view || type.is_ref) return undefined;
	// Built-ins (`string`) keep their own element-read conventions.
	if (built_in_types.includes(type.name)) return undefined;
	// Arrays only: `List`/`Map` reads go through `Buffer.load`, which already
	// copies an owning element's fields.
	const target_type = type_from_value_node(access.target, status);
	if (
		!target_type.is_array &&
		target_type.name !== "Array" &&
		!target_type.name?.startsWith("Array_")
	)
		return undefined;
	if (!is_owning_struct_type_requiring_move(type, status)) return undefined;
	const struct_name = type.type_args?.length ? mono_type_name(type) : type.name;
	const struct = structs_named(status.structs, struct_name).at(0);
	// Declared `mv struct`s only: an owning tuple's element read feeds
	// destructuring temps whose ownership transfers by design.
	if (!struct?.is_owning || struct.is_simple_type) return undefined;
	// A struct whose only heap is strings keeps the string convention (its
	// reads already borrow or strdup); the double free needs a container or
	// other non-string owned field.
	if (!struct_owns_non_string_heap(struct, status, new Set())) return undefined;
	return struct;
}
