import { is_nullable_scalar_type } from "../../build_common/nullable_scalar.ts";
import { is_nullable_struct_type } from "../../build_common/nullable_struct.ts";
import { trait_slot } from "../../build_common/trait_slots.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type TraitNode from "../../nodes/TraitNode.ts";
import type Type from "../../nodes/Type.ts";
import { build_vtable_target } from "../build_access_node.ts";
import type BuildStatus from "../BuildStatus.ts";
import c_type from "./c_type.ts";
import { begin_code_scratch, end_code_scratch } from "./code_scratch.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * A nullable trait-declared field (`var int? score`) carries a companion
 * `<f>_has` flag member. Reached through a trait-typed value, neither is a
 * C lvalue — the conformer's layout is unknown — so each conformer's trait
 * table ends with two address accessors per trait field, after the get/set
 * pairs: `addr_<S>_<f>` (the field) and `hasaddr_<S>_<f>` (its flag, NULL
 * when the field has none).
 */
export function trait_field_has_flag(type: Type, status: BuildStatus): boolean {
	return (
		!!type.is_nullable &&
		!type.is_array &&
		(is_nullable_scalar_type(type, status) || is_nullable_struct_type(type, status))
	);
}

function addr_index(trait: TraitNode, field_name: string): number {
	const field = trait.fields.findIndex((f) => f.name === field_name);
	return trait.functions.length + trait.fields.length * 2 + field * 2;
}

/**
 * The value and flag lvalues of a nullable trait-declared field read
 * through a trait-typed value, or undefined for any other node.
 */
export function trait_field_flag_lvalues(
	node: BaseNode,
	status: BuildStatus,
): { value: string; has: string } | undefined {
	if (node.node_type !== "access") return undefined;
	const access = node as AccessNode;
	if (access.access.node_type !== "access_field") return undefined;
	const target_type = type_from_value_node(access.target);
	if (!target_type?.name || target_type.is_array) return undefined;
	const trait = status.traits.find((t) => t.name === target_type.name);
	if (!trait) return undefined;
	const field_name = (access.access as AccessFieldNode).name;
	const field = trait.fields.find((f) => f.name === field_name);
	if (!field || !trait_field_has_flag(field.type, status)) return undefined;

	const saved = begin_code_scratch(status);
	build_vtable_target(access.target, status);
	const obj = end_code_scratch(status, saved);
	const slot = trait_slot(status, trait);
	const index = addr_index(trait, field_name);
	const accessor = (i: number) =>
		`((void *(*)(void *))_get_trait_func((void *)${obj}, ${slot}, ${i}))(${obj})`;
	const value_type = status.structs.some((s) => s.name === field.type.name && !s.is_simple_type)
		? `struct ${field.type.name}`
		: c_type(field.type.name);
	return {
		value: `(*(${value_type} *)${accessor(index)})`,
		has: `(*(unsigned char *)${accessor(index + 1)})`,
	};
}
