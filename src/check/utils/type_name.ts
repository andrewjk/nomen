import Type from "../../nodes/Type.ts";
import { WRAPPED, wrapped_type_arg } from "./wrapped_args.ts";

export default function type_name(type: Type): string {
	const prefix = type_modifier(type);
	// A materialized tuple (see `materialize_tuple_type`) keeps its element
	// types in `tuple_types` but renames itself to `_Tuple_T1_T2_…`. Render
	// those back as the source-level `[T1, T2]` so hovers / errors don't leak
	// the synthesized struct name.
	if (type.tuple_types?.length && (type.name === "tuple" || type.name.startsWith("_Tuple_"))) {
		return `${prefix}[${type.tuple_types.map((t) => type_name(t)).join(", ")}]${
			type.is_nullable ? "?" : ""
		}`;
	}
	// A materialized anonymous enum (see `materialize_anon_enum_type`) keeps
	// its cases in `enum_cases` but renames itself to `_AnonEnum_...`. Render
	// those back as the source-level `[.ok(T), .error]` so errors don't leak
	// the synthesized enum name.
	if (
		type.enum_cases?.length &&
		(type.name === "anon_enum" || type.name.startsWith("_AnonEnum_"))
	) {
		const cases = type.enum_cases
			.map(
				(c) =>
					`.${c.name}${c.types.length ? `(${c.types.map((t) => type_name(t)).join(", ")})` : ""}`,
			)
			.join(", ");
		return `${prefix}[${cases}]${type.is_nullable ? "?" : ""}`;
	}
	const held = type.is_array ? undefined : WRAPPED.get(type.name);
	if (held?.named_type) {
		return prefix + named_type_text(held, type.is_nullable);
	}
	if (type.is_array) {
		// A nested array renders through its element type (`int[][]` →
		// `Array<Array<int>>`), so hovers and errors show the full shape.
		// On an array type `is_nullable` is the ELEMENT's `?` (`Array<int?>`)
		// and `is_nullable_array` the array's own (`Array<int>?`).
		const opt = type.is_nullable_array ? "?" : "";
		if (type.elem) {
			return `Array<${type_name(type.elem)}>${opt}`;
		}
		// A nullable element stored in a wrapper slot renders as written.
		const slot = wrapped_type_arg(type.name);
		if (((slot?.is_nullable || slot?.named_type) && !slot.is_array) || slot?.is_nullable_array) {
			return `Array<${slot.named_type ? named_type_text(slot) : type_name(slot)}>${opt}`;
		}
		const elem = type_name_without_array(type);
		return `Array<${elem}${type.is_nullable ? "?" : ""}>${opt}`;
	}
	const args = type.type_args?.length
		? `<${type.type_args.map((t: Type) => type_name(t)).join(", ")}>`
		: "";
	return `${prefix}${type.name}${args}${type.is_nullable ? "?" : ""}`;
}

/** An element of a named type as it was written: `Month?`. */
function named_type_text(inner: Type, is_nullable = inner.is_nullable): string {
	return `${inner.named_type}${inner.is_nullable || is_nullable ? "?" : ""}`;
}

function type_modifier(type: Type): string {
	if (type.is_view) return "view ";
	if (type.is_ref) return "ref ";
	return "";
}

/**
 * Whether `type` is usable as an `if`/`while`/`switch` condition: a plain
 * `bool`, ignoring ref/view access modifiers (a `ref bool` reads as a bool).
 * Nullable `bool?` is rejected — branch on an explicit null comparison instead.
 */
export function is_bool_condition(type: Type): boolean {
	return type.name === "bool" && !type.is_nullable;
}

function type_name_without_array(type: Type): string {
	const args = type.type_args?.length
		? `<${type.type_args.map((t: Type) => type_name(t)).join(", ")}>`
		: "";
	return `${type_modifier(type)}${type.name}${args}`;
}

/**
 * Whether `type` is the placeholder left behind by an earlier failure: no
 * name (an unknown value), or `?` (a function whose return type didn't
 * resolve). Diagnostics about such a type are cascades of the error that
 * already fired, and would print an empty or `?` type name.
 */
export function is_unresolved_type(type: Type | undefined): boolean {
	return !type || !type.name || type.name === "?";
}

/**
 * Report a non-bool `if`/`while`/`switch` condition — unless the
 * condition's type is unresolved because an earlier error already fired.
 */
export function bool_condition_error(type: Type, errors_so_far: number): string | undefined {
	if (is_bool_condition(type)) return undefined;
	if (is_unresolved_type(type)) {
		return errors_so_far > 0 ? undefined : "an unresolved value";
	}
	return type_name(type);
}
