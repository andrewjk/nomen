import type BaseNode from "../nodes/BaseNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type ParameterNode from "../nodes/ParameterNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import { scan_ref_string_param_writes } from "./scan_ref_string_writes.ts";

/** The keys that lead out of an expression into other declarations. */
const SKIPPED = new Set(["resolved_function", "scope", "type", "parent"]);

/**
 * The string variables passed `ref` to a callee that may store a new string,
 * or not (a store in a branch, behind another call, or through a function
 * value). Only the run decides whether such a variable still holds its
 * initializer, so the initializer has to be owned as well: every value the
 * variable can hold is then freed the same way.
 */
export default function may_store_ref_args(
	statements: BaseNode[],
	params: ParameterNode[],
	result: Set<string>,
): void {
	const own_params = new Set(params.map((p) => p.name));
	const seen = new WeakSet<object>();
	const visit = (value: unknown): void => {
		if (!value || typeof value !== "object" || seen.has(value)) return;
		seen.add(value);
		if (Array.isArray(value)) {
			for (const item of value) visit(item);
			return;
		}
		const node = value as BaseNode;
		if (node.node_type === "func") return;
		if (node.node_type === "func_call" || node.node_type === "access_func") {
			collect(node as unknown as RefCall, own_params, result);
		}
		for (const [key, child] of Object.entries(node)) {
			if (!SKIPPED.has(key)) visit(child);
		}
	};
	visit(statements);
}

type RefCall = {
	node_type: string;
	is_func_param?: boolean;
	params?: BaseNode[];
	ref_param_indices?: number[];
	resolved_function?: FunctionNode;
};

function collect(call: RefCall, own_params: Set<string>, result: Set<string>): void {
	for (const i of call.ref_param_indices ?? []) {
		const arg = call.params?.[i];
		if (arg?.node_type !== "value") continue;
		const { value, type } = arg as ValueNode;
		// (A parameter's string is the caller's.)
		if (
			typeof value !== "string" ||
			own_params.has(value) ||
			type?.name !== "string" ||
			type.is_array ||
			type.is_view
		) {
			continue;
		}
		// (Only a direct call of a function keeps a record of a certain store.)
		const is_direct = call.node_type === "func_call" && !call.is_func_param;
		const callee = is_direct ? call.resolved_function : undefined;
		const param = callee?.params.filter((p) => !p.is_self_param)[i];
		if (callee && param && scan_ref_string_param_writes(callee).has(param.name)) continue;
		result.add(value);
	}
}
