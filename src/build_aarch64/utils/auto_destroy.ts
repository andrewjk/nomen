import type BuildStatus from "../../build_c/BuildStatus.ts";
import type { OwnershipFrame } from "../../build_c/BuildStatus.ts";
import type_from_value_node from "../../build_c/utils/type_from_value_node.ts";
import { enum_payload_enum } from "../../build_common/box_clone.ts";
import { box_field_mono, enum_copy_is_deep } from "../../build_common/box_clone.ts";
import {
	enum_payload_deep_copy_struct,
	enum_payload_destroy_struct,
	field_load_deep_copy,
	has_destroy,
	is_pure_borrow_element_load,
	is_trait_field_type,
	owned_fixed_string_array_length,
	struct_needs_auto_destroy,
	struct_needs_destroy,
} from "../../build_common/destroy_analysis.ts";
import { is_enum_element_read } from "../../build_common/element_copy.ts";
import {
	direct_string_fields,
	owns_strings_uniformly,
} from "../../build_common/has_string_fields.ts";
import { mono_type_name, resolve_struct_type } from "../../build_common/mono_name.ts";
import { is_generic_unwrap_chain } from "../../build_common/null_chain.ts";
import { has_flag_name, is_nullable_struct_type } from "../../build_common/nullable_struct.ts";
import { partially_moved_fields, record_partial_move } from "../../build_common/partial_moves.ts";
import { packed_own_fields } from "../../build_common/struct_packing.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { superseded_param_temp_names } from "../../build_common/temp_anchor_consolidation.ts";
import {
	tuple_join_string_fields,
	tuple_string_paths,
} from "../../build_common/tuple_join_copies.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import Type from "../../nodes/Type.ts";
import { emit_free, emit_heap_free, emit_strdup } from "./audit.ts";
import { emit_asm } from "./code_buffer.ts";
import { allocate_stack_space, share_scalar_reserve } from "./stack_var.ts";
import { emit_var_address, emit_var_load, emit_var_store } from "./stack_var.ts";
import { emit_string_pair_load_at, emit_strdup_string, emit_pair_store_to } from "./string_pair.ts";
import {
	get_enum_payload_offset,
	get_enum_size,
	get_field_has_offset,
	get_field_offset,
	get_field_offset_of_fields,
	get_struct_size,
	get_type_size,
	layout_fields,
	layout_header_size,
} from "./struct_layout.ts";

/**
 * Whether a declaration's initializer is a non-`mv` FIELD ACCESS — a shallow
 * struct borrow (`diff.changes`, the checker-hoisted `_param_N` temp for a
 * struct call arg). The struct bytes are copied but any embedded buffer data
 * belongs to the owner, so the declaration must NOT be destroyed at scope
 * exit / return (mirrors the C backend's is_destructured_field_access).
 *
 * A stamped `_recv_N` BORROW-ACCESSOR carrier (the checker's receiver hoist
 * for `xs.at(i).text`, stamped at declaration build) joins it: the carrier
 * keeps the slot's alias and reclaims nothing — its scope-exit destroy would
 * free the aliased strings (or, worse, the copies a strdup'd carrier's view
 * return still points at) while the slot's owner reclaims them itself.
 */
export function is_field_struct_borrow(decl: { value?: unknown }): boolean {
	if ((decl as unknown as { borrow_accessor_carrier?: boolean }).borrow_accessor_carrier)
		return true;
	// A `case .ok(res)` payload binding copies the payload's words out of the
	// matched value, which keeps owning them (and frees them itself).
	if ((decl as unknown as { enum_payload_binding?: boolean }).enum_payload_binding) return true;
	if (!decl.value || typeof decl.value !== "object") return false;
	const value = decl.value as AccessNode & { is_moved?: boolean };
	if (is_generic_unwrap_chain(value)) {
		return (decl as { type?: { name?: string } }).type?.name !== "string";
	}
	return (
		value.node_type === "access" && value.access.node_type === "access_field" && !value.is_moved
	);
}

/**
 * Whether `decl` is the checker-hoisted `_recv_N` borrow-accessor carrier
 * (stamped at declaration build). Unlike `is_field_struct_borrow`, this is
 * true ONLY for the carrier — not for the `_param_N` shallow field-access
 * borrows — so the container-reclaim below runs exactly once per carrier.
 */
export function is_borrow_accessor_carrier_stamp(decl: { value?: unknown }): boolean {
	return (
		(decl as unknown as { borrow_accessor_carrier?: boolean }).borrow_accessor_carrier === true
	);
}

/**
 * An early exit's destroy walk (a `return`, a `!` propagation): a borrow
 * carrier is skipped as a field borrow there, so reclaim the containers its
 * load deep-copied first, as the scope-exit walk does. Returns whether `decl`
 * is a carrier (the caller then skips it).
 */
export function emit_borrow_carrier_exit_free(
	status: BuildStatus,
	decl: { name: string; value?: unknown },
): boolean {
	if (!is_borrow_accessor_carrier_stamp(decl)) return false;
	const carrier_struct = resolve_decl_struct(decl as never, status);
	if (carrier_struct) {
		emit_borrow_carrier_owned_free(status, carrier_struct.struct_type, decl.name);
	}
	return true;
}

/**
 * Reclaim the DEEP-COPIED container fields an expression-temp borrow-accessor
 * carrier owns. `load_T` deep-copies an element's `List`/`Buffer` fields
 * (`emit_load_deep_copy_fields`) so a BINDING's scope-exit destroy reclaims
 * them; the `_recv_N` carrier skips its destroy entirely (it must not free the
 * ALIASED string fields), so each expression use leaked the copied containers.
 * Free exactly the fields the load deep-copied — the same predicate — and only
 * those: plain strings and nested structs stay aliased/untouched (they were
 * not deep-copied, so freeing them would be an invalid free). Enum-with-data
 * fields ride the same gate the load's strdup arm used (enum_copy_is_deep) —
 * their copied payloads are freed here. Mirrors the C backend's
 * `emit_load_owned_copies_destroy`.
 */
export function emit_borrow_carrier_owned_free(
	status: BuildStatus,
	elem: StructNode,
	decl_name: string,
): void {
	let offset = 8; // VT prefix
	// Packed layout order (struct_packing.ts) keeps the unaligned cursor exact.
	for (const field of packed_own_fields(elem)) {
		const size = get_type_size(field.type, status);
		if (
			!field.type.is_ref &&
			!field.type.is_view &&
			!field.type.is_array &&
			!field.type.is_nullable &&
			field.type.name !== "string"
		) {
			// The Box clone the load created: reclaim it exactly as the
			// binding teardown would (destroy the pointee, free the wrapper) —
			// the pointer parks on the stack across the destroy call.
			const box_mono = box_field_mono(field.type, status);
			if (box_mono) {
				emit_var_address(status, "x0", decl_name);
				emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
				const skip = `.Lskip_bcc_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				emit_asm(status, `cbz x0, ${skip}\n`);
				emit_asm(status, `str x0, [sp, #-16]!\n`);
				emit_asm(status, `bl ${box_mono.name}_destroy\n`);
				emit_asm(status, `ldr x0, [sp], #16\n`);
				emit_free(status);
				emit_asm(status, `${skip}:\n`);
				offset += size;
				continue;
			}
			const field_struct = resolve_struct_type(field.type, status);
			if (field_struct && field_load_deep_copy(field_struct, status)) {
				emit_var_address(status, "x0", decl_name);
				emit_asm(status, `add x0, x0, #${offset}\n`);
				emit_asm(status, `bl ${field_struct.name}_destroy\n`);
				offset += size;
				continue;
			}
			// The enum payloads the load strdup'd: free them with the same
			// tag-guarded walk the struct destroy uses for enum fields.
			const field_enum = field.type.is_array
				? undefined
				: status.enums.find((e) => e.name === field.type.name && e.has_associated_data);
			if (field_enum && enum_copy_is_deep(field_enum, status)) {
				emit_var_address(status, "x0", decl_name);
				emit_asm(status, `add x0, x0, #${offset}\n`);
				emit_enum_payload_frees_at(status, field_enum.name, "x0");
			}
		}
		offset += size;
	}
}

/**
 * Record that a VALUE-struct local's `string` field now holds a heap-owned
 * value ("var.field"). See BuildStatus.heap_string_fields.
 */
export function record_heap_string_field(status: BuildStatus, var_name: string, field: string) {
	if (!status.heap_string_fields) status.heap_string_fields = new Set<string>();
	status.heap_string_fields.add(`${var_name}.${field}`);
}

/**
 * Drop a local's heap-string-field records — used when the struct's bytes
 * (and thus its string pointers) transfer to the caller, e.g. `return u`.
 */
export function clear_heap_string_fields(status: BuildStatus, var_name: string) {
	if (!status.heap_string_fields) return;
	const prefix = `${var_name}.`;
	for (const key of Array.from(status.heap_string_fields)) {
		if (key.startsWith(prefix)) status.heap_string_fields.delete(key);
	}
}

/**
 * Free every heap-owned string field recorded for `decl_name` (a VALUE-struct
 * local) and drop the records. Class locals are never recorded — their string
 * fields are unconditionally heap and freed by the destroy path. Called from
 * emit_destroy_for_decl and directly from cleanup loops that skip moved
 * declarations before reaching it.
 *
 * For a nullable struct local (`is_nullable`), the frees are guarded on the
 * companion `_has` flag: the null representation leaves the value bytes
 * uninitialized (a `return null` callee writes only the flag), so reading a
 * field pointer without the guard frees stale stack garbage. Mirrors the C
 * backend's `if (<name>_has)` auto-free guard.
 */
export function release_heap_string_fields(
	status: BuildStatus,
	decl_name: string,
	decl_type_name: string,
	is_nullable?: boolean,
) {
	if (!status.heap_string_fields?.size) return;
	const prefix = `${decl_name}.`;
	const fields = Array.from(status.heap_string_fields)
		.filter((k) => k.startsWith(prefix))
		.map((k) => k.slice(prefix.length));
	if (!fields.length) return;
	let skip_label: string | undefined;
	if (is_nullable) {
		const flag_off = status.stack_offsets?.get(has_flag_name(decl_name));
		if (flag_off !== undefined && flag_off >= 0) {
			skip_label = `.Lskip_rhs_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `ldr x0, [x29, #${flag_off}]\n`);
			emit_asm(status, `cbz x0, ${skip_label}\n`);
		}
	}
	for (const field of fields) {
		const offset = get_field_offset(decl_type_name, field, status);
		emit_var_address(status, "x0", decl_name);
		emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
		emit_free(status);
		status.heap_string_fields.delete(`${decl_name}.${field}`);
	}
	if (skip_label) {
		emit_asm(status, `${skip_label}:\n`);
	}
}

/**
 * Swap in a fresh scoped_declarations frame for a nested scope (if/while/
 * for/switch/match body), pushing the enclosing array onto
 * outer_scope_declarations so return-path cleanup can still reach it.
 * Also swaps in a COPY of stack_offsets: the map is keyed by NAME, so a
 * declaration inside the frame (e.g. a shadowing `var x`) would otherwise
 * permanently clobber the outer local's slot entry — reads after the frame
 * would resolve to the inner slot. Pair with exit_scope_frame.
 *
 * register_allocations gets the same copy-on-enter treatment (stage 3 of
 * the NIR allocator): a decl-site binding made inside the frame (a
 * same-named local in a sibling scope binds its own register at its
 * declare) must die with the frame — after the exit, reads resolve to the
 * enclosing binding or to the stack slot, never to the inner register.
 */
export function enter_scope_frame(status: BuildStatus): DeclarationNode[] {
	const old = status.scoped_declarations ?? [];
	if (!status.outer_scope_declarations) status.outer_scope_declarations = [];
	status.outer_scope_declarations.push(old);
	status.scoped_declarations = [];
	if (!status.stack_offsets_frames) status.stack_offsets_frames = [];
	status.stack_offsets_frames.push(status.stack_offsets ?? new Map());
	const enclosing_offsets = status.stack_offsets;
	status.stack_offsets = new Map(status.stack_offsets ?? []);
	share_scalar_reserve(enclosing_offsets, status.stack_offsets);
	if (!status.register_allocations_frames) status.register_allocations_frames = [];
	status.register_allocations_frames.push(status.register_allocations);
	status.register_allocations = status.register_allocations
		? new Map(status.register_allocations)
		: undefined;
	// trait_class_frames joins the copy-on-enter group: a trait-typed local
	// bound inside the frame must not leak its binding past the frame, and a
	// class-backed binding from an enclosing scope must stay visible inside.
	if (!status.trait_class_frames) status.trait_class_frames = [new Map()];
	status.trait_class_frames.push(
		new Map(status.trait_class_frames[status.trait_class_frames.length - 1]),
	);
	if (!status.ownership_frames) status.ownership_frames = [];
	const snapshot: OwnershipFrame = { sets: new Map(), maps: new Map() };
	for (const key of SET_TRACKERS) {
		const current = status[key];
		if (current) snapshot.sets.set(key, new Set(current));
	}
	for (const key of MAP_TRACKERS) {
		const current = status[key] as Map<string, unknown> | undefined;
		if (current) snapshot.maps.set(key, new Map(current));
	}
	status.ownership_frames.push(snapshot);
	return old;
}

/**
 * The name-keyed ownership trackers the scope-exit destroy reads by
 * `decl.name` — snapshotted per frame (see `BuildStatus.ownership_frames`).
 */
const SET_TRACKERS = [
	"moved",
	"heap_strings",
	"heap_array_vars",
	"stack_buffer_arrays",
	"heap_owned_string_arrays",
] as const satisfies readonly (keyof BuildStatus)[];
const MAP_TRACKERS = [
	"heap_class_arrays",
	"heap_nested_array_types",
	"heap_string_arrays",
	"heap_string_tuple_fields",
	"heap_struct_arrays",
	"owned_array_params",
	"mv_owns_flag",
] as const satisfies readonly (keyof BuildStatus)[];

/**
 * Put each name the exiting frame declared back to its state at frame entry
 * in every ownership tracker (absent → deleted).
 */
function restore_frame_ownership(status: BuildStatus, declared: DeclarationNode[]) {
	const snapshot = status.ownership_frames?.pop();
	if (!snapshot || declared.length === 0) return;
	for (const key of SET_TRACKERS) {
		const current = status[key];
		if (!current) continue;
		const before = snapshot.sets.get(key);
		for (const decl of declared) {
			if (before?.has(decl.name)) current.add(decl.name);
			else current.delete(decl.name);
		}
	}
	for (const key of MAP_TRACKERS) {
		const current = status[key] as Map<string, unknown> | undefined;
		if (!current) continue;
		const before = snapshot.maps.get(key);
		for (const decl of declared) {
			const prior = before?.get(decl.name);
			if (prior !== undefined) current.set(decl.name, prior);
			else current.delete(decl.name);
		}
	}
}

/**
 * A declaration that shadows a name bound in an enclosing frame starts with
 * no ownership entries: the outer binding's (`heap_strings` membership, …)
 * would otherwise classify the new local by the outer one's type. The frame
 * snapshot restores the outer entries when the inner frame exits.
 */
export function forget_shadowed_ownership(status: BuildStatus, name: string) {
	const shadows = status.outer_scope_declarations?.some((frame) =>
		frame.some((decl) => decl.name === name),
	);
	if (!shadows) return;
	for (const key of SET_TRACKERS) status[key]?.delete(name);
	for (const key of MAP_TRACKERS) {
		(status[key] as Map<string, unknown> | undefined)?.delete(name);
	}
}

/** Restore the enclosing scoped_declarations frame (enter_scope_frame's pair). */
export function exit_scope_frame(status: BuildStatus, old: DeclarationNode[]) {
	restore_frame_ownership(status, status.scoped_declarations ?? []);
	status.outer_scope_declarations?.pop();
	status.scoped_declarations = old;
	status.trait_class_frames?.pop();
	const saved_offsets = status.stack_offsets_frames?.pop();
	if (saved_offsets) {
		share_scalar_reserve(status.stack_offsets, saved_offsets);
		status.stack_offsets = saved_offsets;
	}
	const saved_allocs = status.register_allocations_frames?.pop();
	status.register_allocations = saved_allocs;
}

/**
 * Reclaim a freshly-built OWNED call result sitting in the result registers —
 * the `while` POST-STATEMENT (update) position, where the value is created and
 * discarded in the same expression and nothing else can have moved it:
 *
 * - `string` (non-view): the fat pair's ptr half is in x0 — free it.
 * - class instance: the heap pointer is in x0 — `<T>_destroy`, then free
 *   (the pointer parks on the stack across the destroy call).
 * - owning value struct: the call landed the blob in its `_call_ret_N` sret
 *   temp with the slot ADDRESS in x0 — `<T>_destroy` walks it in place; the
 *   stack temp itself needs no free.
 *
 * Mirrors the C backend's statement-expression capture in
 * build_while_loop_node and the checker's bare-statement `_disc_N` hoist
 * (which cannot run in the update position — the update must re-evaluate per
 * iteration). Clears last_result_is_heap: the value was consumed here.
 */
export function emit_discarded_owned_result_free(status: BuildStatus, type: Type) {
	const resolved_name = resolve_struct_name(type.name, type.type_args, status);
	const struct_type = is_struct_type(resolved_name, status) || is_struct_type(type.name, status);
	if (type.name === "string") {
		emit_free(status);
	} else if (struct_type?.is_class) {
		// Null-guard the pointer (a nullable class result may be 0).
		const skip = `.Lskip_upd_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		emit_asm(status, `cbz x0, ${skip}\n`);
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		emit_asm(status, `bl ${resolved_name}_destroy\n`);
		emit_asm(status, `ldr x0, [sp], #16\n`);
		emit_free(status);
		emit_asm(status, `${skip}:\n`);
	} else if (struct_type) {
		emit_asm(status, `bl ${resolved_name}_destroy\n`);
	}
	status.last_result_is_heap = false;
}

/** Every declaration frame a `return` must clean: enclosing scopes first,
 *  the current (innermost) frame last — matching fall-through cleanup order. */
export function all_scope_frames(status: BuildStatus): DeclarationNode[][] {
	return [...(status.outer_scope_declarations ?? []), status.scoped_declarations ?? []];
}

/**
 * Record a trait-typed local's concrete storage in the CURRENT scope frame
 * (`name → trait` for class-backed pointer storage, `null` for inline
 * value-struct storage). Scope-keyed, unlike the body-global name map this
 * replaces: a binding written here dies with the frame, so a same-named
 * variable in a sibling or shadowing scope can never inherit it (a stale
 * entry used to make dispatch dereference an inline struct's first field
 * as a vtable pointer — silent runtime corruption).
 */
export function set_trait_class_local(status: BuildStatus, name: string, trait: string | null) {
	if (!status.trait_class_frames) status.trait_class_frames = [new Map()];
	status.trait_class_frames[status.trait_class_frames.length - 1].set(name, trait);
}

/**
 * The trait shim backing `name`'s current binding, or undefined when the
 * name is unbound or bound to non-class-backed storage. Copy-on-enter
 * frames mean the innermost frame already carries every enclosing scope's
 * bindings, so a single lookup suffices.
 */
export function trait_class_for(status: BuildStatus, name: string): string | undefined {
	const frames = status.trait_class_frames;
	const trait = frames?.[frames.length - 1]?.get(name);
	if (typeof trait === "string") return trait;
	// A root-scope trait handle's binding outlives every body frame
	// (trait_class_frames is reset per function), so fall back to the
	// body-global map. Without this, dispatch from a non-main function
	// treated `&symbol` as the instance (BUGS.md #5).
	return status.trait_class_globals?.get(name);
}

export function mark_heap_string(status: BuildStatus, name: string) {
	if (!status.heap_strings) status.heap_strings = new Set<string>();
	status.heap_strings.add(name);
	if (status.heap_cleanup_stack?.length) {
		status.heap_cleanup_stack[status.heap_cleanup_stack.length - 1].heap_strings.add(name);
	}
	// A frame-local owning string carries a runtime "moved" flag (0 = owns,
	// 1 = moved out) — the same conditional-move contract as an owning mv
	// value struct's flag. A `return <local>` inside a branch transfers
	// ownership to the caller ONLY on that path; the flag lets every other
	// exit (sibling returns, break/continue) still reclaim the heap copy
	// instead of the static moved-set skipping it forever (the leak: a local
	// owning string conditionally returned leaked its allocation on the
	// not-moved paths). Globals (no return label) have no return path.
	if (status.function_return_label && !status.mv_owns_flag?.has(name)) {
		const flag_offset = allocate_stack_space(status, 8, 8);
		emit_asm(status, `str xzr, [x29, #${flag_offset}]\n`);
		if (!status.mv_owns_flag) status.mv_owns_flag = new Map();
		status.mv_owns_flag.set(name, flag_offset);
	}
}

/**
 * The runtime "owns heap" flag for a `string` local whose slot starts
 * NON-heap — a rodata literal init or a borrowed pair init. Allocates the
 * 8-byte frame word, zero-initializes it (AT THE DECLARATION — the zero must
 * dominate every read, so a loop body that re-reads it per iteration keeps
 * iteration 1's store), and records it.
 *
 * The flag flips to 1 at the first store that establishes heap ownership:
 * a direct assignment that records heap_strings (and the match/if/switch
 * join store), or a definite wholesale `target = …` through a `ref` param at
 * a call site (the capture site sets it after the call — the store strdup's
 * non-heap RHS, so the slot owns heap from then on). The READER is the
 * ref-call displaced-pair free: a literal-initialized slot passed as a
 * `ref string` arg in a LOOP displaces rodata on iteration 1 (flag 0 — must
 * not free) and the callee's heap pair from iteration 2 on (flag 1 — must
 * free); a static record cannot see iterations, the flag can. (A callee whose
 * store is only conditional is NOT vouched — no heap record, no flag flip —
 * so a skipped store can never make the caller free the still-live pair; a
 * store that does happen there leaks, the deliberate sound posture.)
 */
export function alloc_string_owns_flag(status: BuildStatus, name: string) {
	if (status.string_owns_flags?.has(name)) return;
	const flag_offset = allocate_stack_space(status, 8, 8);
	emit_asm(status, `str xzr, [x29, #${flag_offset}]\n`);
	if (!status.string_owns_flags) status.string_owns_flags = new Map();
	status.string_owns_flags.set(name, flag_offset);
}

/** Set the string owns-flag to 1 (the slot now owns heap). No-op when the
 *  local has no flag (heap-at-birth slots need none — their record already
 *  vouches unconditionally). x9 is parked across the set: it may be live at
 *  assignment-store sites (the same hazard mark_local_moved_flag guards). */
export function mark_string_owns_flag(status: BuildStatus, name: string) {
	const flag = status.string_owns_flags?.get(name);
	if (flag === undefined) return;
	emit_asm(status, `str x9, [sp, #-16]!\n`);
	emit_asm(status, `mov x9, #1\n`);
	emit_asm(status, `str x9, [x29, #${flag}]\n`);
	emit_asm(status, `ldr x9, [sp], #16\n`);
}

export function anchor_heap_pointer(
	status: BuildStatus,
	var_name?: string,
	frame_index?: number,
	is_nullable?: boolean,
): number {
	const offset = allocate_stack_space(status, 8, 8);
	emit_asm(status, `str x0, [x29, #${offset}]\n`);
	if (status.heap_cleanup_stack?.length) {
		// By default a fresh anchor belongs to the current scope. But when
		// reassigning a variable declared in an outer scope (e.g. inside a loop
		// body), the new instance must live as long as the variable — so anchor
		// it in the variable's declaration frame, not the loop-body frame, or it
		// would be freed each iteration and leave the variable dangling.
		const frame =
			frame_index !== undefined && frame_index < status.heap_cleanup_stack.length
				? status.heap_cleanup_stack[frame_index]
				: status.heap_cleanup_stack[status.heap_cleanup_stack.length - 1];
		frame.heap_slots.push({ offset, var_name, is_nullable });
	}
	return offset;
}

/**
 * Register a trait array's element SLOT (frame offset) as its own anchor:
 * scope/return/break exit destroys (through `<Trait>_destroy`) and frees
 * the handle the slot holds at that point, so a `.set` that replaced the
 * handle is reclaimed instead of the literal's original one.
 */
export function anchor_trait_array_slot(
	status: BuildStatus,
	offset: number,
	var_name: string,
	trait_name: string,
) {
	const frame = status.heap_cleanup_stack?.[status.heap_cleanup_stack.length - 1];
	frame?.heap_slots.push({ offset, var_name, destroy_type: trait_name });
}

export function emit_heap_slots_cleanup_for_return(status: BuildStatus) {
	// Owned match-scrutinee temps the return jumps past (see exit_reclaims):
	// every return path calls this after saving its value.
	for (const reclaim of status.exit_reclaims ?? []) {
		if (reclaim.owner !== status.function_return_label) continue;
		if (reclaim.match && status.return_skip_matches?.has(reclaim.match)) continue;
		reclaim.emit();
	}
	const moved = status.moved ?? new Set<string>();
	// `for ref x of strings` items: a return inside the loop body skips the
	// writeback, so an owned pair stored mid-iteration (owns-flag set) has no
	// consumer — free it under the flag. Registrations live exactly while the
	// item's loop body builds, so returns outside never see the slot.
	if (status.ref_item_flag_offsets?.size) {
		for (const [item_name, flag_offset] of status.ref_item_flag_offsets) {
			const skip = `.Lskip_rfit_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `ldr x0, [x29, #${flag_offset}]\n`);
			emit_asm(status, `cbz x0, ${skip}\n`);
			emit_var_load(status, "x0", item_name, 8);
			emit_free(status);
			emit_asm(status, `${skip}:\n`);
		}
	}
	for (const scope of status.heap_cleanup_stack ?? []) {
		for (const slot of scope.heap_slots) {
			if (slot.var_name && moved.has(slot.var_name)) continue;
			free_anchor_slot(status, slot);
		}
	}
}

export function find_anchor_slot(status: BuildStatus, var_name: string) {
	for (const scope of status.heap_cleanup_stack ?? []) {
		for (const slot of scope.heap_slots) {
			if (slot.var_name === var_name) return slot.offset;
		}
	}
	return undefined;
}

/**
 * Defer reclamation of a class instance being replaced by reassignment. The
 * instance's anchor slot is disowned (so the variable now resolves to the new
 * instance) and tagged with its type, so that at scope/return/break exit the
 * type's `#destroy` and field destroys run before the instance is freed. This
 * keeps borrows of the old instance's fields valid until the scope ends.
 *
 * Returns the index (in heap_cleanup_stack) of the frame the old slot lived
 * in — i.e. the variable's declaration frame — so the caller can anchor the
 * replacement there. Returns undefined if the old value wasn't anchored (caller
 * should fall back to eager cleanup).
 */
export function defer_anchor_destroy(
	status: BuildStatus,
	var_name: string,
	type_name: string,
	type_args?: Type[],
): number | undefined {
	for (let f = 0; f < (status.heap_cleanup_stack?.length ?? 0); f++) {
		const scope = status.heap_cleanup_stack![f];
		for (let i = scope.heap_slots.length - 1; i >= 0; i--) {
			const slot = scope.heap_slots[i];
			if (slot.var_name === var_name) {
				slot.var_name = undefined;
				slot.destroy_type = type_name;
				slot.destroy_type_args = type_args;
				return f;
			}
		}
	}
	return undefined;
}

/**
 * Find the anchor slot currently owned by `var_name`, remove it from the
 * cleanup stack (so it is NOT freed at scope exit), and return its stack
 * offset. Used for eager reclamation: the caller emits runtime code to
 * destroy+free the instance now (via the variable), so the slot must not be
 * freed again at exit. Returns undefined if the variable has no anchor.
 */
export function consume_anchor_slot(status: BuildStatus, var_name: string): number | undefined {
	for (let f = 0; f < (status.heap_cleanup_stack?.length ?? 0); f++) {
		const scope = status.heap_cleanup_stack![f];
		for (let i = scope.heap_slots.length - 1; i >= 0; i--) {
			if (scope.heap_slots[i].var_name === var_name) {
				const offset = scope.heap_slots[i].offset;
				scope.heap_slots.splice(i, 1);
				return offset;
			}
		}
	}
	return undefined;
}

/**
 * Flag the anchor slot currently owned by `var_name` to run the type's
 * `#destroy` (and field destroys) when the slot is freed at scope exit. Used
 * when an object-level alias — which is NOT tracked via scoped_declarations —
 * is reassigned to a fresh instance it now owns: without this, the anchored
 * instance would be freed at exit without its destructor running. (For regular
 * owners this is unnecessary: their #destroy runs via scoped_declarations, so
 * their live anchor slot carries no destroy_type.)
 */
export function mark_anchor_destroy(
	status: BuildStatus,
	var_name: string,
	type_name: string,
	type_args?: Type[],
) {
	for (let f = (status.heap_cleanup_stack?.length ?? 0) - 1; f >= 0; f--) {
		const scope = status.heap_cleanup_stack![f];
		for (let i = scope.heap_slots.length - 1; i >= 0; i--) {
			if (scope.heap_slots[i].var_name === var_name) {
				scope.heap_slots[i].destroy_type = type_name;
				scope.heap_slots[i].destroy_type_args = type_args;
				return;
			}
		}
	}
}

/**
 * Emit `#destroy` + field destroys for a class/struct instance whose pointer
 * lives in an anchor slot (offset from x29), reading the base pointer from the
 * slot rather than a named variable. Does NOT free the instance itself — the
 * caller frees the slot. Mirrors the field-destroy logic in emit_field_destroys
 * but for anonymous (disowned) anchor slots.
 */
export function emit_destroy_for_anchor_slot(
	status: BuildStatus,
	offset: number,
	type_name: string,
	type_args?: Type[],
	is_nullable?: boolean,
) {
	const resolved_name = resolve_struct_name(type_name, type_args, status);
	const struct_type = is_struct_type(resolved_name, status) || is_struct_type(type_name, status);
	// A trait-typed anchor (a trait-typed class local): dispatch destroy
	// through the trait's `<Trait>_destroy` shim, which reads the destroy slot
	// from the instance's vtable. The concrete type at runtime may differ from
	// the initializer's (after a reassignment), so destroy must dispatch
	// polymorphically rather than call a fixed concrete fn. The shim
	// dereferences obj, so guard a nullable slot. Does NOT free — the caller
	// frees the slot (mirroring the struct path below).
	if (!struct_type && status.traits.find((t) => t.name === type_name)) {
		let skip_label: string | undefined;
		if (is_nullable) {
			emit_asm(status, `ldr x0, [x29, #${offset}]\n`);
			skip_label = `.Lskip_na_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `cbz x0, ${skip_label}\n`);
		}
		emit_asm(status, `ldr x0, [x29, #${offset}]\n`);
		emit_asm(status, `bl ${type_name}_destroy\n`);
		if (skip_label) {
			emit_asm(status, `${skip_label}:\n`);
		}
		return;
	}
	if (!struct_type) return;
	// Guard the destroy + field-destroy sequence for nullable instances — the
	// slot may hold 0 (null), which owns nothing and must not be dereferenced.
	let skip_label: string | undefined;
	if (is_nullable && struct_type.is_class) {
		emit_asm(status, `ldr x0, [x29, #${offset}]\n`);
		skip_label = `.Lskip_na_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		emit_asm(status, `cbz x0, ${skip_label}\n`);
	}
	if (has_destroy(struct_type)) {
		emit_asm(status, `ldr x0, [x29, #${offset}]\n`);
		emit_asm(status, `bl ${resolved_name}_destroy\n`);
	}
	emit_field_destroys_from_slot(status, struct_type, offset);
	if (skip_label) {
		emit_asm(status, `${skip_label}:\n`);
	}
}

/**
 * Load the address of the sub-object at accumulated offset `acc` from the
 * object rooted at frame slot `root_slot` into x0. A CLASS root is a pointer
 * stored in the slot; a VALUE-struct root is inline AT the slot. Nested
 * value-struct fields keep accumulating offsets from that single base — they
 * are never re-addressed as if each nested field had its own frame slot. (The
 * old bug loaded `[x29, root_slot + field_offset]` for a heap class's inline
 * `List` field, feeding a garbage buffer header to the destroy loop.)
 */
function emit_slot_base(
	status: BuildStatus,
	root_slot: number,
	root_is_class: boolean,
	acc: number,
) {
	if (root_is_class) {
		emit_asm(status, `ldr x0, [x29, #${root_slot}]\n`);
	} else {
		emit_asm(status, `add x0, x29, #${root_slot}\n`);
	}
	if (acc !== 0) emit_asm(status, `add x0, x0, #${acc}\n`);
}

function emit_field_destroys_from_slot(
	status: BuildStatus,
	struct_type: StructNode,
	base_offset: number,
) {
	emit_field_destroys_at(status, struct_type, base_offset, 0, !!struct_type.is_class);
}

/** Free the class instance whose pointer is in x0 (an `Array<Class>` slot —
 *  a `Box<T>`, say): run `<Class>_destroy` for its owned fields, then free
 *  the instance. A null slot is skipped. */
function emit_class_element_free(status: BuildStatus, class_name: string | undefined): void {
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const skip = `.Lcef_skip_${id}`;
	emit_asm(status, `cbz x0, ${skip}\n`);
	if (class_name) {
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		emit_asm(status, `bl ${class_name}_destroy\n`);
		emit_asm(status, `ldr x0, [sp], #16\n`);
	}
	emit_free(status);
	emit_asm(status, `${skip}:\n`);
}

/** The class mono an array's element type names, if the element is a class. */
function class_element_name(
	type: { name?: string; type_args?: Type[] } | undefined,
	status: BuildStatus,
): string | undefined {
	if (!type?.name) return undefined;
	const resolved = resolve_struct_name(type.name, type.type_args, status);
	const st =
		structs_named(status.structs, resolved).find((x) => x.is_class) ??
		structs_named(status.structs, type.name).find((x) => x.is_class);
	return st?.name;
}

/**
 * Free the heap `Array<T>` buffer whose pointer is in x0 (a class / OWNING
 * struct field — the sole owner; a plain struct cannot hold one). Owned
 * elements go first: each string slot's bytes (16-byte stride, data at
 * buffer + 8, count at [buffer]) and each class element. A NULL buffer is
 * skipped. x19/x20 are saved around the walk.
 */
export function emit_heap_array_buffer_free(status: BuildStatus, type: Type): void {
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const skip = `.Lhaf_skip_${id}`;
	emit_asm(status, `cbz x0, ${skip}\n`);
	const elem_is_string = type.name === "string" && !type.elem;
	const elem_is_class =
		!type.elem && !!structs_named(status.structs, type.name).find((st) => st.is_class);
	// Owning value-struct elements (mv string fields, …): destroy each in
	// place before the buffer goes.
	const elem_struct = type.elem
		? undefined
		: structs_named(status.structs, type.name).find(
				(st) =>
					!st.is_simple_type && !st.is_class && !st.is_generic && struct_needs_destroy(st, status),
			);
	if (elem_struct) {
		const elem_size = get_struct_size(elem_struct.name, status);
		const loop = `.Lhaf_sloop_${id}`;
		const done = `.Lhaf_sdone_${id}`;
		emit_asm(status, `stp x19, x20, [sp, #-16]!\n`);
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		emit_asm(status, `ldr x20, [x0]\n`);
		emit_asm(status, `add x19, x0, #8\n`);
		emit_asm(status, `${loop}:\n`);
		emit_asm(status, `cbz x20, ${done}\n`);
		emit_destroy_for_array_elem(
			status,
			elem_struct,
			() => {
				emit_asm(status, `mov x0, x19\n`);
			},
			0,
		);
		emit_asm(status, `add x19, x19, #${elem_size}\n`);
		emit_asm(status, `sub x20, x20, #1\n`);
		emit_asm(status, `b ${loop}\n`);
		emit_asm(status, `${done}:\n`);
		emit_asm(status, `ldr x0, [sp], #16\n`);
		emit_asm(status, `ldp x19, x20, [sp], #16\n`);
	}
	// Data-enum elements (an owning `mv enum`): free each slot's active-case
	// payloads in place before the buffer goes.
	const elem_enum = type.elem
		? undefined
		: status.enums.find((e) => e.name === type.name && e.has_associated_data);
	if (elem_enum) {
		const elem_size = get_enum_size(elem_enum.name, status);
		const loop = `.Lhaf_eloop_${id}`;
		const done = `.Lhaf_edone_${id}`;
		emit_asm(status, `stp x19, x20, [sp, #-16]!\n`);
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		emit_asm(status, `ldr x20, [x0]\n`);
		emit_asm(status, `add x19, x0, #8\n`);
		emit_asm(status, `${loop}:\n`);
		emit_asm(status, `cbz x20, ${done}\n`);
		emit_enum_payload_frees_at(status, elem_enum.name, "x19");
		emit_asm(status, `add x19, x19, #${elem_size}\n`);
		emit_asm(status, `sub x20, x20, #1\n`);
		emit_asm(status, `b ${loop}\n`);
		emit_asm(status, `${done}:\n`);
		emit_asm(status, `ldr x0, [sp], #16\n`);
		emit_asm(status, `ldp x19, x20, [sp], #16\n`);
	}
	// A nested array's slots are row buffers, each freed recursively.
	const elem_row = type.elem as Type | undefined;
	if (elem_is_string || elem_is_class || elem_row) {
		const stride = elem_is_string ? 16 : 8;
		const loop = `.Lhaf_loop_${id}`;
		const done = `.Lhaf_done_${id}`;
		emit_asm(status, `stp x19, x20, [sp, #-16]!\n`);
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		emit_asm(status, `ldr x20, [x0]\n`);
		emit_asm(status, `add x19, x0, #8\n`);
		emit_asm(status, `${loop}:\n`);
		emit_asm(status, `cbz x20, ${done}\n`);
		emit_asm(status, `ldr x0, [x19]\n`);
		if (elem_row) emit_heap_array_buffer_free(status, elem_row);
		else if (elem_is_class) emit_class_element_free(status, class_element_name(type, status));
		else emit_free(status);
		emit_asm(status, `add x19, x19, #${stride}\n`);
		emit_asm(status, `sub x20, x20, #1\n`);
		emit_asm(status, `b ${loop}\n`);
		emit_asm(status, `${done}:\n`);
		emit_asm(status, `ldr x0, [sp], #16\n`);
		emit_asm(status, `ldp x19, x20, [sp], #16\n`);
	}
	emit_free(status);
	emit_asm(status, `${skip}:\n`);
}

function emit_field_destroys_at(
	status: BuildStatus,
	struct_type: StructNode,
	root_slot: number,
	acc: number,
	root_is_class: boolean,
) {
	// A CLASS's trait-declared fields are owned (the ctor strdup's their string
	// defaults), so include them in the destroy. Value-struct trait fields stay
	// out: their defaults are borrowed rodata (mirroring the C backend).
	// Offsets always come from the full packed LAYOUT (own fields prefix the
	// trait tail), while the visited set keeps the class/own-only filter.
	const layout = layout_fields(struct_type, status);
	const fields =
		struct_type.is_class || owns_strings_uniformly(struct_type) ? layout : struct_type.fields;
	const header = layout_header_size(struct_type);
	for (const field of fields) {
		const offset = get_field_offset_of_fields(layout, field.name, status, header);
		const field_struct =
			is_struct_type(resolve_struct_name(field.type.name, field.type.type_args, status), status) ||
			is_struct_type(field.type.name, status);
		const field_acc = acc + offset;
		if (field.type.storage_kind === "heap_array" && !field.type.is_ref) {
			if (struct_type.is_class || struct_type.is_owning === true) {
				emit_slot_base(status, root_slot, root_is_class, field_acc);
				emit_asm(status, `ldr x0, [x0]\n`);
				emit_heap_array_buffer_free(status, field.type);
			}
			continue;
		}
		// An owned fixed `string[N]` field frees each element's bytes.
		const fixed_strings = owned_fixed_string_array_length(struct_type, field.type);
		if (fixed_strings > 0) {
			for (let i = 0; i < fixed_strings; i++) {
				emit_slot_base(status, root_slot, root_is_class, field_acc + i * 16);
				emit_asm(status, `ldr x0, [x0]\n`);
				emit_free_if_set(status);
			}
			continue;
		}
		if (is_trait_field_type(field.type, status)) {
			emit_slot_base(status, root_slot, root_is_class, field_acc);
			emit_asm(status, `ldr x0, [x0]\n`);
			emit_trait_handle_free(status, field.type.name);
			continue;
		}
		if (field.type.is_array && field_struct && !field_struct.is_class) {
			// A fixed-size array FIELD of value-struct elements: destroy each
			// element in place — the scalar arms below resolve the ELEMENT
			// struct by name and would treat the whole array as one element.
			const elem_size = get_struct_size(field_struct.name, status);
			const arr_len = field.type.length
				? parseInt((field.type.length as unknown as { value?: string }).value || "0")
				: 0;
			for (let i = 0; i < arr_len; i++) {
				emit_destroy_for_array_elem(
					status,
					field_struct,
					() => emit_slot_base(status, root_slot, root_is_class, field_acc),
					i * elem_size,
				);
			}
			continue;
		}
		if (field_struct) {
			if (field_struct.is_class && !field.type.is_ref) {
				emit_slot_base(status, root_slot, root_is_class, field_acc);
				emit_asm(status, `ldr x0, [x0]\n`);
				emit_asm(status, `str x0, [sp, #-16]!\n`);
				const label_id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const skip_label = `.Lskip_defer_${label_id}`;
				emit_asm(status, `cbz x0, ${skip_label}\n`);
				emit_asm(
					status,
					`bl ${resolve_struct_name(field_struct.name, field.type.type_args, status)}_destroy\n`,
				);
				emit_asm(status, `${skip_label}:\n`);
				emit_asm(status, `ldr x0, [sp], #16\n`);
				emit_free(status);
			} else if (has_destroy(field_struct)) {
				emit_slot_base(status, root_slot, root_is_class, field_acc);
				emit_asm(
					status,
					`bl ${resolve_struct_name(field_struct.name, field.type.type_args, status)}_destroy\n`,
				);
			}
			emit_field_destroys_at(status, field_struct, root_slot, field_acc, root_is_class);
		} else if (
			field.type.name === "string" &&
			!field.type.is_array &&
			!field.type.is_ref &&
			!field.type.is_view
		) {
			// A `string` field: free the pointer. Value-struct anchor slots hold
			// strdup'd strings (the Buffer store copied them); class anchor slots
			// hold always-heap fields (`_init` strdup's defaults, assignments
			// strdup non-heap RHS) — either way the slot owns the string. A
			// `view T` field is excluded: non-mv borrow, nothing to free.
			emit_slot_base(status, root_slot, root_is_class, field_acc);
			emit_asm(status, `ldr x0, [x0]\n`);
			emit_free(status);
		}
	}
}

/**
 * Reclaim the trait handle in x0 (B5 trait-typed field): skip a null handle,
 * else run `<Trait>_destroy` (the vtable-dispatched concrete destroy) and
 * free the box. Clobbers x0.
 */
export function emit_trait_handle_free(status: BuildStatus, trait_name: string) {
	const label_id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const skip_label = `.Lskip_trait_field_${label_id}`;
	emit_asm(status, `cbz x0, ${skip_label}\n`);
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	emit_asm(status, `bl ${trait_name}_destroy\n`);
	emit_asm(status, `ldr x0, [sp], #16\n`);
	emit_heap_free(status);
	emit_asm(status, `${skip_label}:\n`);
}

/**
 * Free an anchor slot, running its deferred destroy (if any) first.
 */
function free_anchor_slot(
	status: BuildStatus,
	slot: {
		offset: number;
		destroy_type?: string;
		destroy_type_args?: Type[];
		is_nullable?: boolean;
		var_name?: string;
	},
) {
	if (slot.destroy_type) {
		emit_destroy_for_anchor_slot(
			status,
			slot.offset,
			slot.destroy_type,
			slot.destroy_type_args,
			slot.is_nullable,
		);
	}
	// STRUCT_PLAN_3 B1 cutover: an Array<string> anchor's buffer carries
	// heap-owned fat-string slots — free them THROUGH the live base before
	// releasing the buffer (a buffer-first free leaves the slot walk reading
	// a freed block).
	if (slot.var_name !== undefined && status.heap_string_arrays?.has(slot.var_name)) {
		const len = Math.abs(status.heap_string_arrays.get(slot.var_name)!);
		for (let j = 0; j < len; j++) {
			emit_asm(status, `ldr x0, [x29, #${slot.offset}]\n`);
			emit_asm(status, `ldr x0, [x0, #${8 + j * 16}]\n`);
			const skip = `.Lskip_anchor_hsa_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `cbz x0, ${skip}\n`);
			emit_free(status);
			emit_asm(status, `${skip}:\n`);
		}
		status.heap_string_arrays.delete(slot.var_name);
	}
	emit_asm(status, `ldr x0, [x29, #${slot.offset}]\n`);
	emit_free(status);
}

export function track_struct_decl(
	status: BuildStatus,
	name: string,
	type_name: string,
	type_args?: Type[],
	is_nullable?: boolean,
	decl?: { name: string; value?: unknown },
) {
	if (status.heap_cleanup_stack?.length) {
		status.heap_cleanup_stack[status.heap_cleanup_stack.length - 1].struct_decls.push({
			name,
			type_name,
			type_args,
			is_nullable,
			decl,
		});
	}
}

export function resolve_struct_name(
	type_name: string,
	type_args?: Type[],
	status?: BuildStatus,
): string {
	if (type_args?.length) {
		const mono_name = mono_type_name(type_name, type_args);
		if (status && structs_named(status.structs, mono_name).at(0)) return mono_name;
	}
	return type_name;
}

/**
 * Free the owned payloads of an enum-with-data local (`var Result<string, E>
 * r`), tag-guarded: for every case carrying a string param, load the case
 * index, compare against the blob's tag word, and free the payload's ptr
 * half on match. A class/trait payload (an owned instance pointer — case
 * construction transfers ownership) is likewise reclaimed: `<T>_destroy`
 * (the trait shim dispatches polymorphically) then free. A mv-STRUCT payload
 * owns its heap state (case construction transferred it) — `<T>_destroy`
 * reclaims it (the user destroy's trailing walk or the auto-generated field
 * walk). Case construction strdups string args (always-heap), so freeing
 * here is safe. Callers must NOT run this for an enum local that was
 * RETURNED — its bytes (and payload ownership) transferred to the caller.
 */
export function emit_enum_payload_frees(
	status: BuildStatus,
	enum_name: string,
	decl_name: string,
	skip_cases?: Set<string>,
) {
	const enum_node = status.enums.find((e) => e.name === enum_name);
	if (!enum_node?.has_associated_data) return;
	emit_var_address(status, "x0", decl_name);
	emit_enum_payload_frees_at(status, enum_name, "x0", 0, skip_cases);
}

/**
 * Free the owned payloads of the enum-with-data blob at `[base_reg +
 * base_offset]` (same tag-guarded contract as emit_enum_payload_frees).
 * `skip_cases` names cases whose payloads were TRANSFERRED OUT (the
 * `try/catch` success arm) — the consumer owns them now.
 */
export function emit_enum_payload_frees_at(
	status: BuildStatus,
	enum_name: string,
	base_reg: string,
	base_offset = 0,
	skip_cases?: Set<string>,
) {
	const enum_node = status.enums.find((e) => e.name === enum_name);
	if (!enum_node?.has_associated_data) return;
	// A nested enum-with-data payload owns whatever ITS payloads own — it is
	// an aggregate slot walked recursively below (payload-free nested enums
	// make the recursion a no-op).
	const is_enum_payload = (p: { type: Type }): boolean =>
		!!p.type.name &&
		!p.type.is_array &&
		!p.type.is_ref &&
		!p.type.is_view &&
		!!(p.type.is_array
			? undefined
			: status.enums.find((e) => e.name === p.type.name && e.has_associated_data));
	const owning_cases = enum_node.cases.filter(
		(c) =>
			!skip_cases?.has(c.name) &&
			c.params.some(
				(p) =>
					p.type.name === "string" ||
					enum_payload_is_reference(p, status) ||
					!!enum_payload_destroy_struct(p, status) ||
					!!tuple_join_string_fields(p.type, status) ||
					is_enum_payload(p),
			),
	);
	if (!owning_cases.length) return;
	// Every call in the body clobbers all caller-saved registers — including
	// `base_reg` itself — so the base is spilled around each call and
	// reloaded from the stack afterward. Pre-call reads go through the
	// (still-live) base register.
	const tag_addr = base_offset ? `[${base_reg}, #${base_offset}]` : `[${base_reg}]`;
	for (const c of owning_cases) {
		for (const p of c.params) {
			const is_ref = enum_payload_is_reference(p, status);
			const p_struct = is_ref ? undefined : enum_payload_destroy_struct(p, status);
			const p_enum = is_ref || p_struct || !is_enum_payload(p) ? undefined : p.type.name;
			// Tag VALUE = declaration index (case monos carry the base tag).
			const case_index = c.tag_index ?? enum_node.cases.indexOf(c);
			const payload_off = get_enum_payload_offset(enum_name, c.name, p.name, status);
			// A tuple holding strings owns them: free each field's buffer.
			const tuple_strings = is_ref ? undefined : tuple_join_string_fields(p.type, status);
			if (tuple_strings && !p_struct && !p_enum) {
				for (const f of tuple_strings) {
					const at = base_offset + payload_off + get_field_offset(p.type.name!, f, status);
					const skip = `.Lskip_epf_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
					emit_asm(status, `ldr x9, ${tag_addr}\n`);
					emit_asm(status, `mov x10, #${case_index}\n`);
					emit_asm(status, `cmp x9, x10\n`);
					emit_asm(status, `b.ne ${skip}\n`);
					emit_asm(status, `ldr x13, [${base_reg}, #${at}]\n`);
					emit_asm(status, `str ${base_reg}, [sp, #-16]!\n`);
					emit_asm(status, `mov x0, x13\n`);
					emit_free(status);
					emit_asm(status, `ldr ${base_reg}, [sp], #16\n`);
					emit_asm(status, `${skip}:\n`);
				}
				continue;
			}
			if (p.type.name !== "string" && !is_ref && !p_struct && !p_enum) continue;
			const payload_addr = base_offset
				? `[${base_reg}, #${base_offset + payload_off}]`
				: `[${base_reg}, #${payload_off}]`;
			const skip = `.Lskip_epf_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `ldr x9, ${tag_addr}\n`);
			emit_asm(status, `mov x10, #${case_index}\n`);
			emit_asm(status, `cmp x9, x10\n`);
			emit_asm(status, `b.ne ${skip}\n`);
			// x13 parks the payload ptr so `base_reg` stays valid until its
			// spill (the caller may pass x0 as the base). A nested ENUM
			// payload must NOT be pre-loaded: the recursion needs the base
			// register intact to address the inline blob.
			if (!p_struct && !p_enum) {
				emit_asm(status, `ldr x13, ${payload_addr}\n`);
			}
			emit_asm(status, `str ${base_reg}, [sp, #-16]!\n`);
			if (is_ref) {
				// The destroy call clobbers every caller-saved register, x13
				// included — park the payload ptr too so the free after the
				// destroy releases the instance, not the stack base.
				emit_asm(status, `str x13, [sp, #-16]!\n`);
				emit_asm(status, `mov x0, x13\n`);
				emit_asm(status, `bl ${p.type.name}_destroy\n`);
				emit_asm(status, `ldr x0, [sp], #16\n`);
				emit_free(status);
			} else if (p_struct) {
				// A mv-STRUCT payload: x13 must hold the payload's ADDRESS (the
				// struct lives inline in the blob — `<T>_destroy` walks it in
				// place; the user destroy's trailing field walk or the
				// auto-generated walk reclaims every owned field).
				emit_asm(status, `add x13, ${base_reg}, #${base_offset + payload_off}\n`);
				emit_asm(status, `mov x0, x13\n`);
				emit_asm(status, `bl ${p_struct.name}_destroy\n`);
			} else if (p_enum) {
				// A nested ENUM-with-data payload: the blob lives inline — walk
				// it recursively at its payload offset (its own tag-guarded
				// payload frees run there).
				emit_asm(status, `add x13, ${base_reg}, #${base_offset + payload_off}\n`);
				emit_enum_payload_frees_at(status, p_enum, "x13", 0);
			} else {
				emit_asm(status, `mov x0, x13\n`);
				emit_free(status);
			}
			emit_asm(status, `ldr ${base_reg}, [sp], #16\n`);
			emit_asm(status, `${skip}:\n`);
		}
	}
}

/**
 * Take mv copies of the owned payloads of the enum-with-data blob at
 * `[base_reg + base_offset]` (tag-guarded, in place): each ACTIVE case's
 * string payload ptr half is strdup'd, and each ACTIVE case's mv-struct
 * payload with a `copy` story is deep-copied in place (`<T>_copy` with
 * sret == self — the copy reads each field before writing it). Used after an
 * enum blob is copied into a struct field — the blob's payload pointers/state
 * are shared with the source temp, which frees its own copies at scope exit;
 * the field must own independent copies. Reference payloads are NOT
 * duplicated: case construction transfers their ownership to the blob (and
 * an owning struct payload WITHOUT a copy story never arrives here — the
 * enum_copy_is_deep gate keeps such blobs off the copy paths).
 */
export function emit_enum_payload_strdups_at(
	status: BuildStatus,
	enum_name: string,
	base_reg: string,
	base_offset = 0,
) {
	const enum_node = status.enums.find((e) => e.name === enum_name);
	if (!enum_node?.has_associated_data) return;
	// The strdup call clobbers all caller-saved registers — including
	// `base_reg` — so the base is spilled around the call and reloaded
	// afterward (pre-call reads go through the still-live base register).
	const tag_addr = base_offset ? `[${base_reg}, #${base_offset}]` : `[${base_reg}]`;
	for (const c of enum_node.cases) {
		for (const p of c.params) {
			const is_ref = enum_payload_is_reference(p, status);
			const p_struct = is_ref ? undefined : enum_payload_deep_copy_struct(p, status);
			// Tag VALUE = declaration index (case monos carry the base tag).
			const case_index = c.tag_index ?? enum_node.cases.indexOf(c);
			const payload_off = get_enum_payload_offset(enum_name, c.name, p.name, status);
			// A tuple holding strings: the copy owns its own buffers.
			const tuple_strings = is_ref ? undefined : tuple_join_string_fields(p.type, status);
			if (tuple_strings && !p_struct) {
				for (const f of tuple_strings) {
					const at = base_offset + payload_off + get_field_offset(p.type.name!, f, status);
					const skip = `.Lskip_eps_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
					emit_asm(status, `ldr x9, ${tag_addr}\n`);
					emit_asm(status, `mov x10, #${case_index}\n`);
					emit_asm(status, `cmp x9, x10\n`);
					emit_asm(status, `b.ne ${skip}\n`);
					emit_asm(status, `str ${base_reg}, [sp, #-16]!\n`);
					emit_asm(status, `ldp x0, x1, [${base_reg}, #${at}]\n`);
					emit_strdup(status);
					emit_asm(status, `mov x13, x0\n`);
					emit_asm(status, `ldr ${base_reg}, [sp], #16\n`);
					emit_asm(status, `str x13, [${base_reg}, #${at}]\n`);
					emit_asm(status, `${skip}:\n`);
				}
				continue;
			}
			const p_enum = enum_payload_enum(p, status);
			if (p_enum) {
				const skip = `.Lskip_eps_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				emit_asm(status, `ldr x9, ${tag_addr}\n`);
				emit_asm(status, `mov x10, #${case_index}\n`);
				emit_asm(status, `cmp x9, x10\n`);
				emit_asm(status, `b.ne ${skip}\n`);
				emit_enum_payload_strdups_at(status, p_enum.name, base_reg, base_offset + payload_off);
				emit_asm(status, `${skip}:\n`);
				continue;
			}
			if ((p.type.name !== "string" || is_ref) && !p_struct) continue;
			const payload_addr = base_offset
				? `[${base_reg}, #${base_offset + payload_off}]`
				: `[${base_reg}, #${payload_off}]`;
			const skip = `.Lskip_eps_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `ldr x9, ${tag_addr}\n`);
			emit_asm(status, `mov x10, #${case_index}\n`);
			emit_asm(status, `cmp x9, x10\n`);
			emit_asm(status, `b.ne ${skip}\n`);
			emit_asm(status, `str ${base_reg}, [sp, #-16]!\n`);
			if (p_struct) {
				// Deep-copy the payload in place: x13 = the payload's ADDRESS,
				// sret (x8) = self = x13 — `<T>_copy` reads each field before
				// its result write, so overlapping is safe.
				emit_asm(status, `add x13, ${base_reg}, #${base_offset + payload_off}\n`);
				emit_asm(status, `mov x8, x13\n`);
				emit_asm(status, `mov x0, x13\n`);
				emit_asm(status, `bl ${p_struct.name}_copy\n`);
			} else {
				emit_asm(status, `ldr x13, ${payload_addr}\n`);
				emit_asm(status, `ldr x1, [${base_reg}, #${(base_offset || 0) + payload_off + 8}]\n`);
				emit_asm(status, `mov x0, x13\n`);
				emit_strdup(status);
				// Park the strdup'd copy (x0) before reloading the base — the pop
				// would otherwise clobber the result.
				emit_asm(status, `mov x13, x0\n`);
				emit_asm(status, `ldr ${base_reg}, [sp], #16\n`);
				emit_asm(status, `str x13, ${payload_addr}\n`);
				emit_asm(status, `${skip}:\n`);
				continue;
			}
			emit_asm(status, `ldr ${base_reg}, [sp], #16\n`);
			emit_asm(status, `${skip}:\n`);
		}
	}
}

/** Whether an enum case param is a class/trait REFERENCE payload (an owned
 *  instance pointer — see build_enum_node on C). */
function enum_payload_is_reference(p: { type: Type }, status: BuildStatus): boolean {
	if (!p.type.name || p.type.is_array) return false;
	const struct = structs_named(status.structs, p.type.name).at(0);
	if (struct?.is_class) return true;
	return !!status.traits.find((t) => t.name === p.type.name);
}

export function is_struct_type(type_name: string, status: BuildStatus): StructNode | undefined {
	return structs_named(status.structs, type_name).find((s) => !s.is_simple_type);
}

/**
 * B1 cutover: scope-exit heap-string-field record handling for one
 * declaration. An OWNING struct's records are DROPPED, not freed — the
 * destroy walk below frees ALL its string fields unconditionally (they are
 * uniformly heap: the ctor strdup'd the seed, stores strdup non-heap RHS),
 * so freeing the records first would double-free. A MOVED-out mv struct
 * keeps the release: the container's store_T deep-copied the strings, so the
 * donor's own heap copies must be reclaimed even though the destroy walk is
 * skipped. Non-mv decls keep the per-assignment record release.
 */
function release_records_for_scope_exit(
	status: BuildStatus,
	decl: {
		name: string;
		type: { name: string; type_args?: Type[]; is_nullable?: boolean };
		value?: any;
	},
	moved: Set<string>,
) {
	const struct_type = resolve_decl_struct(decl, status)?.struct_type;
	const mv =
		struct_type?.is_owning === true &&
		!struct_type.name.startsWith("_Tuple_") &&
		!struct_type.name.startsWith("_Anon_");
	if (mv && !moved.has(decl.name)) {
		drop_heap_string_field_records(status, decl.name);
		return;
	}
	release_heap_string_fields(status, decl.name, decl.type.name, decl.type.is_nullable);
}

/**
 * Scope-exit / return cleanup for a declaration that the build-time `moved`
 * set says was moved out. For an owning `mv` value-struct local the move may
 * be CONDITIONAL (inside a branch/loop): the local still owns its value on the
 * path that skips the move, so the destroy is guarded on the local's runtime
 * "moved" flag (0 = owns, 1 = moved out). On the not-moved path the struct's
 * string fields (the `#init`-strdup'd default included) are freed; on the
 * moved path the callee already reclaimed them and the guard skips. Without a
 * flag (params, temporaries, non-owning structs) the records are released as
 * before.
 */
export function emit_moved_local_cleanup(
	status: BuildStatus,
	decl: {
		name: string;
		transferred_to_outer?: boolean;
		type: {
			name: string;
			type_args?: Type[];
			is_nullable?: boolean;
			is_array?: boolean;
			elem?: unknown;
			length?: BaseNode;
		};
	},
) {
	// A nested-array row BORROWS the inner buffer the outer array owns.
	if (decl.transferred_to_outer) return;
	// A NESTED-array local is a heap outer-buffer POINTER: a move transfers
	// it wholesale, so nothing is released here (the receiving owner's
	// recursive row walk reclaims the rows exactly once).
	if (decl.type.is_array && decl.type.elem) return;
	// A fixed-size array LOCAL of value-struct elements: its elements' owned
	// fields stay the ROW's own even when the row was transferred — the
	// receiving field's ctor copy DETACHES (strdups owning elements' string
	// fields, the uniform-heap convention), so the transferred bytes are
	// copies and the row must still reclaim its originals. Same "release even
	// when moved" contract as a moved mv-struct's heap string fields (the
	// release_records step below emit_destroy_for_decl).
	if (decl.type.is_array && decl.type.length) {
		emit_fixed_array_local_destroys(status, decl as DeclarationNode);
		return;
	}
	// A func local with an owned flag: the move cleared the flag at run
	// time, and the local may since have been given a closure it owns (in a
	// nested block or a loop), so the flag decides.
	if (
		decl.type.name === "func" &&
		status.stack_offsets?.get(closure_owned_slot(decl.name)) !== undefined
	) {
		const had = !!status.moved?.has(decl.name);
		status.moved?.delete(decl.name);
		emit_destroy_for_decl(status, decl.name, "func");
		if (had) status.moved?.add(decl.name);
		return;
	}
	const owns_flag = status.mv_owns_flag?.get(decl.name);
	// A plain owning `string` local: the same conditional-move contract as
	// the mv-struct arm below. A `return <local>` inside a branch sets the
	// runtime flag; the guarded free here reclaims the heap copy only on
	// paths that did NOT execute that return (the moved path transfers
	// ownership to the caller — flag 1 skips).
	if (
		owns_flag !== undefined &&
		decl.type.name === "string" &&
		!decl.type.is_array &&
		status.heap_strings?.has(decl.name)
	) {
		const skip = `.Lskip_mvowns_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		emit_asm(status, `ldr x9, [x29, #${owns_flag}]\n`);
		emit_asm(status, `cbnz x9, ${skip}\n`);
		emit_decl_buffer_free(status, decl.name);
		emit_asm(status, `${skip}:\n`);
		return;
	}
	const resolved = resolve_decl_struct(decl, status);
	if (resolved && nullable_struct_flag(status, decl.name) !== undefined) {
		const had = !!status.moved?.delete(decl.name);
		emit_destroy_for_decl(
			status,
			decl.name,
			resolved.type_name,
			undefined,
			resolved.type_args,
			true,
		);
		if (had) status.moved?.add(decl.name);
		return;
	}
	if (
		owns_flag !== undefined &&
		resolved?.struct_type.is_owning === true &&
		!resolved.struct_type.name.startsWith("_Tuple_") &&
		!resolved.struct_type.name.startsWith("_Anon_")
	) {
		const skip = `.Lskip_mvowns_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		emit_asm(status, `ldr x9, [x29, #${owns_flag}]\n`);
		emit_asm(status, `cbnz x9, ${skip}\n`);
		const had = !!status.moved?.has(decl.name);
		status.moved?.delete(decl.name);
		emit_destroy_for_decl(
			status,
			decl.name,
			resolved.type_name,
			undefined,
			resolved.type_args,
			decl.type.is_nullable,
		);
		if (had) status.moved?.add(decl.name);
		emit_asm(status, `${skip}:\n`);
		return;
	}
	release_heap_string_fields(status, decl.name, decl.type.name, decl.type.is_nullable);
}

/**
 * Emit the recursive reclaim for a NESTED array buffer's ROWS. On entry x0
 * holds the heap buffer pointer (length word at [x0], row-pointer slots at
 * [x0 + 8...]). For each row: free its OWNED contents first — a deeper
 * nesting recurses, a `string` innermost level frees every slot's ptr half,
 * an owning value struct runs its `#destroy` + field destroys per element —
 * then free the row buffer itself. Does NOT free the buffer whose pointer
 * arrived in x0: the caller re-loads and frees it after the walk (every
 * contents walk clobbers x0). All loop state lives in callee-saved register
 * pairs (x19/x20 for this level, deeper levels take the next pairs) so the
 * state survives every `bl free`.
 */
function emit_nested_rows_destroy(status: BuildStatus, type: Type, depth = 0): void {
	const elem = type.elem!;
	const cursor = `x${19 + depth * 2}`;
	const counter = `x${20 + depth * 2}`;
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const loop = `.Lnhd${depth}_${id}`;
	const done = `.Lnhd${depth}d_${id}`;
	const skip_row = `.Lnhd${depth}r_${id}`;
	emit_asm(status, `str ${cursor}, [sp, #-16]!\n`);
	emit_asm(status, `str ${counter}, [sp, #-16]!\n`);
	emit_asm(status, `mov ${cursor}, x0\n`);
	emit_asm(status, `ldr ${counter}, [${cursor}]\n`);
	emit_asm(status, `add ${cursor}, ${cursor}, #8\n`);
	emit_asm(status, `${loop}:\n`);
	emit_asm(status, `cbz ${counter}, ${done}\n`);
	emit_asm(status, `ldr x0, [${cursor}]\n`);
	emit_asm(status, `cbz x0, ${skip_row}\n`);
	if (elem.elem) {
		// Deeper nesting: the row IS the next level's outer buffer — its
		// walk frees the row's rows and the row buffers; x0 is clobbered.
		emit_nested_rows_destroy(status, elem, depth + 1);
	} else if (elem.name === "string") {
		// Free the row's owned fat-string slots (data at row+8, 16-byte
		// stride) with their own callee-saved pair.
		const scur = `x${19 + (depth + 1) * 2}`;
		const scnt = `x${20 + (depth + 1) * 2}`;
		const sloop = `.Lnhd${depth}s_${id}`;
		const sdone = `.Lnhd${depth}sd_${id}`;
		const sskip = `.Lnhd${depth}ss_${id}`;
		emit_asm(status, `str ${scur}, [sp, #-16]!\n`);
		emit_asm(status, `str ${scnt}, [sp, #-16]!\n`);
		emit_asm(status, `mov ${scur}, x0\n`);
		emit_asm(status, `ldr ${scnt}, [${scur}]\n`);
		emit_asm(status, `add ${scur}, ${scur}, #8\n`);
		emit_asm(status, `${sloop}:\n`);
		emit_asm(status, `cbz ${scnt}, ${sdone}\n`);
		emit_asm(status, `ldr x0, [${scur}]\n`);
		emit_asm(status, `cbz x0, ${sskip}\n`);
		emit_free(status);
		emit_asm(status, `${sskip}:\n`);
		emit_asm(status, `add ${scur}, ${scur}, #16\n`);
		emit_asm(status, `sub ${scnt}, ${scnt}, #1\n`);
		emit_asm(status, `b ${sloop}\n`);
		emit_asm(status, `${sdone}:\n`);
		emit_asm(status, `ldr ${scnt}, [sp], #16\n`);
		emit_asm(status, `ldr ${scur}, [sp], #16\n`);
	} else {
		const elem_struct = is_struct_type(elem.name, status);
		if (
			elem_struct &&
			!elem_struct.is_class &&
			(has_destroy(elem_struct) || struct_needs_destroy(elem_struct, status))
		) {
			// Owning value-struct elements: run each element's destroy
			// (`#destroy` or the auto reclaim) in place — elements sit at
			// row+8, elem_size stride; the length word bounds the walk.
			// emit_destroy_for_array_elem keeps x21/x22 intact (frees only
			// touch caller-saved registers) and re-derives x0 from the base
			// callback per step.
			const elem_size = get_struct_size(elem_struct.name, status);
			const jcur = `x${19 + (depth + 1) * 2}`;
			const jcnt = `x${20 + (depth + 1) * 2}`;
			const jloop = `.Lnhd${depth}e_${id}`;
			const jdone = `.Lnhd${depth}ed_${id}`;
			emit_asm(status, `str ${jcur}, [sp, #-16]!\n`);
			emit_asm(status, `str ${jcnt}, [sp, #-16]!\n`);
			emit_asm(status, `mov ${jcur}, x0\n`);
			emit_asm(status, `ldr ${jcnt}, [${jcur}]\n`);
			emit_asm(status, `add ${jcur}, ${jcur}, #8\n`);
			emit_asm(status, `${jloop}:\n`);
			emit_asm(status, `cbz ${jcnt}, ${jdone}\n`);
			emit_destroy_for_array_elem(
				status,
				elem_struct,
				() => {
					emit_asm(status, `mov x0, ${jcur}\n`);
				},
				0,
			);
			emit_asm(status, `add ${jcur}, ${jcur}, #${elem_size}\n`);
			emit_asm(status, `sub ${jcnt}, ${jcnt}, #1\n`);
			emit_asm(status, `b ${jloop}\n`);
			emit_asm(status, `${jdone}:\n`);
			emit_asm(status, `ldr ${jcnt}, [sp], #16\n`);
			emit_asm(status, `ldr ${jcur}, [sp], #16\n`);
		}
	}
	// Free the row buffer itself (x0 was clobbered by the contents walks —
	// re-load it from the cursor slot).
	emit_asm(status, `ldr x0, [${cursor}]\n`);
	emit_free(status);
	emit_asm(status, `${skip_row}:\n`);
	emit_asm(status, `add ${cursor}, ${cursor}, #8\n`);
	emit_asm(status, `sub ${counter}, ${counter}, #1\n`);
	emit_asm(status, `b ${loop}\n`);
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldr ${counter}, [sp], #16\n`);
	emit_asm(status, `ldr ${cursor}, [sp], #16\n`);
}

/**
 * Free ONE row of a nested array: x0 = the row's base pointer, of type
 * `row` (its owned contents — deeper rows, string bytes, owning struct
 * fields — then the buffer). Used by the nested `set`, which reclaims the
 * row it displaces. The row is wrapped in a one-slot outer buffer on the
 * stack so the shared rows walk does the work. x0 is clobbered.
 */
export function emit_row_free(status: BuildStatus, row: Type): void {
	const outer = new Type(row.name);
	outer.storage_kind = "heap_array";
	outer.elem = row;
	emit_asm(status, `sub sp, sp, #16\n`);
	emit_asm(status, `str x0, [sp, #8]\n`);
	emit_asm(status, `mov x1, #1\n`);
	emit_asm(status, `str x1, [sp]\n`);
	emit_asm(status, `mov x0, sp\n`);
	emit_nested_rows_destroy(status, outer);
	emit_asm(status, `add sp, sp, #16\n`);
}

/**
 * A heap-registered NESTED array declaration (`heap_nested_array_types`):
 * free every row (and its owned contents) through the buffer pointer, then
 * the buffer itself. x0 is clobbered.
 */
function emit_nested_heap_decl_destroy(status: BuildStatus, decl_name: string): boolean {
	const type = status.heap_nested_array_types?.get(decl_name);
	if (!type) return false;
	emit_var_load(status, "x0", decl_name, 8);
	const skip = `.Lnhdnull_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `cbz x0, ${skip}\n`);
	emit_nested_rows_destroy(status, type);
	// The rows are gone — free the outer buffer itself (re-load: the walk
	// clobbered x0).
	emit_decl_buffer_free(status, decl_name);
	emit_asm(status, `${skip}:\n`);
	return true;
}

/**
 * Emit the reclaim for a heap-registered ARRAY declaration: an owned
 * fat-string array (`heap_string_arrays` — heap or inline storage), a
 * class-element array (`heap_class_arrays`), or a heap `Array<T>` buffer
 * (`heap_array_vars`, with `heap_owned_string_arrays` marking owned
 * fat-string elements freed slot-by-slot before the buffer). Returns true
 * when the name was registered and the reclaim was emitted.
 *
 * This is the RETURN-path variant of emit_destroy_for_scope's arms: a
 * `return` runs its own declaration cleanup and then jumps straight to the
 * function's return label, so the scope-exit walk's copy of the reclaim
 * never executes on that path — a hoisted `Array<T>` literal temp (or a
 * call-result buffer) leaked on every return that exits its scope. The
 * labels are counter-suffixed: the fall-through scope-exit walk (unreachable
 * after a `return`, but still emitted) may carry the same decl's reclaim,
 * and duplicating `.Lhosa_${name}` broke the assembler.
 */
/**
 * An OWNING value-struct element array (a literal-built heap `Array<Rec>`
 * whose ctor strdup'd each element's fields): destroy each element in place
 * before the caller frees the buffer. Elements sit past the `Array_<T>`
 * header, `get_struct_size` apart. x19/x20 are saved and restored here;
 * `emit_destroy_for_array_elem` only clobbers caller-saved registers (and
 * any callee-saved it uses itself are saved by the callee).
 */
function emit_heap_struct_array_destroy(
	status: BuildStatus,
	decl_name: string,
	elem_type_name: string,
): void {
	const elem_struct = structs_named(status.structs, elem_type_name).find(
		(s) => !s.is_simple_type && !s.is_class && !s.is_generic,
	);
	if (!elem_struct) return;
	const elem_size = get_struct_size(elem_type_name, status);
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	emit_asm(status, `str x19, [sp, #-16]!\n`);
	emit_asm(status, `str x20, [sp, #-16]!\n`);
	emit_var_load(status, "x0", decl_name, 8);
	emit_asm(status, `mov x19, x0\n`);
	emit_asm(status, `ldr x20, [x19]\n`);
	emit_asm(status, `add x19, x19, #8\n`);
	const loop = `.Lhsa_struct_${id}`;
	const done = `.Lhsa_struct_done_${id}`;
	emit_asm(status, `${loop}:\n`);
	emit_asm(status, `cbz x20, ${done}\n`);
	emit_destroy_for_array_elem(
		status,
		elem_struct,
		() => {
			emit_asm(status, `mov x0, x19\n`);
		},
		0,
	);
	emit_asm(status, `add x19, x19, #${elem_size}\n`);
	emit_asm(status, `sub x20, x20, #1\n`);
	emit_asm(status, `b ${loop}\n`);
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldr x20, [sp], #16\n`);
	emit_asm(status, `ldr x19, [sp], #16\n`);
}

/**
 * An `Array<T>?` local may hold null: open a skip over its scope-exit walk
 * (a no-op for every other local). Returns the closer that emits the label.
 */
function open_nullable_array_guard(status: BuildStatus, decl_name: string): () => void {
	if (!status.nullable_heap_array_vars?.has(decl_name)) return () => {};
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const skip = `.Lnhg_skip_${id}`;
	emit_var_load(status, "x0", decl_name, 8);
	emit_asm(status, `cbz x0, ${skip}\n`);
	return () => emit_asm(status, `${skip}:\n`);
}

function emit_heap_array_decl_destroy(
	status: BuildStatus,
	decl_name: string,
	elem_name?: string,
): boolean {
	if (!status.nullable_heap_array_vars?.has(decl_name)) {
		return emit_heap_array_decl_destroy_body(status, decl_name, elem_name);
	}
	// An `Array<T>?` local may hold null: skip the walk and free.
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const skip = `.Lnha_skip_${id}`;
	emit_var_load(status, "x0", decl_name, 8);
	emit_asm(status, `cbz x0, ${skip}\n`);
	const handled = emit_heap_array_decl_destroy_body(status, decl_name, elem_name);
	emit_asm(status, `${skip}:\n`);
	return handled;
}

/** Free the active-case payloads of every slot of the heap `Array<E>` local
 *  `decl_name` (E a data enum) — the buffer owns each element. Saves/uses
 *  x19/x20 itself. */
function emit_heap_enum_array_elems_free(
	status: BuildStatus,
	decl_name: string,
	elem_name: string | undefined,
): void {
	const en = elem_name
		? status.enums.find((e) => e.name === elem_name && e.has_associated_data)
		: undefined;
	if (!en) return;
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const loop = `.Lhea_${id}`;
	const done = `.Lhea_done_${id}`;
	emit_asm(status, `stp x19, x20, [sp, #-16]!\n`);
	emit_var_load(status, "x0", decl_name, 8);
	emit_asm(status, `cbz x0, ${done}\n`);
	emit_asm(status, `ldr x20, [x0]\n`);
	emit_asm(status, `add x19, x0, #8\n`);
	emit_asm(status, `${loop}:\n`);
	emit_asm(status, `cbz x20, ${done}\n`);
	emit_enum_payload_frees_at(status, en.name, "x19");
	emit_asm(status, `add x19, x19, #${get_enum_size(en.name, status)}\n`);
	emit_asm(status, `sub x20, x20, #1\n`);
	emit_asm(status, `b ${loop}\n`);
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldp x19, x20, [sp], #16\n`);
}

/**
 * Free a HEAP string array local (base pointer in the var; length prefix at
 * [base], fat-string slots at [base + 8 + j*16]): every slot's ptr half,
 * then the buffer LAST (freeing it first would leave the walk reading a
 * freed block). A NULL base — the local was moved out (`mv a` zeroes it) —
 * skips the whole walk; each slot is NULL-guarded too (the audited free
 * wrapper traps on a null pointer).
 */
function emit_heap_string_array_walk(
	status: BuildStatus,
	decl_name: string,
	len: number,
	label_id: number,
): void {
	const done = `.Lskip_hsa_${decl_name}_${label_id}_base`;
	emit_var_load(status, "x0", decl_name, 8);
	emit_asm(status, `cbz x0, ${done}\n`);
	for (let j = 0; j < len; j++) {
		emit_var_load(status, "x0", decl_name, 8);
		emit_asm(status, `ldr x0, [x0, #${8 + j * 16}]\n`);
		const skip = `.Lskip_hsa_${decl_name}_${label_id}_${j}`;
		emit_asm(status, `cbz x0, ${skip}\n`);
		emit_free(status);
		emit_asm(status, `${skip}:\n`);
	}
	emit_decl_buffer_free(status, decl_name);
	emit_asm(status, `${done}:\n`);
}

function emit_heap_array_decl_destroy_body(
	status: BuildStatus,
	decl_name: string,
	elem_name?: string,
): boolean {
	// An owned `mv Array<T>` param has no initializer to register its
	// element kind from: free it by its type (the walk null-checks).
	const param_type = status.owned_array_params?.get(decl_name);
	if (param_type) {
		emit_var_load(status, "x0", decl_name, 8);
		emit_heap_array_buffer_free(status, param_type);
		return true;
	}
	const label_id = (status.label_counter = (status.label_counter ?? 0) + 1);
	if (status.heap_nested_array_types?.has(decl_name)) {
		// NESTED array: free every row's owned contents, each row buffer,
		// then the outer buffer (x19+ register pairs survive every free).
		emit_asm(status, `str x19, [sp, #-16]!\n`);
		emit_nested_heap_decl_destroy(status, decl_name);
		emit_asm(status, `ldr x19, [sp], #16\n`);
		return true;
	}
	if (status.heap_string_arrays?.has(decl_name)) {
		const registered = status.heap_string_arrays.get(decl_name)!;
		const len = Math.abs(registered);
		// Negative len = INLINE storage (the elements sit at the var's frame
		// offset — literal inits); positive = a heap base pointer (length
		// prefix at [base], slots at [base + 8 + j*16]) — the same registry
		// contract as emit_destroy_for_scope's walk.
		if (registered > 0) {
			emit_heap_string_array_walk(status, decl_name, len, label_id);
		} else {
			for (let j = 0; j < len; j++) {
				emit_var_address(status, "x0", decl_name);
				emit_asm(status, `ldr x0, [x0, #${j * 16}]\n`);
				const skip = `.Lskip_hsa_${decl_name}_${label_id}_${j}`;
				emit_asm(status, `cbz x0, ${skip}\n`);
				emit_free(status);
				emit_asm(status, `${skip}:\n`);
			}
		}
		return true;
	}
	if (status.heap_class_arrays?.has(decl_name)) {
		emit_asm(status, `str x19, [sp, #-16]!\n`);
		emit_asm(status, `str x20, [sp, #-16]!\n`);
		emit_var_load(status, "x0", decl_name, 8);
		emit_asm(status, `mov x19, x0\n`);
		emit_asm(status, `ldr x20, [x19]\n`);
		emit_asm(status, `add x19, x19, #8\n`);
		const skip = `.Lskip_cls_${decl_name}_${label_id}`;
		const label = `.Lcls_${decl_name}_${label_id}`;
		emit_asm(status, `${label}:\n`);
		emit_asm(status, `cbz x20, ${skip}\n`);
		emit_asm(status, `ldr x0, [x19]\n`);
		emit_class_element_free(status, class_element_name({ name: elem_name }, status));
		emit_asm(status, `add x19, x19, #8\n`);
		emit_asm(status, `sub x20, x20, #1\n`);
		emit_asm(status, `cbnz x20, ${label}\n`);
		emit_asm(status, `${skip}:\n`);
		// Free the malloc'd buffer itself (see the hosa arm below).
		emit_decl_buffer_free(status, decl_name);
		emit_asm(status, `ldr x20, [sp], #16\n`);
		emit_asm(status, `ldr x19, [sp], #16\n`);
		return true;
	}
	if (status.heap_array_vars?.has(decl_name)) {
		emit_heap_enum_array_elems_free(status, decl_name, elem_name);
		emit_asm(status, `str x19, [sp, #-16]!\n`);
		emit_asm(status, `str x20, [sp, #-16]!\n`);
		if (status.heap_struct_arrays?.has(decl_name)) {
			// Owned value-struct elements: destroy each element's fields in
			// place, then the buffer.
			emit_heap_struct_array_destroy(status, decl_name, status.heap_struct_arrays.get(decl_name)!);
		}
		if (status.heap_owned_string_arrays?.has(decl_name)) {
			// Owned fat-string elements: free every slot's ptr half (16-byte
			// stride, data at buffer+8), then the buffer.
			emit_var_load(status, "x0", decl_name, 8);
			emit_asm(status, `mov x19, x0\n`);
			emit_asm(status, `ldr x20, [x19]\n`);
			emit_asm(status, `add x19, x19, #8\n`);
			const loop = `.Lhosa_${decl_name}_${label_id}`;
			const done = `.Lhosa_done_${decl_name}_${label_id}`;
			emit_asm(status, `${loop}:\n`);
			emit_asm(status, `cbz x20, ${done}\n`);
			emit_asm(status, `ldr x0, [x19]\n`);
			emit_free(status);
			emit_asm(status, `add x19, x19, #16\n`);
			emit_asm(status, `sub x20, x20, #1\n`);
			emit_asm(status, `b ${loop}\n`);
			emit_asm(status, `${done}:\n`);
		}
		emit_decl_buffer_free(status, decl_name);
		emit_asm(status, `ldr x20, [sp], #16\n`);
		emit_asm(status, `ldr x19, [sp], #16\n`);
		return true;
	}
	return false;
}

/**
 * A fixed-size array LOCAL of value-struct elements: destroy each element in
 * place (elem_size stride from the var's frame slot). `resolve_decl_struct`
 * resolves the ELEMENT struct by name — array-ness is a Type flag — so the
 * single-struct walk would reclaim element 0's fields only and leak the rest
 * (one label per extra element on a conformer row). Returns true when the
 * declaration was an array (handled or nothing to do); the caller `continue`s
 * so the single-struct path never mistreats the row.
 */
function emit_fixed_array_local_destroys(status: BuildStatus, decl: DeclarationNode): boolean {
	if (!decl.type.is_array || !decl.type.length) return false;
	// The rows moved with the buffer into a new owner (an owning struct's
	// `Array<T>` field), which frees them.
	if (decl.moved_to_owner) return true;
	// A heap `Array<T>` keeps its literal's length in its type, but its slot
	// holds a pointer: the array arms free its elements with the buffer.
	if (!decl.type.elem && status.heap_array_vars?.has(decl.name)) return false;
	const arr_len = parseInt((decl.type.length as unknown as { value?: string }).value || "0");
	// A NESTED array's slots are inner HEAP buffers (`Array_<T>*`) owned by
	// this outer row: free each buffer at scope exit (a string inner also
	// frees each row's slot pointers first).
	if (decl.type.elem) {
		if (arr_len > 0) {
			const row_name = decl.type.elem.name;
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			emit_asm(status, `str x19, [sp, #-16]!\n`);
			emit_asm(status, `str x20, [sp, #-16]!\n`);
			emit_var_address(status, "x19", decl.name);
			emit_asm(status, `mov x20, #${arr_len}\n`);
			const loop = `.Lnested_${id}`;
			const done = `.Lnested_done_${id}`;
			emit_asm(status, `${loop}:\n`);
			emit_asm(status, `ldr x0, [x19]\n`);
			if (row_name === "string") {
				// Free the row's fat-string slot pointers (data at row+8,
				// 16-byte stride).
				const sloop = `.Lnestr_${id}`;
				const sdone = `.Lnestr_done_${id}`;
				emit_asm(status, `mov x9, x0\n`);
				emit_asm(status, `ldr x10, [x9]\n`);
				emit_asm(status, `add x9, x9, #8\n`);
				emit_asm(status, `${sloop}:\n`);
				emit_asm(status, `cbz x10, ${sdone}\n`);
				emit_asm(status, `ldr x0, [x9]\n`);
				emit_free(status);
				emit_asm(status, `add x9, x9, #16\n`);
				emit_asm(status, `sub x10, x10, #1\n`);
				emit_asm(status, `b ${sloop}\n`);
				emit_asm(status, `${sdone}:\n`);
				emit_asm(status, `ldr x0, [x19]\n`);
			}
			emit_free(status);
			emit_asm(status, `add x19, x19, #8\n`);
			emit_asm(status, `sub x20, x20, #1\n`);
			emit_asm(status, `cbnz x20, ${loop}\n`);
			emit_asm(status, `${done}:\n`);
			emit_asm(status, `ldr x20, [sp], #16\n`);
			emit_asm(status, `ldr x19, [sp], #16\n`);
		}
		return true;
	}
	const elem_struct = is_struct_type(decl.type.name, status);
	if (
		arr_len > 0 &&
		elem_struct &&
		!elem_struct.is_class &&
		(has_destroy(elem_struct) || struct_needs_destroy(elem_struct, status))
	) {
		const elem_size = get_struct_size(elem_struct.name, status);
		// The row may be moved-stamped (transferred into a ctor param) — its
		// elements' owned fields are still the row's own (the receiving field
		// detached), so bypass emit_destroy_for_decl's moved bail the same way
		// emit_moved_local_cleanup does for flag-guarded structs.
		const was_moved = status.moved?.has(decl.name) ?? false;
		status.moved?.delete(decl.name);
		for (let i = 0; i < arr_len; i++) {
			// emit_destroy_for_decl's `has_destroy` branch adds addr_offset to
			// the base it finds in x0 — re-emit the var address per element
			// (the previous iteration's frees clobbered x0).
			emit_var_address(status, "x0", decl.name);
			emit_destroy_for_decl(
				status,
				decl.name,
				elem_struct.name,
				i * elem_size,
				decl.type.type_args,
				false,
			);
		}
		if (was_moved) status.moved?.add(decl.name);
	}
	return true;
}

export function emit_destroy_for_decl(
	status: BuildStatus,
	decl_name: string,
	decl_type_name: string,
	addr_offset?: number,
	type_args?: Type[],
	is_nullable?: boolean,
) {
	// A binding whose initializer is still being built (an exit from inside
	// its own `match`/`if` value) holds nothing yet — skip it.
	if (addr_offset === undefined && status.in_flight_declarations?.size) {
		const decl = all_scope_frames(status)
			.flat()
			.findLast((d) => d.name === decl_name);
		if (decl && status.in_flight_declarations.has(decl)) return;
	}
	const moved = status.moved ?? new Set<string>();
	// A value struct's heap string fields are released even when the struct
	// itself was moved out: a container's store_T deep-copies (strdups) the
	// strings, so the source's own heap copies would otherwise be abandoned.
	// (A RETURN clears the records instead — the sret byte-copy transfers the
	// string pointers to the caller.)
	// B1 cutover: an OWNING struct's records are dropped, not released — the
	// destroy walk frees all string fields unconditionally (see the helper).
	release_records_for_scope_exit(
		status,
		{ name: decl_name, type: { name: decl_type_name, type_args, is_nullable } },
		moved,
	);
	if (moved.has(decl_name)) return;

	// Heap-registered arrays (hoisted `Array<T>` literals, call-result
	// buffers, owned string/class element arrays): the return-path cleanup
	// iterates declarations through THIS helper, so without the arm a heap
	// array temp leaked on every `return` that exits its scope. A moved-out
	// array (transferred to the caller) already returned above. Nested field
	// destroys (addr_offset set) keep the struct walk — the registries key
	// TOP-LEVEL variable names only.
	// An `Array<T>` buffer moved into an owning struct (`moved_to_owner`) is
	// the struct's to free — the return-path walks reach it by name.
	// A borrowing binding (`transferred_to_outer`: the result of `xs ?? fb`,
	// a nested array's row) frees nothing, and a static array literal
	// (DeclarationNode.is_static_array_literal) was never allocated.
	if (
		addr_offset === undefined &&
		all_scope_frames(status).some((frame) =>
			frame.some(
				(d) =>
					d.name === decl_name &&
					(d.moved_to_owner || d.transferred_to_outer || d.is_static_array_literal),
			),
		)
	) {
		return;
	}
	if (
		addr_offset === undefined &&
		emit_heap_array_decl_destroy(status, decl_name, decl_type_name)
	) {
		return;
	}
	// Any other array is in the frame. Its type is named by its element, so the struct
	// walk below would destroy only the first.
	const array_decl =
		addr_offset === undefined
			? all_scope_frames(status)
					.flat()
					.findLast((d) => d.name === decl_name && d.type.is_array)
			: undefined;
	if (array_decl) {
		emit_fixed_array_local_destroys(status, array_decl);
		return;
	}

	// A func-typed local holding a closure descriptor (CLOSURE.md Phase 2):
	// a capturing closure owns a heap env + descriptor (owned = 1); a
	// capture-free one points at a static descriptor (owned = 0) and is never
	// freed. Only decls with a frame slot reach here.
	if (decl_type_name === "func" && status.stack_offsets?.has(decl_name)) {
		const skip = `.Lclosure_free_done_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		const no_destroy = `.Lclosure_no_destroy_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		// A local that holds owned and borrowed closures at different points
		// frees only while its flag says it owns (build_declaration_node).
		const owned_flag = status.stack_offsets.get(closure_owned_slot(decl_name));
		if (owned_flag !== undefined) {
			emit_asm(status, `ldr x9, [x29, #${owned_flag}]\n`);
			emit_asm(status, `cbz x9, ${skip}\n`);
		}
		emit_var_load(status, "x0", decl_name, 8);
		emit_asm(
			status,
			`cbz x0, ${skip}
`,
		);
		emit_asm(
			status,
			`ldr w9, [x0, #16]
`,
		);
		emit_asm(
			status,
			`cbz w9, ${skip}
`,
		);
		// Park the descriptor across the destructor call (it clobbers x9/x10).
		emit_asm(
			status,
			`str x0, [sp, #-16]!
`,
		);
		emit_asm(
			status,
			`ldr x10, [x0, #24]
`,
		);
		emit_asm(
			status,
			`cbz x10, ${no_destroy}
`,
		);
		emit_asm(
			status,
			`ldr x0, [x0, #8]
`,
		);
		emit_asm(
			status,
			`blr x10
`,
		);
		emit_asm(
			status,
			`${no_destroy}:
`,
		);
		emit_asm(
			status,
			`ldr x9, [sp]
`,
		);
		emit_asm(
			status,
			`ldr x0, [x9, #8]
`,
		);
		emit_free(status);
		emit_asm(
			status,
			`ldr x0, [sp], #16
`,
		);
		emit_free(status);
		emit_asm(
			status,
			`${skip}:
`,
		);
		return;
	}

	if (status.heap_strings?.has(decl_name)) {
		if (addr_offset !== undefined) {
			emit_asm(status, `add x0, x0, #${addr_offset}\n`);
		} else {
			emit_var_load(status, "x0", decl_name, 8);
		}
		emit_free(status);
		return;
	}

	const resolved_name = resolve_struct_name(decl_type_name, type_args, status);
	const struct_type =
		is_struct_type(resolved_name, status) || is_struct_type(decl_type_name, status);
	if (!struct_type) {
		// An enum-with-data local owns its ACTIVE case's payloads (case
		// construction strdups string args). The scope-exit path handles
		// these before reaching emit_destroy_for_decl; this branch covers the
		// return-path cleanup, where the payload must still be reclaimed (the
		// blob was not transferred — field stores took their own copies).
		const decl_enum = status.enums.find((e) => e.name === decl_type_name && e.has_associated_data);
		// (An array element read borrows the slot — the array owns it.)
		const borrowed = all_scope_frames(status).some((frame) =>
			frame.some((d) => d.name === decl_name && is_enum_element_read(d, status.enums)),
		);
		if (decl_enum && !is_nullable && !borrowed) {
			emit_var_address(status, "x0", decl_name);
			emit_enum_payload_frees_at(status, decl_enum.name, "x0");
		}
		return;
	}

	// A nullable class instance is represented at runtime as a pointer that
	// may be 0 (null). Guard the whole destroy + field-destroy sequence with
	// a `cbz` so a null instance owns nothing and is never dereferenced.
	// (addr_offset is for nested fields, which are always non-null here since
	// the caller already loaded a live base pointer.)
	const guard_null = !!is_nullable && struct_type.is_class && addr_offset === undefined;
	// A nullable VALUE struct local guards on the companion `_has` flag word
	// (stored after the value): the null representation leaves the value
	// bytes uninitialized, so the field frees below must not run when the
	// flag is 0 — same predicate as release_heap_string_fields above.
	const guard_has_flag = !!is_nullable && !struct_type.is_class && addr_offset === undefined;
	let skip_label: string | undefined;
	if (guard_null) {
		emit_var_load(status, "x0", decl_name, 8);
		skip_label = `.Lskip_nd_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		emit_asm(status, `cbz x0, ${skip_label}\n`);
	} else if (
		guard_has_flag &&
		(has_destroy(struct_type) || struct_needs_destroy(struct_type, status))
	) {
		const flag_off = status.stack_offsets?.get(has_flag_name(decl_name));
		if (flag_off !== undefined && flag_off >= 0) {
			skip_label = `.Lskip_nd_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `ldr x0, [x29, #${flag_off}]\n`);
			emit_asm(status, `cbz x0, ${skip_label}\n`);
		}
	}

	// Every class HAS a `<Class>_destroy` function — a user `#destroy` or the
	// auto-generated one (build_struct_node) — and it reclaims ALL mv
	// fields (nested class instances, mv structs, always-heap string
	// fields). Call it for every class; the field-destroy recursion below is
	// only for value structs (repeating it after a class destroy would
	// double-free the fields).
	// Fields moved out (a partial move) belong to their destination now; the
	// checker allows one only on a type without a `#destroy`.
	const moved_fields =
		addr_offset === undefined && !struct_type.is_class
			? partial_moved_fields_for(status, decl_name)
			: undefined;
	if ((has_destroy(struct_type) && !moved_fields) || struct_type.is_class) {
		if (struct_type.is_class) {
			if (addr_offset !== undefined) {
				emit_asm(status, `ldr x0, [x0, #${addr_offset}]\n`);
			} else {
				emit_var_load(status, "x0", decl_name, 8);
			}
		} else {
			if (addr_offset !== undefined) {
				emit_asm(status, `add x0, x0, #${addr_offset}\n`);
			} else {
				emit_var_address(status, "x0", decl_name);
			}
		}
		emit_asm(status, `bl ${resolved_name}_destroy\n`);
	}

	if (struct_type.is_class) {
		if (status.heap_strings?.has(decl_name)) {
			if (addr_offset !== undefined) {
				emit_asm(status, `add x0, x0, #${addr_offset}\n`);
			} else {
				emit_var_load(status, "x0", decl_name, 8);
			}
			emit_free(status);
		}
		// No emit_field_destroys here — `<Class>_destroy` above already
		// reclaimed every mv field (strings included); repeating the
		// recursion would double-free them.
	} else if (struct_needs_destroy(struct_type, status)) {
		// Only emit field destroys for value structs that have a user #destroy
		// or class/nested-mv-struct fields. B1 cutover: DECLARED-mv
		// structs with string fields now fire too (the gate includes them) —
		// their string fields are uniformly heap (the ctor strdup'd the seed,
		// stores strdup non-heap RHS), so `free_strings` follows the mv
		// flag; non-mv locals' string fields may still be rodata
		// (transition-era posture) and stay excluded.
		// B1 cutover: an OWNING struct whose `<T>_destroy` was JUST called
		// skips this walk — the user destroy carries the trailing field walk
		// (build_destroy_function's mv arm), so it already reclaimed
		// every mv field; repeating the recursion would double-free
		// (the same contract as the class arm above). Non-mv structs
		// with a user destroy keep the walk (their destroy frees nothing).
		const destroy_handled_fields =
			!moved_fields &&
			struct_type.is_owning === true &&
			(has_destroy(struct_type) || struct_type.is_class);
		if (!destroy_handled_fields) {
			emit_field_destroys(
				status,
				struct_type,
				decl_name,
				addr_offset,
				undefined,
				owns_strings_uniformly(struct_type),
				moved_fields,
			);
		}
	}

	if (skip_label) {
		emit_asm(status, `${skip_label}:\n`);
	}
}

/** Free the string bytes in x0 unless the slot was never set (null). */
function emit_free_if_set(status: BuildStatus) {
	const skip = `.Lfree_unset_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `cbz x0, ${skip}\n`);
	emit_free(status);
	emit_asm(status, `${skip}:\n`);
}

function emit_base_ptr(status: BuildStatus, decl_name: string, is_class_parent?: boolean) {
	if (is_class_parent) {
		emit_var_load(status, "x0", decl_name, 8);
	} else {
		emit_var_address(status, "x0", decl_name);
	}
}

/**
 * Reclaim a struct's mv fields in place (base + every nested mv field).
 *
 * `base_offset` (added to each field offset) and `is_class_parent` (a class's
 * base is a pointer LOADED from the slot; a value struct is inline AT it)
 * locate `decl_name`'s storage.
 *
 * `free_strings` is REQUIRED — it is a per-call-site OWNOWNITY fact, not a
 * per-type one, so it deliberately has no default:
 * - `true` from a DESTROY function (`<T>_destroy`), which only ever runs on
 *   heap-owned storage: a class's plain string fields are always heap-owned
 *   (`_init` strdup's defaults, assignments strdup a non-heap RHS), and a
 *   VALUE struct arrives with the per-slot copies `store_T`/`_copy` strdup'd
 *   (Buffer per-element teardown, the displaced-field reclaim, the
 *   anchor-slot walk). Matches C's build_auto_destroy, which frees string
 *   fields unconditionally.
 * - `false` from struct-LOCAL scope exit, where a string field may still hold
 *   a rodata literal (aarch64 constructors don't strdup) and freeing it would
 *   `free` rodata (SIGABRT).
 *
 * A default (`= true`) previously stood in for the `true` arm while
 * `node.is_class` (undefined on plain parsed structs) was passed as if it
 * selected between the arms — so the day `is_class` becomes explicitly false,
 * value-struct slot strings would silently stop being reclaimed. Passing the
 * boolean at every call site makes both arms visible.
 */
export function emit_field_destroys(
	status: BuildStatus,
	struct_type: StructNode,
	decl_name: string,
	base_offset: number | undefined,
	is_class_parent: boolean | undefined,
	free_strings: boolean,
	skip_fields?: Set<string>,
) {
	// A CLASS's — or, B1 cutover, an OWNING struct's — trait-declared fields
	// are owned (the ctor strdup's their string defaults), so include them.
	// Non-mv value-struct trait fields stay out: their defaults are
	// borrowed rodata. Offsets always come from the full packed LAYOUT
	// (own fields prefix the trait tail); the visited set keeps the filter.
	const layout = layout_fields(struct_type, status);
	const destroy_fields =
		struct_type.is_class || owns_strings_uniformly(struct_type) ? layout : struct_type.fields;
	const header = layout_header_size(struct_type);
	for (const field of destroy_fields) {
		if (skip_fields?.has(field.name)) continue;
		const offset = get_field_offset_of_fields(layout, field.name, status, header);
		// An enum-with-data field owns its ACTIVE case's payloads (case
		// construction strdups string args / transfers reference pointers, and
		// every enum-field store takes mv copies). Free them regardless of
		// `free_strings` — unlike plain string fields, enum payloads are
		// always heap.
		const field_enum = !field.type.is_ref
			? field.type.is_array
				? undefined
				: status.enums.find((e) => e.name === field.type.name && e.has_associated_data)
			: undefined;
		if (field_enum) {
			const actual_offset = base_offset !== undefined ? base_offset + offset : offset;
			if (decl_name) {
				emit_base_ptr(status, decl_name, is_class_parent);
			}
			emit_asm(status, `add x0, x0, #${actual_offset}\n`);
			emit_enum_payload_frees_at(status, field_enum.name, "x0");
			continue;
		}
		if (field.type.storage_kind === "heap_array" && !field.type.is_ref) {
			if (struct_type.is_class || struct_type.is_owning === true) {
				const actual_offset = base_offset !== undefined ? base_offset + offset : offset;
				if (decl_name) {
					emit_base_ptr(status, decl_name, is_class_parent);
				}
				emit_asm(status, `ldr x0, [x0, #${actual_offset}]\n`);
				emit_heap_array_buffer_free(status, field.type);
			}
			continue;
		}
		// An owned fixed `string[N]` field frees each element's bytes (the
		// base is reloaded per element: the free clobbers x0).
		const fixed_strings = owned_fixed_string_array_length(struct_type, field.type);
		if (fixed_strings > 0) {
			const actual_offset = base_offset !== undefined ? base_offset + offset : offset;
			for (let i = 0; i < fixed_strings; i++) {
				emit_base_ptr(status, decl_name, is_class_parent);
				emit_asm(status, `ldr x0, [x0, #${actual_offset + i * 16}]\n`);
				emit_free_if_set(status);
			}
			continue;
		}
		// A trait-typed field owns its boxed handle (B5): destroy through the
		// trait shim, then free (the class-field posture).
		if (is_trait_field_type(field.type, status)) {
			if (decl_name) {
				emit_base_ptr(status, decl_name, is_class_parent);
			}
			const actual_offset = base_offset !== undefined ? base_offset + offset : offset;
			emit_asm(status, `ldr x0, [x0, #${actual_offset}]\n`);
			emit_trait_handle_free(status, field.type.name);
			continue;
		}
		const resolved = resolve_struct_name(field.type.name, field.type.type_args, status);
		const field_struct =
			is_struct_type(resolved, status) || is_struct_type(field.type.name, status);
		if (field.type.is_array && field_struct && !field_struct.is_class) {
			// A fixed-size array FIELD of value-struct elements: destroy each
			// element in place. The scalar arm below resolves the ELEMENT
			// struct by name (array-ness is a Type flag) and would destroy
			// the array's first element only — every later element leaked
			// (the fixed-array corner in FOLLOWUP.md).
			const elem_size = get_struct_size(field_struct.name, status);
			const arr_len = field.type.length
				? parseInt((field.type.length as unknown as { value?: string }).value || "0")
				: 0;
			const actual_base = base_offset !== undefined ? base_offset + offset : offset;
			for (let i = 0; i < arr_len; i++) {
				emit_destroy_for_array_elem(
					status,
					field_struct,
					() => emit_base_ptr(status, decl_name, is_class_parent),
					actual_base + i * elem_size,
				);
			}
			continue;
		}
		if (field_struct) {
			if (field_struct.is_class && !field.type.is_ref) {
				if (decl_name) {
					emit_base_ptr(status, decl_name, is_class_parent);
				}
				const actual_offset = base_offset !== undefined ? base_offset + offset : offset;
				emit_asm(status, `ldr x0, [x0, #${actual_offset}]\n`);
				// A null child has nothing to destroy or free (the audited free
				// wrapper traps on a null pointer), so one test skips both.
				// Otherwise save the child pointer across its destroy, then
				// free it — the push and pop both sit on the non-null path.
				const label_id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const skip_label = `.Lskip_destroy_${label_id}`;
				emit_asm(status, `cbz x0, ${skip_label}\n`);
				emit_asm(status, `str x0, [sp, #-16]!\n`);
				emit_asm(
					status,
					`bl ${resolve_struct_name(field_struct.name, field.type.type_args, status)}_destroy\n`,
				);
				emit_asm(status, `ldr x0, [sp], #16\n`);
				// A Box wrapper (the only class) is always malloc'd by its
				// constructor or clone: free it directly.
				emit_heap_free(status);
				emit_asm(status, `${skip_label}:\n`);
			} else {
				// Call the nested struct's OWN destroy if it has one (an explicit
				// `#destroy`) OR needs an auto-generated one (mv fields such as
				// a string field). Without this, a nested mv value struct (e.g.
				// `Outer { Inner inner }` where Inner has a string) leaks: the outer
				// auto-destroy never freed the inner struct's owned strings. The
				// auto-generated <Struct>_destroy already walks every mv
				// sub-field, so for the auto case we must NOT also recurse via
				// emit_nested_field_destroys (that would double-free them).
				const field_has_explicit_destroy = has_destroy(field_struct);
				const field_needs_destroy =
					field_has_explicit_destroy || struct_needs_auto_destroy(field_struct, status);
				if (field_needs_destroy) {
					const actual_offset = base_offset !== undefined ? base_offset + offset : offset;
					// A nullable struct field (`T? f`): destroy only when the
					// companion `_has` flag is set — a null field's bytes are
					// stale garbage, so destroying them frees junk.
					if (is_nullable_struct_type(field.type, status)) {
						// The flag is relative to the struct, which sits at
						// base_offset (an array element's slot) like the value.
						const has_off =
							(base_offset ?? 0) + get_field_has_offset(struct_type.name, field.name, status);
						const id = (status.label_counter = (status.label_counter ?? 0) + 1);
						const skip = `.Lskip_nullable_destroy_${id}`;
						if (decl_name) {
							emit_base_ptr(status, decl_name, is_class_parent);
						}
						emit_asm(status, `ldrb w9, [x0, #${has_off}]\n`);
						emit_asm(status, `cbz w9, ${skip}\n`);
						emit_asm(status, `add x0, x0, #${actual_offset}\n`);
						emit_asm(
							status,
							`bl ${resolve_struct_name(field_struct.name, field.type.type_args, status)}_destroy\n`,
						);
						emit_asm(status, `${skip}:\n`);
					} else {
						if (decl_name) {
							emit_base_ptr(status, decl_name, is_class_parent);
						}
						emit_asm(status, `add x0, x0, #${actual_offset}\n`);
						// A buffer with no block has nothing to free: containers that
						// were never filled, and views they cleared, skip the call.
						const skip = buffer_skip_label(field_struct, status);
						if (skip) {
							const data = get_field_offset(field_struct.name, "data", status);
							emit_asm(status, `ldr x9, [x0, #${data}]\n`);
							emit_asm(status, `cbz x9, ${skip}\n`);
						}
						emit_asm(
							status,
							`bl ${resolve_struct_name(field_struct.name, field.type.type_args, status)}_destroy\n`,
						);
						if (skip) emit_asm(status, `${skip}:\n`);
					}
				}
				if (field_has_explicit_destroy) {
					emit_nested_field_destroys(
						status,
						field_struct,
						() => emit_base_ptr(status, decl_name, is_class_parent),
						base_offset !== undefined ? base_offset + offset : offset,
					);
				}
			}
		} else if (
			free_strings &&
			field.type.name === "string" &&
			!field.type.is_array &&
			!field.type.is_ref &&
			!field.type.is_view
		) {
			// A `string` field: free the pointer. For VALUE structs this fires
			// from the auto-generated <Struct>_destroy (Buffer per-element
			// destroy, where store_T strdup'd every string), NOT from struct
			// local scope exit — a local's string field may be a raw rodata
			// literal arg, so freeing it would `free` rodata (SIGABRT). For
			// CLASSES the field is always heap-owned (`_init` strdup's the
			// default, assignments strdup non-heap RHS), so it is freed here
			// too. A `view T` field is excluded above: it is a non-mv
			// borrow and freeing its pointer half would be an invalid free.
			const actual_offset = base_offset !== undefined ? base_offset + offset : offset;
			if (decl_name) {
				emit_base_ptr(status, decl_name, is_class_parent);
			}
			emit_asm(status, `ldr x0, [x0, #${actual_offset}]\n`);
			emit_free(status);
		} else if (
			field.type.name === "func" &&
			!field.type.is_array &&
			(struct_type.is_class || struct_type.is_owning === true)
		) {
			// A func-typed CLASS or OWNING-struct field may hold a capturing
			// closure (heap env + descriptor, `owned = 1`) — reclaim it with
			// the same free-if-owned arm a func-typed local uses. A BORROW
			// copy (`var b = list.at_or_panic(i)` — the local shares the
			// container slot's bytes) is excluded: its dispose would free the
			// descriptor the stored original still names. Constructor- and
			// mv-out-initialized locals own their fields and keep the
			// dispose (CLOSURE.md Phase 2c).
			const actual_offset = base_offset !== undefined ? base_offset + offset : offset;
			const func_field_borrow = !!decl_name && !!status.func_field_borrow_decls?.has(decl_name);
			if (func_field_borrow) status.func_field_borrow_decls?.delete(decl_name!);
			if (func_field_borrow) continue;
			if (decl_name) {
				emit_base_ptr(status, decl_name, is_class_parent);
			}
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			const skip = `.Lfield_closure_done_${id}`;
			const no_destroy = `.Lfield_closure_nodestroy_${id}`;
			emit_asm(status, `ldr x0, [x0, #${actual_offset}]\n`);
			emit_asm(status, `cbz x0, ${skip}\n`);
			emit_asm(status, `ldr w9, [x0, #16]\n`);
			emit_asm(status, `cbz w9, ${skip}\n`);
			emit_asm(status, `str x0, [sp, #-16]!\n`);
			emit_asm(status, `ldr x9, [x0, #24]\n`);
			emit_asm(status, `cbz x9, ${no_destroy}\n`);
			emit_asm(status, `ldr x0, [x0, #8]\n`);
			emit_asm(status, `blr x9\n`);
			emit_asm(status, `${no_destroy}:\n`);
			emit_asm(status, `ldr x0, [sp]\n`);
			emit_asm(status, `ldr x0, [x0, #8]\n`);
			emit_free(status);
			emit_asm(status, `ldr x0, [sp], #16\n`);
			emit_free(status);
			emit_asm(status, `${skip}:\n`);
		} else if (field.type.is_array) {
			const elem_struct = is_struct_type(field.type.name, status);
			if (elem_struct) {
				const elem_size = get_struct_size(field.type.name, status);
				const arr_len = field.type.length ? parseInt((field.type.length as any).value || "0") : 0;
				const actual_base = base_offset !== undefined ? base_offset + offset : offset;
				for (let i = 0; i < arr_len; i++) {
					emit_destroy_for_array_elem(
						status,
						elem_struct,
						() => emit_base_ptr(status, decl_name, is_class_parent),
						actual_base + i * elem_size,
					);
				}
			}
		}
	}
}

/** A label to jump to when a `Buffer`/`HandleBuffer` field holds no block; undefined for
 *  any other struct. */
function buffer_skip_label(struct: StructNode, status: BuildStatus): string | undefined {
	if (!struct.is_library) return undefined;
	if (struct.generic_name !== "Buffer" && struct.generic_name !== "HandleBuffer") return undefined;
	if (!struct.fields.some((f) => f.name === "data" && f.type.name === "uint64")) return undefined;
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	return `.Lskip_empty_buffer_${id}`;
}

function emit_nested_field_destroys(
	status: BuildStatus,
	struct_type: StructNode,
	emit_base: () => void,
	base_offset: number,
) {
	for (const field of struct_type.fields) {
		// Packed layout order — declaration-order fields, packed offsets.
		const offset = get_field_offset_of_fields(
			layout_fields(struct_type, status),
			field.name,
			status,
			layout_header_size(struct_type),
		);
		const field_struct =
			is_struct_type(resolve_struct_name(field.type.name, field.type.type_args, status), status) ||
			is_struct_type(field.type.name, status);
		if (field_struct) {
			if (has_destroy(field_struct)) {
				emit_base();
				emit_asm(status, `add x0, x0, #${base_offset + offset}\n`);
				emit_asm(
					status,
					`bl ${resolve_struct_name(field_struct.name, field.type.type_args, status)}_destroy\n`,
				);
			}
			emit_nested_field_destroys(status, field_struct, emit_base, base_offset + offset);
		}
	}
}

export function emit_destroy_for_array_elem(
	status: BuildStatus,
	struct_type: StructNode,
	emit_base: () => void,
	elem_offset: number,
) {
	// A `<T>_destroy` exists whenever the element needs one: a user `#destroy`,
	// or the auto-generated reclaim (B1 mv string fields, trait-declared
	// fields on class/mv conformers — the D3 layout, owned enum/func fields).
	// Call it and stop there for class/owning structs: the generated body
	// appends the full field walk (build_destroy_function /
	// build_auto_destroy_function), so the manual recursion below would
	// double-free. The old gate fired the destroy only for an explicit
	// `#destroy` and the manual walk skipped trait-declared fields, so a
	// conformer element's owned label leaked (the fixed-array corner in
	// FOLLOWUP.md).
	const explicit = has_destroy(struct_type);
	if (explicit || struct_type.is_class || struct_needs_auto_destroy(struct_type, status)) {
		emit_base();
		emit_asm(status, `add x0, x0, #${elem_offset}\n`);
		emit_asm(status, `bl ${struct_type.name}_destroy\n`);
		if (struct_type.is_class || struct_type.is_owning === true) return;
	}
	let offset = 8;
	// Packed layout order (struct_packing.ts) keeps the unaligned cursor exact.
	for (const field of packed_own_fields(struct_type)) {
		const field_struct =
			is_struct_type(resolve_struct_name(field.type.name, field.type.type_args, status), status) ||
			is_struct_type(field.type.name, status);
		if (field_struct) {
			const field_size = get_type_size(field.type, status);
			emit_nested_field_destroys(status, field_struct, emit_base, elem_offset + offset);
			offset += field_size;
		} else {
			offset += get_type_size(field.type, status);
		}
	}
}

/**
 * Resolve the StructNode for a scoped declaration. For a normal struct/class
 * local this is just `decl.type.name`. For a trait-typed local (concrete
 * storage), the declared type is a trait and the actual storage is the
 * concrete struct from the initializer — recover it so destroy dispatches
 * correctly. Returns `{ struct_type, type_name, type_args }` or undefined.
 */
function resolve_decl_struct(
	decl: {
		type: { name: string; type_args?: Type[]; is_nullable?: boolean };
		value?: any;
	},
	status: BuildStatus,
): { struct_type: StructNode; type_name: string; type_args?: Type[] } | undefined {
	const resolved = resolve_struct_name(decl.type.name, decl.type.type_args, status);
	const direct = is_struct_type(resolved, status) || is_struct_type(decl.type.name, status);
	if (direct) {
		return {
			struct_type: direct,
			type_name: resolved,
			type_args: decl.type.type_args,
		};
	}
	// Trait-typed local with concrete storage: recover the concrete struct
	// from the initializer's type.
	if (status.traits.find((t) => t.name === decl.type.name) && decl.value) {
		const val_type = type_from_value_node(decl.value);
		if (val_type?.name) {
			const concrete = is_struct_type(val_type.name, status);
			if (concrete) {
				return {
					struct_type: concrete,
					type_name: val_type.name,
					type_args: val_type.type_args,
				};
			}
		}
	}
	return undefined;
}

/**
 * Emit the reclaim of a nullable struct local's OLD value before a
 * reassignment (`p = <value>` / `p = null`): when the slot's `_has` flag is
 * set, free every heap string field currently recorded for it. The frees are
 * emitted reading the slot's CURRENT bytes, so this must run before the new
 * value is copied in. Records are left intact — the caller retargets them
 * for the new value (the scope-exit release still owns the final state).
 * Returns true when anything was emitted.
 */
export function emit_recorded_field_reclaim_for_slot(
	status: BuildStatus,
	decl_name: string,
	decl_type_name: string,
): boolean {
	if (!status.heap_string_fields?.size) return false;
	const prefix = `${decl_name}.`;
	const fields = Array.from(status.heap_string_fields)
		.filter((k) => k.startsWith(prefix))
		.map((k) => k.slice(prefix.length));
	if (!fields.length) return false;
	const flag_off = status.stack_offsets?.get(has_flag_name(decl_name));
	if (flag_off === undefined || flag_off < 0) return false;
	const skip = `.Lskip_reclaim_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `ldr x0, [x29, #${flag_off}]\n`);
	emit_asm(status, `cbz x0, ${skip}\n`);
	for (const field of fields) {
		const offset = get_field_offset(decl_type_name, field, status);
		emit_var_address(status, "x0", decl_name);
		emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
		emit_free(status);
	}
	emit_asm(status, `${skip}:\n`);
	return true;
}

/**
 * Drop every heap-string-field record under `prefix` (a variable name plus
 * dot). Used when a slot's ownership is retargeted — the records describe
 * the OLD value, which the caller has just reclaimed or displaced.
 */
export function drop_heap_string_field_records(status: BuildStatus, decl_name: string) {
	if (!status.heap_string_fields?.size) return;
	const prefix = `${decl_name}.`;
	for (const key of Array.from(status.heap_string_fields)) {
		if (key.startsWith(prefix)) status.heap_string_fields.delete(key);
	}
}

export function emit_destroy_for_scope(status: BuildStatus, declarations_before: number) {
	const moved = status.moved ?? new Set();
	const current_scope = status.heap_cleanup_stack?.[status.heap_cleanup_stack.length - 1];
	if (current_scope?.heap_slots.length) {
		for (let i = declarations_before; i < status.scoped_declarations.length; i++) {
			const decl = status.scoped_declarations[i];
			// Recorded heap string fields are released for every decl before
			// the gates below: a string-only value struct is skipped by the
			// struct_needs_destroy gate, and a moved-out struct's records were
			// already dropped by the release (store_T deep-copied them).
			// B1 cutover: an OWNING struct's records are dropped, not freed —
			// the destroy walk frees all string fields unconditionally.
			release_records_for_scope_exit(status, decl, moved);
			if (moved.has(decl.name)) {
				emit_moved_local_cleanup(status, decl);
				continue;
			}
			// An enum-with-data local owns its string payloads (case
			// construction strdups string args) — free them, tag-guarded.
			// RETURN-path cleanup never reaches here, so an enum local that
			// was returned keeps its payload (ownership transferred).
			const scope_enum = decl.type.is_array
				? undefined
				: status.enums.find((e) => e.name === decl.type.name && e.has_associated_data);
			// (An array element read borrows the slot — the array owns it.)
			if (scope_enum && !decl.type.is_array) {
				if (!is_enum_element_read(decl, status.enums)) {
					emit_enum_payload_frees(status, scope_enum.name, decl.name);
				}
				continue;
			}
			if (status.heap_string_arrays?.has(decl.name)) {
				const len = status.heap_string_arrays.get(decl.name)!;
				for (let j = 0; j < len; j++) {
					emit_var_address(status, "x0", decl.name);
					emit_asm(status, `ldr x0, [x0, #${j * 16}]\n`);
					emit_free(status);
				}
				continue;
			}
			if (status.heap_class_arrays?.has(decl.name)) {
				const close_guard = open_nullable_array_guard(status, decl.name);
				emit_asm(status, `str x19, [sp, #-16]!\n`);
				emit_asm(status, `str x20, [sp, #-16]!\n`);
				emit_var_load(status, "x0", decl.name, 8);
				emit_asm(status, `mov x19, x0\n`);
				emit_asm(status, `ldr x20, [x19]\n`);
				const cls_id = (status.label_counter = (status.label_counter ?? 0) + 1);
				emit_asm(status, `cbz x20, .Lskip_cls_${decl.name}_${cls_id}\n`);
				emit_asm(status, `add x19, x19, #8\n`);
				const label = `.Lcls_${decl.name}_${cls_id}`;
				emit_asm(status, `${label}:\n`);
				emit_asm(status, `ldr x0, [x19]\n`);
				emit_class_element_free(status, class_element_name(decl.type, status));
				emit_asm(status, `add x19, x19, #8\n`);
				emit_asm(status, `sub x20, x20, #1\n`);
				emit_asm(status, `cbnz x20, ${label}\n`);
				emit_asm(status, `.Lskip_cls_${decl.name}_${cls_id}:\n`);
				// Free the malloc'd buffer itself (see the heap_slots branch).
				emit_decl_buffer_free(status, decl.name);
				emit_asm(status, `ldr x20, [sp], #16\n`);
				emit_asm(status, `ldr x19, [sp], #16\n`);
				close_guard();
				continue;
			}
			// Heap-allocated arrays (call results, hoisted literals): free the
			// malloc'd buffer — with owned fat-string elements, every slot's
			// ptr half first. This mirrors the no-slots walk below; a scope
			// with ANY class anchor slot takes THIS walk, and a heap array
			// temp in the same scope used to leak here (the arm only existed
			// in the no-slots walk).
			// An owned `mv Array<T>` param: freed by its type (null-checked).
			const owned_param_type = status.owned_array_params?.get(decl.name);
			if (owned_param_type && status.heap_array_vars?.has(decl.name)) {
				emit_var_load(status, "x0", decl.name, 8);
				emit_heap_array_buffer_free(status, owned_param_type);
				continue;
			}
			if (
				status.heap_array_vars?.has(decl.name) &&
				!decl.transferred_to_outer &&
				!decl.moved_to_owner &&
				!decl.is_static_array_literal
			) {
				const close_guard = open_nullable_array_guard(status, decl.name);
				if (status.heap_nested_array_types?.has(decl.name)) {
					emit_asm(status, `str x19, [sp, #-16]!\n`);
					emit_nested_heap_decl_destroy(status, decl.name);
					emit_asm(status, `ldr x19, [sp], #16\n`);
					close_guard();
					continue;
				}
				emit_heap_enum_array_elems_free(status, decl.name, decl.type.name);
				if (status.heap_struct_arrays?.has(decl.name)) {
					// Literal-built Array<owning struct>: destroy each element's
					// fields, then fall through to the buffer free below.
					emit_heap_struct_array_destroy(
						status,
						decl.name,
						status.heap_struct_arrays.get(decl.name)!,
					);
				}
				if (status.heap_owned_string_arrays?.has(decl.name)) {
					emit_asm(status, `str x19, [sp, #-16]!\n`);
					emit_asm(status, `str x20, [sp, #-16]!\n`);
					emit_var_load(status, "x0", decl.name, 8);
					emit_asm(status, `mov x19, x0\n`);
					emit_asm(status, `ldr x20, [x19]\n`);
					emit_asm(status, `add x19, x19, #8\n`);
					const hosa_id = (status.label_counter = (status.label_counter ?? 0) + 1);
					const loop = `.Lhosa_${decl.name}_${hosa_id}`;
					emit_asm(status, `${loop}:\n`);
					emit_asm(status, `cbz x20, .Lhosa_done_${decl.name}_${hosa_id}\n`);
					emit_asm(status, `ldr x0, [x19]\n`);
					emit_free(status);
					emit_asm(status, `add x19, x19, #16\n`);
					emit_asm(status, `sub x20, x20, #1\n`);
					emit_asm(status, `b ${loop}\n`);
					emit_asm(status, `.Lhosa_done_${decl.name}_${hosa_id}:\n`);
					emit_decl_buffer_free(status, decl.name);
					emit_asm(status, `ldr x20, [sp], #16\n`);
					emit_asm(status, `ldr x19, [sp], #16\n`);
					close_guard();
					continue;
				}
				emit_decl_buffer_free(status, decl.name);
				close_guard();
				continue;
			}
			if (status.heap_strings?.has(decl.name)) {
				emit_decl_buffer_free(status, decl.name);
				continue;
			}
			// A TUPLE variable's normalized heap string fields (a
			// string-only tuple local is not destroyed): free each recorded
			// field in place.
			if (emit_tuple_record_frees(status, decl.name)) continue;
			// A func-typed local holding a capturing closure owns a heap env +
			// descriptor (CLOSURE.md Phase 2) — reclaim them (the helper's
			// func arm runs the owned-flag guard; capture-free closures point at
			// static descriptors and are never freed).
			if (decl.type.name === "func") {
				emit_destroy_for_decl(status, decl.name, "func");
				continue;
			}
			// An expression-temp borrow-accessor carrier keeps the slot's
			// ALIAS (its destroy must not free the aliased strings), but
			// `load_T` deep-copied the element's container fields into it —
			// reclaim exactly those (the bounded per-expression-use leak).
			if (is_borrow_accessor_carrier_stamp(decl)) {
				const carrier_struct = resolve_decl_struct(decl, status);
				if (carrier_struct) {
					emit_borrow_carrier_owned_free(status, carrier_struct.struct_type, decl.name);
				}
				continue;
			}
			// A shallow field-struct borrow (e.g. the hoisted `_param_N` copy
			// of `diff.changes`) is not destroyed — the owner frees it.
			if (is_field_struct_borrow(decl)) continue;
			// The `List<Own>.at()` pure borrow is not destroyed either — the
			// load aliased destroy-worthy state the slot owns (see
			// is_pure_borrow_element_load).
			if (is_pure_borrow_element_load(decl, status)) continue;
			if (emit_fixed_array_local_destroys(status, decl)) continue;
			// An ARRAY decl is a buffer, never a struct value: its element
			// type may share a struct's name, but the array arms own the
			// cleanup (a transferred row belongs to the outer buffer).
			if (decl.type.is_array) continue;
			const resolved_decl = resolve_decl_struct(decl, status);
			if (!resolved_decl) continue;
			const struct_type = resolved_decl.struct_type;
			if (!struct_needs_destroy(struct_type, status) && !struct_type.is_class) continue;
			emit_destroy_for_decl(
				status,
				decl.name,
				resolved_decl.type_name,
				undefined,
				resolved_decl.type_args,
				decl.type.is_nullable,
			);
		}
		for (const slot of current_scope.heap_slots) {
			if (slot.var_name && moved.has(slot.var_name)) continue;
			free_anchor_slot(status, slot);
		}
		return;
	}
	for (let i = declarations_before; i < status.scoped_declarations.length; i++) {
		const decl = status.scoped_declarations[i];
		// See the heap_slots branch above: recorded heap string fields are
		// released before the moved / struct_needs_destroy gates.
		// B1 cutover: an OWNING struct's records are dropped, not freed.
		release_records_for_scope_exit(status, decl, moved);
		if (moved.has(decl.name)) {
			emit_moved_local_cleanup(status, decl);
			continue;
		}
		// An enum-with-data local owns its string payloads (see the
		// heap_slots branch above for the ownership contract).
		const scope_enum = decl.type.is_array
			? undefined
			: status.enums.find((e) => e.name === decl.type.name && e.has_associated_data);
		if (scope_enum && !decl.type.is_array) {
			if (!is_enum_element_read(decl, status.enums)) {
				emit_enum_payload_frees(status, scope_enum.name, decl.name);
			}
			continue;
		}
		if (status.heap_string_arrays?.has(decl.name)) {
			// Two layouts share this registry: a HEAP array (the var holds a
			// malloc'd base pointer — length prefix at [base], fat-string
			// slots at [base + 8 + j*16]) and an INLINE stack array (the
			// elements sit directly at the var's frame offset). NULL-guard
			// every free — the audited free wrapper traps on a null pointer.
			const registered = status.heap_string_arrays.get(decl.name)!;
			const len = Math.abs(registered);
			// Unique per EMISSION: this walk can run more than once for the
			// same declaration (the scope exit and the return-path cleanup),
			// and a bare name+index label collided (".Lskip_hsa_strs_0 is
			// already defined" — a large string-literal array failed to
			// assemble).
			const skip_id = (status.label_counter = (status.label_counter ?? 0) + 1);
			// Negative len = INLINE storage (the elements sit at the var's
			// frame offset — literal inits); positive = a heap base pointer
			// (call inits). The heap-slots fast-path variant of this walk
			// sees name/type-only decl entries, so the shape must ride the
			// registry, not the declaration node.
			const heap_based = registered > 0;
			if (heap_based) {
				emit_heap_string_array_walk(status, decl.name, len, skip_id);
			} else {
				for (let j = 0; j < len; j++) {
					emit_var_address(status, "x0", decl.name);
					emit_asm(status, `ldr x0, [x0, #${j * 16}]\n`);
					const skip = `.Lskip_hsa_${decl.name}_${skip_id}_${j}`;
					emit_asm(status, `cbz x0, ${skip}\n`);
					emit_free(status);
					emit_asm(status, `${skip}:\n`);
				}
			}
			continue;
		}
		if (status.heap_class_arrays?.has(decl.name)) {
			const close_guard = open_nullable_array_guard(status, decl.name);
			emit_asm(status, `str x19, [sp, #-16]!\n`);
			emit_asm(status, `str x20, [sp, #-16]!\n`);
			emit_var_load(status, "x0", decl.name, 8);
			emit_asm(status, `mov x19, x0\n`);
			emit_asm(status, `ldr x20, [x19]\n`);
			const cls_id = (status.label_counter = (status.label_counter ?? 0) + 1);
			emit_asm(status, `cbz x20, .Lskip_cls_${decl.name}_${cls_id}\n`);
			emit_asm(status, `add x19, x19, #8\n`);
			const label = `.Lcls_${decl.name}_${cls_id}`;
			emit_asm(status, `${label}:\n`);
			emit_asm(status, `ldr x0, [x19]\n`);
			emit_class_element_free(status, class_element_name(decl.type, status));
			emit_asm(status, `add x19, x19, #8\n`);
			emit_asm(status, `sub x20, x20, #1\n`);
			emit_asm(status, `cbnz x20, ${label}\n`);
			emit_asm(status, `.Lskip_cls_${decl.name}_${cls_id}:\n`);
			// Free the malloc'd buffer itself (see the heap_slots branch).
			emit_decl_buffer_free(status, decl.name);
			emit_asm(status, `ldr x20, [sp], #16\n`);
			emit_asm(status, `ldr x19, [sp], #16\n`);
			close_guard();
			continue;
		}
		// A func-typed local holding a capturing closure owns a heap env +
		// descriptor (CLOSURE.md Phase 2) — reclaim them (the helper's func
		// arm runs the owned-flag guard; capture-free closures point at static
		// descriptors and are never freed).
		if (decl.type.name === "func") {
			emit_destroy_for_decl(status, decl.name, "func");
			continue;
		}
		// Heap-allocated arrays (e.g. from Array.with with a runtime count):
		// the variable holds a malloc'd buffer pointer ([ptr]=length, data
		// follows). Free the buffer. Class/string element arrays are handled
		// by heap_class_arrays/heap_string_arrays above (which `continue`).
		// An owned `mv Array<T>` param: freed by its type (null-checked).
		const owned_param_type = status.owned_array_params?.get(decl.name);
		if (owned_param_type && status.heap_array_vars?.has(decl.name)) {
			emit_var_load(status, "x0", decl.name, 8);
			emit_heap_array_buffer_free(status, owned_param_type);
			continue;
		}
		if (
			status.heap_array_vars?.has(decl.name) &&
			!decl.transferred_to_outer &&
			!decl.moved_to_owner &&
			!decl.is_static_array_literal
		) {
			const close_guard = open_nullable_array_guard(status, decl.name);
			if (status.heap_nested_array_types?.has(decl.name)) {
				emit_asm(status, `str x19, [sp, #-16]!\n`);
				emit_nested_heap_decl_destroy(status, decl.name);
				emit_asm(status, `ldr x19, [sp], #16\n`);
				close_guard();
				continue;
			}
			emit_heap_enum_array_elems_free(status, decl.name, decl.type.name);
			if (status.heap_struct_arrays?.has(decl.name)) {
				// Literal-built Array<owning struct>: destroy each element's
				// fields, then fall through to the buffer free below.
				emit_heap_struct_array_destroy(
					status,
					decl.name,
					status.heap_struct_arrays.get(decl.name)!,
				);
			}
			if (status.heap_owned_string_arrays?.has(decl.name)) {
				// Owned fat-string elements: free every slot's ptr half
				// (16-byte stride, data at buffer+8), then the buffer.
				emit_asm(status, `str x19, [sp, #-16]!\n`);
				emit_asm(status, `str x20, [sp, #-16]!\n`);
				emit_var_load(status, "x0", decl.name, 8);
				emit_asm(status, `mov x19, x0\n`);
				emit_asm(status, `ldr x20, [x19]\n`);
				emit_asm(status, `add x19, x19, #8\n`);
				const hosa_id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const loop = `.Lhosa_${decl.name}_${hosa_id}`;
				emit_asm(status, `${loop}:\n`);
				emit_asm(status, `cbz x20, .Lhosa_done_${decl.name}_${hosa_id}\n`);
				emit_asm(status, `ldr x0, [x19]\n`);
				emit_free(status);
				emit_asm(status, `add x19, x19, #16\n`);
				emit_asm(status, `sub x20, x20, #1\n`);
				emit_asm(status, `b ${loop}\n`);
				emit_asm(status, `.Lhosa_done_${decl.name}_${hosa_id}:\n`);
				emit_decl_buffer_free(status, decl.name);
				emit_asm(status, `ldr x20, [sp], #16\n`);
				emit_asm(status, `ldr x19, [sp], #16\n`);
				close_guard();
				continue;
			}
			emit_decl_buffer_free(status, decl.name);
			close_guard();
			continue;
		}
		if (status.heap_strings?.has(decl.name)) {
			emit_decl_buffer_free(status, decl.name);
			continue;
		}
		// A TUPLE variable's normalized heap string fields (see the
		// heap_slots branch above).
		if (emit_tuple_record_frees(status, decl.name)) continue;
		// An expression-temp borrow-accessor carrier: reclaim the deep-copied
		// container fields but leave the aliased strings alone — see the
		// heap_slots branch above.
		if (is_borrow_accessor_carrier_stamp(decl)) {
			const carrier_struct = resolve_decl_struct(decl, status);
			if (carrier_struct) {
				emit_borrow_carrier_owned_free(status, carrier_struct.struct_type, decl.name);
			}
			continue;
		}
		// A shallow field-struct borrow is not destroyed — see the
		// heap_slots branch above.
		if (is_field_struct_borrow(decl)) continue;
		// The `List<Own>.at()` pure borrow is not destroyed either — the
		// load aliased destroy-worthy state the slot owns (see
		// is_pure_borrow_element_load).
		if (is_pure_borrow_element_load(decl, status)) continue;
		if (emit_fixed_array_local_destroys(status, decl)) continue;
		// An ARRAY decl is a buffer, never a struct value (see the
		// heap-slots walk above).
		if (decl.type.is_array) continue;
		const resolved_decl = resolve_decl_struct(decl, status);
		if (!resolved_decl) continue;
		const struct_type = resolved_decl.struct_type;
		if (!struct_needs_destroy(struct_type, status) && !struct_type.is_class) continue;
		emit_destroy_for_decl(
			status,
			decl.name,
			resolved_decl.type_name,
			undefined,
			resolved_decl.type_args,
			decl.type.is_nullable,
		);
	}
}

/**
 * The locals a jump out of the loop leaves that the cleanup frames don't
 * record (heap arrays, tuples' strings, closures), from every scope frame
 * inside the loop: freed as a `return` frees them.
 */
function emit_loop_frame_frees(status: BuildStatus, frame_depth: number): void {
	const moved = status.moved ?? new Set<string>();
	for (const decl of all_scope_frames(status).slice(frame_depth).flat()) {
		if (moved.has(decl.name) || status.in_flight_declarations?.has(decl)) continue;
		if (decl.type.is_array) {
			if (decl.moved_to_owner || decl.transferred_to_outer || decl.is_static_array_literal) {
				continue;
			}
			// A string array registered with its frame's heap strings is
			// freed by the frame walk below.
			if (status.heap_string_arrays?.has(decl.name)) continue;
			emit_heap_array_decl_destroy(status, decl.name, decl.type.name);
		} else if (decl.type.name === "func") {
			emit_destroy_for_decl(status, decl.name, "func");
		} else {
			emit_tuple_record_frees(status, decl.name);
		}
	}
}

export function emit_cleanup_to_loop_depth(status: BuildStatus) {
	// Match-scrutinee temps opened inside this loop (loop_depth counts
	// loop_labels on this backend) die with the jump out of it.
	for (const reclaim of status.exit_reclaims ?? []) {
		if (
			reclaim.owner === status.function_return_label &&
			reclaim.loop_depth >= (status.loop_labels?.length ?? 0)
		) {
			reclaim.emit();
		}
	}
	const loop = status.loop_labels?.[status.loop_labels.length - 1];
	if (loop?.frame_depth !== undefined) emit_loop_frame_frees(status, loop.frame_depth);
	if (!loop?.cleanup_depth || !status.heap_cleanup_stack) return;
	const depth = loop.cleanup_depth;
	for (let i = status.heap_cleanup_stack.length - 1; i >= depth; i--) {
		const scope = status.heap_cleanup_stack[i];
		const moved = status.moved ?? new Set<string>();
		for (const entry of scope.struct_decls) {
			if (moved.has(entry.name)) {
				// A CONDITIONAL move (the mv site sits in a branch this
				// break/continue path skipped) leaves the local owning its
				// value: the runtime owns-flag (mv_owns_flag) decides, exactly
				// like the scope-exit destroy's emit_moved_local_cleanup.
				// Skipping statically here leaked the not-moved path's copy
				// every iteration. Entries without a flag keep the static
				// skip (transferred for good — nothing owned to reclaim).
				if (status.mv_owns_flag?.get(entry.name) !== undefined) {
					emit_moved_local_cleanup(status, {
						name: entry.name,
						type: {
							name: entry.type_name,
							type_args: entry.type_args,
							is_nullable: entry.is_nullable,
						},
					});
				}
				continue;
			}
			// (`if list.at(i).name == x { continue }`: the element is the
			// list's, as on the `return` path.)
			if (entry.decl && emit_borrow_carrier_exit_free(status, entry.decl)) continue;
			emit_destroy_for_decl(
				status,
				entry.name,
				entry.type_name,
				undefined,
				entry.type_args,
				entry.is_nullable,
			);
		}
		for (const name of scope.heap_strings) {
			if (moved.has(name)) {
				// A CONDITIONAL return-move (the `return <local>` sits in a
				// branch this break/continue path skipped) leaves the local
				// owning its heap copy: the runtime flag decides (0 = owns).
				// The static skip leaked the copy here. Entries without a
				// flag keep the static skip.
				const owns_flag = status.mv_owns_flag?.get(name);
				if (owns_flag === undefined) continue;
				const skip = `.Lskip_mvowns_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				emit_asm(status, `ldr x9, [x29, #${owns_flag}]\n`);
				emit_asm(status, `cbnz x9, ${skip}\n`);
				emit_var_load(status, "x0", name, 8);
				emit_free(status);
				emit_asm(status, `${skip}:\n`);
				continue;
			}
			if (status.heap_string_arrays?.has(name)) {
				const registered = status.heap_string_arrays.get(name)!;
				const len = Math.abs(registered);
				// Fat-string slots: INLINE arrays stride 16 from the var's
				// frame offset; heap arrays stride 16 from base+8 (the length
				// prefix occupies [base]).
				for (let j = 0; j < len; j++) {
					emit_var_address(status, "x0", name);
					emit_asm(status, `ldr x0, [x0, #${registered < 0 ? j * 16 : 8 + j * 16}]\n`);
					emit_free(status);
				}
				continue;
			}
			if (!status.heap_strings?.has(name)) continue;
			emit_var_load(status, "x0", name, 8);
			emit_free(status);
		}
		// Class anchors last: the destroys above may read through them.
		for (const slot of scope.heap_slots) free_anchor_slot(status, slot);
	}
}

/**
 * When a heap-returning call's result is captured into an owned variable
 * (e.g. `var Box a = make(Box(5))`), the result is anchored as a fresh owner.
 * But if the call also received a same-type class temporary as a non-mv arg
 * (the hoisted `_param_N` for `Box(5)`), that temporary is anchored too — and
 * the function may return the very same instance (e.g. `return x ?? fallback`),
 * so both anchors point at one allocation and one gets double-freed. The
 * result variable supersedes the temporary, so release the temporary's anchor
 * (mark it moved) to consolidate to a single owner. WHICH temporaries are
 * superseded is the shared decision in
 * `build_common/temp_anchor_consolidation.ts`; this side's action is marking
 * the anchor slot moved.
 */
export function consolidate_temp_anchors(
	status: BuildStatus,
	call_node: { node_type?: string; params?: any[]; move_param_indices?: number[] } | undefined,
	result_type_name: string | undefined,
) {
	for (const pname of superseded_param_temp_names(status, call_node, result_type_name)) {
		if (find_anchor_slot(status, pname) === undefined) continue;
		if (!status.moved) status.moved = new Set<string>();
		status.moved.add(pname);
		mark_local_moved_flag(status, pname);
	}
}

/**
 * Set an owning `mv` value-struct local's runtime moved flag (1 = moved out)
 * if it has one. Called from every move-marking path (call args, returns,
 * closure captures, tuple move owners) so the flag-guarded scope-exit destroy
 * skips the moved path and still reclaims the not-moved path.
 */
export function mark_local_moved_flag(status: BuildStatus, name: string) {
	// A func local's owned flag (1 = owns) is cleared by a move out.
	const closure_flag = status.stack_offsets?.get(closure_owned_slot(name));
	if (closure_flag !== undefined) {
		emit_asm(status, `str xzr, [x29, #${closure_flag}]\n`);
	}
	// A nullable struct local is null once moved, so its (null-guarded) frees
	// skip it on that path only.
	const null_flag = nullable_struct_flag(status, name);
	if (null_flag !== undefined) emit_asm(status, `str xzr, [x29, #${null_flag}]\n`);
	const flag = status.mv_owns_flag?.get(name);
	if (flag !== undefined) {
		// x9 may be live at the call site (e.g. a `mv` field-store holds the
		// destination address there), so park it across the flag set.
		emit_asm(status, `str x9, [sp, #-16]!\n`);
		emit_asm(status, `mov x9, #1\n`);
		emit_asm(status, `str x9, [x29, #${flag}]\n`);
		emit_asm(status, `ldr x9, [sp], #16\n`);
	}
}

/** The frame offset of a `mv struct` local's null flag, when it's nullable. */
export function nullable_struct_flag(status: BuildStatus, name: string): number | undefined {
	const type = all_scope_frames(status)
		.flat()
		.findLast((d) => d.name === name)?.type;
	if (!type || type.is_array || !is_nullable_struct_type(type, status)) return undefined;
	const struct = resolve_struct_type(type, status);
	if (!struct?.is_owning || /^_(Tuple|Anon)_/.test(struct.name)) return undefined;
	const offset = status.stack_offsets?.get(has_flag_name(name));
	return offset !== undefined && offset >= 0 ? offset : undefined;
}

/**
 * Mark a call's `mv` argument moved, except an enum-with-data value passed
 * to a struct `#init`: the init copies enum fields, so the caller still
 * reclaims its own at scope exit (the general call path's rule —
 * build_function_call_node). An enum case constructor moves its payload.
 */
export function mark_moved_arg(
	call: { name?: string; params: BaseNode[] },
	idx: number,
	status: BuildStatus,
) {
	const value = call.params[idx] as
		| { node_type?: string; value?: unknown; type?: { name?: string; is_array?: boolean } }
		| undefined;
	const is_init = structs_named(status.structs, call.name).some((s) => !s.is_class);
	if (is_init && value?.node_type === "value") {
		const decl = all_scope_frames(status)
			.flat()
			.find((d) => d.name === value.value);
		const type = decl?.type ?? value.type;
		if (
			type?.name &&
			!type.is_array &&
			status.enums.some((e) => e.name === type.name && e.has_associated_data)
		) {
			return;
		}
	}
	mark_moved_if_struct(value, status);
}

export function mark_moved_if_struct(
	value: any,
	status: BuildStatus,
	opts?: { for_return?: boolean },
) {
	if (value?.node_type !== "value") return;
	const var_name = value.value;
	const var_type = value.type;
	if (!var_type) return;
	// Search every scope frame: a `mv`/`return` inside an if/loop body must
	// still recognize (and mark) locals declared in enclosing scopes.
	const is_local = all_scope_frames(status).some((frame) => frame.some((d) => d.name === var_name));
	const has_anchor = find_anchor_slot(status, var_name) !== undefined;
	const is_class_param =
		!!status.moved_class_params?.has(var_name) ||
		(!!status.function_param_regs?.has(var_name) && is_struct_type(var_type.name, status));
	// A frame local declared outside the current block body (an `async`
	// block's spawn moving an enclosing local) is not in the block's scope
	// frames, but its runtime moved flag is still live.
	const has_owns_flag = !!status.mv_owns_flag?.has(var_name);
	if (!is_local && !has_anchor && !is_class_param && !has_owns_flag) return;
	// An `Array<T>` buffer moved into a `mv` parameter (an owning struct's
	// auto-init field): the new owner frees it. The move may sit on one
	// branch only, so the donor's scope-exit free can't be dropped
	// statically (the other path would leak): clear the donor's slot HERE,
	// at runtime, and null-guard its walks like an `Array<T>?` local's — the
	// moved path frees nothing, every other path frees the buffer. (This
	// runs after the call consumed the argument; `xzr` keeps the call's
	// result registers intact. Returns keep their own heap-array path.)
	if (!opts?.for_return && is_local && status.heap_array_vars?.has(var_name)) {
		emit_var_store(status, "xzr", var_name, 8);
		if (!status.nullable_heap_array_vars) status.nullable_heap_array_vars = new Set();
		status.nullable_heap_array_vars.add(var_name);
		return;
	}
	if (opts?.for_return && var_type.is_array && status.heap_array_vars?.has(var_name)) return;
	const is_struct = is_struct_type(var_type.name, status);
	// An enum-with-data value is multi-word and mv (its payloads transfer
	// with the blob): a moved-out enum local must be skipped by the cleanup
	// exactly like a moved struct. A trait handle is a boxed, mv pointer
	// (STRUCT_PLAN_3 B4): a moved trait local/anchor (the hoisted `_param_N`
	// box consumed by a `mv Trait` parameter, a donor handle) must be
	// skipped the same way, or its anchor slot frees the container's element.
	const is_trait = !!status.traits.find((t) => t.name === var_type.name);
	const is_enum_with_data = !!status.enums.find(
		(e) => e.name === var_type.name && e.has_associated_data,
	);
	if (is_struct || is_enum_with_data || is_trait) {
		if (!status.moved) status.moved = new Set<string>();
		status.moved.add(var_name);
		// An owning mv value-struct local carries a runtime "moved" flag
		// (0 = owns, 1 = moved out) so a CONDITIONAL move leaves the not-moved
		// path's scope-exit destroy live (see mv_owns_flag). Mark it moved here.
		mark_local_moved_flag(status, var_name);
	}
	// A RETURNED heap string transfers ownership to the caller (the return
	// cleanup must not free it) — but only in return context (for_return). A
	// plain `string` arg to a `mv string` param transfers through the
	// dedicated transfer_string_donor helper (the D3 argument convention —
	// the callee owns and frees the buffer). A string field of a moved VALUE
	// struct is likewise released at scope exit via heap_string_fields —
	// store_T deep-copied it.
	if (opts?.for_return && status.heap_strings?.has(var_name)) {
		if (!status.moved) status.moved = new Set<string>();
		status.moved.add(var_name);
		// Set the runtime moved flag: the transfer is conditional (the
		// return may sit in a branch), so paths that skip it still own the
		// heap copy and their flag-guarded cleanup reclaims it.
		mark_local_moved_flag(status, var_name);
	}
}

/**
 * D3 argument/field-store transfer for a NAMED string donor: the callee (or
 * the stored field) now owns the buffer, so the donor's scope-exit free is
 * suppressed — statically via `moved` and, when the donor is a frame-local
 * owning string, through its runtime owns-flag (a CONDITIONAL transfer — the
 * call or store sits in a branch — keeps the not-taken path's cleanup live).
 * Returns false when the name is not a recorded heap-string donor (a rodata
 * literal alias, a borrow, an already-moved name): the caller must
 * materialize an owned copy instead — there is nothing to transfer.
 */
export function transfer_string_donor(status: BuildStatus, name: string | undefined): boolean {
	if (!name || !status.heap_strings?.has(name)) return false;
	if (!status.moved) status.moved = new Set<string>();
	status.moved.add(name);
	mark_local_moved_flag(status, name);
	return true;
}

/**
 * STRUCT_PLAN_3 B1 cutover: strdup the string fields an OWNING binding's
 * scope-exit destroy will free UNCONDITIONALLY — the direct plain strings,
 * plus (recursively) the strings of nested struct fields whose
 * `<Inner>_destroy` the destroy walk invokes and whose body frees strings:
 * an auto-generated destroy (free_strings=true) or a mv struct's user
 * destroy (the trailing mv walk). A NON-mv nested struct with a USER
 * destroy frees no strings — descending there would leak the strdups. Used
 * when a mv binding is initialized from a container borrow accessor
 * (`var p = people.at(i)`): the copy aliases the slot's bytes, so the
 * binding must own independent copies before its destroy runs.
 */
export function emit_owning_field_strdups_at(
	status: BuildStatus,
	struct_name: string,
	base_reg: string,
	base_offset = 0,
) {
	const struct = structs_named(status.structs, struct_name).find(
		(s) => !s.is_simple_type && !s.is_class,
	);
	if (!struct) return;
	emit_string_field_strdups_at(status, struct_name, base_reg, base_offset);
	for (const field of struct.fields) {
		if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
		const field_struct = structs_named(status.structs, field.type.name).find(
			(s) => !s.is_simple_type && !s.is_class,
		);
		if (!field_struct) continue;
		// The mv load_T deep-copy (field_load_deep_copy) already replaced this
		// field with an independent `<Inner>_copy` — its strings are heap
		// bytes the binding owns outright; strdup'ing again would orphan the
		// first copy (a per-binding leak). The load skips a nullable field
		// (its bytes may be garbage), so that one still detaches here.
		if (!field.type.is_nullable && field_load_deep_copy(field_struct, status)) continue;
		const nested_frees_strings = has_destroy(field_struct)
			? owns_strings_uniformly(field_struct)
			: struct_needs_auto_destroy(field_struct, status);
		if (!nested_frees_strings) continue;
		// A nullable nested field's bytes are stale garbage when the
		// companion `_has` flag is 0 (the destroy is flag-guarded the same
		// way) — strdup'ing garbage would crash. Guard the recursion on the
		// flag. The strdup calls below re-derive base_reg themselves, so the
		// branch only wraps them.
		const nested_off = base_offset + get_field_offset(struct_name, field.name, status);
		if (is_nullable_struct_type(field.type, status)) {
			// The flag sits in the struct at base_offset; the skip lands on
			// the pop, so both paths restore base_reg and the stack.
			const has_off = base_offset + get_field_has_offset(struct_name, field.name, status);
			const skip = `.Lskip_nested_hsa_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `str ${base_reg}, [sp, #-16]!\n`);
			emit_asm(status, `ldrb w9, [${base_reg}, #${has_off}]\n`);
			emit_asm(status, `cbz w9, ${skip}\n`);
			emit_owning_field_strdups_at(status, field_struct.name, base_reg, nested_off);
			emit_asm(status, `${skip}:\n`);
			emit_asm(status, `ldr ${base_reg}, [sp], #16\n`);
			continue;
		}
		emit_owning_field_strdups_at(status, field_struct.name, base_reg, nested_off);
	}
}

/**
 * strdup the UNRECORDED direct string fields of a value struct whose base is
 * in `base_reg` (+ base_offset) — the return-boundary normalization: the
 * sret byte-copy transfers the RECORDED (heap) fields raw, but unrecorded
 * fields may hold rodata/borrowed bytes the caller cannot free, so they are
 * deep-copied here and the returned struct is uniformly heap-owned.
 */
export function emit_string_field_strdups_at(
	status: BuildStatus,
	struct_name: string,
	base_reg: string,
	base_offset = 0,
	skip_fields?: Set<string>,
) {
	const struct = structs_named(status.structs, struct_name).find(
		(s) => !s.is_simple_type && !s.is_class,
	);
	if (!struct) return;
	// A tuple's strings include those of the tuples nested in it.
	const names = struct_name.startsWith("_Tuple_")
		? tuple_string_paths(struct_name, status)
		: direct_string_fields(struct).map((f) => f.name);
	for (const name of names) {
		if (skip_fields?.has(name)) continue;
		const off = base_offset + get_field_offset(struct_name, name, status);
		// The strdup bl clobbers base_reg (and the pair load would clobber it
		// when base_reg is x0) — spill the base BEFORE the load, strdup, then
		// restore and store the owned pair.
		emit_asm(status, `str ${base_reg}, [sp, #-16]!\n`);
		emit_string_pair_load_at(status, base_reg, off);
		// A NULL pair (`{NULL, 0}`) stays null: strdup on a null ptr would
		// crash / fabricate a non-null empty string. The guard is
		// UNCONDITIONAL — a non-nullable-typed field can still hold NULL at
		// runtime (JsonNode.text's `unsafe` NULL sentinel: "NULL means no
		// text"), matching the C backend's `nomen_str_dup` null check.
		{
			const skip_label = `.Lskip_nullable_strdup_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `mov x13, x0\n`);
			emit_asm(status, `cbz x0, ${skip_label}\n`);
			emit_strdup_string(status);
			emit_asm(status, `mov x13, x0\n`);
			emit_asm(status, `${skip_label}:\n`);
			emit_asm(status, `ldr ${base_reg}, [sp], #16\n`);
			emit_pair_store_to(status, base_reg, off, "x13", "x1");
		}
	}
}

/**
 * Free the string fields recorded as owned by the tuple local `name`
 * (`heap_string_tuple_fields`), at a scope exit or a return. Returns
 * whether that is all its cleanup: a tuple that also holds an owning struct
 * (`[make(), "a" + "b"]`) still has its struct's destroy to run.
 */
export function emit_tuple_record_frees(status: BuildStatus, name: string): boolean {
	const field_offsets = status.heap_string_tuple_fields?.get(name);
	if (!field_offsets?.length) return false;
	const var_offset = status.stack_offsets?.get(name);
	if (var_offset === undefined || var_offset < 0) return false;
	for (const field_offset of field_offsets) {
		emit_asm(status, `add x0, x29, #${var_offset}\n`);
		emit_asm(status, `ldr x0, [x0, #${field_offset}]\n`);
		emit_free(status);
	}
	const decl = all_scope_frames(status)
		.flat()
		.findLast((d) => d.name === name);
	const tuple = decl && resolve_decl_struct(decl, status);
	return !tuple || !struct_needs_destroy(tuple.struct_type, status);
}

/** The frame-slot name of a func local's runtime "owns its closure" flag. */
export function closure_owned_slot(name: string): string {
	return `_closure_owned_${name}`;
}

/**
 * Free the heap buffer a local points at: load it and call free, unless the
 * local's buffer lives in this frame (a borrowed call-argument temp, see
 * DeclarationNode.stack_buffer), which is left alone.
 */
function emit_decl_buffer_free(status: BuildStatus, name: string): void {
	if (status.stack_buffer_arrays?.has(name)) return;
	emit_var_load(status, "x0", name, 8);
	emit_free(status);
}

/**
 * The fields moved out of `name` (a partial move): a local is keyed by its
 * scope declaration, an owned parameter (not in a scope frame) by name in
 * the current function's `partial_param_moves`.
 */
export function partial_moved_fields_for(
	status: BuildStatus,
	name: string,
): Set<string> | undefined {
	const decl = all_scope_frames(status)
		.flat()
		.findLast((d) => d.name === name);
	return decl ? partially_moved_fields(decl) : status.partial_param_moves?.get(name);
}

/** Record `mv root.field` (a partial move) for the root's teardown. */
export function note_partial_move(status: BuildStatus, root: string, field: string): void {
	const decl = all_scope_frames(status)
		.flat()
		.findLast((d) => d.name === root);
	if (decl) {
		record_partial_move(decl, field);
	} else {
		status.partial_param_moves ??= new Map();
		let set = status.partial_param_moves.get(root);
		if (!set) status.partial_param_moves.set(root, (set = new Set()));
		set.add(field);
	}
	// The field's heap-string record moves with it (never freed here).
	status.heap_string_fields?.delete(`${root}.${field}`);
}

/** The fields a partial move took out of the owned parameter `name`. */
export function param_partial_moves(status: BuildStatus, name: string): Set<string> | undefined {
	return status.partial_param_moves?.get(name);
}
