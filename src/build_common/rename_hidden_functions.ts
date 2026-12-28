import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type ForLoopNode from "../nodes/ForLoopNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type MatchNode from "../nodes/MatchNode.ts";
import type RawNode from "../nodes/RawNode.ts";
import type RootNode from "../nodes/RootNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";

const CALLS = new Set(["func_call", "access_func", "access_field"]);

/**
 * In Nomen a variable doesn't hide a function: `for step of 0..2 { step(step) }`
 * calls `func step`. In C and JS it does, so a function that is called where a
 * variable has its name gets another label.
 */
export function rename_hidden_functions(root: BaseNode): void {
	const statements = (root as RootNode).statements ?? [];
	const hidden = new Set<FunctionNode>();
	const raw: string[] = [];
	for (const statement of statements) {
		if ((statement as { is_library?: boolean }).is_library) continue;
		const variables = new Set<string>();
		const called = new Set<FunctionNode>();
		const visit = (node: BaseNode): void => {
			if (node.node_type === "raw") raw.push((node as RawNode).value);
			for (const name of declared_names(node)) variables.add(name);
			const func =
				node.node_type === "func_call" ? (node as FunctionCallNode).resolved_function : undefined;
			if (func) called.add(func);
			for (const child of child_nodes(node)) visit(child);
		};
		visit(statement);
		for (const func of called) if (variables.has(func.name)) hidden.add(func);
	}
	for (const func of hidden) {
		if (!statements.includes(func) || func.is_library || func.label_name) continue;
		if (func.is_foreign || func.name === "main") continue;
		// (Raw code calls it by the name it has.)
		if (raw.some((text) => new RegExp(`\\b${func.name}\\b`).test(text))) continue;
		func.label_name = `_fn_${func.name}`;
	}
}

/** The variables `node` declares. (A function's own name isn't one.) */
function declared_names(node: BaseNode): string[] {
	if (node.node_type === "for") {
		const { item, index, pattern } = node as ForLoopNode;
		return [item, index, ...(pattern ?? [])].flatMap((n) =>
			n?.node_type === "value" ? [(n as ValueNode).value] : [],
		);
	}
	if (node.node_type === "match") {
		return (node as MatchNode).cases.flatMap((arm) => arm.params ?? []);
	}
	const { name } = node as { name?: unknown };
	if (typeof name !== "string" || node.node_type === "func" || CALLS.has(node.node_type)) return [];
	return [name];
}
