import { structs_named } from "../../build_common/structs_named.ts";
import { get_built_in_type } from "../../built_in_types.ts";
import type StructNode from "../../nodes/StructNode.ts";

/**
 * Whether `<` orders values of the named type: the numbers, `char` and
 * `string`, and a struct with its own `cmp` (`#op_cmp`). Generic container
 * bodies guard ordering on their element with `T_HAS_ORDER` (`List.sort`),
 * and the call site rejects the method when it is false.
 */
export default function type_has_ordering(
	name: string,
	structs: StructNode[],
	tables: { enums: { name: string }[]; bitsets: { name: string }[] },
): boolean {
	if (tables.enums.some((e) => e.name === name)) return false;
	if (tables.bitsets.some((b) => b.name === name)) return false;
	const struct = structs_named(structs, name).at(0);
	if (struct && !struct.is_simple_type) {
		return !struct.is_class && struct.functions.some((f) => f.name === "cmp");
	}
	return name !== "bool" && !!get_built_in_type(name);
}
