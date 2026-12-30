import collect_allocations from "../../build_common/collect_allocations.ts";
import {
	call_returns_borrow,
	is_string_borrow,
} from "../../build_common/string_return_analysis.ts";
import { is_scalar_type } from "../../built_in_types.ts";
import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import check_node from "../check_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { ungroup } from "./hoist_array_temp.ts";
import { INTERP_PREFIX } from "./interp_arg_kinds.ts";
import { is_owning_struct_type } from "./ownership.ts";
import { place_of } from "./param_aliasing.ts";
import { clone_type } from "./tuple_struct.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * Operands and arguments run left to right, each one's side effects complete
 * before the next (SPEC, "Evaluation Order"). Two things break that without
 * help: the checker hoists a later argument's call into a temporary built
 * before the statement, and a backend may load a plain variable on the left
 * after it has run the right. Neither matters unless one side writes what the
 * other reads, so in that case the earlier value is saved to a temporary of
 * its own first.
 */

/** What running an expression may write: variables by name, and globals. */
interface Writes {
	names: Set<string>;
	globals: boolean;
}

/** The variable a place is reached from: `b` for `b`, `b.x` and `b.at(i).y`. */
function root_name(node: BaseNode | undefined): string | undefined {
	while (node) {
		if (node.node_type === "value") return (node as ValueNode).value;
		if (node.node_type === "grouped") node = (node as unknown as { value: BaseNode }).value;
		else if (node.node_type === "access") node = (node as AccessNode).target;
		else return undefined;
	}
	return undefined;
}

function find_value(name: string, status: CheckStatus): StackValue | undefined {
	return status.values.findLast((v) => v.name === name);
}

function add_root(node: BaseNode | undefined, writes: Writes, status: CheckStatus): void {
	let name = root_name(node);
	while (name && !writes.names.has(name)) {
		writes.names.add(name);
		// Writing through `ref r = x` writes `x`.
		name = find_value(name, status)?.ref_source?.split(".")[0];
	}
}

/** Whether `call` is what `"\{x}"` becomes. (Its values' own calls are inside it.) */
function is_interpolation(call: FunctionCallNode | AccessFunctionCallNode): boolean {
	return call.node_type === "func_call" && call.name.startsWith(INTERP_PREFIX);
}

function collect_writes(node: BaseNode, writes: Writes, status: CheckStatus): void {
	// Creating a lambda runs nothing.
	if (node.node_type === "func") return;
	if (node.node_type === "func_call" || node.node_type === "access_func") {
		const call = node as FunctionCallNode | AccessFunctionCallNode;
		for (const i of call.ref_param_indices ?? []) add_root(call.params[i], writes, status);
		const func: FunctionNode | undefined = call.resolved_function;
		// A System function can't reach a program's globals, and `"\{x}"` only
		// reads its values. (A closure copies the locals it captures, so
		// globals are all it can write too.)
		if (!func?.is_library && !is_interpolation(call)) writes.globals = true;
	}
	if (node.node_type === "access") {
		const access = node as AccessNode;
		if (access.access.node_type === "access_func") {
			const self = (access.access as AccessFunctionCallNode).resolved_function?.params[0];
			if (!self || !self.is_self_param || self.is_ref || self.type?.is_ref) {
				add_root(access.target, writes, status);
			}
		}
	}
	for (const child of child_nodes(node)) collect_writes(child, writes, status);
}

/** What running `nodes` may write, or undefined when they call nothing. */
function writes_of(nodes: BaseNode[], status: CheckStatus): Writes | undefined {
	const writes: Writes = { names: new Set(), globals: false };
	for (const node of nodes) collect_writes(node, writes, status);
	return writes.names.size || writes.globals ? writes : undefined;
}

/** Whether `node` reads a variable that `writes` may change. */
function reads_written(node: BaseNode, writes: Writes, status: CheckStatus): boolean {
	if (node.node_type === "func") return false;
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
		if (typeof name !== "string" || !/^[A-Za-z_]/.test(name)) return false;
		if (writes.names.has(name)) return true;
		if (!writes.globals) return false;
		const value = find_value(name, status);
		return !!value?.is_global && value.declaration !== "const";
	}
	return child_nodes(node).some((child) => reads_written(child, writes, status));
}

/**
 * Whether `node` reads any variable. One that doesn't can't see a write, which
 * saves walking the other operand for what it writes.
 */
function reads_variable(node: BaseNode): boolean {
	if (node.node_type === "func") return false;
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
		return typeof name === "string" && /^[A-Za-z_]/.test(name);
	}
	return child_nodes(node).some(reads_variable);
}

/** A value that can be saved: a plain scalar or string, not a reference. */
export function can_save(type: Type | undefined): type is Type {
	return (
		!!type?.name &&
		(is_scalar_type(type.name) || type.name === "string") &&
		!type.is_array &&
		!type.is_view &&
		!type.is_nullable &&
		!type.is_pointer
	);
}

/** Save `value` to a temporary built before `status.allocations[at]`. */
function save(value: BaseNode, type: Type, at: number, status: CheckStatus): ValueNode {
	const saved_type = clone_type(type);
	saved_type.is_ref = undefined;
	const name = `_param_${status.var_name_counter.value++}`;
	let source = ungroup(value);
	if (
		type.name === "string" &&
		(place_of(source) || is_string_borrow(source) || is_borrowed_field(source))
	) {
		// A read (or a `ref out` accessor's result, or a field of one) only
		// borrows the buffer, which the write frees.
		source = new AccessNode(value.start, source, new AccessFunctionCallNode(value.start, "copy"));
		check_node(source, status);
	}
	const temp = new DeclarationNode(value.start, "private", "const", name, saved_type, source);
	status.allocations.splice(at, 0, temp);
	return new ValueNode(value.start, name, saved_type);
}

/**
 * The left operand to use once the right has been checked: `left` itself, or
 * a read of its saved value. `at` is how many temporaries were hoisted before
 * the right operand's check.
 */
export function keep_left_first(
	left: BaseNode,
	left_type: Type,
	right: BaseNode,
	at: number,
	status: CheckStatus,
): BaseNode {
	if (!can_save(left_type)) return left;
	// (In a condition, check_node has attached them inside `right` already.)
	const hoisted = [
		...status.allocations.slice(at),
		...collect_allocations(right, { let_values: true }),
	];
	if (right.node_type === "value" && !hoisted.length) return left;
	const writes = reads_variable(left) ? writes_of([right, ...hoisted], status) : undefined;
	if (writes && reads_written(left, writes, status)) return save(left, left_type, at, status);
	if (hoisted.length && calls(left)) {
		const left_writes = writes_of([left], status);
		if (
			hoisted.some(
				(temp) => calls(temp) || (left_writes && reads_written(temp, left_writes, status)),
			)
		) {
			return save(left, left_type, at, status);
		}
	}
	return left;
}

/** Whether running `node` calls anything. */
export function calls(node: BaseNode): boolean {
	if (node.node_type === "func") return false;
	if (node.node_type === "func_call" || node.node_type === "access_func") return true;
	return child_nodes(node).some(calls);
}

/**
 * The receiver of a method call to use once its arguments have been checked.
 * A receiver that is a place (`b`, `b.x`) or a borrow of one is what the
 * method works on, so a struct or class is saved only when a call made it.
 */
export function keep_receiver_first(
	target: BaseNode,
	type: Type,
	call: AccessFunctionCallNode,
	at: number,
	status: CheckStatus,
): BaseNode {
	const later = [...call.params, ...status.allocations.slice(at)];
	if (!later.some(calls)) return target;
	const self = call.resolved_function?.params[0];
	// A static call (`float.max(…)`) has no receiver.
	if (call.resolved_function && !self?.is_self_param) return target;
	if (self?.is_self_param && (self.is_ref || self.type?.is_ref) && !calls(target)) return target;
	// The library's accessors only read, so nothing can tell when they ran.
	const source = ungroup(target);
	const borrows =
		source.node_type === "access" &&
		(source as AccessNode).access.node_type === "access_func" &&
		call_returns_borrow((source as AccessNode).access as AccessFunctionCallNode);
	const accessor =
		borrows &&
		!!((source as AccessNode).access as AccessFunctionCallNode).resolved_function?.is_library &&
		!calls((source as AccessNode).target);
	const savable: boolean = can_save(type);
	if (savable) {
		const writes = reads_variable(target) ? writes_of(later, status) : undefined;
		if ((writes && reads_written(target, writes, status)) || (!accessor && calls(target))) {
			return save(target, type, at, status);
		}
		return target;
	}
	if (
		!type.name ||
		type.is_array ||
		type.is_view ||
		type.is_nullable ||
		accessor ||
		!calls(source) ||
		place_of(source) ||
		is_borrowed_field(source)
	) {
		return target;
	}
	return save(target, type, at, status);
}

/**
 * Whether `node` is a field reached through a call's borrow (`a.at(i).items`).
 * It is the owner's storage, so saving it would have the method work on a copy.
 */
function is_borrowed_field(node: BaseNode): boolean {
	let base = node;
	while (base.node_type === "access" && (base as AccessNode).access.node_type === "access_field") {
		base = ungroup((base as AccessNode).target);
	}
	return (
		base !== node &&
		base.node_type === "access" &&
		(base as AccessNode).access.node_type === "access_func" &&
		call_returns_borrow((base as AccessNode).access as AccessFunctionCallNode)
	);
}

/** Run every call in `values` now, in this order: they are about to be reordered. */
export function save_calls(values: BaseNode[], status: CheckStatus): void {
	for (let i = 0; i < values.length; i++) {
		const type = type_from_value_node(values[i], status);
		if (!calls(values[i]) || !can_save(type)) continue;
		values[i] = save(values[i], type, status.allocations.length, status);
		if (type.name === "string") (values[i] as ValueNode).is_moved = true;
	}
}

/**
 * Save the plain-variable arguments at `earlier` that the argument at
 * `index` may write. (Any other earlier argument already has a temporary.)
 * `is_borrowed(i)` marks an argument passed as `ref` or `mv`.
 */
export function keep_arguments_first(
	params: BaseNode[],
	index: number,
	earlier: number[],
	at: number,
	is_borrowed: (i: number) => boolean,
	status: CheckStatus,
): void {
	let writes: Writes | undefined;
	for (const i of earlier.toReversed()) {
		const param = params[i];
		if (param.node_type !== "value" || !reads_variable(param) || is_borrowed(i)) continue;
		const type = (param as ValueNode).type ?? find_value((param as ValueNode).value, status)?.type;
		if (!can_save(type)) continue;
		writes ??= writes_of([params[index], ...status.allocations.slice(at)], status);
		if (!writes) return;
		if (reads_written(param, writes, status)) params[i] = save(param, type, at, status);
	}
}

/**
 * The same for a literal's values (`[t, bump(ref t)]`, `[ x = t, … ]`), once
 * the one at `index` has been checked.
 */
export function keep_values_first(
	values: BaseNode[],
	index: number,
	at: number,
	status: CheckStatus,
): void {
	// Most literals call nothing: don't visit every earlier value for each one.
	if (status.allocations.length === at && !calls(values[index])) return;
	for (let i = index - 1; i >= 0; i--) {
		const type = type_from_value_node(values[i], status);
		const value = values[i];
		values[i] = keep_left_first(value, type, values[index], at, status);
		// The literal owns its strings: it takes the saved copy.
		if (values[i] !== value && type.name === "string") (values[i] as ValueNode).is_moved = true;
	}
}

/**
 * The base of `[ .. base, x = … ]` to use once the overrides have been
 * checked: the overrides run before the base is copied to its destination, so
 * a base that calls anything, or that an override may write, is saved first.
 */
export function keep_base_first(
	base: BaseNode,
	base_type: Type,
	overrides: BaseNode[],
	at: number,
	status: CheckStatus,
): BaseNode {
	const parts = [...overrides, ...status.allocations.slice(at)];
	const writes = writes_of(parts, status);
	const base_calls = calls(base);
	if (!(base_calls && parts.some(calls)) && !(writes && reads_written(base, writes, status))) {
		return base;
	}
	const type = clone_type(base_type);
	type.is_ref = undefined;
	const name = `_param_${status.var_name_counter.value++}`;
	const temp = new DeclarationNode(base.start, "private", "const", name, type, ungroup(base));
	status.allocations.splice(at, 0, temp);
	const saved = new ValueNode(base.start, name, type);
	if (is_owning_struct_type(type, status)) saved.is_moved = true;
	return saved;
}

/** Whether running `right` may change the variable or field `left`. */
export function writes_place(right: BaseNode, left: BaseNode, status: CheckStatus): boolean {
	const writes = writes_of([left], status) ? undefined : writes_of([right], status);
	return !!writes && reads_written(left, writes, status);
}
