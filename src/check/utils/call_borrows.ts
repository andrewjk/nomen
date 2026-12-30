import {
	call_returns_borrow,
	is_borrow_accessor_carrier,
	collect_expression_branch_values,
} from "../../build_common/string_return_analysis.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import type ParameterNode from "../../nodes/ParameterNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import {
	borrow_depth_of,
	borrow_owner_of,
	borrowed_via_of,
	element_borrow_place_via,
	is_element_borrow_value,
	is_partial_path,
	is_temporary_value,
	lends_storage,
} from "./borrow.ts";
import { type BorrowEdge, deepest, edges_of } from "./borrow_edges.ts";
import { root_and_path_of } from "./field_effects.ts";
import { type_owns_heap } from "./ownership.ts";
import type_from_value_node from "./type_from_value_node.ts";
import { held_views, struct_has_view_fields, view_field_types } from "./view_fields.ts";

/** Something a value may point into, and how deep in the scopes it lives. */
export interface BorrowSource {
	/** Undefined for a temporary, which has no name to change it by. */
	owner?: string;
	via?: string;
	is_element?: boolean;
	depth: number;
}

const BRANCHES = ["if", "match", "switch"];
const SCALAR = /^(?:bool|char|byte|u?int(?:8|16|32|64)?|float(?:32|64)?)$/;
const BYTES = /^(?:string|char|byte|u?int8)$/;

/**
 * What the value of `node` may point into. A call's result can point into any
 * argument it could have been made from: callers read the signature, not the
 * body. A branch's can point wherever any arm's does.
 *
 * `as_place` asks about the storage `node` names rather than what it holds:
 * for an owned variable passed to a call that is the variable itself.
 * `hoisted` are declarations not in scope yet, for arguments that were moved
 * to temporaries.
 */
export function sources_of(
	node: BaseNode | undefined,
	status: CheckStatus,
	as_place = false,
	hoisted: DeclarationNode[] = [],
): BorrowSource[] {
	if (!node) return [];
	if (node.node_type === "grouped") {
		return sources_of((node as GroupedNode).value, status, as_place, hoisted);
	}
	if (BRANCHES.includes(node.node_type)) {
		const arms = collect_expression_branch_values(node) as BaseNode[];
		return arms.flatMap((arm) => sources_of(arm, status, as_place, hoisted));
	}
	if (node.node_type === "value") {
		return variable_sources((node as ValueNode).value, status, as_place, hoisted);
	}
	if (node.node_type === "index") {
		const { target } = node as BaseNode & { target: BaseNode };
		return as_place ? sources_of(target, status, true, hoisted) : [];
	}
	const call = call_of(node);
	if (call) return call_sources(node, call, status, as_place, hoisted);
	if (node.node_type === "access") return field_sources(node as AccessNode, status, as_place);
	return as_place && is_temporary_value(node) ? [{ depth: status.scope_depth }] : [];
}

function call_of(node: BaseNode): FunctionCallNode | AccessFunctionCallNode | undefined {
	if (node.node_type === "func_call") return node as FunctionCallNode;
	const access = node.node_type === "access" ? (node as AccessNode).access : undefined;
	return access?.node_type === "access_func" ? (access as AccessFunctionCallNode) : undefined;
}

function variable_sources(
	name: string,
	status: CheckStatus,
	as_place: boolean,
	hoisted: DeclarationNode[],
): BorrowSource[] {
	const decl = status.values.findLast((v) => v.name === name);
	if (!decl) {
		const temp =
			hoisted.findLast((d) => d.name === name) ??
			status.allocations.findLast((d) => d.name === name);
		return temp?.value ? sources_of(temp.value, status, as_place, hoisted) : [];
	}
	if (!decl.has_view_borrows) {
		const depth = decl.borrow_depth ?? decl.decl_depth ?? 0;
		const edges = edges_of(decl).map((e) => ({ ...e, depth }));
		if (edges.length) return edges;
		// A view of nothing that can change (a literal), unless a caller made it.
		if (decl.type?.is_view ? !decl.is_param : !as_place) return [];
		return [{ owner: name, depth }];
	}
	return as_place
		? [{ owner: name, depth: decl.decl_depth ?? 0 }, ...held_sources(decl, undefined)]
		: [];
}

/** What a struct variable's `view` fields point into, or one of them. */
function held_sources(decl: StackValue, field: string | undefined): BorrowSource[] {
	const depth = decl.borrow_depth ?? decl.decl_depth ?? 0;
	const known = field === undefined ? undefined : decl.view_field_source_of?.get(field);
	const unattributed = [...(decl.view_field_unattributed_owners ?? [])];
	const all = [...(decl.view_field_owners ?? [])];
	const owners = known === undefined ? all : [...new Set([known, ...unattributed])];
	if (!owners.length) return [{ depth }];
	return owners.flatMap((owner): BorrowSource[] => {
		const paths = decl.view_field_paths?.get(owner);
		return paths ? paths.map((via) => ({ owner, via, depth })) : [{ owner, depth }];
	});
}

function field_sources(node: AccessNode, status: CheckStatus, as_place: boolean): BorrowSource[] {
	const located = root_and_path_of(node);
	const root = located && status.values.findLast((v) => v.name === located.root);
	if (type_from_value_node(node, status)?.is_view) {
		// What the field was set to, not the struct it is stored in.
		if (root?.has_view_borrows) return held_sources(root, located!.path.join("."));
		// (A field of a temporary: `a.copy().text`.)
		const held = root ? [] : [...held_views(node.target, status).owners];
		if (held.length) {
			return held.map(([owner, { depth }]) => ({
				owner: owner || undefined,
				depth: depth ?? status.scope_depth,
			}));
		}
	} else if (!as_place) {
		return [];
	}
	const field = (node.access as { name?: string }).name;
	const partial = is_partial_path(node.target, status);
	// (`m.get_or_panic(k).tag`, with the call moved to a temporary: it is
	// somewhere in `m`, but not at `m.tag`. A known slot is a place: `[0].tag`.)
	const is_hoisted = status.allocations.some(
		(d) => node.target.node_type === "value" && d.name === (node.target as ValueNode).value,
	);
	return sources_of(node.target, status, true).map((s) => {
		if (partial || !field || (is_hoisted && !s.via?.endsWith("]"))) return s;
		return { ...s, via: s.via ? `${s.via}.${field}` : field };
	});
}

function call_sources(
	node: BaseNode,
	call: FunctionCallNode | AccessFunctionCallNode,
	status: CheckStatus,
	as_place: boolean,
	outer_hoisted: DeclarationNode[],
): BorrowSource[] {
	const result = type_from_value_node(node, status);
	if (result && !result.is_view && struct_has_view_fields(result.name, status)) {
		if (!as_place) return [];
		const own = has_storage(result, status, new Set()) ? [{ depth: status.scope_depth }] : [];
		const held = [...held_views(node, status).owners];
		return [
			...own,
			...held.map(([owner, { depth }]) => ({
				owner: owner || undefined,
				depth: depth ?? status.scope_depth,
			})),
		];
	}
	const named =
		borrow_owner_of(node, status) !== undefined ||
		// (`xs.at(0).tag`: the element stays in its slot, whatever it holds.)
		(as_place && call_returns_borrow(node));
	if (!result || (!named && !lends_result(node, status))) {
		return as_place && is_temporary_value(node) ? [{ depth: status.scope_depth }] : [];
	}
	const own = (call as { allocations?: DeclarationNode[] }).allocations ?? [];
	const hoisted = [...outer_hoisted, ...own];
	const found = node.node_type === "access" ? receiver_sources(node as AccessNode, status) : [];
	for (const arg of lending_args(node, status)) {
		for (const source of sources_of(arg, status, true, hoisted)) {
			// An element or a string is lent as it is: replacing its owner frees it.
			found.push(result.is_view ? source : { ...source, is_element: true });
		}
	}
	return found;
}

/**
 * Whether a view from one of `decl`'s methods can only point where its `view`
 * fields do: it has no storage of its own to lend, so changing it, or its
 * going out of scope, leaves the view good (a cursor over text).
 */
function only_lends_views(decl: StackValue, status: CheckStatus): boolean {
	if (!decl.has_view_borrows || decl.is_param || !decl.type) return false;
	return !has_storage(decl.type, status, new Set());
}

function has_storage(type: Type, status: CheckStatus, around: Set<string>): boolean {
	const { name } = type;
	if (type.is_view || (SCALAR.test(name) && !type.is_array)) return false;
	if (type.is_array || type.is_nullable || around.has(name)) return true;
	const struct = structs_named(status.structs, name).find((s) => !s.is_simple_type);
	if (!struct || struct.is_class || struct.is_generic || type_owns_heap(type, status)) return true;
	around.add(name);
	return struct.fields.some((field) => has_storage(field.type, status, around));
}

/**
 * What the `view` fields of a function's result may point into: what it was
 * called on, or what its `view` arguments do.
 */
export function struct_result_sources(node: BaseNode, status: CheckStatus): BorrowSource[] {
	const call = call_of(node);
	const result = type_from_value_node(node, status);
	if (!call || !result?.name) return [];
	const held = view_field_types(result.name, status);
	const hoisted = (call as { allocations?: DeclarationNode[] }).allocations ?? [];
	const func = call.resolved_function as FunctionNode | undefined;
	const offset = func?.params[0]?.is_self_param ? 1 : 0;
	const found: BorrowSource[] = [];
	if (node.node_type === "access" && (offset || !func)) {
		found.push(...sources_of((node as AccessNode).target, status, true, hoisted));
	}
	for (const [i, arg] of (call.params ?? []).entries()) {
		const type = func?.params[i + offset]?.type ?? type_from_value_node(arg, status);
		if (func && !type?.is_view) continue;
		if (!type || !held.some((view) => could_hold(type, view, status))) continue;
		found.push(...sources_of(arg, status, true, hoisted));
	}
	return found;
}

function receiver_sources(node: AccessNode, status: CheckStatus): BorrowSource[] {
	const { target } = node;
	const root = root_and_path_of(target)?.root;
	const decl = root === undefined ? undefined : status.values.findLast((v) => v.name === root);
	// (A type's name: a static function has no receiver.)
	if (!decl && target.node_type === "value" && !/^_(?:recv|param)_\d/.test(root ?? "")) return [];
	if (!decl) return sources_of(target, status, true);
	const owner =
		borrow_owner_of(node, status) ??
		(call_returns_borrow(node) ? (decl.borrowed_from ?? decl.name) : undefined);
	if (only_lends_views(decl, status)) return held_sources(decl, undefined);
	const depth = decl.borrow_depth ?? decl.decl_depth ?? 0;
	const via = element_borrow_place_via(node, status) ?? borrowed_via_of(node, status);
	const is_element = is_element_borrow_value(node, status) || undefined;
	const first = owner === undefined ? [] : [{ owner, via, is_element, depth }];
	const more = (decl.more_borrows ?? []).map((e) => ({ ...e, depth }));
	return [...first, ...more, ...(decl.has_view_borrows ? held_sources(decl, undefined) : [])];
}

/** Whether a call's result points into what it was made from. */
export function lends_result(node: BaseNode, status: CheckStatus): boolean {
	const type = type_from_value_node(node, status);
	return !!type?.is_view || lends_storage(node, type, status);
}

/** What `arg` of `call` was written as, if checking the call moved it to a temporary. */
export function unhoisted(arg: BaseNode, call: BaseNode, status: CheckStatus): BaseNode {
	if (arg.node_type !== "value") return arg;
	const name = (arg as ValueNode).value;
	if (status.values.some((v) => v.name === name)) return arg;
	const own = [call, call_of(call)].flatMap((n) => (n?.allocations ?? []) as DeclarationNode[]);
	const temp = [...status.allocations, ...own].findLast((d) => d.name === name);
	return temp?.value ?? arg;
}

/** The arguments a call's result could point into. */
export function lending_args(node: BaseNode, status: CheckStatus): BaseNode[] {
	const call = call_of(node);
	const result = type_from_value_node(node, status);
	if (!call || !result || !lends_result(node, status)) return [];
	const func = call.resolved_function as FunctionNode | undefined;
	const offset = func?.params[0]?.is_self_param ? 1 : 0;
	return (call.params ?? []).filter((arg, i) =>
		can_lend(arg, func, func?.params[i + offset], result, status),
	);
}

function can_lend(
	arg: BaseNode,
	func: FunctionNode | undefined,
	param: ParameterNode | undefined,
	result: Type,
	status: CheckStatus,
): boolean {
	const type = param?.type ?? type_from_value_node(arg, status);
	if (!type || param?.is_moved || arg.node_type === "func") return false;
	// The library's lookups compare their key and never return it.
	if (func && param && is_lookup_key(func, param, status)) return false;
	return could_hold(type, result, status);
}

/**
 * Whether a library container only compares this argument with what it holds
 * (`map.get(key)`, `list.contains(value)`): it neither keeps nor returns it.
 */
export function is_lookup_key(
	func: FunctionNode,
	param: ParameterNode,
	status: CheckStatus,
): boolean {
	if (!func.is_library || param.is_moved || param.type.is_ref) return false;
	const looks_up = LOOKUPS.has(func.name) || param.name === "key";
	if (!looks_up || (param.name !== "key" && param.name !== "value")) return false;
	const owner = func.params[0]?.is_self_param ? func.params[0].type.name : undefined;
	return !!structs_named(status.structs, owner).at(0)?.generic_name;
}

const LOOKUPS = new Set(["contains", "has", "index_of", "remove"]);

/** Whether a `result` could point into a `type`. */
function could_hold(type: Type, result: Type, status: CheckStatus): boolean {
	const { name = "" } = type;
	if (name === "func" || type.func_params) return false;
	if (type.is_view || type.is_array || type.storage_kind === "heap_array" || name === "string") {
		return name === result.name || (BYTES.test(name) && BYTES.test(result.name ?? ""));
	}
	if (SCALAR.test(name)) return false;
	// The library's containers hold their type arguments, and nothing else.
	const is_library = structs_named(status.structs, name).some((s) => s.is_library);
	if (is_library && type.type_args?.length) {
		return type.type_args.some((held) => could_hold(held, result, status));
	}
	return (
		type_owns_heap(type, status) || !structs_named(status.structs, name).some((s) => !s.is_generic)
	);
}

/** The owners a new value of `node` borrows from; `is_view` is the holder's type. */
export function borrowed_edges(
	node: BaseNode | undefined,
	status: CheckStatus,
	is_view: boolean,
): BorrowEdge[] {
	if (!node) return [];
	const owner = borrow_owner_of(node, status);
	const via = element_borrow_place_via(node, status) ?? borrowed_via_of(node, status);
	const is_element = is_element_borrow_value(node, status) || undefined;
	const first = owner === undefined ? [] : [{ owner, via, is_element }];
	if (!is_view && !lends_result(node, status) && node.node_type !== "value") return first;
	const found = sources_of(node, status).flatMap((s) =>
		s.owner === undefined ? [] : [{ owner: s.owner, via: s.via, is_element: s.is_element }],
	);
	return found.length ? found : first;
}

/**
 * Whether a returned view outlives the call: it points only into `self`, or into
 * what a `view` parameter does. Callers take the result to borrow from either
 * (lending_args).
 */
export function borrows_from_caller(node: BaseNode, status: CheckStatus): boolean {
	const found = sources_of(node, status);
	if (!found.length) return borrow_owner_of(node, status) === "self";
	const result = type_from_value_node(node, status);
	return found.every(({ owner }) => {
		if (owner === "self") return true;
		const value = status.values.findLast((v) => v.name === owner);
		if (!value?.is_param || !value.type?.is_view || !result) return false;
		return could_hold(value.type, result, status);
	});
}

/**
 * What `view t = n.tag` borrows, when the value is a whole string that something
 * else owns: a field, a variable, or what a `ref out` call lends. Undefined for
 * any other value, and for a string that nothing would keep alive.
 */
export function lent_string_sources(
	node: BaseNode | undefined,
	status: CheckStatus,
): BorrowSource[] | undefined {
	if (!node || node.is_moved || is_dying_temporary(node, status)) return undefined;
	const type = type_from_value_node(node, status);
	if (type?.name !== "string" || type.is_array || type.is_view) return undefined;
	const is_place =
		node.node_type === "access"
			? !call_of(node) || lends_result(node, status)
			: node.node_type === "value" &&
				status.values.some((v) => v.name === (node as ValueNode).value);
	if (!is_place) return undefined;
	// Replacing the string frees it, so a store to it ends the borrow.
	return sources_of(node, status, true).map((s) => ({ ...s, is_element: true }));
}

/** `is_temporary_value`, except for a hidden variable that only holds a borrow. */
function is_dying_temporary(node: BaseNode, status: CheckStatus): boolean {
	if (!is_temporary_value(node)) return false;
	const root = root_and_path_of(node)?.root;
	const carrier = status.allocations.findLast((d) => d.name === root);
	return !carrier || !is_borrow_accessor_carrier(carrier);
}

/** Whether `node` is a method call on a struct with no storage of its own to lend. */
function lent_by_views(node: BaseNode, status: CheckStatus): boolean {
	if (node.node_type !== "access" || !call_of(node)) return false;
	const { target } = node as AccessNode;
	const root = target.node_type === "value" ? (target as ValueNode).value : undefined;
	const decl = status.values.findLast((v) => v.name === root);
	return !!decl && only_lends_views(decl, status);
}

/** `borrow_depth_of`, and for a view the depth of everything it may point into. */
export function value_borrow_depth(
	node: BaseNode,
	status: CheckStatus,
	is_view: boolean,
): number | undefined {
	const depth = borrow_depth_of(node, status);
	if (!is_view) return depth;
	const found = sources_of(node, status).map((s) => s.depth);
	return found.length && lent_by_views(node, status) ? deepest(found) : deepest([depth, ...found]);
}
