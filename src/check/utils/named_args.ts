import add_error from "../../add_error.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type ParameterNode from "../../nodes/ParameterNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/** True when a call names at least one of its arguments (`f(x = 1)`). */
export function has_named_args(names: (string | undefined)[] | undefined): boolean {
	return !!names && names.some((n) => n !== undefined);
}

/**
 * The parameter slot each argument fills (positional arguments in order,
 * named ones by name), or an error message. `params` excludes `self`.
 * Shared by overload resolution (which only needs to know whether a
 * candidate fits) and bind_named_args.
 */
export function named_arg_slots(
	params: ParameterNode[],
	names: (string | undefined)[],
	arg_count: number,
	func_name: string,
): number[] | string {
	if (params.some((p) => p.is_variadic)) {
		return `Named arguments can't be used with a variadic function: ${func_name}`;
	}
	const slots: number[] = [];
	const filled = new Set<number>();
	let seen_named = false;
	for (let i = 0; i < arg_count; i++) {
		const name = names[i];
		let slot: number;
		if (name === undefined) {
			if (seen_named) {
				return `A positional argument can't follow a named one in a call to: ${func_name}`;
			}
			if (i >= params.length) return `Too many parameters for function: ${func_name}`;
			slot = i;
		} else {
			seen_named = true;
			slot = params.findIndex((p) => p.name === name);
			if (slot < 0) return `Unknown parameter '${name}' for function: ${func_name}`;
			if (filled.has(slot)) return `Parameter '${name}' is given more than once`;
		}
		filled.add(slot);
		slots.push(slot);
	}
	for (let i = 0; i < params.length; i++) {
		if (!filled.has(i) && !params[i].default_value) {
			return `Missing argument for parameter '${params[i].name}' of function: ${func_name}`;
		}
	}
	return slots;
}

/**
 * Put a call's arguments in parameter order: named arguments move to their
 * parameter's slot and every unfilled slot takes the parameter's default
 * (named_arg_slots has already required one). The per-argument `ref`/`mv`/
 * `swap` stamps follow their argument. A no-op for a call with no names;
 * clears `param_names` once done, so a second visit (generic specialization,
 * then the ordinary check) leaves the call as it is.
 */
export default function bind_named_args(
	node: FunctionCallNode | AccessFunctionCallNode,
	func: FunctionNode,
	status: CheckStatus,
): boolean {
	if (!has_named_args(node.param_names)) {
		node.param_names = undefined;
		return true;
	}
	const names = node.param_names!;
	node.param_names = undefined;
	// A function value's parameter names aren't part of its type, so a call
	// through one — or through a lambda bound to a name, which is a value
	// too — takes its arguments by position.
	if (
		(node.node_type === "func_call" && (node as FunctionCallNode).is_func_param) ||
		func.is_closure
	) {
		add_error(
			status,
			"named_arguments_need_direct_call",
			`Named arguments need a direct call — '${node.name}' is a function value`,
			node.start,
		);
		return false;
	}
	const params = func.params.filter((p) => !p.is_self_param);
	const slots = named_arg_slots(params, names, node.params.length, node.name);
	if (typeof slots === "string") {
		add_error(status, "named_argument_mismatch", slots, node.start);
		return false;
	}

	// Drop trailing defaults nothing names: the ordinary trailing-default
	// fill adds them, as it does for a positional call.
	let length = params.length;
	while (length > 0 && !slots.includes(length - 1)) length--;
	const args: BaseNode[] = [];
	for (let i = 0; i < length; i++) {
		const from = slots.indexOf(i);
		args.push(from >= 0 ? node.params[from] : params[i].default_value!);
	}
	// They still run in the order written (SPEC, "Named Arguments").
	const order = [...slots];
	for (let i = 0; i < length; i++) if (!slots.includes(i)) order.push(i);
	if (order.some((slot, i) => slot !== i)) node.written_order = order;
	const remap = (indices: number[] | undefined) => indices?.map((i) => slots[i]);
	node.ref_param_indices = remap(node.ref_param_indices);
	node.move_param_indices = remap(node.move_param_indices);
	if (node.swap_params) {
		node.swap_params = new Map([...node.swap_params].map(([k, v]) => [slots[k], v]));
	}
	node.params = args;
	return true;
}
