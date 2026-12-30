import { enum_copy_is_deep } from "../../build_common/box_clone.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { get_built_in_type } from "../../built_in_types.ts";
import type Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import { is_box_type } from "./box.ts";
import { is_copyable } from "./copyable_bound.ts";
import type_has_ordering from "./type_has_ordering.ts";
import type_name from "./type_name.ts";
import { written_type } from "./wrapped_args.ts";

/**
 * Bounds the compiler DERIVES instead of reading a declared conformance: a
 * System generic spells one on its type parameter (`Channel<T:
 * ChannelElement>`), and an argument satisfies it by what it is — no type
 * writes `: ChannelElement`, and the traits are internal, so none can. A
 * declared bound (`struct Container<T: Control>`) is still checked against
 * the argument's `traits` (monomorphize).
 */
interface DerivedBound {
	/** Whether `arg` (a flattened type argument) satisfies the bound. */
	holds: (arg: Type, status: CheckStatus) => boolean;
	/** The error for an argument that doesn't, on generic `owner`. */
	message: (owner: string, arg: Type) => string;
}

export const DERIVED_BOUNDS: ReadonlyMap<string, DerivedBound> = new Map([
	["ChannelElement", { holds: is_channel_element, message: channel_element_message }],
	["Comparable", { holds: is_comparable, message: comparable_message }],
	["Copyable", { holds: is_copyable, message: copyable_message }],
]);

/**
 * What a `Channel` can carry, which comes from how it stores a message: it
 * copies the value into a queue node as bytes (see core/System/Channel.nm).
 * A number, bool or char, `string` (copied in, moved out), a value struct
 * (a non-`mv` one is a full byte copy; a `mv` one moves in), a `Box` (its
 * one owning pointer moves in), and an enum: a payload-less or non-`mv`
 * one copies as bytes, and a `mv enum` keeps the enum copy convention (the
 * node deep-copies its payloads), so its payloads need a deep copy and no
 * nested owning enum. Not a class (a reference: a `Sendable` class is still
 * not a byte copy), a bare array or a bare nullable.
 */
function is_channel_element(element: Type, status: CheckStatus): boolean {
	if (element.is_array || element.is_nullable) return false;
	const name = element.name ?? "";
	if (name === "string" || get_built_in_type(name)) return true;
	if (is_box_type(name, status.structs)) return true;
	const is_value_struct = structs_named(status.structs, name).some(
		(s) => !s.is_simple_type && !s.is_generic && !s.is_class,
	);
	if (is_value_struct) return true;
	const enum_node = status.enums.find((e) => e.name === name);
	if (!enum_node) return false;
	return (
		!enum_node.has_associated_data ||
		!enum_node.is_owning ||
		(enum_copy_is_deep(enum_node, status) &&
			!enum_node.cases.some((c) =>
				c.params.some((p) =>
					status.enums.some((e) => e.name === p.type.name && e.has_associated_data && e.is_owning),
				),
			))
	);
}

function channel_element_message(owner: string, element: Type): string {
	const shown = `${element.name ?? ""}${element.is_array ? "[]" : ""}${element.is_nullable ? "?" : ""}`;
	return `${owner}<${shown}> is not supported — a channel carries a number, bool, char, an enum, string, a struct, an array, a nullable or a Box; send an index or id and keep the value elsewhere`;
}

/** `Comparable` (the bound on `SortedMap`'s key and `PriorityQueue`'s priority): a type `<` orders. */
function is_comparable(element: Type, status: CheckStatus): boolean {
	if (element.is_array || element.is_nullable) return false;
	return type_has_ordering(element.name ?? "", status.structs, status);
}

function comparable_message(owner: string, element: Type): string {
	const written = written_type(element);
	const shown = type_name(written);
	return `${owner} compares '${shown}' with '<', which '${shown}' doesn't define — use a number, char, string or a struct that declares '#op_cmp'`;
}

function copyable_message(owner: string, element: Type): string {
	const shown = type_name(written_type(element));
	return `${owner} copies its values, and '${shown}' can't be copied — use a number, string, enum, plain struct, or an mv struct with a deep 'copy()'`;
}
