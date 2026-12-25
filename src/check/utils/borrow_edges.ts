import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";

/** One place a borrow points into: a variable, and the path from it. */
export interface BorrowEdge {
	owner: string;
	/** The field path below the owner, when it is known (StackValue.borrowed_via). */
	via?: string;
	/** A pointer into the owner's own storage (StackValue.is_element_borrow). */
	is_element?: boolean;
}

/**
 * Everything `value` may point into. Most borrows have one owner; a call that
 * could return either argument, or a view set differently in two branches, has
 * several, and changing any of them invalidates it.
 */
export function edges_of(value: StackValue | undefined): BorrowEdge[] {
	if (!value?.borrowed_from) return [];
	const first = {
		owner: value.borrowed_from,
		via: value.borrowed_via,
		is_element: value.is_element_borrow,
	};
	return value.more_borrows ? [first, ...value.more_borrows] : [first];
}

export function set_edges(value: StackValue, edges: BorrowEdge[]): void {
	Object.assign(value, edge_fields(edges));
}

/** The StackValue fields that record `edges`. */
export function edge_fields(edges: BorrowEdge[]) {
	const [first, ...rest] = unique_edges(edges);
	return {
		borrowed_from: first?.owner,
		borrowed_via: first?.via,
		is_element_borrow: first?.is_element || undefined,
		more_borrows: rest.length ? rest : undefined,
	};
}

function unique_edges(edges: BorrowEdge[]): BorrowEdge[] {
	const key = (e: BorrowEdge) => `${e.owner}|${e.via ?? ""}|${!!e.is_element}`;
	return [...new Map(edges.map((e) => [key(e), e])).values()];
}

export function same_edges(a: StackValue, b: StackValue): boolean {
	return JSON.stringify(edges_of(a)) === JSON.stringify(edges_of(b));
}

/** The borrows held where control leaves a block (a CheckStatus is one). */
export type BorrowState = Pick<
	CheckStatus,
	"values" | "invalidated_view_structs" | "invalidated_view_fields"
>;

/** What `status` knows about borrows here, unaffected by what is checked next. */
export function borrow_state(status: CheckStatus): BorrowState {
	return {
		values: status.values.map((v) => ({ ...v })),
		...copy_stale_views(status),
	};
}

export function copy_stale_views(status: BorrowState) {
	const { invalidated_view_structs: structs, invalidated_view_fields: fields } = status;
	return {
		invalidated_view_structs: structs && new Set(structs),
		invalidated_view_fields: fields && new Map([...fields].map(([k, v]) => [k, new Set(v)])),
	};
}

/**
 * After a branch or a loop: each value may point wherever any path that gets
 * here left it pointing, and is invalid if it is on any of them. Pass the
 * parent itself for a path that skips every arm. A borrow taken again on
 * every path is valid, whatever it was before.
 */
export function merge_borrows(status: CheckStatus, paths: BorrowState[]): void {
	if (!paths.length) return;
	const states = paths.map((p) => (p === status ? borrow_state(status) : p));
	for (const [i, value] of status.values.entries()) {
		const ends = states.map((s) => s.values[i]).filter((v) => v !== undefined);
		if (!ends.length) continue;
		const dead = ends.find((v) => v.borrow_invalidated);
		set_edges(value, ends.flatMap(edges_of));
		value.borrow_invalidated = dead ? true : ends[0].borrow_invalidated;
		value.invalidated_by = dead?.invalidated_by;
		value.borrow_depth = deepest(ends.map((v) => v.borrow_depth));
		const retaken = ends.map((v) => v.retaken_depth ?? 0);
		value.retaken_depth = Math.min(...retaken) || undefined;
		merge_view_fields(value, ends);
	}

	const structs = new Set(states.flatMap((s) => [...(s.invalidated_view_structs ?? [])]));
	const fields = new Map<string, Set<string>>();
	for (const [root, names] of states.flatMap((s) => [...(s.invalidated_view_fields ?? [])])) {
		fields.set(root, new Set([...(fields.get(root) ?? []), ...names]));
	}
	status.invalidated_view_structs = structs.size ? structs : undefined;
	status.invalidated_view_fields = fields.size ? fields : undefined;
}

export function deepest(depths: (number | undefined)[]): number | undefined {
	const known = depths.filter((d) => d !== undefined);
	return known.length ? Math.max(...known) : undefined;
}

/** The same for what a struct's `view` fields point into. */
function merge_view_fields(value: StackValue, ends: StackValue[]): void {
	if (!ends.some((v) => v.has_view_borrows)) {
		value.has_view_borrows = undefined;
		value.view_field_owners = undefined;
		value.view_field_source_of = undefined;
		value.view_field_unattributed_owners = undefined;
		value.view_field_paths = undefined;
		return;
	}
	const owners = new Set(ends.flatMap((v) => [...(v.view_field_owners ?? [])]));
	const unattributed = new Set(ends.flatMap((v) => [...(v.view_field_unattributed_owners ?? [])]));
	const source_of = new Map<string, string>();
	for (const [field, owner] of ends.flatMap((v) => [...(v.view_field_source_of ?? [])])) {
		const other = source_of.get(field);
		// Two arms set one field from different owners: either may be the one.
		if (other !== undefined && other !== owner) unattributed.add(other).add(owner);
		else source_of.set(field, owner);
	}
	const paths = new Map<string, string[]>();
	for (const owner of owners) {
		const holding = ends.filter((v) => v.view_field_owners?.has(owner));
		const known = holding.map((v) => v.view_field_paths?.get(owner));
		if (known.every((p) => p !== undefined)) paths.set(owner, [...new Set(known.flat())]);
	}
	const retaken = ends.map((v) => v.retaken_fields);
	value.has_view_borrows = true;
	value.view_field_owners = owners;
	value.view_field_source_of = source_of;
	value.view_field_unattributed_owners = unattributed.size ? unattributed : undefined;
	value.view_field_paths = paths;
	value.retaken_fields = new Map(
		[...(retaken[0] ?? [])].map(([field]) => [
			field,
			Math.min(...retaken.map((r) => r?.get(field) ?? 0)),
		]),
	);
}
