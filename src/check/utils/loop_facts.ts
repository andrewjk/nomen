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
import { functions_named } from "./functions_named.ts";
import { forget_globals_in_loop } from "./global_facts.ts";
import { value_may_be_null } from "./may_be_null.ts";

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
	forget_globals_in_loop(loop, status);
}

/** Whether every function a call by this name could reach declares no effect. */
function declares_nothing(node: BaseNode, status: CheckStatus): boolean {
	if (node.node_type !== "func_call") return false;
	const { name } = node as FunctionCallNode;
	const callees = functions_named(status, name);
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
	const paths = grown.map((field) => `${path}.${field}`);
	forget_paths_under(path, status, true, paths);
	for (const field of paths) grow_field(field, status);
}

/**
 * The fields every one of `mutators` declares it only grows (`push`'s
 * `out: self.length += 1`): facts bounding them from below survive any number
 * of calls. Empty when any of them may do something else.
 */
export function grown_fields(mutators: FunctionNode[]): string[] {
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
 * After a loop: a variable or field path that any assignment in it may have set
 * to `null` may be null, as may one that a pass ends with null (`body`).
 */
export function mark_nulled(loop: BaseNode, body: CheckStatus, status: CheckStatus): void {
	const nulled = nulled_since(status, [body]);
	each_assignment(loop, ({ left_value, right_value }) => {
		if (value_may_be_null(right_value, status)) add_target(left_value, nulled);
	});
	apply_nulled(nulled, status);
}

/**
 * At loop entry, where the body can't be tried again (see check_null_entry):
 * anything the loop assigns may be null when a pass starts, unless every value
 * is one that plainly isn't.
 */
export function mark_nullable_assigned(loop: BaseNode, status: CheckStatus): void {
	const nulled: Nulled = { names: new Set(), paths: new Set() };
	each_assignment(loop, ({ left_value, right_value }) => {
		const never_null =
			right_value.node_type === "value"
				? /^(["'\d-]|true$|false$)/.test(String((right_value as ValueNode).value))
				: right_value.node_type === "op" ||
					(right_value.node_type === "func_call" &&
						status.structs.some((s) => s.name === (right_value as FunctionCallNode).name));
		if (!never_null) add_target(left_value, nulled);
	});
	for (const name of nulled.names) {
		const type = status.values.findLast((v) => v.name === name)?.type;
		if (!type?.is_nullable && !type?.is_nullable_array) nulled.names.delete(name);
	}
	apply_nulled(nulled, status);
}

/** What may be null: variables by name, field paths by path. */
export interface Nulled {
	names: Set<string>;
	paths: Set<string>;
}

/** What may be null in any of `ends` that isn't in `entry`. */
export function nulled_since(entry: CheckStatus, ends: CheckStatus[]): Nulled {
	const out: Nulled = { names: new Set(), paths: new Set() };
	for (const end of ends) {
		for (const [i, value] of entry.values.entries()) {
			if (end.values[i]?.is_null && !value.is_null) out.names.add(value.name);
		}
		for (const path of end.null_paths ?? []) {
			const known = entry.values.some((v) => v.name === path.split(".")[0]);
			if (known && !entry.null_paths?.has(path)) out.paths.add(path);
		}
	}
	return out;
}

export function apply_nulled({ names, paths }: Nulled, status: CheckStatus): void {
	for (const name of names) {
		const decl = status.values.findLast((v) => v.name === name);
		if (decl) decl.is_null = true;
	}
	if (paths.size) status.null_paths = new Set([...(status.null_paths ?? []), ...paths]);
}

function add_target(target: BaseNode, nulled: Nulled): void {
	if (target.node_type === "value") {
		nulled.names.add((target as ValueNode).value);
		return;
	}
	const path = expr_to_string(target);
	if (path) nulled.paths.add(path);
}

function each_assignment(loop: BaseNode, note: (assign: AssignmentNode) => void): void {
	const visit = (node: BaseNode): void => {
		if (node.node_type === "assign" && !(node as AssignmentNode).operator) {
			note(node as AssignmentNode);
		}
		for (const child of child_nodes(node)) visit(child);
	};
	for (const child of child_nodes(loop)) visit(child);
}
