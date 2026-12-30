import add_error from "../../add_error.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type TraitNode from "../../nodes/TraitNode.ts";
import type Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import type_name from "./type_name.ts";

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
	return !!structs_named(structs, type_name).at(0)?.is_box_wrapper;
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
	const declared = structs_named(structs, type_name).find((st) => st.is_class);
	if (!declared?.is_box_wrapper) return false;
	return declared.fields.length === 1 && declared.fields[0].name === "__value";
}

/**
 * The shape contract `BoxReferable<T>` declares: a conformer is generic and
 * holds exactly the trait's fields (`mv T __value`), spelled as the trait
 * spells them with its parameter bound to the conformance argument
 * (`mv struct Box<T> : BoxReferable<T>`). The compiler writes a box's
 * layout itself — one pointer to that value — so anything else is rejected
 * here, where the struct conforms, rather than mislaid at a use.
 */
export function check_box_referable_shape(
	struct: StructNode,
	trait: TraitNode,
	args: Type[] | undefined,
	status: CheckStatus,
): void {
	const shape = trait.fields
		.map((f) => `${f.declaration} ${type_name(f.type)} ${f.name}`)
		.join(", ");
	if (!struct.is_generic) {
		add_error(
			status,
			"box_trait_not_generic",
			`'${struct.name}' conforms to ${BOX_MARKER} but isn't generic — a box wraps its type parameter: 'mv struct ${struct.name}<T> : ${BOX_MARKER}<T>'`,
			struct.start,
		);
		return;
	}
	const bound = new Map<string, string>();
	trait.type_params.forEach((p, i) => {
		const arg = args?.[i]?.name;
		if (arg) bound.set(p, arg);
	});
	for (const required of trait.fields) {
		const field = struct.fields.find((f) => f.name === required.name);
		const want = bound.get(required.type.name) ?? required.type.name;
		const matches =
			!!field &&
			field.declaration === required.declaration &&
			field.type.name === want &&
			!field.type.type_args?.length &&
			!field.type.is_nullable &&
			!field.type.is_array;
		if (!matches) {
			add_error(
				status,
				"trait_requires_declaration",
				`'${struct.name}' conforms to ${BOX_MARKER}, so it must declare '${required.declaration} ${want} ${required.name}'`,
				field?.start ?? struct.start,
			);
		}
	}
	for (const field of struct.fields) {
		if (trait.fields.some((f) => f.name === field.name)) continue;
		add_error(
			status,
			"box_trait_cannot_hold",
			`'${struct.name}' conforms to ${BOX_MARKER}, which holds only '${shape}' — a box is one pointer to its value, so '${field.name}' has nowhere to live`,
			field.start,
		);
	}
}
