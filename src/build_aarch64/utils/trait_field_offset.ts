import type BuildStatus from "../../build_c/BuildStatus.ts";
import { trait_slot } from "../../build_common/trait_slots.ts";
import type TraitNode from "../../nodes/TraitNode.ts";
import type Type from "../../nodes/Type.ts";
import { emit_asm } from "./code_buffer.ts";

/**
 * A trait-declared field sits at a different offset in each conformer, so a
 * field reached through a trait-typed value finds its offset in the
 * conformer's vtable: each `_<Struct>_<Trait>_funcs` table ends with one
 * offset word per trait field, after the method pointers and the get/set
 * accessor pairs.
 */
export function trait_field_offset_index(trait: TraitNode, field_name: string): number {
	const methods = trait.functions.filter((f) => f.name !== "#init").length;
	const field = trait.fields.findIndex((f) => f.name === field_name);
	return methods + trait.fields.length * 2 + field;
}

/** The trait a field access target's static type names, if any. */
export function trait_of_target(
	type: Type | undefined,
	status: BuildStatus,
): TraitNode | undefined {
	if (!type?.name || type.is_array || type.is_view) return undefined;
	return status.traits.find((t) => t.name === type.name);
}

/**
 * Advance `reg` (the address of a conformer instance, its vtable at +0) to
 * the address of the trait-declared field `field_name`. Uses x10 only.
 */
export function emit_trait_field_offset_add(
	status: BuildStatus,
	trait: TraitNode,
	field_name: string,
	reg = "x0",
): void {
	emit_asm(status, `ldr x10, [${reg}]\n`);
	emit_asm(status, `ldr x10, [x10, #${(trait_slot(status, trait) + 1) * 8}]\n`);
	emit_asm(status, `ldr x10, [x10, #${trait_field_offset_index(trait, field_name) * 8}]\n`);
	emit_asm(status, `add ${reg}, ${reg}, x10\n`);
}
