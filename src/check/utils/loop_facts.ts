import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import {
	expr_to_string,
	forget_loop_assigned_bounds,
	forget_paths_under,
	grow_field,
	struct_at_path,
} from "./flow_bounds.ts";

/**
 * Loop entry (docs/LOOP_FACTS.md). A loop body is checked once but runs many
 * times, so a fact that holds before the loop may be used in the body only if
 * it still holds at the start of every pass. `widen_loop_entry` forgets, in
 * the body's own status, every fact the loop could change.
 *
 * It runs before the body is checked, so it reads the unchecked tree: what a
 * method call changes comes from the methods its receiver's type declares,
 * and anything that doesn't resolve counts as changing everything.
 */
export function widen_loop_entry(loop: BaseNode, status: CheckStatus): void {
	// (Without the condition: how far a counter can step past it matters after
	// the loop. Inside, the condition itself is the bound.)
	forget_loop_assigned_bounds(loop, status);
	const visit = (node: BaseNode): void => {
		if (node.node_type === "assign") {
			const target = expr_to_string((node as AssignmentNode).left_value, status);
			if (target?.includes(".")) forget_paths_under(target, status);
		}
		const call = node as { ref_param_indices?: number[]; params?: BaseNode[] };
		for (const i of call.ref_param_indices ?? []) {
			const path = call.params?.[i] && expr_to_string(call.params[i], status);
			if (path) forget_paths_under(path, status, declares_nothing(node, status));
		}
		if (node.node_type === "access") widen_receiver(node as AccessNode, status);
		for (const child of child_nodes(node)) visit(child);
	};
	for (const child of child_nodes(loop)) visit(child);
	mark_nulled(loop, status);
}

/** Whether every function a call by this name could reach declares no effect. */
function declares_nothing(node: BaseNode, status: CheckStatus): boolean {
	if (node.node_type !== "func_call") return false;
	const { name } = node as FunctionCallNode;
	const callees = status.functions.filter((f) => f.name === name);
	return callees.length > 0 && !callees.some((f) => f.length_effects?.length);
}

/** Forget what one method call may change on its receiver. */
function widen_receiver(node: AccessNode, status: CheckStatus): void {
	if (node.access.node_type !== "access_func") return;
	const path = expr_to_string(node.target, status);
	if (!path || !/^[A-Za-z_][\w.]*$/.test(path)) return;
	// A name the loop declares itself has no facts from before it.
	if (!status.values.some((v) => v.name === path.split(".")[0])) return;
	const call = node.access as AccessFunctionCallNode;
	const struct = struct_at_path(path, status) as StructNode | undefined;
	const methods = struct?.functions?.filter((f) => f.name === call.name) ?? [];
	const mutators = methods.filter((f) => f.params[0]?.is_ref || f.params[0]?.type?.is_ref);
	if (methods.length && !mutators.length) return;
	const grown = mutators.length === methods.length && mutators.length ? grown_fields(mutators) : [];
	if (!grown.length) {
		const undeclared = mutators.length > 0 && !mutators.some((f) => f.length_effects?.length);
		forget_paths_under(path, status, undeclared);
		return;
	}
	for (const field of grown) grow_field(`${path}.${field}`, status);
}

/**
 * The fields every one of `mutators` declares it only grows (`push`'s
 * `out: self.length += 1`): facts bounding them from below survive any number
 * of calls. Empty when any of them may do something else.
 */
function grown_fields(mutators: FunctionNode[]): string[] {
	const fields = new Set<string>();
	for (const func of mutators) {
		const effects = func.length_effects ?? [];
		if (!effects.length) return [];
		for (const effect of effects) {
			const target = expr_to_string(effect.left_value);
			const amount = effect.right_value;
			const is_count =
				amount.node_type === "value" && /^\d+$/.test(String((amount as ValueNode).value));
			if (effect.operator !== "+=" || !is_count || !target?.startsWith("self.")) return [];
			fields.add(target.slice("self.".length));
		}
	}
	return [...fields];
}

/**
 * A variable or field path the loop sets to `null` may be null when a pass
 * starts, whatever it held before the loop.
 */
export function mark_nulled(loop: BaseNode, status: CheckStatus): void {
	const visit = (node: BaseNode): void => {
		if (node.node_type === "assign") {
			const { left_value, right_value } = node as AssignmentNode;
			const nulls =
				right_value.node_type === "value" && (right_value as ValueNode).value === "null";
			if (nulls && left_value.node_type === "value") {
				const decl = status.values.findLast((v) => v.name === (left_value as ValueNode).value);
				if (decl) decl.is_null = true;
			} else if (nulls) {
				const path = expr_to_string(left_value);
				if (path) status.null_paths = new Set(status.null_paths).add(path);
			}
		}
		for (const child of child_nodes(node)) visit(child);
	};
	for (const child of child_nodes(loop)) visit(child);
}
