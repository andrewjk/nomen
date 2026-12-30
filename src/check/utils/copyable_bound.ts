import { enum_copy_is_deep } from "../../build_common/box_clone.ts";
import { has_copy_protocol } from "../../build_common/copy_protocol.ts";
import { get_built_in_type } from "../../built_in_types.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import { is_box_type } from "./box.ts";
import { is_owning_struct_type } from "./ownership.ts";
import { wrapped_type_arg } from "./wrapped_args.ts";

/**
 * `Copyable` as a bound: met by every type a value can be copied from, with
 * nothing to declare. Numbers, enums and plain structs copy as they are; a
 * `string`, `List` or other `mv` type copies through its `copy()`.
 *
 * A nullable or array argument doesn't meet it: the body holds its wrapper
 * (generic_arg_wrap.ts), which `.copy()` reads through.
 */
export function is_copyable(type: Type, status: CheckStatus): boolean {
	if (type.is_array || type.is_nullable || wrapped_type_arg(type.name)) return false;
	if (type.name === "string" || copies_as_value(type, status)) return true;
	if (is_box_type(type.name, status.structs)) return false;
	const enum_node = status.enums.find((e) => e.name === type.name);
	if (enum_node) return enum_copy_is_deep(enum_node, status);
	return has_copy_protocol(status.structs.find((s) => s.name === type.name && !s.is_generic));
}

/** Whether reading a value of `type` already copies it, so it has no `copy()`. */
function copies_as_value(type: Type, status: CheckStatus): boolean {
	if (type.is_array || type.is_nullable || type.name === "string") return false;
	if (get_built_in_type(type.name)) return true;
	if (status.bitsets.some((b) => b.name === type.name)) return true;
	const enum_node = status.enums.find((e) => e.name === type.name);
	if (enum_node) return !enum_node.is_owning;
	const struct = status.structs.find((s) => s.name === type.name && !s.is_generic);
	return (
		!!struct &&
		!struct.is_class &&
		!is_owning_struct_type(type, status) &&
		// (One of its own could return anything.)
		!struct.functions.some((f) => f.name === "copy")
	);
}

/** The types a generic's `Copyable` type parameters are bound to in one instantiation. */
export function copyable_bindings(
	generic: { type_params: string[]; type_param_bounds: string[][] },
	substitution: Map<string, string>,
): string[] {
	const bound: string[] = [];
	generic.type_params.forEach((param, i) => {
		const type = substitution.get(param);
		if (type && generic.type_param_bounds[i]?.includes("Copyable")) bound.push(type);
	});
	return bound;
}

/**
 * Whether `access` is `a.copy()` in the body of a generic whose `T: Copyable` is
 * bound to a type that copies as a value (`int`): there it means just `a`.
 */
export function is_value_copy(access: AccessNode, target_type: Type, status: CheckStatus): boolean {
	const call = access.access as AccessFunctionCallNode;
	if (call.node_type !== "access_func" || call.name !== "copy" || call.params.length) return false;
	return (
		status.stack.some(
			(n) =>
				n.node_type === "func" && (n as FunctionNode).copyable_types?.includes(target_type.name),
		) && copies_as_value(target_type, status)
	);
}
