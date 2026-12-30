import add_error from "../../add_error.ts";
import { collect_expression_branch_values } from "../../build_common/string_return_analysis.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import type ParameterNode from "../../nodes/ParameterNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import type Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { deepest } from "./borrow_edges.ts";
import { sources_of, struct_result_sources } from "./call_borrows.ts";
import { root_and_path_of } from "./field_effects.ts";
import { note_view_field_read } from "./loop_borrows.ts";

/**
 * Whether the named struct (or any value struct embedded in its fields,
 * recursively) declares a `view T` field. A struct with view fields carries
 * non-mv borrows inside its bytes, which drives the borrow rules:
 * copies are sound (a pair copy aliases nothing owned), but escapes
 * (returning, outer-scope assignment) are checked against where those
 * borrows were taken.
 */
export function struct_has_view_fields(
	type_name: string | undefined,
	status: CheckStatus,
): boolean {
	if (!type_name) return false;
	const struct = structs_named(status.structs, type_name).find((s) => !s.is_simple_type);
	return !!struct && has_view_fields(struct, status, new Set());
}

function has_view_fields(struct: StructNode, status: CheckStatus, visited: Set<string>): boolean {
	if (visited.has(struct.name)) return false;
	visited.add(struct.name);
	for (const field of struct.fields) {
		if (field.type.is_view) return true;
		if (field.type.is_ref || field.type.is_array) continue;
		const field_struct = structs_named(status.structs, field.type.name).find(
			(s) => !s.is_simple_type && !s.is_class,
		);
		if (field_struct && has_view_fields(field_struct, status, visited)) return true;
	}
	return false;
}

/** The `view` fields at or below `path` in the struct variable `value`, as paths from it. */
export function view_paths_of(value: StackValue, path: string[], status: CheckStatus): string[] {
	const { type } = value;
	if (!type?.name || type.is_array || type.is_view) return [];
	const prefix = path.map((step) => `${step}.`).join("");
	return view_paths(type.name, status, []).filter((field) => field.startsWith(prefix));
}

function view_paths(type_name: string, status: CheckStatus, around: string[]): string[] {
	if (around.includes(type_name)) return [];
	const struct = structs_named(status.structs, type_name).find((s) => !s.is_simple_type);
	return (struct?.fields ?? []).flatMap((field) => {
		if (field.type.is_view) return [field.name];
		if (field.type.is_ref || field.type.is_array || !field.type.name) return [];
		const inner = view_paths(field.type.name, status, [...around, type_name]);
		return inner.map((name) => `${field.name}.${name}`);
	});
}

/**
 * Reject handing a whole struct to a call (as an argument, or as what a method
 * is called on) once the source of one of its `view` fields has changed: the
 * callee could read it.
 */
export function reject_stale_views(node: BaseNode | undefined, status: CheckStatus): boolean {
	const located = node && root_and_path_of(node);
	const value = located && status.values.findLast((v) => v.name === located.root);
	if (!value) return false;
	for (const path of view_paths_of(value, located.path, status)) {
		note_view_field_read(value.name, path, node.start, status);
		if (!view_fields_invalidated(value.name, status, path)) continue;
		add_error(
			status,
			"view_field_invalidated",
			`view field '${path}' was invalidated by a mutation of its source; re-fetch it after the mutation`,
			node.start,
		);
		return true;
	}
	return false;
}

/**
 * Whether a call may be handed a struct with `view` fields: only to read, for
 * as long as it runs. A constructor or a library function could keep it, and a
 * `ref` could be given views that die before the caller's struct does.
 */
export function can_borrow_view_struct(
	func: FunctionNode,
	param: ParameterNode | undefined,
	type: Type,
): boolean {
	if (!param || func.name === "#init" || func.is_library || func.is_foreign) return false;
	if (param.is_ref || param.type.is_ref || param.is_moved || param.is_variadic) return false;
	if (param.declaration === "var" || param.type.is_nullable) return false;
	return param.type.name === type.name && !param.type.is_array && !type.is_array;
}

/**
 * The root variable an access chain bottoms out at (`line.text` → "line",
 * `a.b.c` → "a", bare `x` → "x"). Returns undefined when the chain does not
 * bottom out in a plain name (e.g. a call receiver).
 */
export function root_var_of(node: BaseNode): string | undefined {
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
		return name === "null" ? undefined : name;
	}
	if (node.node_type === "access") {
		return root_var_of((node as AccessNode).target);
	}
	return undefined;
}

export interface BorrowInfo {
	depth?: number;
	/** The paths borrowed below the owner; undefined when one isn't known. */
	paths?: string[];
}

/** What a view stored into a field borrows from: nothing, for a literal. */
export function view_source_borrows(
	node: BaseNode,
	status: CheckStatus,
	hoisted?: DeclarationNode[],
): Map<string, BorrowInfo> {
	const infos = new Map<string, BorrowInfo>();
	for (const { owner = "", via, depth } of sources_of(node, status, true, hoisted)) {
		merge_borrow_info(infos, owner, { depth, paths: via ? [via] : undefined });
	}
	return infos;
}

/**
 * Borrow info contributed by a constructor call's `view T` arguments (e.g.
 * `Line(doc.slice(0, 5), 0, 5)`), by owner. Returns undefined when the call
 * passes no dependent views.
 */
export function ctor_call_view_borrow(
	call: FunctionCallNode,
	status: CheckStatus,
): Map<string, BorrowInfo> | undefined {
	const merged = new Map<string, BorrowInfo>();
	for (const i of call.view_param_indices ?? []) {
		const infos = view_source_borrows(
			call.params[i],
			status,
			call.allocations as DeclarationNode[],
		);
		for (const [owner, info] of infos) merge_borrow_info(merged, owner, info);
	}
	return merged.size ? merged : undefined;
}

/** Fold one borrow into the per-owner map: the deepest scope wins. */
function merge_borrow_info(map: Map<string, BorrowInfo>, owner: string, info: BorrowInfo) {
	const existing = map.get(owner);
	map.set(owner, {
		depth: deepest([existing?.depth, info.depth]),
		paths: existing ? join_paths(existing.paths, info.paths) : info.paths,
	});
}

function join_paths(a: string[] | undefined, b: string[] | undefined): string[] | undefined {
	return a && b && [...new Set([...a, ...b])];
}

/** What a struct value's `view` fields hold: see the StackValue fields of these names. */
export interface HeldViews {
	owners: Map<string, BorrowInfo>;
	source_of: Map<string, string>;
	unattributed: Set<string>;
	/** The fields whose source has already changed, or all of them. */
	stale: Set<string>;
	all_stale: boolean;
}

/**
 * What the `view` fields of a new struct value point into: from its
 * constructor's arguments, or from the variable it is a copy of (a `.copy()`
 * copies the pointer too).
 */
export function held_views(node: BaseNode | undefined, status: CheckStatus): HeldViews {
	const held: HeldViews = {
		owners: new Map(),
		source_of: new Map(),
		unattributed: new Set(),
		stale: new Set(),
		all_stale: false,
	};
	if (!node) return held;
	if (node.node_type === "grouped") return held_views((node as GroupedNode).value, status);
	if (["if", "match", "switch"].includes(node.node_type)) {
		const arms = collect_expression_branch_values(node) as BaseNode[];
		for (const arm of arms) join_held(held, held_views(arm, status));
		return held;
	}
	if (node.node_type === "func_call") {
		const call = node as FunctionCallNode;
		if (call.resolved_function && call.resolved_function.name !== "#init") {
			return held_from_call(node, status);
		}
		if (call.name.startsWith("_Tuple_")) return held_from_tuple(call, status);
		held.owners = ctor_call_view_borrow(call, status) ?? held.owners;
		held.source_of = ctor_call_view_field_sources(call, status) ?? held.source_of;
		const attributed = new Set(held.source_of.values());
		for (const owner of held.owners.keys()) {
			if (owner && !attributed.has(owner)) held.unattributed.add(owner);
		}
		return held;
	}
	if (node.node_type === "access") {
		const { target, access } = node as AccessNode;
		if (access.node_type === "access_func") {
			if (access.name !== "copy") return held_from_call(node, status);
			// (Copying one with a stale field is an error itself: reject_stale_views.)
			return { ...held_views(target, status), stale: new Set(), all_stale: false };
		}
	}
	const located = root_and_path_of(node);
	const source = located && status.values.findLast((v) => v.name === located.root);
	if (!source && located && !located.path.length) {
		// A receiver moved to a temporary (`a.copy().copy()`).
		const temp = status.allocations.findLast((d) => d.name === located.root);
		return temp?.value ? held_views(temp.value, status) : held;
	}
	// A caller's struct: what it borrows from isn't known here, only that it is
	// the caller's (as for a field read, in sources_of).
	if (source?.is_param && !source.has_view_borrows) {
		if (view_paths_of(source, located!.path, status).length) {
			held.owners.set(source.name, { depth: source.borrow_depth ?? source.decl_depth ?? 0 });
			held.unattributed.add(source.name);
		}
	}
	if (!source?.has_view_borrows) return held;
	for (const owner of source.view_field_owners ?? []) {
		held.owners.set(owner, {
			depth: source.borrow_depth,
			paths: source.view_field_paths?.get(owner),
		});
	}
	if (!held.owners.size) held.owners.set("", { depth: source.borrow_depth });
	held.unattributed = new Set(source.view_field_unattributed_owners);
	held.all_stale = !!status.invalidated_view_structs?.has(source.name);
	// A struct inside a struct (`w.line`): its fields are the ones below it.
	const prefix = located!.path.map((step) => `${step}.`).join("");
	const below = (field: string) => field.startsWith(prefix);
	for (const [field, owner] of source.view_field_source_of ?? []) {
		if (below(field)) held.source_of.set(field.slice(prefix.length), owner);
	}
	for (const field of status.invalidated_view_fields?.get(source.name) ?? []) {
		if (below(field)) held.stale.add(field.slice(prefix.length));
	}
	return held;
}

/**
 * What a tuple literal holds. An element may be a struct or tuple with `view`
 * fields of its own, which a constructor's argument can't be.
 */
function held_from_tuple(call: FunctionCallNode, status: CheckStatus): HeldViews {
	const held = held_views(undefined, status);
	for (const [i, element] of call.params.entries()) {
		const field = `_${i}`;
		if (call.type?.tuple_types?.[i]?.is_view) {
			const owners = view_source_borrows(element, status, call.allocations as DeclarationNode[]);
			const names = [...owners.keys()].filter(Boolean);
			join_held(held, {
				...held_views(undefined, status),
				owners,
				source_of: new Map(names.length === 1 ? [[field, names[0]]] : []),
				unattributed: new Set(names.length > 1 ? names : []),
			});
			continue;
		}
		const inner = held_views(element, status);
		const below = (name: string) => `${field}.${name}`;
		join_held(held, {
			...inner,
			source_of: new Map([...inner.source_of].map(([name, owner]) => [below(name), owner])),
			stale: new Set([...inner.stale].map(below)),
		});
	}
	return held;
}

/**
 * What a function's result holds: any of its `view` fields could point into
 * anything the call lent it. (What the function may return is checked in its
 * body: returned_views_outlive.)
 */
function held_from_call(node: BaseNode, status: CheckStatus): HeldViews {
	const owners = new Map<string, BorrowInfo>();
	for (const { owner = "", via, depth } of struct_result_sources(node, status)) {
		merge_borrow_info(owners, owner, { depth, paths: via ? [via] : undefined });
	}
	const unattributed = new Set([...owners.keys()].filter(Boolean));
	return { owners, source_of: new Map(), unattributed, stale: new Set(), all_stale: false };
}

/**
 * Whether a function may have this result type: a struct with `view` fields only
 * on its own, since what a tuple's, an array's or a nullable's views point into
 * isn't followed.
 */
export function can_return_view_struct(type: Type): boolean {
	return !type.is_array && !type.is_nullable && !type.name.startsWith("_Tuple_");
}

/**
 * Whether what the `view` fields of a returned struct point into outlives the
 * call: `self`, or what a `view` parameter does.
 */
export function returned_views_outlive(node: BaseNode, status: CheckStatus): boolean {
	if (node.node_type === "grouped") {
		return returned_views_outlive((node as GroupedNode).value, status);
	}
	if (["if", "match", "switch"].includes(node.node_type)) {
		const arms = collect_expression_branch_values(node) as BaseNode[];
		return arms.every((arm) => returned_views_outlive(arm, status));
	}
	if (!["func_call", "access", "value"].includes(node.node_type)) return false;
	return [...held_views(node, status).owners.keys()].every((owner) => {
		if (owner === "self") return true;
		const value = status.values.findLast((v) => v.name === owner);
		return !!value?.is_param && !!value.type?.is_view;
	});
}

/** The types of the `view` fields of a struct, those of its fields' structs included. */
export function view_field_types(
	type_name: string,
	status: CheckStatus,
	around: string[] = [],
): Type[] {
	if (around.includes(type_name)) return [];
	const struct = structs_named(status.structs, type_name).find((s) => !s.is_simple_type);
	return (struct?.fields ?? []).flatMap((field) => {
		if (field.type.is_view) return [field.type];
		if (field.type.is_ref || field.type.is_array || !field.type.name) return [];
		return view_field_types(field.type.name, status, [...around, type_name]);
	});
}

function join_held(into: HeldViews, from: HeldViews): void {
	for (const [owner, info] of from.owners) merge_borrow_info(into.owners, owner, info);
	for (const [field, owner] of from.source_of) {
		const other = into.source_of.get(field);
		if (other !== undefined && other !== owner) into.unattributed.add(other).add(owner);
		else into.source_of.set(field, owner);
	}
	for (const owner of from.unattributed) into.unattributed.add(owner);
	for (const field of from.stale) into.stale.add(field);
	into.all_stale ||= from.all_stale;
}

/** The StackValue fields that record `held`. */
export function held_view_fields(held: HeldViews) {
	const has = held.owners.size > 0;
	const known = [...held.owners].flatMap(([owner, { paths }]) =>
		paths ? [[owner, paths] as const] : [],
	);
	return {
		has_view_borrows: has || undefined,
		view_field_owners: has ? new Set([...held.owners.keys()].filter(Boolean)) : undefined,
		view_field_source_of: has ? held.source_of : undefined,
		view_field_unattributed_owners: held.unattributed.size ? held.unattributed : undefined,
		view_field_paths: has ? new Map(known) : undefined,
	};
}

/** `name` was given a new value: which of its `view` fields can't be read. */
export function set_stale_views(name: string, held: HeldViews, status: CheckStatus): void {
	status.invalidated_view_structs?.delete(name);
	status.invalidated_view_fields?.delete(name);
	if (held.all_stale) (status.invalidated_view_structs ??= new Set()).add(name);
	if (held.stale.size) {
		(status.invalidated_view_fields ??= new Map()).set(name, new Set(held.stale));
	}
}

/**
 * Record that view values were stored in the struct variable `root`: it now
 * borrows from each owner as well as from those it had. A borrow the deepest
 * in the scopes decides where the struct can go.
 *
 * With `field` (`root.field = …`) the store gives exactly that field a new
 * value: it isn't stale any more, and its old owner is dropped once no other
 * field needs it. With `sources` a whole struct was stored in a field, and they
 * say which owner each of its fields has. An owner no field is known for is
 * unattributed: changing it rejects every `view` field.
 */
export function merge_view_borrows_into_var(
	root: string | undefined,
	infos: Map<string, BorrowInfo>,
	status: CheckStatus,
	stored: { field: string } | { sources: Map<string, string>; unattributed: Set<string> },
) {
	if (!root || infos.size === 0) return;
	const sv = status.values.findLast((v) => v.name === root);
	if (!sv) return;
	sv.has_view_borrows = true;
	sv.view_field_owners ??= new Set();
	sv.view_field_source_of ??= new Map();
	sv.view_field_paths ??= new Map();
	sv.view_field_unattributed_owners ??= new Set();
	sv.borrow_depth = deepest([sv.borrow_depth, ...[...infos.values()].map((i) => i.depth)]);
	const owners = [...infos.keys()].filter(Boolean);
	for (const owner of owners) {
		// (An owner held already with no path recorded stays unknown.)
		const { paths } = infos.get(owner)!;
		const known = sv.view_field_owners.has(owner)
			? join_paths(sv.view_field_paths.get(owner), paths)
			: paths;
		sv.view_field_owners.add(owner);
		if (known) sv.view_field_paths.set(owner, known);
		else sv.view_field_paths.delete(owner);
	}

	let sources: Map<string, string>;
	if ("field" in stored) {
		const { field } = stored;
		const previous = sv.view_field_source_of.get(field);
		sources = new Map(owners.length === 1 ? [[field, owners[0]]] : []);
		sv.view_field_source_of.delete(field);
		if (owners.length > 1) {
			for (const owner of owners) sv.view_field_unattributed_owners.add(owner);
		}
		const in_use = [...sv.view_field_source_of.values(), ...owners];
		if (previous && !in_use.includes(previous)) {
			if (!sv.view_field_unattributed_owners.has(previous)) {
				sv.view_field_owners.delete(previous);
			}
		}
		status.invalidated_view_fields?.get(root)?.delete(field);
	} else {
		sources = stored.sources;
		for (const owner of stored.unattributed) sv.view_field_unattributed_owners.add(owner);
	}
	for (const [field, owner] of sources) sv.view_field_source_of.set(field, owner);
}

/**
 * Per-field owner attribution for a constructor call's `view T` arguments
 * (`Pair(a.slice(0, 2), b.slice(0, 2))` → `{first: "a", second: "b"}`): the
 * i-th view param maps to the struct's i-th field (ctor params mirror the
 * field order). Returns undefined when ANY piece cannot be attributed — an
 * unresolvable struct, a non-field-mapped param, an ownerless source — so
 * the caller keeps the wholesale fallback instead of a half-precise record.
 */
export function ctor_call_view_field_sources(
	call: FunctionCallNode,
	status: CheckStatus,
): Map<string, string> | undefined {
	const struct = structs_named(status.structs, call.name).find((s) => !s.is_simple_type);
	if (!struct || !call.view_param_indices?.length) return undefined;
	const out = new Map<string, string>();
	for (const i of call.view_param_indices) {
		const field = struct.fields[i];
		if (!call.params[i] || !field?.type.is_view) return undefined;
		const owners = [
			...view_source_borrows(call.params[i], status, call.allocations as DeclarationNode[]).keys(),
		];
		// (A literal points into nothing, so there is nothing to attribute.)
		if (owners.length > 1 || owners[0] === "") return undefined;
		if (owners.length) out.set(field.name, owners[0]);
	}
	return out.size ? out : undefined;
}

/** `root.field = …` stored a struct that has `view` fields of its own. */
export function store_held_views(
	root: string | undefined,
	field: string | undefined,
	held: HeldViews,
	status: CheckStatus,
): void {
	const sv = root === undefined ? undefined : status.values.findLast((v) => v.name === root);
	if (!sv || !field) return;
	const stale = status.invalidated_view_fields?.get(sv.name);
	for (const name of stale ?? []) if (name.startsWith(`${field}.`)) stale!.delete(name);
	for (const name of sv.view_field_source_of?.keys() ?? []) {
		if (name.startsWith(`${field}.`)) sv.view_field_source_of!.delete(name);
	}
	merge_view_borrows_into_var(root, held.owners, status, {
		sources: new Map([...held.source_of].map(([name, owner]) => [`${field}.${name}`, owner])),
		unattributed: held.unattributed,
	});
	if (held.all_stale) (status.invalidated_view_structs ??= new Set()).add(sv.name);
	if (held.stale.size) {
		status.invalidated_view_fields ??= new Map();
		const names = status.invalidated_view_fields.get(sv.name) ?? new Set();
		for (const name of held.stale) names.add(`${field}.${name}`);
		status.invalidated_view_fields.set(sv.name, names);
	}
}

/**
 * Whether views stored in `holder` could die before it does: it belongs to the
 * caller (`self`, a `ref` parameter) or is a global, and they point into something
 * else. Its caller isn't told about the store, so it can't check that either.
 * A constructor is the exception: what its `view` parameters point into is
 * recorded where it is called (ctor_call_view_borrow).
 */
export function views_outlived_by(
	holder: StackValue,
	infos: Map<string, BorrowInfo>,
	status: CheckStatus,
): boolean {
	const is_ref = holder.is_param && (holder.type?.is_ref || holder.name === "self");
	// (A lambda storing in a variable of the function around it.)
	const outlives = (v: StackValue) => status.values.indexOf(v) < status.function_value_base;
	if (!is_ref && !outlives(holder)) return false;
	const func = status.stack.findLast((n) => n.node_type === "func") as FunctionNode | undefined;
	if (!func) return false;
	return [...infos.keys()].some((owner) => {
		if (owner === holder.name) return false;
		const source = status.values.findLast((v) => v.name === owner);
		if (source && outlives(source)) return false;
		return !(func.name === "#init" && source?.is_param && source.type?.is_view);
	});
}

/**
 * A direct store from an unconditional source (a literal / const) re-points
 * exactly that field: clear its precise staleness. Wholesale staleness
 * (unattributed dependencies) intentionally survives — the store says
 * nothing about the fields it didn't write.
 */
export function refresh_view_field(root: string | undefined, field: string, status: CheckStatus) {
	if (!root) return;
	status.invalidated_view_fields?.get(root)?.delete(field);
}

/**
 * Whether a value of this type can carry a non-mv view borrow: the type
 * itself is a `view`, a `ref` (a borrow by definition — keep the existing
 * taint), a struct declaring (transitively) `view T` fields, or a generic
 * instantiation with such an argument. Anything else (primitives, owned
 * strings, containers of owned values) owns its storage outright, so a call
 * producing it does not propagate its view arguments' borrows — tainting it
 * is a false positive (e.g. returning `slice_string(view)` from a function
 * returning owned `string`). Callers pass an unset/unknown type through as
 * carrying, preserving today's behavior where nothing is known.
 */
export function type_can_carry_view_borrow(type: Type | undefined, status: CheckStatus): boolean {
	if (!type || !type.name) return true;
	if (type.is_view || type.is_ref) return true;
	if (struct_has_view_fields(type.name, status)) return true;
	return (type.type_args ?? []).some((t) => type_can_carry_view_borrow(t, status));
}

/**
 * Whether reading view fields of `root` is currently rejected because their
 * source was mutated (reassigned / ref-mutated). `field` narrows to the
 * precise tier: only the named field's staleness counts — the wholesale tier
 * (unattributed dependencies) rejects any field of the root.
 */
export function view_fields_invalidated(
	root: string | undefined,
	status: CheckStatus,
	field?: string,
): boolean {
	if (!root) return false;
	if (status.invalidated_view_structs?.has(root)) return true;
	if (field && status.invalidated_view_fields?.get(root)?.has(field)) return true;
	return false;
}
