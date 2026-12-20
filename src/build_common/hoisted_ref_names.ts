import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import collect_allocations from "./collect_allocations.ts";

/**
 * The variables passed by `ref` inside temporaries hoisted out of `node`
 * (`id(bump(ref t))` builds `bump(ref t)` first). The expression itself only
 * names the temporary, but the callee writes the variable's slot all the
 * same, so it can't live in a register.
 */
export default function hoisted_ref_names(node: BaseNode): string[] {
	const names: string[] = [];
	const visit = (n: BaseNode): void => {
		if (n.node_type === "func") return;
		if (n.node_type === "func_call" || n.node_type === "access_func") {
			const call = n as FunctionCallNode;
			for (const i of call.ref_param_indices ?? []) {
				if (call.params[i]?.node_type === "value") {
					names.push((call.params[i] as ValueNode).value);
				}
			}
		}
		for (const child of child_nodes(n)) visit(child);
	};
	for (const temp of collect_allocations(node, { let_values: true })) visit(temp);
	return names;
}
