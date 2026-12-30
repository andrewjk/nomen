import { structs_named } from "../../build_common/structs_named.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { keep_values_first } from "./eval_order.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * Hoist any non-value params that produce a struct rvalue into temporary
 * `_param_N` declarations.
 *
 * Auto-generated tuple and anon-struct constructors (created in
 * check_array_values_node / check_anon_struct) bypass the normal parameter
 * hoisting in check_function_call. Without this, struct rvalues (e.g. a
 * nested tuple constructor result) reach the C backend, which emits
 * `(void *)&<rvalue>` — invalid C (cannot take the address of an rvalue).
 *
 * After hoisting, the builder sees an lvalue (`_param_N`) and can safely
 * take its address.
 */
export default function hoist_struct_params(
	constructor: FunctionCallNode,
	status: CheckStatus,
): void {
	for (let i = 0; i < constructor.params.length; i++) {
		const param = constructor.params[i];
		if (param.node_type === "value") continue;
		const param_type = type_from_value_node(param, status);
		if (!param_type.name) continue;
		const struct = structs_named(status.structs, param_type.name).find(
			(s) => !s.is_simple_type && !s.is_class,
		);
		const is_struct = !!struct;
		// A data-carrying enum (`[1, word()]` with `word` returning
		// `string ! E`): `#init` copies it, so the call's own value needs a
		// named temp that scope exit frees (as check_function_call hoists a
		// constructor's arguments).
		const is_data_enum =
			!param_type.is_array &&
			status.enums.some((e) => e.name === param_type.name && e.has_associated_data);
		// A view is passed as a pair, as to any constructor, and an owned value it
		// is taken from has to live as long as the tuple.
		const is_view_arg = !!constructor.view_param_indices?.includes(i);
		if (!is_struct && !is_data_enum && !is_view_arg) continue;

		const declaration_name = `_param_${status.var_name_counter.value++}`;
		const hoisted = new DeclarationNode(
			param.start,
			"private",
			"const",
			declaration_name,
			param_type,
			param,
		);
		const at = status.allocations.length;
		status.allocations.push(hoisted);
		const temp = new ValueNode(param.start, declaration_name, param_type);
		// A tuple's init stores an owning struct (`[take(), 4]`) as it is: the
		// temp moves in.
		if (constructor.name.startsWith("_Tuple_") && struct?.is_owning) temp.is_moved = true;
		constructor.params[i] = temp;
		// The values before it still run first.
		keep_values_first(constructor.params, i, at, status);
	}
}
