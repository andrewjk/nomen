import { element_copy_struct } from "../../build_common/element_copy.ts";
import Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import { is_box_type } from "./box.ts";
import { is_owning_ref_type, is_owning_struct_type_requiring_move } from "./ownership.ts";

/**
 * Whether a container instantiated on this type argument can't copy its
 * stored values: copying would share them between the source and the copy,
 * and both would free them (a double free). That's an owning class or trait
 * instance (no clone, unless it's a `Box<T>`, whose wrapper is cloned), or an
 * owning value struct with no deep copy (neither synthesized nor
 * `Copyable`). A `string` gets its own bytes.
 *
 * `name` is the argument as written (`Animal`); `mono` is the struct a
 * container stores (a generic-argument wrapper like `_Opt_string`, or the
 * mono name `List_int`), defaulting to `name`.
 */
export function type_arg_blocks_copy(
	name: string | undefined,
	status: CheckStatus,
	mono: string | undefined = name,
): boolean {
	if (!name || name === "string") return false;
	if (is_box_type(name, status.structs)) return false;
	if (mono && element_copy_struct(mono, status.structs)) return false;
	return (
		is_owning_ref_type(name, status) ||
		(!!mono && is_owning_struct_type_requiring_move(new Type(mono), status))
	);
}
