import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type TraitNode from "../nodes/TraitNode.ts";
import { is_localized_param } from "./localize_moved_params.ts";
import { moved_param_is_consumed } from "./scan_moved_param_consumed.ts";

/**
 * Whether a spawn's packed env must destroy the `mv` struct argument at
 * index `i` when the task finishes.
 *
 * A `mv x` argument hands the struct to the wrapped callee, whose
 * moved-param teardown reclaims it at exit — unless the callee's body
 * passes the param on (`moved_param_is_consumed`), in which case the
 * teardown is skipped. The env is the last owner in exactly that case, so
 * it destroys then and only then: destroying in both places ran
 * `<T>_destroy` twice, destroying in neither leaked (a moved `Task` handle
 * never released its future).
 *
 * A param moved into a local (`localize_moved_params`) is always the
 * callee's: the local frees it on whichever paths don't pass it on.
 */
export function spawn_env_destroys_moved_arg(
	call: FunctionCallNode,
	i: number,
	struct_name: string,
	structs: StructNode[],
	traits: TraitNode[],
): boolean {
	const callee = call.resolved_function;
	const param = callee?.params?.filter((p) => !p.is_self_param)[i];
	if (!callee || !param) return true;
	if (is_localized_param(param)) return false;
	return moved_param_is_consumed(callee, param.name, struct_name, structs, traits);
}
