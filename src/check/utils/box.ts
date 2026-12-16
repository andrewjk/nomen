import type StructNode from "../../nodes/StructNode.ts";

/** The marker trait that gives a struct the Box representation (core's `BoxReferable`). */
export const BOX_MARKER = "BoxReferable";

/**
 * Whether `type_name` names a `BoxReferable` conformer — the generic `Box`
 * itself or one of its monos — whatever its `__value` shape. The shape is
 * checked where the representation is stamped (see is_box_type).
 */
export function is_box_referable(
	type_name: string | undefined,
	structs: readonly StructNode[],
): boolean {
	if (!type_name) return false;
	const st = structs.find((s) => s.name === type_name);
	return !!(st?.is_box_wrapper || st?.traits.includes(BOX_MARKER));
}

/**
 * Whether `type_name` is a `Box<T>` instantiation (STRUCT_PLAN_3 B2): the
 * compiler-generated wrapper class (`Box_<T>` monos) whose single field
 * `__value` holds the pointee. Access through a box is transparent — the
 * checker rewrites `box.f` to `box.__value.f` — so user code never names
 * the wrapper field.
 *
 * Keyed on `BoxReferable` conformance (stamped as `is_box_wrapper`, which
 * monos inherit from their template), never the name: a USER struct named `Box` (SPEC's own sizing
 * example) is not mistaken for one. Shape-checked too (a wrapper is declared
 * `mv struct` with exactly one `__value` field; the checker stamps its
 * storage class at gather time — see `stamp_box_wrapper_representation`).
 * Takes the structs list structurally: callers on both the check and build
 * sides hold it on their status objects.
 */
export function is_box_type(
	type_name: string | undefined,
	structs: readonly StructNode[],
): boolean {
	if (!type_name) return false;
	const declared = structs.find((st) => st.name === type_name && st.is_class);
	if (!declared?.is_box_wrapper) return false;
	return declared.fields.length === 1 && declared.fields[0].name === "__value";
}
