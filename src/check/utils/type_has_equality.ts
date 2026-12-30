import { structs_named } from "../../build_common/structs_named.ts";
import { get_built_in_type } from "../../built_in_types.ts";
import type StructNode from "../../nodes/StructNode.ts";

/**
 * Whether `==` is defined on values of the named type: every built-in
 * (numbers, `bool`, `char`, `string`), every enum and bitset, and a struct
 * with its own `eq`/`ne` (`#op_eq`, or conforming to `Equatable`). Generic
 * container bodies guard equality on their element with `T_HAS_EQ`
 * (`List.contains`), and the call site rejects the method when it is false.
 */
export default function type_has_equality(
	name: string,
	structs: StructNode[],
	tables: { enums: { name: string }[]; bitsets: { name: string }[] },
): boolean {
	if (tables.enums.some((e) => e.name === name)) return true;
	if (tables.bitsets.some((b) => b.name === name)) return true;
	const struct = structs_named(structs, name).at(0);
	if (struct && !struct.is_simple_type) {
		if (struct.is_class) return false;
		return struct.functions.some((f) => f.name === "eq" || f.name === "ne");
	}
	return !!get_built_in_type(name);
}
