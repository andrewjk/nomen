import { struct_needs_destroy } from "../../build_common/destroy_analysis.ts";
import type { StructTable } from "../../build_common/mono_name.ts";
import type { NullableTypeTables } from "../../build_common/nullable_scalar.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { get_built_in_type } from "../../built_in_types.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type Type from "../../nodes/Type.ts";

function is_plain_scalar(type: Type): boolean {
	if (
		type.is_array ||
		type.is_nullable ||
		type.is_ref ||
		type.is_view ||
		type.is_pointer ||
		type.type_args?.length ||
		type.func_params ||
		type.tuple_types ||
		type.enum_cases
	) {
		return false;
	}
	const kind = get_built_in_type(type.name)?.kind;
	return kind === "int" || kind === "float" || kind === "bool" || kind === "char";
}

/**
 * Whether a container element owns nothing, so zeroing its slot is its whole
 * destroy (`T_IS_PLAIN`): a built-in non-string scalar, or a non-class,
 * non-generic struct with no destroy of its own whose fields are all such
 * scalars. Deliberately narrow — strings, containers, enums, classes, boxes,
 * nullables, arrays and nested structs all answer false, whatever their
 * ownership — so a body that zeroes a range under it never skips a reclaim
 * that Buffer.destroy_at (or its owning specialization) would have run.
 */
export default function is_plain_element(
	type: string,
	structs: StructNode[],
	tables: NullableTypeTables,
): boolean {
	const kind = get_built_in_type(type)?.kind;
	if (kind === "int" || kind === "float" || kind === "bool" || kind === "char") return true;
	const st = structs_named(structs, type).at(0);
	if (!st || st.is_class || st.is_generic || st.is_simple_type) return false;
	if (st.fields.length === 0) return false;
	if (!st.fields.every((f) => f.type && is_plain_scalar(f.type))) return false;
	return !struct_needs_destroy(st, { structs, ...tables } as StructTable);
}
