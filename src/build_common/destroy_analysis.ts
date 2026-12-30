import { is_box_type } from "../check/utils/box.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type Type from "../nodes/Type.ts";
import { has_copy_protocol } from "./copy_protocol.ts";
import { is_array_element_read_value } from "./element_copy.ts";
import type { StructTable } from "./mono_name.ts";
import { is_load_deep_copy_container, resolve_struct_type } from "./mono_name.ts";
import { call_returns_borrow } from "./string_return_analysis.ts";
import { structs_named } from "./structs_named.ts";

/**
 * Optional enums/traits views callers may provide alongside the struct table
 * (both backends' BuildStatus carry them). Used to detect enum-with-data
 * fields whose payloads a struct owns.
 */
interface EnumFieldView {
	name: string;
	has_associated_data?: boolean;
	cases: { params: { type: Type }[] }[];
}

interface EnumAwareTable extends StructTable {
	enums?: EnumFieldView[];
	traits?: {
		name: string;
		fields?: { type: Type }[];
	}[];
}

/**
 * Whether any field of the struct is an enum-with-data value mv heap
 * payloads (a string payload — always heap, case construction strdups it —
 * or a class/trait reference payload — construction transfers ownership).
 * Such a field must be reclaimed when the struct dies.
 */
function struct_has_owning_enum_field(struct: StructNode, table: EnumAwareTable): boolean {
	for (const field of struct.fields) {
		if (field.type.is_ref) continue;
		const en = table.enums?.find((e) => e.name === field.type.name);
		if (!en?.has_associated_data) continue;
		for (const c of en.cases) {
			for (const p of c.params) {
				if (p.type.name === "string" && !p.type.is_array) return true;
				if (table.traits?.some((t) => t.name === p.type.name)) return true;
				const ps = structs_named(table.structs, p.type.name).at(0);
				if (ps?.is_class) return true;
				// A mv-STRUCT payload owns its heap state (the checker's case
				// construction takes ownership — enforce_case_payload_ownership
				// treats it like a reference payload), and the enum teardown
				// destroys it. Such a field must be reclaimed when the struct
				// dies.
				if (enum_payload_destroy_struct(p, table)) return true;
			}
		}
	}
	return false;
}

/**
 * The payload's OWNING value struct when an enum case payload of this type
 * carries heap state the enum teardown must destroy: a non-array, non-view,
 * non-nullable, non-trait VALUE struct declared `mv` whose fields need
 * destroy (`struct_needs_destroy` — the same predicate that gates a struct
 * local's scope-exit walk). Case construction transfers ownership of such a
 * payload (enforce_case_payload_ownership), so the blob is the sole owner and
 * the destroy is sound. Class/trait payloads are reference payloads (their
 * own arm); non-mv value structs own nothing (their fields may be rodata
 * borrows) and stay out.
 */
export function enum_payload_destroy_struct(
	p: { type: Type },
	table: StructTable & { traits?: { name: string }[] },
): StructNode | undefined {
	const type = p.type;
	if (!type.name || type.is_array || type.is_ref || type.is_view || type.is_nullable) {
		return undefined;
	}
	if (table.traits?.some((t) => t.name === type.name)) return undefined;
	const struct = resolve_struct_type(type, table);
	if (!struct || struct.is_class || struct.is_owning !== true) return undefined;
	return struct_needs_destroy(struct, table) ? struct : undefined;
}

/**
 * The payload's struct when an enum case payload can be DEEP-COPIED by the
 * enum copy helper: the destroy struct (enum_payload_destroy_struct) plus a
 * `copy` method (the auto-derived deep copy, or a user one). Where this is
 * undefined but the destroy struct is not, a byte copy of the blob would
 * share the payload's owned state with both deaths destroying it — such an
 * enum is NOT deep-copyable (enum_copy_is_deep reports false, the same
 * posture as reference payloads).
 */
export function enum_payload_deep_copy_struct(
	p: { type: Type },
	table: StructTable & { traits?: { name: string }[] },
): StructNode | undefined {
	const struct = enum_payload_destroy_struct(p, table);
	if (!struct) return undefined;
	return has_copy_protocol(struct) ? struct : undefined;
}

/**
 * Whether a struct declares its own `#destroy` (user side effects /
 * resource release).
 */
export function has_destroy(struct: StructNode): boolean {
	return !!struct.functions.find((f) => f.name === "#destroy");
}

/**
 * STRUCT_PLAN_3 B1 backend cutover — whether the struct has DIRECT owned
 * `string` fields (a `ref` alias, a `view` borrow, and a `string[N]` array
 * whose element-wise ctor copy borrows the caller's row are excluded, the
 * same convention `struct_needs_auto_destroy` and `has_string_fields` use).
 */
function struct_has_direct_string_fields(struct: StructNode): boolean {
	return struct.fields.some(
		(f) => !f.type.is_ref && !f.type.is_view && !f.type.is_array && f.type.name === "string",
	);
}

/**
 * STRUCT_PLAN_3 B1 cutover — whether this struct's plain `string` fields
 * participate in the uniform-heap destroy contract. Compiler-generated
 * tuple / anonymous structs are excluded: their element lifecycle stays
 * record/binding-based (destructured bindings and tuple-var records take
 * the string fields over; the temp is a carrier), so the blanket destroy
 * would free bytes the bindings own (or rodata literals).
 */
function owns_strings_via_destroy(struct: StructNode): boolean {
	return (
		struct.is_owning === true &&
		!struct.name.startsWith("_Tuple_") &&
		!struct.name.startsWith("_Anon_")
	);
}

/**
 * Whether any field (recursively) requires destroy handling — a class
 * field (heap instance to reclaim), a nested struct with its own
 * `#destroy` (or nested fields that do), or — B1 cutover — a nested
 * DECLARED-mv struct with direct string fields (its strings are
 * uniformly heap: the ctor strdup'd them, so the enclosing scope exit
 * must reclaim them through the nested field). Plain `string` fields of
 * a NON-mv struct are still excluded: such a local's strings may be
 * raw rodata arg pointers, not heap (the transition-era posture
 * `struct_needs_auto_destroy` extends). Tuple / anon struct fields stay
 * out (their element lifecycle is the bindings'/records').
 */
export function has_struct_fields_with_destroy(struct: StructNode, table: StructTable): boolean {
	for (const field of struct.fields) {
		if (field.type.is_ref) continue;
		// A heap-array field is the owner's own buffer (counted by
		// struct_has_owned_heap_array_field), not an embedded struct — and
		// recursing into its ELEMENT would loop on `Array<Self>`.
		if (field.type.storage_kind === "heap_array") continue;
		const field_struct = resolve_struct_type(field.type, table);
		if (!field_struct) continue;
		if (field_struct.is_class) return true;
		// Full predicate on the FIELD struct: a nested struct needs the outer
		// destroy walk when IT needs destroying for any reason — an explicit
		// `#destroy`, mv string fields, and (post-trait-layout) trait-declared
		// fields on a class/mv conformer. The old inline predicates missed a
		// nested conformer whose only owned state is trait-declared, so the
		// enclosing scope exit never reclaimed it.
		if (struct_needs_destroy(field_struct, table)) return true;
	}
	return false;
}

/**
 * Whether the struct has a trait-typed field (B5): the field holds an owned
 * boxed handle, reclaimed through the trait's `<Trait>_destroy` shim and
 * then freed.
 */
export function struct_has_trait_field(struct: StructNode, table: EnumAwareTable): boolean {
	return struct.fields.some((f) => is_trait_field_type(f.type, table));
}

/** Whether a field of this type is an owned trait handle (B5). */
export function is_trait_field_type(type: Type, table: EnumAwareTable): boolean {
	return (
		!!type.name &&
		!type.is_ref &&
		!type.is_view &&
		!type.is_array &&
		!!table.traits?.some((t) => t.name === type.name)
	);
}

/**
 * Whether any TRAIT-DECLARED field of the struct requires destroy handling.
 * A class/mv conformer's trait string defaults are strdup'd at construction
 * (uniform-heap), so a conformer whose OWN field list is empty (all its
 * state is trait-declared) still needs the scope-exit reclamation — the
 * destroy walkers include trait-declared fields for owning/class structs
 * (layout_fields). Non-mv conformers are excluded: their trait string
 * defaults are borrowed rodata and their destroy must stay out.
 */
function struct_has_trait_declared_destroy_fields(
	struct: StructNode,
	table: EnumAwareTable,
): boolean {
	if (!(struct.is_class === true || struct.is_owning === true)) return false;
	for (const trait_name of struct.traits ?? []) {
		const trait = table.traits?.find((t) => t.name === trait_name);
		if (!trait?.fields) continue;
		for (const field of trait.fields) {
			if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
			if (field.type.name === "string") return true;
			if (is_trait_field_type(field.type, table)) return true;
			const field_struct = resolve_struct_type(field.type, table);
			if (field_struct) {
				if (field_struct.is_class) return true;
				if (struct_needs_destroy(field_struct, table)) return true;
			}
			if (table.enums?.some((e) => e.name === field.type.name && e.has_associated_data))
				return true;
			if (field.type.name === "func") return true;
		}
	}
	return false;
}

/**
 * Whether a struct (or any embedded struct field, recursively) needs a
 * destroy call at scope exit — it has a `#destroy`, a class-typed field,
 * or a nested struct field that itself needs destroying. B1 cutover: a
 * DECLARED-mv struct with direct string fields also needs one — its
 * string fields are uniformly heap-owned (ctor strdup, stores strdup), so
 * the scope-exit destroy frees them (the destroy walkers pass
 * free_strings/emit the frees for mv structs). Non-mv structs'
 * string fields are still NOT counted (they may hold rodata borrows).
 * A class/mv struct with trait-declared destroy-worthy fields counts too
 * (see struct_has_trait_declared_destroy_fields).
 */
export function struct_needs_destroy(struct: StructNode, table: StructTable): boolean {
	return (
		has_destroy(struct) ||
		struct_has_trait_field(struct, table) ||
		has_struct_fields_with_destroy(struct, table) ||
		struct_has_owning_enum_field(struct, table) ||
		struct_has_owned_func_field(struct) ||
		struct_has_owned_heap_array_field(struct) ||
		struct_has_owned_fixed_string_array_field(struct) ||
		(owns_strings_via_destroy(struct) && struct_has_direct_string_fields(struct)) ||
		struct_has_trait_declared_destroy_fields(struct, table)
	);
}

/**
 * Whether a container-element load may replace this field's shallow bytes
 * with `<Mono>_copy(&field)` (the deep-copy half of mv load_T): any
 * monomorphized, non-class struct that owns resources (needs destroy at
 * scope exit) AND has a `copy` method. The containers (`List`/`Buffer`/
 * `Map`/`Set`) always qualify (their library `copy` yields an independent
 * slab), and nested mv user structs qualify once every field passed the
 * auto-derive copy gate (their synthesized `copy` deep-copies member
 * containers/strings). A flat value struct byte-copies soundly
 * (needs_destroy false) and stays untouched; an owning struct WITHOUT a
 * copy (Box/class/nullable/func fields) stays shallow — the recorded gap
 * in FOLLOWUP.md. The borrow-carrier reclaim walkers use the SAME
 * predicate to free exactly the deep-copied fields — keep all call sites
 * on this one definition.
 */
export function field_load_deep_copy(struct: StructNode, table: StructTable): boolean {
	return (
		!struct.is_class &&
		!struct.is_generic &&
		struct_needs_destroy(struct, table) &&
		has_copy_protocol(struct)
	);
}

/**
 * Whether a class or OWNING struct has a `func`-typed field. Such a field may
 * hold a capturing-closure descriptor (`owned = 1`, a heap env + descriptor),
 * which the scope-exit / generated destroy must reclaim. A non-mv value
 * struct shares its descriptor (copies are non-mv) and frees nothing, so
 * it is excluded (CLOSURE.md Phase 2c).
 */
function struct_has_owned_heap_array_field(struct: StructNode): boolean {
	if (!(struct.is_class === true || struct.is_owning === true)) return false;
	return struct.fields.some((f) => !f.type.is_ref && f.type.storage_kind === "heap_array");
}

/**
 * The length of a fixed `string[N]` field that its class or OWNING struct
 * owns element by element (0 when it doesn't own one). Construction copies
 * every element in, `set` frees the displaced one, and destroy frees them
 * all — the same contract a dynamic `Array<string>` field has.
 *
 * System's `Init` is the exception: the runtime fills `Init.args` with the
 * process's `argv` pointers, which live as long as the process and are
 * never freed.
 */
export function owned_fixed_string_array_length(
	struct: { name?: string; is_class?: boolean; is_owning?: boolean },
	type: Type,
): number {
	if (!(struct.is_class === true || struct.is_owning === true)) return 0;
	if (struct.name === "Init") return 0;
	if (type.is_ref || type.is_view || type.is_nullable || type.elem) return 0;
	if (type.name !== "string" || type.storage_kind !== "stack_array" || !type.length) return 0;
	const length = parseInt((type.length as unknown as { value?: string }).value ?? "", 10);
	return length > 0 ? length : 0;
}

function struct_has_owned_fixed_string_array_field(struct: StructNode): boolean {
	return struct.fields.some((f) => owned_fixed_string_array_length(struct, f.type) > 0);
}

function struct_has_owned_func_field(struct: StructNode): boolean {
	if (!(struct.is_class === true || struct.is_owning === true)) return false;
	return struct.fields.some((f) => !f.type.is_ref && f.type.name === "func" && !f.type.is_array);
}

/**
 * Whether a container-element bitwise load (`.at(i)` / `.first()` / `load_T`
 * — the borrow accessor family) aliases destroy-worthy state that neither
 * the mv `load_T` deep-copy nor the binding's string strdup repair
 * privatizes. Such a binding must be classified as a PURE BORROW — no
 * scope-exit destroy and no strdup repair: the slot keeps sole ownership of
 * everything the load aliased (the recorded `List<Own>.at()`
 * double-release: a `#destroy` over a non-string field — an AppKit handle —
 * ran on the borrowed copy AND on the slot, and a nested `#destroy` struct
 * without a copy method did the same one level down).
 *
 * Privatized by the load + binding repair, and therefore fine to keep
 * destroy-tracked: direct `string` fields (strdup'd at the binding),
 * non-nullable `Box<T>` fields (cloned by load_T), nested structs whose
 * `copy` deep-copies (field_load_deep_copy), and enum fields whose payloads
 * are all deep-copyable (strdup'd in place). NOT privatizable, and
 * therefore aliasing: a user `#destroy` body (release semantics — a bitwise
 * copy cannot clone the resource), a nested destroy-worthy struct without a
 * copy method, a nullable Box/class field (the load's clone arm skips
 * nullable fields), an enum field whose payloads reference classes/traits,
 * an owned func field (the shared closure descriptor), and trait-declared
 * destroy fields (outside the strdup repair's field walk).
 *
 * The accessor-name set is kept in sync with
 * `is_container_borrow_accessor_name` (string_return_analysis.ts), which
 * cannot be imported here (it pulls the build_c utils graph into a module
 * the backends' gather passes import directly).
 */
export function element_load_aliases_destroy_state(
	struct: StructNode,
	table: StructTable,
): boolean {
	// A user `#destroy` body has release semantics — a bitwise copy cannot
	// clone the resource. A mv-CONTAINER mono with a user `#destroy` (today
	// only `StableList`: its tails + field teardown) is the exception — its
	// destroy releases exactly its own fields, and the load deep-copied
	// every destroy-worthy one of them (the field walk below, through
	// field_load_deep_copy, which admits the container monos) — so the
	// binding owns independent state and stays destroy-tracked. Without
	// this exemption the deep-copied copy leaked: the binding was classed a
	// pure borrow and its scope-exit destroy suppressed.
	if (has_destroy(struct) && !is_load_deep_copy_container(struct.name, table)) return true;
	if (struct_has_owned_func_field(struct)) return true;
	if (struct_has_trait_declared_destroy_fields(struct, table as EnumAwareTable)) return true;
	for (const field of struct.fields) {
		// An owned heap `Array<T>` field: the load byte-copies the buffer
		// POINTER (only struct fields with a `copy` are deep-copied), so the
		// binding shares the slot's buffer and both deaths would free it.
		if (
			field.type.storage_kind === "heap_array" &&
			!field.type.is_ref &&
			!field.type.is_view &&
			(struct.is_owning || struct.is_class)
		) {
			return true;
		}
		if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
		const field_enum = (table as EnumAwareTable).enums?.find(
			(e) => e.name === field.type.name && e.has_associated_data,
		);
		if (field_enum) {
			// String payloads are strdup'd in place by the load; class/trait
			// payloads are shared pointers ownership cannot split; a mv-struct
			// payload is privatized only when its `copy` deep-copies (the
			// enum copy arm) — an owning payload WITHOUT a copy story shares
			// heap state both deaths would destroy.
			for (const c of field_enum.cases) {
				for (const p of c.params) {
					if ((table as EnumAwareTable).traits?.some((t) => t.name === p.type.name)) return true;
					const ps = structs_named(table.structs, p.type.name).at(0);
					if (ps?.is_class) return true;
					if (enum_payload_destroy_struct(p, table) && !enum_payload_deep_copy_struct(p, table))
						return true;
				}
			}
			continue;
		}
		const field_struct = resolve_struct_type(field.type, table);
		if (!field_struct) continue;
		if (field_struct.is_class) {
			// A non-nullable Box field is cloned by the load (privatized);
			// a nullable Box — or any other class-shaped field — is not:
			// the load's clone arm skips nullable fields.
			if (is_box_type(field_struct.name, table.structs) && !field.type.is_nullable) continue;
			return true;
		}
		if (struct_needs_destroy(field_struct, table) && !field_load_deep_copy(field_struct, table))
			return true;
	}
	return false;
}

/**
 * Whether a DECLARATION is the `List<Own>.at()` pure borrow: bound (non-`mv`,
 * non-`ref`) to a call declared `ref out T` whose value-struct element
 * aliases destroy-worthy state. Both backends gate
 * the binding's scope-exit destroy and the string strdup repair on this — see
 * element_load_aliases_destroy_state.
 */
export function is_pure_borrow_element_load(
	decl: { name?: string; type?: Type; value?: unknown },
	table: StructTable,
): boolean {
	const value = decl.value as AccessNode | undefined;
	if (!value || value.node_type !== "access") return false;
	const access = value.access;
	if (!access || access.node_type !== "access_func") return false;
	if (!call_returns_borrow(access as AccessFunctionCallNode)) return false;
	const decl_type = decl.type;
	if (!decl_type) return false;
	const struct_type = resolve_struct_type(decl_type, table);
	if (!struct_type || struct_type.is_class || struct_type.is_generic) return false;
	// An array read is a bitwise image of the slot (a list's copies): the temp
	// that hands one to a call (`f(xs.at(i))`) owns none of it.
	if (decl.name?.startsWith("_param_") && is_array_element_read_value(value)) return true;
	return element_load_aliases_destroy_state(struct_type, table);
}

/**
 * Whether a struct needs an auto-generated `<Struct>_destroy` function.
 * Broader than `struct_needs_destroy`: also returns true for structs with
 * `string` fields, because a Buffer<T> for such a struct deep-copies the
 * strings into slots (strdup on store) and the per-element destroy must
 * free them. The generated destroy frees each string field; it is called
 * from Buffer's specialized #destroy / replace_T, NOT from struct local
 * scope exit (`struct_needs_destroy` governs that path and excludes
 * strings).
 */
export function struct_needs_auto_destroy(struct: StructNode, table: StructTable): boolean {
	if (struct_needs_destroy(struct, table)) return true;
	if (struct_has_owning_enum_field(struct, table)) return true;
	if (struct_has_owned_func_field(struct)) return true;
	for (const field of struct.fields) {
		if (field.type.is_ref) continue;
		// A `view T` field is a non-mv borrow — nothing to free, so it
		// never triggers an auto-generated destroy.
		if (field.type.is_view) continue;
		if (field.type.name === "string" && !field.type.is_array) return true;
		const field_struct = resolve_struct_type(field.type, table);
		if (field_struct && !field_struct.is_class && struct_needs_auto_destroy(field_struct, table))
			return true;
	}
	return false;
}
