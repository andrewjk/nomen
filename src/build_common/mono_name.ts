import { sanitize_type_name } from "../check/utils/tuple_struct.ts";
import type StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import { structs_named } from "./structs_named.ts";

/**
 * Whether a generic type argument is a nullable or an array, which a generic
 * cannot take by name: a `T` substituted by name alone drops the `?` / `[]`,
 * and a nullable scalar or struct is not even one value (it travels with a
 * `_has` flag). Such an argument instantiates the generic on a one-element
 * struct wrapping it (`int?` → `_Wrap_int_opt { var int? value }`), which
 * every body — Nomen or raw — handles as an ordinary struct; the checker
 * wraps and unwraps at the user-facing boundary (`generic_arg_wrap.ts`).
 * `Array<T>` keeps its own element handling (nested rows, nullable
 * elements), so its arguments are never wrapped.
 */
export function type_arg_needs_wrapper(generic_name: string, arg: Type): boolean {
	if (generic_name === "Array") return false;
	if (arg.name === "tuple" || arg.name === "null" || !arg.name) return false;
	return !!(arg.is_nullable || arg.is_array || arg.is_nullable_array);
}

/** The wrapper struct's name for a type argument that needs one. */
export function type_arg_wrapper_name(arg: Type): string {
	return "_Wrap_" + sanitize_type_name(arg);
}

/**
 * Minimal structural view of a build status: everything the shared build
 * helpers need is the table of (generic + monomorphized) structs. Both
 * backends' BuildStatus satisfy this shape, so the shared layer never
 * imports a backend-specific status type.
 */
export interface StructTable {
	structs: StructNode[];
}

/**
 * Whether `name` is a library mv container (or a mono of one) whose template
 * declares `Copyable` — List, StableList, Buffer, HandleBuffer, Map, Set —
 * so its `<Mono>_copy` is safe to call from the mv-`Buffer.load_T`
 * specialization. These own heap slabs their `#destroy` frees
 * unconditionally, and `copy` yields an independent slab, so a returned
 * element's field must be deep-copied or the caller's unconditional
 * container-field teardown double-frees the slot's slab. Read from the
 * template's conformance, not its name: a mono drops `Copyable` when one of
 * its arguments can't be copied, but it is still a container.
 *
 * `Map`/`Set` compose their `copy` from member `Buffer.copy` calls (and a
 * zero-pair `Map()`/`Set()` ctor); `StableList`'s library `copy` walks
 * `at`/`push` per element, so nested container elements recurse through
 * their own mono `copy` — the deep copy is as deep as the element chain.
 */
export function is_load_deep_copy_container(name: string, table: StructTable): boolean {
	const struct = structs_named(table.structs, name).at(0);
	if (!struct) return false;
	const template = struct.is_generic
		? struct
		: struct.generic_name
			? structs_named(table.structs, struct.generic_name).find((s) => s.is_generic)
			: undefined;
	return !!template?.is_library && template.traits.includes("Copyable");
}

/**
 * Flatten a possibly-generic type to its monomorphized name
 * (`List` + `<int>` → `List_int`); a type without type args is returned
 * unchanged. Accepts a full `Type`, or a `(type_name, type_args?)` pair for
 * sites that already rewrote the name (e.g. heap `Array<T>`'s parse-time
 * `{name: T, is_array_heap}` rewrite). This is the ONE definition of the
 * flattening — the backends previously inlined it at a dozen sites.
 */
export function mono_type_name(type: Type): string;
export function mono_type_name(type_name: string, type_args?: Type[]): string;
export function mono_type_name(type_or_name: Type | string, type_args?: Type[]): string {
	const name = typeof type_or_name === "string" ? type_or_name : type_or_name.name;
	const args = typeof type_or_name === "string" ? type_args : type_or_name.type_args;
	// Recurse into the args so a NESTED instantiation
	// (`Wrapper<List<int>>`) flattens all the way down (`Wrapper_List_int`)
	// — a name-only `t.name` join would drop the inner args (`Wrapper_List`).
	return args?.length
		? `${name}_${args
				.map((t) =>
					type_arg_needs_wrapper(name, t) ? type_arg_wrapper_name(t) : mono_type_name(t),
				)
				.join("_")}`
		: name;
}

/**
 * Resolve a possibly-generic type to its registered monomorphized
 * StructNode. Strict by design: a field/param type carrying type args must
 * resolve to the mono struct (materialized at check time by
 * `instantiate_generic_type`); generics and simple types never match — the
 * bare generic has no emitted body, so treating it as a field struct would
 * emit calls to undefined symbols (`struct List` incomplete-type errors).
 */
export function resolve_struct_type(type: Type, table: StructTable): StructNode | undefined {
	const named = structs_named(table.structs, mono_type_name(type));
	return named.find((s) => !s.is_simple_type && !s.is_generic);
}

/**
 * The monomorphized name of a generic type applied to concrete args, when a
 * non-generic mono struct is registered for it — otherwise the plain type
 * name. Used where a signature/field must name the mono struct ONLY if it
 * exists (the bare generic would be an incomplete type / undefined symbol).
 */
export function mono_struct_name(type: Type, table: StructTable): string {
	if (!type.type_args?.length) return type.name;
	const mono_name = mono_type_name(type);
	return structs_named(table.structs, mono_name).find((s) => !s.is_generic) ? mono_name : type.name;
}

/**
 * Rewrite a generic-annotated type (`Wrapper<List<int>>`) to a copy whose
 * name is the registered mono struct (`Wrapper_List_int`, args cleared),
 * so layout/size/dispatch resolution keyed by `type.name` sees the
 * concrete struct instead of the bare generic (whose type-param fields
 * have no concrete size). Returns the type unchanged when there is no
 * registered mono for it.
 */
export function resolve_mono_type(type: Type, table: StructTable): Type {
	if (!type.type_args?.length) return type;
	const mono = mono_struct_name(type, table);
	if (mono === type.name) return type;
	const resolved = new Type(mono, type.is_static, type.is_array, type.length);
	resolved.storage_kind = type.storage_kind;
	resolved.is_ref = type.is_ref;
	resolved.is_const_ref = type.is_const_ref;
	resolved.is_nullable = type.is_nullable;
	return resolved;
}
