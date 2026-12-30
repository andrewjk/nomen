import { structs_named } from "../../build_common/structs_named.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import is_async_scoped_type from "./is_async_scoped_type.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * Helpers for the `AsyncScoped` escape checks (SPEC, "AsyncScoped"): a
 * started `Task`, or anything holding one, must not outlive the `async`
 * block it was made in.
 */

/** A function type: any func-typed slot can hold a closure. */
function is_func_type(type: Type): boolean {
	// A struct field keeps only the name (`var func (out int) f`).
	return !!type.func_return_type || !!type.func_params || type.name === "func";
}

/**
 * Can a value of this type hold an `AsyncScoped` value? True for an
 * `AsyncScoped` type itself, a generic instantiation over one
 * (`List<Task<int>>`), a struct with such a field (or array of them), and a
 * function type (a closure may capture a task).
 */
export function can_hold_async_scoped(
	type: Type | undefined,
	status: CheckStatus,
	visited: Set<string> = new Set(),
): boolean {
	if (!type) return false;
	if (is_func_type(type)) return true;
	if (is_async_scoped_type(type.name, status)) return true;
	if (type.type_args?.some((t) => can_hold_async_scoped(t, status, visited))) return true;
	const struct = structs_named(status.structs, type.name).at(0);
	if (!struct || visited.has(struct.name)) return false;
	visited.add(struct.name);
	if (struct.source_type_args?.some((t) => can_hold_async_scoped(t, status, visited))) {
		return true;
	}
	// A func field of a struct not checked yet keeps its signature on the
	// declaration (`var func (out int) f`).
	return struct.fields.some(
		(f) =>
			!!(f as { func_return_type?: unknown }).func_return_type ||
			can_hold_async_scoped(f.type, status, visited),
	);
}

/**
 * Does this value hold an `AsyncScoped` value: a task (or struct holding
 * one), a closure that captures one, or a variable bound to such a closure?
 */
export function holds_async_scoped(node: BaseNode | undefined, status: CheckStatus): boolean {
	if (!node) return false;
	if (node.node_type === "func") {
		const captures = (node as FunctionNode).captures ?? [];
		return captures.some(
			(c) => is_async_scoped_type(c.type?.name, status) || holds_by_name(c.name, status),
		);
	}
	if (node.node_type === "value" && holds_by_name(String((node as ValueNode).value), status)) {
		return true;
	}
	return is_async_scoped_type(type_from_value_node(node, status).name, status);
}

function holds_by_name(name: string, status: CheckStatus): boolean {
	return !!status.values.findLast((v) => v.name === name)?.holds_async_scoped;
}

/** The variable at the root of `a`, `a.b.c` or `ref a`, if any. */
export function root_name(node: BaseNode | undefined): string | undefined {
	let n = node as (BaseNode & { target?: BaseNode }) | undefined;
	while (n && n.node_type === "access") n = n.target;
	if (n?.node_type !== "value") return undefined;
	const name = String((n as ValueNode).value);
	return name === "null" ? undefined : name;
}

/** Is `name` declared outside the innermost `async` block (a parameter counts)? */
export function declared_outside_block(name: string | undefined, status: CheckStatus): boolean {
	const scope_depth = status.nursery_scope_depths?.at(-1);
	if (scope_depth === undefined || name === undefined) return false;
	const decl = status.values.findLast((v) => v.name === name);
	return !!decl && (decl.decl_depth ?? 0) < scope_depth;
}

/**
 * Record that a variable holds a closure capturing a task, so moving the
 * variable on is checked like moving the task.
 */
export function mark_holds_async_scoped(
	name: string,
	value: BaseNode | undefined,
	status: CheckStatus,
) {
	// A task is caught by its type; only a closure (or a binding of one)
	// needs the flag.
	if (value?.node_type !== "func" && value?.node_type !== "value") return;
	if (!holds_async_scoped(value, status)) return;
	const decl = status.values.findLast((v) => v.name === name);
	if (decl) decl.holds_async_scoped = true;
}
