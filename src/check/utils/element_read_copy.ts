import { mono_type_name } from "../../build_common/mono_name.ts";
import built_in_types from "../../built_in_types.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import type Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { is_owning_struct_type_requiring_move, struct_owns_non_string_heap } from "./ownership.ts";
import type_from_value_node from "./type_from_value_node.ts";

/** Array reads that hand back a bitwise image of the slot itself. (The
 *  bounds-checked `at_or*` accessors keep their own conventions.) */
const ELEMENT_READS = new Set(["at", "first", "at_end"]);

/**
 * Whether binding `value` (of `type`) as an owner needs a deep copy: it is
 * an element read of an owning `mv` struct out of an array. The read is a
 * bitwise image of the slot, so an owner built from it would share the element's heap state and free it a second time at scope exit
 * (and writes through it would show in the container). The struct must
 * have a `copy()` for the builds to call.
 */
export function element_read_needs_copy(
	value: BaseNode | undefined,
	type: Type | undefined,
	status: CheckStatus,
): boolean {
	if (!value || value.node_type !== "access" || !type?.name) return false;
	const access = value as AccessNode;
	if (access.access.node_type !== "access_func") return false;
	const call = access.access as AccessFunctionCallNode;
	if (call.owned_return || call.is_element_slot_load || !ELEMENT_READS.has(call.name)) return false;
	if (type.is_array || type.is_nullable || type.is_view || type.is_ref) return false;
	// Built-ins (`string`) keep their own element-read conventions.
	if (built_in_types.includes(type.name)) return false;
	// Arrays only: `List`/`Map` reads go through `Buffer.load`, which already
	// copies an owning element's fields.
	const target_type = type_from_value_node(access.target, status);
	if (
		!target_type.is_array &&
		target_type.name !== "Array" &&
		!target_type.name?.startsWith("Array_")
	)
		return false;
	if (!is_owning_struct_type_requiring_move(type, status)) return false;
	const struct_name = type.type_args?.length ? mono_type_name(type) : type.name;
	const struct = status.structs.find((s) => s.name === struct_name);
	// Declared `mv struct`s only: an owning tuple's element read feeds
	// destructuring temps whose ownership transfers by design.
	if (!struct?.is_owning || struct.is_simple_type) return false;
	// A struct whose only heap is strings keeps the string convention (its
	// reads already borrow or strdup); the double free needs a container or
	// other non-string owned field.
	if (!struct_owns_non_string_heap(struct, status, new Set())) return false;
	return struct.functions.some((f) => f.name === "copy");
}

/**
 * Hoist an already-checked element read that a `return` or an assignment
 * hands to a new owner into a `copy_on_bind` temp, and return the moved temp
 * to use in its place (`return xs.at(0)` → `return mv _copy_N`). Undefined
 * when `value` needs no copy.
 */
export function hoist_element_read_copy(
	value: BaseNode,
	type: Type,
	status: CheckStatus,
): ValueNode | undefined {
	if (!element_read_needs_copy(value, type, status)) return undefined;
	const name = `_copy_${status.var_name_counter.value++}`;
	const decl = new DeclarationNode(value.start, "private", "var", name, type, value);
	decl.copy_on_bind = true;
	status.allocations.push(decl);
	const moved = new ValueNode(value.start, name, type);
	moved.is_moved = true;
	return moved;
}
