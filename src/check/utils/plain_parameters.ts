import { SIMPLE_TYPES } from "../../built_in_types.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import EnumNode from "../../nodes/EnumNode.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import type ParameterNode from "../../nodes/ParameterNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import TraitNode from "../../nodes/TraitNode.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * Which `ref` parameters could be plain ones, for the "only read" warning.
 *
 * A parameter that is never written through can still need its `ref`:
 *  - something borrowed from it is changed (`const n = state.nodes.at(0)`,
 *    then `n.rename(…)`), which a plain parameter's read-only borrow rejects;
 *  - the function lends from it (`ref out T`);
 *  - its signature isn't its own to choose: it implements a trait method,
 *    handles an event, or is passed around as a value.
 *
 * The answer errs towards "needs its `ref`": the cost is a missed suggestion,
 * where the other mistake is advice that doesn't compile.
 */
export interface PlainParameters {
	/** Whether the function's signature can change without breaking a contract. */
	signature_is_free(param: ParameterNode): boolean;
	/** Whether nothing reached through the parameter is changed or lent. */
	only_reads(param: ParameterNode): boolean;
}

export function find_plain_parameters(user: BaseNode[], status: CheckStatus): PlainParameters {
	// Clones of a generic share their template's offsets, and so its entry.
	const owners = new Map<number, { func: FunctionNode; free: boolean }>();
	const values = names_used_as_values(user);
	const add = (func: FunctionNode, own_signature: boolean): void => {
		// Methods are reached from their type first, then as plain functions.
		if (func.params.some((param) => owners.has(param.start))) return;
		const free = own_signature && !func.is_handler && !values.has(func.name);
		for (const param of func.params) owners.set(param.start, { func, free });
	};
	for (const stmt of user) {
		walk(stmt, (node) => {
			if (node.node_type === "struct" || node.node_type === "enum") {
				const type = node as StructNode | EnumNode;
				for (const func of type.functions) {
					add(func, !is_trait_method(func, type.traits, status));
				}
			} else if (node.node_type === "trait") {
				for (const func of (node as TraitNode).functions) add(func, false);
			} else if (node.node_type === "func") {
				// A lambda's signature follows the func type it is given to.
				add(node as FunctionNode, !(node as FunctionNode).is_closure);
			}
		});
	}
	return {
		signature_is_free: (param) => !!owners.get(param.start)?.free,
		only_reads: (param) => {
			const func = owners.get(param.start)?.func;
			return !!func && !func.return_type?.is_ref && !changes_through(func, param, status);
		},
	};
}

/**
 * Record the names a mutation reaches, whatever they are bound to: the root of
 * a field path, or every name in a target that isn't one (`xs.at(i).add(…)`).
 */
export function record_mutated_names(
	target: BaseNode,
	root: string | undefined,
	status: CheckStatus,
): void {
	const func = status.current_function;
	if (!func || func.is_library || !status.mutated_names) return;
	let names = status.mutated_names.get(func.start);
	if (!names) status.mutated_names.set(func.start, (names = new Set()));
	if (root !== undefined) names.add(root);
	else add_value_names(target, names);
}

function is_trait_method(func: FunctionNode, traits: string[], status: CheckStatus): boolean {
	if (!traits.length) return false;
	// A trait that isn't in scope here can't clear the method.
	return traits.some((name) => {
		const trait = status.traits.find((t) => t.name === name);
		return !trait || trait.functions.some((f) => f.name === func.name);
	});
}

/** Whether `func` changes something that `param` lent it. */
function changes_through(func: FunctionNode, param: ParameterNode, status: CheckStatus): boolean {
	const mutated = new Set<string>();
	const bindings: { name: string; value?: BaseNode }[] = [];
	const scalars = new Set<string>();
	const others = new Set<string>();
	walk(func, (node) => {
		if (node.node_type === "func") {
			for (const name of status.mutated_names?.get(node.start) ?? []) mutated.add(name);
		} else if (node.node_type === "declare") {
			const { name, value, type } = node as DeclarationNode;
			// A copied number or string has no tie to where it came from.
			const scalar = type?.name === "string" || SIMPLE_TYPES.includes(type?.name ?? "");
			(scalar ? scalars : others).add(name);
			bindings.push({ name, value });
		} else if (node.node_type === "assign") {
			const { left_value, right_value } = node as AssignmentNode;
			if (left_value.node_type === "value") {
				bindings.push({ name: (left_value as ValueNode).value, value: right_value });
			}
		}
	});
	if (!mutated.size) return false;

	// Every name bound, at any remove, from an expression that reads `param`.
	const reached = new Set([param.name]);
	for (let size = 0; size !== reached.size;) {
		size = reached.size;
		for (const { name, value } of bindings) {
			if (!value || reached.has(name)) continue;
			if (scalars.has(name) && !others.has(name)) continue;
			const names = add_value_names(value, new Set());
			if ([...names].some((n) => reached.has(n))) reached.add(name);
		}
	}

	const known = new Set(bindings.filter((b) => b.value).map((b) => b.name));
	for (const p of func.params) known.add(p.name);
	// A name with no initializer to follow (a pattern's binding, a loop item)
	// may have come from the parameter.
	return [...mutated].some((name) => reached.has(name) || !known.has(name));
}

/** Names read as plain values or fields, so perhaps a function passed along. */
function names_used_as_values(user: BaseNode[]): Set<string> {
	const names = new Set<string>();
	for (const stmt of user) {
		walk(stmt, (node) => {
			if (node.node_type === "value") names.add((node as ValueNode).value);
			if (node.node_type === "access_field") names.add((node as AccessFieldNode).name);
		});
	}
	return names;
}

function add_value_names(root: BaseNode, names: Set<string>): Set<string> {
	walk(root, (node) => {
		if (node.node_type === "value") names.add((node as ValueNode).value);
	});
	return names;
}

function walk(root: BaseNode, visit: (node: BaseNode) => void): void {
	const stack: BaseNode[] = [root];
	while (stack.length) {
		const node = stack.pop()!;
		visit(node);
		for (const child of child_nodes(node)) stack.push(child);
	}
}
