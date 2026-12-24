import type BaseNode from "../nodes/BaseNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";

/** The keys that lead out of an expression into other declarations. */
const SKIPPED = new Set(["resolved_function", "scope", "type", "parent"]);

/**
 * The `ref string` parameters `func` may give a new string more than once: by
 * several stores, a store in a loop, or passing the parameter on. The caller
 * frees the string it passed; every later one is `func`'s own, so its builder
 * remembers the caller's pointer and frees any other string it replaces.
 */
export default function ref_string_restores(func: FunctionNode): Set<string> {
	const tracked = new Map<string, number>();
	for (const p of func.params ?? []) {
		if (p.is_self_param || !(p.is_ref || p.type.is_ref)) continue;
		if (p.type.name !== "string" || p.type.is_array || p.type.is_view) continue;
		tracked.set(p.name, 0);
	}
	if (!tracked.size) return new Set();
	const seen = new WeakSet<object>();
	const count = (name: unknown, weight: number) => {
		if (typeof name === "string" && tracked.has(name)) {
			tracked.set(name, tracked.get(name)! + weight);
		}
	};
	const visit = (value: unknown, weight: number): void => {
		if (!value || typeof value !== "object" || seen.has(value)) return;
		seen.add(value);
		if (Array.isArray(value)) {
			for (const item of value) visit(item, weight);
			return;
		}
		const node = value as BaseNode;
		if (node.node_type === "func") return;
		if (node.node_type === "while" || node.node_type === "for") weight = 2;
		if (node.node_type === "assign") {
			const left = (node as unknown as { left_value: BaseNode }).left_value;
			if (left.node_type === "value") count((left as ValueNode).value, weight);
		}
		const call = node as unknown as { params?: BaseNode[]; ref_param_indices?: number[] };
		for (const i of call.ref_param_indices ?? []) {
			const arg = call.params?.[i];
			// (The callee may store and then not say so: one call counts as two.)
			if (arg?.node_type === "value") count((arg as ValueNode).value, 2);
		}
		for (const [key, child] of Object.entries(node)) {
			if (!SKIPPED.has(key)) visit(child, weight);
		}
	};
	visit(func.statements ?? [], 1);
	return new Set([...tracked].filter(([, n]) => n > 1).map(([name]) => name));
}
