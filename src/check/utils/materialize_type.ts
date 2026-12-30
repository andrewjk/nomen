import { mono_type_name } from "../../build_common/mono_name.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import Type from "../../nodes/Type.ts";
import { instantiate_generic_type } from "../check_function_call_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import { materialize_anon_enum_type } from "./anon_enum.ts";
import { resolve_type_arg_names } from "./resolve_declared_type.ts";
import { materialize_tuple_type } from "./tuple_struct.ts";

/**
 * Materialize a composite annotation type in place-safe fashion: tuple types
 * `[T1, T2]` become their generated struct type, and anonymous enum types
 * `[.ok(T), .error]` become their generated enum type. Any other type is
 * returned unchanged. This is the single dispatch point used by every
 * annotation site (declarations, params, return types) so both composite
 * forms behave identically everywhere a type can be written.
 *
 * A GENERIC array element (`Box<Cell>[]`, `Array<Box<Cell>>`) flattens here
 * too: the element mono is materialized (existence checks already ran
 * against the generic spelling — name + args — so this is the first point
 * where the mono can be registered), then the element collapses to its
 * monomorphized name and the args drop. Every `"Array_" + elem` container
 * site (checker routing, both backends' layout/mono emission) then keys the
 * same mono struct (`Array_Box_Cell`), instead of the bare generic whose
 * args those sites never read (`Array_Box`).
 */
export default function materialize_type(type: Type, status: CheckStatus): Type {
	if (type.name === "tuple" && type.tuple_types?.length) {
		// A generic element (`[int, Result<string, E>]`, `[int, string ! E]`)
		// resolves to its mono first, so the tuple's field (and name) carry
		// the concrete type rather than the bare generic.
		type.tuple_types = type.tuple_types.map((t) => materialize_generic_arg(t, status));
		const tuple = materialize_tuple_type(type, status);
		resolve_tuple_fields(tuple.name, status);
		return tuple;
	}
	if (type.name.startsWith("_Tuple_")) {
		resolve_tuple_fields(type.name, status);
		return type;
	}
	// A generic whose args hold a tuple (`Result<[int, string], E>`,
	// `[int, string] ! E`): the arg becomes its struct before the caller
	// instantiates the generic.
	if (!type.is_array && type.type_args?.length) {
		type.type_args = type.type_args.map((t) => materialize_type(t, status));
	}
	// A NESTED array (`int[][]`, `Array<Array<int>>`): materialize the inner
	// level's generics (best effort — simple element types are unchanged) and
	// keep the rest of the shape.
	if (type.is_array && type.elem) {
		type.elem = materialize_type(type.elem, status);
		return type;
	}
	// `Array<[T1, T2]>` — the parse carries the tuple shape on the heap-array
	// type (see parse_type's `Array<T>` flattening). Materialize the tuple to
	// its generated struct and restore the heap storage the tuple
	// materialization would otherwise demote to a plain stack array.
	if (type.is_array_heap && type.name === "tuple" && type.tuple_types?.length) {
		const materialized = materialize_tuple_type(type, status);
		materialized.is_array_heap = true;
		return materialized;
	}
	if (type.name === "anon_enum" && type.enum_cases?.length) {
		return materialize_anon_enum_type(type, status);
	}
	if (type.is_array && type.type_args?.length) {
		// For an array type the element is (name + type_args) TOGETHER —
		// `Box<Cell>[]` parses to {name: Box, type_args: [Cell]} where the
		// args belong to the ELEMENT generic. When that element is a generic
		// instantiation, materialize its mono, then collapse the element to
		// the mono name so every `"Array_" + elem` container site keys one
		// mono (`Array_Box_Cell`, not `Array_Box`).
		const elem = new Type(type.name);
		elem.type_args = type.type_args;
		const generic = structs_named(status.structs, elem.name).findLast((s) => s.is_generic);
		if (generic && generic.type_params.length === elem.type_args.length) {
			instantiate_generic_type(elem, status);
			const flat = new Type(mono_type_name(elem), type.is_static, type.is_array, type.length);
			flat.storage_kind = type.storage_kind;
			flat.is_ref = type.is_ref;
			flat.is_const_ref = type.is_const_ref;
			flat.is_nullable = type.is_nullable;
			flat.is_array_heap = type.is_array_heap;
			flat.is_view = type.is_view;
			return flat;
		}
	}
	return type;
}

/** A tuple element: materialized, and a generic instantiated to its mono. */
function materialize_generic_arg(t: Type, status: CheckStatus): Type {
	const element = materialize_type(t, status);
	if (!element.is_array && element.type_args?.length && element.name !== "tuple") {
		// A local type argument (`Result<string, FetchError>` inside a
		// function) takes its scope's label before the mono is named.
		resolve_type_arg_names(element, status);
		instantiate_generic_type(element, status);
	}
	return element;
}

/**
 * The signature gather runs before generic enums can instantiate, so a tuple
 * struct it made may hold a bare `Result` field: resolve such fields in place
 * once a later pass materializes the type again (a field's Type is shared
 * with `#init`'s param). Nested tuple fields too.
 */
function resolve_tuple_fields(name: string, status: CheckStatus, seen = new Set<string>()): void {
	if (seen.has(name)) return;
	seen.add(name);
	const struct = structs_named(status.structs, name).find((s) => !s.is_generic);
	for (const field of struct?.fields ?? []) {
		if (field.type.name.startsWith("_Tuple_")) {
			resolve_tuple_fields(field.type.name, status, seen);
		} else if (!field.type.is_array && field.type.type_args?.length) {
			instantiate_generic_type(field.type, status);
		}
	}
}
