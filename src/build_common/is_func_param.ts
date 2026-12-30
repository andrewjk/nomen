import type ParameterNode from "../nodes/ParameterNode.ts";

/** Whether a parameter takes a function. `func ()` has neither parameters
 *  nor a result: only its type says so. */
export default function is_func_param(param: ParameterNode): boolean {
	return !!param.func_params || !!param.func_return_type || param.type.name === "func";
}
