import type StructNode from "../nodes/StructNode.ts";

/** Types by name: every one that a list and the lists copied from it have
 *  held, so a lookup still has to check the list itself. */
interface StructIndex {
	by_name: Map<string, Entry[]>;
	/** Those whose emission name isn't the one the source uses, by that one. */
	by_source_name: Map<string, Entry[]>;
	/** Generic types, by the names of their type parameters. */
	by_type_param: Map<string, Entry[]>;
	/** How much of the list is in `by_name`. */
	length: number;
}

interface Entry {
	struct: StructNode;
	/** Where it was in the list it was found in, and is in copies made since. */
	at: number;
}

const indexes = new WeakMap<readonly StructNode[], StructIndex>();

/** A copy of the visible types, for a scope that adds to them. */
export function clone_structs(structs: StructNode[]): StructNode[] {
	const copy = structs.slice();
	const index = index_structs(structs);
	indexes.set(copy, { ...index, length: copy.length });
	return copy;
}

/** Types were taken out of `structs`, so the rest may have moved. */
export function structs_removed(structs: readonly StructNode[]): void {
	indexes.delete(structs);
}

function index_structs(structs: readonly StructNode[]): StructIndex {
	let index = indexes.get(structs);
	if (!index) {
		index = {
			by_name: new Map(),
			by_source_name: new Map(),
			by_type_param: new Map(),
			length: 0,
		};
		indexes.set(structs, index);
	}
	for (let i = index.length; i < structs.length; i++) {
		const struct = structs[i];
		add_entry(index.by_name, struct.name, struct, i);
		if (struct.source_name && struct.source_name !== struct.name) {
			add_entry(index.by_source_name, struct.source_name, struct, i);
		}
		for (const param of struct.type_params) add_entry(index.by_type_param, param, struct, i);
	}
	index.length = structs.length;
	return index;
}

function add_entry(
	entries: Map<string, Entry[]>,
	name: string,
	struct: StructNode,
	at: number,
): void {
	const same = entries.get(name);
	if (!same) entries.set(name, [{ struct, at }]);
	else if (!same.some((e) => e.at === at && e.struct === struct)) same.push({ struct, at });
}

/** Whether `structs` has the type there. Lists are only added to at the end, but for
 *  `structs_removed`. */
function is_in(structs: readonly StructNode[], { struct, at }: Entry): boolean {
	return structs[at] === struct;
}

/**
 * The types in `structs` called `name`, in order: what
 * `structs.filter((s) => s.name === name)` gives (each once), without reading every
 * type's name. A generic's instances make the list long.
 */
export function structs_named(
	structs: readonly StructNode[],
	name: string | undefined,
): StructNode[] {
	if (!name) return [];
	const found = index_structs(structs).by_name.get(name);
	return found ? in_order(structs, found) : [];
}

/** The types in `structs` that are called `name` or that the source calls that, in order. */
export function structs_called(structs: readonly StructNode[], name: string): StructNode[] {
	const index = index_structs(structs);
	const named = index.by_name.get(name);
	const sourced = index.by_source_name.get(name);
	if (!named && !sourced) return [];
	return in_order(structs, sourced ? [...(named ?? []), ...sourced] : named!);
}

/** Whether a generic type in `structs` has a type parameter called `name`. */
export function is_struct_type_param(structs: readonly StructNode[], name: string): boolean {
	const found = index_structs(structs).by_type_param.get(name);
	return !!found && found.some((entry) => is_in(structs, entry));
}

function in_order(structs: readonly StructNode[], found: Entry[]): StructNode[] {
	// (Nearly every name has one type.)
	if (found.length === 1) return is_in(structs, found[0]) ? [found[0].struct] : [];
	const placed = found.filter((entry) => is_in(structs, entry));
	if (placed.length > 1) placed.sort((a, b) => a.at - b.at);
	return [...new Set(placed.map((e) => e.struct))];
}
