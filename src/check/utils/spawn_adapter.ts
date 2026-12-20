import type BaseNode from "../../nodes/BaseNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import ParameterNode from "../../nodes/ParameterNode.ts";
import ReturnNode from "../../nodes/ReturnNode.ts";
import type RootNode from "../../nodes/RootNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import check_function_call_node from "../check_function_call_node.ts";
import check_function_node from "../check_function_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import { wrap_slot_value, wrap_type_arg } from "./generic_arg_wrap.ts";
import { clone_type } from "./tuple_struct.ts";

/**
 * Spawned calls whose result is an array or nullable (`Thread(rows(n))` with
 * `rows` returning `Array<int>`).
 *
 * `Task<T>` is instantiated on the wrapper struct a `List<Array<int>>` is
 * (generic_arg_wrap), and the task's result slot holds one `T`, so the spawned
 * code has to return the wrapper. The call is redirected to a generated
 * function that does:
 *
 *   func rows_task_3 = (int n, out _Wrap_Arr_int) {
 *       return _Wrap_Arr_int(rows(n))
 *   }
 *
 * The backends then pack and run an ordinary struct-returning function, and
 * `result()` unwraps the wrapper like any other `T` read.
 */

/** The adapter made for each spawned function, so every spawn of it shares
 *  one. Only valid while the adapter is in the tree being checked. */
const ADAPTERS = new WeakMap<FunctionNode, FunctionNode>();

/** The wrapper a result type travels through a task as, or undefined when
 *  the type is stored as is. */
export function spawn_result_wrapper(
	spawn_class: string,
	return_type: Type | undefined,
	status: CheckStatus,
): Type | undefined {
	if (!return_type?.name || return_type.name === "void" || return_type.name === "?") {
		return undefined;
	}
	const wrapper = wrap_type_arg(spawn_class, return_type, status);
	return wrapper === return_type ? undefined : wrapper;
}

/** Make the checked `call` a spawn construction holds return `wrapper`. */
export function adapt_spawned_call(
	ctor: FunctionCallNode,
	call: FunctionCallNode,
	wrapper: Type,
	status: CheckStatus,
): void {
	const callee = call.resolved_function;
	// The JS backend evaluates the construction's argument as a thunk, so the
	// wrapped call itself can stand there.
	if (status.arch === "js" || !callee) {
		const wrapped = wrap_slot_value(call, wrapper.name) as FunctionCallNode;
		check_function_call_node(wrapped, status);
		ctor.params[0] = wrapped;
		return;
	}
	const adapter = get_or_create_adapter(callee, call, wrapper, status);
	call.name = adapter.name;
	call.qualifier = undefined;
	call.type_args = undefined;
	call.resolved_function = adapter;
	call.function_return_type = clone_type(wrapper);
	call.type = clone_type(wrapper);
}

function get_or_create_adapter(
	callee: FunctionNode,
	call: FunctionCallNode,
	wrapper: Type,
	status: CheckStatus,
): FunctionNode {
	const root = status.stack[0] as RootNode;
	const existing = ADAPTERS.get(callee);
	if (existing && root.statements.includes(existing)) return existing;

	const at = call.start;
	const inner = new FunctionCallNode(at, call.name);
	inner.qualifier = call.qualifier;
	inner.type_args = call.type_args?.map(clone_type);
	const params = callee.params.map((p, i) => {
		const param = Object.assign(new ParameterNode(at, p.name), p);
		param.type = clone_type(p.type);
		inner.params.push(new ValueNode(at, p.name));
		if (p.type.is_ref || p.is_ref) (inner.ref_param_indices ??= []).push(i);
		if (p.is_moved) (inner.move_param_indices ??= []).push(i);
		return param;
	});
	const name = `${callee.name}_task_${status.var_name_counter.value++}`;
	const adapter = new FunctionNode(at, "private", name, clone_type(wrapper), params, [
		new ReturnNode(at, wrap_slot_value(inner, wrapper.name)),
	]);
	adapter.file_id = call.file_id;
	adapter.namespace = call.namespace;
	adapter.address_escaped = true;
	ADAPTERS.set(callee, adapter);
	root.statements.push(adapter);

	// A function declared in a function body is only in scope there.
	const stack: BaseNode[] = [root];
	const owner = status.stack.findIndex(
		(n) => n.node_type === "func" && (n as FunctionNode).statements?.includes(callee),
	);
	for (const n of status.stack.slice(1, owner + 1)) if (n.node_type === "func") stack.push(n);

	check_function_node(adapter, {
		stack,
		scope_depth: status.scope_depth,
		types: status.types.slice(),
		values: [],
		function_value_base: 0,
		structs: status.structs,
		traits: status.traits,
		enums: status.enums,
		bitsets: status.bitsets,
		functions: status.functions,
		allocations: [],
		var_name_counter: status.var_name_counter,
		type_params: [],
		errors: status.errors,
		function_emission_names: status.function_emission_names,
		allow_internal: status.allow_internal,
		library_boundary: status.library_boundary,
		file_namespaces: status.file_namespaces,
		namespace_imports: status.namespace_imports,
		package_roots: status.package_roots,
		reported_scope_errors: status.reported_scope_errors,
		is_mono_body_recheck: true,
		arch: status.arch,
	});
	return adapter;
}

/** Make an unchecked lambda return `wrapper`: each `return x` of its own
 *  becomes `return <wrapper>(x)`. */
export function adapt_spawned_lambda(lambda: FunctionNode, wrapper: Type): void {
	lambda.return_type = clone_type(wrapper);
	const visit = (node: unknown): void => {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) {
			for (const n of node) visit(n);
			return;
		}
		const n = node as BaseNode;
		if (typeof n.node_type !== "string" || n.node_type === "func") return;
		if (n.node_type === "return") {
			const ret = n as ReturnNode;
			if (ret.value) ret.value = wrap_slot_value(ret.value, wrapper.name);
			return;
		}
		for (const key of Object.keys(n)) {
			if (key !== "parent" && key !== "scope")
				visit((n as unknown as Record<string, unknown>)[key]);
		}
	};
	visit(lambda.statements);
}
