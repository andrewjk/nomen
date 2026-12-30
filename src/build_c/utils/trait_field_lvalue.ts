import { is_nullable_scalar_type } from "../../build_common/nullable_scalar.ts";
import { is_nullable_struct_type } from "../../build_common/nullable_struct.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { trait_slot } from "../../build_common/trait_slots.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type TraitNode from "../../nodes/TraitNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import { build_vtable_target } from "../build_access_node.ts";
import { field_c_type } from "../build_struct_body.ts";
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

/** An inline `T[N]` field: C can't return or assign one by value. */
export function is_inline_array_field(type: Type): boolean {
	return !!type.is_array && !!type.length && !type.is_array_heap;
}

/**
 * The C type a trait-declared field's accessors pass: the member's own type,
 * or a pointer to an inline array's elements.
 */
export function trait_field_c_type(type: Type, status: BuildStatus): string {
	return field_c_type(type, status) + (is_inline_array_field(type) ? " *" : "");
}

function addr_index(trait: TraitNode, field_name: string): number {
	const field = trait.fields.findIndex((f) => f.name === field_name);
	return trait.functions.length + trait.fields.length * 2 + field * 2;
}

/** The trait-declared field an access reads through a trait-typed value. */
function trait_field_of(
	node: BaseNode,
	status: BuildStatus,
): { trait: TraitNode; field: DeclarationNode; target: BaseNode } | undefined {
	if (node.node_type !== "access") return undefined;
	const access = node as AccessNode;
	if (access.access.node_type !== "access_field") return undefined;
	const target_type = type_from_value_node(access.target);
	if (!target_type?.name || target_type.is_array) return undefined;
	const trait = status.traits.find((t) => t.name === target_type.name);
	const field_name = (access.access as AccessFieldNode).name;
	const field = trait?.fields.find((f) => f.name === field_name);
	return trait && field ? { trait, field, target: access.target } : undefined;
}

/** A call of one of a trait field's address accessors (`addr_`, or `hasaddr_`). */
function address_call(
	of: { trait: TraitNode; field: DeclarationNode; target: BaseNode },
	which: 0 | 1,
	status: BuildStatus,
): string {
	const saved = begin_code_scratch(status);
	build_vtable_target(of.target, status);
	const obj = end_code_scratch(status, saved);
	const slot = trait_slot(status, of.trait);
	const index = addr_index(of.trait, of.field.name) + which;
	return `((void *(*)(void *))_get_trait_func((void *)${obj}, ${slot}, ${index}))(${obj})`;
}

/**
 * An array field declared by a trait and reached through a trait-typed value,
 * as an lvalue of the member's own type: reads, element accesses, `sizeof` and
 * owning stores then work as they do on a concrete struct's field.
 */
export function trait_array_field_lvalue(node: BaseNode, status: BuildStatus): string | undefined {
	const of = trait_field_of(node, status);
	if (!of?.field.type.is_array || of.field.type.is_view) return undefined;
	const type = of.field.type;
	const elem = field_c_type(type, status);
	const member = is_inline_array_field(type)
		? `${elem} (*)[${(type.length as ValueNode).value}]`
		: `${elem} *`;
	return `(*(${member})${address_call(of, 0, status)})`;
}

/**
 * The value and flag lvalues of a nullable trait-declared field read
 * through a trait-typed value, or undefined for any other node.
 */
export function trait_field_flag_lvalues(
	node: BaseNode,
	status: BuildStatus,
): { value: string; has: string } | undefined {
	const of = trait_field_of(node, status);
	if (!of || !trait_field_has_flag(of.field.type, status)) return undefined;
	const { type } = of.field;
	const value_type = structs_named(status.structs, type.name).some((s) => !s.is_simple_type)
		? `struct ${type.name}`
		: c_type(type.name);
	return {
		value: `(*(${value_type} *)${address_call(of, 0, status)})`,
		has: `(*(unsigned char *)${address_call(of, 1, status)})`,
	};
}
