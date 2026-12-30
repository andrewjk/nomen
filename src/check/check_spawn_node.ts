import add_error from "../add_error.ts";
import { structs_named } from "../build_common/structs_named.ts";
import SpawnNode from "../nodes/SpawnNode.ts";
import Type from "../nodes/Type.ts";
import check_function_call_node, { monomorphize } from "./check_function_call_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import is_sendable_type from "./utils/is_sendable_type.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";

/**
 * Check a `spawn <call>` node. Delegates to check_function_call_node for the
 * wrapped call (which resolves the function, fills in param types, etc.).
 *
 * Enforces that every argument is `Sendable` — see ASYNC.md.
 *
 * The expression's type is `Task` (the runtime handle for the spawned work).
 */
export default function check_spawn_node(node: SpawnNode, status: CheckStatus): boolean {
	status.spawned_call = node.call;
	const ok = check_function_call_node(node.call, status);
	if (!ok) {
		add_error(status, "spawned_call_unresolved", "Spawned call did not resolve", node.start);
		return false;
	}
	// The trampoline invokes the wrapped function through the task closure
	// with the ENV's storage — the env's own deep copy is the ownership
	// boundary (Phase 3d). The callee keeps by-address aliasing: no
	// pass-by-value (see check_magic_ctor's matching mark).
	const spawned = node.call.resolved_function;
	if (spawned) spawned.address_escaped = true;

	// Validate each argument is Sendable.
	for (const param of node.call.params) {
		let arg_type = type_from_value_node(param, status);
		// A constant-folded argument (e.g. `"a" + "b"` → a synthetic data
		// label value) resolves to no declared name — fall back to the
		// checker-stamped node type, which the fold sets.
		const stamped = (param as unknown as { type?: Type }).type;
		if (!arg_type.name && stamped?.name) {
			arg_type = stamped;
		}
		if (!is_sendable_type(arg_type.name, status)) {
			add_error(
				status,
				"spawn_argument_not_sendable",
				`Spawn argument of type ${arg_type.name || "<unknown>"} is not Sendable`,
				param.start,
			);
		}
	}

	// The expression yields a Task<T> handle where T is the spawned function's
	// return type. For void-returning functions, T defaults to uint64 (the
	// result slot exists but is never read via result()).
	const return_type = node.call.type;
	const result_type_arg =
		return_type && return_type.name && return_type.name !== "void" && return_type.name !== "?"
			? new Type(return_type.name)
			: new Type("uint64");
	const task_type = new Type("Task");
	task_type.type_args = [result_type_arg];
	node.function_return_type = return_type;
	node.call.type = task_type;

	// Trigger monomorphization of Task<T> so the struct body (Task_uint64 etc.)
	// is added to root.statements and emitted by the build phase.
	const task_struct = structs_named(status.structs, "Task").at(0);
	if (task_struct && task_struct.type_params.length > 0) {
		monomorphize(task_struct, [result_type_arg], status);
	}

	return true;
}
