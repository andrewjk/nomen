import BaseNode from "./BaseNode.ts";

/**
 * The storage form of a `Type`, encoding what was previously three
 * independent booleans (`is_array`, `is_array_heap`, `is_view`) as a single
 * mutually-exclusive discriminant. The legacy booleans are exposed below as
 * getter/setter pairs that all read and write this field, so an inconsistent
 * combination like `is_array && is_array_heap && is_view` is no longer
 * representable — every code path that observes one of them sees a value
 * consistent with the others.
 *
 *   - `stack_array` — a raw `T[]`/`T[N]` stack C array, or an array-literal
 *     VALUE. Was `is_array && !is_array_heap && !is_view`.
 *   - `heap_array` — the generic heap `Array<T>` struct (parse-rewritten from
 *     `Array<T>` to `{name: T, storage_kind: "heap_array"}`). Lowers to a
 *     heap `struct Array_<T>*` (header + inline data). Was
 *     `is_array && is_array_heap && !is_view`.
 *   - `view` — a non-mv, non-escaping borrow view of a container's
 *     contents (e.g. `view string` = a (ptr, len) slice into a string's
 *     buffer, `view T` into a `List<T>`/`Buffer<T>`). Was `is_view` with no
 *     array flag.
 *   - `undefined` — a plain value/reference type.
 *
 * See FOLLOWUP.md "Array storage kind" for the history.
 */
export type StorageKind = "stack_array" | "heap_array" | "view";

export default class Type {
	name: string;
	/** The namespace path a qualified reference was written with (`Neon::Sub`
	 *  in `Neon::Sub::Pair`), used to pick among same-named declarations. */
	qualifier?: string;
	is_static?: boolean;
	/**
	 * Character offset of the type name in the parsed source, when this type
	 * came straight from the parser. Used by editor tooling to point
	 * hover/go-to-definition at generic arguments (`List<CharChange>`) and
	 * tuple elements. Checker-synthesized types (substitutions,
	 * monomorphizations) leave it unset; `clone_type` preserves it.
	 */
	start?: number;
	storage_kind?: StorageKind;
	is_ref?: boolean;
	/**
	 * True for a `ptr T` raw pointer — a bare machine word holding the
	 * address of a `T`. Only constructible inside `unsafe` code (the
	 * parser rejects the `ptr` type form outside the System library, and
	 * the checker rejects pointer casts/operations outside unsafe
	 * contexts). Both backends treat a pointer as an 8-byte scalar word:
	 * C emits `T*`-typed values, aarch64 a plain register.
	 */
	is_pointer?: boolean;
	/**
	 * True when this value is a read-only class reference obtained by
	 * extracting from a const source (e.g. `const_list.at(i)` where the
	 * element type is a class). Field writes through a const_ref are
	 * rejected, as are mutating (`ref self`) method dispatch and forwarding
	 * to a `ref`/`mv` parameter. To regain mutability: don't declare the
	 * source `const`, take a `ref` to the source first, or `.clone()` the
	 * element.
	 *
	 * Originated by the checker (never the parser) at the method-result
	 * chokepoint (`check_function_call.ts`), and propagated onto the
	 * declared type (`check_declaration_node.ts`) so it is infectious —
	 * you can't strip it by explicit annotation. Propagated through
	 * `clone_type` and `substitute_type`. Analogous to `is_view` (a
	 * non-mv borrow), but `is_const_ref` is about *mutability*, not
	 * ownership. See FOLLOWUP.md "Deep-const for collections".
	 */
	is_const_ref?: boolean;

	/**
	 * ERRORS_PLAN: the type was written with the `!` result form
	 * (`out string ! FetchError`) rather than spelled `Result<string,
	 * FetchError>`. Pure sugar — the type IS `Result<T, E>` — but
	 * parse_function reads (and strips) the marker on the `out` slot to
	 * set `FunctionNode.returns_result`, which enables bare-return
	 * lifting. Inert everywhere else.
	 */
	is_result_form?: boolean;

	/**
	 * ERRORS_PLAN composed sets: set on the generated anon-enum Type that
	 * occupies the E slot of a `T ! E1, E2` result. Distinguishes it from an
	 * ANONYMOUS ERROR SET (`T ! [.notfound, ...]`), which is also an anon
	 * enum in the E slot but IS the error enum itself rather than a
	 * composition over named members.
	 */
	is_composed_error_set?: boolean;

	length?: BaseNode;
	is_return_type?: boolean;
	is_nullable?: boolean;
	type_args?: Type[];
	func_params?: import("./ParameterNode.ts").default[];
	func_return_type?: Type;
	/**
	 * For tuple types `[T1, T2, ...]`, the list of element types.
	 * When set, `name` is "tuple".
	 */
	tuple_types?: Type[];

	/**
	 * NESTED-ARRAY element type (`int[][]`, `Array<Array<int>>`). A `Type`
	 * carries a single `storage_kind`, so an array-of-arrays spells its
	 * INNER level here: the outer level keeps its own storage (raw `T[][]`
	 * is a stack array) while the inner level is always HEAP — elements are
	 * `struct Array_<T>*` pointers (the inner buffer is variable-size inline
	 * storage, so it can only be referenced, never embedded). Undefined for
	 * every non-nested array; set together with `is_array` on the OUTER.
	 */
	elem?: Type;

	/**
	 * A `view T` over an ARRAY's elements (`xs.slice(1, 3)`), as opposed to
	 * a string's own char view (`text.slice(0, 5)`). Both spell `view
	 * string` for a string array, so this tells their elements apart: `T`
	 * here, `char` for a string's view.
	 */
	view_of_elements?: boolean;

	/**
	 * A nullable heap ARRAY (`Array<int>?`): the array value itself may be
	 * null. On an array type `is_nullable` means the ELEMENTS are nullable
	 * (`Array<int?>`), so the array's own `?` needs this separate flag. A
	 * heap array is a `struct Array_<T>*`, so null is the null pointer (no
	 * `_has` companion).
	 */
	is_nullable_array?: boolean;

	/**
	 * For anonymous enum types `[.ok(T1, T2), .error]`, the case list.
	 * When set, `name` is "anon_enum". Like tuples, these are materialized
	 * into a generated enum during check (see materialize_anon_enum_type);
	 * the materialized type keeps `enum_cases` for rendering.
	 */
	enum_cases?: { name: string; types: Type[] }[];

	/**
	 * Variable-mode enum (PERF_PLAN item 13): the BASE enum name of a
	 * case-qualified type spelling `Enum.case` (e.g. `Res.ok` →
	 * case_enum "Res", name "Res_ok"). The type is materialized during
	 * check into a single-case mono enum (see resolve_case_enum_type);
	 * afterwards only `name` matters — this field survives for rendering
	 * and re-validation. Undefined on every other type.
	 *
	 * Over a GENERIC enum (`Option<int>.some`) the parse keeps the bare
	 * generic name + `type_args` + `case_name` (name stays "Option" until
	 * the checker materializes the `Option_int` mono, then the case mono
	 * `Option_int__some` and rewrites `name`/`case_enum`).
	 */
	case_enum?: string;

	/**
	 * The CASE name of a case-qualified type, recorded at parse so the
	 * checker can validate it for both spellings: `Res.ok` (derivable from
	 * the flattened name, but carried explicitly) and `Option<int>.some`
	 * (not derivable — the name stays the bare generic until the mono
	 * materializes).
	 */
	case_name?: string;

	/**
	 * The named type this was written as (`Month`), when the checker replaced
	 * it with its base type (check/utils/named_types.ts). Only for showing.
	 */
	named_type?: string;

	/**
	 * True when this type is an array (stack or heap). Reads from
	 * `storage_kind`. Setting `is_array = true` promotes a plain type to a
	 * `stack_array` (or leaves a `heap_array` as heap). Setting it to a
	 * falsy value demotes any array form back to a plain type.
	 */
	get is_array(): boolean | undefined {
		return this.storage_kind === "stack_array" || this.storage_kind === "heap_array"
			? true
			: undefined;
	}
	set is_array(v: boolean | undefined) {
		if (v) {
			if (this.storage_kind !== "heap_array") this.storage_kind = "stack_array";
		} else {
			if (this.storage_kind === "stack_array" || this.storage_kind === "heap_array") {
				this.storage_kind = undefined;
			}
		}
	}

	/**
	 * True when `is_array` denotes the generic heap `Array<T>` struct, as
	 * opposed to a raw `T[]`/`T[N]` stack array or an array-literal VALUE.
	 * Reads from `storage_kind`. Setting `is_array_heap = true` makes the
	 * type a `heap_array`; setting it falsy while an array demotes it to a
	 * `stack_array`.
	 */
	get is_array_heap(): boolean | undefined {
		return this.storage_kind === "heap_array" ? true : undefined;
	}
	set is_array_heap(v: boolean | undefined) {
		if (v) {
			this.storage_kind = "heap_array";
		} else {
			if (this.storage_kind === "heap_array") this.storage_kind = "stack_array";
		}
	}

	/**
	 * A non-mv, non-escaping borrow view of a container's contents
	 * (e.g. `view string` = a (ptr, len) slice into a string's buffer).
	 * Views are not auto-freed (they own no heap) and may not escape the
	 * scope of their source — enforced by the existing borrow machinery.
	 * Reads from `storage_kind`. Setting `is_view = true` makes the type a
	 * `view` (clearing any array form, since views own nothing); setting it
	 * falsy clears the view kind.
	 */
	get is_view(): boolean | undefined {
		return this.storage_kind === "view" ? true : undefined;
	}
	set is_view(v: boolean | undefined) {
		if (v) {
			this.storage_kind = "view";
		} else {
			if (this.storage_kind === "view") this.storage_kind = undefined;
		}
	}

	constructor(name: string, is_static?: boolean, is_array?: boolean, length?: BaseNode) {
		this.name = name;
		this.is_static = is_static;
		this.is_array = is_array;
		this.length = length;
	}
}
