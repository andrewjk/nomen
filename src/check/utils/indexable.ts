import { structs_named } from "../../build_common/structs_named.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * Whether a value's struct (generic, mono or plain) declares `trait_name` in
 * its conformance clause. A mono clone carries its generic's traits.
 */
export function conforms_to(
	type_name: string | undefined,
	trait_name: string,
	status: CheckStatus,
): boolean {
	if (!type_name) return false;
	const struct = structs_named(status.structs, type_name).at(0);
	return !!struct?.traits.includes(trait_name);
}

/**
 * An `Indexable<T>` conformer (core/System/Indexable.nm) keeps its elements
 * in numbered slots: a borrow of an element is tracked by its slot, and its
 * `set(i, value)` replaces only slot `i`.
 */
export function is_indexable(type_name: string | undefined, status: CheckStatus): boolean {
	return conforms_to(type_name, "Indexable", status);
}

/**
 * Whether calling `method` on `type_name` replaces exactly one slot: the
 * receiver is `Indexable` and `method` is one of the trait's `ref self`
 * methods (`set`, `set_or_panic`), read from the trait's declaration.
 */
export function is_indexable_slot_write(
	type_name: string | undefined,
	method: string,
	status: CheckStatus,
): boolean {
	if (!is_indexable(type_name, status)) return false;
	const trait = status.traits.find((t) => t.name === "Indexable");
	return !!trait?.functions.some(
		(f) =>
			f.name === method && f.params.some((p) => p.is_self_param && (p.is_ref || p.type?.is_ref)),
	);
}

/**
 * Whether `method` is the receiver's implementation of a method that
 * `trait_name` declares: the receiver conforms to the trait, and the trait
 * declares a function of that name.
 */
export function implements_trait_method(
	type_name: string | undefined,
	trait_name: string,
	method: string,
	status: CheckStatus,
): boolean {
	if (!conforms_to(type_name, trait_name, status)) return false;
	const trait = status.traits.find((t) => t.name === trait_name);
	return !!trait?.functions.some((f) => f.name === method);
}

/**
 * Whether `func` called on `type_name` keeps borrows of the receiver's
 * elements alive: the receiver is `StableIndexable` (elements never move
 * once added) and the method's `out` contract only GROWS a count
 * (`out: self.length += 1`, like `StableList.push`). Anything else — a
 * `set`, a `truncate`, a method with no declared effect — still
 * invalidates as usual.
 */
export function keeps_element_borrows(
	type_name: string | undefined,
	func: FunctionNode,
	status: CheckStatus,
): boolean {
	if (!conforms_to(type_name, "StableIndexable", status)) return false;
	const effects = func.length_effects ?? [];
	if (!effects.length) return false;
	return effects.every((e) => {
		if (e.operator !== "+=" || e.right_value?.node_type !== "value") return false;
		const n = Number((e.right_value as ValueNode).value);
		return Number.isInteger(n) && n > 0;
	});
}

/**
 * The count field `func`'s `out` contract bumps by one (`self.length += 1`
 * names `length`) — the commit the in-place push lowering performs after
 * building into the append slot, read from the contract rather than
 * assumed. Undefined when no such effect is declared.
 */
export function bumped_count_field(func: FunctionNode): string | undefined {
	for (const e of func.length_effects ?? []) {
		if (e.operator !== "+=" || e.right_value?.node_type !== "value") continue;
		if ((e.right_value as ValueNode).value !== "1") continue;
		const lhs = e.left_value as {
			node_type: string;
			target?: ValueNode;
			access?: { name?: string };
		};
		if (
			lhs.node_type === "access" &&
			lhs.target?.node_type === "value" &&
			lhs.target.value === "self" &&
			lhs.access?.name
		) {
			return lhs.access.name;
		}
	}
	return undefined;
}
