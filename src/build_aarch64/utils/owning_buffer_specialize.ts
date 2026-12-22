import type BuildStatus from "../../build_c/BuildStatus.ts";
import { box_field_mono, enum_copy_is_deep } from "../../build_common/box_clone.ts";
import {
	enum_payload_deep_copy_struct,
	enum_payload_destroy_struct,
	field_load_deep_copy,
	has_destroy,
	struct_needs_destroy,
} from "../../build_common/destroy_analysis.ts";
import { has_string_fields, owns_strings_uniformly } from "../../build_common/has_string_fields.ts";
import { resolve_struct_type } from "../../build_common/mono_name.ts";
import { packed_own_fields } from "../../build_common/struct_packing.ts";
import type EnumNode from "../../nodes/EnumNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import aarch64_size from "./aarch64_size.ts";
import { emit_free, emit_strdup } from "./audit.ts";
import { emit_enum_payload_frees_at, emit_enum_payload_strdups_at } from "./auto_destroy.ts";
import { ensure_box_clone_aarch64 } from "./box_clone.ts";
import { emit_asm } from "./code_buffer.ts";
import { frame_reservation } from "./stack_var.ts";
import {
	get_enum_case_index,
	get_enum_payload_offset,
	get_enum_size,
	get_struct_size,
	get_type_size,
} from "./struct_layout.ts";

/**
 * Detect whether a monomorphized struct is a `Buffer_<T>` whose element type
 * `T` is a value struct that owns heap data (string fields). Mirrors the C
 * backend's owning_buffer_element — see that file for the full rationale.
 * `string` elements use a separate mv path (see below).
 */
export function owning_buffer_element_aarch64(
	node: StructNode,
	status: BuildStatus,
): StructNode | undefined {
	if (!node.name.startsWith("Buffer_")) return undefined;
	const elem_name = node.name.substring("Buffer_".length);
	const elem = status.structs.find(
		(s) => s.name === elem_name && !s.is_simple_type && !s.is_generic,
	);
	if (!elem || elem.is_class) return undefined;
	// Mirror the C backend's `has_owning_fields`: string fields need the
	// deep-copy store/destroy, and so do mv container fields (`List<T>`
	// members — the shallow primitives would alias the source's buffer and
	// double-free at teardown).
	if (!has_string_fields(elem, status) && !struct_needs_destroy(elem, status)) return undefined;
	return elem;
}

/**
 * STRUCT_PLAN_3 B1 cutover: whether this call targets a Buffer_<T> primitive
 * whose mono method was emitted from the OWNING specialization — the raw
 * `inline` body must not be spliced at the call site (it assumes trivially
 * destructible elements); the specialized method runs the strdup/transfer/
 * reclaim dance the uniform-heap contract needs.
 */
const OWNING_SPECIALIZED_PRIMITIVES = new Set([
	"store",
	"replace",
	"shift",
	"load",
	"modify",
	"move",
]);
export function owns_specialized_primitive(
	target_struct: StructNode,
	func_name: string,
	status: BuildStatus,
): boolean {
	if (!OWNING_SPECIALIZED_PRIMITIVES.has(func_name)) return false;
	const elem = owning_buffer_element_aarch64(target_struct, status);
	return !!elem;
}

/**
 * The emission-side twin: a mono Buffer_<T> whose element has mv fields
 * must emit standalone bodies for the specialized primitives even when they
 * are user-marked `inline` (the splice barrier routes call sites here).
 * Tolerates a not-yet-registered element (system-TU gather order): the NAME
 * check alone would over-emit primitives for trivial elements — harmless
 * (a standalone body nobody splices) — so prefer precision when the element
 * resolves, fall back to the has_string_fields-free structural test.
 */
export function owns_specialized_primitive_for(
	target_struct: StructNode,
	func_name: string,
	status: BuildStatus,
): boolean {
	if (!OWNING_SPECIALIZED_PRIMITIVES.has(func_name)) return false;
	const elem = owning_buffer_element_aarch64(target_struct, status);
	return !!elem;
}

/**
 * A `Buffer<string>` owns an independent heap copy of each slot (strdup on
 * store_T, free+strdup on replace_T, per-slot free on #destroy). See the C
 * backend's owning_buffer_is_string_elem for the rationale.
 */
export function owning_buffer_is_string_elem_aarch64(node: StructNode): boolean {
	return node.name === "Buffer_string";
}

/**
 * Detect a `Buffer_<E>` whose element is an enum-with-data carrying OWNED
 * payloads with an independent-copy story (string payloads — always heap —
 * or mv-struct payloads whose `copy` deep-copies; class/trait payloads and
 * owning struct payloads without a copy story cannot be independently
 * deep-copied — case construction transfers their ownership). Mirrors the C
 * backend's owning_buffer_enum_element.
 */
export function owning_buffer_enum_element_aarch64(
	node: StructNode,
	status: BuildStatus,
): EnumNode | undefined {
	if (!node.name.startsWith("Buffer_")) return undefined;
	const elem_name = node.name.substring("Buffer_".length);
	const elem = status.enums.find((e) => e.name === elem_name && !e.is_generic);
	if (!elem?.has_associated_data) return undefined;
	let has_owned = false;
	for (const c of elem.cases) {
		for (const p of c.params) {
			if (p.type.name === "string" && !p.type.is_array) {
				has_owned = true;
				continue;
			}
			const ps = status.structs.find((s) => s.name === p.type.name);
			if (ps?.is_class || status.traits.find((t) => t.name === p.type.name)) return undefined;
			if (enum_payload_destroy_struct(p, status)) {
				if (!enum_payload_deep_copy_struct(p, status)) return undefined;
				has_owned = true;
			}
		}
	}
	return has_owned ? elem : undefined;
}

/**
 * Owning-enum `store_T` / `replace_T` / `load_T` for the aarch64 backend.
 * Registers: `self_reg` holds the Buffer pointer (x0 inline, x19 standalone),
 * x1 = i, x2 = val address (store/replace); load returns through x8 (sret).
 * The slot takes an independent strdup of the active case's string payloads
 * (store/replace) and a load deep-copies so the caller owns its result.
 */
function emit_enum_store_T(enum_node: EnumNode, status: BuildStatus, self_reg: string) {
	const T_SIZE = get_enum_size(enum_node.name, status);
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `ldr x20, [${self_reg}, #8]\n`);
	emit_asm(status, `mov x22, #${T_SIZE}\n`);
	emit_asm(status, `madd x20, x1, x22, x20\n`);
	emit_asm(status, `mov x21, x2\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_asm(status, `mov x1, x21\n`);
	emit_asm(status, `mov x2, x22\n`);
	emit_asm(status, `bl _memcpy\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_enum_payload_strdups_at(status, enum_node.name, "x20");
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

function emit_enum_replace_T(enum_node: EnumNode, status: BuildStatus, self_reg: string) {
	const T_SIZE = get_enum_size(enum_node.name, status);
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `ldr x20, [${self_reg}, #8]\n`);
	emit_asm(status, `mov x22, #${T_SIZE}\n`);
	emit_asm(status, `madd x20, x1, x22, x20\n`);
	emit_asm(status, `mov x21, x2\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_enum_payload_frees_at(status, enum_node.name, "x20");
	emit_asm(status, `mov x0, x20\n`);
	emit_asm(status, `mov x1, x21\n`);
	emit_asm(status, `mov x2, x22\n`);
	emit_asm(status, `bl _memcpy\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_enum_payload_strdups_at(status, enum_node.name, "x20");
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

function emit_enum_load_T(enum_node: EnumNode, status: BuildStatus, self_reg: string) {
	const T_SIZE = get_enum_size(enum_node.name, status);
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `ldr x20, [${self_reg}, #8]\n`);
	emit_asm(status, `mov x3, #${T_SIZE}\n`);
	emit_asm(status, `madd x20, x1, x3, x20\n`);
	emit_asm(status, `mov x21, x8\n`);
	emit_asm(status, `mov x0, x21\n`);
	emit_asm(status, `mov x1, x20\n`);
	emit_asm(status, `mov x2, #${T_SIZE}\n`);
	emit_asm(status, `bl _memcpy\n`);
	emit_asm(status, `mov x0, x21\n`);
	emit_enum_payload_strdups_at(status, enum_node.name, "x21");
	emit_asm(status, `mov x0, x21\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

function emit_enum_shift_T(enum_node: EnumNode, status: BuildStatus, self_reg: string) {
	const T_SIZE = get_enum_size(enum_node.name, status);
	const done = `.Lown_esh_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `ldr x9, [${self_reg}, #8]\n`);
	emit_asm(status, `mov x22, #${T_SIZE}\n`);
	emit_asm(status, `madd x20, x1, x22, x9\n`);
	emit_asm(status, `madd x21, x2, x22, x9\n`);
	emit_asm(status, `cmp x20, x21\n`);
	emit_asm(status, `b.eq ${done}\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_enum_payload_frees_at(status, enum_node.name, "x20");
	emit_asm(status, `mov x0, x20\n`);
	emit_asm(status, `mov x1, x21\n`);
	emit_asm(status, `mov x2, x22\n`);
	emit_asm(status, `bl _memcpy\n`);
	emit_asm(status, `mov x0, x21\n`);
	emit_asm(status, `mov x1, #0\n`);
	emit_asm(status, `mov x2, x22\n`);
	emit_asm(status, `bl _memset\n`);
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * Collect the (name, offset) pairs for every string field in the element
 * struct, including those nested inside mv sub-structs. Used by the
 * specialized Buffer methods to strdup/free per field. `view T` fields are
 * excluded: they own nothing and their byte-copy in the slot IS the value.
 */
function collect_string_fields(
	elem: StructNode,
	status: BuildStatus,
	base_offset = 0,
): { offset: number }[] {
	const result: { offset: number }[] = [];
	let offset = 8; // VT_SIZE prefix
	// Packed layout order — the cursor below is unaligned and relies on the
	// packed order being gap-free (struct_packing.ts).
	for (const field of packed_own_fields(elem)) {
		if (field.type.is_ref) {
			offset += get_type_size(field.type, status);
			continue;
		}
		if (field.type.is_view) {
			// 16-byte non-mv pair — advance the layout cursor, no record.
			offset += get_type_size(field.type, status);
			continue;
		}
		if (field.type.name === "string" && !field.type.is_array) {
			result.push({ offset: base_offset + offset });
			offset += aarch64_size("string");
		} else {
			const field_struct = status.structs.find(
				(s) => s.name === field.type.name && !s.is_simple_type && !s.is_generic,
			);
			if (field_struct && !field_struct.is_class && has_string_fields(field_struct, status)) {
				result.push(...collect_string_fields(field_struct, status, base_offset + offset));
			}
			offset += get_type_size(field.type, status);
		}
	}
	return result;
}

/**
 * Collect the (offset, size) pairs of every owned CONTAINER field (`List<T>`/
 * `Buffer<T>`/… mono with a `#destroy`) the element's teardown would reclaim.
 * The mv store_T/replace_T memcpy the source's bytes into the slot, so
 * zeroing these fields of the SOURCE completes the ownership transfer: the
 * slot is the sole owner and the source's own teardown (when it still runs)
 * finds zeroed fields. Nested value struct fields recurse so their container
 * leaves are zeroed at their own flat offsets; their string fields are
 * untouched (the slot owns the strdup'd copies via collect_string_fields).
 * Mirrors the C backend's `emit_transfer_owning_fields`. `view T`/nullable
 * fields are skipped; class/enum payload fields are left alone (recorded in
 * FOLLOWUP.md).
 */
function collect_transfer_fields(
	elem: StructNode,
	status: BuildStatus,
	base_offset = 0,
): { offset: number; size: number }[] {
	const result: { offset: number; size: number }[] = [];
	let offset = 8; // VT_SIZE prefix
	// Packed layout order (struct_packing.ts) keeps the unaligned cursor exact.
	for (const field of packed_own_fields(elem)) {
		const size = get_type_size(field.type, status);
		// A `Box<T>` field TRANSFERS (nullable included — the donor's teardown
		// is null-guarded, so zeroing removes it from that reclaim): the slot
		// took the wrapper pointer's bytes and is the sole owner now.
		const box_mono = box_field_mono(field.type, status);
		if (box_mono) {
			result.push({ offset: base_offset + offset, size });
			offset += size;
			continue;
		}
		if (
			!field.type.is_ref &&
			!field.type.is_view &&
			!field.type.is_array &&
			!field.type.is_nullable
		) {
			const field_struct = resolve_struct_type(field.type, status);
			if (field_struct && !field_struct.is_class) {
				if (has_destroy(field_struct)) {
					result.push({ offset: base_offset + offset, size });
				} else if (struct_needs_destroy(field_struct, status)) {
					result.push(...collect_transfer_fields(field_struct, status, base_offset + offset));
				}
			}
		}
		offset += size;
	}
	return result;
}

/**
 * Emit `memset(&src.field, 0, size)` for every owned field collected by
 * `collect_transfer_fields`. `src` is the register holding the SOURCE struct
 * address (x2 inline / x21 standalone for store_T). Clobbers x0-x2.
 */
function emit_transfer_owning_fields(
	status: BuildStatus,
	src: string,
	fields: { offset: number; size: number }[],
) {
	for (const { offset, size } of fields) {
		emit_asm(status, `add x0, ${src}, #${offset}\n`);
		emit_asm(status, `mov x1, #0\n`);
		emit_asm(status, `mov x2, #${size}\n`);
		emit_asm(status, `bl _memset\n`);
	}
}

/**
 * Emit the deep-copy half of mv load_T into the sret buffer (x8): for
 * each field that `field_load_deep_copy` accepts (the containers, and
 * nested mv user structs whose auto-derived `copy` is deep), replace the
 * shallow-copied field with `<Mono>_copy(&slot.field)` (sret → the sret
 * buffer's field; self == x8 is safe — the copy reads its input before the
 * final result write); a `Box<T>` field is cloned, and an enum-with-data
 * field whose payloads are all deep-copyable gets its string payloads
 * strdup'd in place (the enum_copy_is_deep gate). Mirrors the C backend's
 * `emit_load_deep_copy_fields`.
 * `sret` is the register holding the returned struct's address; `slot` holds
 * the source slot's address (the copy reads from the slot, writes to sret).
 */
function emit_load_deep_copy_fields(
	elem: StructNode,
	status: BuildStatus,
	sret: string,
	slot: string,
): void {
	let offset = 8; // VT_SIZE prefix
	// Packed layout order (struct_packing.ts) keeps the unaligned cursor exact.
	for (const field of packed_own_fields(elem)) {
		const size = get_type_size(field.type, status);
		// Plain string fields stay BORROWED on load: expression-temp consumers
		// (`a.get(r).label`) never reclaim the loaded temp, so a strdup here
		// would leak per expression use (the pre-B1 convention, still sound —
		// the slot keeps ownership; a BINDING of a load result is given its
		// own strdup at the binding (the B1 repair arm) and frees that at
		// scope exit).
		if (!field.type.is_ref && !field.type.is_view && field.type.name === "string") {
			offset += size;
			continue;
		}
		if (
			!field.type.is_ref &&
			!field.type.is_view &&
			!field.type.is_array &&
			!field.type.is_nullable &&
			field.type.name !== "string"
		) {
			// A `Box<T>` field: clone the wrapper (fresh malloc + fresh copies
			// of the pointee's owned fields) so the loaded copy's scope-exit
			// destroy frees its own box, never the slot's shared wrapper.
			// `${sret}` is callee-saved (x22 — it survives the bl).
			const box_mono = box_field_mono(field.type, status);
			if (box_mono) {
				const clone_fn = ensure_box_clone_aarch64(box_mono, status);
				emit_asm(status, `add x0, ${sret}, #${offset}\n`);
				emit_asm(status, `ldr x0, [x0]\n`);
				emit_asm(status, `bl ${clone_fn}\n`);
				emit_asm(status, `str x0, [${sret}, #${offset}]\n`);
				offset += size;
				continue;
			}
			const field_struct = resolve_struct_type(field.type, status);
			if (field_struct && field_load_deep_copy(field_struct, status)) {
				emit_asm(status, `add x8, ${sret}, #${offset}\n`);
				emit_asm(status, `add x0, ${slot}, #${offset}\n`);
				emit_asm(status, `bl ${field_struct.name}_copy\n`);
				offset += size;
				continue;
			}
			// Enum-with-data field whose payloads are all deep-copyable (no
			// class/trait references — the enum_copy_is_deep gate): strdup the
			// active case's string payloads IN PLACE in the sret buffer, so the
			// loaded copy owns them and its scope-exit destroy (which frees
			// enum field payloads) reclaims its own, never the slot's. Mirrors
			// the C backend's `<E>_copy` arm in emit_load_deep_copy_fields.
			const field_enum = field.type.is_array
				? undefined
				: status.enums.find((e) => e.name === field.type.name && e.has_associated_data);
			if (field_enum && enum_copy_is_deep(field_enum, status)) {
				emit_enum_payload_strdups_at(status, field_enum.name, sret, offset);
			}
		}
		offset += size;
	}
}

/**
 * Emit `slot.field = strdup(src.field)` guarded against a NULL source field
 * (e.g. JsonTree's "no text" sentinel): a NULL field is copied as NULL —
 * strdup(NULL) would crash. `src`/`dst` are the register names holding the
 * source struct address and the destination slot address.
 */
function emit_strdup_field(
	status: BuildStatus,
	src: string,
	dst: string,
	foff: number,
	label_id: number,
) {
	emit_asm(status, `ldr x0, [${src}, #${foff}]\n`);
	emit_asm(status, `cbz x0, .Lskip_strdup_${label_id}\n`);
	emit_asm(status, `ldr x1, [${src}, #${foff + 8}]\n`);
	emit_strdup(status);
	emit_asm(status, `str x0, [${dst}, #${foff}]\n`);
	emit_asm(status, `.Lskip_strdup_${label_id}:\n`);
}

/**
 * Emit a specialized inline expansion for a Buffer method whose element type
 * is a mv value struct. Called from build_inline_method BEFORE the raw
 * block is emitted. Returns true if the body was emitted.
 *
 * In the inline context, the parameters are in the AAPCS64 registers:
 *   x0 = self (Buffer struct pointer)
 *   x1 = i (index)
 *   x2 = val (address of the struct value, since T_SIZE > 8)
 */
export function emit_owning_buffer_inline_aarch64(
	struct_node: StructNode,
	func_name: string,
	status: BuildStatus,
): boolean {
	const elem = owning_buffer_element_aarch64(struct_node, status);
	if (elem) {
		if (func_name === "store") {
			emit_owning_store_T(elem, status);
			return true;
		}
		if (func_name === "replace") {
			emit_owning_replace_T(elem, status);
			return true;
		}
		if (func_name === "shift") {
			emit_owning_shift_T(elem, status, "x0");
			return true;
		}
		if (func_name === "load") {
			emit_owning_load_T(elem, status, "x0");
			return true;
		}
		return false;
	}
	const enum_elem = owning_buffer_enum_element_aarch64(struct_node, status);
	if (enum_elem) {
		if (func_name === "store") {
			emit_enum_store_T(enum_elem, status, "x0");
			return true;
		}
		if (func_name === "replace") {
			emit_enum_replace_T(enum_elem, status, "x0");
			return true;
		}
		if (func_name === "load") {
			emit_enum_load_T(enum_elem, status, "x0");
			return true;
		}
		if (func_name === "shift") {
			emit_enum_shift_T(enum_elem, status, "x0");
			return true;
		}
		// move_T is a raw memcpy + zero (ownership transfer) — correct once
		// the element stride (T_SIZE) is the enum's real size.
		return false;
	}
	if (owning_buffer_is_string_elem_aarch64(struct_node)) {
		if (func_name === "store") {
			emit_string_store_T(status, "x0");
			return true;
		}
		if (func_name === "replace") {
			emit_string_replace_T(status, "x0");
			return true;
		}
		if (func_name === "shift") {
			emit_string_shift_T(status, "x0");
			return true;
		}
		if (func_name === "load" || func_name === "move") {
			// Fat-string elements return as the (ptr, len) register PAIR —
			// not the x8 sret copy the T-generic raw body would emit for a
			// 16-byte element. move_T additionally zeroes the slot pair.
			emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
			emit_asm(status, `ldr x20, [x0, #8]\n`); // data base
			emit_asm(status, `ldr x21, [x0, #0]\n`); // cap (bounds already checked)
			emit_asm(status, `add x20, x20, x1, lsl #4\n`); // &slot[i]
			if (func_name === "load") {
				emit_asm(status, `ldp x0, x1, [x20]\n`);
			} else {
				emit_asm(status, `ldp x0, x1, [x20]\n`);
				emit_asm(status, `stp xzr, xzr, [x20]\n`);
			}
			emit_asm(status, `ldp x20, x21, [sp], #16\n`);
			return true;
		}
	}
	return false;
}

/**
 * Emit a specialized body for a STANDALONE (non-inline) Buffer method for
 * mv value struct elements. In the standalone context, x19 = self
 * (set up by the function prologue), and x1/x2 still hold the original arg
 * values (the prologue copies them to safe locations but does not clobber
 * the registers). Returns true if the body was emitted.
 */
export function emit_owning_buffer_standalone_aarch64(
	node: StructNode,
	func_name: string,
	status: BuildStatus,
): boolean {
	const elem = owning_buffer_element_aarch64(node, status);
	if (elem) {
		if (func_name === "destroy_at") {
			// The destroy half of replace, without the copy (x19 = self,
			// x1 = i): guarded T_destroy + stamp clear. The in-place store
			// lowering and Map.set_slot_ptr's replace path construct the new
			// value into the slot afterwards.
			emit_owning_destroy_at(elem, status);
			return true;
		}
		if (
			func_name !== "store" &&
			func_name !== "replace" &&
			func_name !== "shift" &&
			func_name !== "modify" &&
			func_name !== "load" &&
			func_name !== "alloc"
		) {
			return false;
		}
		if (func_name === "alloc") {
			emit_owning_alloc_T(elem, status);
			return true;
		}
		emit_owning_standalone_struct(elem, func_name, status);
		return true;
	}
	const enum_elem = owning_buffer_enum_element_aarch64(node, status);
	if (enum_elem) {
		if (func_name === "destroy_at") {
			emit_enum_destroy_at(enum_elem, status);
			return true;
		}
		if (func_name === "alloc") {
			emit_enum_alloc_T(enum_elem, status);
			return true;
		}
		if (func_name === "store") {
			emit_enum_store_T(enum_elem, status, "x19");
			return true;
		}
		if (func_name === "replace") {
			emit_enum_replace_T(enum_elem, status, "x19");
			return true;
		}
		if (func_name === "load") {
			emit_enum_load_T(enum_elem, status, "x19");
			return true;
		}
		if (func_name === "shift") {
			emit_enum_shift_T(enum_elem, status, "x19");
			return true;
		}
		// move_T raw (see the inline variant).
		return false;
	}
	if (owning_buffer_is_string_elem_aarch64(node)) {
		if (func_name === "destroy_at") {
			// Free the displaced heap copy and zero the pair (x19 = self,
			// x1 = i) — the destroy half of replace without the copy.
			const skip = `.Lown_sdat_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
			emit_asm(status, `ldr x20, [x19, #8]\n`);
			emit_asm(status, `add x20, x20, x1, lsl #4\n`);
			emit_asm(status, `ldr x0, [x20]\n`);
			emit_asm(status, `cbz x0, ${skip}\n`);
			emit_free(status);
			emit_asm(status, `stp xzr, xzr, [x20]\n`);
			emit_asm(status, `${skip}:\n`);
			emit_asm(status, `ldp x20, x21, [sp], #16\n`);
			return true;
		}
		if (func_name === "alloc") {
			emit_string_alloc_T(status);
			return true;
		}
		if (func_name === "store") {
			emit_string_store_T(status, "x19");
			return true;
		}
		if (func_name === "replace") {
			emit_string_replace_T(status, "x19");
			return true;
		}
		if (func_name === "shift") {
			emit_string_shift_T(status, "x19");
			return true;
		}
		if (func_name === "modify") {
			emit_string_modify_T(status);
			return true;
		}
		if (func_name === "load" || func_name === "move") {
			// Pair-returning loads (see the inline variant above).
			emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
			emit_asm(status, `ldr x20, [x19, #8]\n`); // data base
			emit_asm(status, `add x20, x20, x1, lsl #4\n`); // &slot[i]
			if (func_name === "load") {
				emit_asm(status, `ldp x0, x1, [x20]\n`);
			} else {
				emit_asm(status, `ldp x0, x1, [x20]\n`);
				emit_asm(status, `stp xzr, xzr, [x20]\n`);
			}
			emit_asm(status, `ldp x20, x21, [sp], #16\n`);
			return true;
		}
	}
	return false;
}

function emit_owning_standalone_struct(elem: StructNode, func_name: string, status: BuildStatus) {
	const T_SIZE = get_struct_size(elem.name, status);
	const string_fields = collect_string_fields(elem, status);
	const transfer_fields = collect_transfer_fields(elem, status);

	if (func_name === "shift") {
		emit_owning_shift_T(elem, status, "x19");
		return true;
	}

	if (func_name === "modify") {
		emit_owning_modify_T(elem, status, T_SIZE, string_fields);
		return true;
	}

	if (func_name === "load") {
		// Standalone load_T: x19 = self, x1 = i, x8 = sret. The caller's
		// scope-exit destroy ALWAYS reclaims a struct local's container
		// fields, so the returned copy must own independent containers — a
		// shallow return would double-free the slot's buffer at the caller's
		// teardown. B1 cutover: an OWNING element's string fields are freed
		// unconditionally at that teardown too, so they are strdup'd as well
		// (emit_load_deep_copy_fields).
		emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
		emit_asm(status, `stp x22, x23, [sp, #-16]!\n`);
		emit_asm(status, `ldr x20, [x19, #8]\n`); // data base
		emit_asm(status, `mov x9, #${T_SIZE}\n`);
		emit_asm(status, `madd x21, x1, x9, x20\n`); // x21 = &slot[i]
		emit_asm(status, `mov x22, x8\n`); // x22 = sret (x8 is caller-saved)
		// Slot → sret copy: a word pair at T_SIZE <= 16, memcpy otherwise.
		if (!emit_slot_pair_copy(status, "x22", "x21", T_SIZE)) {
			emit_asm(status, `mov x0, x22\n`);
			emit_asm(status, `mov x1, x21\n`);
			emit_asm(status, `mov x2, x9\n`);
			emit_asm(status, `bl _memcpy\n`);
		}
		// Deep-copy the List fields into the sret buffer (reads the slot).
		emit_load_deep_copy_fields(elem, status, "x22", "x21");
		emit_asm(status, `mov x0, x22\n`);
		emit_asm(status, `ldp x22, x23, [sp], #16\n`);
		emit_asm(status, `ldp x20, x21, [sp], #16\n`);
		return true;
	}

	// x19 = self, x1 = i, x2 = val (struct address)
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `ldr x20, [x19, #8]\n`); // data base
	emit_asm(status, `mov x22, #${T_SIZE}\n`); // x22 = T_SIZE (callee-saved, survives calls)
	emit_asm(status, `madd x4, x1, x22, xzr\n`);
	emit_asm(status, `add x20, x20, x4\n`); // x20 = &slot[i]
	emit_asm(status, `mov x21, x2\n`); // x21 = val

	// store_T: reclaim the displaced slot value's owned POINTER state before
	// the overwrite (the residual Buffer hole in FOLLOWUP.md) — guarded per
	// leaf on pointer identity against the incoming value, so the aliased
	// round-trip keeps the slot's own state. Strings are handled by the
	// parked-old free below.
	if (func_name === "store") {
		emit_displaced_owned_reclaim_a64(status, elem, "x20", "x21");
	}

	// replace_T destroys the OLD slot value (its documented overwrite
	// semantic) — guarded on the constructed stamp, since the slot may be
	// empty (grown-but-unwritten, or emptied by mv/pop).
	// store_T does NOT destroy — the round-trip guard below keeps the
	// slot's own copy instead of orphaning it.
	if (func_name === "replace") {
		emit_guarded_slot_destroy(status, elem, "x20");
	}

	// store_T: save each string field's OLD slot pointer (before memcpy) so
	// the strdup can detect a load-modify-store round-trip (src aliases the
	// slot's own copy) and keep it instead of orphaning it.
	if (func_name === "store" && string_fields.length) {
		const tmp = Math.ceil((string_fields.length * 8) / 16) * 16;
		emit_asm(status, `sub sp, sp, #${tmp}\n`);
		string_fields.forEach((f, i) => {
			emit_asm(status, `ldr x9, [x20, #${f.offset}]\n`);
			emit_asm(status, `str x9, [sp, #${i * 8}]\n`);
		});
	}

	// Slot ← val copy: a word pair at T_SIZE <= 16, memcpy otherwise
	// (x22 holds T_SIZE, preserved across the call).
	if (!emit_slot_pair_copy(status, "x20", "x21", T_SIZE)) {
		emit_asm(status, `mov x0, x20\n`);
		emit_asm(status, `mov x1, x21\n`);
		emit_asm(status, `mov x2, x22\n`);
		emit_asm(status, `bl _memcpy\n`);
	}

	if (func_name === "store") {
		// strdup each string field, skipping NULL source fields and
		// round-trips (source pointer identical to the slot's pre-copy pointer).
		// STRUCT_PLAN_3 B1 cutover: when the pointers DIFFER, the slot's
		// displaced old value is orphaned — free it. Every writer of a slot
		// text is wrapper-tracked now (the ctor seed strdup, a previous
		// store's strdup, and set_text-style unsafe writes go through
		// foreign_malloc → the audit wrapper in audit builds), so the free is
		// always valid; pre-B1 slots could hold raw rodata borrows, which is
		// why the old pointer was left alone.
		for (const [i, { offset: foff }] of string_fields.entries()) {
			const lbl = `.Lskip_st_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `ldr x1, [x21, #${foff}]\n`);
			emit_asm(status, `cbz x1, ${lbl}\n`);
			emit_asm(status, `ldr x2, [sp, #${i * 8}]\n`);
			emit_asm(status, `cmp x1, x2\n`);
			emit_asm(status, `b.eq ${lbl}\n`);
			emit_asm(status, `mov x0, x1\n`);
			emit_asm(status, `ldr x1, [x21, #${foff + 8}]\n`);
			emit_strdup(status);
			emit_asm(status, `str x0, [x20, #${foff}]\n`);
			// Displaced-old reclaim: x2 still holds the slot's pre-copy
			// pointer (x0/x1 were reloaded after the strdup).
			emit_asm(status, `ldr x0, [sp, #${i * 8}]\n`);
			emit_asm(status, `cbz x0, ${lbl}\n`);
			emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
			emit_free(status);
			emit_asm(status, `ldp x0, x1, [sp], #16\n`);
			emit_asm(status, `${lbl}:\n`);
		}
	} else {
		// replace_T: the old value was destroyed, so every non-NULL source
		// field needs a fresh strdup.
		for (const { offset: foff } of string_fields) {
			emit_strdup_field(
				status,
				"x21",
				"x20",
				foff,
				(status.label_counter = (status.label_counter ?? 0) + 1),
			);
		}
	}

	// Transfer the owned container/class/enum fields: the slot took the
	// source's bytes, so zero the source's fields (its own teardown, when it
	// still runs, reclaims nothing).
	emit_transfer_owning_fields(status, "x21", transfer_fields);
	// B1 cutover: reclaim the donor's plain string fields — the slot took
	// fresh strdups and the donor is a moved argument (spliced from
	// teardown, or a temp that never had one), so its uniformly-heap
	// originals would be abandoned. The store round-trip identity (donor
	// field == the slot's pre-copy pointer, still parked at [sp, #i*8])
	// keeps the slot's copy — skip the free there. Runs BEFORE the parked
	// old-pointer temp area is popped (below).
	if (owns_strings_uniformly(elem)) {
		for (const { offset: foff } of string_fields) {
			const lbl = `.Ldonor_free_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `ldr x0, [x21, #${foff}]\n`);
			emit_asm(status, `cbz x0, ${lbl}\n`);
			if (func_name === "store") {
				const idx = string_fields.findIndex((f) => f.offset === foff);
				emit_asm(status, `ldr x9, [sp, #${idx * 8}]\n`);
				emit_asm(status, `cmp x0, x9\n`);
				emit_asm(status, `b.eq ${lbl}\n`);
			}
			emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
			emit_free(status);
			emit_asm(status, `ldp x0, x1, [sp], #16\n`);
			emit_asm(status, `stp xzr, xzr, [x21, #${foff}]\n`);
			emit_asm(status, `${lbl}:\n`);
		}
	}

	if (func_name === "store" && string_fields.length) {
		const tmp = Math.ceil((string_fields.length * 8) / 16) * 16;
		emit_asm(status, `add sp, sp, #${tmp}\n`);
	}

	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
	return true;
}

/**
 * Emit a T_SIZE-sized slot copy as a word pair (PERF_PLAN item 14): for
 * elements <= 16 bytes the slot copy is one ldp/stp pair — no memcpy call,
 * no register parking around it. Slots and struct temps are 8-byte
 * aligned, and the backend already issues 8-aligned pairs for every
 * 16-byte (string) slot, so the pair form is the established convention.
 * Owning elements below 16 bytes do not exist (the smallest is the VT
 * word + one 8-byte Box field), so a taken pair always covers the whole
 * element. Returns whether the pair was emitted; larger elements keep the
 * memcpy call.
 */
function emit_slot_pair_copy(
	status: BuildStatus,
	dst: string,
	src: string,
	T_SIZE: number,
): boolean {
	if (T_SIZE > 16) return false;
	emit_asm(status, `ldp x9, x10, [${src}]\n`);
	emit_asm(status, `stp x9, x10, [${dst}]\n`);
	return true;
}

/**
 * Specialized `Buffer<string>` store_T. `self_reg` is the register holding
 * the Buffer pointer ("x0" inline, "x19" standalone); x1 = i, x2 = val (char*).
 * strdup the incoming pointer into the slot so the slot owns an independent
 * heap copy, with a round-trip guard (val == old slot → keep). x20/x21 are
 * callee-saved (survive the strdup call).
 */
function emit_string_store_T(status: BuildStatus, self_reg: string) {
	const lbl = (s: string) =>
		`.Lstr_st_${s}_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	const store_null = lbl("null");
	const done = lbl("done");
	// Fat-string slots are 16 bytes: (ptr @ +0, len @ +8). The incoming
	// value is the (x2 ptr, x3 len) pair. strdup the ptr half, carry the
	// len half through the call.
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `ldr x20, [${self_reg}, #8]\n`); // data base
	emit_asm(status, `add x20, x20, x1, lsl #4\n`); // &slot[i] (i * 16)
	emit_asm(status, `mov x21, x2\n`); // val ptr
	emit_asm(status, `mov x22, x3\n`); // val len
	emit_asm(status, `ldr x0, [x20]\n`); // old slot ptr
	emit_asm(status, `cmp x21, x0\n`);
	emit_asm(status, `b.eq ${done}\n`); // round-trip alias → keep slot as-is
	emit_asm(status, `cbz x21, ${store_null}\n`); // NULL → zero the slot pair
	emit_asm(status, `mov x0, x21\n`);
	emit_asm(status, `mov x1, x22\n`);
	emit_strdup(status);
	emit_asm(status, `str x0, [x20]\n`);
	emit_asm(status, `str x22, [x20, #8]\n`);
	emit_asm(status, `b ${done}\n`);
	emit_asm(status, `${store_null}:\n`);
	emit_asm(status, `stp xzr, xzr, [x20]\n`);
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * Specialized `Buffer<string>` replace_T. Free the old slot's heap copy, then
 * strdup the new value (round-trip guard: val == old → keep, no free).
 */
function emit_string_replace_T(status: BuildStatus, self_reg: string) {
	const lbl = (s: string) =>
		`.Lstr_rp_${s}_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	const skip = lbl("skip");
	const done = lbl("done");
	// Fat slots (16 bytes): free the old ptr half, strdup the new ptr half,
	// store the new len half. The incoming value is the (x2, x3) pair.
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `ldr x20, [${self_reg}, #8]\n`); // data base
	emit_asm(status, `add x20, x20, x1, lsl #4\n`); // &slot[i]
	emit_asm(status, `mov x21, x2\n`); // val ptr
	emit_asm(status, `mov x22, x3\n`); // val len
	emit_asm(status, `ldr x0, [x20]\n`); // old slot ptr
	emit_free(status); // free(old)
	emit_asm(status, `cbz x21, ${skip}\n`); // NULL val → zero the slot pair
	emit_asm(status, `mov x0, x21\n`);
	emit_asm(status, `mov x1, x22\n`);
	emit_strdup(status);
	emit_asm(status, `str x0, [x20]\n`);
	emit_asm(status, `str x22, [x20, #8]\n`);
	emit_asm(status, `b ${done}\n`);
	emit_asm(status, `${skip}:\n`);
	emit_asm(status, `stp xzr, xzr, [x20]\n`);
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * Specialized `Buffer<string>` shift_T. `self_reg` is the register holding
 * the Buffer pointer ("x0" inline, "x19" standalone); x1 = dst, x2 = src.
 * Move slot src into slot dst — free dst's heap copy, take over src's
 * pointer, zero src. Exactly one slot owns the string afterwards.
 */
function emit_string_shift_T(status: BuildStatus, self_reg: string) {
	const done = `.Lstr_sh_done_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	// Fat slots (16 bytes): free dst's ptr half, mv the (ptr, len) pair
	// wholesale from src, zero src's pair.
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `ldr x9, [${self_reg}, #8]\n`); // data base
	emit_asm(status, `add x20, x9, x1, lsl #4\n`); // &slot[dst]
	emit_asm(status, `add x21, x9, x2, lsl #4\n`); // &slot[src]
	emit_asm(status, `cmp x20, x21\n`);
	emit_asm(status, `b.eq ${done}\n`);
	emit_asm(status, `ldr x0, [x20]\n`);
	emit_free(status); // free(dst-old); free(NULL) is a no-op
	emit_asm(status, `ldp x9, x10, [x21]\n`);
	emit_asm(status, `stp x9, x10, [x20]\n`);
	emit_asm(status, `stp xzr, xzr, [x21]\n`);
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * Specialized `Buffer<string>` modify_T (standalone: x19 = self, x1 = i,
 * x2 = f). Apply the fn to the slot in place — the encoded load→modify→store
 * dance. The fn receives the slot's (ptr, len) pair as a borrow and returns
 * the replacement pair; the displaced heap copy is freed and the returned
 * pointer taken over, unless the fn handed the slot's own string back
 * (round-trip identity → keep, no free).
 */
function emit_string_modify_T(status: BuildStatus) {
	const done = `.Lstr_md_done_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `stp x22, x23, [sp, #-16]!\n`);
	emit_asm(status, `stp x24, x25, [sp, #-16]!\n`);
	emit_asm(status, `mov x22, x2\n`); // f (a closure descriptor)
	emit_asm(status, `ldr x9, [x19, #8]\n`); // data base
	emit_asm(status, `add x20, x9, x1, lsl #4\n`); // &slot[i] (16-byte slots)
	emit_asm(status, `ldr x24, [x22]\n`); // code
	emit_asm(status, `ldr x0, [x22, #8]\n`); // env → first arg
	emit_asm(status, `ldp x1, x2, [x20]\n`); // borrow the current pair as the arg
	emit_asm(status, `blr x24\n`); // → (x1 = ptr, x2 = len), result in x0/x1
	emit_asm(status, `mov x23, x0\n`); // new.ptr
	emit_asm(status, `mov x25, x1\n`); // new.len
	emit_asm(status, `ldr x9, [x20]\n`); // old.ptr
	emit_asm(status, `cmp x23, x9\n`);
	emit_asm(status, `b.eq ${done}\n`); // round-trip identity → keep
	emit_asm(status, `str x23, [x20]\n`); // take over the returned pair
	emit_asm(status, `str x25, [x20, #8]\n`);
	emit_asm(status, `mov x0, x9\n`);
	emit_free(status); // free the displaced copy
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldp x24, x25, [sp], #16\n`);
	emit_asm(status, `ldp x22, x23, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * Specialized mv-value-struct modify_T (standalone: x19 = self, x1 = i,
 * x2 = f). The fn receives a stack-stage copy of the slot (borrow, passed by
 * address) and returns the replacement through the sret pointer (x8). Per
 * string field, the slot's displaced copy is freed when the returned pointer
 * differs (round-trip identity keeps it); then the returned struct is copied
 * over the slot wholesale — identical fields are unchanged by the copy, and
 * the freed ones are already overwritten. Requires the fn's returned mv
 * fields to be fresh, null, or identical to the corresponding input fields.
 */
function emit_owning_modify_T(
	elem: StructNode,
	status: BuildStatus,
	T_SIZE: number,
	string_fields: { offset: number }[],
) {
	const ALIGNED = Math.ceil(T_SIZE / 16) * 16;
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `stp x22, x23, [sp, #-16]!\n`);
	emit_asm(status, `stp x24, x25, [sp, #-16]!\n`);
	emit_asm(status, `mov x22, x2\n`); // f (a closure descriptor)
	emit_asm(status, `ldr x9, [x19, #8]\n`); // data base
	emit_asm(status, `mov x23, #${T_SIZE}\n`); // memcpy size (callee-saved)
	emit_asm(status, `madd x20, x1, x23, x9\n`); // x20 = &slot[i]
	// Stage [sp, 0) = arg copy of the slot, [sp, ALIGNED) = sret buffer.
	emit_asm(status, `sub sp, sp, #${2 * ALIGNED}\n`);
	emit_asm(status, `mov x0, sp\n`);
	emit_asm(status, `mov x1, x20\n`);
	emit_asm(status, `mov x2, x23\n`);
	emit_asm(status, `bl _memcpy\n`);
	emit_asm(status, `mov x21, sp\n`);
	emit_asm(status, `add x21, x21, #${ALIGNED}\n`); // x21 = sret buffer
	emit_asm(status, `ldr x24, [x22]\n`); // code
	emit_asm(status, `ldr x0, [x22, #8]\n`); // env → first arg
	emit_asm(status, `mov x1, sp\n`); // arg = &copy
	emit_asm(status, `mov x8, x21\n`); // sret (passes through unchanged)
	emit_asm(status, `blr x24\n`);
	// NOTE: the displaced-owned reclaim pass (store_T's) is deliberately NOT
	// used here. The fn receives a BYTE COPY of the slot whose container
	// words alias the slot's slabs; an in-place mutation through the copy
	// (`h.items.push(x)` → grow → realloc) leaves the slot's data pointer
	// dangling-but-different from the returned value — indistinguishable
	// from an intact non-aliased slab, so the identity guard would free an
	// already-realloc-released block. See FOLLOWUP.md "modify_T displaced
	// containers".
	// Free displaced string fields (flat offsets, includes nested mv
	// struct fields — mirrors collect_string_fields).
	for (const [i, { offset: foff }] of string_fields.entries()) {
		const skip = `.Lskip_md_${(status.label_counter = (status.label_counter ?? 0) + 1)}_${i}`;
		emit_asm(status, `ldr x9, [x21, #${foff}]\n`); // new.ptr
		emit_asm(status, `ldr x10, [x20, #${foff}]\n`); // old.ptr
		emit_asm(status, `cmp x9, x10\n`);
		emit_asm(status, `b.eq ${skip}\n`);
		emit_asm(status, `mov x0, x10\n`);
		emit_free(status);
		emit_asm(status, `${skip}:\n`);
	}
	// Copy the returned struct over the slot (frees already happened).
	emit_asm(status, `mov x0, x20\n`);
	emit_asm(status, `mov x1, x21\n`);
	emit_asm(status, `mov x2, x23\n`);
	emit_asm(status, `bl _memcpy\n`);
	emit_asm(status, `add sp, sp, #${2 * ALIGNED}\n`);
	emit_asm(status, `ldp x24, x25, [sp], #16\n`);
	emit_asm(status, `ldp x22, x23, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * Specialized mv-value-struct shift_T. `self_reg` holds the Buffer
 * pointer ("x0" inline, "x19" standalone); x1 = dst, x2 = src (slot indices).
 * Destroy dst's old value, copy src's bytes over it wholesale (the moved
 * struct's owned pointers transfer — no deep copy), zero src.
 */
function emit_owning_shift_T(elem: StructNode, status: BuildStatus, self_reg: string) {
	const T_SIZE = get_struct_size(elem.name, status);
	const done = `.Lown_sh_done_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `ldr x9, [${self_reg}, #8]\n`); // data base
	emit_asm(status, `mov x22, #${T_SIZE}\n`); // callee-saved, survives calls
	emit_asm(status, `madd x20, x1, x22, x9\n`); // &slot[dst]
	emit_asm(status, `madd x21, x2, x22, x9\n`); // &slot[src]
	emit_asm(status, `cmp x20, x21\n`);
	emit_asm(status, `b.eq ${done}\n`);
	// Destroy dst's old value (guarded: dst may be an empty slot — see
	// emit_guarded_slot_destroy)
	emit_guarded_slot_destroy(status, elem, "x20");
	if (emit_slot_pair_copy(status, "x20", "x21", T_SIZE)) {
		emit_asm(status, `stp xzr, xzr, [x21]\n`);
	} else {
		emit_asm(status, `mov x0, x20\n`);
		emit_asm(status, `mov x1, x21\n`);
		emit_asm(status, `mov x2, x22\n`);
		emit_asm(status, `bl _memcpy\n`);
		emit_asm(status, `mov x0, x21\n`);
		emit_asm(status, `mov x1, #0\n`);
		emit_asm(status, `mov x2, x22\n`);
		emit_asm(status, `bl _memset\n`);
	}
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * Specialized mv-value-struct load_T (inline context: x0 = self, x1 = i,
 * x8 = sret). The caller's scope-exit destroy ALWAYS reclaims a struct
 * local's container fields, so the returned copy must own independent
 * containers — a shallow return would double-free the slot's buffer at the
 * caller's teardown. String fields stay borrowed (struct-local teardown only
 * frees RECORDED heap strings, so a strdup here would leak).
 */
function emit_owning_load_T(elem: StructNode, status: BuildStatus, self_reg: string) {
	const T_SIZE = get_struct_size(elem.name, status);
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `stp x22, x23, [sp, #-16]!\n`);
	emit_asm(status, `ldr x20, [${self_reg}, #8]\n`); // data base
	emit_asm(status, `mov x9, #${T_SIZE}\n`);
	emit_asm(status, `madd x21, x1, x9, x20\n`); // x21 = &slot[i]
	emit_asm(status, `mov x22, x8\n`); // x22 = sret (x8 is caller-saved)
	// Slot → sret copy: a word pair at T_SIZE <= 16, memcpy otherwise.
	if (!emit_slot_pair_copy(status, "x22", "x21", T_SIZE)) {
		emit_asm(status, `mov x0, x22\n`);
		emit_asm(status, `mov x1, x21\n`);
		emit_asm(status, `mov x2, x9\n`);
		emit_asm(status, `bl _memcpy\n`);
	}
	// Deep-copy the List fields into the sret buffer (reads the slot).
	emit_load_deep_copy_fields(elem, status, "x22", "x21");
	emit_asm(status, `mov x0, x22\n`);
	emit_asm(status, `ldp x22, x23, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

function emit_owning_store_T(elem: StructNode, status: BuildStatus) {
	const T_SIZE = get_struct_size(elem.name, status);
	const string_fields = collect_string_fields(elem, status);
	const transfer_fields = collect_transfer_fields(elem, status);

	// x0 = self, x1 = i, x2 = val (address)
	// Save callee-saved registers
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	// Compute slot address: data + i * T_SIZE
	emit_asm(status, `ldr x20, [x0, #8]\n`); // x20 = data base
	emit_asm(status, `mov x22, #${T_SIZE}\n`); // x22 = T_SIZE (callee-saved)
	emit_asm(status, `madd x4, x1, x22, xzr\n`); // byte offset
	emit_asm(status, `add x20, x20, x4\n`); // x20 = &slot[i]
	emit_asm(status, `mov x21, x2\n`); // x21 = val (save across calls)
	// Residual Buffer hole (FOLLOWUP.md): reclaim the displaced slot value's
	// owned POINTER state (containers, boxes, classes, closures, enum
	// payloads) before the overwrite — guarded per leaf on pointer identity
	// against the incoming value, so the aliased round-trip keeps the slot's
	// own state. The plain string fields are handled by the parked-old free
	// below.
	emit_displaced_owned_reclaim_a64(status, elem, "x20", "x21");
	// Save each string field's OLD slot pointer (before memcpy) so the
	// strdup can detect a load-modify-store round-trip (src aliases the slot's
	// own copy) and keep it instead of orphaning it. The temp area is padded to
	// 16 bytes so sp stays AAPCS-aligned across the `bl _memcpy`.
	if (string_fields.length) {
		const tmp = Math.ceil((string_fields.length * 8) / 16) * 16;
		emit_asm(status, `sub sp, sp, #${tmp}\n`);
		string_fields.forEach((f, i) => {
			emit_asm(status, `ldr x9, [x20, #${f.offset}]\n`);
			emit_asm(status, `str x9, [sp, #${i * 8}]\n`);
		});
	}
	// Slot ← val copy: a word pair at T_SIZE <= 16, memcpy otherwise.
	if (!emit_slot_pair_copy(status, "x20", "x21", T_SIZE)) {
		emit_asm(status, `mov x0, x20\n`); // dest
		emit_asm(status, `mov x1, x21\n`); // src
		emit_asm(status, `mov x2, x22\n`); // size
		emit_asm(status, `bl _memcpy\n`);
	}
	// strdup each string field, skipping NULL source fields and round-trips
	// (source pointer identical to the slot's pre-copy pointer).
	for (const [i, { offset: foff }] of string_fields.entries()) {
		const lbl = `.Lskip_st_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		emit_asm(status, `ldr x1, [x21, #${foff}]\n`); // src field
		emit_asm(status, `cbz x1, ${lbl}\n`);
		emit_asm(status, `ldr x2, [sp, #${i * 8}]\n`); // old slot field
		emit_asm(status, `cmp x1, x2\n`);
		emit_asm(status, `b.eq ${lbl}\n`);
		emit_asm(status, `mov x0, x1\n`);
		emit_asm(status, `ldr x1, [x21, #${foff + 8}]\n`);
		emit_strdup(status);
		emit_asm(status, `str x0, [x20, #${foff}]\n`);
		emit_asm(status, `${lbl}:\n`);
	}
	// Transfer the owned container/class/enum fields: the slot took the
	// source's bytes, so zero the source's fields (its own teardown, when it
	// still runs, reclaims nothing).
	emit_transfer_owning_fields(status, "x21", transfer_fields);
	// B1 cutover: reclaim the donor's plain string fields — the slot took
	// fresh strdups and the donor is a moved argument (spliced from
	// teardown, or a temp that never had one), so its uniformly-heap
	// originals would be abandoned. The store round-trip identity (donor
	// field == the slot's pre-copy pointer, still parked at [sp, #i*8])
	// keeps the slot's copy — skip the free there. Runs BEFORE the parked
	// old-pointer temp area is popped (below).
	if (owns_strings_uniformly(elem)) {
		for (const [i, { offset: foff }] of string_fields.entries()) {
			const lbl = `.Ldonor_free_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `ldr x0, [x21, #${foff}]\n`);
			emit_asm(status, `cbz x0, ${lbl}\n`);
			emit_asm(status, `ldr x9, [sp, #${i * 8}]\n`);
			emit_asm(status, `cmp x0, x9\n`);
			emit_asm(status, `b.eq ${lbl}\n`);
			emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
			emit_free(status);
			emit_asm(status, `ldp x0, x1, [sp], #16\n`);
			emit_asm(status, `stp xzr, xzr, [x21, #${foff}]\n`);
			emit_asm(status, `${lbl}:\n`);
		}
	}
	if (string_fields.length) {
		const tmp = Math.ceil((string_fields.length * 8) / 16) * 16;
		emit_asm(status, `add sp, sp, #${tmp}\n`);
	}
	// Restore
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

function emit_owning_replace_T(elem: StructNode, status: BuildStatus) {
	const T_SIZE = get_struct_size(elem.name, status);
	const string_fields = collect_string_fields(elem, status);
	const transfer_fields = collect_transfer_fields(elem, status);

	// x0 = self, x1 = i, x2 = val (address)
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	// Compute slot address
	emit_asm(status, `ldr x20, [x0, #8]\n`); // data base
	emit_asm(status, `mov x22, #${T_SIZE}\n`); // x22 = T_SIZE (callee-saved)
	emit_asm(status, `madd x4, x1, x22, xzr\n`);
	emit_asm(status, `add x20, x20, x4\n`); // x20 = &slot[i]
	emit_asm(status, `mov x21, x2\n`); // x21 = val
	// Destroy old slot value (guarded: the slot may be empty — see
	// emit_guarded_slot_destroy)
	emit_guarded_slot_destroy(status, elem, "x20");
	// Slot ← val copy: a word pair at T_SIZE <= 16, memcpy otherwise
	// (x22 preserved across the destroy call).
	if (!emit_slot_pair_copy(status, "x20", "x21", T_SIZE)) {
		emit_asm(status, `mov x0, x20\n`);
		emit_asm(status, `mov x1, x21\n`);
		emit_asm(status, `mov x2, x22\n`);
		emit_asm(status, `bl _memcpy\n`);
	}
	// strdup each string field (NULL source fields stay NULL — no strdup)
	for (const { offset: foff } of string_fields) {
		emit_strdup_field(
			status,
			"x21",
			"x20",
			foff,
			(status.label_counter = (status.label_counter ?? 0) + 1),
		);
	}
	// Transfer the owned container/class/enum fields (zeroed at the source).
	emit_transfer_owning_fields(status, "x21", transfer_fields);
	// Restore
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * Emit a guarded `<T>_destroy` for the mv value-struct slot at `slot_reg`:
 * the call fires only when the slot's word 0 is non-zero — the constructed
 * stamp every `_init` writes (the traits table for conformers, constant 1
 * otherwise). Zeroed slots (calloc'd/realloc-grown tail, or a slot `mv`
 * emptied) are unconstructed and must not run the element destroy — a user
 * `#destroy` body would fire on empty cap slots. `slot_reg` must hold the
 * slot ADDRESS and is clobbered only by the destroy call itself.
 */
/**
 * Specialized `alloc` for `Buffer<string>`: free each old slot's ptr half
 * (zeroed slots free NULL — a no-op), free the slab, calloc the exact fresh
 * slab. x19 = self, x1 = size; returns cap.
 */
function emit_string_alloc_T(status: BuildStatus) {
	const lbl = (s: string) =>
		`.Lsalloc_${s}_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	const fresh = lbl("fresh");
	const drop = lbl("drop");
	const loop = lbl("loop");
	const skip = lbl("skip");
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `mov x22, x1\n`); // size
	emit_asm(status, `ldr x20, [x19, #8]\n`); // old data base
	emit_asm(status, `cbz x20, ${fresh}\n`);
	emit_asm(status, `ldr x21, [x19, #16]\n`); // old cap
	emit_asm(status, `cbz x21, ${drop}\n`);
	emit_asm(status, `${loop}:\n`);
	emit_asm(status, `sub x21, x21, #1\n`);
	emit_asm(status, `lsl x9, x21, #4\n`); // i * 16 (fat slot stride)
	emit_asm(status, `add x9, x20, x9\n`);
	emit_asm(status, `ldr x0, [x9]\n`); // ptr half
	emit_asm(status, `cbz x0, ${skip}\n`);
	emit_free(status);
	emit_asm(status, `${skip}:\n`);
	emit_asm(status, `cbnz x21, ${loop}\n`);
	emit_asm(status, `${drop}:\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_free(status);
	emit_asm(status, `${fresh}:\n`);
	emit_asm(status, `mov x0, x22\n`);
	emit_asm(status, `mov x1, #16\n`);
	emit_asm(status, status.audit ? `bl _nomen_calloc_wrap\n` : `bl _calloc\n`);
	emit_asm(status, `str x0, [x19, #8]\n`);
	emit_asm(status, `str x22, [x19, #16]\n`);
	emit_asm(status, `ldr x0, [x19, #16]\n`);
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * Specialized `alloc` for a Buffer whose element is an enum-with-data: free
 * each old slot's payloads in place, free the slab, calloc the exact fresh
 * slab. x19 = self, x1 = size; returns cap.
 */
function emit_enum_alloc_T(en: EnumNode, status: BuildStatus) {
	const E_SIZE = get_enum_size(en.name, status);
	const lbl = (s: string) =>
		`.Lealloc_${s}_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	const fresh = lbl("fresh");
	const drop = lbl("drop");
	const loop = lbl("loop");
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `str x23, [sp, #-16]!\n`);
	emit_asm(status, `mov x22, x1\n`); // size
	emit_asm(status, `ldr x20, [x19, #8]\n`); // old data base
	emit_asm(status, `cbz x20, ${fresh}\n`);
	emit_asm(status, `ldr x21, [x19, #16]\n`); // old cap
	emit_asm(status, `cbz x21, ${drop}\n`);
	emit_asm(status, `mov x23, x21\n`); // countdown index
	emit_asm(status, `${loop}:\n`);
	emit_asm(status, `sub x23, x23, #1\n`);
	emit_asm(status, `mov x9, #${E_SIZE}\n`);
	emit_asm(status, `madd x10, x23, x9, x20\n`); // &slot[i]
	emit_enum_payload_frees_at(status, en.name, "x10", 0);
	emit_asm(status, `cbnz x23, ${loop}\n`);
	emit_asm(status, `${drop}:\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_free(status);
	emit_asm(status, `${fresh}:\n`);
	emit_asm(status, `mov x0, x22\n`);
	emit_asm(status, `mov x1, #${E_SIZE}\n`);
	emit_asm(status, status.audit ? `bl _nomen_calloc_wrap\n` : `bl _calloc\n`);
	emit_asm(status, `str x0, [x19, #8]\n`);
	emit_asm(status, `str x22, [x19, #16]\n`);
	emit_asm(status, `ldr x0, [x19, #16]\n`);
	emit_asm(status, `ldr x23, [sp], #16\n`);
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

function emit_guarded_slot_destroy(status: BuildStatus, elem: StructNode, slot_reg: string): void {
	const skip = `.Lown_slot_skip_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `ldr x9, [${slot_reg}]\n`);
	emit_asm(status, `cbz x9, ${skip}\n`);
	if (slot_reg !== "x0") emit_asm(status, `mov x0, ${slot_reg}\n`);
	emit_asm(status, `bl ${elem.name}_destroy\n`);
	emit_asm(status, `${skip}:\n`);
}

/**
 * Standalone `Buffer<T>.destroy_at` for mv value-struct elements: reclaim
 * slot i's owned state (guarded on the `_vt` constructed stamp —
 * grown-but-unwritten and moved-out slots are zeroed) and clear the stamp.
 * x19 = self, x1 = i. The destroy half of replace without the copy: the
 * in-place store lowering and Map.set_slot_ptr's replace path construct the
 * new value straight into the slot afterwards.
 */
function emit_owning_destroy_at(elem: StructNode, status: BuildStatus): void {
	const T_SIZE = get_struct_size(elem.name, status);
	const skip = `.Lown_dat_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `stp x20, x22, [sp, #-16]!\n`);
	emit_asm(status, `ldr x20, [x19, #8]\n`);
	emit_asm(status, `mov x22, #${T_SIZE}\n`);
	emit_asm(status, `madd x20, x1, x22, x20\n`);
	emit_asm(status, `ldr x9, [x20]\n`);
	emit_asm(status, `cbz x9, ${skip}\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_asm(status, `bl ${elem.name}_destroy\n`);
	emit_asm(status, `str xzr, [x20]\n`);
	emit_asm(status, `${skip}:\n`);
	emit_asm(status, `ldp x20, x22, [sp], #16\n`);
}

/**
 * Standalone `Buffer<E>.destroy_at` for enum-with-data elements: free the
 * displaced case's payloads and zero the slot. x19 = self, x1 = i.
 */
function emit_enum_destroy_at(enum_node: EnumNode, status: BuildStatus): void {
	const T_SIZE = get_enum_size(enum_node.name, status);
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `ldr x20, [x19, #8]\n`);
	emit_asm(status, `mov x22, #${T_SIZE}\n`);
	emit_asm(status, `madd x20, x1, x22, x20\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_enum_payload_frees_at(status, enum_node.name, "x20");
	emit_asm(status, `mov x0, x20\n`);
	emit_asm(status, `mov x1, #0\n`);
	emit_asm(status, `mov x2, x22\n`);
	emit_asm(status, `bl _memset\n`);
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * The container monos whose `<T>_destroy` reclaims the whole container
 * (slab + per-element owned state): the core value-slot containers. A user
 * mv struct must NOT take this path (its destroy would free its string
 * fields too — the string machinery owns those) — such fields recurse.
 */
const CONTAINER_MONO_PREFIXES_A64 = ["Buffer_", "List_", "Map_", "Set_", "Array_"];

function is_container_mono_name_a64(name: string): boolean {
	return CONTAINER_MONO_PREFIXES_A64.some((p) => name.startsWith(p));
}

/** Offsets (relative to the container struct start) of every owned slab
 *  pointer inside a container mono: the `data` words of the Buffer-shaped
 *  structs reachable through nested struct fields. The displaced-reclaim
 *  guard compares ALL of them — a byte-copy round-trip aliases every slab
 *  pointer; any differing pointer means the displaced container's slabs are
 *  exclusively owned. */
function container_data_offsets_a64(fs: StructNode, status: BuildStatus, base = 0): number[] {
	const out: number[] = [];
	let offset = 8; // VT/stamp prefix
	// Packed layout order (struct_packing.ts) keeps the unaligned cursor exact.
	for (const field of packed_own_fields(fs)) {
		const size = get_type_size(field.type, status);
		if (field.name === "data") {
			out.push(base + offset);
			offset += size;
			continue;
		}
		if (!field.type.is_ref && !field.type.is_view && !field.type.is_array) {
			if (field.type.name === "string" && !field.type.is_array) {
				offset += aarch64_size("string");
				continue;
			}
			const sub = resolve_struct_type(field.type, status);
			if (sub && !sub.is_class && is_container_mono_name_a64(sub.name)) {
				out.push(...container_data_offsets_a64(sub, status, base + offset));
				offset += size;
				continue;
			}
		}
		offset += size;
	}
	return out;
}

interface DisplacedLeafA64 {
	/** Absolute byte offset of the leaf field within the element. */
	offset: number;
	kind: "container" | "box" | "class" | "func" | "enum";
	/** `<T>_destroy` symbol for container/box/class leaves. */
	destroy?: string;
	enum_node?: EnumNode;
	/** Identity-word offsets relative to `offset` (the aliasing guard). */
	identities: number[];
}

/**
 * Collect the owned POINTER leaves of an element struct whose displaced
 * copies a store onto an occupied slot must reclaim: containers, Box/class
 * fields, func descriptors, enum-with-data payloads. Plain string fields are
 * EXCLUDED (store_T's string machinery owns their displaced-old reclaim, and
 * a whole-struct destroy here would double-free them); plain nested mv
 * structs recurse so their pointer leaves are reached.
 */
function collect_displaced_leaves_a64(
	elem: StructNode,
	status: BuildStatus,
	base = 0,
): DisplacedLeafA64[] {
	const leaves: DisplacedLeafA64[] = [];
	let offset = 8; // VT/stamp prefix
	// Packed layout order (struct_packing.ts) keeps the unaligned cursor exact.
	for (const field of packed_own_fields(elem)) {
		const size = get_type_size(field.type, status);
		if (!field.type.is_ref && !field.type.is_view && !field.type.is_array) {
			if (field.type.name === "string" && !field.type.is_array) {
				offset += aarch64_size("string");
				continue;
			}
			const box_mono = box_field_mono(field.type, status);
			if (box_mono) {
				leaves.push({
					offset: base + offset,
					kind: "box",
					destroy: box_mono.name,
					identities: [0],
				});
				offset += size;
				continue;
			}
			const fs = resolve_struct_type(field.type, status);
			if (fs?.is_class) {
				leaves.push({ offset: base + offset, kind: "class", destroy: fs.name, identities: [0] });
				offset += size;
				continue;
			}
			if (field.type.name === "func") {
				leaves.push({ offset: base + offset, kind: "func", identities: [0] });
				offset += size;
				continue;
			}
			const field_enum = field.type.is_array
				? undefined
				: status.enums.find((e) => e.name === field.type.name && e.has_associated_data);
			if (field_enum) {
				leaves.push({ offset: base + offset, kind: "enum", enum_node: field_enum, identities: [] });
				offset += size;
				continue;
			}
			if (fs && !fs.is_class) {
				if (is_container_mono_name_a64(fs.name)) {
					leaves.push({
						offset: base + offset,
						kind: "container",
						destroy: fs.name,
						identities: container_data_offsets_a64(fs, status),
					});
					offset += size;
					continue;
				}
				if (struct_needs_destroy(fs, status) || has_string_fields(fs, status)) {
					leaves.push(...collect_displaced_leaves_a64(fs, status, base + offset));
					offset += size;
					continue;
				}
			}
		}
		offset += size;
	}
	return leaves;
}

/**
 * Emit the DISPLACED-OWNED reclaim for a store onto an occupied slot (the
 * residual Buffer hole in FOLLOWUP.md — store's fresh-slot contract leaked
 * every owned pointer field of the previous occupant except strings, which
 * the B1 displaced-old free already handles). Runs BEFORE the slot memcpy
 * (both identity sides are live): per leaf, the slot's field is destroyed IN
 * PLACE only when the incoming value does not alias it — the load→modify→store
 * round-trip (a byte-copied alias) keeps the slot's own state, which the
 * subsequent memcpy then replaces wholesale.
 *
 * `slot_reg` holds &slot[i]; `val_reg` holds the incoming value's address.
 * Both must be callee-saved (the destroys call).
 */
function emit_displaced_owned_reclaim_a64(
	status: BuildStatus,
	elem: StructNode,
	slot_reg: string,
	val_reg: string,
): void {
	const leaves = collect_displaced_leaves_a64(elem, status);
	for (const leaf of leaves) {
		const next = `.Ldisp_done_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		if (leaf.kind === "container") {
			// A fresh (zeroed) slot owns nothing — the first identity word
			// doubles as the emptiness check, sparing the destroy-call chain
			// on the fresh-store hot path.
			if (leaf.identities.length) {
				emit_asm(status, `ldr x9, [${slot_reg}, #${leaf.offset + leaf.identities[0]}]\n`);
				emit_asm(status, `cbz x9, ${next}\n`);
			}
			for (const id of leaf.identities) {
				emit_asm(status, `ldr x9, [${slot_reg}, #${leaf.offset + id}]\n`);
				emit_asm(status, `ldr x10, [${val_reg}, #${leaf.offset + id}]\n`);
				emit_asm(status, `cmp x9, x10\n`);
				emit_asm(status, `b.eq ${next}\n`);
			}
			if (slot_reg === "x0") {
				if (leaf.offset !== 0) emit_asm(status, `add x0, x0, #${leaf.offset}\n`);
			} else {
				emit_asm(status, `add x0, ${slot_reg}, #${leaf.offset}\n`);
			}
			emit_asm(status, `bl ${leaf.destroy}_destroy\n`);
		} else if (leaf.kind === "box" || leaf.kind === "class") {
			emit_asm(status, `ldr x9, [${slot_reg}, #${leaf.offset}]\n`);
			emit_asm(status, `cbz x9, ${next}\n`);
			emit_asm(status, `ldr x10, [${val_reg}, #${leaf.offset}]\n`);
			emit_asm(status, `cmp x9, x10\n`);
			emit_asm(status, `b.eq ${next}\n`);
			emit_asm(status, `mov x0, x9\n`);
			emit_asm(status, `bl ${leaf.destroy}_destroy\n`);
			emit_asm(status, `ldr x0, [${slot_reg}, #${leaf.offset}]\n`);
			emit_free(status);
		} else if (leaf.kind === "func") {
			const no_destroy = `.Ldisp_noown_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `ldr x9, [${slot_reg}, #${leaf.offset}]\n`);
			emit_asm(status, `cbz x9, ${next}\n`);
			emit_asm(status, `ldr x10, [${val_reg}, #${leaf.offset}]\n`);
			emit_asm(status, `cmp x9, x10\n`);
			emit_asm(status, `b.eq ${next}\n`);
			emit_asm(status, `ldr w11, [x9, #16]\n`); // owned flag
			emit_asm(status, `cbz w11, ${next}\n`);
			emit_asm(status, `str x9, [sp, #-16]!\n`);
			emit_asm(status, `ldr x10, [x9, #24]\n`); // destroy_env
			emit_asm(status, `cbz x10, ${no_destroy}\n`);
			emit_asm(status, `ldr x0, [x9, #8]\n`); // env
			emit_asm(status, `blr x10\n`);
			emit_asm(status, `${no_destroy}:\n`);
			emit_asm(status, `ldr x0, [sp]\n`);
			emit_asm(status, `ldr x0, [x0, #8]\n`); // descriptor
			emit_free(status);
			emit_asm(status, `ldr x0, [sp], #16\n`);
			emit_free(status);
		} else if (leaf.kind === "enum" && leaf.enum_node) {
			// Tag-scoped guard: payloads of different cases never alias
			// (distinct allocations), so a differing tag reclaims outright;
			// the same tag reclaims only when every payload pointer differs.
			const en = leaf.enum_node;
			const owning_cases = en.cases.filter((c) =>
				c.params.some((p) => p.type.name === "string" || enum_payload_is_reference_a64(p, status)),
			);
			if (!owning_cases.length) continue;
			emit_asm(status, `ldr w9, [${slot_reg}, #${leaf.offset}]\n`);
			for (const c of owning_cases) {
				const idx = get_enum_case_index(en.name, c.name, status);
				const case_next = `.Ldisp_case_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				emit_asm(status, `cmp w9, #${idx}\n`);
				emit_asm(status, `b.ne ${case_next}\n`);
				emit_asm(status, `ldr w10, [${val_reg}, #${leaf.offset}]\n`);
				emit_asm(status, `cmp w10, #${idx}\n`);
				emit_asm(status, `b.ne ${next}_reclaim\n`);
				for (const p of c.params) {
					if (p.type.name !== "string" && !enum_payload_is_reference_a64(p, status)) continue;
					const poff = get_enum_payload_offset(en.name, c.name, p.name, status);
					emit_asm(status, `ldr x9, [${slot_reg}, #${leaf.offset + poff}]\n`);
					emit_asm(status, `ldr x10, [${val_reg}, #${leaf.offset + poff}]\n`);
					emit_asm(status, `cmp x9, x10\n`);
					emit_asm(status, `b.eq ${next}\n`);
				}
				emit_asm(status, `${case_next}:\n`);
			}
			emit_asm(status, `b ${next}_reclaim\n`);
			emit_asm(status, `${next}_reclaim:\n`);
			emit_enum_payload_frees_at(status, en.name, slot_reg, leaf.offset);
		}
		emit_asm(status, `${next}:\n`);
	}
}

/** The aarch64-side payload reference check (mirrors the C reclaim's). */
function enum_payload_is_reference_a64(
	p: { type: { name: string } },
	status: BuildStatus,
): boolean {
	return (
		status.structs.some((s) => s.name === p.type.name && s.is_class) ||
		status.traits.some((t) => t.name === p.type.name)
	);
}

/**
 * Specialized `alloc` for a Buffer whose element type owns heap data:
 * per-element destroy of the OLD slab (guarded on the constructed stamp —
 * grown-but-unwritten and moved-out slots are zeroed), free the slab, then
 * calloc the exact fresh one. The raw body dropped the old pointer — the
 * second Buffer hole in FOLLOWUP.md. x19 = self, x1 = size; returns cap.
 */
function emit_owning_alloc_T(elem: StructNode, status: BuildStatus) {
	const T_SIZE = get_struct_size(elem.name, status);
	const lbl = (s: string) =>
		`.Lalloc_${s}_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	const fresh = lbl("fresh");
	const drop = lbl("drop");
	const loop = lbl("loop");
	const skip = lbl("skip");
	const done = lbl("done");
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `mov x22, x1\n`); // size (survives the destroy calls)
	emit_asm(status, `ldr x20, [x19, #8]\n`); // old data base
	emit_asm(status, `cbz x20, ${fresh}\n`);
	emit_asm(status, `ldr x21, [x19, #16]\n`); // old cap
	emit_asm(status, `cbz x21, ${drop}\n`);
	// Destroy each constructed element in place, counting down (the stamp
	// guard skips grown-but-unwritten and moved-out slots).
	emit_asm(status, `${loop}:\n`);
	emit_asm(status, `mov x9, #${T_SIZE}\n`);
	emit_asm(status, `madd x10, x21, x9, x20\n`); // data + i * T_SIZE
	emit_asm(status, `sub x10, x10, x9\n`); // &slot[i - 1]
	emit_asm(status, `ldr x9, [x10]\n`); // constructed stamp
	emit_asm(status, `cbz x9, ${skip}\n`);
	emit_asm(status, `mov x0, x10\n`);
	emit_asm(status, `bl ${elem.name}_destroy\n`);
	emit_asm(status, `${skip}:\n`);
	emit_asm(status, `sub x21, x21, #1\n`);
	emit_asm(status, `cbnz x21, ${loop}\n`);
	emit_asm(status, `${drop}:\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_free(status);
	emit_asm(status, `${fresh}:\n`);
	emit_asm(status, `mov x0, x22\n`); // size
	emit_asm(status, `mov x1, #${T_SIZE}\n`);
	emit_asm(status, status.audit ? `bl _nomen_calloc_wrap\n` : `bl _calloc\n`);
	emit_asm(status, `str x0, [x19, #8]\n`); // data = fresh slab
	emit_asm(status, `str x22, [x19, #16]\n`); // cap = size
	emit_asm(status, `ldr x0, [x19, #16]\n`); // return cap
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
}

/**
 * Emit a specialized #destroy for a Buffer whose element type is a mv
 * value struct. Per-element T_destroy, then free the slab. Called from
 * build_struct_node instead of build_destroy_function when the element owns.
 * Returns true if the destroy was emitted.
 */
export function emit_owning_buffer_destroy_aarch64(node: StructNode, status: BuildStatus): boolean {
	const elem = owning_buffer_element_aarch64(node, status);
	const enum_elem = !elem ? owning_buffer_enum_element_aarch64(node, status) : undefined;
	const is_string = !elem && !enum_elem && owning_buffer_is_string_elem_aarch64(node);
	if (!elem && !enum_elem && !is_string) return false;

	// string slots are 16-byte fat values (free the ptr half only); struct and
	// enum slots are T_SIZE bytes.
	const T_SIZE = elem
		? get_struct_size(elem.name, status)
		: enum_elem
			? get_enum_size(enum_elem.name, status)
			: 16;
	const func_label = `${node.name}_destroy`;

	const old_scoped_declarations = status.scoped_declarations;
	const old_stack_size = status.stack_size;
	const old_stack_offsets = status.stack_offsets;
	const old_param_regs = status.function_param_regs;
	const old_param_vars = status.function_param_vars;
	const old_return_label = status.function_return_label;

	status.scoped_declarations = [];
	status.stack_size = 0;
	status.stack_offsets = new Map();

	const return_label = `.return_${func_label}`;
	status.function_return_label = return_label;
	const stack_placeholder = `STACK_SIZE_${func_label}`;

	emit_asm(status, `.p2align 2\n`);
	emit_asm(status, `${func_label}:\n`);
	// Export for the precompiled system object (Mach-O `_name` alias). Only in
	// system mode; single-TU builds keep the method file-local.
	if (status.emit_mode === "system" && status.platform !== "windows") {
		emit_asm(status, `.globl _${func_label}\n`);
		emit_asm(status, `_${func_label} = ${func_label}\n`);
	}
	emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);
	emit_asm(status, `str x19, [sp, #-16]!\n`);
	emit_asm(status, `mov x19, x0\n`); // x19 = self
	emit_asm(status, `sub sp, sp, #${stack_placeholder}\n`);
	emit_asm(status, `mov x29, sp\n`);

	status.function_param_regs = new Map();
	status.function_param_vars = new Set();
	status.function_param_regs.set("self", "x19");

	// if (self->data == 0) goto end
	emit_asm(status, `ldr x0, [x19, #8]\n`);
	emit_asm(status, `cbz x0, .Lownbuf_destroy_end_${func_label}\n`);
	// Save callee-saved
	emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `mov x20, x0\n`); // x20 = data base
	emit_asm(status, `ldr x21, [x19, #16]\n`); // x21 = cap
	emit_asm(status, `mov x22, #0\n`); // x22 = i = 0
	emit_asm(status, `.Lownbuf_destroy_loop_${func_label}:\n`);
	emit_asm(status, `cmp x22, x21\n`);
	emit_asm(status, `b.ge .Lownbuf_destroy_done_${func_label}\n`);
	// &slot[i] = x20 + i * T_SIZE
	emit_asm(status, `mov x3, #${T_SIZE}\n`);
	emit_asm(status, `madd x0, x22, x3, x20\n`);
	if (is_string) {
		// free(slot[i].ptr) — a NULL/zeroed slot is a no-op free. x0 holds
		// &slot[i]; the ptr half is at offset 0.
		emit_asm(status, `ldr x0, [x0]\n`);
		emit_free(status);
	} else if (enum_elem) {
		// Tag-guarded reclaim of the active case's string payloads.
		emit_enum_payload_frees_at(status, enum_elem.name, "x0");
	} else {
		// Constructed-slot guard (see emit_guarded_slot_destroy): x0 holds
		// &slot[i], so a zeroed cap slot skips the element destroy instead of
		// firing the user `#destroy` on unconstructed storage.
		emit_guarded_slot_destroy(status, elem!, "x0");
	}
	emit_asm(status, `add x22, x22, #1\n`);
	emit_asm(status, `b .Lownbuf_destroy_loop_${func_label}\n`);
	emit_asm(status, `.Lownbuf_destroy_done_${func_label}:\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_free(status);
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldp x20, x21, [sp], #16\n`);
	emit_asm(status, `.Lownbuf_destroy_end_${func_label}:\n`);
	emit_asm(status, `str xzr, [x19, #8]\n`);
	emit_asm(status, `str xzr, [x19, #16]\n`);

	emit_asm(status, `${return_label}:\n`);

	const total_stack = Math.ceil((status.stack_size || 0) / 16) * 16;
	status.code = status.code.replace(
		`sub sp, sp, #${stack_placeholder}`,
		frame_reservation(status, total_stack),
	);
	if (total_stack > 0) {
		emit_asm(status, `add sp, sp, #${total_stack}\n`);
	}
	emit_asm(status, `ldr x19, [sp], #16\n`);
	emit_asm(status, `ldp x29, x30, [sp], #16\n`);
	emit_asm(status, `ret\n`);

	status.scoped_declarations = old_scoped_declarations;
	status.function_param_regs = old_param_regs;
	status.function_param_vars = old_param_vars;
	status.function_return_label = old_return_label;
	status.stack_size = old_stack_size;
	status.stack_offsets = old_stack_offsets;
	return true;
}
