import {
	enum_payload_destroy_struct,
	has_destroy,
	is_pure_borrow_element_load,
	is_trait_field_type,
	owned_fixed_string_array_length,
	struct_needs_auto_destroy,
	struct_needs_destroy,
} from "../build_common/destroy_analysis.ts";
import { is_enum_element_read, returns_owned_array } from "../build_common/element_copy.ts";
import { owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import { mono_type_name, resolve_struct_type } from "../build_common/mono_name.ts";
import { is_generic_unwrap_chain } from "../build_common/null_chain.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import { partially_moved_fields } from "../build_common/partial_moves.ts";
import {
	is_borrow_accessor_carrier,
	is_string_borrow,
} from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { trait_slot } from "../build_common/trait_slots.ts";
import { tuple_join_string_fields } from "../build_common/tuple_join_copies.ts";
import AccessNode from "../nodes/AccessNode.ts";
import { clone_type } from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import type EnumNode from "../nodes/EnumNode.ts";
import type ParameterNode from "../nodes/ParameterNode.ts";
import StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import type BuildStatus from "./BuildStatus.ts";
import array_elem_c_type from "./utils/array_elem_c_type.ts";
import c_function_name from "./utils/c_function_name.ts";
import { begin_code_scratch, end_code_scratch } from "./utils/code_scratch.ts";
import { emit_load_owned_copies_destroy } from "./utils/owning_buffer_specialize.ts";
import { free_function } from "./utils/string_global.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { is_view_value } from "./utils/view_value.ts";

/**
 * Whether an enum case payload of this type is a class/trait REFERENCE (an
 * owned instance pointer in the tagged union — see build_enum_node's
 * payload_c_decl). Such a payload is reclaimed with `<T>_destroy` + free.
 */
function payload_is_reference(type: ParameterNode["type"], status: BuildStatus): boolean {
	if (!type.name || type.is_array) return false;
	const struct = structs_named(status.structs, type.name).at(0);
	if (struct?.is_class) return true;
	return !!status.traits.find((t) => t.name === type.name);
}

/**
 * Emit the tag-guarded reclamation for one owned payload of an enum value:
 * a string payload frees its strdup'd ptr; a class/trait payload destroys
 * and frees the instance; a mv-struct payload runs the struct's destroy walk
 * (the user `#destroy`, the uniformly-heap string fields, and the nested
 * owned fields — case construction transferred their ownership to the blob).
 */
export function emit_enum_payload_reclaim(
	cname: string,
	enum_node: EnumNode,
	c: EnumNode["cases"][number],
	p: ParameterNode,
	status: BuildStatus,
) {
	const guard = `if (${cname}.tag == ${enum_node.name}_${c.name})`;
	if (payload_is_reference(p.type, status)) {
		status.code += `${guard} { ${p.type.name}_destroy(${cname}._data._${c.name}.${p.name}); free(${cname}._data._${c.name}.${p.name}); }\n`;
	} else if (p.type.name === "string") {
		status.code += `${guard} { free(${cname}._data._${c.name}.${p.name}.ptr); }\n`;
	} else if (tuple_join_string_fields(p.type, status)) {
		// A tuple holding strings owns them.
		const frees = tuple_join_string_fields(p.type, status)!
			.map((f) => `free(${cname}._data._${c.name}.${p.name}.${f}.ptr);`)
			.join(" ");
		status.code += `${guard} { ${frees} }\n`;
	} else {
		const p_struct = enum_payload_destroy_struct(p, status);
		if (p_struct) {
			status.code += `${guard} {\n`;
			emit_struct_destroys(status, p_struct, `${cname}._data._${c.name}.${p.name}`);
			status.code += `}\n`;
			return;
		}
		// A nested ENUM-with-data payload: walk it through its own
		// free_payloads helper (the blob lives inline in the union).
		const p_enum = p.type.name
			? p.type.is_array
				? undefined
				: status.enums.find((e) => e.name === p.type.name && e.has_associated_data)
			: undefined;
		if (!p_enum) return;
		status.code += `${guard} { ${p_enum.name}_free_payloads(&${cname}._data._${c.name}.${p.name}); }\n`;
	}
}

/**
 * The field list a mv-struct destroy must walk: the struct's own fields
 * plus trait-declared defaults it inherits (their string defaults are
 * uniformly heap — the ctor strdup'd them). Mirrors build_c/build_struct_node's
 * class_destroy_fields for the mv tier.
 */
function struct_destroy_fields(struct: StructNode, status: BuildStatus): DeclarationNode[] {
	if (!struct.traits.length) return struct.fields;
	const extra: DeclarationNode[] = [];
	for (const trait_name of struct.traits) {
		const trait = status.traits.find((t) => t.name === trait_name);
		if (!trait) continue;
		for (const f of trait.fields) {
			if (!struct.fields.find((nf) => nf.name === f.name)) extra.push(f);
		}
	}
	return extra.length ? [...struct.fields, ...extra] : struct.fields;
}

/**
 * STRUCT_PLAN_3 B1 cutover: resolve the DECLARED-mv struct with direct
 * string fields behind a scoped declaration, if any. Plain locals resolve
 * through their (mono) type name; a trait-typed local with concrete storage
 * resolves through the initializer's concrete struct — the same resolution
 * the destroy arms below use. Used by the heap-string record loop: mv
 * structs never consume records (their string fields are freed
 * unconditionally by the destroy walk), so records for them must be dropped
 * silently.
 */
function owning_string_struct_of_decl(
	status: BuildStatus,
	dec: DeclarationNode,
): StructNode | undefined {
	const type_name = mono_type_name(dec.type);
	let struct =
		structs_named(status.structs, type_name).find(
			(s) => !s.is_simple_type && !s.is_generic && !s.is_class,
		) ?? undefined;
	if (!struct && status.traits.find((t) => t.name === dec.type.name) && dec.value) {
		const val_type = type_from_value_node(dec.value);
		if (val_type?.name) {
			struct = structs_named(status.structs, val_type.name).find(
				(s) => !s.is_simple_type && !s.is_generic && !s.is_class,
			);
		}
	}
	if (struct && owns_strings_uniformly(struct)) return struct;
	return undefined;
}

/**
 * Drop the `name.field` heap-string records belonging to `decls` WITHOUT
 * emitting any free code. Used when the emitted reclaim would be unreachable
 * (a function body that cannot fall through — see build_function_node): the
 * return-site reclaim already emitted the frees, so the records must be
 * cleared for the next function build but must not produce a second block.
 */
export function discard_string_field_records(status: BuildStatus, decls: DeclarationNode[]) {
	if (!status.heap_string_fields?.size) return;
	for (const dec of decls) {
		const prefix = `${dec.name}.`;
		for (const key of Array.from(status.heap_string_fields)) {
			if (key.startsWith(prefix)) status.heap_string_fields.delete(key);
		}
	}
}

/**
 * Whether a declaration's value aliases storage something else owns (a field
 * read, an element a container lends), so the declaration frees nothing.
 */
export function is_unowned_alias(dec: DeclarationNode, status: BuildStatus): boolean {
	return (
		(dec.value?.node_type === "access" &&
			(dec.value as AccessNode).access.node_type === "access_field" &&
			!dec.value.is_moved &&
			// A hoisted field-override temp with `force_owned_string` strdups
			// the field's bytes into an OWNED copy (the source field may be
			// displaced/freed by the base copy before the override runs) — it
			// is not a view and must be freed.
			dec.force_owned_string !== true) ||
		// `<_unwrap_N>?.value` aliases the temp like the plain field read.
		(is_generic_unwrap_chain(dec.value) && dec.type.name !== "string") ||
		// STRUCT_PLAN_3 B1 cutover: the checker-hoisted `_recv_N` carrier of
		// a container borrow accessor keeps the slot's alias — no strdup, no
		// destroy (the aliased strings belong to the slot's owner; a `return
		// _recv.field` view would point at bytes this cleanup frees).
		is_borrow_accessor_carrier(dec) ||
		// The `List<Own>.at()` pure borrow (FOLLOWUP.md): a container
		// borrow-accessor binding whose element aliases destroy-worthy
		// state — the load cannot privatize it, so the binding owns
		// nothing and the slot keeps sole ownership (destroying the
		// borrowed copy double-released the slot's resource).
		is_pure_borrow_element_load(dec, status)
	);
}

export default function build_auto_free(status: BuildStatus) {
	free_scoped_declarations(status, status.scoped_declarations);

	// Deferred reclamation: class instances displaced by variable reassignment
	// (`h = Holder(...)`) are kept alive until scope exit so borrows of the old
	// value's fields remain valid. Destroy + free them now (after the scoped
	// declarations of this scope have been processed). Mirrors aarch64's
	// anchor-slot deferred reclamation.
	if (status.deferred_frees?.length) {
		status.code += "\n// Deferred frees\n";
		for (const d of status.deferred_frees) {
			if (d.is_nullable) {
				status.code += `if (${d.temp}) { ${d.struct_name}_destroy(${d.temp}); free(${d.temp}); }\n`;
			} else {
				status.code += `${d.struct_name}_destroy(${d.temp}); free(${d.temp});\n`;
			}
		}
		status.deferred_frees.length = 0;
	}
	status.scoped_declarations = [];
}

/**
 * Emit scope-exit free/destroy code for a list of declarations. Extracted from
 * build_auto_free so that break/continue can reclaim declarations from the
 * current scope AND enclosing scopes (up to the loop body) before jumping —
 * see build_break_node. Does NOT process deferred_frees or clear the list
 * (those are scope-exit-only concerns handled by build_auto_free).
 */
export function free_scoped_declarations(
	status: BuildStatus,
	decls: DeclarationNode[],
	persist_string_field_records = false,
) {
	// Flush any `_mv_owns_X = 1;` deferred by a `mv` call inside the statement
	// whose reclaim is about to run (a `return take(mv d)` skips the ordinary
	// statement-boundary flush — see pending_mv_owns_sets). The flag must be
	// set before the flag-guarded destroy below decides whether to reclaim.
	if (status.pending_mv_owns_sets?.length) {
		status.code += status.pending_mv_owns_sets.join("\n") + "\n";
		status.pending_mv_owns_sets.length = 0;
	}
	// Add dispose calls, if applicable
	// TODO: free() if it's on the heap
	let commented = false;
	// VALUE-struct locals whose string fields were assigned heap-owned values
	// (tracked as "name.field" — see build_assignment_node). Construction may
	// leave rodata literals in those fields, so ownership is per-assignment:
	// free exactly the recorded ones. Records are deleted unless
	// persist_string_field_records is set (a return-site reclaim keeps them:
	// sibling return paths each need their own emission, and the records are
	// finally dropped by the fall-through path's scope-exit auto_free).
	// A `mv` param of a mv value struct with a USER `#destroy` skips
	// this loop: the destroy below reclaims every field (strings included) —
	// freeing the recorded ones here first would double-free them.
	if (status.heap_string_fields?.size) {
		for (const dec of decls) {
			if (dec.moved_value_struct_param) {
				const dec_struct = structs_named(status.structs, mono_type_name(dec.type)).find(
					(s) => !s.is_simple_type && !s.is_generic,
				);
				if (dec_struct && has_destroy(dec_struct)) continue;
			}
			// STRUCT_PLAN_3 B1 cutover: an OWNING struct's string fields are
			// uniformly heap and the destroy path below frees them
			// unconditionally — drop this decl's records WITHOUT emitting the
			// frees, or the recorded fields would be freed twice. Covers
			// plain locals, moved mv params (the walk at `(*param)`
			// reclaims everything), and trait-typed locals whose concrete
			// storage is mv (its destroy arm walks the concrete).
			{
				const owned = owning_string_struct_of_decl(status, dec);
				if (owned) {
					const prefix = `${dec.name}.`;
					for (const key of Array.from(status.heap_string_fields)) {
						if (key.startsWith(prefix)) status.heap_string_fields.delete(key);
					}
					continue;
				}
			}
			const prefix = `${dec.name}.`;
			const keys = Array.from(status.heap_string_fields).filter((key) => key.startsWith(prefix));
			if (!keys.length) continue;
			if (!commented) {
				status.code += "\n// Auto-free\n";
				commented = true;
			}
			// A nullable struct local's value bytes are stale garbage when the
			// companion `_has` flag is 0 (a `return null` callee writes only the
			// flag word) — guard the frees on the flag, mirroring the
			// aarch64 backend's flag-guarded release_heap_string_fields.
			const nullable_flag = is_nullable_struct_type(dec.type, status)
				? has_flag_name(c_function_name(dec.name))
				: undefined;
			if (nullable_flag) {
				status.code += `if (${nullable_flag}) { `;
			}
			for (const key of keys) {
				// The record key is the raw Nomen name; emitted C must use
				// the keyword-mangled form (`id` → `_nomen_id` in ObjC .m).
				// An OWNED value-struct PARAM is a pointer to the caller's
				// shell — its fields are reached through `->`. The fields
				// were strdup'd by the call-boundary normalization, so the
				// free must go through the counted wrapper (audit builds).
				const dot = key.indexOf(".");
				const base = c_function_name(key.substring(0, dot));
				const arrow = dec.string_fields_via_pointer ? "->" : ".";
				const field = key.substring(dot + 1);
				const free_fn = status.audit ? "nomen_free_wrap" : "free";
				status.code += `${free_fn}(${base}${arrow}${field}.ptr);\n`;
				if (!persist_string_field_records) {
					status.heap_string_fields.delete(key);
				}
			}
			if (nullable_flag) {
				status.code += `}\n`;
			}
		}
	}
	for (const dec of decls) {
		// A temp over values their owners keep (`f(a ?? b)`).
		if (dec.transferred_to_outer && !dec.type.is_array && dec.type.name !== "string") continue;
		// An OWNED value-struct PARAM (pass-by-value shell): the caller
		// malloc'd the shell via nomen_malloc_wrap; the callee frees its
		// fields above (the record loop) and the shell itself here through
		// the counted wrapper.
		if (dec.owned_heap_shell) {
			if (!commented) {
				status.code += "\n// Auto-free\n";
				commented = true;
			}
			status.code += `${status.audit ? "nomen_free_wrap" : "free"}(${c_function_name(dec.name)});\n`;
			continue;
		}
		// A hoisted field-override temp (`_fov_N`, force_owned_string) is dead
		// once the override assignments have consumed it — AFTER the return
		// value is computed. The return-path reclaim (persist=true) must skip
		// it: the epilogue's scope-exit auto_free always runs after (C
		// fall-through), so freeing here AND there would free twice.
		if (persist_string_field_records && dec.force_owned_string === true) continue;
		// Ownership was transferred out of this local by a `mv`/mv-capture
		// (or a `mv` arg to a callee). The new owner's cleanup reclaims it;
		// freeing here would double-free. Capture envs record the donor in the
		// same per-function set the `mv` paths use (CLOSURE.md Phase 2c).
		if (status.moved?.has(dec.name)) continue;
		// A `mv` param of a mv VALUE-struct type (see
		// build_function_node / build_struct_node registration): the param is
		// a POINTER to the caller's storage, so destroy the fields' owned
		// resources at `(*param)` — the storage itself is never freed here.
		// The RECORDED heap string fields were released by the loop above
		// (string_fields_via_pointer emits `->`); this walk skips string
		// fields (they may be rodata literals) unless a user `#destroy`
		// exists — then `<T>_destroy` reclaims everything, records included.
		// A `mv ...T` pack (see build_function_node): destroy every
		// element's owned resources in place — the pack array is the
		// caller's temporary, never freed here.
		if (dec.moved_variadic_param && status.traits.some((t) => t.name === dec.type.name)) {
			if (!commented) {
				status.code += "\n// Auto-free\n";
				commented = true;
			}
			const cname = c_function_name(dec.name);
			const it = `_vi_${cname}`;
			status.code += `for (long long ${it} = 0; ${it} < _${cname}_len; ${it}++) { if (${cname}[${it}]) { ${dec.type.name}_destroy(${cname}[${it}]); free(${cname}[${it}]); } }\n`;
			continue;
		}
		if (dec.moved_variadic_param) {
			const elem = clone_type(dec.type);
			elem.is_array = false;
			const elem_struct = structs_named(status.structs, mono_type_name(elem)).find(
				(s) => !s.is_simple_type && !s.is_generic,
			);
			if (elem_struct) {
				if (!commented) {
					status.code += "\n// Auto-free\n";
					commented = true;
				}
				const cname = c_function_name(dec.name);
				status.code += `for (long long _vi_${cname} = 0; _vi_${cname} < _${cname}_len; _vi_${cname}++) {\n`;
				emit_struct_destroys(status, elem_struct, `${cname}[_vi_${cname}]`);
				status.code += `}\n`;
			}
			continue;
		}
		if (dec.moved_value_struct_param) {
			const mono_name = mono_type_name(dec.type);
			const param_struct = structs_named(status.structs, mono_name).find(
				(s) => !s.is_simple_type && !s.is_generic,
			);
			if (param_struct && struct_needs_destroy(param_struct, status)) {
				if (!commented) {
					status.code += "\n// Auto-free\n";
					commented = true;
				}
				emit_struct_destroys(
					status,
					param_struct,
					`(*${c_function_name(dec.name)})`,
					dec.skip_user_destroy,
					partially_moved_fields(dec),
				);
			}
			continue;
		}
		// Emitted C identifier: raw Nomen names may collide with C/ObjC
		// keywords (`id`), so every generated reference goes through the
		// same mangling the declaration site used.
		const cname = c_function_name(dec.name);
		// An expression-temp borrow-accessor carrier keeps the slot's ALIAS
		// (its destroy must not free the aliased strings), but `load_T`
		// deep-copied the element's container fields into it — reclaim exactly
		// those (the bounded per-expression-use leak). The full struct destroy
		// below stays skipped (is_destructured_field_access).
		if (is_borrow_accessor_carrier(dec)) {
			const carrier_mono = mono_type_name(dec.type);
			const carrier_struct = structs_named(status.structs, carrier_mono).find(
				(s) => !s.is_simple_type && !s.is_generic,
			);
			if (carrier_struct) {
				if (!commented) {
					status.code += "\n// Auto-free\n";
					commented = true;
				}
				emit_load_owned_copies_destroy(status, carrier_struct, cname);
			}
			continue;
		}
		// A func-typed local holding a closure descriptor (CLOSURE.md
		// Phase 2): a capturing closure owns a heap env + heap descriptor
		// (`owned = 1`); a capture-free one points at a static descriptor
		// (`owned = 0`) and must not be freed. The runtime flag decides.
		if (dec.type.name === "func") {
			if (!commented) {
				status.code += "\n// Auto-free\n";
				commented = true;
			}
			const owned_flag = dec.closure_owned_flag ? `${dec.closure_owned_flag} && ` : "";
			status.code += `if (${owned_flag}${cname} && ${cname}->owned) { if (${cname}->destroy_env) ${cname}->destroy_env(${cname}->env); free(${cname}->env); free(${cname}); }\n`;
			continue;
		}
		// Call dispose() if it has the Disposable trait
		const struct = structs_named(status.structs, dec.type.name).at(0);
		if (struct && struct.traits.includes("Disposable")) {
			const trait = status.traits.find((t) => t.name === "Disposable");
			const func = trait?.functions.find((f) => f.name == "dispose");
			if (trait && func) {
				if (!commented) {
					status.code += "\n// Auto-free\n";
					commented = true;
				}
				const cast = "(void *(*)(void *))";
				const traitIndex = trait_slot(status, trait);
				const funcIndex = trait.functions.indexOf(func);
				status.code += `(${cast}_get_trait_func((void *)&${cname}, ${traitIndex}, ${funcIndex}))(&${cname});\n`;
			}
		}

		// Free its memory
		// TODO: Also if it's a struct etc
		// Skip variables produced by tuple destructuring (`var [a, b] = expr`):
		// each destructured name is a field access (`expr._i`) of a temporary
		// tuple, so its ownership is ambiguous — the field may be a borrowed
		// pointer (e.g. a string literal stored in the tuple) that must not be
		// freed. The temporary owns the tuple's contents; the destructured
		// bindings are non-mv views.
		// A `mv` field access (`var Buffer b = mv self.slots swap ...`)
		// transfers OWNERSHIP of the field's data to `b`, so `b` must be
		// destroyed at scope exit — it is NOT a non-mv view.
		const is_destructured_field_access = is_unowned_alias(dec, status);
		// A string declaration initialized from an array element access
		// (`args.at(n)`, `list.first()`) is a BORROW into the container's
		// storage — including the hoisted `_param_N` temp for a call like
		// `parse_int(init.args.at(1))`. Freeing it would free argv/container
		// memory. Skip it — UNLESS the declare itself strdup'd the borrow into
		// an owned copy (c_owned_borrow_inits: a force-heap variable must own
		// heap on every path), in which case the copy is freed like any other.
		const is_borrowed_string =
			dec.c_string_view_binding === true ||
			(is_string_borrow(dec.value) && !status.c_owned_borrow_inits?.has(dec)) ||
			!!status.string_borrow_vars?.has(dec.name);
		// A string temp whose value is a fresh heap allocation (e.g. an array
		// `to_string()` hoisted as an interpolation arg) is owned and MUST be
		// freed even when its inherited type is `static` (the static-ness came
		// from the source expression, not the freshly-allocated result).
		// The C backend strdup's EVERY string return (literals, borrows, and
		// already-owned values alike — see build_return_node), so any function
		// or method call that yields a string produces a fresh heap allocation
		// the caller owns and must free.
		const value_is_heap_string =
			dec.type.name === "string" &&
			((dec.value?.node_type === "access" &&
				(dec.value as AccessNode).access.node_type === "access_func") ||
				dec.value?.node_type === "func_call" ||
				// A string-typed OPERATION allocates or transfers an owned
				// buffer by construction: concat/repeat produce fresh heap,
				// and the coalesces (`??`, `!!`) yield an owned arm value
				// (producer transfer / alias dup). The inherited `is_static`
				// can still say `static` when the left operand was a literal
				// (and the SHARED signature Type the checker reads can differ
				// per instance), so the initializer SHAPE is the reliable
				// signal — a string-typed op result must be freed.
				(dec.value?.node_type === "op" &&
					(dec.value as { type?: { name?: string } }).type?.name === "string") ||
				// A string declaration materialized from a VIEW value
				// (`const string s = v`) mallocs an owned copy — always
				// freed, regardless of inferred staticness.
				(!!dec.value && !dec.type.is_view && is_view_value(dec.value, status)));
		// A `var string x = "literal"` (or `var string x = other_owned`) is
		// strdup'd into a heap-owned copy at declaration (see
		// build_declaration_node), even though its inferred type is `static`.
		// Recompute that exact strdup condition here so the copy is freed at
		// scope exit — without also freeing genuinely static results (e.g. a
		// switch/match expression over ONLY string literals, whose non-strdup'd
		// result still points at static literal storage). A mixed join (some
		// literal, some interpolation branches) is normalized per-branch at its
		// declaration site (non-owned branches strdup'd, the variable recorded
		// in owned_string_vars), so it owns its result and is freed here too.
		const dec_value = dec.value as ValueNode | undefined;
		const dec_val_is_string_literal =
			dec.value?.node_type === "value" &&
			dec_value!.value.length >= 2 &&
			dec_value!.value.startsWith('"') &&
			dec_value!.value.endsWith('"');
		const dec_val_is_heap_string_var =
			dec.value?.node_type === "value" &&
			!dec_val_is_string_literal &&
			!!status.scoped_declarations.find((d) => d.name === dec_value!.value);
		const was_strdup_string_var =
			dec.declaration === "var" &&
			!dec.type.is_view &&
			!is_borrowed_string &&
			(dec_val_is_string_literal || dec_val_is_heap_string_var);
		const is_normalized_join_string = !!status.string_join_owned_vars?.has(dec.name);
		// Assignment value semantics: a plain `s = t` strdup'd (or transferred)
		// an owned copy into the variable — it owns heap bytes regardless of
		// what its declaration initializer classified as. Mirrors aarch64's
		// heap_strings membership.
		const is_heap_string_assign = !!status.heap_strings?.has(dec.name);
		const dec_struct = structs_named(status.structs, dec.type.name).at(0);
		const is_class_var = !!dec_struct?.is_class;
		// A runtime "moved" flag for an owning `mv` value-struct local (see
		// c_mv_owns_flags): a CONDITIONAL transfer move leaves the local owning
		// its value on the not-moved path, so its scope-exit destroy is
		// guarded on the flag. 0 = owns (reclaim), 1 = moved out (skip).
		const mv_owns_flag = status.c_mv_owns_flags?.get(dec.name);
		// A trait-typed local whose concrete storage is a class holds a
		// pointer to a heap instance whose concrete type may change across
		// reassignment. Reclaim it via the trait's `<Trait>_destroy` shim
		// (dispatches through the vtable's destroy slot) then free. The trait
		// is recorded on the declaration itself (not a name-keyed map), so a
		// same-named variable in a sibling or shadowing scope can never
		// inherit the binding. This must precede the class_var /
		// trait-typed-concrete branches below, which would assume a fixed
		// concrete type.
		const trait_class_trait = dec.trait_class_trait;
		if (trait_class_trait !== undefined && !is_destructured_field_access) {
			const cname = dec.trait_slot_lvalue ?? c_function_name(dec.name);
			if (!commented) {
				status.code += "\n// Auto-free\n";
				commented = true;
			}
			// A trait slot registered as a reassigned ALIAS (a borrowed slot
			// that later took a fresh instance) owns its value only after the
			// store — gate the reclaim on its runtime owns-flag (see the
			// declaration's borrow branch and the assignment arm).
			const alias_flag = status.c_alias_owns_flags?.get(dec.name);
			if (alias_flag !== undefined) {
				status.code += `if (${alias_flag}) { ${trait_class_trait}_destroy(${cname}); free(${cname}); }\n`;
			} else if (dec.type.is_nullable) {
				status.code += `if (${cname}) { ${trait_class_trait}_destroy(${cname}); free(${cname}); }\n`;
			} else {
				status.code += `${trait_class_trait}_destroy(${cname}); free(${cname});\n`;
			}
		}
		if (
			!is_destructured_field_access &&
			!is_borrowed_string &&
			// Move-on-last-use (STRING_PLAN tranche 4): a moved-from source no
			// longer owns its bytes — the transferred-to variable frees them.
			!status.moved_string_vars?.has(dec.name) &&
			(!dec.type.is_static ||
				value_is_heap_string ||
				was_strdup_string_var ||
				is_normalized_join_string ||
				is_heap_string_assign) &&
			dec.type.name === "string" &&
			!dec.type.is_array
		) {
			if (!commented) {
				status.code += "\n// Auto-free\n";
				commented = true;
			}
			// Conditional string-return guard: a `return <local>` inside a
			// branch sets the runtime move-flag (see c_mv_owns_flags) instead
			// of splicing the declaration from its scope frame — so THIS path
			// (which executed the return) skips the free (ownership
			// transferred) while sibling paths (flag still 0) reclaim.
			if (mv_owns_flag !== undefined) {
				status.code += `if (!${mv_owns_flag}) { free(${cname}.ptr); }\n`;
			} else {
				status.code += `free(${cname}.ptr);\n`;
			}
		}
		// An enum-with-data local owns its payloads (case construction is an
		// ownership copy: strings are strdup'd, class/trait instances
		// transfer their pointer, and a mv-struct payload's heap state is
		// transferred). Reclaim the payload of the case actually stored,
		// guarded by the tag.
		if (
			!is_destructured_field_access &&
			!dec.type.is_array &&
			!is_enum_element_read(dec, status.enums)
		) {
			const enum_node = status.enums.find((e) => e.name === dec.type.name);
			if (enum_node?.has_associated_data) {
				const payload_cases = enum_node.cases.filter((c) =>
					c.params.some(
						(p) =>
							p.type.name === "string" ||
							payload_is_reference(p.type, status) ||
							!!enum_payload_destroy_struct(p, status) ||
							!!tuple_join_string_fields(p.type, status) ||
							// A nested enum-with-data payload owns its own payloads.
							!!(p.type.is_array
								? undefined
								: status.enums.find((e) => e.name === p.type.name && e.has_associated_data)),
					),
				);
				if (payload_cases.length) {
					if (!commented) {
						status.code += "\n// Auto-free\n";
						commented = true;
					}
					for (const c of payload_cases) {
						for (const p of c.params) {
							emit_enum_payload_reclaim(cname, enum_node, c, p, status);
						}
					}
				}
			}
		}
		// Class-typed variables are heap-allocated (malloc'd in the
		// constructor). Free them at scope exit. Aliases (var q = p) are
		// already excluded from scoped_declarations by build_declaration_node.
		// Nullable class vars may be null — guard with `if (x)` so a NULL
		// instance isn't passed to destroy (free(NULL) is safe but destroy
		// would dereference it).
		// Every class has a `<Class>_destroy` function — either a user-defined
		// `#destroy` or an auto-generated one (see build_struct_node) that
		// recursively frees owned class-typed fields. Always call it before
		// free so that class fields (and their #destroy side effects) are
		// reclaimed at scope exit.
		if (!is_destructured_field_access && is_class_var && !dec.type.is_array) {
			if (!commented) {
				status.code += "\n// Auto-free\n";
				commented = true;
			}
			const cls = struct ?? dec_struct;
			const mono_cls_name = cls ? mono_type_name(dec.type) : undefined;
			// Every class has a `<Class>_destroy` function — either a user
			// `#destroy` or an auto-generated one (build_struct_node) that
			// recursively frees owned class-typed fields. Always call it
			// before free so that class fields (and their #destroy side
			// effects) are reclaimed at scope exit.
			const has_destroy_fn = !!cls?.functions.find((f) => f.name === "#destroy") || !!cls?.is_class;
			if (cls) {
				const destroy_call = has_destroy_fn ? `${mono_cls_name}_destroy(${cname}); ` : "";
				// An object-level alias registered here by a reassignment owns
				// its value only at runtime (after the reassignment executed),
				// so the scope-exit destroy is guarded by its owns-flag.
				const alias_flag = status.c_alias_owns_flags?.get(dec.name);
				if (mv_owns_flag !== undefined) {
					// Conditional-move guard: reclaim only when the move did
					// not happen (0 = owns).
					status.code += `if (!${mv_owns_flag}) { ${destroy_call}free(${cname}); }\n`;
				} else if (alias_flag !== undefined) {
					status.code += `if (${alias_flag}) { ${destroy_call}free(${cname}); }\n`;
				} else if (dec.type.is_nullable) {
					status.code += `if (${cname}) { ${destroy_call}free(${cname}); }\n`;
				} else {
					status.code += `${destroy_call}free(${cname});\n`;
				}
			} else {
				status.code += `free(${cname});\n`;
			}
		}
		if (
			!is_destructured_field_access &&
			!is_class_var &&
			!dec.type.is_array &&
			dec.type.name !== "string" &&
			// A NULLABLE struct local is owned by the flag-guarded branch
			// below — an unguarded destroy here would run the struct's
			// `#destroy` on null's garbage bytes (and double it).
			!is_nullable_struct_type(dec.type, status)
		) {
			const mono_name = mono_type_name(dec.type);
			const struct_type = structs_named(status.structs, mono_name).find(
				(s) => !s.is_simple_type && !s.is_generic,
			);
			if (struct_type && struct_needs_destroy(struct_type, status)) {
				if (!commented) {
					status.code += "\n// Auto-free\n";
					commented = true;
				}
				// Fields moved out (a partial move) are the destination's now.
				const moved_fields = partially_moved_fields(dec);
				if (mv_owns_flag !== undefined) {
					// Conditional-move guard: reclaim only when the move did
					// not happen (0 = owns).
					status.code += `if (!${mv_owns_flag}) { `;
					emit_struct_destroys(status, struct_type, cname, !!moved_fields, moved_fields);
					status.code += `}\n`;
				} else {
					emit_struct_destroys(status, struct_type, cname, !!moved_fields, moved_fields);
				}
			}
		}
		// Trait-typed local with concrete storage (e.g.
		// `var Speaker s = Dog("Rex")`): the declared type is a trait but the
		// storage is the concrete struct (recovered from the initializer).
		// Emit destroy calls for the concrete struct — both the struct's own
		// `#destroy` (user side effects) and its owned fields (recursively via
		// emit_struct_destroys). Without this, a trait-typed local's #destroy
		// side effects were silently dropped and owned fields leaked.
		// STRUCT_PLAN_3 B4: a boxed trait local carries `trait_class_trait`
		// and reclaims through the pointer arm above (destroy shim + free of
		// the box) — this by-value arm must not also fire (double destroy).
		const is_trait_typed =
			dec.trait_class_trait === undefined && !!status.traits.find((t) => t.name === dec.type.name);
		if (is_trait_typed && !is_destructured_field_access && !dec.type.is_array && dec.value) {
			const val_type = type_from_value_node(dec.value);
			const concrete = val_type?.name
				? structs_named(status.structs, val_type.name).find(
						(s) => !s.is_simple_type && !s.is_generic,
					)
				: undefined;
			if (concrete && struct_needs_destroy(concrete, status)) {
				if (!commented) {
					status.code += "\n// Auto-free\n";
					commented = true;
				}
				emit_struct_destroys(status, concrete, cname);
			}
		}
		// Nullable struct value-type local: destroy the inner value only when
		// the companion `_has` flag is set (it may be null).
		if (
			!is_destructured_field_access &&
			!is_class_var &&
			!dec.type.is_array &&
			is_nullable_struct_type(dec.type, status)
		) {
			const inner = structs_named(status.structs, dec.type.name).at(0);
			if (inner && struct_needs_destroy(inner, status)) {
				if (!commented) {
					status.code += "\n// Auto-free\n";
					commented = true;
				}
				const body = capture_destroys(status, inner, cname, ".");
				status.code += `if (${has_flag_name(cname)}) { ${body} }\n`;
			}
		}
		// Heap-allocated arrays (returned from functions / Array.with): free
		// each class element (destroy + free), then free the buffer itself.
		// Stack arrays (from literals) are NOT freed here — they're not malloc'd.
		if (
			!is_destructured_field_access &&
			dec.type.is_array &&
			status.heap_array_vars?.has(dec.name)
		) {
			// A hoisted nested-array inner temp: its buffer was TRANSFERRED to
			// the outer array (which frees each inner buffer at scope exit).
			// A static array literal was never allocated.
			if (dec.transferred_to_outer || dec.moved_to_owner || dec.is_static_array_literal) continue;
			if (!commented) {
				status.code += "\n// Auto-free\n";
				commented = true;
			}
			// An owned `mv Array<T>` param has no initializer to read its
			// element ownership from: free it by its type (null-checked).
			const owned_param_type = status.owned_array_params?.get(dec.name);
			if (owned_param_type) {
				emit_heap_array_field_free(status, owned_param_type, cname);
				continue;
			}
			// An `Array<T>?` local may hold null, and so may a donor moved
			// into an owner on some path (c_moved_heap_arrays): guard the
			// walk and free.
			const null_guard =
				!!dec.type.is_nullable_array || !!status.c_moved_heap_arrays?.has(dec.name);
			if (null_guard) status.code += `if (${cname}) {\n`;
			if (dec.type.elem) {
				// NESTED array: the buffer's slots are row POINTERS owned by
				// this outer buffer — walk the rows recursively (a string or
				// owning-struct innermost level frees its owned slots first),
				// then free each row buffer and finally the outer itself.
				emit_nested_buffer_free(status, dec.type, cname);
			} else {
				const elem_name = dec.type.name;
				const elem_struct = structs_named(status.structs, elem_name).at(0);
				const elem_is_class = !!elem_struct?.is_class;
				const elem_is_string = elem_name === "string";
				const elem_c_type = elem_is_class ? `struct ${elem_name}*` : elem_name;
				// A LITERAL-built array of owning value-struct elements: each
				// slot was constructed fresh (the ctor strdup'd its owned
				// strings), so the destructor must reclaim each element's
				// fields before the buffer goes. The same holds for a call's
				// fresh array (a plain `out Array<T>`: `copy()`, `Array.with`,
				// a user function — each slot is the result's own copy); a
				// `ref out` borrow is never in heap_array_vars.
				const elem_struct_type =
					!elem_is_class &&
					!elem_is_string &&
					(dec.value?.node_type === "array" ||
						returns_owned_array(dec.value) ||
						dec.type.is_nullable_array)
						? structs_named(status.structs, elem_name).find(
								(s) => !s.is_simple_type && !s.is_generic,
							)
						: undefined;
				if (elem_is_class) {
					status.code += `for (long long _i = 0; _i < ${cname}->length; _i++) {\n`;
					status.code += `\t${elem_c_type}* _data = (${elem_c_type}*)((char*)${cname} + sizeof(struct Array_${elem_name}));\n`;
					status.code += `\t${elem_name}_destroy(_data[_i]); free(_data[_i]);\n`;
					status.code += `}\n`;
				} else if (status.enums.some((e) => e.name === elem_name && e.has_associated_data)) {
					// Data-enum elements own their payloads (the enum copy
					// convention: every store deep-copies), like string slots.
					status.code += `for (long long _i = 0; _i < ${cname}->length; _i++) {\n`;
					status.code += `\t${elem_name}_free_payloads(&((${elem_name}*)((char*)${cname} + sizeof(struct Array_${elem_name})))[_i]);\n`;
					status.code += `}\n`;
				} else if (elem_is_string) {
					// Function-returned string arrays own each element (the fat
					// slots own their heap buffers), so free every slot's ptr
					// before the buffer.
					status.code += `for (long long _i = 0; _i < ${cname}->length; _i++) {\n`;
					status.code += `\tnomen_string* _data = (nomen_string*)((char*)${cname} + sizeof(struct Array_string));\n`;
					status.code += `\tfree(_data[_i].ptr);\n`;
					status.code += `}\n`;
				} else if (elem_struct_type && struct_needs_destroy(elem_struct_type, status)) {
					// Owned value-struct fields (mv string members, nested mv
					// structs): destroy each element in place. The elements sit
					// past the `Array_<T>` header, `sizeof(struct <T>)` apart.
					status.code += `for (long long _i = 0; _i < ${cname}->length; _i++) {\n`;
					emit_struct_destroys(
						status,
						elem_struct_type,
						`((${elem_c_type}*)((char*)${cname} + sizeof(struct Array_${elem_name})))[_i]`,
					);
					status.code += `}\n`;
				}
				// A frame buffer (a borrowed call-argument temp) isn't the heap's.
				if (!dec.stack_buffer) status.code += `free(${cname});\n`;
			}
			if (null_guard) status.code += `}\n`;
		}
		// (`stack_array_vars` is keyed by the Nomen name, not the C one, like
		// every lookup of it.)
		// Stack (fixed-size) C arrays: the backing array is not malloc'd, but
		// each element may own heap data (string / class / struct needing
		// destroy). Free each element element-by-element at scope exit. The
		// array is contiguous (`T name[N]`), so index directly into `name[_i]`
		// — no header offset like the heap Array_<T> buffer. (Nested arrays
		// are heap-of-pointers at every level, so they never register here —
		// their cleanup is the heap walk above.)
		if (
			!is_destructured_field_access &&
			dec.type.is_array &&
			!dec.type.elem &&
			status.stack_array_vars?.has(dec.name)
		) {
			if (!commented) {
				status.code += "\n// Auto-free\n";
				commented = true;
			}
			const elem_name = dec.type.name;
			const elem_struct = structs_named(status.structs, elem_name).at(0);
			const elem_is_class = !!elem_struct?.is_class;
			const elem_is_string = elem_name === "string";
			const elem_struct_type = structs_named(status.structs, elem_name).find(
				(s) => !s.is_simple_type && !s.is_generic,
			);
			const arr_len = status.stack_array_lengths?.get(dec.name) ?? "0";
			if (elem_is_string) {
				status.code += `for (long long _i = 0; _i < ${arr_len}; _i++) { free(${cname}[_i].ptr); }\n`;
			} else if (elem_is_class) {
				if (has_destroy(elem_struct!)) {
					status.code += `for (long long _i = 0; _i < ${arr_len}; _i++) { if (${cname}[_i]) { ${elem_name}_destroy(${cname}[_i]); free(${cname}[_i]); } }\n`;
				} else {
					status.code += `for (long long _i = 0; _i < ${arr_len}; _i++) { free(${cname}[_i]); }\n`;
				}
			} else if (elem_struct_type && struct_needs_destroy(elem_struct_type, status)) {
				status.code += `for (long long _i = 0; _i < ${arr_len}; _i++) {\n`;
				emit_struct_destroys(status, elem_struct_type, `${cname}[_i]`);
				status.code += `}\n`;
			}
		}
	}
}

/** Name-based variant of struct_needs_destroy for callers without the StructNode. */
export function struct_needs_destroy_by_name(name: string, status: BuildStatus): boolean {
	const struct = structs_named(status.structs, name).find(
		(s) => !s.is_simple_type && !s.is_generic,
	);
	if (!struct) return false;
	return struct_needs_destroy(struct, status);
}

/**
 * Emit the recursive reclaim for a NESTED array buffer (`expr` is a
 * `struct Array_<T>*` whose slots are row pointers, owned by this buffer):
 * for each row, free its OWNED contents first — a deeper nesting recurses,
 * a `string` innermost level frees every slot's ptr half, an owning value
 * struct runs its field destroys — then free the row buffer. Finally free
 * the outer buffer itself. Both the row buffers and the owned contents are
 * exactly-once owned: literal staging strdup'd/constructed them into the
 * rows, and only the outer buffer's walk reaches them.
 */
export function emit_nested_buffer_free(
	status: BuildStatus,
	type: Type,
	expr: string,
	depth = 0,
): void {
	const i = depth === 0 ? "_i" : `_i${depth}`;
	const j = depth === 0 ? "_j" : `_j${depth}`;
	const row = depth === 0 ? "_row" : `_row${depth}`;
	const elem = type.elem!;
	const slot_c = array_elem_c_type(type);
	status.code += `for (long long ${i} = 0; ${i} < ${expr}->length; ${i}++) {\n`;
	status.code += `\t${slot_c} ${row} = ((${slot_c}*)((char*)${expr} + sizeof(struct Array_${type.name})))[${i}];\n`;
	if (elem.elem) {
		// Deeper nesting: the recursion reclaims the row's rows, the row
		// buffers, AND the row itself (its trailing `free(${expr})`) — the
		// outer level must not free it again.
		emit_nested_buffer_free(status, elem, row, depth + 1);
	} else {
		emit_flat_row_contents_free(status, elem, row, j);
		status.code += `\tfree(${row});\n`;
	}
	status.code += `}\n`;
	status.code += `free(${expr});\n`;
}

/** Free the OWNED contents of a flat (innermost) row `row` whose element
 *  type is `elem`: every string slot's bytes, or every owning struct's
 *  field destroys. The row buffer itself is left to the caller. */
function emit_flat_row_contents_free(
	status: BuildStatus,
	elem: Type,
	row: string,
	j: string,
): void {
	if (elem.name === "string") {
		status.code += `\tfor (long long ${j} = 0; ${j} < ${row}->length; ${j}++) {\n`;
		status.code += `\t\tnomen_string* _d = (nomen_string*)((char*)${row} + sizeof(struct Array_string));\n`;
		status.code += `\t\tfree(_d[${j}].ptr);\n`;
		status.code += `\t}\n`;
		return;
	}
	const elem_struct = structs_named(status.structs, elem.name).find(
		(s) => !s.is_simple_type && !s.is_generic,
	);
	if (elem_struct && struct_needs_destroy(elem_struct, status)) {
		status.code += `\tfor (long long ${j} = 0; ${j} < ${row}->length; ${j}++) {\n`;
		emit_struct_destroys(
			status,
			elem_struct,
			`((struct ${elem.name}*)((char*)${row} + sizeof(struct Array_${elem.name})))[${j}]`,
		);
		status.code += `\t}\n`;
	}
}

/**
 * Free ONE row of a nested array — `expr` is the row's buffer pointer
 * (`struct Array_<leaf>*`) of type `row`: its owned contents (rows of rows
 * recursively, string bytes, owning struct fields), then the buffer. Used
 * by the nested `set`, which reclaims the row it displaces.
 */
export function emit_row_free(status: BuildStatus, row: Type, expr: string): void {
	if (row.elem) {
		emit_nested_buffer_free(status, row, expr, 8);
		return;
	}
	emit_flat_row_contents_free(status, row, expr, "_jr");
	status.code += `free(${expr});\n`;
}

/**
 * Emit destroy calls for a struct variable at scope exit. Calls the struct's
 * own `#destroy` first (if any), then walks each field: class-typed fields
 * are destroyed + freed (pointer); nested struct fields are recursively
 * destroyed via their own `#destroy`. Mirrors aarch64's
 * `emit_destroy_for_decl` + `emit_field_destroys`.
 */
export function emit_struct_destroys(
	status: BuildStatus,
	struct: StructNode,
	var_expr: string,
	skip_user_destroy?: boolean,
	skip_fields?: Set<string>,
): void {
	const outermost = !DESTROYS_IN_PROGRESS.has(struct.name);
	DESTROYS_IN_PROGRESS.add(struct.name);
	try {
		emit_struct_destroys_inner(status, struct, var_expr, skip_user_destroy, skip_fields);
	} finally {
		if (outermost) DESTROYS_IN_PROGRESS.delete(struct.name);
	}
}

/**
 * Structs whose field walk is being emitted right now (inline, or as their
 * generated `<Struct>_destroy`). An `Array<T>` element whose struct is on
 * this list calls `<T>_destroy` rather than inlining its walk again.
 */
export const DESTROYS_IN_PROGRESS = new Set<string>();

function emit_struct_destroys_inner(
	status: BuildStatus,
	struct: StructNode,
	var_expr: string,
	skip_user_destroy?: boolean,
	skip_fields?: Set<string>,
): void {
	if (has_destroy(struct) && !skip_user_destroy) {
		status.code += `${struct.name}_destroy(&${var_expr});\n`;
	}
	// STRUCT_PLAN_3 B1 cutover: an OWNING struct's plain string fields are
	// uniformly heap-owned (the ctor strdup'd the seed, every store strdups a
	// non-heap RHS), so the destroy frees them unconditionally — `free(NULL)`
	// on a `null`-seeded pair is a no-op. Non-mv structs' string fields
	// may hold rodata borrows and stay out (they are handled per-assignment
	// via heap_string_fields records). `view`/`ref`/`string[N]` fields are
	// borrows (the same exclusion the ctor seeding uses).
	if (owns_strings_uniformly(struct)) {
		// Trait-declared string defaults are uniformly heap too (the ctor
		// strdup'd them) — walk the merged field list (struct + trait).
		for (const field of struct_destroy_fields(struct, status)) {
			if (skip_fields?.has(field.name)) continue;
			if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
			if (field.type.name === "string") {
				status.code += `free(${var_expr}.${field.name}.ptr);\n`;
			} else if (!struct.fields.includes(field) && is_trait_field_type(field.type, status)) {
				// An inherited trait-declared trait field owns its handle
				// (own fields take the arm in the loop below).
				const f = `${var_expr}.${field.name}`;
				status.code += `if (${f}) { ${field.type.name}_destroy(${f}); free(${f}); }\n`;
			}
		}
	}
	for (const field of struct.fields) {
		if (field.type.is_ref) continue;
		if (skip_fields?.has(field.name)) continue;
		// A dynamic `Array<T>` field of a class / OWNING struct owns its heap
		// buffer (a plain struct cannot hold one — check_struct_node).
		if (field.type.storage_kind === "heap_array") {
			if (struct.is_class === true || struct.is_owning === true) {
				emit_heap_array_field_free(status, field.type, `${var_expr}.${field.name}`);
			}
			continue;
		}
		const fixed_strings = owned_fixed_string_array_length(struct, field.type);
		if (fixed_strings > 0) {
			emit_fixed_string_array_free(status, `${var_expr}.${field.name}`, fixed_strings);
			continue;
		}
		// An enum-with-data field owns its ACTIVE case's payloads (case
		// construction strdups string args / transfers reference pointers,
		// and every enum-field store takes mv copies via <Enum>_copy).
		const field_enum =
			!field.type.is_array && !field.type.is_view
				? field.type.is_array
					? undefined
					: status.enums.find((e) => e.name === field.type.name && e.has_associated_data)
				: undefined;
		if (field_enum) {
			status.code += `${field_enum.name}_free_payloads(&${var_expr}.${field.name});\n`;
			continue;
		}
		// A trait-typed field owns its boxed handle (B5) — the class-field
		// posture: destroy through the trait shim, then free (null-guarded).
		if (is_trait_field_type(field.type, status)) {
			const f = `${var_expr}.${field.name}`;
			status.code += `if (${f}) { ${field.type.name}_destroy(${f}); free(${f}); }\n`;
			continue;
		}
		// An owned func-typed field (a capturing-closure descriptor, `owned =
		// 1`) on a class or OWNING struct: reclaim the env + descriptor —
		// EXCEPT when this local is a marked BORROW copy (`var b =
		// list.at_or_panic(i)`): the copy shares the container slot's bytes,
		// so freeing here would release the descriptor the stored original
		// still names. Constructor- and mv-out-initialized locals own their
		// fields and keep the dispose. (Mirrors aarch64's `emit_field_destroys`
		// func arm.)
		if (
			(struct.is_class === true || struct.is_owning === true) &&
			field.type.name === "func" &&
			!field.type.is_array
		) {
			if (status.func_field_borrow_decls?.delete(var_expr)) continue;
			const f = `((struct nomen_closure *)${var_expr}.${field.name})`;
			status.code += `if (${f} && ${f}->owned) { if (${f}->destroy_env) ${f}->destroy_env(${f}->env); free(${f}->env); free(${f}); }\n`;
			continue;
		}
		const field_struct = resolve_struct_type(field.type, status);
		if (!field_struct) continue;
		const field_expr = `${var_expr}.${field.name}`;
		if (field.type.is_array && !field_struct.is_class) {
			// Fixed-size array FIELD of value-struct elements: destroy each
			// element in place. The scalar recursion below would treat the
			// whole array as one element — `o.elems.label` is not valid C.
			const arr_len = field.type.length
				? parseInt((field.type.length as unknown as { value?: string }).value || "0")
				: 0;
			if (
				arr_len > 0 &&
				(has_destroy(field_struct) ||
					struct_needs_destroy(field_struct, status) ||
					struct_needs_auto_destroy(field_struct, status))
			) {
				status.code += `for (long long _i = 0; _i < ${arr_len}; _i++) {\n`;
				emit_struct_destroys(status, field_struct, `${field_expr}[_i]`);
				status.code += `}\n`;
			}
			continue;
		}
		if (field_struct.is_class) {
			// Every class has a `<Class>_destroy` (user `#destroy` or the
			// auto-generated one) — STRUCT_PLAN_3 B5 made class-typed fields
			// legal on mv structs, so this walk now runs for them: reclaim
			// the field's instance unconditionally (null-guarded).
			status.code += `if (${field_expr}) { ${field_struct.name}_destroy(${field_expr}); free(${field_expr}); }\n`;
		} else if (is_nullable_struct_type(field.type, status)) {
			// Nullable struct field: guard on the companion `<field>_has` flag.
			if (struct_needs_destroy(field_struct, status)) {
				const body = capture_destroys(status, field_struct, field_expr, ".");
				status.code += `if (${field_expr}_has) { ${body} }\n`;
			}
		} else {
			emit_struct_destroys(status, field_struct, field_expr);
		}
	}
}

/**
 * Release every RECORDED heap string field of a struct variable
 * (`heap_string_fields` keys `<var>.<field>`, including nested
 * `<var>.<inner>.<field>`) and drop the records. Called before a struct
 * reassignment overwrites the variable's bytes: the displaced copies must be
 * freed and the records dropped, or the next field write's displaced-free
 * (and the scope-exit free) would act on the STALE record — freeing the
 * post-copy value, which may be rodata (an invalid free) — and the displaced
 * heap copy would leak. Mirrors aarch64's release_heap_string_fields step in
 * emit_destroy_for_decl.
 */
export function release_recorded_string_fields(
	status: BuildStatus,
	struct: StructNode,
	var_expr: string,
): void {
	if (!status.heap_string_fields?.size) return;
	const prefix = `${var_expr}.`;
	const base = c_function_name(var_expr);
	for (const key of Array.from(status.heap_string_fields)) {
		if (!key.startsWith(prefix)) continue;
		status.code += `${free_function(status)}(${base}.${key.slice(prefix.length)}.ptr);\n`;
		status.heap_string_fields.delete(key);
	}
}

/**
 * Capture the destroy calls for a struct value as a single line (no trailing
 * newline) so it can be embedded inside an `if (...) { ... }` guard. Uses
 * `accessor` (`.` or `->`) for nested field expressions — `.` for by-value
 * locals/fields, `->` when the container is a class pointer.
 */
function capture_destroys(
	status: BuildStatus,
	struct: StructNode,
	var_expr: string,
	accessor: string,
): string {
	const saved = begin_code_scratch(status);
	if (has_destroy(struct)) {
		status.code += `${struct.name}_destroy(&${var_expr}); `;
	}
	// B1 cutover: an OWNING struct's plain string fields are uniformly heap —
	// free them (same exclusion set as emit_struct_destroys).
	if (owns_strings_uniformly(struct)) {
		for (const field of struct_destroy_fields(struct, status)) {
			if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
			if (field.type.name === "string") {
				status.code += `free(${var_expr}${accessor}${field.name}.ptr); `;
			} else if (!struct.fields.includes(field) && is_trait_field_type(field.type, status)) {
				const f = `${var_expr}${accessor}${field.name}`;
				status.code += `if (${f}) { ${field.type.name}_destroy(${f}); free(${f}); } `;
			}
		}
	}
	for (const field of struct.fields) {
		if (field.type.is_ref) continue;
		// A dynamic `Array<T>` field of a class / OWNING struct owns its heap
		// buffer (mirrors emit_struct_destroys).
		if (field.type.storage_kind === "heap_array") {
			if (struct.is_class === true || struct.is_owning === true) {
				emit_heap_array_field_free(status, field.type, `${var_expr}${accessor}${field.name}`);
			}
			continue;
		}
		const fixed_strings = owned_fixed_string_array_length(struct, field.type);
		if (fixed_strings > 0) {
			emit_fixed_string_array_free(status, `${var_expr}${accessor}${field.name}`, fixed_strings);
			continue;
		}
		// A trait-typed field owns its boxed handle (B5).
		if (is_trait_field_type(field.type, status)) {
			const f = `${var_expr}${accessor}${field.name}`;
			status.code += `if (${f}) { ${field.type.name}_destroy(${f}); free(${f}); } `;
			continue;
		}
		const field_struct = resolve_struct_type(field.type, status);
		if (!field_struct) continue;
		const field_expr = `${var_expr}${accessor}${field.name}`;
		if (field.type.is_array && !field_struct.is_class) {
			// Fixed-size array FIELD of value-struct elements: destroy each
			// element in place (see emit_struct_destroys' array arm — the
			// scalar recursion would treat the whole array as one element).
			const arr_len = field.type.length
				? parseInt((field.type.length as unknown as { value?: string }).value || "0")
				: 0;
			if (
				arr_len > 0 &&
				(has_destroy(field_struct) ||
					struct_needs_destroy(field_struct, status) ||
					struct_needs_auto_destroy(field_struct, status))
			) {
				status.code += `for (long long _i = 0; _i < ${arr_len}; _i++) { `;
				emit_struct_destroys(status, field_struct, `${field_expr}[_i]`);
				status.code += `} `;
			}
			continue;
		}
		if (field_struct.is_class) {
			// B5: class-typed fields are legal on mv structs — every class
			// has a destroy (user or auto-generated); reclaim unconditionally.
			status.code += `if (${field_expr}) { ${field_struct.name}_destroy(${field_expr}); free(${field_expr}); } `;
		} else if (is_nullable_struct_type(field.type, status)) {
			if (struct_needs_destroy(field_struct, status)) {
				// Recurse into the nullable field's value, guarded by its flag
				// (capture_destroys returns its body — it scratches itself).
				const inner_body = capture_destroys(status, field_struct, field_expr, accessor);
				if (inner_body) status.code += `if (${field_expr}_has) { ${inner_body} } `;
			}
		} else {
			// A plain value-struct field: its destroys were CAPTURED by the
			// recursion (we are inside a scratch region) — dropping the
			// return silently discarded every nested destroy (the nullable
			// local whose holder owns a non-nullable destroyable field
			// emitted `if (h_has) { }`).
			const inner = capture_destroys(status, field_struct, field_expr, accessor);
			if (inner) status.code += `${inner} `;
		}
	}
	return end_code_scratch(status, saved).replace(/\s+/g, " ").trim();
}

/**
 * Free a heap `Array<T>` buffer that `owner_expr` holds (a struct FIELD —
 * `self->items` — reclaimed by its struct's destroy). Elements the buffer
 * owns go first: each string slot's bytes (Array.set / Array.with copy them
 * in), each class element (destroy + free), and a nested array's rows. A
 * NULL buffer (a moved-out or never-set field) is skipped.
 */
/** Free each element of an owned fixed `string[N]` field (`free(NULL)` is a
 *  no-op for a never-set slot). */
export function emit_fixed_string_array_free(
	status: BuildStatus,
	field_expr: string,
	length: number,
): void {
	for (let i = 0; i < length; i++) {
		status.code += `free(${field_expr}[${i}].ptr);\n`;
	}
}

export function emit_heap_array_field_free(
	status: BuildStatus,
	type: Type,
	owner_expr: string,
): void {
	status.code += `if (${owner_expr}) {\n`;
	if (type.elem) {
		emit_nested_buffer_free(status, type, owner_expr);
		status.code += `}\n`;
		return;
	}
	const elem_name = type.name;
	const elem_struct = structs_named(status.structs, elem_name).at(0);
	// A unique index per loop: an element's inlined walk can free ITS
	// array field inside an enclosing element loop, and a shared `_i` would
	// make the inner loop's bound read the inner index.
	const i = `_hi${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	if (elem_struct?.is_class) {
		status.code += `for (long long ${i} = 0; ${i} < ${owner_expr}->length; ${i}++) {\n`;
		status.code += `\tstruct ${elem_name}** _data = (struct ${elem_name}**)((char*)${owner_expr} + sizeof(struct Array_${elem_name}));\n`;
		status.code += `\t${elem_name}_destroy(_data[${i}]); free(_data[${i}]);\n`;
		status.code += `}\n`;
	} else if (status.enums.some((e) => e.name === elem_name && e.has_associated_data)) {
		status.code += `for (long long ${i} = 0; ${i} < ${owner_expr}->length; ${i}++) {\n`;
		status.code += `\t${elem_name}_free_payloads(&((${elem_name}*)((char*)${owner_expr} + sizeof(struct Array_${elem_name})))[${i}]);\n`;
		status.code += `}\n`;
	} else if (elem_name === "string") {
		status.code += `for (long long ${i} = 0; ${i} < ${owner_expr}->length; ${i}++) {\n`;
		status.code += `\tnomen_string* _data = (nomen_string*)((char*)${owner_expr} + sizeof(struct Array_string));\n`;
		status.code += `\tfree(_data[${i}].ptr);\n`;
		status.code += `}\n`;
	} else if (
		elem_struct &&
		!elem_struct.is_simple_type &&
		!elem_struct.is_generic &&
		struct_needs_destroy(elem_struct, status)
	) {
		// Owning value-struct elements: destroy each in place.
		const slot = `((${elem_name}*)((char*)${owner_expr} + sizeof(struct Array_${elem_name})))[${i}]`;
		status.code += `for (long long ${i} = 0; ${i} < ${owner_expr}->length; ${i}++) {\n`;
		if (DESTROYS_IN_PROGRESS.has(elem_name)) {
			// `Array<Self>` (directly or through another struct): inlining
			// the element's field walk would recurse forever. Call its
			// generated destroy instead — the same walk, as a function. With a
			// user `#destroy`, `<T>_destroy` is that body alone; `<T>_drop`
			// is the body plus the walk.
			const fn = has_destroy(elem_struct) ? "drop" : "destroy";
			status.code += `${elem_name}_${fn}(&${slot});\n`;
		} else {
			emit_struct_destroys(status, elem_struct, slot);
		}
		status.code += `}\n`;
	}
	status.code += `free(${owner_expr});\n`;
	status.code += `}\n`;
}
