import type BuildStatus from "../build_c/BuildStatus.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import { struct_needs_destroy } from "../build_common/destroy_analysis.ts";
import { find_enum_for_case, find_target_enum } from "../build_common/find_enum.ts";
import { is_fixed_array } from "../build_common/layout.ts";
import { mono_struct_name, mono_type_name, resolve_mono_type } from "../build_common/mono_name.ts";
import { move_enum_payload_arg, moved_enum } from "../build_common/moved_enum.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import panic_place from "../build_common/panic_place.ts";
import {
	drop_self_written_string_field_records,
	scan_self_string_field_writes,
} from "../build_common/scan_self_string_writes.ts";
import { call_returns_borrow } from "../build_common/string_return_analysis.ts";
import { param_is_string_transfer } from "../build_common/string_transfer.ts";
import { trait_slot } from "../build_common/trait_slots.ts";
import { transfer_ref_param_field_records } from "../build_common/transfer_ref_param_records.ts";
import {
	tuple_literal_payload_copies,
	tuple_string_paths,
} from "../build_common/tuple_join_copies.ts";
import { is_float_type, is_scalar_type } from "../built_in_types.ts";
import { is_built_in_type, is_signed_int_type, is_signed_type } from "../built_in_types.ts";
import { is_box_type } from "../check/utils/box.ts";
import { mangled_label } from "../check/utils/function_overload.ts";
import { is_int_literal } from "../int_literal.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import IndexNode from "../nodes/IndexNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import {
	forwarded_param_tree,
	staged_data_reg,
	staged_index_reg,
	unwrap_noop_int_cast,
} from "./access_staging.ts";
import { array_licm_enabled } from "./array_licm.ts";
import build_function_call_node, { build_function_call } from "./build_function_call_node.ts";
import { boxable_value_struct_arg, emit_box_value_struct_arg } from "./build_function_call_node.ts";
import {
	build_in_place_donor_bump,
	build_in_place_push,
	build_string_take_push,
	build_in_place_store,
} from "./build_in_place_push.ts";
import build_inline_method, {
	begin_inline_splice,
	end_inline_splice,
	inline_splice_active,
	inline_splice_depth,
	naked_inline_skips_self,
} from "./build_inline_method.ts";
import build_node from "./build_node.ts";
import build_nursery_spawn from "./build_nursery_spawn.ts";
import { build_operand, tree_is_call_free } from "./build_operation_node.ts";
import aarch64_size from "./utils/aarch64_size.ts";
import { emit_free, emit_malloc, emit_strdup } from "./utils/audit.ts";
import {
	all_scope_frames,
	emit_row_free,
	consume_anchor_slot,
	emit_string_field_strdups_at,
	find_anchor_slot,
	mark_moved_if_struct,
	trait_class_for,
	transfer_string_donor,
} from "./utils/auto_destroy.ts";
import {
	emit_descriptor_address,
	emit_dispose_lambda_args_a64,
	mark_frame_closure_a64,
	materialize_func_value_a64,
} from "./utils/closure_a64.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import { emit_deep_array_copy } from "./utils/deep_array_copy.ts";
import emit_panic from "./utils/emit_panic.ts";
import emit_fixed_array_arg, { fixed_array_arg_kind } from "./utils/fixed_array_arg.ts";
import { array_length_key, array_pin_key } from "./utils/nir_regalloc.ts";
import { owns_specialized_primitive } from "./utils/owning_buffer_specialize.ts";
import { emit_index_address, pointer_element_size } from "./utils/ptr_access.ts";
import { with_ref_nullable_args } from "./utils/ref_nullable_args.ts";
import { with_ref_string_args } from "./utils/ref_string_args.ts";
import { is_auto_inline_method } from "./utils/scan_inline_candidates.ts";
import { NUM_REG_ARGS } from "./utils/stack_args.ts";
import {
	allocate_stack_space,
	emit_deref_var_address,
	emit_var_address,
	emit_var_load,
	is_local_ref_var,
} from "./utils/stack_var.ts";
import {
	emit_pair_load_x29,
	emit_pair_store_x29,
	emit_strdup_string,
	emit_string_pair_load_at,
} from "./utils/string_pair.ts";
import { get_enum_size } from "./utils/struct_layout.ts";
import { get_enum_sret_size } from "./utils/struct_layout.ts";
import {
	emit_struct_copy,
	get_enum_payload_offset,
	get_field,
	get_field_offset,
	get_struct_size,
	get_type_size,
} from "./utils/struct_layout.ts";
import { emit_trait_field_offset_add, trait_of_target } from "./utils/trait_field_offset.ts";
import {
	emit_view_materialize_owned,
	emit_view_string_arg,
	is_view_value,
} from "./utils/view_value.ts";

/**
 * Whether `struct_node` is a monomorphized `Array<T>` (`Array_<T>`). The mono
 * name is unambiguous — the compiler derives it itself (`"Array_" + elem`)
 * for every `Array<T>` instantiation, so a name match is always an Array mono.
 */
function is_array_mono_struct(struct_node: StructNode | undefined, status: BuildStatus): boolean {
	return (
		!!struct_node &&
		!struct_node.is_generic &&
		struct_node.name.startsWith("Array_") &&
		!!status.structs.find((s) => s.name === struct_node.name)
	);
}

// Emit `string.length` leaving the length in x0 — a load of the fat
// string's len half, never strlen. If the target expression produces an
// owned heap string temporary (e.g. Json.stringify(...) or an operator/
// interpolation result), free its ptr after reading `.len`.
// A `string` struct's self keeps its len in x20 (the pair prologue).
function emit_string_length(target: BaseNode, status: BuildStatus) {
	if (target.node_type === "value") {
		const name = (target as ValueNode).value;
		if (name === "self" && status.current_struct?.name === "string") {
			status.last_result_is_heap = false;
			emit_asm(status, `mov x0, x20\n`);
			return;
		}
	}
	status.last_result_is_heap = false;
	build_node(target, status);
	ensure_newline(status);
	// x0/x1 = the fat value. An owned heap temp's ptr must be freed after
	// the read (the caller keeps only the length). The len half is spilled
	// across the free call — a temporary register would be clobbered (x9-x15
	// are caller-saved).
	if (status.last_result_is_heap) {
		emit_asm(status, `str x1, [sp, #-16]!\n`);
		emit_free(status);
		emit_asm(status, `ldr x0, [sp], #16\n`);
	} else {
		emit_asm(status, `mov x0, x1\n`);
	}
	status.last_result_is_heap = false;
}

/**
 * Inline fast path for `.at(i)` on a plain (non-view) `string` receiver.
 * A string local/param keeps its fat (ptr, len) pair in two stack slots —
 * the same layout `build_view_op` relies on — and the checker has already
 * proven `at`'s `index >= 0 && index < self.length` constraint at the call
 * site (an unverifiable index is a compile error outside core, matching the
 * fixed-size array `.at` fast path, which also emits an unchecked load).
 * The generic path pays a full `bl string_at` frame per character — the
 * dominant cost of byte-scanning loops (regex engine, FASTA parsing).
 * Returns true when handled.
 */
/**
 * The receiver's slot when `target.at(i)` takes the inline string path
 * (build_string_at_inline): a named string local or param with its fat pair
 * in a stack slot, or "self" in a string method, whose pointer rides in x19
 * (build_struct_node's string-self prologue). Exported so the loop planner's call-free
 * scan (tree_is_call_free) agrees with the emitter exactly — an `at` it
 * counts as a call strips byte-scanning loops of their caller-saved pool.
 */
export function string_at_inline_base(
	target: BaseNode,
	access_func: AccessFunctionCallNode,
	status: BuildStatus,
): number | "self" | undefined {
	if (!STRING_BYTE_READS.has(access_func.name) || access_func.params.length !== 1) return undefined;
	if (target.node_type !== "value") return undefined;
	const name = (target as ValueNode).value;
	if (name === "self") {
		if (access_func.name !== "at") return undefined;
		return status.current_struct?.name === "string" &&
			status.function_param_regs?.get("self") === "x19"
			? "self"
			: undefined;
	}
	if (name.startsWith('"')) return undefined; // literal receivers keep the call path
	let t: Type | undefined = type_from_value_node(target);
	if (!t?.name) t = status.variable_types?.get(name);
	if (!t || t.name !== "string" || t.is_view || t.is_array || t.is_ref) return undefined;
	return status.stack_offsets?.get(name);
}

/** String methods that read one byte as a number. */
const STRING_BYTE_READS = new Set(["at", "char_code_at", "char_code_at_or_panic"]);

/**
 * `xs.at_or_panic(i)` on an array of scalars: `at`'s inline load, after one
 * unsigned compare (a negative index is above any length).
 */
export function is_checked_scalar_at(type: Type, access_func: AccessFunctionCallNode): boolean {
	return (
		access_func.name === "at_or_panic" &&
		access_func.params.length === 1 &&
		!!type.is_array &&
		!type.elem &&
		!type.is_view &&
		!type.is_nullable &&
		!access_func.inline_nested_access &&
		is_scalar_type(type.name)
	);
}

/** An array length written as a literal that fits a compare's immediate. */
function fixed_length(length: BaseNode | undefined): number | undefined {
	const text = (length as ValueNode | undefined)?.value;
	if (typeof text !== "string" || !is_int_literal(text)) return undefined;
	const n = Number(text.replace(/_/g, ""));
	return n < 4096 ? n : undefined;
}

/** A fixed-size array declared in this function (or the one it is built into),
 *  not one passed to it. */
function is_frame_table(target: BaseNode, type: Type, status: BuildStatus): boolean {
	if (type.storage_kind !== "stack_array" || type.is_array_heap) return false;
	if (target.node_type !== "value") return false;
	const name = (target as ValueNode).value;
	return (
		!status.heap_array_vars?.has(name) &&
		!status.function_param_types?.has(name) &&
		!status.function_array_params?.has(name) &&
		!status.function_variadic_params?.has(name) &&
		!is_local_ref_var(name, status)
	);
}

/** Panic unless the index in x1 is inside the array whose elements start at x9. */
function emit_array_index_check(
	length: BaseNode | undefined,
	start: number,
	status: BuildStatus,
): void {
	const fixed = fixed_length(length);
	if (fixed !== undefined) {
		emit_asm(status, `cmp x1, #${fixed}\n`);
	} else {
		emit_asm(status, `ldur x10, [x9, #-8]\n`);
		emit_asm(status, `cmp x1, x10\n`);
	}
	emit_index_panic(start, status);
}

/** Build `func` in place of the call `node`, where any panic in it is said to be. */
function build_inlined_at(
	node: AccessNode,
	struct: StructNode,
	func: FunctionNode,
	status: BuildStatus,
): void {
	const outer = status.inlined_at;
	status.inlined_at = panic_place(status.root, node.start) ?? outer;
	build_inline_method(struct, func, status);
	status.inlined_at = outer;
}

/** After an unsigned compare of an index with a length: panic unless it is lower. */
function emit_index_panic(start: number, status: BuildStatus): void {
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	emit_asm(status, `b.lo .Lin_range_${id}\n`);
	emit_panic(status, "index out of range", start);
	emit_asm(status, `.Lin_range_${id}:\n`);
}

function build_string_at_inline(
	node: AccessNode,
	access_func: AccessFunctionCallNode,
	status: BuildStatus,
): boolean {
	const base = string_at_inline_base(node.target, access_func, status);
	if (base === undefined) return false;
	// index → x1, ptr → x0, zero-extended byte load (char is unsigned).
	build_operand(access_func.params[0], "x1", status);
	ensure_newline(status);
	if (base === "self") {
		if (access_func.name !== "at") throw new Error("a string's own checked read isn't inlined");
		emit_asm(status, `ldrb w0, [x19, x1]\n`);
		return true;
	}
	if (access_func.name === "char_code_at_or_panic") {
		emit_asm(status, `ldp x0, x2, [x29, #${base}]\n`);
		emit_asm(status, `cmp x1, x2\n`);
		emit_index_panic(node.start, status);
	} else {
		emit_asm(status, `ldr x0, [x29, #${base}]\n`);
	}
	emit_asm(status, `ldrb w0, [x0, x1]\n`);
	return true;
}

/**
 * `view T` builtins, operating on the (ptr, len) slice stored in two stack
 * slots ([base]=ptr, [base+8]=len):
 *   v.at(i)        →  element at ptr[i], left in x0 (or a sret temp for a
 *                     struct element, with x0 = temp address)
 *   v.to_string()  →  malloc(len+1); memcpy; null-terminate; owned copy in x0
 *                     (string views only)
 * The receiver is either a NAMED view local/param (pair in its two stack
 * slots) or an INLINE view-producing expression such as
 * `text.slice(start, end).to_string()` — the expression leaves the pair in
 * x0/x1, which is spilled to scratch slots first. Without this, the inline
 * chain falls through to struct-method dispatch and resolves to
 * `string_to_string` (an identity `mov x0, x19`), handing consumers the raw
 * slice pointer — not NUL-terminated at len — and strlen-based readers run
 * past the slice.
 * Returns true if handled (caller skips struct-method dispatch).
 */
function build_view_op(
	node: AccessNode,
	access_func: AccessFunctionCallNode,
	status: BuildStatus,
): boolean {
	let t = type_from_value_node(node.target);
	if (!t?.is_view && node.target.node_type === "value") {
		const vt = status.variable_types?.get((node.target as ValueNode).value);
		if (vt?.is_view) t = vt;
	}
	if (!t?.is_view && !is_view_value(node.target, status)) return false;

	// A named view local/param keeps its (ptr, len) pair in two stack slots.
	// An inline view expression is built first (pair lands in x0/x1) and
	// spilled to scratch slots so both receiver shapes share the paths below.
	let base: number | undefined;
	if (node.target.node_type === "value") {
		base = status.stack_offsets?.get((node.target as ValueNode).value);
	}
	if (base === undefined) {
		build_node(node.target, status);
		ensure_newline(status);
		const temp_base = allocate_stack_space(status, 16, 16);
		emit_asm(status, `str x0, [x29, #${temp_base}]\n`);
		emit_asm(status, `str x1, [x29, #${temp_base + 8}]\n`);
		base = temp_base;
	}
	// When only is_view_value recognized the receiver (e.g. a view param
	// whose bare reference lost its cached type), the checker has already
	// guaranteed `.to_string` implies a `view string` — default to string.
	const view_elem = t?.name || "string";

	const elem_name = view_elem === "string" && !t?.view_of_elements ? "char" : view_elem;

	if (access_func.name === "at" && access_func.params.length === 1) {
		// index → x0, then x1=index, x0=ptr
		build_operand(access_func.params[0], "x1", status);
		ensure_newline(status);
		emit_asm(status, `ldr x0, [x29, #${base}]\n`);
		// A view of a nested array's rows: the slot is the row's base pointer.
		if (t?.elem) {
			emit_asm(status, `ldr x0, [x0, x1, lsl #3]\n`);
			return true;
		}
		const elem_struct = status.structs.find((s) => s.name === elem_name && !s.is_simple_type);
		if (elem_struct) {
			// Struct element: addr = ptr + index*size; memcpy into a sret temp;
			// leave x0 = temp address (matches struct-returning method calls).
			const size = get_struct_size(elem_name, status);
			emit_asm(status, `mov x2, #${size}\n`);
			emit_asm(status, `madd x0, x1, x2, x0\n`); // x0 = ptr + index*size
			const temp_offset = allocate_stack_space(status, size);
			emit_asm(status, `mov x1, x0\n`); // x1 = elem addr (src)
			emit_asm(status, `add x0, x29, #${temp_offset}\n`); // x0 = temp (dst)
			emit_asm(status, `mov x2, #${size}\n`);
			emit_asm(status, `bl _memcpy\n`);
			emit_asm(status, `add x0, x29, #${temp_offset}\n`); // reload dst
			return true;
		}
		// A string element (a view over a string ARRAY): the 16-byte
		// (ptr, len) slot, borrowed — into (x0, x1).
		if (elem_name === "string") {
			emit_asm(status, `add x0, x0, x1, lsl #4\n`);
			emit_asm(status, `ldp x0, x1, [x0]\n`);
			return true;
		}
		// Primitive element: scaled load based on element width. char is a
		// unicode point (non-negative) — zero-extend like the other unsigned
		// scalar loads.
		const size = aarch64_size(elem_name);
		const signed = is_signed_int_type(elem_name);
		if (size === 1) {
			emit_asm(status, signed ? `ldrsb x0, [x0, x1]\n` : `ldrb w0, [x0, x1]\n`);
		} else if (size === 2) {
			emit_asm(status, signed ? `ldrsh x0, [x0, x1, lsl #1]\n` : `ldrh w0, [x0, x1, lsl #1]\n`);
		} else if (size === 4) {
			emit_asm(status, signed ? `ldrsw x0, [x0, x1, lsl #2]\n` : `ldr w0, [x0, x1, lsl #2]\n`);
		} else {
			emit_asm(status, `ldr x0, [x0, x1, lsl #3]\n`);
		}
		return true;
	}
	if (access_func.name === "to_string" && view_elem === "string") {
		// Load ptr/len into x0/x1, then materialize an owned, len-bounded
		// copy (malloc(len+1); memcpy; null-terminate).
		emit_asm(status, `ldr x0, [x29, #${base}]\n`);
		emit_asm(status, `ldr x1, [x29, #${base + 8}]\n`);
		emit_view_materialize_owned(status);
		status.last_result_is_heap = true;
		return true;
	}
	return false;
}

/**
 * Direct-source field read (ASM_PLAN_2 tranche H + follow-up): a field read
 * off a named receiver — a single `.field` hop or a chain of inline
 * value-struct hops (`a.b.c`, offsets summed) — loaded DIRECTLY into
 * `target_reg`; the generic path spends a `mov x0, <home>` + per-hop loads
 * + caller-side `mov <target>, x0` shuffles. Handles the same receiver
 * homes as build_access_field's generic tail (param register / ref-local
 * deref / local slot address) and the same width/signedness table. Returns
 * false for every shape build_access_field special-cases upstream (enums,
 * views, strings, func-typed fields, class vars, array/nullable receivers,
 * struct-typed final fields, chains through anything but plain value
 * structs) — the caller then falls back to build_node unchanged.
 */
/**
 * Width/signedness table for a scalar field load from a resolved base
 * address. Shared by the single-hop and chain direct-load paths (and by the
 * generic tail they replace) — same instructions, different base.
 */
function emit_scalar_field_load(
	base: string,
	offset: number,
	field_type_name: string,
	target_reg: string,
	status: BuildStatus,
): void {
	const size = aarch64_size(field_type_name);
	const signed = is_signed_type(field_type_name);
	if (size === 1) {
		emit_asm(
			status,
			signed
				? `ldrsb ${target_reg}, [${base}, #${offset}]\n`
				: `ldrb ${target_reg.replace("x", "w")}, [${base}, #${offset}]\n`,
		);
	} else if (size === 2) {
		emit_asm(
			status,
			signed
				? `ldrsh ${target_reg}, [${base}, #${offset}]\n`
				: `ldrh ${target_reg.replace("x", "w")}, [${base}, #${offset}]\n`,
		);
	} else if (size === 4) {
		emit_asm(
			status,
			signed
				? `ldrsw ${target_reg}, [${base}, #${offset}]\n`
				: `ldr ${target_reg.replace("x", "w")}, [${base}, #${offset}]\n`,
		);
	} else {
		emit_asm(status, `ldr ${target_reg}, [${base}, #${offset}]\n`);
	}
}

/**
 * Resolve the receiver's home and emit the field load from it: a callee-
 * saved param register loads directly; a slot/ref receiver resolves its
 * base address INTO the target register (this load's scratch) and loads
 * from it. Returns false when the home is neither (caller-saved param reg,
 * heap array) — the caller falls back to build_node unchanged.
 */
function load_field_from_receiver_home(
	receiver_name: string,
	offset: number,
	field_type_name: string,
	target_reg: string,
	status: BuildStatus,
): boolean {
	const paramReg = get_param_reg(receiver_name, status);
	if (paramReg && /^x(?:19|2[0-8])$/.test(paramReg)) {
		// The receiver's home IS a callee-saved register: one direct load.
		emit_scalar_field_load(paramReg, offset, field_type_name, target_reg, status);
		return true;
	}
	if (paramReg || status.heap_array_vars?.has(receiver_name)) return false;
	if (is_local_ref_var(receiver_name, status)) {
		emit_deref_var_address(status, target_reg, receiver_name);
	} else {
		emit_var_address(status, target_reg, receiver_name);
	}
	emit_scalar_field_load(target_reg, offset, field_type_name, target_reg, status);
	return true;
}

/**
 * Multi-hop direct field read (`a.b.c` off a named base — ASM_PLAN_2
 * tranche H follow-up): every intermediate hop must be a plain INLINE
 * value-struct field (a class hop is a pointer dereference, a string/view
 * hop a fat pair — both change the addressing) and the final hop a scalar;
 * the read is then `base_home + Σoffset`, one instruction where the
 * generic path built each hop through x0 with a caller-side shuffle.
 * Returns false for every other shape — the caller falls back to
 * build_node unchanged.
 */
function emit_direct_field_chain(
	access_node: AccessNode,
	target_reg: string,
	status: BuildStatus,
): boolean {
	const hops: AccessFieldNode[] = [];
	let cursor: BaseNode = access_node;
	while (cursor.node_type === "access") {
		const hop = cursor as AccessNode;
		if (hop.access?.node_type !== "access_field") return false;
		hops.unshift(hop.access as AccessFieldNode);
		cursor = hop.target;
	}
	if (cursor.node_type !== "value") return false;
	const receiver_name = (cursor as ValueNode).value;
	if (typeof receiver_name !== "string" || receiver_name === "null") return false;

	let base_type = type_from_value_node(cursor);
	if (!base_type?.name) {
		if (receiver_name === "self" && status.current_struct) {
			base_type = new Type(status.current_struct.name);
		} else if (status.variable_types?.has(receiver_name)) {
			base_type = status.variable_types.get(receiver_name)!;
		} else {
			const decl = status.scoped_declarations.findLast((d) => d.name === receiver_name);
			if (decl?.type?.name) {
				base_type = decl.type;
			}
		}
	}
	if (!base_type?.name) return false;
	if (base_type.is_array || base_type.is_view || base_type.is_nullable) return false;
	if (base_type.name === "string" || base_type.name === "func") return false;
	const base_struct = status.structs.find((s) => s.name === base_type.name && !s.is_generic);
	if (!base_struct || base_struct.is_class || base_struct.is_simple_type) return false;
	if (!base_struct.fields.find((f) => f.name === hops[0].name)) return false;
	if (status.bitsets.find((b) => b.name === base_type.name)) return false;
	if (receiver_name === "self" && is_array_mono_struct(base_struct, status)) return false;

	let hop_type = base_type;
	let offset = 0;
	let final_field_type = "";
	for (let i = 0; i < hops.length; i++) {
		const field = resolve_field_type(hops[i], hop_type.name, status);
		const field_name = field?.name || "";
		if (!field_name || field!.is_ref || field!.is_nullable || field!.is_view) return false;
		// An array is named by its element: the generic path knows its width.
		if (i === hops.length - 1 && field!.is_array) return false;
		const field_struct = status.structs.find((s) => s.name === field_name && !s.is_simple_type);
		// The offset hop is looked up in the struct CONTAINING it (hop_type);
		// only afterwards does hop_type advance to the field's own struct.
		offset += get_field_offset(hop_type.name, hops[i].name, status);
		if (i === hops.length - 1) {
			// Final hop: scalar only. Struct-typed fields (value or class),
			// fat strings, func fields, and multi-word enum payloads stay on
			// the generic path.
			final_field_type = field_name;
			if (field_struct || field_name === "string" || field_name === "func") return false;
			if (status.enums.find((e) => e.name === field_name && e.has_associated_data)) {
				return false;
			}
		} else {
			// An `Array<Struct>` field is a heap pointer, not an inline struct:
			// `b.ls.length` must load through it (the generic path).
			if (!field_struct || field_struct.is_class || field!.is_array) return false;
			hop_type = field!;
		}
	}
	return load_field_from_receiver_home(receiver_name, offset, final_field_type, target_reg, status);
}

export function emit_direct_field_load(
	node: BaseNode,
	target_reg: string,
	status: BuildStatus,
): boolean {
	if (node.node_type !== "access") return false;
	const access_node = node as AccessNode;
	if (access_node.access?.node_type !== "access_field") return false;
	// Multi-hop chain: same direct-load idea with the offsets summed.
	if (access_node.target?.node_type === "access") {
		return emit_direct_field_chain(access_node, target_reg, status);
	}
	if (access_node.target?.node_type !== "value") return false;
	const access_field = access_node.access as AccessFieldNode;
	const receiver_name = (access_node.target as ValueNode).value;
	if (typeof receiver_name !== "string" || receiver_name === "null") return false;
	if (access_field.type?.name === "func") return false;

	let target_type = type_from_value_node(access_node.target);
	if (!target_type?.name) {
		if (receiver_name === "self" && status.current_struct) {
			target_type = new Type(status.current_struct.name);
		} else if (status.variable_types?.has(receiver_name)) {
			target_type = status.variable_types.get(receiver_name)!;
		} else {
			const decl = status.scoped_declarations.findLast((d) => d.name === receiver_name);
			if (decl?.type?.name) {
				target_type = decl.type;
			}
		}
	}
	if (!target_type?.name) return false;
	if (target_type.is_array || target_type.is_view || target_type.is_nullable) return false;
	if (target_type.name === "string" || target_type.name === "func") return false;
	// POSITIVE gate: the generic tail is only valid for a plain VALUE STRUCT
	// receiver whose field list actually contains the accessed name. Every
	// other shape build_access_field handles upstream (bitset cases, enums
	// and their payloads, static/type members, array length, array-mono
	// self, trait receivers) must fall back to build_node unchanged.
	const target_struct = status.structs.find((s) => s.name === target_type.name && !s.is_generic);
	if (!target_struct || target_struct.is_class || target_struct.is_simple_type) return false;
	if (!target_struct.fields.find((f) => f.name === access_field.name)) return false;
	if (status.bitsets.find((b) => b.name === target_type.name)) return false;
	if (receiver_name === "self" && is_array_mono_struct(target_struct, status)) return false;

	const field_type_obj = resolve_field_type(access_field, target_type.name, status);
	const resolved_field_type = field_type_obj?.name || "";
	// An array is named by its element: the generic path knows its width.
	if (field_type_obj?.is_array) return false;
	const field_is_struct =
		!!resolved_field_type &&
		!field_type_obj?.is_ref &&
		!is_nullable_word(field_type_obj, resolved_field_type, status) &&
		is_struct_type(resolved_field_type, status);
	if (field_is_struct || resolved_field_type === "string" || field_type_obj?.is_view) return false;
	// An enum-with-data field is multi-word: its value is its address, which
	// build_access_field takes (a word load would read the tag).
	if (
		!field_type_obj?.is_ref &&
		!field_type_obj?.is_array &&
		is_enum_with_data_type(resolved_field_type, status)
	) {
		return false;
	}

	const offset = compute_field_offset(access_node, status);
	return load_field_from_receiver_home(
		receiver_name,
		offset,
		resolved_field_type,
		target_reg,
		status,
	);
}

/**
 * Whether a nullable field is one word that is 0 for null: a box or a ref. A
 * nullable value struct is stored inline with a flag after it, so its value is
 * its address like any other struct field's.
 */
function is_nullable_word(type: Type | undefined, name: string, status: BuildStatus): boolean {
	return !!type?.is_nullable && !!status.structs.find((s) => s.name === name)?.is_class;
}

export function emit_address_of(node: BaseNode, status: BuildStatus) {
	if (node.node_type === "value" && moved_enum(node as ValueNode, status)) {
		build_node(node, status);
		ensure_newline(status);
		return;
	}
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
		// A bare enum-shorthand case value (`.refused`, rewritten to
		// `Enum_case`) is not a variable — build it, which leaves the address
		// of a tag+payload temp in x0 for enums with associated data. Without
		// this the pseudo-name falls through to emit_var_address and links as
		// a dead symbol (the `!`-lift of a payload-less case of a mixed enum).
		if ((node as ValueNode).is_enum_shorthand) {
			const found = find_enum_for_case(name, status);
			if (found?.enum_node.has_associated_data) {
				build_node(node, status);
				ensure_newline(status);
				return;
			}
		}
		if (is_local_ref_var(name, status)) {
			emit_deref_var_address(status, "x0", name);
		} else if (status.heap_array_vars?.has(name)) {
			emit_var_load(status, "x0", name, 8);
		} else {
			emit_var_address(status, "x0", name);
			// STRUCT_PLAN_3 B4: a trait-typed local is a boxed handle — the
			// address of its INSTANCE, not of the pointer slot.
			const tn = (node as ValueNode).type?.name;
			if (
				tn &&
				status.traits.find((t) => t.name === tn) &&
				trait_class_for(status, name) !== undefined
			) {
				emit_asm(status, `ldr x0, [x0]\n`);
			}
		}
	} else if (node.node_type === "access") {
		const access = node as AccessNode;
		// `Shape.dot` — a payload-less case of an enum with associated data,
		// spelled through the enum's name. Like the shorthand above it is a
		// value, not a field of a variable named `Shape`: build it, which
		// leaves the address of a tag+payload temp in x0.
		if (access.access.node_type === "access_field" && access.target.node_type === "value") {
			const { value, type } = access.target as ValueNode;
			const named = find_target_enum(type?.name, value, status);
			const enum_node = named?.has_associated_data ? named : undefined;
			const case_name = (access.access as AccessFieldNode).name;
			if (
				enum_node?.cases.some((c) => c.name === case_name) &&
				!status.stack_offsets?.has(enum_node.name)
			) {
				build_node(node, status);
				ensure_newline(status);
				return;
			}
		}
		if (access.access.node_type === "access_field") {
			const access_field = access.access as AccessFieldNode;
			const target_type = type_from_value_node(access.target);
			const offset = get_field_offset(target_type.name, access_field.name, status);
			// A trait-declared field's offset depends on the conformer.
			const target_trait = trait_of_target(target_type, status);
			if (access.target.node_type === "value") {
				const name = (access.target as ValueNode).value;
				const paramReg = get_param_reg(name, status);
				if (paramReg) {
					if (paramReg !== "x0") {
						emit_asm(status, `mov x0, ${paramReg}\n`);
					}
				} else if (is_local_ref_var(name, status)) {
					emit_deref_var_address(status, "x0", name);
				} else {
					emit_var_address(status, "x0", name);
					// B4: a boxed trait local's field lives in the heap instance.
					if (
						target_type?.name &&
						status.traits.find((t) => t.name === target_type.name) &&
						trait_class_for(status, name) !== undefined
					) {
						emit_asm(status, `ldr x0, [x0]\n`);
					}
				}
			} else if (access_chain_crosses_class(access, status) || target_trait) {
				// The target chain crosses a class-typed hop: it evaluates to a
				// POINTER, so recurse by building it (loading each hop) rather
				// than taking the address of the pointer slot. A trait-typed
				// target likewise builds to its handle (the instance pointer).
				build_node(access.target, status);
				ensure_newline(status);
			} else {
				emit_address_of(access.target, status);
				ensure_newline(status);
			}
			if (target_trait) {
				emit_trait_field_offset_add(status, target_trait, access_field.name);
			} else if (offset) {
				emit_asm(status, `add x0, x0, #${offset}\n`);
			}
		} else {
			build_node(node, status);
			ensure_newline(status);
		}
	} else {
		build_node(node, status);
		ensure_newline(status);
	}
}

let access_temp_counter = 0;

function is_struct_type(type_name: string, status: BuildStatus): boolean {
	// A class is a reference type (heap pointer passed by value), not a value
	// struct passed by address — exclude it so class args/fields take the
	// scalar pointer path instead of being emitted by address + dereferenced.
	return !!status.structs.find((s) => s.name === type_name && !s.is_simple_type && !s.is_class);
}

/**
 * Store one enum-with-data case argument into the enum temp at
 * `[x29 + abs_offset]`. A payload can be multi-word (a value struct, or a
 * nested enum-with-data blob): those are COPIED byte-for-byte from the
 * argument's address — storing the single `x0` word would put a pointer to the
 * argument's temporary (or a struct's first field) into the payload instead of
 * the value. A `string` payload is an owned copy (strdup'd pair); a
 * class/trait reference and a scalar store their width.
 *
 * Mirrors the load side (`emit_enum_payload_binding_load`): the enum layout
 * sizes/offsets come from `get_type_size`, so construction and binding agree.
 *
 * The in-place construction guarantee's enum-payload tranche (`in_place` —
 * the checker's `in_place_payload_indices` stamp): the argument is a direct
 * call of the payload type, so it constructs STRAIGHT INTO the payload slot
 * instead of materializing a temp that the store then copies —
 * - `string`: the produced (ptr, len) pair stores raw when the call's result
 *   is a fresh heap allocation (the payload owns the buffer; the strdup and
 *   the hoisted temp's scope-exit free disappear), and falls back to the
 *   strdup'd owned copy when it is not (a borrow/rodata pair must not be
 *   claimed — the payload free would free foreign storage);
 * - a multi-word value struct: the sret preset window (`call_x8_preset` +
 *   a frame-spilled payload address — the same destination protocol the
 *   in-place push constructs under) makes the callee write the payload slot
 *   directly; the sret temp home and the struct copy disappear. A ≤8-byte
 *   struct payload keeps the ordinary width store (no temp exists to elide).
 */
/**
 * A tuple literal payload (`.ok([4, "x4"])`): the payload frees every string
 * path, so copy the ones the literal doesn't own, in the payload slot.
 */
function copy_tuple_literal_payload(
	status: BuildStatus,
	arg: BaseNode,
	type_name: string,
	abs_offset: number,
) {
	const copies = tuple_literal_payload_copies(arg, status);
	if (!copies.length) return;
	const all = tuple_string_paths(type_name, status);
	const skip = new Set(all.filter((p) => !copies.includes(p)));
	emit_string_field_strdups_at(status, type_name, "x29", abs_offset, skip);
}

export function emit_enum_payload_arg_store(
	status: BuildStatus,
	arg: BaseNode,
	type: Type,
	abs_offset: number,
	in_place = false,
) {
	const type_name = type.name;
	if (type_name === "string" && !type.is_view) {
		// A string payload is an OWNED copy: strdup the (ptr, len) pair the
		// arg built, then store both halves — the enum value outlives the
		// producer's local, and the scope-exit payload free needs a heap ptr.
		// A method call's result (`self.unpack(n)`) is a temp nobody else
		// owns, exactly like a marked plain call: when its build reports a
		// heap pair, the payload takes it rather than copying and leaking it.
		const is_method_call =
			arg.node_type === "access" && (arg as AccessNode).access?.node_type === "access_func";
		const take_direct = (in_place && arg.node_type === "func_call") || is_method_call;
		if (take_direct) {
			// Fresh signal: the arg build decides heapness (the same
			// discipline the assignment lowering stores under).
			status.last_result_is_heap = false;
		}
		build_node(arg, status);
		ensure_newline(status);
		if (take_direct && status.last_result_is_heap) {
			// The produced pair is a fresh heap allocation — the payload owns
			// the buffer now; no strdup, no temp, no caller-side reclaim.
			emit_asm(status, `str x0, [x29, #${abs_offset}]\n`);
			emit_asm(status, `str x1, [x29, #${abs_offset + 8}]\n`);
			status.last_result_is_heap = false;
			return;
		}
		emit_strdup_string(status);
		emit_asm(status, `str x0, [x29, #${abs_offset}]\n`);
		emit_asm(status, `str x1, [x29, #${abs_offset + 8}]\n`);
		return;
	}
	const size = get_type_size(type, status);
	const is_class = !!status.structs.find((s) => s.name === type_name && s.is_class);
	const is_trait = !!status.traits.find((t) => t.name === type_name);
	// A value-struct conformer argument to a trait-typed payload is boxed into
	// an owned heap handle (a trait/class-typed argument is already a handle).
	if (is_trait) {
		const conformer = boxable_value_struct_arg(status, arg);
		if (conformer) {
			emit_box_value_struct_arg(status, arg, conformer, abs_offset);
			return;
		}
	}
	const is_multiworld_value =
		!is_class && !is_trait && !type.is_ref && !type.is_view && !type.is_array && size > 8;
	if (is_multiworld_value) {
		if (in_place && arg.node_type === "func_call") {
			// Construct the call's result straight into the payload slot: the
			// destination address is a known frame offset, spilled to a frame
			// slot so the sret preset window survives every nested `bl` (the
			// argument build re-presets x8 after each argument — the same
			// protocol build_in_place_push.ts constructs under).
			const slot = allocate_stack_space(status, 8);
			emit_asm(status, `add x9, x29, #${abs_offset}\n`);
			emit_asm(status, `str x9, [x29, #${slot}]\n`);
			emit_asm(status, `ldr x8, [x29, #${slot}]\n`);
			const old_preset = status.call_x8_preset;
			const old_var = status.struct_return_buffer_var;
			const old_slot = status.call_x8_slot_offset;
			status.call_x8_preset = true;
			status.call_x8_slot_offset = slot;
			build_node(arg, status);
			status.call_x8_preset = old_preset;
			status.struct_return_buffer_var = old_var;
			status.call_x8_slot_offset = old_slot;
			ensure_newline(status);
			copy_tuple_literal_payload(status, arg, type_name, abs_offset);
			return;
		}
		emit_address_of(arg, status);
		ensure_newline(status);
		emit_struct_copy("x0", "x29", abs_offset, size, status);
		copy_tuple_literal_payload(status, arg, type_name, abs_offset);
		return;
	}
	build_node(arg, status);
	ensure_newline(status);
	if (size === 1) {
		emit_asm(status, `strb w0, [x29, #${abs_offset}]\n`);
	} else if (size === 2) {
		emit_asm(status, `strh w0, [x29, #${abs_offset}]\n`);
	} else if (size === 4) {
		emit_asm(status, `str w0, [x29, #${abs_offset}]\n`);
	} else {
		emit_asm(status, `str x0, [x29, #${abs_offset}]\n`);
	}
}

function is_enum_with_data_type(type_name: string, status: BuildStatus): boolean {
	const e = status.enums.find((e) => e.name === type_name);
	return !!e && !!e.has_associated_data;
}

function resolve_field_type(
	access_field: AccessFieldNode,
	target_type_name: string | undefined,
	status: BuildStatus,
): Type | undefined {
	// The cached type on the access node can be a stale generic type-parameter
	// name (e.g. "T") on a monomorphised method body: node types inside the
	// body are NOT substituted during monomorphization (only param / return /
	// field-declaration types and raw #arch blocks are). Trust the cached type
	// only when it names a concrete type; otherwise consult the struct's field
	// declaration, which carries the substituted concrete type (e.g. Pt).
	const cached = access_field.type?.name;
	if (cached && is_concrete_type_name(cached, status)) return access_field.type;
	if (!target_type_name) return access_field.type;
	const target_struct = status.structs.find(
		(s) => s.name === target_type_name && !s.is_simple_type,
	);
	const field = target_struct?.fields.find((f) => f.name === access_field.name);
	return field?.type ?? access_field.type;
}

function is_concrete_type_name(name: string, status: BuildStatus): boolean {
	return (
		is_built_in_type(name) ||
		!!status.structs.find((s) => s.name === name) ||
		!!status.enums.find((e) => e.name === name) ||
		!!status.traits.find((t) => t.name === name)
	);
}

export function reset_access_temp_counter() {
	access_temp_counter = 0;
}

let func_field_temp_counter = 0;

/**
 * A call through a func-typed struct FIELD (`s.f(args)`): load the field's
 * stored code pointer, park it in a stack slot, then delegate to the ordinary
 * func-VALUE call lowering (which loads the pointer into x8, evaluates the
 * args into the AAPCS registers, and `blr`s). The func-value path already
 * handles the arg forms a signature can carry (fat string pairs, etc.), so a
 * field call behaves exactly like calling a func-typed local.
 */
function build_func_field_call(
	node: AccessNode,
	access_func: AccessFunctionCallNode,
	status: BuildStatus,
): void {
	const target_type = type_from_value_node(node.target);
	const struct = status.structs.find((s) => s.name === target_type.name);
	const field = struct?.fields.find((f) => f.name === access_func.name);
	if (!field || !field.func_params) {
		// The checker only marks real func fields; fall back to a plain read.
		build_node(node.target, status);
		return;
	}
	// Load the field through the ordinary field-access path (handles `.`/`->`
	// and ref receivers uniformly).
	const field_access = new AccessNode(
		node.start,
		node.target,
		new AccessFieldNode(node.start, access_func.name, field.type),
	);
	build_node(field_access, status);
	ensure_newline(status);
	// Park the code pointer where the func-value call path expects to load it.
	const temp = `_funcfield_${func_field_temp_counter++}`;
	const off = allocate_stack_space(status, 8);
	if (!status.stack_offsets) status.stack_offsets = new Map();
	status.stack_offsets.set(temp, off);
	emit_asm(status, `str x0, [x29, #${off}]\n`);
	// Delegate: a synthetic func-value call named for the parked slot.
	const call = new FunctionCallNode(node.start, temp);
	call.is_func_param = true;
	call.params = access_func.params;
	call.ref_param_indices = access_func.ref_param_indices;
	call.move_param_indices = access_func.move_param_indices;
	call.move_owned_param_indices = access_func.move_owned_param_indices;
	call.nullable_param_indices = access_func.nullable_param_indices;
	call.resolved_function = access_func.resolved_function;
	call.type = access_func.type;
	build_function_call(call, status);
}

export default function build_access_node(node: AccessNode, status: BuildStatus) {
	if (node.access.node_type !== "access_func") {
		build_access(node, status);
		return;
	}
	const access = node.access as AccessFunctionCallNode;
	with_ref_nullable_args(access.params, access.ref_nullable_args, status, () =>
		with_ref_string_args(access.params, access.ref_param_indices, true, status, () =>
			build_access(node, status),
		),
	);
}

function build_access(node: AccessNode, status: BuildStatus) {
	// Consume-once marker for the fixed-array pipeline: a stale value from an
	// earlier `.at()` must never leak into an unrelated field hop.
	status.at_addr_reg = undefined;
	switch (node.access.node_type) {
		case "access_field": {
			build_access_field(node, status);
			break;
		}
		case "access_func": {
			const access_func = node.access as AccessFunctionCallNode;
			// A handler registration (docs/HANDLERS.md): the checker hoisted
			// the closure into a hidden method and checked the site into a
			// dispatch arm — the registration itself emits no code.
			if (access_func.is_handler_registration) {
				return;
			}
			// Thread.start / Thread.detach / Coroutine.start are ordinary
			// methods on the library classes (ASYNC.md).
			// Escape hatch: `nursery.start(Thread(fn(args)))`. See ASYNC.md.
			if (access_func.is_nursery_spawn) {
				build_nursery_spawn(node, access_func, status);
				return;
			}
			// `view T` builtins (.at, .to_string) operate on the (ptr, len)
			// slice directly — emit inline and skip struct-method dispatch.
			if (build_view_op(node, access_func, status)) {
				return;
			}
			// Plain `string .at(i)` — same fat-pair layout, inline ldrb.
			if (build_string_at_inline(node, access_func, status)) {
				return;
			}
			// `Array<Array<T>>.with(row, n)`: n deep copies of the row.
			if (access_func.nested_with && access_func.type?.elem) {
				build_nested_with(access_func, access_func.type.elem, status);
				return;
			}
			// `xs + ys` / `xs * n` on a nested array: deep-copied rows.
			if (access_func.nested_op && access_func.type?.elem) {
				build_nested_op(node.target, access_func, access_func.type.elem, status);
				return;
			}
			// `s.f(args)` where `f` is a func-typed FIELD: an indirect call
			// through the stored code pointer (`ldr x8, …; blr x8`).
			if (access_func.is_func_field_call) {
				build_func_field_call(node, access_func, status);
				return;
			}
			// In-place push: construct the argument call's result
			// directly into the container's fresh slot (see
			// build_in_place_push.ts). The donor form (the declaration before
			// this statement already constructed into the slot) lowers to the
			// length bump alone. Both fall through to the ordinary hoisted
			// lowering when the stamps are absent or the shape changed under
			// us.
			if (access_func.in_place_donor_name !== undefined) {
				if (build_in_place_donor_bump(node, access_func.in_place_push_bump_field, status)) {
					return;
				}
			} else if (build_in_place_store(node, access_func, status)) {
				return;
			} else if (build_in_place_push(node, access_func, status)) {
				return;
			} else if (build_string_take_push(node, access_func, status)) {
				return;
			}
			build_access_method(node, access_func, status);
			break;
		}
	}
}

/**
 * The compile-time length of a fixed-size array stored INLINE in a struct
 * field (`struct Holder { var int[3] xs }` → `h.xs`), reached through a
 * pure field chain that doesn't cross a class pointer. Undefined for every
 * other receiver.
 */
function inline_array_field_length(
	target: BaseNode,
	target_type: Type,
	status: BuildStatus,
): number | undefined {
	if (
		!target_type.is_array ||
		target_type.is_array_heap ||
		target_type.elem ||
		target_type.is_view ||
		target_type.is_ref ||
		target.node_type !== "access" ||
		(target as AccessNode).access.node_type !== "access_field" ||
		!chain_is_pure_fields(target) ||
		access_chain_crosses_class(target as AccessNode, status) ||
		target_type.length?.node_type !== "value"
	) {
		return undefined;
	}
	// The DECLARED field must be fixed-size (the struct layout's rule: a
	// written length has a source position). An unsized `T[]` field holds a
	// pointer; its type may only carry a length stamped from a call.
	const access = target as AccessNode;
	const owner = type_from_value_node(access.target);
	const field = get_field(owner?.name || "", (access.access as AccessFieldNode).name, status);
	if (field?.type.length?.node_type !== "value" || (field.type.length.start ?? -1) < 0) {
		return undefined;
	}
	const length = Number((target_type.length as ValueNode).value);
	return Number.isInteger(length) && length > 0 ? length : undefined;
}

/**
 * Load an inline fixed-array field as an `Array_<T>` method receiver (x0 =
 * the first element). Stack and data-section arrays carry their length in
 * the word at [ptr-8], which the methods read; an inline field has no such
 * word. So the field's elements are copied into a frame temp laid out
 * like a stack array (length word, then data), and the temp is passed.
 * The methods that take this path read `self` without writing it (the only
 * writer, `set`, is lowered inline). `slice` and `first` never read the
 * length: they take the field itself, so a view still aliases the field.
 */
function emit_inline_array_field_receiver(
	target: AccessNode,
	target_type: Type,
	method_name: string,
	status: BuildStatus,
) {
	const base = get_base_target(target);
	const trait_hop = chain_has_trait_hop(target, status);
	if (trait_hop) {
		emit_address_of(target, status);
		ensure_newline(status);
	} else if (base.node_type === "value") {
		const name = (base as ValueNode).value;
		const paramReg = get_param_reg(name, status);
		if (paramReg) {
			if (paramReg !== "x0") emit_asm(status, `mov x0, ${paramReg}\n`);
		} else if (is_local_ref_var(name, status)) {
			emit_deref_var_address(status, "x0", name);
		} else {
			emit_var_address(status, "x0", name);
		}
	} else {
		build_node(base, status);
		ensure_newline(status);
	}
	const offset = trait_hop ? 0 : compute_field_offset(target, status);
	if (offset > 0) emit_asm(status, `add x0, x0, #${offset}\n`);
	if (method_name === "slice" || method_name === "first") return;

	const length = inline_array_field_length(target, target_type, status)!;
	const bytes = length * pointer_element_size(new Type(target_type.name), status);
	const slot = allocate_stack_space(status, 8 + bytes, 16);
	emit_asm(status, `mov x1, x0\n`);
	emit_asm(status, `add x0, x29, #${slot + 8}\n`);
	emit_asm(status, `mov x2, #${bytes}\n`);
	emit_asm(status, `bl _memcpy\n`);
	emit_asm(status, `mov x9, #${length}\n`);
	emit_asm(status, `str x9, [x29, #${slot}]\n`);
	emit_asm(status, `add x0, x29, #${slot + 8}\n`);
}

function compute_field_offset(node: AccessNode, status: BuildStatus): number {
	if (node.access.node_type === "access_field") {
		let target_type = type_from_value_node(node.target);
		if (!target_type?.name && node.target.node_type === "value") {
			const name = (node.target as ValueNode).value;
			if (name === "self" && status.current_struct) {
				target_type = new Type(status.current_struct.name);
			} else if (status.variable_types?.has(name)) {
				target_type = status.variable_types.get(name)!;
			} else {
				// Local variables: look up the declaration's type so that
				// nested field access on locals resolves the correct offset.
				const decl = status.scoped_declarations.findLast((d) => d.name === name);
				if (decl?.type?.name) {
					target_type = decl.type;
				}
			}
		}
		// Resolve access targets whose type_from_value_node returned empty.
		// This happens for nested struct field access like `self.keys.cap`
		// where the access_field's .type wasn't populated during checking —
		// resolve_access_type walks the chain via status.structs instead.
		if (!target_type?.name && node.target.node_type === "access") {
			const resolved = resolve_access_type(node.target as AccessNode, status);
			if (resolved) target_type = resolved;
		}
		const field_name = (node.access as AccessFieldNode).name;
		// A generic-with-args target (`Pair<string>`, e.g. a call's `out`
		// type) lays out as its MONO: the bare generic sizes `T` as one word.
		const layout_name = target_type ? mono_struct_name(target_type, status) : "";
		let offset = get_field_offset(layout_name, field_name, status);

		if (node.target.node_type === "access") {
			const inner_access = node.target as AccessNode;
			offset += compute_field_offset(inner_access, status);
		}

		return offset;
	}

	return 0;
}

/**
 * Whether a field chain reaches a field through a trait-typed hop: its
 * offset depends on the conformer, so a summed static offset is wrong.
 */
function chain_has_trait_hop(node: AccessNode, status: BuildStatus): boolean {
	if (node.access.node_type !== "access_field") return false;
	if (trait_of_target(type_from_value_node(node.target), status)) return true;
	return (
		node.target.node_type === "access" && chain_has_trait_hop(node.target as AccessNode, status)
	);
}

/** Whether an inline-lowered `.at`/`.set` receiver is an array field reached through a trait. */
function reaches_trait_field(
	target: BaseNode,
	nested: boolean,
	inline_field: boolean,
	status: BuildStatus,
): boolean {
	return (
		(nested || inline_field) &&
		target.node_type === "access" &&
		chain_has_trait_hop(target as AccessNode, status)
	);
}

/** `reg` = the first element of that array: the field itself, or past a heap buffer's length word. */
function emit_trait_array_data(
	target: BaseNode,
	reg: string,
	heap: boolean,
	status: BuildStatus,
): void {
	emit_address_of(target, status);
	ensure_newline(status);
	if (heap) {
		emit_asm(status, `ldr x0, [x0]\n`);
		emit_asm(status, `add ${reg}, x0, #8\n`);
	} else {
		emit_asm(status, `mov ${reg}, x0\n`);
	}
}

function get_base_target(node: AccessNode): ValueNode | AccessNode {
	if (node.target.node_type === "access") {
		return get_base_target(node.target as AccessNode);
	}
	return node.target as ValueNode;
}

/**
 * Resolve the concrete type of an access target (a local/param/`self` value or
 * a nested access), consulting the containing struct's field declarations when
 * a cached type is absent — an inferred `mv` class field
 * (`pub mv rules = RuleSet()`) carries no cached AccessFieldNode.type.
 */
function resolve_access_target_type(target: BaseNode, status: BuildStatus): Type | undefined {
	if (target.node_type === "value") {
		const name = (target as ValueNode).value;
		if (name === "self" && status.current_struct) return new Type(status.current_struct.name);
		if (status.variable_types?.has(name)) return status.variable_types.get(name);
		const decl = status.scoped_declarations.findLast((d) => d.name === name);
		if (decl?.type?.name) return decl.type;
		return type_from_value_node(target);
	}
	if (target.node_type === "access") {
		return (
			type_from_value_node(target) ?? resolve_access_type(target as AccessNode, status) ?? undefined
		);
	}
	return type_from_value_node(target);
}

/**
 * Whether reading the final field of `node` must dereference an intermediate
 * pointer. The summed-offset-from-root load (`compute_field_offset` + the
 * base address) is only valid while every hop is an INLINE value struct. A
 * class-typed field — or a class-typed root value — stores a POINTER, so the
 * chain has to be built recursively (each pointer hop loaded) before the
 * final field is read. Without this, `state.rules.blocks.length` (State/
 * BlockParserState is a class) summed 8+8+8 and loaded from `state + 24`.
 */
/**
 * True when every hop in the access chain is a FIELD access (no call
 * segments) — the shape whose field address is the root base plus the sum of
 * field offsets. A call segment (`arena.get(handle).children`,
 * `make().field`) makes the summed-offset computation invalid: the call
 * result is different storage than the root base, so the receiver address
 * must be built from the call (`build_node` of the object) plus the field
 * offset instead.
 */
function chain_is_pure_fields(node: BaseNode): boolean {
	if (node.node_type === "value") return true;
	if (node.node_type !== "access") return false;
	const acc = node as AccessNode;
	if (acc.access.node_type !== "access_field") return false;
	return chain_is_pure_fields(acc.target);
}

/**
 * STRUCT_PLAN_3 B2: whether the chain's BASE names a `Box<T>` binding. A Box
 * is a POINTER at runtime (the wrapper instance), so a field chain rooted at
 * one is not inline-storage arithmetic — the first hop must dereference the
 * wrapper (the class-crossing branch does exactly that: build the pointer,
 * take `__value`'s inline address), and only the hops AFTER `__value` are
 * plain offsets in the pointee.
 */
function chain_base_is_box(node: BaseNode, status: BuildStatus): boolean {
	let cursor: BaseNode = node;
	while (cursor.node_type === "access") {
		cursor = (cursor as AccessNode).target;
	}
	if (cursor.node_type !== "value") return false;
	const base_type = resolve_access_target_type(cursor, status);
	return is_box_type(base_type?.name, status.structs);
}

export function access_chain_crosses_class(node: AccessNode, status: BuildStatus): boolean {
	const base = get_base_target(node);
	const base_type = resolve_access_target_type(base, status);
	if (base_type?.name && status.structs.find((s) => s.name === base_type.name && s.is_class)) {
		return true;
	}
	let cursor: BaseNode = node;
	while (cursor.node_type === "access") {
		const acc = cursor as AccessNode;
		if (acc.access.node_type !== "access_field") return false;
		const ft = resolve_field_type(
			acc.access as AccessFieldNode,
			resolve_access_target_type(acc.target, status)?.name,
			status,
		);
		if (ft?.name && !ft.is_array && status.structs.find((s) => s.name === ft.name && s.is_class))
			return true;
		cursor = acc.target;
	}
	return false;
}

function get_param_reg(name: string, status: BuildStatus): string | undefined {
	return status.function_param_regs?.get(name);
}

// Callee-saved register pool used to cache loop-invariant Buffer.data
// pointers across loop iterations.
const BUFFER_DATA_CACHE_REGS = ["x23", "x24", "x25", "x26", "x27", "x28"];

// Compute a syntactic cache key for a Buffer access target so that repeated
// accesses to the same Buffer (local variable `b` or struct field `o.f`)
// reuse one cached data pointer. Returns null for targets we can't key
// (nested accesses, computed bases, …) — those are never cached/hoisted.
export function buffer_cache_key(target: BaseNode): string | null {
	if (target.node_type === "value") {
		return (target as ValueNode).value;
	}
	if (target.node_type === "access" && (target as AccessNode).access.node_type === "access_field") {
		const inner = target as AccessNode;
		const inner_field = inner.access as AccessFieldNode;
		if (inner.target.node_type === "value") {
			return `${(inner.target as ValueNode).value}.${inner_field.name}`;
		}
	}
	return null;
}

/**
 * Whether a heap array's data pointer (its first element) can be derived
 * from the name alone: a register parameter, a spilled array parameter, or
 * a heap-array variable. A `ref`-bound local or a stack array is not pinned.
 */
export function array_data_ptr_derivable(name: string, status: BuildStatus): boolean {
	if (is_local_ref_var(name, status)) return false;
	// A variadic parameter keeps its length in a hidden slot, not at -8.
	if (status.function_variadic_params?.has(name)) return false;
	return (
		!!get_param_reg(name, status) ||
		!!status.heap_array_vars?.has(name) ||
		!!status.function_array_params?.has(name)
	);
}

/**
 * Emit a heap array's data pointer into x9, as the inline `at`/`set` path
 * derives it (see emit_array_elems_addr). Only for names
 * array_data_ptr_derivable accepts.
 */
export function emit_array_data_ptr(name: string, status: BuildStatus): void {
	emit_array_elems_addr(name, status);
}

/**
 * Whether the address of a named one-level array's first element can be
 * emitted with emit_array_elems_addr: any array variable or parameter except
 * a variadic one (its length lives in a hidden slot).
 */
export function array_elems_addr_derivable(name: string, status: BuildStatus): boolean {
	return !status.function_variadic_params?.has(name);
}

/**
 * Emit the address of a named one-level array's first element into x9, as
 * the inline `at`/`set` path derives it: a register parameter already points
 * at it; a `ref`-bound local holds it; a heap-array variable holds the header
 * pointer (length at +0, elements from +8); a spilled array parameter holds
 * it in its slot; a stack array's elements sit in its own frame slot.
 */
export function emit_array_elems_addr(name: string, status: BuildStatus): void {
	const param_reg = get_param_reg(name, status);
	if (param_reg) {
		emit_asm(status, `mov x9, ${param_reg}\n`);
	} else if (is_local_ref_var(name, status)) {
		emit_deref_var_address(status, "x9", name);
	} else if (status.heap_array_vars?.has(name)) {
		emit_var_address(status, "x9", name);
		emit_asm(status, `ldr x9, [x9]\n`);
		emit_asm(status, `add x9, x9, #8\n`);
	} else if (status.function_array_params?.has(name)) {
		emit_var_address(status, "x9", name);
		emit_asm(status, `ldr x9, [x9]\n`);
	} else {
		emit_var_address(status, "x9", name);
	}
}

/** The register a loop pinned a heap array's data pointer in, if any. */
function pinned_array_data(target: BaseNode, status: BuildStatus): string | undefined {
	if (target.node_type !== "value") return undefined;
	return status.buffer_data_cache?.get(array_pin_key((target as ValueNode).value));
}

// Emit the address of a Buffer VALUE (the Buffer struct itself, not its
// .data pointer) into x9. Handles local variables, params, `self`, and
// `obj.field` targets. This is the former `emit_buf_addr_to_x9` closure,
// lifted to module scope so the loop-invariant hoist (loop_buffer_licm) can
// call it from the loop preheader — and so the NEON vectorizer's preheader
// can pin data pointers the same way.
export function emit_buffer_struct_addr(target: BaseNode, status: BuildStatus) {
	if (target.node_type === "value") {
		const name = (target as ValueNode).value;
		const paramReg = get_param_reg(name, status);
		if (paramReg) {
			emit_asm(status, `mov x9, ${paramReg}\n`);
		} else if (is_local_ref_var(name, status)) {
			emit_deref_var_address(status, "x9", name);
		} else {
			emit_var_address(status, "x9", name);
		}
	} else if (target.node_type === "access" && chain_has_trait_hop(target as AccessNode, status)) {
		emit_trait_array_data(target, "x9", false, status);
	} else if (
		target.node_type === "access" &&
		(target as AccessNode).access.node_type === "access_field"
	) {
		const inner = target as AccessNode;
		const inner_field = inner.access as AccessFieldNode;
		// Resolve the base type, handling `self` and locals — type_from_value_node
		// returns undefined for `self` (not a declared variable), which would make
		// get_field_offset look up an empty struct name and fall back to the
		// default VT_SIZE (8) for every field.
		let inner_base_type: Type | undefined = type_from_value_node(inner.target);
		if (!inner_base_type?.name && inner.target.node_type === "value") {
			const bname = (inner.target as ValueNode).value;
			if (bname === "self" && status.current_struct) {
				inner_base_type = new Type(status.current_struct.name);
			} else if (status.variable_types?.has(bname)) {
				inner_base_type = status.variable_types.get(bname);
			} else {
				const decl = status.scoped_declarations.findLast((d) => d.name === bname);
				if (decl?.type?.name) inner_base_type = decl.type;
			}
		}
		const foff = get_field_offset(inner_base_type?.name || "", inner_field.name, status);
		if (inner.target.node_type === "value") {
			const bname = (inner.target as ValueNode).value;
			const bpReg = get_param_reg(bname, status);
			if (bpReg) {
				emit_asm(status, `mov x9, ${bpReg}\n`);
			} else if (is_local_ref_var(bname, status)) {
				emit_deref_var_address(status, "x9", bname);
			} else {
				emit_var_address(status, "x9", bname);
			}
		} else {
			build_node(inner.target, status);
			ensure_newline(status);
			emit_asm(status, `mov x9, x0\n`);
		}
		if (foff > 0) {
			emit_asm(status, `add x9, x9, #${foff}\n`);
		}
	} else {
		build_node(target, status);
		ensure_newline(status);
		emit_asm(status, `mov x9, x0\n`);
	}
}

// Allocate a callee-saved register to cache a Buffer data pointer, for the
// inlined Buffer load/store fast path's within-body dedup. Draws from the
// x23-x28 pool, excluding registers bound to a promoted variable
// (register_allocations), already holding a cached pointer
// (buffer_data_cache), OR claimed earlier in the function
// (callee_saved_regs_used).
//
// That last exclusion is the subtle one: the cache Map is logical state that
// gets snapshotted/restored across if/switch/match/loop bodies, but the
// registers it references are physical state shared across the whole
// function. A register claimed in an OUTER scope (and still referenced by
// the outer's cache Map) MUST NOT be reassigned in a sub-scope — otherwise
// on restore, the outer Map points at a register whose contents were
// overwritten by the sub-scope. Once a register has been claimed anywhere
// in the function it stays claimed for the function's duration, which is
// what `callee_saved_regs_used` already tracks (it's the same set used to
// decide which regs to save in the prologue). Loop variable promotion
// (build_for_loop_node / build_while_loop_node) uses the same set the same
// way, so this also prevents buffer-cache allocation from clobbering a
// loop's promoted variables.
export function alloc_buffer_cache_reg(status: BuildStatus): string | null {
	const used = new Set(status.register_allocations?.values() ?? []);
	const cached_regs = new Set(status.buffer_data_cache?.values() ?? []);
	const claimed = new Set(status.callee_saved_regs_used ?? []);
	const pinned = new Set(status.array_ptr_cache?.values() ?? []);
	const reusable = status.callee_saved_reusable;
	for (const r of BUFFER_DATA_CACHE_REGS) {
		if (used.has(r) || cached_regs.has(r) || pinned.has(r)) continue;
		if (claimed.has(r) && !reusable?.has(r)) continue;
		if (status.buffer_data_cache) {
			for (const [k, v] of status.buffer_data_cache) {
				if (v === r) status.buffer_data_cache.delete(k);
			}
		}
		return r;
	}
	return null;
}

// Return the register holding a Buffer's data pointer for `target`, emitting
// a load (and caching it) on a miss. Used by the inlined Buffer load/store
// fast path. On a cache hit, emits nothing and returns the cached register.
function get_buffer_data_ptr(target: BaseNode, status: BuildStatus): string {
	const key = buffer_cache_key(target);
	if (key && status.buffer_data_cache?.has(key)) {
		return status.buffer_data_cache.get(key)!;
	}
	emit_buffer_struct_addr(target, status);
	emit_asm(status, `ldr x9, [x9, #8]\n`);
	if (key && status.function_return_label) {
		const cache_reg = alloc_buffer_cache_reg(status);
		if (cache_reg) {
			emit_asm(status, `mov ${cache_reg}, x9\n`);
			if (!status.buffer_data_cache) status.buffer_data_cache = new Map();
			status.buffer_data_cache.set(key, cache_reg);
			if (!status.callee_saved_regs_used) status.callee_saved_regs_used = new Set();
			status.callee_saved_regs_used.add(cache_reg);
			status.callee_saved_reusable?.delete(cache_reg);
			return cache_reg;
		}
	}
	return "x9";
}

/**
 * Base-folded addressing (ASM_PLAN_6 tranche 3): when the index argument is
 * `base + var` (both plain names, after param forwarding / VN splicing) and
 * the region bracket preloaded a fold register for this (receiver, base)
 * pair, return the fold register plus the var's live register. Every gate
 * is re-checked here against the LIVE maps — a plan-recorded fold whose
 * base storage turned out untrustworthy (a forward-elided `_vn` declare
 * writes no slot, a `_param_` temp, an index-constant unroll copy, a
 * slot-resident induction) simply never matches, and the access falls back
 * to the ordinary staged path.
 */
function lookup_buffer_fold(
	target: BaseNode,
	index_param: BaseNode,
	status: BuildStatus,
): { reg: string; var_reg: string } | null {
	const folds = status.buffer_fold_cache;
	if (!folds || folds.size === 0) return null;
	const key = buffer_cache_key(target);
	if (!key) return null;
	const effective = forwarded_param_tree(index_param, status) ?? index_param;
	if (effective.node_type !== "op") return null;
	const op = effective as OperationNode;
	if (op.op !== "+" || !op.left_value || !op.right_value) return null;
	const leaf_name = (n: BaseNode | undefined): string | null => {
		if (!n || n.node_type !== "value") return null;
		const v = (n as ValueNode).value;
		if (typeof v !== "string") return null;
		// Identifier names and non-negative integer literals (constant
		// base folds) both participate; the key space cannot collide.
		return /^[A-Za-z_][A-Za-z0-9_]*$/.test(v) || /^\d+$/.test(v) ? v : null;
	};
	const ln = leaf_name(op.left_value);
	const rn = leaf_name(op.right_value);
	if (!ln || !rn || ln === rn) return null;
	for (const [base, ind] of [
		[ln, rn],
		[rn, ln],
	]) {
		const reg = folds.get(`${key}|${base}`);
		if (!reg) continue;
		if (status.induction_const?.has(ind)) return null;
		if (status.function_param_regs?.has(ind)) return null;
		const var_reg = status.register_allocations?.get(ind);
		if (!var_reg || !var_reg.startsWith("x")) return null;
		// The base needs real storage written before the bracket opened —
		// unless it is a literal (constant offset, no storage at all).
		if (/^\d+$/.test(base)) return { reg, var_reg };
		if (base.startsWith("_param_")) return null;
		if (base.startsWith("_vn_")) {
			const def = status.nir_emit_ctx?.vn_temp_defs?.get(base);
			if (!def || status.nir_emit_ctx?.forward_defs?.has(def)) return null;
		} else if (
			!status.register_allocations?.has(base) &&
			!status.stack_offsets?.has(base) &&
			!status.function_param_regs?.has(base)
		) {
			return null;
		}
		return { reg, var_reg };
	}
	return null;
}

// ---------------------------------------------------------------------------
// Fixed-array element-address pipeline (ASM_PLAN_3 tranche A).
//
// `arr.at(i)` on a FIXED-SIZE array of structs leaves the element ADDRESS in
// x0 — but today every access re-derives that address (base slot load +
// stride constant + index shift + add). For a repeated (array, index) pair
// within one region the address is invariant, so it is computed once into a
// pinned callee-saved register and every further access is a single
// `ldr [p, #off]`. Soundness: a fixed array IS storage — a local slot or a
// ref-param pointer to caller storage — so the element base `base + i*stride`
// cannot change while neither the array nor the index is reassigned. The
// cache is invalidated on assignments to either name, on any non-inlined
// call (a ref arg may write the index), and at loop/branch/function/inline
// boundaries (the same bracketing as buffer_data_cache). Dynamic (heap)
// arrays are excluded wholesale: their base pointer moves on realloc.
// ---------------------------------------------------------------------------

/**
 * Cache key for a fixed-array `.at(index)` access: `"<array>@<index>"` where
 * <array> is the buffer-style key (name or "obj.field") and <index> is a
 * plain identifier. Returns null for every shape the pipeline must not
 * cache: non-identifier indexes (literals, expressions), dynamic arrays,
 * non-struct or class elements, non-inlineable targets.
 */
export function fixed_array_cache_key(
	node: AccessNode,
	access_func: AccessFunctionCallNode,
	status: BuildStatus,
): string | null {
	if (!array_licm_enabled()) return null;
	if (access_func.name !== "at" || access_func.params.length !== 1) return null;
	const idx = access_func.params[0];
	if (idx.node_type !== "value") return null;
	const idx_name = (idx as ValueNode).value;
	if (typeof idx_name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(idx_name)) return null;

	const target_type = type_from_value_node(node.target);
	if (!target_type?.is_array) return null;
	// Fixed-size only: a real source position on the length. Dynamic arrays
	// (length.start = -1) live on the heap and mv on realloc/grow.
	if (!target_type.length || (target_type.length.start ?? -1) < 0) return null;
	// The element must be a non-class struct — the cached register holds the
	// element ADDRESS (the .at() contract for struct elements).
	const elem_struct = status.structs.find((s) => s.name === target_type.name && !s.is_simple_type);
	if (!elem_struct || elem_struct.is_class) return null;

	const is_struct_field_target =
		node.target.node_type === "access" &&
		(node.target as AccessNode).access.node_type === "access_field";
	if (node.target.node_type === "value") {
		const name = (node.target as ValueNode).value;
		// Heap dynamic arrays are excluded above via the length check; this
		// also guards any value target whose storage rides the heap path.
		if (status.heap_array_vars?.has(name)) return null;
	} else if (!is_struct_field_target) {
		return null;
	}
	const arr_key = buffer_cache_key(node.target);
	if (!arr_key) return null;
	return `${arr_key}@${idx_name}`;
}

/** First free register for the fixed-array cache, or null. Same pool and
 * exclusions as alloc_buffer_cache_reg (promotions, both caches, anything
 * claimed earlier in the function). Pure — claims happen at the call site. */
function alloc_array_cache_reg(status: BuildStatus): string | null {
	const used = new Set(status.register_allocations?.values() ?? []);
	const cached = new Set(status.buffer_data_cache?.values() ?? []);
	const mine = new Set(status.array_ptr_cache?.values() ?? []);
	const claimed = new Set(status.callee_saved_regs_used ?? []);
	const reusable = status.callee_saved_reusable;
	for (const r of BUFFER_DATA_CACHE_REGS) {
		if (used.has(r) || cached.has(r) || mine.has(r)) continue;
		if (claimed.has(r) && !reusable?.has(r)) continue;
		return r;
	}
	return null;
}

/**
 * Store-side resolution for `arr.at(i).field = rhs`: returns the pinned
 * register holding the element address (consulting or filling the cache),
 * or undefined to keep the historical get_base_address + push flow. The
 * register is callee-saved and claimed for the function, so it survives the
 * RHS build — the same contract as deferred_field_base_reg.
 */
export function resolve_at_element_addr(target: BaseNode, status: BuildStatus): string | undefined {
	if (!array_licm_enabled()) return undefined;
	if (target.node_type !== "access") return undefined;
	const acc = target as AccessNode;
	if (acc.access.node_type !== "access_func") return undefined;
	const af = acc.access as AccessFunctionCallNode;
	const key = fixed_array_cache_key(acc, af, status);
	if (!key) return undefined;
	const cached = status.array_ptr_cache?.get(key);
	if (cached) return cached;
	if (alloc_array_cache_reg(status) === null) return undefined;
	status.at_addr_reg = undefined;
	build_node(acc, status);
	const reg = status.at_addr_reg;
	status.at_addr_reg = undefined;
	return reg ?? undefined;
}

/** The width of a field's one-word load. An `Array<T>` field is named by its
 *  element but holds a pointer, whatever the element's width. */
function field_load_size(type: Type | undefined, name: string): number {
	return type?.is_array ? 8 : aarch64_size(name);
}
function build_access_field(node: AccessNode, status: BuildStatus) {
	// `unsafe` member load through a pointer-indexed element (`p[i].field`):
	// compute the element address (x9), add the member offset, and load with
	// the member's width (a string member loads the (ptr, len) pair).
	if (node.target.node_type === "index") {
		const index = node.target as IndexNode;
		const access_field_early = node.access as AccessFieldNode;
		const elem = index.type ?? new Type(type_from_value_node(index.target).name);
		build_node(index.target, status);
		ensure_newline(status);
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		build_node(index.index, status);
		ensure_newline(status);
		emit_asm(status, `mov x1, x0\n`);
		emit_asm(status, `ldr x0, [sp], #16\n`);
		emit_index_address(pointer_element_size(elem, status), status);
		let offset: number;
		if (elem.name === "string") {
			offset = access_field_early.name === "len" ? 8 : 0;
		} else {
			offset = get_field_offset(elem.name, access_field_early.name, status);
		}
		if (offset > 0) emit_asm(status, `add x9, x9, #${offset}\n`);
		const field_type = access_field_early.type;
		if (field_type?.name === "string") {
			emit_asm(status, `ldp x0, x1, [x9]\n`);
			return;
		}
		const fsize = aarch64_size(field_type?.name || elem.name);
		const signed = is_signed_int_type(field_type?.name || elem.name);
		if (fsize === 1) emit_asm(status, signed ? `ldrsb x0, [x9]\n` : `ldrb w0, [x9]\n`);
		else if (fsize === 2) emit_asm(status, signed ? `ldrsh x0, [x9]\n` : `ldrh w0, [x9]\n`);
		else if (fsize === 4) emit_asm(status, signed ? `ldrsw x0, [x9]\n` : `ldr w0, [x9]\n`);
		else emit_asm(status, `ldr x0, [x9]\n`);
		return;
	}
	let target_type = type_from_value_node(node.target);
	if (!target_type?.name && node.target.node_type === "value") {
		const name = (node.target as ValueNode).value;
		if (name === "self" && status.current_struct) {
			target_type = new Type(status.current_struct.name);
		} else if (status.variable_types?.has(name)) {
			target_type = status.variable_types.get(name)!;
		} else {
			// Local variables: look up the declaration's type.
			// Without this, nested field access on locals (e.g. `old_keys.cap`)
			// falls back to VT_SIZE for the offset, reading the wrong field.
			const decl = status.scoped_declarations.findLast((d) => d.name === name);
			if (decl?.type?.name) {
				target_type = decl.type;
			}
		}
	}
	const target_name =
		node.target.node_type === "value" ? (node.target as ValueNode).value : target_type?.name;
	const access_field = node.access as AccessFieldNode;

	// Inside a compiled `Array<T>` method body, `self` follows the aarch64
	// array receiver convention every call site already passes (see the
	// receiver loading in build_access_method): the FIRST ELEMENT pointer,
	// with the length prefix at [self - 8] — not the VT-prefixed struct
	// layout the generic field path below assumes ([self + 8]). The raw
	// `#arch` Array bodies read the same [-8] prefix (at_end/add/mul), so a
	// Nomen-level body must agree with them. Only `self` can carry the mono
	// struct type here — every other array-typed value stays element-typed
	// (`T[]`/`Array<T>`) and dispatches through the is_array paths above.
	if (
		access_field.name === "length" &&
		node.target.node_type === "value" &&
		(node.target as ValueNode).value === "self" &&
		is_array_mono_struct(status.current_struct, status)
	) {
		const self_reg = get_param_reg("self", status);
		if (self_reg) {
			if (self_reg !== "x0") {
				emit_asm(status, `mov x0, ${self_reg}\n`);
			}
			emit_asm(status, `ldr x0, [x0, #-8]\n`);
			return;
		}
	}

	// A func-typed access is a STATIC METHOD REFERENCE (`Console.write` used
	// as a value → the function label) unless the struct actually stores a
	// func-typed FIELD of that name, in which case it is a stored code
	// pointer that falls through to the ordinary 8-byte field load below.
	const func_field_owner = status.structs.find((s) => s.name === target_type?.name);
	const is_stored_func_field = !!func_field_owner?.fields.find(
		(f) => f.name === access_field.name && f.func_params,
	);
	if (access_field.type?.name === "func" && !is_stored_func_field) {
		// A static method reference as a VALUE materializes its closure
		// descriptor (CLOSURE.md) under the Struct_method label
		// convention.
		const method = func_field_owner?.functions.find((f) => f.name === access_field.name);
		if (method) {
			const conventional = `${target_type.name}_${access_field.name}`;
			if (!method.label_name) method.label_name = conventional;
			const desc = materialize_func_value_a64(method, status);
			emit_descriptor_address(status, "x0", desc);
			return;
		}
		emit_asm(status, `adr x0, ${target_type.name}_${access_field.name}\n`);
		return;
	}

	const enum_node = find_target_enum(target_type?.name, target_name, status);
	if (enum_node) {
		const enum_case = enum_node.cases.find((c) => c.name === access_field.name);
		if (enum_case) {
			// Tag VALUE = declaration index (case monos carry the base tag).
			const case_index = enum_case.tag_index ?? enum_node.cases.indexOf(enum_case);
			if (enum_node.has_associated_data && enum_case.params.length === 0) {
				const enum_size = get_enum_size(target_name || target_type?.name || "", status);
				const temp_name = `_enum_${access_temp_counter++}`;
				const temp_offset = allocate_stack_space(status, enum_size);
				status.stack_offsets!.set(temp_name, temp_offset);
				emit_asm(status, `add x0, x29, #${temp_offset}\n`);
				emit_asm(status, `mov x1, #${case_index}\n`);
				emit_asm(status, `str x1, [x0]\n`);
				for (let off = 8; off < enum_size; off += 8) {
					emit_asm(status, `str xzr, [x0, #${off}]\n`);
				}
			} else {
				emit_asm(status, `mov x0, #${case_index}\n`);
			}
			return;
		}
	}

	// Check for enum payload field access (e.g., insect.count)
	const enum_candidate = find_target_enum(target_type?.name, target_name, status);
	const enum_with_data = enum_candidate?.has_associated_data ? enum_candidate : undefined;
	if (enum_with_data) {
		for (const c of enum_with_data.cases) {
			const param = c.params.find((p) => p.name === access_field.name);
			if (param) {
				const payload_offset = get_enum_payload_offset(
					enum_with_data.name,
					c.name,
					access_field.name,
					status,
				);
				if (node.target.node_type === "value") {
					const name = (node.target as ValueNode).value;
					const paramReg = get_param_reg(name, status);
					if (paramReg) {
						if (paramReg !== "x0") {
							emit_asm(status, `mov x0, ${paramReg}\n`);
						}
					} else if (is_local_ref_var(name, status)) {
						emit_deref_var_address(status, "x0", name);
					} else if (status.heap_array_vars?.has(name)) {
						emit_var_load(status, "x0", name, 8);
						emit_asm(status, `add x0, x0, #8\n`);
					} else {
						emit_var_address(status, "x0", name);
					}
				} else {
					build_node(node.target, status);
					ensure_newline(status);
				}
				// A multi-word value payload (a value struct, or a nested
				// enum-with-data blob) yields its ADDRESS — a single word load
				// would return a partial value. Consumers struct-copy from it.
				const is_class_payload =
					!!param.type.name &&
					!!status.structs.find((s) => s.name === param.type.name && s.is_class);
				const payload_size = get_type_size(param.type, status);
				if (
					payload_size > 8 &&
					param.type.name !== "string" &&
					!is_class_payload &&
					!param.type.is_view
				) {
					if (payload_offset) emit_asm(status, `add x0, x0, #${payload_offset}\n`);
					return;
				}
				const field_type = access_field.type?.name || "int";
				const field_size = aarch64_size(field_type);
				const signed = is_signed_type(field_type);
				if (field_size === 1) {
					emit_asm(
						status,
						signed ? `ldrsb x0, [x0, #${payload_offset}]\n` : `ldrb w0, [x0, #${payload_offset}]\n`,
					);
				} else if (field_size === 4) {
					emit_asm(
						status,
						signed ? `ldrsw x0, [x0, #${payload_offset}]\n` : `ldr w0, [x0, #${payload_offset}]\n`,
					);
				} else {
					emit_asm(status, `ldr x0, [x0, #${payload_offset}]\n`);
				}
				return;
			}
		}
	}

	const bitset_node = status.bitsets.find((b) => b.name === target_type.name);
	if (bitset_node) {
		const case_index = bitset_node.cases.indexOf(access_field.name);
		if (case_index >= 0) {
			// Emit the evaluated single-bit constant, not the `#(1 << N)`
			// expression text — the asm validator (and GAS) only accept
			// plain immediates here.
			emit_asm(status, `mov x0, #${2 ** case_index}\n`);
			return;
		}
	}

	if (target_type.is_array && access_field.name === "length") {
		// Variadic param .length → load from stack offset of hidden _name_len
		if (
			node.target.node_type === "value" &&
			status.function_variadic_params?.has((node.target as ValueNode).value)
		) {
			const name = (node.target as ValueNode).value;
			const offset = status.stack_offsets?.get(`_${name}_len`);
			if (offset !== undefined) {
				emit_asm(status, `ldr x0, [x29, #${offset}]\n`);
			} else {
				emit_asm(status, `mov x0, #0\n`);
			}
			return;
		}
		// A NESTED array's `.length` is the outer buffer's header word: the
		// variable/param/register holds the buffer POINTER — load it, then
		// the length at [ptr + 0]. Runs before the registries so nested
		// params (dispatch-only registrations) lower correctly too.
		if (target_type.elem && node.target.node_type === "value") {
			const name = (node.target as ValueNode).value;
			const paramReg = get_param_reg(name, status);
			if (paramReg) {
				if (paramReg !== "x0") emit_asm(status, `mov x0, ${paramReg}\n`);
			} else if (is_local_ref_var(name, status)) {
				emit_deref_var_address(status, "x0", name);
				emit_asm(status, `ldr x0, [x0]\n`);
			} else {
				emit_var_load(status, "x0", name, 8);
			}
			ensure_newline(status);
			emit_asm(status, `ldr x0, [x0]\n`);
			return;
		}
		// A table on the frame never changes its length.
		if (is_frame_table(node.target, target_type, status)) {
			const length = fixed_length(target_type.length);
			if (length !== undefined) {
				emit_asm(status, `mov x0, #${length}\n`);
				return;
			}
		}
		// A loop-pinned length, or a loop-pinned data pointer with the
		// length word just before it.
		if (!target_type.elem && node.target.node_type === "value") {
			const name = (node.target as ValueNode).value;
			const length_reg = status.buffer_data_cache?.get(array_length_key(name));
			if (length_reg) {
				emit_asm(status, `mov x0, ${length_reg}\n`);
				return;
			}
			const data_reg = pinned_array_data(node.target, status);
			if (data_reg) {
				emit_asm(status, `ldr x0, [${data_reg}, #-8]\n`);
				return;
			}
		}
		// For heap arrays: load pointer, then load length from [pointer]
		if (
			node.target.node_type === "value" &&
			status.heap_array_vars?.has((node.target as ValueNode).value)
		) {
			const name = (node.target as ValueNode).value;
			emit_var_load(status, "x0", name, 8);
			ensure_newline(status);
			emit_asm(status, `ldr x0, [x0]\n`);
			return;
		}
		// A NESTED-array row (`g.at(i).length`, `g.first().length`): the call
		// yields the inner heap-array pointer; its length word is at [ptr + 0].
		if (
			node.target.node_type === "access" &&
			(node.target as AccessNode).access.node_type === "access_func" &&
			(((node.target as AccessNode).access as AccessFunctionCallNode).inline_nested_access ===
				true ||
				((node.target as AccessNode).access as AccessFunctionCallNode).returns_row === true ||
				((node.target as AccessNode).access as AccessFunctionCallNode).view_row_read === true)
		) {
			build_node(node.target, status);
			ensure_newline(status);
			emit_asm(status, `ldr x0, [x0]\n`);
			return;
		}
		// For stack arrays: load length from the 8-byte prefix at [base - 8]
		if (node.target.node_type === "value") {
			const name = (node.target as ValueNode).value;
			const offset = status.stack_offsets?.get(name);
			if (offset !== undefined) {
				// Array parameters store a pointer — dereference to get length from [ptr - 8]
				if (status.function_array_params?.has(name)) {
					emit_asm(status, `ldr x0, [x29, #${offset}]\n`);
					emit_asm(status, `ldr x0, [x0, #-8]\n`);
				} else {
					emit_asm(status, `ldr x0, [x29, #${offset - 8}]\n`);
				}
				return;
			}
			// Global array: length prefix is at label - 8
			emit_asm(status, `adr x0, ${name}\n`);
			emit_asm(status, `ldr x0, [x0, #-8]\n`);
			return;
		}
		// A trait-declared field's offset depends on the conformer: read the
		// field through its vtable, as any other use does. (The trait's own
		// declaration says how it is stored.)
		if (
			node.target.node_type === "access" &&
			!target_type.length &&
			target_type.storage_kind !== "stack_array" &&
			chain_has_trait_hop(node.target as AccessNode, status)
		) {
			build_node(node.target, status);
			ensure_newline(status);
			emit_asm(status, `ldr x0, [x0]\n`);
			return;
		}
		// Heap `Array<T>` FIELD (`obj.items.length`): the field holds a pointer
		// to the heap buffer with the length at [0]. Load the field value, then
		// its length word.
		if (node.target.node_type === "access" && target_type.storage_kind === "heap_array") {
			const access_target = node.target as AccessNode;
			if (access_target.access.node_type === "access_field") {
				const offset = compute_field_offset(access_target, status);
				const base = get_base_target(access_target);
				if (base.node_type === "value") {
					const name = (base as ValueNode).value;
					const paramReg = get_param_reg(name, status);
					if (paramReg) {
						if (paramReg !== "x0") emit_asm(status, `mov x0, ${paramReg}\n`);
					} else if (is_local_ref_var(name, status)) {
						emit_deref_var_address(status, "x0", name);
					} else {
						emit_var_address(status, "x0", name);
					}
				} else {
					build_node(base, status);
					ensure_newline(status);
				}
				if (offset > 0) {
					emit_asm(status, `add x0, x0, #${offset}\n`);
				}
				emit_asm(status, `ldr x0, [x0]\n`);
				emit_asm(status, `ldr x0, [x0]\n`);
				return;
			}
		}
		// A fixed-size array FIELD (`obj.h.length`, inline storage with no
		// length prefix): the length is the declared compile-time size.
		const fixed_len = parseInt(
			(target_type.length as unknown as { value?: string } | undefined)?.value ?? "",
			10,
		);
		if (target_type.storage_kind === "stack_array" && fixed_len >= 0) {
			emit_asm(status, `mov x0, #${fixed_len}\n`);
			return;
		}
		// Any other heap-array expression (`(xs ?? fb).length`): it yields
		// the buffer pointer; the length word is at [ptr + 0].
		if (target_type.storage_kind === "heap_array") {
			build_node(node.target, status);
			ensure_newline(status);
			emit_asm(status, `ldr x0, [x0]\n`);
			return;
		}
		emit_asm(status, `mov x0, #0\n`);
		return;
	}

	// view T.length → the slice's stored length (second word of the local).
	// Must precede the string.length case: a view string also has name "string".
	// A NAMED view local/param keeps its pair in its own two stack slots; a
	// FIELD read (`self.text.length`) builds the pair into x0/x1 through the
	// normal field-read path and takes the len half from x1.
	if (target_type.is_view && access_field.name === "length") {
		if (node.target.node_type === "value") {
			const name = (node.target as ValueNode).value;
			const offset = status.stack_offsets?.get(name);
			if (offset !== undefined) {
				emit_asm(status, `ldr x0, [x29, #${offset + 8}]\n`);
			} else {
				emit_asm(status, `mov x0, #0\n`);
			}
			return;
		}
		build_node(node.target, status);
		ensure_newline(status);
		emit_asm(status, `mov x0, x1\n`);
		return;
	}

	// String.length → strlen(self)
	if (!target_type.is_view && target_type.name === "string" && access_field.name === "length") {
		emit_string_length(node.target, status);
		return;
	}

	let offset = compute_field_offset(node, status);
	const base = get_base_target(node);

	const target_access_field =
		node.target.node_type === "access" &&
		(node.target as AccessNode).access.node_type === "access_field"
			? ((node.target as AccessNode).access as AccessFieldNode)
			: undefined;
	// Resolve the intermediate field's type through the containing struct's
	// field declarations, not just the cached AccessFieldNode.type — an
	// inferred `mv` class field (`pub mv rules = RuleSet()`) has no cached
	// type, so the cached-only check missed the pointer hop entirely.
	const target_class_field_type = target_access_field
		? resolve_field_type(
				target_access_field,
				resolve_access_target_type((node.target as AccessNode).target, status)?.name,
				status,
			)
		: undefined;
	const target_is_class_access =
		!!target_class_field_type?.name &&
		!target_class_field_type.is_array &&
		!!status.structs.find((s) => s.name === target_class_field_type.name && s.is_class);

	// When target is a method call (e.g., points.at(0).x), build the method call
	// which leaves the result in x0, then apply the field offset from x0
	const target_is_method_access =
		node.target.node_type === "access" &&
		(node.target as AccessNode).access.node_type === "access_func";

	if (target_is_method_access) {
		build_node(node.target, status);
		ensure_newline(status);
		const final_offset = offset;
		const field_type = access_field.type?.name || "";
		// A STRUCT-typed field is embedded inline in the call result: its
		// "value" is its ADDRESS (object + offset). Taking a scalar load here
		// would read the struct's first word and treat it as a pointer — the
		// arena `.children.length` read. Same rule as the class-crossing
		// branch below.
		// Resolve the MONO for a generic call-result target (`Box<Node>` →
		// `Box_Node`): the bare generic's field list is unsubstituted, so a
		// `__value` hop would resolve to the type parameter `T` and fall down
		// the scalar path — reading the pointee's `_vt` as a pointer (a crash
		// for a box returned from a call, e.g. `list.at(i).v`). Mirrors the
		// class-crossing branch's mono resolution below.
		const method_target_name = target_type?.type_args?.length
			? mono_type_name(target_type)
			: target_type?.name || "";
		const method_field_decl_type = status.structs
			.find((s) => s.name === method_target_name && !s.is_simple_type)
			?.fields.find((f) => f.name === access_field.name)?.type;
		const method_field_type = method_field_decl_type ?? access_field.type;
		const method_field_name = method_field_type?.type_args?.length
			? mono_type_name(method_field_type)
			: method_field_type?.name || "";
		if (
			method_field_name &&
			!method_field_type?.is_ref &&
			method_field_type?.storage_kind !== "heap_array" &&
			!is_nullable_word(method_field_type, method_field_name, status) &&
			is_struct_type(method_field_name, status)
		) {
			if (final_offset > 0) {
				emit_asm(status, `add x0, x0, #${final_offset}\n`);
			}
			return;
		}
		// Fixed-array pipeline (ASM_PLAN_3 tranche A): when the `.at()` just
		// built resolved through the pointer cache, load the field straight
		// from the pinned register instead of the x0 round trip.
		const at_reg = status.at_addr_reg;
		status.at_addr_reg = undefined;
		const load_base = at_reg ?? "x0";
		if (field_type === "string" || access_field.type?.is_view) {
			emit_string_pair_load_at(status, load_base, final_offset);
			return;
		}
		const size = field_load_size(method_field_type, field_type);
		const signed = is_signed_type(field_type);
		if (at_reg !== undefined && size === 8 && is_float_type(field_type)) {
			// Float field straight into d0 — mirrors the Buffer load_float
			// fast path's d0 protocol: consume the caller's request flag;
			// without one, x0 must still receive the value (call args read
			// float bits from x0).
			const caller_wants_d0 = status.float_result_in_d0 ?? false;
			status.float_result_in_d0 = false;
			emit_asm(status, `ldr d0, [${load_base}, #${final_offset}]\n`);
			if (!caller_wants_d0) {
				emit_asm(status, `fmov x0, d0\n`);
			}
			return;
		}
		if (size === 1) {
			emit_asm(
				status,
				signed
					? `ldrsb x0, [${load_base}, #${final_offset}]\n`
					: `ldrb w0, [${load_base}, #${final_offset}]\n`,
			);
		} else if (size === 4) {
			emit_asm(
				status,
				signed
					? `ldrsw x0, [${load_base}, #${final_offset}]\n`
					: `ldr w0, [${load_base}, #${final_offset}]\n`,
			);
		} else {
			emit_asm(status, `ldr x0, [${load_base}, #${final_offset}]\n`);
		}
		return;
	}

	// The target hop may itself be a call result (`arena.get(handle).children`
	// feeding this `.length`) — the summed-offset-from-root load would read
	// the ROOT's frame slot instead of the call result's field. Build the
	// object and load THIS field at its own offset, exactly like the
	// class-crossing case.
	if (
		target_is_class_access ||
		!chain_is_pure_fields(node.target) ||
		// STRUCT_PLAN_3 B2: a chain rooted at a `Box<T>` binding dereferences
		// the wrapper first (the base is a pointer, not inline storage).
		chain_base_is_box(node.target, status)
	) {
		build_node(node.target, status);
		ensure_newline(status);
		// STRUCT_PLAN_3 B2: resolve the MONO for a generic-with-args target
		// (`Box<Node>` → `Box_Node`) — the bare generic's layout sizes a `T`
		// field as one word (BUGS.md #10), and its field list is
		// unsubstituted, which would send a `__value` hop down the scalar
		// path (reading the pointee's `_vt` as a pointer).
		let resolved_target_name = target_type?.name || "";
		if (target_type?.type_args?.length) {
			resolved_target_name = mono_type_name(target_type);
		}
		const final_offset = get_field_offset(resolved_target_name, access_field.name, status);
		// A STRUCT-typed field of a class instance is embedded inline; its
		// "value" is its address (instance + offset). Prefer the struct's FIELD
		// DECLARATION type and monomorphize it (`List<BlockRule>` →
		// `List_BlockRule`): the cached AccessFieldNode.type can be the bare
		// generic, and a missed struct check would emit a scalar load that
		// dereferences the value's `_vt` as a pointer.
		const containing_struct = status.structs.find(
			(s) => s.name === resolved_target_name && !s.is_simple_type,
		);
		const field_decl_type = containing_struct?.fields.find(
			(f) => f.name === access_field.name,
		)?.type;
		const class_access_field_type =
			field_decl_type ?? resolve_field_type(access_field, resolved_target_name, status);
		const field_type = class_access_field_type?.type_args?.length
			? mono_type_name(class_access_field_type)
			: class_access_field_type?.name || access_field.type?.name || "";
		const class_access_is_struct =
			!!field_type &&
			!class_access_field_type?.is_ref &&
			class_access_field_type?.storage_kind !== "heap_array" &&
			!is_nullable_word(class_access_field_type, field_type, status) &&
			is_struct_type(field_type, status);
		if (class_access_is_struct) {
			if (final_offset > 0) {
				emit_asm(status, `add x0, x0, #${final_offset}\n`);
			}
			return;
		}
		if (field_type === "string" || class_access_field_type?.is_view) {
			emit_string_pair_load_at(status, "x0", final_offset);
			return;
		}
		const size = field_load_size(class_access_field_type, field_type);
		const signed = is_signed_type(field_type);
		if (size === 1) {
			emit_asm(
				status,
				signed ? `ldrsb x0, [x0, #${final_offset}]\n` : `ldrb w0, [x0, #${final_offset}]\n`,
			);
		} else if (size === 4) {
			emit_asm(
				status,
				signed ? `ldrsw x0, [x0, #${final_offset}]\n` : `ldr w0, [x0, #${final_offset}]\n`,
			);
		} else {
			emit_asm(status, `ldr x0, [x0, #${final_offset}]\n`);
		}
		return;
	}

	const target_is_ref_access =
		node.target.node_type === "access" &&
		(node.target as AccessNode).access.node_type === "access_field" &&
		((node.target as AccessNode).access as AccessFieldNode).type?.is_ref;

	if (target_is_ref_access) {
		build_node(node.target, status);
		ensure_newline(status);
		const final_offset = get_field_offset(access_field.type?.name || "", access_field.name, status);
		const field_type = access_field.type?.name || "";
		const size = field_load_size(access_field.type, field_type);
		const signed = is_signed_type(field_type);
		if (size === 1) {
			emit_asm(
				status,
				signed ? `ldrsb x0, [x0, #${final_offset}]\n` : `ldrb w0, [x0, #${final_offset}]\n`,
			);
		} else if (size === 4) {
			emit_asm(
				status,
				signed ? `ldrsw x0, [x0, #${final_offset}]\n` : `ldr w0, [x0, #${final_offset}]\n`,
			);
		} else {
			emit_asm(status, `ldr x0, [x0, #${final_offset}]\n`);
		}
		return;
	}

	const target_is_class_var =
		node.target.node_type === "value" &&
		!target_type?.is_array &&
		!!status.structs.find((s) => s.name === target_type?.name && s.is_class);

	if (target_is_class_var) {
		const name = (node.target as ValueNode).value;
		const paramReg = get_param_reg(name, status);
		if (paramReg) {
			if (paramReg !== "x0") {
				emit_asm(status, `mov x0, ${paramReg}\n`);
			}
		} else {
			emit_var_load(status, "x0", name, 8);
		}
		const final_offset = get_field_offset(target_type?.name || "", access_field.name, status);
		// A STRUCT-typed field of a class instance is embedded inline; its
		// "value" is its address (instance + offset) — same convention as the
		// generic field_is_struct path below. Loading a word here would hand
		// consumers the field's first scalar (e.g. Span.index) as a pointer.
		// Prefer the struct's FIELD DECLARATION type: the cached
		// AccessFieldNode.type can be the bare generic (`List`) without its
		// type args, which would miss the monomorphized struct.
		const containing_struct = status.structs.find(
			(s) => s.name === (target_type?.name || "") && !s.is_simple_type,
		);
		const field_decl_type = containing_struct?.fields.find(
			(f) => f.name === access_field.name,
		)?.type;
		const field_type_obj =
			field_decl_type ?? resolve_field_type(access_field, target_type?.name, status);
		// Monomorphize a generic field type (`List<BlockRule>` → `List_BlockRule`)
		// before the struct lookup — the bare generic name isn't in the struct
		// table, so a `List` field would fall through to a scalar load and
		// dereference the value's `_vt` as if it were a pointer.
		const resolved_field_type = field_type_obj?.type_args?.length
			? mono_type_name(field_type_obj)
			: field_type_obj?.name || "";
		// An `Array<S>` field is named by its element (`S`) but holds the
		// heap buffer pointer — it loads like a scalar word.
		const field_is_struct =
			!!resolved_field_type &&
			!field_type_obj?.is_ref &&
			!is_nullable_word(field_type_obj, resolved_field_type, status) &&
			!field_type_obj?.is_array &&
			is_struct_type(resolved_field_type, status);
		if (field_is_struct) {
			if (final_offset > 0) {
				emit_asm(status, `add x0, x0, #${final_offset}\n`);
			}
			return;
		}
		const field_type = resolved_field_type;
		// A fat-string FIELD loads as the (ptr, len) pair.
		if (field_type === "string" || field_type_obj?.is_view) {
			emit_string_pair_load_at(status, "x0", final_offset);
			return;
		}
		const size = field_load_size(field_type_obj, field_type);
		const signed = is_signed_type(field_type);
		if (size === 1) {
			emit_asm(
				status,
				signed ? `ldrsb x0, [x0, #${final_offset}]\n` : `ldrb w0, [x0, #${final_offset}]\n`,
			);
		} else if (size === 4) {
			emit_asm(
				status,
				signed ? `ldrsw x0, [x0, #${final_offset}]\n` : `ldr w0, [x0, #${final_offset}]\n`,
			);
		} else {
			emit_asm(status, `ldr x0, [x0, #${final_offset}]\n`);
		}
		return;
	}

	// A nested chain crossing a class-typed field (or a class-typed root)
	// cannot use the summed-offset-from-root load: every pointer hop must be
	// dereferenced. Build the target recursively (which loads each pointer)
	// and read the FINAL field from its result in x0. Value-only chains keep
	// the single base + summed offset below.
	let target_built = false;
	// A trait-declared field's offset depends on the conformer: it is read
	// from the vtable once x0 holds the instance (below). A trait-typed hop
	// in a chain holds a handle, so the chain is built like a class hop.
	const target_trait = trait_of_target(target_type, status);
	if (node.target.node_type === "access" && access_chain_crosses_class(node, status)) {
		build_node(node.target, status);
		ensure_newline(status);
		offset = get_field_offset(target_type?.name || "", access_field.name, status);
		target_built = true;
	} else if (
		node.target.node_type === "access" &&
		(target_trait || chain_has_trait_hop(node.target as AccessNode, status))
	) {
		// A trait-typed hop holds a handle: build it to the instance. An
		// inline value reached through one is addressed (emit_address_of
		// resolves the trait hop's offset), never loaded as a word.
		if (target_trait) {
			build_node(node.target, status);
		} else {
			emit_address_of(node.target, status);
		}
		ensure_newline(status);
		offset = get_field_offset(target_type?.name || "", access_field.name, status);
		target_built = true;
	}

	// Get base address into x0
	if (!target_built) {
		if (base.node_type === "value") {
			const name = (base as ValueNode).value;
			const paramReg = get_param_reg(name, status);
			if (paramReg) {
				if (paramReg !== "x0") {
					emit_asm(status, `mov x0, ${paramReg}\n`);
				}
			} else if (is_local_ref_var(name, status)) {
				emit_deref_var_address(status, "x0", name);
			} else {
				emit_var_address(status, "x0", name);
				// STRUCT_PLAN_3 B4: a trait-typed local holds a boxed handle
				// (a pointer slot) — deref once so x0 is the heap instance
				// whose fields sit at the conformer's layout offsets. The
				// slot's scope-keyed trait binding decides (a stale inline
				// binding would corrupt the dispatch).
				if (target_type?.name && trait_class_for(status, name) !== undefined) {
					emit_asm(status, `ldr x0, [x0]\n`);
				}
			}
		} else {
			build_node(base, status);
			ensure_newline(status);
		}
	}
	if (target_trait) {
		emit_trait_field_offset_add(status, target_trait, access_field.name);
		offset = 0;
	}

	const field_type_obj = resolve_field_type(access_field, target_type?.name, status);
	const resolved_field_type = field_type_obj?.name || "";
	// An enum-with-data field is multi-word (tag + payloads) and lives on the
	// stack like a struct: its "value" is its ADDRESS (consumers blob-copy
	// from it), not the tag word a scalar load would produce.
	const field_is_enum_with_data =
		!!resolved_field_type &&
		!field_type_obj?.is_ref &&
		!field_type_obj?.is_array &&
		!!status.enums.find((e) => e.name === resolved_field_type && e.has_associated_data);
	// An `Array<S>` field is named by its element (`S`) but holds the heap
	// buffer pointer — loading the word is its value, not taking `&field`.
	const field_is_struct =
		(!!resolved_field_type &&
			!field_type_obj?.is_ref &&
			!is_nullable_word(field_type_obj, resolved_field_type, status) &&
			!field_type_obj?.is_array &&
			is_struct_type(resolved_field_type, status)) ||
		field_is_enum_with_data;

	// A fixed-size array field is stored inline: its value is the address of
	// element 0 (what a `T[N]` parameter takes), not its first word.
	// Same predicate as the layout: an unsized `T[]` field is a pointer word.
	const field_is_inline_array =
		!!field_type_obj &&
		is_fixed_array(field_type_obj) &&
		field_type_obj.storage_kind === "stack_array" &&
		!field_type_obj.is_array_heap &&
		!field_type_obj.is_ref &&
		!field_type_obj.is_view;

	if (field_is_struct || field_is_inline_array) {
		if (offset > 0) {
			emit_asm(status, `add x0, x0, #${offset}\n`);
		}
		return;
	}

	// A fat-string FIELD is a 16-byte (ptr, len) pair — load both words. A
	// `view T` field is the same pair shape, so it loads identically.
	if (resolved_field_type === "string" || field_type_obj?.is_view) {
		emit_string_pair_load_at(status, "x0", offset);
		return;
	}

	const size = field_load_size(field_type_obj, resolved_field_type);
	const signed = is_signed_type(resolved_field_type);
	if (size === 1) {
		emit_asm(status, signed ? `ldrsb x0, [x0, #${offset}]\n` : `ldrb w0, [x0, #${offset}]\n`);
	} else if (size === 4) {
		emit_asm(status, signed ? `ldrsw x0, [x0, #${offset}]\n` : `ldr w0, [x0, #${offset}]\n`);
	} else {
		emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
	}
}

/**
 * Whether an argument expression is a fat string VALUE: either its static
 * type names `string`, or it is a string literal (whose ValueNode.type may
 * be unset). Literals ride the pair ABI like any string. A `view string`
 * counts too — same pair ABI (see build_function_call_node).
 */
function arg_is_string(node: BaseNode): boolean {
	const v = node as { value?: string };
	if (node.node_type === "value" && typeof v.value === "string" && v.value.startsWith('"')) {
		return true;
	}
	const t = type_from_value_node(node);
	return t?.name === "string" && !t.is_array;
}

/**
 * Whether every known (non-generic) conformer of `trait` implements `method`
 * as an owned-heap string return, per the stamped classification. The dynamic
 * dispatch result is then owned regardless of which conformer runs, so the
 * caller takes the concrete-call path (dup + free the original). Anything
 * else — a borrow-returning or unclassified conformer, or none at all —
 * keeps the borrow treatment.
 */
function trait_method_all_conformers_owned(
	trait: { name: string },
	method_name: string,
	status: BuildStatus,
): boolean {
	const conformers = status.structs.filter(
		(s) => !s.is_generic && (s.traits ?? []).includes(trait.name),
	);
	if (conformers.length === 0) return false;
	for (const s of conformers) {
		const m = s.functions.find((f) => f.name === method_name);
		if (
			!m ||
			m.return_type?.name !== "string" ||
			m.return_type?.is_view ||
			m.returns_string_borrow !== false
		) {
			return false;
		}
	}
	return true;
}

function build_access_method(
	node: AccessNode,
	access_func: AccessFunctionCallNode,
	status: BuildStatus,
) {
	let target_type = type_from_value_node(node.target);
	if (!target_type?.name && node.target.node_type === "access") {
		const resolved = resolve_access_type(node.target as AccessNode, status);
		if (resolved) target_type = resolved;
	}
	// A field of a generic local inside a monomorphized body (`dst.keys` for
	// `var dst = Map<TK, TV>()`) keeps its unsubstituted stamped type
	// (`Buffer<TK>`); resolve it from the mono struct, as the C backend does.
	if (
		target_type?.type_args?.length &&
		node.target.node_type === "access" &&
		!status.structs.find((s) => s.name === mono_type_name(target_type!) && !s.is_generic)
	) {
		const resolved = resolve_access_type(node.target as AccessNode, status);
		if (resolved?.name) target_type = resolved;
	}
	if (!target_type?.name && node.target.node_type === "value") {
		const name = (node.target as ValueNode).value;
		if (name === "self" && status.current_struct) {
			target_type = new Type(status.current_struct.name);
		} else if (status.variable_types?.has(name)) {
			target_type = status.variable_types.get(name)!;
		} else {
			const decl = status.scoped_declarations.findLast((d) => d.name === name);
			if (decl?.type?.name) {
				target_type = decl.type;
			}
		}
	}
	const target_name =
		node.target.node_type === "value" ? (node.target as ValueNode).value : target_type?.name;
	const enum_node = find_target_enum(target_type?.name, target_name, status);
	// Borrow-position `to_string()` elision (STRING_PLAN tranche 3): the
	// checker verified the consumer takes the receiver's bytes as a plain
	// `string` borrow and cannot mutate them — pass the receiver's (ptr, len)
	// pair straight through instead of calling `string_to_string` (strdup) and
	// freeing the temporary. The result is NOT an owned heap temp.
	if (
		access_func.borrow_to_string &&
		target_type?.name === "string" &&
		!target_type.is_view &&
		!target_type.is_array
	) {
		build_node(node.target, status);
		ensure_newline(status);
		status.last_result_is_heap = false;
		return;
	}
	if (enum_node) {
		const enum_case = enum_node.cases.find((c) => c.name === access_func.name);
		if (enum_case) {
			// Tag VALUE = declaration index (case monos carry the base tag).
			const case_index = enum_case.tag_index ?? enum_node.cases.indexOf(enum_case);
			if (enum_node.has_associated_data) {
				const enum_size = get_enum_size(target_name!, status);
				const temp_name = `_enum_${access_temp_counter++}`;
				const temp_offset = allocate_stack_space(status, enum_size);
				status.stack_offsets!.set(temp_name, temp_offset);
				// An owned class/trait LOCAL passed to a mv case payload
				// transfers ownership (check records the arg in
				// move_param_indices): mark it moved so its own scope-exit
				// destroy doesn't free the instance the payload now owns.
				if (access_func.move_param_indices?.length) {
					for (const idx of access_func.move_param_indices) {
						// A `string` donor keeps caller ownership: the case
						// store STRDUPS a string payload (an OWNED copy — see
						// emit_enum_payload_arg_store), so the original must
						// still be freed at scope exit. mark_moved_if_struct
						// happens not to mark plain strings today; skip them
						// explicitly so the donor-keeps-ownership contract for
						// case payloads doesn't depend on that accident.
						const m_arg = access_func.params[idx];
						if (m_arg?.node_type === "value") {
							const vname = (m_arg as { value?: string }).value;
							const decl = all_scope_frames(status)
								.flat()
								.find((d) => d.name === vname);
							const tname = decl?.type?.name ?? (m_arg as { type?: { name?: string } }).type?.name;
							if (tname === "string") continue;
							if (move_enum_payload_arg(m_arg, decl?.type, status)) continue;
						}
						mark_moved_if_struct(access_func.params[idx], status);
					}
				}
				emit_asm(status, `add x0, x29, #${temp_offset}\n`);
				emit_asm(status, `mov x1, #${case_index}\n`);
				emit_asm(status, `str x1, [x0]\n`);
				// Each payload arg's slot offset is a forward prefix sum over
				// the case params (matching get_enum_payload_offset, which the
				// match binding and payload destroys use). Args are still
				// EVALUATED last-to-first, so the offsets are precomputed rather
				// than accumulated in loop order.
				const payload_offsets: number[] = [];
				let running = 8;
				for (const p of enum_case.params) {
					payload_offsets.push(running);
					running += get_type_size(p.type, status);
				}
				for (let i = access_func.params.length - 1; i >= 0; i--) {
					emit_enum_payload_arg_store(
						status,
						access_func.params[i],
						enum_case.params[i].type,
						temp_offset + payload_offsets[i],
						access_func.in_place_payload_indices?.includes(i) ?? false,
					);
				}
				emit_asm(status, `add x0, x29, #${temp_offset}\n`);
			} else {
				emit_asm(status, `mov x0, #${case_index}\n`);
			}
			return;
		}
	}

	if (
		access_func.name === "to_string" &&
		(status.enums.find((e) => e.name === target_type.name) ||
			status.bitsets.find((b) => b.name === target_type.name))
	) {
		if (node.target.node_type === "value") {
			const name = (node.target as ValueNode).value;
			const paramReg = get_param_reg(name, status);
			if (paramReg) {
				if (paramReg !== "x0") {
					emit_asm(status, `mov x0, ${paramReg}\n`);
				}
			} else {
				emit_var_address(status, "x0", name);
			}
			emit_asm(status, `ldr x0, [x0]\n`);
		} else {
			build_node(node.target, status);
			ensure_newline(status);
		}
		emit_asm(status, `bl int_to_string\n`);
		status.last_result_is_heap = true;
		return;
	}

	if (
		access_func.name === "to_string" &&
		target_type.is_array &&
		target_type.name === "char" &&
		target_type.length
	) {
		build_char_array_to_string(node, (target_type.length as ValueNode).value, status);
		status.last_result_is_heap = true;
		return;
	}

	if (access_func.name === "to_string" && target_type.is_array && target_type.length) {
		build_int_array_to_string(node, target_type, status);
		status.last_result_is_heap = true;
		return;
	}

	// A heap array whose length is only known at run time (`a * 2`,
	// `grid.copy()`): the same per-element append, as a counted loop.
	if (access_func.name === "to_string" && target_type.is_array && !target_type.length) {
		build_heap_array_to_string(node, target_type, status);
		status.last_result_is_heap = true;
		return;
	}

	// Inline array .at() and .set() to use element-size-aware load/store
	// Only inline for: value targets (not class arrays) and fixed-size struct field targets
	const checked_at =
		is_checked_scalar_at(target_type, access_func) &&
		!(
			node.target.node_type === "value" &&
			status.function_variadic_params?.has((node.target as ValueNode).value)
		);
	if (
		target_type.is_array &&
		(access_func.name === "at" || access_func.name === "set" || checked_at)
	) {
		const elem_type_name = target_type.name;
		// (A nested array is named by its innermost element, but its slots are row pointers.)
		const elem_struct = target_type?.elem
			? undefined
			: status.structs.find((s) => s.name === elem_type_name && !s.is_simple_type);
		const is_struct_field_target =
			node.target.node_type === "access" &&
			(node.target as AccessNode).access.node_type === "access_field";
		// Fixed-size fields have a length with a real source position (start >= 0).
		// Dynamic arrays (e.g. constructed at runtime) use length.start = -1 and are stored
		// as a pointer to heap data, so they can't be inlined like inline array fields.
		const length_has_source = !!target_type.length && (target_type.length.start ?? -1) >= 0;
		const is_fixed_size_field = is_struct_field_target && length_has_source;
		// A nested-array access (`g.at(0)`, `g.at(0).at(1)`, `g.at(0).set(1, v)`)
		// is stamped by the checker: its slots hold 8-byte inner-array
		// pointers, and the chained receiver is a pointer value (no header
		// skip). The mono call's `ref self` marshalling would address the
		// pointer slot instead.
		const nested_access = access_func.inline_nested_access === true;
		const chained_receiver = nested_access && node.target.node_type !== "value";
		// `set` of an element that OWNS resources goes through the library
		// call (Array.set_owned): it destroys the displaced element and stores
		// a copy — the inline byte store would leak one and share the other.
		const set_owned_elem =
			access_func.name === "set" &&
			!target_type.elem &&
			!!elem_struct &&
			!elem_struct.is_class &&
			!elem_struct.is_generic &&
			target_type.storage_kind === "heap_array" &&
			struct_needs_destroy(elem_struct, status);
		// A data-enum element is a multi-word tag+payload blob: the library
		// `at`/`set` (T_SIZE, the aggregate convention, T_ENUM_OWNS) handle it.
		const data_enum_elem =
			!target_type.elem &&
			!!status.enums.find((e) => e.name === elem_type_name && e.has_associated_data);
		const can_inline =
			!set_owned_elem &&
			!data_enum_elem &&
			(!elem_struct?.is_class || target_type.elem) &&
			(node.target.node_type === "value" || is_fixed_size_field || chained_receiver);
		const slot_trait = status.traits.find((t) => t.name === elem_type_name);
		if (
			access_func.name === "set" &&
			slot_trait &&
			!target_type.elem &&
			!nested_access &&
			target_type.storage_kind === "stack_array" &&
			!target_type.is_array_heap &&
			node.target.node_type === "value" &&
			access_func.params[1].node_type === "value"
		) {
			build_trait_slot_set(node, access_func, slot_trait.name, status);
			return;
		}
		if (can_inline && nested_access && access_func.name === "set" && target_type.elem) {
			build_nested_row_set(node, access_func, target_type.elem, status);
			return;
		}
		if (can_inline) {
			const elem_size = target_type.elem
				? 8
				: elem_struct
					? get_struct_size(elem_type_name, status)
					: aarch64_size(elem_type_name);
			// A register holds a narrower signed int sign-extended.
			const elem_signed = !elem_struct && is_signed_int_type(elem_type_name);

			// The inlined .at()/.set() below uses x9 (caller-saved scratch) for
			// the array base, avoiding the per-access x19 save/restore overhead.
			// For .at() (loads), the index is evaluated first into x1, then the
			// base is computed into x9 (doesn't clobber x1). For .set() (stores),
			// when both index and value are simple value nodes (literals/vars) on
			// a value-target array, the same x9 fast path applies: the base is
			// built into x9 first, then index→x1 and value→x2 (simple value builds
			// only write x0, so x9/x1 survive). Otherwise .set() falls back to the
			// x19 save/restore path because evaluating a non-simple value can
			// clobber caller-saved registers.
			const use_fast_path = access_func.name === "at" || checked_at;
			const set_fast =
				access_func.name === "set" &&
				!elem_struct &&
				access_func.params.length > 1 &&
				access_func.params[0].node_type === "value" &&
				access_func.params[1].node_type === "value" &&
				node.target.node_type === "value";

			// A NESTED receiver's slots are row POINTERS even when the row's
			// own elements are strings — the fat (ptr, len) pair lowering
			// applies only to a real string row (a chained inner level).
			const elem_is_fat_string =
				elem_type_name === "string" && !elem_struct && !target_type.is_view && !target_type.elem;
			if (set_fast) {
				// .set() fast path: base → x9, index → x1, value → x2, store.
				// Base is built first so a param-register base (e.g. an array
				// passed in x1) is read before x1 is overwritten by the index.
				const name = (node.target as ValueNode).value;
				const paramReg = get_param_reg(name, status);
				const pinned = nested_access ? undefined : pinned_array_data(node.target, status);
				if (pinned) {
					emit_asm(status, `mov x9, ${pinned}\n`);
				} else if (nested_access) {
					// A NESTED receiver holds the heap outer-buffer POINTER —
					// the row-pointer slots sit past the 8-byte length header.
					if (paramReg) {
						emit_asm(status, `mov x9, ${paramReg}\n`);
					} else if (is_local_ref_var(name, status)) {
						emit_deref_var_address(status, "x9", name);
						emit_asm(status, `ldr x9, [x9]\n`);
					} else {
						emit_var_address(status, "x9", name);
						emit_asm(status, `ldr x9, [x9]\n`);
					}
					emit_asm(status, `add x9, x9, #8\n`);
				} else if (paramReg) {
					emit_asm(status, `mov x9, ${paramReg}\n`);
				} else if (is_local_ref_var(name, status)) {
					emit_deref_var_address(status, "x9", name);
				} else if (status.heap_array_vars?.has(name)) {
					emit_var_address(status, "x9", name);
					emit_asm(status, `ldr x9, [x9]\n`);
					emit_asm(status, `add x9, x9, #8\n`);
				} else if (
					status.function_array_params?.has(name) ||
					status.function_variadic_params?.has(name)
				) {
					emit_var_address(status, "x9", name);
					emit_asm(status, `ldr x9, [x9]\n`);
				} else {
					emit_var_address(status, "x9", name);
				}
				if (elem_is_fat_string) {
					// Deep-copy semantics: free the outgoing ptr, strdup the
					// incoming one, carry the len half. A string VALUE build
					// emits the (ptr, len) PAIR — x0 AND x1 — so evaluate the
					// value FIRST, spill it, then build the index into x1.
					// The slot address (x9) and incoming pair (x2/x3) are all
					// caller-saved — park them in x19-x21 across the
					// free/strdup calls.
					build_node(access_func.params[1], status);
					ensure_newline(status);
					const val_spill = allocate_stack_space(status, 16, 16);
					emit_pair_store_x29(status, val_spill);
					build_operand(access_func.params[0], "x1", status);
					ensure_newline(status);
					emit_pair_load_x29(status, val_spill, "x2", "x3");
					emit_asm(status, `stp x19, x20, [sp, #-16]!\n`);
					emit_asm(status, `stp x21, x22, [sp, #-16]!\n`);
					emit_asm(status, `mov x20, x2\n`);
					emit_asm(status, `mov x21, x3\n`);
					emit_asm(status, `lsl x10, x1, #4\n`);
					emit_asm(status, `add x19, x9, x10\n`);
					emit_asm(status, `ldr x0, [x19]\n`);
					emit_free(status);
					emit_asm(status, `mov x0, x20\n`);
					emit_asm(status, `mov x1, x21\n`);
					emit_strdup(status);
					emit_asm(status, `str x0, [x19]\n`);
					emit_asm(status, `str x21, [x19, #8]\n`);
					emit_asm(status, `ldp x21, x22, [sp], #16\n`);
					emit_asm(status, `ldp x19, x20, [sp], #16\n`);
					return;
				}
				// index → x1
				build_operand(access_func.params[0], "x1", status);
				ensure_newline(status);
				// value → x2 (simple value node: build only writes x0)
				build_node(access_func.params[1], status);
				ensure_newline(status);
				emit_asm(status, `mov x2, x0\n`);
				// store (power-of-two sizes scale the index in the address)
				if (elem_size === 8) {
					emit_asm(status, `str x2, [x9, x1, lsl #3]\n`);
				} else if (elem_size === 1) {
					emit_asm(status, `strb w2, [x9, x1]\n`);
				} else if (elem_size === 2) {
					emit_asm(status, `strh w2, [x9, x1, lsl #1]\n`);
				} else if (elem_size === 4) {
					emit_asm(status, `str w2, [x9, x1, lsl #2]\n`);
				} else {
					emit_asm(status, `mov x3, #${elem_size}\n`);
					emit_asm(status, `mul x1, x1, x3\n`);
					emit_asm(status, `str x2, [x9, x1]\n`);
				}
				return;
			}

			if (use_fast_path) {
				// A CHAINED nested receiver (`g.at(0).at(1)`): evaluate the
				// receiver (a pointer value) FIRST into a callee-saved reg —
				// the inner at clobbers x9/x1 — then the index, then the base.
				if (chained_receiver) {
					emit_asm(status, `str x19, [sp, #-16]!\n`);
					build_node(node.target, status);
					ensure_newline(status);
					emit_asm(status, `mov x19, x0\n`);
				}
				// Fixed-array pipeline: a repeated (array, index) pair reads
				// its pinned element-address register instead of re-deriving
				// the whole address per access.
				const licm_key =
					elem_struct && status.function_return_label
						? fixed_array_cache_key(node, access_func, status)
						: null;
				if (licm_key) {
					const cached = status.array_ptr_cache?.get(licm_key);
					if (cached) {
						emit_asm(status, `mov x0, ${cached}\n`);
						status.at_addr_reg = cached;
						return;
					}
				}
				// .at(): evaluate index → x1 (build_operand: promoted vars/
				// literals emit 1 instruction), compute base → x9, load
				if (access_func.params.length > 0) {
					build_operand(access_func.params[0], "x1", status);
					ensure_newline(status);
				}
				// Build target (array base) into x9 — or read it from the
				// register its loop pinned it in.
				const pinned = nested_access ? undefined : pinned_array_data(node.target, status);
				if (pinned) {
					emit_asm(status, `mov x9, ${pinned}\n`);
				} else if (node.target.node_type === "value") {
					const name = (node.target as ValueNode).value;
					const paramReg = get_param_reg(name, status);
					if (nested_access) {
						// A NESTED receiver holds the heap outer-buffer POINTER
						// (a param register, a frame slot, or a ref slot) — the
						// row-pointer slots sit past the 8-byte length header.
						if (paramReg) {
							emit_asm(status, `mov x9, ${paramReg}\n`);
						} else if (is_local_ref_var(name, status)) {
							emit_deref_var_address(status, "x9", name);
							emit_asm(status, `ldr x9, [x9]\n`);
						} else {
							emit_var_address(status, "x9", name);
							emit_asm(status, `ldr x9, [x9]\n`);
						}
						emit_asm(status, `add x9, x9, #8\n`);
					} else if (paramReg) {
						emit_asm(status, `mov x9, ${paramReg}\n`);
					} else if (is_local_ref_var(name, status)) {
						emit_deref_var_address(status, "x9", name);
					} else if (status.heap_array_vars?.has(name)) {
						emit_var_address(status, "x9", name);
						emit_asm(status, `ldr x9, [x9]\n`);
						emit_asm(status, `add x9, x9, #8\n`);
					} else if (
						status.function_array_params?.has(name) ||
						status.function_variadic_params?.has(name)
					) {
						emit_var_address(status, "x9", name);
						emit_asm(status, `ldr x9, [x9]\n`);
					} else {
						emit_var_address(status, "x9", name);
					}
				} else if (reaches_trait_field(node.target, nested_access, is_fixed_size_field, status)) {
					emit_trait_array_data(node.target, "x9", nested_access, status);
				} else if (
					nested_access &&
					(node.target as AccessNode).access.node_type === "access_field"
				) {
					// A NESTED field receiver (`b.grid.at(0)`): the field holds
					// the heap outer-buffer POINTER — load its value, then the
					// row-pointer slots sit past the 8-byte length header.
					// (A chained access_func receiver is parked in x19 above
					// and takes the chained load below.)
					const inner_access = node.target as AccessNode;
					const inner_field = inner_access.access as AccessFieldNode;
					const inner_base = inner_access.target;
					const inner_target_type = type_from_value_node(inner_base);
					const field_offset = get_field_offset(
						inner_target_type?.name || "",
						inner_field.name,
						status,
					);
					if (inner_base.node_type === "value") {
						const base_name = (inner_base as ValueNode).value;
						const bpReg = get_param_reg(base_name, status);
						if (bpReg) {
							emit_asm(status, `mov x9, ${bpReg}\n`);
						} else if (is_local_ref_var(base_name, status)) {
							emit_deref_var_address(status, "x9", base_name);
						} else {
							emit_var_address(status, "x9", base_name);
						}
					} else {
						build_node(inner_base, status);
						ensure_newline(status);
						emit_asm(status, `mov x9, x0\n`);
					}
					if (field_offset > 0) {
						emit_asm(status, `add x9, x9, #${field_offset}\n`);
					}
					emit_asm(status, `ldr x9, [x9]\n`);
					emit_asm(status, `add x9, x9, #8\n`);
				} else if (is_fixed_size_field) {
					const inner_access = node.target as AccessNode;
					const inner_field = inner_access.access as AccessFieldNode;
					const inner_base = inner_access.target;
					const inner_target_type = type_from_value_node(inner_base);
					const field_offset = get_field_offset(
						inner_target_type?.name || "",
						inner_field.name,
						status,
					);
					if (inner_base.node_type === "value") {
						const base_name = (inner_base as ValueNode).value;
						const bpReg = get_param_reg(base_name, status);
						if (bpReg) {
							emit_asm(status, `mov x9, ${bpReg}\n`);
						} else if (is_local_ref_var(base_name, status)) {
							emit_deref_var_address(status, "x9", base_name);
						} else {
							emit_var_address(status, "x9", base_name);
						}
					} else {
						build_node(inner_base, status);
						ensure_newline(status);
						emit_asm(status, `mov x9, x0\n`);
					}
					if (field_offset > 0) {
						emit_asm(status, `add x9, x9, #${field_offset}\n`);
					}
				}
				if (checked_at) {
					const inline_storage =
						is_fixed_size_field || is_frame_table(node.target, target_type, status);
					emit_array_index_check(
						inline_storage ? target_type.length : undefined,
						node.start,
						status,
					);
				}
				// Load element
				if (chained_receiver) {
					emit_asm(status, `mov x9, x19\n`);
					// Heap-array buffer layout: length word at +0, data at +8.
					emit_asm(status, `add x9, x9, #8\n`);
					emit_asm(status, `ldr x19, [sp], #16\n`);
					if (elem_is_fat_string) {
						emit_asm(status, `add x9, x9, x1, lsl #4\n`);
						emit_asm(status, `ldp x0, x1, [x9]\n`);
					} else if (elem_struct) {
						// Struct element: hand out the element's ADDRESS (the
						// struct-rvalue convention — the following field hop
						// reads through it).
						if (elem_size === 8) {
							emit_asm(status, `add x0, x9, x1, lsl #3\n`);
						} else {
							emit_asm(status, `mov x2, #${elem_size}\n`);
							emit_asm(status, `mul x1, x1, x2\n`);
							emit_asm(status, `add x0, x9, x1\n`);
						}
					} else if (elem_size === 8) {
						emit_asm(status, `ldr x0, [x9, x1, lsl #3]\n`);
					} else {
						emit_asm(status, `mov x2, #${elem_size}\n`);
						emit_asm(status, `mul x1, x1, x2\n`);
						if (elem_size === 1) {
							emit_asm(status, elem_signed ? `ldrsb x0, [x9, x1]\n` : `ldrb w0, [x9, x1]\n`);
						} else if (elem_size === 2) {
							emit_asm(status, elem_signed ? `ldrsh x0, [x9, x1]\n` : `ldrh w0, [x9, x1]\n`);
						} else if (elem_size === 4) {
							emit_asm(status, elem_signed ? `ldrsw x0, [x9, x1]\n` : `ldr w0, [x9, x1]\n`);
						} else {
							emit_asm(status, `ldr x0, [x9, x1]\n`);
						}
					}
					return;
				}
				// A NESTED level's slots are row POINTERS — load the value
				// (the struct pipeline below hands out slot ADDRESSES).
				if (target_type.elem) {
					emit_asm(status, `ldr x0, [x9, x1, lsl #3]\n`);
					return;
				}
				if (elem_struct) {
					// Fill the fixed-array pipeline: pin `base + i*stride` in
					// a callee-saved register, then hand the address out
					// through x0 (the .at() contract) and the consume-once
					// marker for the following field hop.
					if (licm_key && alloc_array_cache_reg(status) !== null) {
						const reg = alloc_array_cache_reg(status)!;
						if ((elem_size & (elem_size - 1)) === 0) {
							emit_asm(status, `add ${reg}, x9, x1, lsl #${Math.log2(elem_size)}\n`);
						} else {
							emit_asm(status, `mov x2, #${elem_size}\n`);
							emit_asm(status, `mul x1, x1, x2\n`);
							emit_asm(status, `add ${reg}, x9, x1\n`);
						}
						emit_asm(status, `mov x0, ${reg}\n`);
						if (!status.array_ptr_cache) status.array_ptr_cache = new Map();
						status.array_ptr_cache.set(licm_key, reg);
						if (!status.callee_saved_regs_used) status.callee_saved_regs_used = new Set();
						status.callee_saved_regs_used.add(reg);
						// Taken: live until this unroll copy ends.
						status.callee_saved_reusable?.delete(reg);
						status.at_addr_reg = reg;
						return;
					}
					if (elem_size === 8) {
						emit_asm(status, `add x0, x9, x1, lsl #3\n`);
					} else {
						emit_asm(status, `mov x2, #${elem_size}\n`);
						emit_asm(status, `mul x1, x1, x2\n`);
						emit_asm(status, `add x0, x9, x1\n`);
					}
				} else if (elem_is_fat_string) {
					// Fat-string element: load the (ptr, len) pair.
					emit_asm(status, `add x0, x9, x1, lsl #4\n`);
					emit_asm(status, `ldp x0, x1, [x0]\n`);
				} else {
					if (elem_size === 8 && elem_type_name === "float") {
						// A float element loads straight into d0 when the caller
						// takes it there (build_float_operand), as Buffer's
						// load_float does; otherwise the bits ride x0.
						const caller_wants_d0 = status.float_result_in_d0 ?? false;
						status.float_result_in_d0 = false;
						emit_asm(status, `ldr d0, [x9, x1, lsl #3]\n`);
						if (!caller_wants_d0) emit_asm(status, `fmov x0, d0\n`);
					} else if (elem_size === 8) {
						emit_asm(status, `ldr x0, [x9, x1, lsl #3]\n`);
					} else if (elem_size === 1) {
						emit_asm(status, elem_signed ? `ldrsb x0, [x9, x1]\n` : `ldrb w0, [x9, x1]\n`);
					} else if (elem_size === 2) {
						emit_asm(
							status,
							elem_signed ? `ldrsh x0, [x9, x1, lsl #1]\n` : `ldrh w0, [x9, x1, lsl #1]\n`,
						);
					} else if (elem_size === 4) {
						emit_asm(
							status,
							elem_signed ? `ldrsw x0, [x9, x1, lsl #2]\n` : `ldr w0, [x9, x1, lsl #2]\n`,
						);
					} else {
						emit_asm(status, `mov x2, #${elem_size}\n`);
						emit_asm(status, `mul x1, x1, x2\n`);
						emit_asm(status, `ldr x0, [x9, x1]\n`);
					}
				}
				return;
			}

			// .set(): still uses x19 save/restore (both index and value params)
			emit_asm(status, `str x19, [sp, #-16]!\n`);

			// Build target (array pointer) into x19
			if (node.target.node_type === "value") {
				const name = (node.target as ValueNode).value;
				const paramReg = get_param_reg(name, status);
				if (nested_access) {
					// A NESTED receiver holds the heap outer-buffer POINTER —
					// the row-pointer slots sit past the 8-byte length header.
					if (paramReg) {
						emit_asm(status, `mov x19, ${paramReg}\n`);
					} else if (is_local_ref_var(name, status)) {
						emit_deref_var_address(status, "x19", name);
						emit_asm(status, `ldr x19, [x19]\n`);
					} else {
						emit_var_address(status, "x19", name);
						emit_asm(status, `ldr x19, [x19]\n`);
					}
					emit_asm(status, `add x19, x19, #8\n`);
				} else if (paramReg) {
					emit_asm(status, `mov x19, ${paramReg}\n`);
				} else if (is_local_ref_var(name, status)) {
					emit_deref_var_address(status, "x19", name);
				} else if (status.heap_array_vars?.has(name)) {
					// Heap-allocated array: variable stores a heap pointer with an 8-byte
					// length prefix. Dereference and skip the prefix to get the first element.
					emit_var_address(status, "x19", name);
					emit_asm(status, `ldr x19, [x19]\n`);
					emit_asm(status, `add x19, x19, #8\n`);
				} else if (
					status.function_array_params?.has(name) ||
					status.function_variadic_params?.has(name)
				) {
					// Array passed as a param: variable stores a pointer to raw data (no prefix)
					emit_var_address(status, "x19", name);
					emit_asm(status, `ldr x19, [x19]\n`);
				} else {
					// Local var/const array: data is inline, emit_var_address points to first element
					emit_var_address(status, "x19", name);
				}
			} else if (reaches_trait_field(node.target, nested_access, is_fixed_size_field, status)) {
				emit_trait_array_data(node.target, "x19", nested_access, status);
			} else if (nested_access && (node.target as AccessNode).access.node_type === "access_field") {
				// A NESTED field receiver (`b.grid.set(0, v)`): the field
				// holds the heap outer-buffer POINTER — load its value, then
				// header-skip to the row-pointer slots. (A chained access_func
				// receiver takes the chained arm below.)
				const inner_access = node.target as AccessNode;
				const inner_field = inner_access.access as AccessFieldNode;
				const inner_base = inner_access.target;
				const inner_target_type = type_from_value_node(inner_base);
				const field_offset = get_field_offset(
					inner_target_type?.name || "",
					inner_field.name,
					status,
				);
				if (inner_base.node_type === "value") {
					const base_name = (inner_base as ValueNode).value;
					const bpReg = get_param_reg(base_name, status);
					if (bpReg) {
						emit_asm(status, `mov x19, ${bpReg}\n`);
					} else if (is_local_ref_var(base_name, status)) {
						emit_deref_var_address(status, "x19", base_name);
					} else {
						emit_var_address(status, "x19", base_name);
					}
				} else {
					build_node(inner_base, status);
					ensure_newline(status);
					emit_asm(status, `mov x19, x0\n`);
				}
				if (field_offset > 0) {
					emit_asm(status, `add x19, x19, #${field_offset}\n`);
				}
				emit_asm(status, `ldr x19, [x19]\n`);
				emit_asm(status, `add x19, x19, #8\n`);
			} else if (is_fixed_size_field) {
				// Fixed-size struct field array (e.g., h.args.at(0)): compute field address
				const inner_access = node.target as AccessNode;
				const inner_field = inner_access.access as AccessFieldNode;
				const inner_base = inner_access.target;
				const inner_target_type = type_from_value_node(inner_base);
				const field_offset = get_field_offset(
					inner_target_type?.name || "",
					inner_field.name,
					status,
				);

				if (inner_base.node_type === "value") {
					const base_name = (inner_base as ValueNode).value;
					emit_var_address(status, "x19", base_name);
				} else {
					build_node(inner_base, status);
					ensure_newline(status);
					emit_asm(status, `mov x19, x0\n`);
				}
				if (field_offset > 0) {
					emit_asm(status, `add x19, x19, #${field_offset}\n`);
				}
			} else if (chained_receiver) {
				// A chained nested receiver (`g.at(0).set(1, v)`): the
				// receiver's value IS the inner heap-array pointer; skip the
				// 8-byte length header to reach the data.
				build_node(node.target, status);
				ensure_newline(status);
				emit_asm(status, `mov x19, x0\n`);
				emit_asm(status, `add x19, x19, #8\n`);
			}
			// Build index argument into x1 (promoted vars/literals emit 1
			// instruction via build_operand's direct paths)
			if (access_func.params.length > 0) {
				build_operand(access_func.params[0], "x1", status);
				ensure_newline(status);
			}

			if (access_func.name === "at") {
				if (elem_struct) {
					// Struct element: compute address (base + index * elem_size), return pointer
					if (elem_size === 8) {
						emit_asm(status, `add x0, x19, x1, lsl #3\n`);
					} else {
						emit_asm(status, `mov x2, #${elem_size}\n`);
						emit_asm(status, `mul x1, x1, x2\n`);
						emit_asm(status, `add x0, x19, x1\n`);
					}
				} else if (elem_is_fat_string) {
					// Fat-string element: load the (ptr, len) pair.
					emit_asm(status, `add x9, x19, x1, lsl #4\n`);
					emit_asm(status, `ldp x0, x1, [x9]\n`);
				} else {
					// Simple element: compute offset and load value
					if (elem_size === 8) {
						emit_asm(status, `ldr x0, [x19, x1, lsl #3]\n`);
					} else if (elem_size === 1) {
						emit_asm(status, elem_signed ? `ldrsb x0, [x19, x1]\n` : `ldrb w0, [x19, x1]\n`);
					} else if (elem_size === 2) {
						emit_asm(
							status,
							elem_signed ? `ldrsh x0, [x19, x1, lsl #1]\n` : `ldrh w0, [x19, x1, lsl #1]\n`,
						);
					} else if (elem_size === 4) {
						emit_asm(
							status,
							elem_signed ? `ldrsw x0, [x19, x1, lsl #2]\n` : `ldr w0, [x19, x1, lsl #2]\n`,
						);
					} else {
						emit_asm(status, `mov x2, #${elem_size}\n`);
						emit_asm(status, `mul x1, x1, x2\n`);
						emit_asm(status, `ldr x0, [x19, x1]\n`);
					}
				}
			} else {
				// set(): build value into x2, compute offset and store
				if (elem_is_fat_string) {
					// Deep-copy semantics: free the outgoing ptr, strdup the
					// incoming one, carry the len half. The VALUE pair is
					// built FIRST (build_node emits it into (x0, x1)) and
					// spilled — the index build and the strdup/free calls
					// below clobber x1 — then reloaded into (x2, x3). The
					// row base stays parked in x19; the slot address takes
					// x22 so the parked pair survives the calls.
					if (access_func.params.length > 1) {
						build_node(access_func.params[1], status);
						ensure_newline(status);
					}
					const val_spill = allocate_stack_space(status, 16, 16);
					emit_pair_store_x29(status, val_spill);
					if (access_func.params.length > 0) {
						build_operand(access_func.params[0], "x1", status);
						ensure_newline(status);
					}
					emit_pair_load_x29(status, val_spill, "x2", "x3");
					emit_asm(status, `stp x20, x21, [sp, #-16]!\n`);
					emit_asm(status, `str x22, [sp, #-16]!\n`);
					emit_asm(status, `mov x20, x2\n`);
					emit_asm(status, `mov x21, x3\n`);
					emit_asm(status, `lsl x22, x1, #4\n`);
					emit_asm(status, `add x22, x19, x22\n`);
					emit_asm(status, `ldr x0, [x22]\n`);
					emit_free(status);
					emit_asm(status, `mov x0, x20\n`);
					emit_asm(status, `mov x1, x21\n`);
					emit_strdup(status);
					emit_asm(status, `str x0, [x22]\n`);
					emit_asm(status, `str x21, [x22, #8]\n`);
					emit_asm(status, `ldr x22, [sp], #16\n`);
					emit_asm(status, `ldp x20, x21, [sp], #16\n`);
					// The x19 save that wrapped the receiver build (see the
					// shared tail below) — this path returns before it.
					emit_asm(status, `ldr x19, [sp], #16\n`);
					return;
				}
				if (access_func.params.length > 1) {
					const value_param = access_func.params[1];
					if (elem_struct && value_param.node_type === "value") {
						// Struct element: the store memcpy's elem_size bytes
						// FROM the value's ADDRESS — a plain build_node would
						// load the first 8 bytes instead of taking the
						// address (struct params/locals travel by reference;
						// see the struct-arg pattern in the inline-method
						// call site below).
						const vname = (value_param as ValueNode).value;
						const vReg = get_param_reg(vname, status);
						if (vReg) {
							emit_asm(status, `mov x2, ${vReg}\n`);
						} else if (is_local_ref_var(vname, status)) {
							emit_deref_var_address(status, "x2", vname);
						} else {
							emit_var_address(status, "x2", vname);
						}
					} else {
						build_node(value_param, status);
						ensure_newline(status);
						emit_asm(status, `mov x2, x0\n`);
					}
				}
				if (elem_struct) {
					// Struct element: x2 is address of value, memcpy to computed address
					if (elem_size === 8) {
						emit_asm(status, `add x0, x19, x1, lsl #3\n`);
					} else {
						emit_asm(status, `mov x3, #${elem_size}\n`);
						emit_asm(status, `mul x1, x1, x3\n`);
						emit_asm(status, `add x0, x19, x1\n`);
					}
					emit_asm(status, `mov x1, x2\n`);
					emit_asm(status, `mov x2, #${elem_size}\n`);
					emit_asm(status, `bl _memcpy\n`);
				} else {
					if (elem_size === 8) {
						emit_asm(status, `str x2, [x19, x1, lsl #3]\n`);
					} else if (elem_size === 1) {
						emit_asm(status, `strb w2, [x19, x1]\n`);
					} else if (elem_size === 2) {
						emit_asm(status, `strh w2, [x19, x1, lsl #1]\n`);
					} else if (elem_size === 4) {
						emit_asm(status, `str w2, [x19, x1, lsl #2]\n`);
					} else {
						emit_asm(status, `mov x3, #${elem_size}\n`);
						emit_asm(status, `mul x1, x1, x3\n`);
						emit_asm(status, `str x2, [x19, x1]\n`);
					}
				}
			}
			emit_asm(status, `ldr x19, [sp], #16\n`);
			return;
		}
	}

	// Inline Buffer.load_int/store_int/load/store/load_float/store_float
	// to direct strided loads/stores, bypassing the inline-method expansion
	// overhead (self save/restore + x19 save/restore = ~5 extra instructions
	// per access). This is the single biggest codegen win for array-heavy
	// benchmarks (nsieve, knucleotide, spectral-norm, lru).
	//
	// Match both the generic name ("Buffer") and monomorphized names
	// ("Buffer_int", "Buffer_uint32", ...): a `Buffer<T>` field's resolved
	// type is the specialized struct, so checking only "Buffer" would miss
	// every `Buffer<int>` access and emit a `bl Buffer_int_load_int` call
	// instead of an inlined strided load (a major slowdown for BigInt).
	if (target_type.name === "Buffer" || target_type.name.startsWith("Buffer_")) {
		const method = access_func.name;

		// Invalidate data-pointer cache when a resize/alloc method is called
		// on a Buffer — realloc may mv the data pointer, making any cached
		// value in a callee-saved register stale.
		const resize_methods = new Set([
			"grow_int",
			"grow_u32",
			"grow",
			"grow_float",
			"alloc_int",
			"alloc_u32",
			"alloc",
			"alloc_unset",
			"alloc_float",
		]);
		if (resize_methods.has(method) && status.buffer_data_cache) {
			const t = node.target;
			let key: string | null = null;
			if (t.node_type === "value") {
				key = (t as ValueNode).value;
			} else if (
				t.node_type === "access" &&
				(t as AccessNode).access.node_type === "access_field"
			) {
				const inner = t as AccessNode;
				if (inner.target.node_type === "value") {
					key = `${(inner.target as ValueNode).value}.${(inner.access as AccessFieldNode).name}`;
				}
			}
			if (key) status.buffer_data_cache.delete(key);
		}

		const buffer_load_methods = new Set(["load_int", "load_u32", "load_float"]);
		const buffer_store_methods = new Set(["store_int", "store_u32", "store_float", "store_or_int"]);
		const is_buf_load = buffer_load_methods.has(method);
		const is_buf_store = buffer_store_methods.has(method);

		if (is_buf_load || is_buf_store) {
			// Element size: load_u32/store_u32 = 4 bytes (uint32),
			// load_int/store_int/load_float/store_float/store_or_int = 8 bytes
			// (long/double). store_or_int treats data as long* (8-byte stride,
			// see Buffer.nm).
			const elem_bytes = method === "load_u32" || method === "store_u32" ? 4 : 8;
			const shift = elem_bytes === 8 ? 3 : 2;
			const is_float = method === "load_float" || method === "store_float";

			if (is_buf_load) {
				// Base-folded addressing (ASM_PLAN_6 tranche 3): a folded
				// receiver pin replaces BOTH the index staging and the data
				// derivation — the access indexes the preloaded fold
				// register with the bare induction.
				let data_reg: string;
				const folded =
					!is_float && elem_bytes === 8 && access_func.params.length > 0
						? lookup_buffer_fold(node.target, access_func.params[0], status)
						: null;
				let load_index_reg = "x1";
				if (folded) {
					load_index_reg = folded.var_reg;
					data_reg = folded.reg;
				} else {
					if (access_func.params.length > 0) {
						load_index_reg = staged_index_reg(access_func.params[0], status);
					}
					data_reg = staged_data_reg(node.target, buffer_cache_key(node.target), status, () =>
						get_buffer_data_ptr(node.target, status),
					);
				}
				// Strided load
				if (is_float) {
					// `load_float` leaves its result in d0. The default Nomen calling
					// convention routes every value through x0, so for ordinary
					// consumers (assignments, function args, comparisons, statement-
					// level expressions) we must emit `fmov x0, d0`. Only when the
					// immediate caller is `build_float_operand` requesting the d0
					// fast path (`status.float_result_in_d0 == true`) can we leave
					// the result in d0 and consume the flag — otherwise the caller
					// would read a stale x0 (e.g. the index register) and silently
					// produce `nan`, which was the pre-existing spectral-norm bug.
					const caller_wants_d0 = status.float_result_in_d0 ?? false;
					status.float_result_in_d0 = false;
					emit_asm(status, `ldr d0, [${data_reg}, ${load_index_reg}, lsl #${shift}]\n`);
					if (!caller_wants_d0) {
						emit_asm(status, `fmov x0, d0\n`);
					}
				} else if (elem_bytes === 8) {
					emit_asm(status, `ldr x0, [${data_reg}, ${load_index_reg}, lsl #3]\n`);
				} else {
					emit_asm(status, `ldr w0, [${data_reg}, ${load_index_reg}, lsl #2]\n`);
				}
			} else {
				// Store: evaluate value (→x2), index (→x1) — value first so a
				// simple index eval can't clobber it. A COMPOUND index build
				// does use x0/x1/x2 as scratch, though (observed: rx_set_bit's
				// `cls * 4 + (code >> 6)` index left its last temp in x2, and
				// the store wrote the index fragment over the value) — spill
				// the value across index/data staging for that case.
				// Access staging (ASM_PLAN_3 tranche L) forwards a `_param_N`
				// value temp's tree at the read — a no-op int cast unwraps so
				// a promoted source moves straight to x2.
				const value_forwarded = forwarded_param_tree(access_func.params[1], status);
				const value_node = value_forwarded
					? unwrap_noop_int_cast(value_forwarded)
					: access_func.params[1];
				build_operand(value_node, "x2", status);
				ensure_newline(status);
				// Base-folded addressing (ASM_PLAN_6 tranche 3): a folded
				// receiver pin replaces the index staging and the data
				// derivation — the value (already staged in x2) stores
				// straight off the fold register with the bare induction.
				const store_folded =
					!is_float && elem_bytes === 8 && method === "store_int" && access_func.params.length > 0
						? lookup_buffer_fold(node.target, access_func.params[0], status)
						: null;
				// The index the staging layer will actually build (same
				// forwarding it consults), and whether building it needs
				// scratch registers beyond x1.
				const idx_forwarded = forwarded_param_tree(access_func.params[0], status);
				const idx_effective = idx_forwarded ?? access_func.params[0];
				const index_is_simple =
					idx_effective.node_type === "value" &&
					(is_int_literal((idx_effective as ValueNode).value) ||
						/^[\w.]+$/.test((idx_effective as ValueNode).value));
				const spill_value = !store_folded && !index_is_simple;
				if (spill_value) {
					emit_asm(status, `str x2, [sp, #-16]!\n`);
				}
				let store_index_reg = "x1";
				if (store_folded) {
					store_index_reg = store_folded.var_reg;
				} else {
					store_index_reg = staged_index_reg(access_func.params[0], status);
				}
				// Get data pointer (cached, pinned, or freshly loaded)
				const data_reg = store_folded
					? store_folded.reg
					: staged_data_reg(node.target, buffer_cache_key(node.target), status, () =>
							get_buffer_data_ptr(node.target, status),
						);
				if (spill_value) {
					emit_asm(status, `ldr x2, [sp], #16\n`);
				}
				// Strided store
				if (method === "store_or_int") {
					if (elem_bytes === 8) {
						emit_asm(status, `ldr x0, [${data_reg}, ${store_index_reg}, lsl #3]\n`);
						emit_asm(status, `orr x2, x0, x2\n`);
						emit_asm(status, `str x2, [${data_reg}, ${store_index_reg}, lsl #3]\n`);
					} else {
						emit_asm(status, `ldr w0, [${data_reg}, ${store_index_reg}, lsl #2]\n`);
						emit_asm(status, `orr w2, w0, w2\n`);
						emit_asm(status, `str w2, [${data_reg}, ${store_index_reg}, lsl #2]\n`);
					}
				} else if (is_float) {
					// The value was built via build_node and moved to x2 as a raw
					// 64-bit bit pattern (the default convention). Store from x2 —
					// NOT d0, which holds whatever stale float a prior op left
					// behind. (Pre-existing latent bug masked by d0 usually
					// happening to still hold the right value.)
					emit_asm(status, `str x2, [${data_reg}, ${store_index_reg}, lsl #${shift}]\n`);
				} else if (elem_bytes === 8) {
					emit_asm(status, `str x2, [${data_reg}, ${store_index_reg}, lsl #3]\n`);
				} else {
					emit_asm(status, `str w2, [${data_reg}, ${store_index_reg}, lsl #2]\n`);
				}
			}
			return;
		}
	}

	let mono_struct_name = target_type.is_array
		? "Array_" + target_type.name
		: mono_type_name(target_type);
	// Static calls on a generic type without explicit type args (e.g.
	// `Array.with(0, n)`) resolve to the generic name (`Array`), for which no
	// monomorphized struct exists. The struct that OWNS the checker-resolved
	// method is the call site's monomorphization (e.g. `Array_int`) — the
	// name-prefix scan fallback cannot tell several element monos apart and
	// would emit one mono's label for every `Array.with` call in the program.
	if (
		!access_func.mangled_name &&
		mono_struct_name &&
		!status.structs.find((s) => s.name === mono_struct_name && !s.is_generic)
	) {
		const owner = access_func.resolved_function
			? status.structs.find(
					(s) => !s.is_generic && s.functions.includes(access_func.resolved_function!),
				)
			: undefined;
		if (owner) {
			mono_struct_name = owner.name;
		} else {
			const specialized = status.structs.find(
				(s) =>
					s.name.startsWith(mono_struct_name + "_") &&
					!s.is_generic &&
					s.functions.find((f) => f.name === access_func.name),
			);
			if (specialized) mono_struct_name = specialized.name;
		}
	}
	const method_name =
		access_func.mangled_name || `${mono_struct_name}_${access_func.name.replace(/#/g, "")}`;

	// A `ref self` method (e.g. string.set) receives the caller's slot BY
	// ADDRESS — the same convention the plain-function ref-param path uses —
	// so the callee can write back through it. Simple-type receivers must
	// therefore skip the usual "pass the value" load.
	const method_self_is_ref = !!status.structs
		.find((s) => s.name === mono_struct_name && !s.is_generic)
		?.functions.find((f) => f.name === access_func.name)
		?.params?.some((p) => p.is_self_param && (p.is_ref || p.type?.is_ref));
	// The concrete callee (struct method, else the trait method a trait-typed
	// receiver would dispatch to) — signature source for the inline-lambda
	// argument scan below.
	const access_callee_method =
		status.structs
			.find((s) => s.name === mono_struct_name && !s.is_generic)
			?.functions.find((f) => f.name === access_func.name) ??
		status.traits
			.find((t) => t.name === target_type.name)
			?.functions.find((f) => f.name === access_func.name);
	// A call with a variadic pack (`Task.race(a, b)`, `log.info(text, …pairs)`)
	// is a plain call of the method's label, with the receiver as its first
	// argument: the free-call path packs the arguments.
	if (
		access_func.variadic_param_index !== undefined &&
		access_callee_method?.node_type === "func"
	) {
		const call = Object.assign(
			Object.create(Object.getPrototypeOf(access_func)),
			access_func,
		) as FunctionCallNode;
		call.node_type = "func_call";
		call.name = method_name;
		const callee = Object.assign(
			Object.create(Object.getPrototypeOf(access_callee_method)),
			access_callee_method,
			{ label_name: method_name },
		) as FunctionNode;
		call.resolved_function = callee;
		if (!access_func.is_static) {
			const shift = (indices?: number[]): number[] | undefined => indices?.map((i) => i + 1);
			call.params = [node.target, ...access_func.params];
			call.variadic_param_index = access_func.variadic_param_index + 1;
			call.ref_param_indices = shift(access_func.ref_param_indices);
			call.view_param_indices = shift(access_func.view_param_indices);
			call.nullable_param_indices = shift(access_func.nullable_param_indices);
			if (method_self_is_ref) call.ref_param_indices = [0, ...(call.ref_param_indices ?? [])];
			callee.params = access_callee_method.params.map((p) =>
				p.is_self_param
					? Object.assign(Object.create(Object.getPrototypeOf(p)), p, { is_self_param: false })
					: p,
			);
		}
		build_function_call_node(call, status);
		return;
	}
	const access_callee_params = access_callee_method?.params?.filter((p) => !p.is_self_param);
	// The fixed-array argument convention also needs the signature of an
	// inherited trait DEFAULT body (the struct has no own method).
	const fixed_arg_callee_params =
		access_callee_params ??
		status.structs
			.find((s) => s.name === mono_struct_name && !s.is_generic)
			?.traits.map((t) =>
				status.traits
					.find((tr) => tr.name === t)
					?.functions.find((f) => f.name === access_func.name && f.has_body),
			)
			.find((f) => f)
			?.params?.filter((p) => !p.is_self_param);

	// Check if method returns a struct. A `view T` return is a (ptr, len) pair
	// in x0/x1, not a sret struct — exclude views even when T is a struct.
	// An ARRAY-typed return (`out Array<T>`, e.g. `with`/`add`/`mul`) is a
	// heap buffer POINTER in x0, never an sret struct — even when the element
	// T is itself a struct (the element name would otherwise match below).
	// An enum-with-data return uses sret like a struct (see build_function_node).
	// The declared callee return type is the authoritative shape: a
	// monomorphized generic call's `access_func.type` is often UNSET (the
	// checker doesn't re-stamp the access node after mono), so keying on it
	// alone missed e.g. `List<string>.copy()` — the callee still used the x8
	// sret ABI (build_function_node mono-resolves its return type), but the
	// caller never pointed x8 at a live buffer, so the callee's sret store hit
	// a wild address (EXC_BAD_ACCESS in a compiler-generated loop epilogue).
	// Mono-resolve the callee's return type exactly like build_function_node.
	// A row-keyed nested call (`g.at_or_null(i)`) returns the ROW pointer;
	// `access_callee_method` is the leaf mono's (`int?`).
	const method_ret_type = access_func.returns_row
		? access_func.type
		: (access_callee_method?.return_type ?? access_func.type);
	const resolved_ret_type = resolve_mono_type(method_ret_type, status);
	const ret_type_name = resolved_ret_type.name || access_func.type.name;
	const return_struct =
		!access_func.type.is_view &&
		!access_func.type.is_array &&
		!resolved_ret_type.is_view &&
		!resolved_ret_type.is_array &&
		// A `ptr T` return is a bare machine word in x0 — the element-borrow
		// primitive's shape (docs/HANDLERS.md Stage 4) — never an sret struct.
		!resolved_ret_type.is_pointer &&
		!access_func.type.is_pointer &&
		(!!status.structs.find((s) => s.name === ret_type_name && !s.is_simple_type && !s.is_class) ||
			get_enum_sret_size(ret_type_name, status) !== undefined);
	if (process.env.NOMEN_DBG_SRET)
		require("node:fs").appendFileSync(
			"/var/folders/j7/hblq8b2n0t5258cz04tslkg80000gp/T/opencode/nom_asm/dbg.log",
			`access method=${method_name} ret=${access_func.type.name} mono=${mono_struct_name} return_struct=${return_struct}\n`,
		);
	// A nullable SCALAR method return (`out int?`) also rides the x8 sret
	// buffer (value + flag word) — a single x0 return cannot carry the flag.
	// Use the declared method return type (the inner `access_func.type` may
	// drop `is_nullable`).
	const nullable_scalar_ret =
		is_nullable_scalar_type(method_ret_type, status) && !method_ret_type.is_ref;
	// A nullable ENUM-with-data return rides the same sret-plus-flag shape:
	// the tag+payload blob at +0, the companion flag word after the blob.
	const nullable_enum_ret =
		!!method_ret_type.is_nullable &&
		get_enum_sret_size(method_ret_type.name, status) !== undefined &&
		!method_ret_type.is_ref;

	let temp_addr = "";
	let temp_offset = 0;
	if (return_struct || nullable_scalar_ret || nullable_enum_ret) {
		temp_addr = `_access_temp_${access_temp_counter++}`;
		// The temp must hold the FULL result blob: an enum-with-data return
		// is not a struct, so get_struct_size answers the 8-byte default for
		// an enum name — the callee's sret copy (tag + payload) then runs
		// past the slot into the frame's saved-register area (List<mv-enum>
		// .pop's inline move memcpy'd 32 bytes into an 8-byte slot, clobbering
		// x19/x29 on return → SIGSEGV in the caller). get_enum_sret_size
		// answers the real tag+payload size. A NULLABLE return additionally
		// carries the companion flag word after the blob (+8 for scalars,
		// +blob for enums — the callee writes it through x8).
		const enum_blob =
			get_enum_sret_size(ret_type_name, status) ?? get_struct_size(ret_type_name, status);
		// A nullable STRUCT return also writes its flag word past the blob.
		const nullable_struct_ret = !!return_struct && is_nullable_struct_type(method_ret_type, status);
		const slot = status.method_result_slot;
		if (slot?.call === access_func && !nullable_scalar_ret && !nullable_enum_ret) {
			temp_offset = slot.offset;
			slot.used = true;
		} else {
			temp_offset = allocate_stack_space(
				status,
				nullable_scalar_ret
					? 16
					: nullable_enum_ret || nullable_struct_ret
						? enum_blob + 8
						: enum_blob,
			);
		}
		status.stack_offsets!.set(temp_addr, temp_offset);
		if (nullable_scalar_ret) {
			status.stack_offsets!.set(has_flag_name(temp_addr), temp_offset + 8);
		}
		if (nullable_enum_ret) {
			status.stack_offsets!.set(has_flag_name(temp_addr), temp_offset + enum_blob);
		}
		emit_asm(status, `add x8, x29, #${temp_offset}\n`);
	}
	// x8 is caller-saved: building the receiver or an argument may itself make a
	// call (`text.to_string().split(...)` runs `string_copy` first), which leaves
	// x8 pointing anywhere. Point it at the result temp again right before the call.
	const reload_sret_x8 = (): void => {
		if (temp_addr) emit_asm(status, `add x8, x29, #${temp_offset}\n`);
	};

	// A fat-STRING receiver is a (ptr, len) value: build it into the x0/x1
	// pair and start argument registers at slot 2 (the pair occupies slots
	// 0 and 1). This early path bypasses the struct-oriented receiver logic
	// below — string receivers are simple values (locals, params, fields,
	// call results).
	const receiver_is_string =
		!access_func.is_static &&
		target_type?.name === "string" &&
		// A `view string` receiver rides the SAME (ptr, len) pair ABI as an
		// owned string — the pair path below builds it into x0/x1 either
		// way. Excluding views here collapsed the pair to one slot (the
		// length was dropped and every following arg shifted down a
		// register), silently corrupting e.g. `view.slice(s, e)` calls.
		// A string ARRAY (`string[N]` / heap `Array<string>`) is typed
		// name="string" but its methods take ONE pointer slot (first-element
		// convention), not the fat pair.
		!target_type.is_array &&
		// A `ref self` method (string.set) takes &slot — one pointer, not
		// the fat pair.
		!method_self_is_ref;
	let frees_string_receiver = false;
	// A consuming `mv out string` call (`string_to_string`, the identity
	// until the signature flipped to a real strdup) receives a COPY of the
	// receiver's storage. When that receiver is itself a temporary OWNING
	// allocation (`f().to_string()`, `(a + b).to_string()`), the original
	// temp must be freed once the callee has copied it — mirroring the C
	// backend's statement-expression. Bare vars/fields/literals are NOT
	// freed (their owner outlives the call); borrow-returning callees are
	// excluded too.
	if (receiver_is_string) {
		// Build the receiver pair, tracking whether it produced an OWNING
		// heap temp (`f(...)`, a concat, a mv-out call). Reset-first mirrors
		// emit_string_length: the flag reflects exactly this expression.
		status.last_result_is_heap = false;
		build_node(node.target, status);
		ensure_newline(status);
		// An OWNED receiver temp must be freed once the call has consumed it —
		// no string method frees or consumes its by-value self pair, and the
		// caller owns the temp (a heap-returning call result, a concat, a
		// materialized view copy), so the free belongs at the call site for
		// EVERY string method, not just the consuming string_to_string (the
		// old narrow gate left `f().to_lowercase()` /
		// `list.at_or_panic(0).to_lowercase()` temps leaking). Bare
		// vars/fields/literals and borrow-returning receiver calls leave the
		// flag false and are never freed.
		frees_string_receiver = status.last_result_is_heap;
		status.last_result_is_heap = false;
		// Pair now in x0/x1. Save both halves across argument evaluation.
		emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
	}
	// Null-preserving `.copy()` on a `string?` receiver (the checker stamps
	// the result `string?`): null in → null out. The ordinary call would
	// strdup/malloc a null receiver into a non-null empty string — guard the
	// call on the ptr half and yield a zero pair for null. `copy` takes no
	// args, so the whole call lowers here; the receiver pair is on the stack
	// (pushed above).
	if (
		receiver_is_string &&
		target_type?.is_nullable &&
		access_func.name === "copy" &&
		access_func.params.length === 0
	) {
		emit_asm(status, `ldp x0, x1, [sp], #16\n`);
		// When the receiver was an owned temp, park its ptr half for the
		// post-call free (same contract as the generic string-receiver path).
		if (frees_string_receiver) {
			emit_asm(status, `str x0, [sp, #-16]!\n`);
		}
		const ncp_id = (status.label_counter = (status.label_counter ?? 0) + 1);
		emit_asm(status, `cbz x0, .Lncp_${ncp_id}_null\n`);
		reload_sret_x8();
		emit_asm(status, `bl ${method_name}\n`);
		emit_asm(status, `b .Lncp_${ncp_id}_done\n`);
		emit_asm(status, `.Lncp_${ncp_id}_null:\n`);
		emit_asm(status, `mov x0, #0\n`);
		emit_asm(status, `mov x1, #0\n`);
		emit_asm(status, `.Lncp_${ncp_id}_done:\n`);
		if (frees_string_receiver) {
			// Free the parked receiver temp's ptr, preserving the result pair.
			emit_asm(status, `str x0, [sp, #-16]!\n`);
			emit_asm(status, `str x1, [sp, #-16]!\n`);
			emit_asm(status, `ldr x0, [sp, #32]\n`);
			emit_free(status);
			emit_asm(status, `ldr x1, [sp], #16\n`);
			emit_asm(status, `ldr x0, [sp], #16\n`);
			emit_asm(status, `add sp, sp, #16\n`);
		}
		status.last_result_is_heap = true;
		ensure_newline(status);
		return;
	}

	// Deferred self (ASM_PLAN_2 tranche H — call-site operand-home
	// marshalling): a receiver whose value already lives in a CALLEE-SAVED
	// register (param x19-x28) needs no push/pop round-trip — a callee-saved
	// register survives every argument evaluation (calls inside arguments
	// clobber caller-saved x0-x18 only), so the `mov x0, <reg>` defers to
	// just before the bl. The code string is captured at receiver-resolution
	// time and emitted after the argument loop.
	let deferred_self_code: string | null = null;
	// Deferred leaf arguments: a scalar leaf (literal / variable read with a
	// single-instruction materialization) can be built DIRECTLY into its slot
	// register after every evaluation — no `build_node → x0 → mov xN, x0`
	// shuffle. A named leaf defers only when every sibling argument is
	// call-free: deferral moves the read past the siblings' evaluation, and a
	// call could (through an inline expansion) mutate an observable value.
	const deferred_args: { param: BaseNode; slot: number }[] = [];

	if (!access_func.is_static && !receiver_is_string) {
		// Instance method: load target into x0 (self)
		// For simple types, pass value; for structs/traits, pass address.
		// A trait-typed receiver is treated like a struct: its concrete storage
		// (local) is addressed, and a trait param (saved in a callee-saved reg)
		// already holds the struct pointer — either way x0 ends up pointing at
		// the struct whose vtable lives at offset 0.
		const target_is_simple =
			!status.structs.find((s) => s.name === target_type.name && !s.is_simple_type) &&
			!status.traits.find((t) => t.name === target_type.name);
		if (node.target.node_type === "value") {
			const name = (node.target as ValueNode).value;
			const paramReg = get_param_reg(name, status);
			const is_literal_value =
				// (An exponent form too: `1e20`, `1.5e3`.)
				/^(\+|-)?\d+(\.\d+)?([eE](\+|-)?\d+)?$/.test(name) || name === "true" || name === "false";
			if (paramReg) {
				// Callee-saved param registers survive argument evaluation —
				// defer the self load past the arg loop (no push/pop).
				if (paramReg !== "x0" && /^x(?:19|2[0-8])$/.test(paramReg)) {
					deferred_self_code = `mov x0, ${paramReg}\n`;
				} else if (paramReg !== "x0") {
					emit_asm(status, `mov x0, ${paramReg}\n`);
				}
			} else if (is_literal_value || (name.startsWith("'") && name.endsWith("'"))) {
				build_node(node.target, status);
				ensure_newline(status);
			} else {
				const has_stack_offset = status.stack_offsets?.has(name);
				if (is_local_ref_var(name, status)) {
					emit_deref_var_address(status, "x0", name);
				} else {
					emit_var_address(status, "x0", name);
				}
				// Heap-allocated arrays store a heap pointer with an 8-byte length prefix.
				// Function array params store a pointer to raw data (no prefix).
				if (
					target_type.is_array &&
					status.heap_array_vars?.has(name) &&
					!is_local_ref_var(name, status)
				) {
					emit_asm(status, `ldr x0, [x0]\n`);
					emit_asm(status, `add x0, x0, #8\n`);
				} else if (
					target_type.is_array &&
					(status.function_array_params?.has(name) || status.function_variadic_params?.has(name)) &&
					!is_local_ref_var(name, status)
				) {
					emit_asm(status, `ldr x0, [x0]\n`);
				} else if (
					target_is_simple &&
					!target_type.is_array &&
					(target_type.name !== "string" || has_stack_offset) &&
					// A `ref self` method receives &slot: keep the address
					// emit_var_address produced instead of loading the value.
					!method_self_is_ref &&
					// A ref-scalar receiver resolved through emit_deref_var_address
					// above: x0 holds &caller-storage. A method that does not take
					// `ref self` wants the VALUE — one more dereference. (String
					// receivers rebuild the fat (ptr, len) pair elsewhere; struct /
					// trait / class receivers pass addresses and never reach this
					// simple-type branch.)
					(!is_local_ref_var(name, status) || target_type.name !== "string")
				) {
					const size = aarch64_size(target_type.name);
					const signed = is_signed_type(target_type.name);
					if (size === 1) {
						emit_asm(status, signed ? `ldrsb x0, [x0]\n` : `ldrb w0, [x0]\n`);
					} else if (size === 2) {
						emit_asm(status, signed ? `ldrsh x0, [x0]\n` : `ldrh w0, [x0]\n`);
					} else if (size === 4) {
						emit_asm(status, signed ? `ldrsw x0, [x0]\n` : `ldr w0, [x0]\n`);
					} else {
						emit_asm(status, `ldr x0, [x0]\n`);
					}
				}
			}
		} else if (inline_array_field_length(node.target, target_type, status) !== undefined) {
			emit_inline_array_field_receiver(
				node.target as AccessNode,
				target_type,
				access_func.name,
				status,
			);
		} else if (
			// A heap `Array<T>` field takes the address path too: its element
			// name can be simple (`Array<string>`), and a value load of the
			// field would read a string-typed field as a (ptr, len) pair.
			(!target_is_simple || (target_type.is_array && target_type.is_array_heap)) &&
			node.target.node_type === "access"
		) {
			const access_target = node.target as AccessNode;
			if (access_target.access.node_type === "access_field") {
				// A trait-declared field: the object is the conformer
				// instance, and the field's offset comes from its vtable.
				const recv_object_trait = trait_of_target(
					type_from_value_node(access_target.target),
					status,
				);
				if (
					!chain_is_pure_fields(access_target) ||
					access_chain_crosses_class(access_target, status) ||
					recv_object_trait ||
					chain_has_trait_hop(access_target, status)
				) {
					// The receiver chain crosses a class-typed hop (the base is a
					// class pointer, or an intermediate field is one) — the
					// summed-offset-from-root address would skip the pointer
					// dereference. Build the OBJECT (each pointer hop loads its
					// pointer), then add THIS field's offset. Building the full
					// field access instead is not address-stable across base
					// shapes: a call-rooted base (`s.get().children`) LOADS the
					// field value — passing it to a `ref self` method mutates a
					// copy (see FOLLOWUP.md "mutating method on a call-chained
					// field receiver").
					const object_type = type_from_value_node(access_target.target);
					const field_offset = get_field_offset(
						object_type?.name || "",
						(access_target.access as AccessFieldNode).name,
						status,
					);
					build_node(access_target.target, status);
					ensure_newline(status);
					if (recv_object_trait) {
						emit_trait_field_offset_add(
							status,
							recv_object_trait,
							(access_target.access as AccessFieldNode).name,
						);
					} else if (field_offset > 0) {
						emit_asm(status, `add x0, x0, #${field_offset}\n`);
					}
				} else {
					const offset = compute_field_offset(access_target, status);
					const base = get_base_target(access_target);
					if (base.node_type === "value") {
						const name = (base as ValueNode).value;
						const paramReg = get_param_reg(name, status);
						if (paramReg) {
							if (paramReg !== "x0") {
								emit_asm(status, `mov x0, ${paramReg}\n`);
							}
						} else if (is_local_ref_var(name, status)) {
							emit_deref_var_address(status, "x0", name);
						} else {
							emit_var_address(status, "x0", name);
						}
					} else {
						build_node(base, status);
						ensure_newline(status);
					}
					if (offset > 0) {
						emit_asm(status, `add x0, x0, #${offset}\n`);
					}
				}
				// A heap `Array<T>` field holds a POINTER to the heap buffer
				// (length at [0], data at [8]). The array methods expect the
				// DATA pointer, so dereference and skip the length prefix.
				if (target_type.is_array && target_type.is_array_heap) {
					emit_asm(status, `ldr x0, [x0]\n`);
					emit_asm(status, `add x0, x0, #8\n`);
				}
				// A trait-typed field holds a boxed handle (B5): the receiver
				// is the instance it points at, not the field's address.
				if (
					!target_type.is_ref &&
					!target_type.is_array &&
					status.traits.some((t) => t.name === target_type.name)
				) {
					emit_asm(status, `ldr x0, [x0]\n`);
				}
			} else {
				build_node(node.target, status);
				ensure_newline(status);
				if (is_nested_row_read(node.target)) emit_asm(status, `add x0, x0, #8\n`);
			}
		} else {
			build_node(node.target, status);
			ensure_newline(status);
			// A heap `Array<T>` value built by build_node (e.g. a field load
			// `obj.items` → the buffer BASE pointer, or a call result) must be
			// advanced to the DATA pointer the array methods expect (length at
			// [base], data at [base+8]). A row read from a nested array
			// (`g.at(1)`) is a row buffer's base pointer too.
			if ((target_type.is_array && target_type.is_array_heap) || is_nested_row_read(node.target)) {
				emit_asm(status, `add x0, x0, #8\n`);
			}
		}
	}

	// An inline fixed-size array FIELD (`h.xs.copy()`) has no length word
	// at [data - 8] — the word before it is the previous field (or the
	// vtable) — so x0 (the field's address) is not a valid array receiver.
	// Copy the elements into a frame slot behind a length word and hand the
	// method that; copied back after the call (the C backend's
	// array_receiver_wrap does the same).
	const field_wrap = inline_array_field_wrap(node, target_type, method_self_is_ref, status);

	// Trait dispatch with a non-value receiver re-evaluates the receiver in
	// the dispatch prologue (for the vtable lookup) AFTER argument
	// evaluation — clobbering the arg registers and double-running side
	// effects (`rules.pop().name()` both crashed and popped twice). Spill the
	// receiver to a dedicated slot here; the prologue restores from it
	// instead of rebuilding. (String-pair receivers use their own restore
	// path and are excluded.)
	const trait_target_for_recv = status.traits.find((t) => t.name === target_type.name);
	const will_trait_dispatch =
		!!trait_target_for_recv &&
		!!trait_target_for_recv.functions.find((f) => f.name === access_func.name);
	let trait_recv_slot: number | undefined;
	if (will_trait_dispatch && node.target.node_type !== "value" && !receiver_is_string) {
		trait_recv_slot = allocate_stack_space(status, 8, 8);
		emit_asm(status, `str x0, [x29, #${trait_recv_slot}]\n`);
	}

	// A chained spawn-class construction receiver (`Thread(fn(args)).start()`)
	// is a TEMPORARY instance — park the pointer so it can be freed once the
	// call has transferred its handles (ASYNC.md: the old
	// build_thread_start / build_thread_detach temp free, keyed on the
	// construction flags).
	const ctor_temp_node =
		node.target.node_type === "func_call"
			? (node.target as unknown as {
					is_thread_ctor?: boolean;
					is_fiber_ctor?: boolean;
					is_awaitable_ctor?: boolean;
				})
			: undefined;
	const ctor_temp_receiver = !!(
		ctor_temp_node &&
		(ctor_temp_node.is_thread_ctor ||
			ctor_temp_node.is_fiber_ctor ||
			ctor_temp_node.is_awaitable_ctor)
	);
	let ctor_recv_slot: number | undefined;
	if (ctor_temp_receiver && !access_func.is_static && !receiver_is_string) {
		ctor_recv_slot = allocate_stack_space(status, 8, 8);
		emit_asm(status, `str x0, [x29, #${ctor_recv_slot}]\n`);
	}

	const raw_needs_self =
		!access_func.is_static && access_func.params.length > 0 && !receiver_is_string;
	// Self-marshal elision (ASM_PLAN_2 tranche F): a raw-only inline
	// method whose body never reads self (no x19, x0 only as a
	// write-destination) needs neither the self spill, its restore, nor a
	// receiver in x0 — the args evaluate freely and the body's result
	// lands in x0 directly (BigInt mul_wide_hi/get_at/set_at/div128).
	const inline_struct0 = status.structs.find((s) => s.name === mono_struct_name);
	const inline_func0 = inline_struct0?.functions.find(
		(f) =>
			f.is_inline &&
			f.name === access_func.name &&
			(access_func.mangled_name
				? mangled_label(f, mono_struct_name) === access_func.mangled_name
				: true),
	);
	const elide_self_save = raw_needs_self && !!inline_func0 && naked_inline_skips_self(inline_func0);
	const needs_self_save = raw_needs_self && !elide_self_save && !deferred_self_code;
	if (needs_self_save) {
		emit_asm(status, `str x0, [sp, #-16]!\n`);
	}

	// Evaluate params. For an instance method, x0 holds self (saved above)
	// and args go in x1..x7; for a static method args go in x0..x7. Args past
	// slot 7 arrive in the caller's outgoing stack area.
	// A `view T` param (view_param_indices) occupies TWO consecutive register
	// slots — the (ptr, len) pair — so an arg's slot is its declaration
	// position PLUS one per view param declared before it.
	// For an instance method, x0 holds self (restored after arg evaluation);
	// args start at slot 1. A fat-string receiver's pair occupies slots 0-1,
	// so args start at slot 2.
	const start_reg = access_func.is_static ? 0 : receiver_is_string ? 2 : 1;
	const view_arg_set = new Set(access_func.view_param_indices ?? []);
	// A fat `string` ARGUMENT consumes TWO consecutive slots — the (ptr,
	// len) pair — matching the callee prologue's pair spilling. Detection is
	// by the ARGUMENT's static type (a string-typed expression always rides
	// the pair ABI, even when the callee signature is still generic, e.g.
	// Map<string,int>'s `TK key`). `ref` args pass &slot — one pointer, not
	// a pair.
	const string_arg_set = new Set<number>();
	for (let i = 0; i < access_func.params.length; i++) {
		if ((access_func.ref_param_indices ?? []).includes(i)) continue;
		if (arg_is_string(access_func.params[i])) {
			string_arg_set.add(i);
		}
	}
	// A nullable SCALAR method parameter (`int? p`) also consumes TWO slots —
	// the (value, flag) pair — matching the callee prologue's pair spilling.
	// Detection is by the resolved callee param type, falling back to the
	// argument's static type (a bare `int?` arg rides the pair ABI).
	const nullable_scalar_arg_set = new Set<number>();
	for (let i = 0; i < access_func.params.length; i++) {
		if ((access_func.ref_param_indices ?? []).includes(i)) continue;
		const cp = access_callee_params?.[i];
		if (
			(cp && is_nullable_scalar_type(cp.type, status)) ||
			is_nullable_scalar_type((access_func.params[i] as any).type, status)
		) {
			nullable_scalar_arg_set.add(i);
		}
	}
	const arg_slot: number[] = [];
	let total_arg_slots = 0;
	for (let i = 0; i < access_func.params.length; i++) {
		arg_slot.push(total_arg_slots);
		total_arg_slots +=
			view_arg_set.has(i) || string_arg_set.has(i) || nullable_scalar_arg_set.has(i) ? 2 : 1;
	}
	// Leaf-argument deferrability (tranche H): a scalar leaf whose
	// materialization is a single build_operand instruction can defer to the
	// post-evaluation stage. Call-free siblings gate named reads (a call in a
	// sibling argument could mutate an observable value through an inline
	// expansion — deferring the leaf's read past it would change semantics).
	const arg_call_free = access_func.params.map((p) => tree_is_call_free(p, status, new Set()));
	const arg_deferrable = (i: number): boolean => {
		if (start_reg + arg_slot[i] >= NUM_REG_ARGS) return false;
		const param = access_func.params[i];
		if (param.node_type !== "value") return false;
		const raw = (param as ValueNode).value;
		if (typeof raw !== "string" || raw === "null") return false;
		const const_leaf = is_int_literal(raw) || raw === "true" || raw === "false";
		if (!const_leaf && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw)) return false;
		if (!const_leaf) {
			for (let j = 0; j < access_func.params.length; j++) {
				if (j !== i && !arg_call_free[j]) return false;
			}
		}
		return true;
	};
	const overflow_count = Math.max(0, total_arg_slots - (NUM_REG_ARGS - start_reg));
	// An INLINE capturing lambda argument to a func-typed (borrow) parameter
	// materializes a one-shot HEAP descriptor + env (CLOSURE.md) that the
	// callee never disposes — the call site owns them. The arg loop parks
	// each such descriptor in a dedicated frame slot; the slots are reclaimed
	// once the call has returned (after the outgoing-arg restore below).
	const lambda_arg_indices = new Set<number>();
	for (let i = 0; i < access_func.params.length; i++) {
		const p = access_func.params[i];
		if (p.node_type !== "func") continue;
		if (!(p as FunctionNode).captures?.length) continue;
		const cp = access_callee_params?.[i];
		if (!cp || !(cp.func_params || cp.func_return_type)) continue;
		lambda_arg_indices.add(i);
		mark_frame_closure_a64(p);
	}
	const lambda_arg_slots: number[] = [];
	// STRUCT_PLAN_3 B1 cutover: HEAP string-result args (a method's
	// uniformly-heap string return spilled as an argument) are owned by this
	// call site — their spill slots are freed once the callee has returned.
	const heap_string_arg_slots: number[] = [];
	// EVERY argument spills to a dedicated frame slot while the remaining
	// (right-to-left) arguments evaluate, and the slots reload into their
	// registers only after ALL evaluations: caller-saved registers cannot
	// hold a parked value across a later argument's build — any call in one
	// (a composed-const `+` chain, an operation, a nested call) clobbers it.
	// The allmark port's `Regex.find(COMPOSED, tail, ref m)` SIGSEGV'd
	// exactly this way: the ref address parked in x4 died inside the pattern
	// chain's string_add/_free calls before the bl. The area covers every
	// slot — pair halves, in-register args, and overflow slots — so the
	// in-loop spills, the late reloads, and the outgoing-area copy at the bl
	// all share one layout. (Pair halves used to spill separately; the
	// static arg-0 slot had its own spill too; both fold in here.)
	const arg_builds_in_loop = (i: number): boolean => {
		if (view_arg_set.has(i) || string_arg_set.has(i) || nullable_scalar_arg_set.has(i)) return true;
		if ((access_func.ref_param_indices ?? []).includes(i)) return true;
		// A pointer-slot fixed-array argument builds in the loop (see
		// emit_fixed_array_arg), so it needs the spill area.
		if (
			fixed_array_arg_kind(
				access_func.params[i],
				fixed_arg_callee_params?.[i]?.type,
				!!access_func.ref_param_indices?.includes(i),
				status,
				true,
			)
		) {
			return true;
		}
		// An array argument (`Array<Rec>`) is a pointer, whatever its element.
		const param_type = (access_func.params[i] as any).type?.is_array
			? ""
			: (access_func.params[i] as any).type?.name || "";
		if (is_struct_type(param_type, status) || is_enum_with_data_type(param_type, status)) {
			return true;
		}
		return !arg_deferrable(i);
	};
	const any_in_loop_arg = access_func.params.some((_, i) => arg_builds_in_loop(i));
	let arg_spill_base = 0;
	if (any_in_loop_arg) {
		arg_spill_base = allocate_stack_space(status, total_arg_slots * 8, 16);
	}
	const view_half_store = (j: number, half: 0 | 1): number =>
		arg_spill_base + (arg_slot[j] + half) * 8;
	// `ref` class PARAMS forwarded to a method's `ref` param: tracked so their
	// callee-saved registers can be reloaded from the caller's slot once the
	// call returns (the callee may have reassigned it).
	const ref_class_param_reload: string[] = [];
	// `ref` class LOCAL args passed by raw slot address: the callee may
	// reassign them (writing the new instance into the caller's slot), so the
	// scope-exit anchor slot is re-synced to the slot's current value after
	// the call.
	const ref_class_sync_names: string[] = [];
	for (let i = access_func.params.length - 1; i >= 0; i--) {
		const param = access_func.params[i];
		const is_ref_param = access_func.ref_param_indices?.includes(i);
		// An array argument (`Array<Rec>`) is a pointer, whatever its element.
		const param_type = (param as any).type?.is_array ? "" : (param as any).type?.name || "";
		// A nullable SCALAR method argument is a (value, flag) pair:
		// `null` → both zero; a bare nullable variable → its value + flag;
		// anything else → the value with flag = 1.
		if (nullable_scalar_arg_set.has(i)) {
			const arg = param;
			if (arg.node_type === "value" && (arg as ValueNode).value === "null") {
				emit_asm(status, `mov x0, #0\n`);
				emit_asm(status, `mov x1, #0\n`);
			} else if (
				arg.node_type === "value" &&
				is_nullable_scalar_type((arg as ValueNode).type, status)
			) {
				const vname = (arg as ValueNode).value;
				emit_var_load(status, "x0", vname, aarch64_size((arg as ValueNode).type!.name));
				emit_var_load(status, "x1", has_flag_name(vname), 8);
			} else {
				build_node(arg, status);
				ensure_newline(status);
				emit_asm(status, `mov x1, #1\n`);
			}
			emit_asm(status, `str x0, [x29, #${view_half_store(i, 0)}]\n`);
			emit_asm(status, `str x1, [x29, #${view_half_store(i, 1)}]\n`);
			continue;
		}
		// A `view string` argument: (ptr, len) pair in x0/x1 — a view VALUE
		// passes through, an owned string is wrapped with its strlen.
		if (view_arg_set.has(i)) {
			emit_view_string_arg(param, status);
			emit_asm(status, `str x0, [x29, #${view_half_store(i, 0)}]\n`);
			emit_asm(status, `str x1, [x29, #${view_half_store(i, 1)}]\n`);
			continue;
		}
		// A fat `string` argument is already the (ptr, len) pair in x0/x1 —
		// spill both halves like a view. A `null` literal (type rewritten to
		// the param's `string?` by the checker) zeroes BOTH halves: its build
		// leaves only x0 = 0, and x1 would carry garbage into the callee.
		// STRUCT_PLAN_3 B1 cutover: a HEAP string result arg (a method's
		// uniformly-heap return — see the bl/blr arms) is owned by this call
		// site: record the spill slot and free it after the callee returns.
		if (string_arg_set.has(i)) {
			// Reset-first: the flag reflects exactly THIS argument's build (a
			// literal/borrow arg leaves a stale true from an earlier sibling's
			// heap-result build, and recording it would free rodata).
			status.last_result_is_heap = false;
			if (param.node_type === "value" && (param as ValueNode).value === "null") {
				emit_asm(status, `mov x0, #0\n`);
				emit_asm(status, `mov x1, #0\n`);
			} else {
				build_node(param, status);
				ensure_newline(status);
				// D3 transfer: a `mv string` parameter receives OWNED bytes —
				// the callee frees the pair at its exit. A donor that does not
				// itself own heap — a rodata literal (with or without the `mv`
				// keyword), a literal-alias local, a borrow kept in a temp, a
				// bare string param — is materialized into an owned copy here.
				// A heap-recorded donor transfers as-is; its record drops in
				// the move_param walk below.
				const callee_mv_string = param_is_string_transfer(
					access_callee_method,
					access_callee_params?.[i],
				);
				if (callee_mv_string && !status.heap_strings?.has((param as ValueNode).value)) {
					emit_strdup(status);
					// The strdup is a bl — x8 is caller-saved, and this call
					// may be an sret destination preset (a declaration's
					// struct-return buffer or the in-place splice's slot).
					// Re-establish it before the call goes out.
					if (status.call_x8_preset) {
						if (status.struct_return_buffer_var) {
							emit_var_address(status, "x8", status.struct_return_buffer_var);
						} else if (status.call_x8_slot_offset !== undefined) {
							emit_asm(status, `ldr x8, [x29, #${status.call_x8_slot_offset}]\n`);
						}
					}
				}
			}
			emit_asm(status, `str x0, [x29, #${view_half_store(i, 0)}]\n`);
			emit_asm(status, `str x1, [x29, #${view_half_store(i, 1)}]\n`);
			if (status.last_result_is_heap) {
				heap_string_arg_slots.push(view_half_store(i, 0));
				status.last_result_is_heap = false;
			}
			continue;
		}
		// Enum-with-data values (tag + payload, 16 bytes) use the same
		// pass-by-address convention as structs — mirrors the plain-function
		// call path in build_function_call_node.
		const is_struct =
			is_struct_type(param_type, status) || is_enum_with_data_type(param_type, status);
		// STRUCT_PLAN_3 B4/T2 — a value-struct conformer argument to a
		// `mv Trait` method parameter is boxed at the call site (the
		// callee owns and frees the heap handle). A BARE trait param skips
		// this branch: the struct path below already passes the caller
		// value's address (the T3 stack-copy convention).
		const box_for_move_trait_param =
			!is_ref_param &&
			param.node_type === "value" &&
			!!access_callee_params?.[i] &&
			!!access_callee_params[i].is_moved &&
			!!status.traits.find((t) => t.name === access_callee_params[i].type.name) &&
			!!status.structs.find(
				(st) => st.name === param_type && !st.is_simple_type && !st.is_class && !st.is_generic,
			);
		if (box_for_move_trait_param) {
			const arg_struct = status.structs.find(
				(st) => st.name === param_type && !st.is_simple_type && !st.is_class && !st.is_generic,
			)!;
			emit_box_value_struct_arg(status, param, arg_struct, arg_spill_base + arg_slot[i] * 8);
			continue;
		}
		if (
			emit_fixed_array_arg(param, fixed_arg_callee_params?.[i]?.type, !!is_ref_param, status, true)
		) {
			// The element pointer (see emit_fixed_array_arg).
		} else if (is_ref_param) {
			const rp_name = param.node_type === "value" ? (param as ValueNode).value : undefined;
			const rp_slot = rp_name !== undefined ? status.ref_class_slots?.get(rp_name) : undefined;
			// A trait-typed REF param receives the ADDRESS of the caller's
			// boxed-handle slot: a trait local IS that slot — pass its address
			// and re-sync the cleanup anchor after the call (the callee may
			// have displaced the instance the anchor tracks).
			const rp_is_trait_arg =
				rp_name !== undefined &&
				!!(param as any).type?.name &&
				!!status.traits.find((t) => t.name === (param as any).type?.name) &&
				trait_class_for(status, rp_name) !== undefined;
			if (rp_is_trait_arg && rp_name !== undefined) {
				emit_var_address(status, "x0", rp_name);
				ref_class_sync_names.push(rp_name);
			} else if (rp_slot !== undefined) {
				// Forwarding a `ref` class PARAM: its callee-saved register
				// holds the instance, but the callee dereferences its ref-param
				// argument at entry — pass the caller's slot address stored in
				// ref_class_slots instead (mirrors the plain-call path).
				emit_asm(status, `ldr x0, [x29, #${rp_slot}]\n`);
				ref_class_param_reload.push(rp_name!);
			} else {
				// A `ref` CLASS local arg must pass the ADDRESS of the caller's
				// slot (`T**`): the callee dereferences it once at entry and may
				// reassign through it. emit_address_of would deref the local
				// (class locals are is_local_ref_var) and hand the callee the
				// instance pointer (T*) — which the callee then treats as the
				// slot, corrupting memory through the vtable word. A `ref`
				// struct local keeps emit_address_of: its slot points at the
				// struct, so the deref IS the struct's address, which is what
				// the callee wants. (Mirrors the plain-call path; the anchor is
				// re-synced after the call.)
				const arg_name = rp_name;
				let arg_is_class = false;
				if (arg_name) {
					const tn = (param as any).type?.name ?? status.variable_types?.get(arg_name)?.name;
					arg_is_class = !!tn && !!status.structs.find((s) => s.name === tn && s.is_class);
				}
				if (arg_name !== undefined && is_local_ref_var(arg_name, status) && arg_is_class) {
					emit_var_address(status, "x0", arg_name);
					ref_class_sync_names.push(arg_name);
				} else {
					emit_address_of(param, status);
				}
			}
		} else if (is_struct) {
			if (param.node_type === "value") {
				const name = (param as ValueNode).value;
				const paramReg = status.function_param_regs?.get(name);
				if (paramReg) {
					if (paramReg !== "x0") {
						emit_asm(status, `mov x0, ${paramReg}\n`);
					}
				} else if (is_local_ref_var(name, status)) {
					emit_deref_var_address(status, "x0", name);
				} else {
					emit_var_address(status, "x0", name);
				}
			} else {
				build_node(param, status);
				ensure_newline(status);
			}
		} else if (arg_deferrable(i)) {
			deferred_args.push({ param, slot: arg_slot[i] });
			continue;
		} else {
			build_node(param, status);
			// A capturing lambda's one-shot descriptor: park it for post-call
			// reclamation (the callee only borrows it).
			if (lambda_arg_indices.has(i)) {
				const dispose_slot = allocate_stack_space(status, 8, 8);
				emit_asm(status, `str x0, [x29, #${dispose_slot}]\n`);
				lambda_arg_slots.push(dispose_slot);
			}
		}
		ensure_newline(status);
		// Spill (never register-park): a later-evaluated argument may call,
		// and caller-saved registers die inside those calls. Overflow slots
		// spill to their area position too — copied to the outgoing stack
		// area once self has been restored to x0 below.
		emit_asm(status, `str x0, [x29, #${arg_spill_base + arg_slot[i] * 8}]\n`);
	}
	// Deferred leaf arguments (tranche H): materialize directly into their
	// slot registers — every argument evaluation is complete, so nothing can
	// clobber them and no evaluation can be reordered past a side effect
	// (the call-free sibling gate decided that at the deferral site).
	// DESCENDING slot order: a leaf whose build_operand falls back to
	// build_node parks its value through x0 (func refs, globals, ref
	// scalars) — that may only clobber registers not yet parked, so x0
	// materializes last.
	deferred_args.sort((a, b) => b.slot - a.slot);
	for (const d of deferred_args) {
		build_operand(d.param, `x${start_reg + d.slot}`, status);
		ensure_newline(status);
	}
	// Reload every spilled register slot AFTER the deferred materializations
	// (a leaf parking its value through x0 would clobber an earlier reload).
	// Deferred slots materialized directly into their registers and are
	// skipped; slots past x7 stay in the area — copied to the outgoing stack
	// area at the bl below.
	const deferred_slots = new Set(deferred_args.map((d) => start_reg + d.slot));
	for (let s = 0; s < total_arg_slots; s++) {
		const slot = start_reg + s;
		if (slot >= NUM_REG_ARGS) continue;
		if (deferred_slots.has(slot)) continue;
		emit_asm(status, `ldr x${slot}, [x29, #${arg_spill_base + s * 8}]\n`);
	}

	ensure_newline(status);
	if (receiver_is_string) {
		// Restore the fat receiver's pair into x0/x1. When the call consumes
		// an OWNED receiver temp (frees_string_receiver), keep the pair's
		// stack frame so the ptr half can be freed after the call.
		emit_asm(status, frees_string_receiver ? `ldp x0, x1, [sp]\n` : `ldp x0, x1, [sp], #16\n`);
	} else if (deferred_self_code) {
		// The self value lived in a callee-saved register all along — load
		// it now (after argument evaluation) instead of push/pop round-trips.
		emit_asm(status, deferred_self_code);
	} else if (needs_self_save) {
		emit_asm(status, `ldr x0, [sp], #16\n`);
	}

	// AAPCS64: args past x0..x7 go in the caller's outgoing stack area at
	// [sp] at the moment of the bl/blr. Lower sp by the outgoing area size
	// and copy each overflow arg from its spill slot. Restored right after
	// the call.
	let outgoing_size = 0;
	if (overflow_count > 0) {
		outgoing_size = Math.ceil((overflow_count * 8) / 16) * 16;
		emit_asm(status, `sub sp, sp, #${outgoing_size}\n`);
		const overflow_first = NUM_REG_ARGS - start_reg;
		for (let k = 0; k < overflow_count; k++) {
			emit_asm(status, `ldr x9, [x29, #${arg_spill_base + (overflow_first + k) * 8}]\n`);
			emit_asm(status, `str x9, [sp, #${k * 8}]\n`);
		}
	}

	const target_struct = status.structs.find((s) => s.name === mono_struct_name);
	const inline_func = target_struct?.functions.find(
		(f) =>
			(f.is_inline || is_auto_inline_method(f, inline_splice_depth())) &&
			f.name === access_func.name &&
			(access_func.mangled_name
				? mangled_label(f, mono_struct_name) === access_func.mangled_name
				: true),
	);

	const trait_target = status.traits.find((t) => t.name === target_type.name);
	const trait_func = trait_target?.functions.find((f) => f.name === access_func.name);

	if (trait_target && trait_func) {
		// Trait-typed dispatch: resolve the concrete function via the vtable
		// (obj->_vt → [1 + trait_index] → [func_index]) and call it. Slot 0
		// of _<Struct>_traits is the destroy-funcs pointer (reserved so a
		// trait-typed collection can dispatch destroy polymorphically), so
		// real trait tables start at index 1. The lookup uses scratch
		// registers x9/x10 only, so the argument registers x0-x7 — set up
		// above (self for instance methods, the args themselves for
		// `static`/no-self trait methods) — survive untouched into the blr.
		// This handles trait methods whether or not they declare `self`: a
		// no-self method is flagged `is_static` (so the instance path skipped
		// self-loading and args start at x0), but it still must dispatch
		// through the vtable when the receiver is trait-typed.
		const trait_index = trait_slot(status, trait_target);
		const func_index = trait_target.functions.indexOf(trait_func);
		// Devirtualization (PERF_PLAN item 11): the checker proved this
		// receiver's binding holds one known conformer that itself defines
		// the method — call the concrete symbol DIRECTLY (the same label the
		// vtable slot holds) instead of the two dependent vtable loads and
		// the indirect branch. Re-derived here so the stamp and the lowering
		// can't drift. The receiver setup above is shared: x0 already holds
		// the instance for instance methods (args in x1..x7 for static ones),
		// exactly the state the dispatched body expects.
		const devirt_struct = status.structs.find(
			(s) => s.name === access_func.devirtualized_class && !s.is_generic,
		);
		const devirt_defines = !!devirt_struct?.functions.some((f) => f.name === access_func.name);
		if (node.target.node_type === "value") {
			const name = (node.target as ValueNode).value;
			const paramReg = get_param_reg(name, status);
			if (paramReg) {
				emit_asm(status, `mov x9, ${paramReg}\n`);
			} else {
				emit_var_address(status, "x9", name);
				// A trait-typed class local stores a POINTER to the heap
				// instance (not the inline struct), so [&local] is the
				// instance pointer — dereference once so x9 holds the
				// instance whose vtable lives at offset 0, matching how a
				// trait param arrives (the pointer directly in its register).
				// The decision reads the name's scope-keyed binding: a
				// same-named sibling/shadowing local backed by inline value
				// struct storage records a null binding that blocks the
				// inherited one (dereferencing an inline struct's first field
				// as a vtable pointer corrupts the dispatch).
				if (trait_class_for(status, name) !== undefined) {
					emit_asm(status, `ldr x9, [x9]\n`);
					// The callee's self argument must likewise be the instance
					// pointer, not &local. The target build left x0 = &local;
					// overwrite it with the dereferenced instance so an
					// instance method that reads self fields dispatches
					// correctly. (Value-struct trait locals aren't tracked
					// here — for them &local IS the inline instance. Static /
					// no-self methods keep x0 as their first real argument.)
					if (!access_func.is_static) {
						emit_asm(status, `mov x0, x9\n`);
					}
				}
			}
		} else if (trait_recv_slot !== undefined) {
			emit_asm(status, `ldr x9, [x29, #${trait_recv_slot}]\n`);
		} else {
			build_node(node.target, status);
			ensure_newline(status);
			emit_asm(status, `mov x9, x0\n`);
		}
		if (devirt_struct && (devirt_defines || trait_func.has_body)) {
			// The symbol the vtable slot holds: the conformer's own method,
			// else the trait DEFAULT body it inherits.
			const devirt_label = `${
				devirt_defines ? devirt_struct.name : trait_target.name
			}_${access_func.name}`;
			// A stamped call whose concrete method is an `inline func` takes
			// the same splice the concrete-receiver path takes — the machine
			// state at this point (x0 = instance, args in x1..x7) is
			// identical, only the checker's receiver TYPE differed.
			// Plain-string returns stay on the bl: the dispatch tail below
			// normalizes them against the call ABI, which a spliced body
			// does not take. (A trait default is never spliced here — the
			// splicer is keyed on a struct body.)
			const devirt_inline_func = devirt_defines
				? devirt_struct.functions.find(
						(f) =>
							f.is_inline &&
							f.name === access_func.name &&
							(access_func.mangled_name
								? mangled_label(f, devirt_struct.name) === access_func.mangled_name
								: true),
					)
				: undefined;
			if (
				devirt_inline_func &&
				overflow_count === 0 &&
				!(access_func.type.name === "string" && !access_func.type.is_view) &&
				!inline_splice_active(devirt_struct.name, access_func.name) &&
				!owns_specialized_primitive(devirt_struct, access_func.name, status)
			) {
				reload_sret_x8();
				begin_inline_splice(devirt_struct.name, access_func.name);
				build_inlined_at(node, devirt_struct, devirt_inline_func, status);
				end_inline_splice(devirt_struct.name, access_func.name);
			} else {
				reload_sret_x8();
				emit_asm(status, `bl ${devirt_label}\n`);
			}
		} else {
			emit_asm(status, `ldr x10, [x9]\n`);
			// +1 to skip the destroy slot at vtable[0].
			emit_asm(status, `ldr x10, [x10, #${(trait_index + 1) * 8}]\n`);
			emit_asm(status, `ldr x10, [x10, #${func_index * 8}]\n`);
			reload_sret_x8();
			emit_asm(status, `blr x10\n`);
		}
		// A float-returning trait method hands its result back in d0 (the d0
		// return convention) — bit-cast to x0 for the generic consumers.
		// A `ptr T` result over a float pointee (the element-borrow
		// `slot_ptr` primitive — the type NAME is the pointee's) returns the
		// ADDRESS in x0; the pointer flag gates this marshal or the address
		// is destroyed before the alias store reads it.
		if (
			is_float_type(access_func.type.name) &&
			!access_func.type.is_pointer &&
			!access_func.type.is_array
		) {
			emit_asm(status, `fmov x0, d0\n`);
		}
		// STRUCT_PLAN_3 B1 cutover: a dispatched method's plain-string return
		// is uniformly heap (the return site normalizes every method string
		// return — the dispatch site cannot classify the callee statically),
		// EXCEPT the container borrow accessors. Consumers that honor the
		// flag reclaim the copy.
		if (
			access_func.type.name === "string" &&
			!access_func.type.is_view &&
			!call_returns_borrow(access_func)
		) {
			status.last_result_is_heap = true;
		}
		// An owned receiver (a `mv out T` call like pop() spilled to the
		// trait_recv_slot above): the slot owns the instance, so destroy it
		// through the trait shim and free it now — mirroring the scope-exit
		// reclaim an owned trait-typed local gets. The dispatch result (x0,
		// plus x1 for fat string returns) is preserved across the calls.
		if (
			trait_recv_slot !== undefined &&
			node.target.node_type === "access" &&
			!!((node.target as AccessNode).access as AccessFunctionCallNode).owned_return
		) {
			emit_asm(status, `str x0, [sp, #-16]!\n`);
			emit_asm(status, `str x1, [sp, #-16]!\n`);
			emit_asm(status, `ldr x0, [x29, #${trait_recv_slot}]\n`);
			emit_asm(status, `bl ${trait_target.name}_destroy\n`);
			emit_asm(status, `ldr x0, [x29, #${trait_recv_slot}]\n`);
			emit_free(status);
			emit_asm(status, `ldr x1, [sp], #16\n`);
			emit_asm(status, `ldr x0, [sp], #16\n`);
		}
	} else if (access_func.deep_array_copy && access_func.type) {
		// `copy()` of a NESTED array: x0 is the receiver's data pointer
		// (count at [x0, #-8]); copy every row level inline — the library
		// mono only sees the innermost element.
		emit_asm(status, `sub x0, x0, #8\n`);
		emit_deep_array_copy(status, access_func.type);
	} else if (
		inline_func &&
		overflow_count === 0 &&
		!receiver_is_string &&
		!inline_splice_active(mono_struct_name, access_func.name) &&
		!owns_specialized_primitive(target_struct!, access_func.name, status)
	) {
		// Inline candidates are small functions; the inline path can't accept
		// a pre-lowered outgoing-arg area, so skip inlining when this call
		// has overflow args and fall through to the regular bl. The splice-
		// active guard makes a nested call to the method currently being
		// spliced (recursion) take the bl instead of re-splicing forever.
		// STRUCT_PLAN_3 B1 cutover: an OWNING-element Buffer primitive is
		// never spliced — the raw inline body assumes trivially-destructible
		// elements, while the emitted specialized method (owning_buffer_
		// specialize) runs the strdup/transfer/reclaim dance the uniform-heap
		// contract needs. The bl lands in the specialization.
		reload_sret_x8();
		begin_inline_splice(mono_struct_name, access_func.name);
		build_inlined_at(node, target_struct!, inline_func, status);
		end_inline_splice(mono_struct_name, access_func.name);
	} else {
		reload_sret_x8();
		emit_asm(status, `bl ${method_name}\n`);
		// A float-returning method hands its result back in d0 (the d0
		// return convention) — bit-cast to x0 for the generic consumers.
		// A `ptr T` result over a float pointee (the element-borrow
		// `slot_ptr` primitive) returns the ADDRESS in x0 — the pointer
		// flag gates this marshal or the address is destroyed before the
		// alias store reads it.
		if (
			is_float_type(access_func.type.name) &&
			!access_func.type.is_pointer &&
			!access_func.type.is_array
		) {
			emit_asm(status, `fmov x0, d0\n`);
		}
		// STRUCT_PLAN_3 B1 cutover: a method's plain-string return is
		// uniformly heap (the return site normalizes every method string
		// return — methods are vtable-dispatchees), EXCEPT the container
		// borrow accessors whose call sites treat the result as a borrow.
		// Consumers that honor the flag (arg-spill disposal, string
		// receivers, length reads) reclaim the copy.
		if (
			access_func.type.name === "string" &&
			!access_func.type.is_view &&
			!call_returns_borrow(access_func)
		) {
			status.last_result_is_heap = true;
		}
	}

	// Free the outgoing stack-arg area now that the call has read it.
	if (outgoing_size > 0) {
		emit_asm(status, `add sp, sp, #${outgoing_size}\n`);
	}

	if (field_wrap) {
		emit_asm(status, `ldr x10, [x29, #${field_wrap.src_slot}]\n`);
		emit_asm(status, `add x11, x29, #${field_wrap.slot + 8}\n`);
		for (let off = 0; off < field_wrap.bytes; off += 8) {
			emit_asm(status, `ldr x9, [x11, #${off}]\n`);
			emit_asm(status, `str x9, [x10, #${off}]\n`);
		}
	}

	// Inline capturing lambda args were borrowed by the call — reclaim their
	// one-shot heap descriptors from the parked slots (x0/x1 preserved).
	emit_dispose_lambda_args_a64(status, lambda_arg_slots);

	// STRUCT_PLAN_3 B1 cutover: free the HEAP string-result arg copies this
	// call site owns (their (ptr,len) pairs still sit in the spill slots;
	// x0/x1 hold the call's result — park it across each free).
	if (heap_string_arg_slots.length > 0) {
		emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
		for (const slot of heap_string_arg_slots) {
			emit_asm(status, `ldr x0, [x29, #${slot}]\n`);
			emit_free(status);
		}
		emit_asm(status, `ldp x0, x1, [sp], #16\n`);
	}

	// Free the temporary construction receiver now that the launch has
	// transferred its handles out of the instance (#destroy would no-op) —
	// preserving the call's result in x0 (/x1 for a fat pair).
	if (ctor_recv_slot !== undefined) {
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		emit_asm(status, `str x1, [sp, #-16]!\n`);
		emit_asm(status, `ldr x0, [x29, #${ctor_recv_slot}]\n`);
		emit_free(status);
		emit_asm(status, `ldr x1, [sp], #16\n`);
		emit_asm(status, `ldr x0, [sp], #16\n`);
	}

	// The callee (string_to_string) copied the receiver's storage — free the
	// original temp now, preserving the result pair in x0/x1. Stack at this
	// point: [sp]=receiver.ptr, [sp+8]=receiver.len (kept by the non-popping
	// restore above).
	if (frees_string_receiver) {
		emit_asm(status, `ldr x9, [sp]\n`);
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		emit_asm(status, `str x1, [sp, #-16]!\n`);
		emit_asm(status, `mov x0, x9\n`);
		// emit_free picks the audit wrapper only when status.audit is set —
		// a hardcoded `bl _nomen_free_wrap` here left non-audit links with
		// an undefined symbol (the wrapper exists only in audit_runtime.c).
		emit_free(status);
		emit_asm(status, `ldr x1, [sp], #16\n`);
		emit_asm(status, `ldr x0, [sp], #16\n`);
		emit_asm(status, `add sp, sp, #16\n`);
	}

	// A `ref` class arg may have been reassigned by the callee, which wrote
	// the new pointer into the caller's slot. The caller's anchor slot (used
	// for cleanup at scope exit) still holds the old pointer — sync it to the
	// slot's current value so the new instance is freed once and the old one
	// (already freed by the callee) is not double-freed. If the callee did
	// not reassign, the slot is unchanged and this is a no-op. Preserve x0
	// across the sync — it holds the call's return value.
	if (ref_class_sync_names.some((n) => find_anchor_slot(status, n) !== undefined)) {
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		for (const sync_name of ref_class_sync_names) {
			const anchor = find_anchor_slot(status, sync_name);
			if (anchor !== undefined) {
				emit_var_load(status, "x0", sync_name, 8);
				emit_asm(status, `str x0, [x29, #${anchor}]\n`);
			}
		}
		emit_asm(status, `ldr x0, [sp], #16\n`);
	}

	// A forwarded `ref` class PARAM may have been reassigned by the callee,
	// which wrote the new instance into the caller's slot. The param's
	// callee-saved register still holds the pre-call instance (possibly already
	// freed) — reload it from the slot so subsequent uses target the live
	// instance. x9 is caller-saved scratch; x0 (return value) is preserved.
	if (ref_class_param_reload.length > 0) {
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		for (const reload_name of ref_class_param_reload) {
			const slot = status.ref_class_slots?.get(reload_name);
			const reg = status.function_param_regs?.get(reload_name);
			if (slot !== undefined && reg) {
				emit_asm(status, `ldr x9, [x29, #${slot}]\n`);
				emit_asm(status, `ldr ${reg}, [x9]\n`);
			}
		}
		emit_asm(status, `ldr x0, [sp], #16\n`);
	}

	if (access_func.move_param_indices?.length) {
		for (const idx of access_func.move_param_indices) {
			const param = access_func.params[idx];
			if (param?.node_type === "value") {
				// D3 transfer: a `mv string` argument hands the buffer to the
				// callee — it frees the pair at its exit, so the donor's
				// scope-exit free is suppressed (statically via `moved` and,
				// for a conditional call site, through the runtime owns-flag).
				// A donor that owns nothing took the materialized-copy strdup
				// at the arg build above and has no record to drop. Resolve
				// the type from the declaration — a bare variable reference's
				// ValueNode.type is unset after mono — searching every scope
				// frame (the variable may live in an outer scope when the
				// call sits inside an if/loop branch).
				const vname = (param as { value?: string }).value;
				const decl = all_scope_frames(status)
					.flat()
					.find((d) => d.name === vname);
				// (An `Array<string>` is named by its element: not a string.)
				const tname = decl?.type?.is_array
					? undefined
					: (decl?.type?.name ?? (param as { type?: { name?: string } }).type?.name);
				if (tname === "string") {
					if (param_is_string_transfer(access_callee_method, access_callee_params?.[idx])) {
						transfer_string_donor(status, vname);
					}
					continue;
				}
				// An enum-with-data `mv` arg also keeps caller ownership: an
				// mv Buffer/List store_T deep-copies its string payloads,
				// so the caller's temp must still be reclaimed at scope exit.
				if (tname && status.enums.find((e) => e.name === tname && e.has_associated_data)) continue;
				// A tuple's recorded heap string fields: a copying store
				// (List/Buffer `store_T`) took its own copies, so the donor's
				// are released now; a TRANSFER arg (the callee byte-copied the
				// value into a box) hands them over.
				const tuple_offsets = vname ? status.heap_string_tuple_fields?.get(vname) : undefined;
				const var_offset = vname ? status.stack_offsets?.get(vname) : undefined;
				if (tuple_offsets?.length && var_offset !== undefined && var_offset >= 0) {
					if (!access_func.move_owned_param_indices?.includes(idx)) {
						emit_asm(status, `str x0, [sp, #-16]!\n`);
						for (const field_offset of tuple_offsets) {
							emit_asm(status, `ldr x0, [x29, #${var_offset + field_offset}]\n`);
							emit_free(status);
						}
						emit_asm(status, `ldr x0, [sp], #16\n`);
					}
					status.heap_string_tuple_fields!.delete(vname!);
				}
			}
			if (param) {
				mark_moved_if_struct(param, status);
			}
		}
	}

	// A value-struct method may overwrite the receiver's plain string fields
	// through `self` — writes the caller's heap_string_fields records can't
	// reflect (the method can't know the displaced values' ownership; see the
	// `tv !== "self"` gate in build_assignment_node's struct-string branch).
	// Drop the records for the fields the method writes so the receiver's
	// scope-exit cleanup never frees a value the method replaced with a
	// non-heap one. Conservative: a heap value the method wrote leaks instead
	// of being freed. Applies to both the bl and inline paths (an inlined
	// `self.field = …` keeps the `self` name and also bypasses the record).
	if (
		node.target.node_type === "value" &&
		target_struct &&
		!target_struct.is_class &&
		!trait_target
	) {
		const target_method = target_struct.functions.find((f) => f.name === access_func.name);
		if (target_method) {
			drop_self_written_string_field_records(
				status,
				(node.target as ValueNode).value,
				scan_self_string_field_writes(target_struct, target_method),
			);
			// Extra `ref` value-struct params: the method's stores through
			// them write caller-owned storage — transfer the records so the
			// ARGUMENT's owner frees the stored copies (the callee's own
			// records die at return).
			transfer_ref_param_field_records(
				target_method,
				(access_func.params ?? []) as BaseNode[],
				status,
				(name) =>
					!!status.scoped_declarations?.some((d) => d.name === name) &&
					!is_local_ref_var(name, status),
			);
		}
	}

	if (method_name.endsWith("_to_string") && method_name !== "string_to_string") {
		status.last_result_is_heap = true;
	}

	// Note: a dispatched trait method that returns a string hands back a
	// string-literal address (adr x0, _str_N), not a heap allocation — unlike
	// the C backend, which strdup's literals. So we deliberately do NOT set
	// last_result_is_heap here; the concrete-call path treats such returns the
	// same way (the literal lives in static data and is never freed).

	// ...unless EVERY known conformer's implementation returns owned heap:
	// then the dynamic result is owned regardless of which conformer runs,
	// and the caller must dup + free the original exactly like a concrete
	// owned-returning call (otherwise each such dispatch leaks). Mixed or
	// unknown conformers keep the borrow treatment — a leak beats freeing a
	// borrow. (The C backend sidesteps this: it normalizes every string
	// return to owned at the callee, so its unconditional dup + free is
	// always sound.)
	if (
		trait_target &&
		trait_func?.return_type?.name === "string" &&
		!trait_func.return_type?.is_view &&
		trait_method_all_conformers_owned(trait_target, access_func.name, status)
	) {
		status.last_result_is_heap = true;
	}

	if (status.heap_returning_functions?.has(method_name)) {
		if (process.env.NOMEN_DBG_HEAP) console.error(`DBG heap-returning hit: ${method_name}`);
		status.last_result_is_heap = true;
	}

	// A `Buffer<string>.move_T` (`mv out T`) result is the slot's strdup'd
	// heap copy — the caller owns and must free it. move_T is inline raw asm,
	// so it isn't classified heap-returning via the return-node path, and the
	// monomorphized call's `owned_return`/type annotations are unset (a bare
	// variable receiver's type isn't substituted after mono). Detect it by the
	// mangled name (the only mv-string mv primitive today).
	if (method_name === "Buffer_string_move") {
		status.last_result_is_heap = true;
	}

	// General `mv out string` mv-out accessors (Task<string>.result,
	// Channel<string>.receive, List<string>.pop): the callee relinquishes an
	// owned heap buffer to the caller (the checker stamps owned_return), so
	// the receiving declaration must free it at scope exit. Generalizes the
	// Buffer_string_move name-match above to the annotation-driven form.
	if (
		access_func.owned_return &&
		access_func.type?.name === "string" &&
		!access_func.type.is_view
	) {
		status.last_result_is_heap = true;
	}

	if (return_struct || nullable_scalar_ret) {
		emit_asm(status, `add x0, x29, #${temp_offset}\n`);
	}
}

function build_int_array_to_string(node: AccessNode, target_type: Type, status: BuildStatus) {
	const length = parseInt((target_type.length as ValueNode).value);
	// A nested array's elements are heap-array pointers.
	const element_size = target_type.elem ? 8 : aarch64_size(target_type.name);

	// Get array base address into x19
	if (node.target.node_type === "value") {
		const name = (node.target as ValueNode).value;
		const paramReg = get_param_reg(name, status);
		if (paramReg) {
			if (paramReg !== "x0") {
				emit_asm(status, `mov x0, ${paramReg}\n`);
			}
		} else if (status.heap_array_vars?.has(name)) {
			// Heap-allocated array: the variable holds a pointer to a malloc'd
			// buffer with an 8-byte length prefix, then the data. Dereference
			// and skip the prefix so x19 ends up at the first element (matching
			// the inline storage a stack array would have).
			emit_var_address(status, "x0", name);
			emit_asm(status, `ldr x0, [x0]\n`);
			emit_asm(status, `add x0, x0, #8\n`);
		} else {
			emit_var_address(status, "x0", name);
		}
	} else {
		build_node(node.target, status);
		ensure_newline(status);
	}

	// Save x19-x22: x19 = array base, x20 = result buffer, x21 = write
	// cursor (byte offset), x22 = capacity.
	emit_asm(status, `str x19, [sp, #-16]!\n`);
	emit_asm(status, `str x20, [sp, #-16]!\n`);
	emit_asm(status, `str x21, [sp, #-16]!\n`);
	emit_asm(status, `str x22, [sp, #-16]!\n`);
	emit_asm(status, `mov x19, x0\n`);

	// Allocate result buffer - estimate 21 bytes per int element (the
	// geometric grow below covers longer element to_strings)
	const buf_size = Math.max(length * 21, 32);
	emit_asm(status, `mov x0, #${buf_size}\n`);
	emit_malloc(status);
	emit_asm(status, `mov x20, x0\n`);
	emit_asm(status, `mov x21, #0\n`);
	emit_asm(status, `mov x22, #${buf_size}\n`);

	// Loop through elements
	for (let i = 0; i < length; i++) {
		// Labels are per-site unique: this sequence is emitted inline at
		// every `to_string` call site, so a bare index would collide.
		const grow = `.Lts_grow_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		const ok = `.Lts_ok_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		// Load element
		const offset = i * element_size;
		if (element_size === 1) {
			// `ldrb` zero-extends into x0 already.
			emit_asm(status, `ldrb w0, [x19, #${offset}]\n`);
		} else if (target_type.name === "string" && !target_type.elem) {
			// A string element is the (ptr, len) pair.
			emit_asm(status, `add x0, x19, #${offset}\n`);
			emit_asm(status, `ldp x0, x1, [x0]\n`);
		} else {
			emit_asm(status, `ldr x0, [x19, #${offset}]\n`);
		}

		// Call int_to_string (or appropriate to_string): x0 = ptr, x1 = len
		if (target_type.elem) {
			emit_heap_array_to_string(target_type.elem, status);
		} else {
			emit_asm(status, `bl ${target_type.name}_to_string\n`);
		}

		// Append at the write cursor (memcpy of the known length). The old
		// body did strcat(x20, x0) — strcat rescans the whole accumulator,
		// O(n²) in the element count, and clobbered the length half in x1.
		emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
		// Grow when cursor + len + 1 (room for the terminator) exceeds cap.
		emit_asm(status, `add x2, x21, x1\n`);
		emit_asm(status, `add x2, x2, #1\n`);
		emit_asm(status, `cmp x2, x22\n`);
		emit_asm(status, `b.lt ${ok}\n`);
		emit_asm(status, `${grow}:\n`);
		emit_asm(status, `lsl x22, x22, #1\n`);
		emit_asm(status, `cmp x22, x2\n`);
		emit_asm(status, `b.lt ${grow}\n`);
		emit_asm(status, `mov x0, x20\n`);
		emit_asm(status, `mov x1, x22\n`);
		emit_asm(status, `bl _realloc\n`);
		emit_asm(status, `mov x20, x0\n`);
		emit_asm(status, `${ok}:\n`);
		emit_asm(status, `ldp x1, x2, [sp]\n`);
		emit_asm(status, `mov x0, x20\n`);
		emit_asm(status, `add x0, x0, x21\n`);
		emit_asm(status, `add x21, x21, x2\n`);
		emit_asm(status, `bl _memcpy\n`);
		emit_asm(status, `ldp x0, x1, [sp], #16\n`);
		emit_free(status);
	}

	// NUL-terminate at the cursor and return the (ptr, len) pair — the
	// cursor IS the length.
	emit_asm(status, `mov x0, x20\n`);
	emit_asm(status, `add x0, x0, x21\n`);
	emit_asm(status, `strb wzr, [x0]\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_asm(status, `mov x1, x21\n`);
	emit_asm(status, `ldr x22, [sp], #16\n`);
	emit_asm(status, `ldr x21, [sp], #16\n`);
	emit_asm(status, `ldr x20, [sp], #16\n`);
	emit_asm(status, `ldr x19, [sp], #16\n`);
}

// `to_string` on a heap array with a run-time length: the value is a pointer
// to an 8-byte length prefix followed by the elements.
function build_heap_array_to_string(node: AccessNode, target_type: Type, status: BuildStatus) {
	build_node(node.target, status);
	ensure_newline(status);
	emit_heap_array_to_string(target_type, status);
}

// x0 = the array pointer on entry; leaves the (ptr, len) string in x0/x1.
// A nested array's elements are themselves heap-array pointers, so the
// element step recurses (each level saves and restores its registers).
function emit_heap_array_to_string(target_type: Type, status: BuildStatus) {
	const element_size = target_type.elem ? 8 : aarch64_size(target_type.name);
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const loop = `.Lhts_loop_${id}`;
	const done = `.Lhts_done_${id}`;
	const grow = `.Lhts_grow_${id}`;
	const ok = `.Lhts_ok_${id}`;

	// x19 = element base, x20 = result buffer, x21 = write cursor,
	// x22 = capacity, x23 = length, x24 = index.
	emit_asm(status, `stp x19, x20, [sp, #-16]!\n`);
	emit_asm(status, `stp x21, x22, [sp, #-16]!\n`);
	emit_asm(status, `stp x23, x24, [sp, #-16]!\n`);
	emit_asm(status, `ldr x23, [x0]\n`);
	emit_asm(status, `add x19, x0, #8\n`);
	emit_asm(status, `mov x24, #0\n`);
	emit_asm(status, `mov x22, #21\n`);
	emit_asm(status, `mul x22, x23, x22\n`);
	emit_asm(status, `add x22, x22, #32\n`);
	emit_asm(status, `mov x0, x22\n`);
	emit_malloc(status);
	emit_asm(status, `mov x20, x0\n`);
	emit_asm(status, `mov x21, #0\n`);

	emit_asm(status, `${loop}:\n`);
	emit_asm(status, `cmp x24, x23\n`);
	emit_asm(status, `b.ge ${done}\n`);
	if (element_size === 1 && !target_type.elem) {
		emit_asm(status, `ldrb w0, [x19, x24]\n`);
	} else if (target_type.name === "string" && !target_type.elem) {
		emit_asm(status, `add x0, x19, x24, lsl #4\n`);
		emit_asm(status, `ldp x0, x1, [x0]\n`);
	} else {
		emit_asm(status, `mov x0, #${element_size}\n`);
		emit_asm(status, `madd x0, x24, x0, x19\n`);
		emit_asm(status, `ldr x0, [x0]\n`);
	}
	if (target_type.elem) {
		emit_heap_array_to_string(target_type.elem, status);
	} else {
		emit_asm(status, `bl ${target_type.name}_to_string\n`);
	}
	emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
	emit_asm(status, `add x2, x21, x1\n`);
	emit_asm(status, `add x2, x2, #1\n`);
	emit_asm(status, `cmp x2, x22\n`);
	emit_asm(status, `b.lt ${ok}\n`);
	emit_asm(status, `${grow}:\n`);
	emit_asm(status, `lsl x22, x22, #1\n`);
	emit_asm(status, `cmp x22, x2\n`);
	emit_asm(status, `b.lt ${grow}\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_asm(status, `mov x1, x22\n`);
	emit_asm(status, `bl _realloc\n`);
	emit_asm(status, `mov x20, x0\n`);
	emit_asm(status, `${ok}:\n`);
	emit_asm(status, `ldp x1, x2, [sp]\n`);
	emit_asm(status, `add x0, x20, x21\n`);
	emit_asm(status, `add x21, x21, x2\n`);
	emit_asm(status, `bl _memcpy\n`);
	emit_asm(status, `ldp x0, x1, [sp], #16\n`);
	emit_free(status);
	emit_asm(status, `add x24, x24, #1\n`);
	emit_asm(status, `b ${loop}\n`);
	emit_asm(status, `${done}:\n`);

	emit_asm(status, `add x0, x20, x21\n`);
	emit_asm(status, `strb wzr, [x0]\n`);
	emit_asm(status, `mov x0, x20\n`);
	emit_asm(status, `mov x1, x21\n`);
	emit_asm(status, `ldp x23, x24, [sp], #16\n`);
	emit_asm(status, `ldp x21, x22, [sp], #16\n`);
	emit_asm(status, `ldp x19, x20, [sp], #16\n`);
}

function build_char_array_to_string(node: AccessNode, length: string, status: BuildStatus) {
	const len = parseInt(length);

	if (node.target.node_type === "value") {
		const name = (node.target as ValueNode).value;
		const paramReg = get_param_reg(name, status);
		if (paramReg) {
			if (paramReg !== "x0") {
				emit_asm(status, `mov x0, ${paramReg}\n`);
			}
		} else if (status.heap_array_vars?.has(name)) {
			// Heap-allocated array: the variable holds a pointer to a malloc'd
			// buffer with an 8-byte length prefix, then the data. Dereference
			// and skip the prefix so x19 ends up pointing at the first char
			// (matching the inline storage a stack array would have).
			emit_var_address(status, "x0", name);
			emit_asm(status, `ldr x0, [x0]\n`);
			emit_asm(status, `add x0, x0, #8\n`);
		} else {
			emit_var_address(status, "x0", name);
		}
	} else {
		build_node(node.target, status);
		ensure_newline(status);
	}

	emit_asm(status, `str x19, [sp, #-16]!\n`);
	emit_asm(status, `mov x19, x0\n`);
	emit_asm(status, `mov x0, #${len + 1}\n`);
	emit_malloc(status);

	for (let i = 0; i < len; i++) {
		emit_asm(status, `ldrb w1, [x19, #${i}]\n`);
		emit_asm(status, `strb w1, [x0, #${i}]\n`);
	}
	emit_asm(status, `strb wzr, [x0, #${len}]\n`);
	// The string result is a (ptr, len) pair: set the length half. The old
	// body left x1 holding the last copied byte, so tracked-length
	// consumers (`.length`) read garbage.
	emit_asm(status, `mov x1, #${len}\n`);
	emit_asm(status, `ldr x19, [sp], #16\n`);
}

/**
 * A value's type for member resolution. Inside a monomorphized body a
 * parameter's or local's stamped type can still be the generic one (`Bag`
 * or `Bag<T>`, not the `Bag_int` mono); the substituted parameter type or
 * the declaration recorded while building the function is the truth.
 */
function mono_value_type(
	name: string,
	vtype: Type | undefined,
	status: BuildStatus,
): Type | undefined {
	const is_mono = (t: Type) =>
		!!status.structs.find((s) => s.name === mono_type_name(t) && !s.is_generic);
	if (!vtype?.name || is_mono(vtype)) return vtype;
	if (!status.structs.find((s) => s.name === vtype.name && s.is_generic)) return vtype;
	const declared = status.function_param_types?.get(name) ?? status.variable_types?.get(name);
	return declared?.name && is_mono(declared) ? declared : vtype;
}

function resolve_access_type(node: AccessNode, status: BuildStatus): Type | null {
	const inner = node.access;

	if (inner.node_type === "access_func") {
		// Method-call result (e.g. `self.keys.load_T(k)`): resolve the
		// receiver's struct, find the method, and return its return type.
		// This lets `.hash()` dispatch correctly on a `load_T()` result
		// inside a monomorphized generic body (where the AccessFunctionCall
		// node's cached `.type` may carry the stale generic type param "T").
		const access_func = inner as AccessFunctionCallNode;
		let base_type: Type | null = null;
		if (node.target.node_type === "value") {
			const name = (node.target as ValueNode).value;
			const vtype = mono_value_type(name, (node.target as ValueNode).type, status);
			if (vtype?.name) {
				base_type = vtype;
			} else if (name === "self" && status.current_struct) {
				base_type = new Type(status.current_struct.name);
			}
		} else if (node.target.node_type === "access") {
			base_type = resolve_access_type(node.target as AccessNode, status);
		}
		if (!base_type?.name) return null;
		const mono_name = mono_type_name(base_type);
		const struct =
			status.structs.find((s) => s.name === mono_name && !s.is_generic) ||
			status.structs.find((s) => s.name === base_type!.name);
		if (!struct) return null;
		const func = struct.functions.find(
			(f) => f.name === access_func.name || f.name === `#${access_func.name}`,
		);
		return func?.return_type || null;
	}

	if (inner.node_type !== "access_field") return null;
	const field_name = (inner as AccessFieldNode).name;

	let base_type: Type | null = null;
	if (node.target.node_type === "value") {
		const name = (node.target as ValueNode).value;
		const vtype = mono_value_type(name, (node.target as ValueNode).type, status);
		if (vtype?.name) {
			base_type = vtype;
		} else if (name === "self" && status.current_struct) {
			base_type = new Type(status.current_struct.name);
		}
	} else if (node.target.node_type === "access") {
		base_type = resolve_access_type(node.target as AccessNode, status);
	}

	if (!base_type?.name) return null;
	// The monomorphized struct first: its field types are substituted
	// (`Map<string, S>`'s `keys` is `Buffer<string>`, not `Buffer<TK>`).
	const mono_name = mono_type_name(base_type);
	const struct =
		status.structs.find((s) => s.name === mono_name && !s.is_generic) ||
		status.structs.find((s) => s.name === base_type!.name);
	if (!struct) return null;
	const field = struct.fields.find((f) => f.name === field_name);
	return field?.type || null;
}

/**
 * Whether `target` reads one ROW out of a nested array (`g.at(1)`,
 * `g.at_or_panic(0)`): nested slots hold each row buffer's BASE pointer
 * (length at [base]), so a method called on the row needs the data pointer.
 */
function is_nested_row_read(target: BaseNode): boolean {
	if (target.node_type !== "access") return false;
	const access = target as AccessNode;
	if (access.access.node_type !== "access_func") return false;
	const outer = type_from_value_node(access.target);
	const result = (access.access as AccessFunctionCallNode).type;
	return (!!outer?.is_array || !!outer?.is_view) && !!outer.elem && !!result?.is_array;
}

/**
 * `g.set(i, row)` on a nested array: store a deep copy of the row value
 * (the checker made it a heap row buffer) and free the displaced row — the
 * outer buffer owns its rows. The copy is taken before the free, since the
 * value may alias the displaced row.
 */
function build_nested_row_set(
	node: AccessNode,
	access_func: AccessFunctionCallNode,
	row: Type,
	status: BuildStatus,
): void {
	build_node(access_func.params[1], status);
	ensure_newline(status);
	emit_deep_array_copy(status, row);
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	// The outer buffer's base pointer.
	if (node.target.node_type === "value") {
		const name = (node.target as ValueNode).value;
		const param_reg = get_param_reg(name, status);
		if (param_reg) {
			if (param_reg !== "x0") emit_asm(status, `mov x0, ${param_reg}\n`);
		} else if (is_local_ref_var(name, status)) {
			emit_deref_var_address(status, "x0", name);
			emit_asm(status, `ldr x0, [x0]\n`);
		} else {
			emit_var_load(status, "x0", name, 8);
		}
	} else {
		build_node(node.target, status);
	}
	ensure_newline(status);
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	build_node(access_func.params[0], status);
	ensure_newline(status);
	emit_asm(status, `ldr x9, [sp], #16\n`);
	emit_asm(status, `add x9, x9, #8\n`);
	emit_asm(status, `mov x10, #8\n`);
	emit_asm(status, `madd x9, x0, x10, x9\n`);
	emit_asm(status, `str x9, [sp, #-16]!\n`);
	emit_asm(status, `ldr x0, [x9]\n`);
	const skip = `.Lnrs_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `cbz x0, ${skip}\n`);
	emit_row_free(status, row);
	emit_asm(status, `${skip}:\n`);
	emit_asm(status, `ldr x9, [sp], #16\n`);
	emit_asm(status, `ldr x0, [sp], #16\n`);
	emit_asm(status, `str x0, [x9]\n`);
}

/**
 * `Array<Array<T>>.with(row, n)` (check_nested_with): a fresh outer buffer
 * of `n` row slots, each a deep copy of `row` (params[0], a heap row base
 * pointer). Returns x0 = the outer buffer's base pointer. Loop state lives
 * on the stack: [sp] = k, [sp+16] = outer, [sp+32] = n, [sp+48] = row.
 */
function build_nested_with(
	access_func: AccessFunctionCallNode,
	row: Type,
	status: BuildStatus,
): void {
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const loop = `.Lnw_loop_${id}`;
	const done = `.Lnw_done_${id}`;
	build_node(access_func.params[0], status);
	ensure_newline(status);
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	build_node(access_func.params[1], status);
	ensure_newline(status);
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	emit_asm(status, `mov x1, #8\n`);
	emit_asm(status, `mul x0, x0, x1\n`);
	emit_asm(status, `add x0, x0, #8\n`);
	emit_malloc(status);
	emit_asm(status, `ldr x1, [sp]\n`);
	emit_asm(status, `str x1, [x0]\n`);
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	emit_asm(status, `mov x0, #0\n`);
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	emit_asm(status, `${loop}:\n`);
	emit_asm(status, `ldr x0, [sp]\n`);
	emit_asm(status, `ldr x1, [sp, #32]\n`);
	emit_asm(status, `cmp x0, x1\n`);
	emit_asm(status, `b.ge ${done}\n`);
	emit_asm(status, `ldr x0, [sp, #48]\n`);
	emit_deep_array_copy(status, row);
	emit_asm(status, `ldr x1, [sp]\n`);
	emit_asm(status, `ldr x2, [sp, #16]\n`);
	emit_asm(status, `add x2, x2, #8\n`);
	emit_asm(status, `mov x3, #8\n`);
	emit_asm(status, `madd x2, x1, x3, x2\n`);
	emit_asm(status, `str x0, [x2]\n`);
	emit_asm(status, `ldr x0, [sp]\n`);
	emit_asm(status, `add x0, x0, #1\n`);
	emit_asm(status, `str x0, [sp]\n`);
	emit_asm(status, `b ${loop}\n`);
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldr x0, [sp, #16]\n`);
	emit_asm(status, `add sp, sp, #64\n`);
}

/**
 * `xs + ys` / `xs * n` on a NESTED array (rewrite_array_operator): a fresh
 * outer buffer whose slots are deep copies of the source rows (`xs`'s then
 * `ys`'s, or `xs`'s `n` times over). Both arrays are heap base pointers.
 * Returns x0 = the outer buffer's base pointer. Loop state lives on the
 * stack: [sp] = k, [sp+16] = outer, [sp+32] = total, [sp+48] = ys or the
 * clamped count, [sp+64] = xs.
 */
function build_nested_op(
	target: BaseNode,
	access_func: AccessFunctionCallNode,
	row: Type,
	status: BuildStatus,
): void {
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const loop = `.Lno_loop_${id}`;
	const done = `.Lno_done_${id}`;
	const from_b = `.Lno_b_${id}`;
	const picked = `.Lno_src_${id}`;
	const is_add = access_func.nested_op === "add";
	build_node(target, status);
	ensure_newline(status);
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	build_node(access_func.params[0], status);
	ensure_newline(status);
	if (!is_add) {
		emit_asm(status, `cmp x0, #0\n`);
		emit_asm(status, `csel x0, x0, xzr, gt\n`);
	}
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	// total = len(xs) + len(ys), or len(xs) * count
	emit_asm(status, `ldr x1, [sp, #16]\n`);
	emit_asm(status, `ldr x1, [x1]\n`);
	emit_asm(status, `ldr x2, [sp]\n`);
	if (is_add) {
		emit_asm(status, `ldr x2, [x2]\n`);
		emit_asm(status, `add x0, x1, x2\n`);
	} else {
		emit_asm(status, `mul x0, x1, x2\n`);
	}
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	emit_asm(status, `mov x1, #8\n`);
	emit_asm(status, `mul x0, x0, x1\n`);
	emit_asm(status, `add x0, x0, #8\n`);
	emit_malloc(status);
	emit_asm(status, `ldr x1, [sp]\n`);
	emit_asm(status, `str x1, [x0]\n`);
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	emit_asm(status, `mov x0, #0\n`);
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	emit_asm(status, `${loop}:\n`);
	emit_asm(status, `ldr x0, [sp]\n`);
	emit_asm(status, `ldr x1, [sp, #32]\n`);
	emit_asm(status, `cmp x0, x1\n`);
	emit_asm(status, `b.ge ${done}\n`);
	// x0 = the source row for slot k
	emit_asm(status, `ldr x2, [sp, #64]\n`);
	emit_asm(status, `ldr x3, [x2]\n`);
	if (is_add) {
		emit_asm(status, `cmp x0, x3\n`);
		emit_asm(status, `b.ge ${from_b}\n`);
		emit_asm(status, `add x2, x2, #8\n`);
		emit_asm(status, `ldr x0, [x2, x0, lsl #3]\n`);
		emit_asm(status, `b ${picked}\n`);
		emit_asm(status, `${from_b}:\n`);
		emit_asm(status, `sub x0, x0, x3\n`);
		emit_asm(status, `ldr x2, [sp, #48]\n`);
		emit_asm(status, `add x2, x2, #8\n`);
		emit_asm(status, `ldr x0, [x2, x0, lsl #3]\n`);
		emit_asm(status, `${picked}:\n`);
	} else {
		emit_asm(status, `udiv x4, x0, x3\n`);
		emit_asm(status, `msub x0, x4, x3, x0\n`);
		emit_asm(status, `add x2, x2, #8\n`);
		emit_asm(status, `ldr x0, [x2, x0, lsl #3]\n`);
	}
	emit_deep_array_copy(status, row);
	emit_asm(status, `ldr x1, [sp]\n`);
	emit_asm(status, `ldr x2, [sp, #16]\n`);
	emit_asm(status, `add x2, x2, #8\n`);
	emit_asm(status, `str x0, [x2, x1, lsl #3]\n`);
	emit_asm(status, `ldr x0, [sp]\n`);
	emit_asm(status, `add x0, x0, #1\n`);
	emit_asm(status, `str x0, [sp]\n`);
	emit_asm(status, `b ${loop}\n`);
	emit_asm(status, `${done}:\n`);
	emit_asm(status, `ldr x0, [sp, #16]\n`);
	emit_asm(status, `add sp, sp, #80\n`);
}

/**
 * `shapes.set(i, v)` on a trait array: each slot OWNS a boxed handle (the
 * checker hoisted `v` into a trait-typed box temp). Destroy + free the
 * displaced handle through `<Trait>_destroy`, store the box, and drop the
 * box temp's own anchor — the slot is anchored itself (the literal), so
 * scope exit reclaims whatever the slot holds then.
 */
function build_trait_slot_set(
	node: AccessNode,
	access_func: AccessFunctionCallNode,
	trait_name: string,
	status: BuildStatus,
) {
	const name = (node.target as ValueNode).value;
	const box = (access_func.params[1] as ValueNode).value;
	const spill = allocate_stack_space(status, 8, 8);
	build_node(access_func.params[0], status);
	ensure_newline(status);
	emit_asm(status, `str x0, [x29, #${spill}]\n`);
	const param_reg = get_param_reg(name, status);
	if (param_reg) {
		emit_asm(status, `mov x9, ${param_reg}\n`);
	} else if (is_local_ref_var(name, status)) {
		emit_deref_var_address(status, "x9", name);
	} else if (
		status.function_array_params?.has(name) ||
		status.function_variadic_params?.has(name)
	) {
		emit_var_address(status, "x9", name);
		emit_asm(status, `ldr x9, [x9]\n`);
	} else {
		emit_var_address(status, "x9", name);
	}
	emit_asm(status, `ldr x1, [x29, #${spill}]\n`);
	emit_asm(status, `add x9, x9, x1, lsl #3\n`);
	emit_asm(status, `str x9, [x29, #${spill}]\n`);
	emit_asm(status, `ldr x0, [x9]\n`);
	emit_asm(status, `bl ${trait_name}_destroy\n`);
	emit_asm(status, `ldr x9, [x29, #${spill}]\n`);
	emit_asm(status, `ldr x0, [x9]\n`);
	emit_free(status);
	emit_var_load(status, "x0", box, 8);
	emit_asm(status, `ldr x9, [x29, #${spill}]\n`);
	emit_asm(status, `str x0, [x9]\n`);
	consume_anchor_slot(status, box);
}

/**
 * Wrap an inline fixed-size array field receiver (see build_access_method):
 * a frame slot holds the length word then a copy of the elements, and x0
 * becomes the slot's data pointer. Returns the slot, the parked source
 * address, and the byte count, for the copy-back after the call. Only by-value
 * `self` Array methods qualify — `ref self` (the `set` family) addresses the
 * receiver differently and the at/set paths handle fields inline.
 */
function inline_array_field_wrap(
	node: AccessNode,
	target_type: Type,
	method_self_is_ref: boolean,
	status: BuildStatus,
): { slot: number; src_slot: number; bytes: number } | undefined {
	if (method_self_is_ref) return undefined;
	if (!target_type.is_array || target_type.is_array_heap || target_type.elem) return undefined;
	if (target_type.storage_kind !== "stack_array" || target_type.is_view) return undefined;
	if (node.target.node_type !== "access") return undefined;
	if ((node.target as AccessNode).access.node_type !== "access_field") return undefined;
	const len_node = target_type.length;
	if (!len_node || len_node.node_type !== "value" || (len_node.start ?? -1) < 0) return undefined;
	const length = parseInt((len_node as ValueNode).value, 10);
	if (!(length > 0)) return undefined;
	const elem_struct = status.structs.find((s) => s.name === target_type.name && !s.is_simple_type);
	const elem_size = elem_struct
		? elem_struct.is_class
			? 8
			: get_struct_size(target_type.name, status)
		: aarch64_size(target_type.name);
	const bytes = Math.ceil((elem_size * length) / 8) * 8;
	const src_slot = allocate_stack_space(status, 8, 8);
	const slot = allocate_stack_space(status, 8 + bytes, 8);
	emit_asm(status, `str x0, [x29, #${src_slot}]\n`);
	emit_asm(status, `add x11, x29, #${slot}\n`);
	emit_asm(status, `mov x9, #${length}\n`);
	emit_asm(status, `str x9, [x11]\n`);
	for (let off = 0; off < bytes; off += 8) {
		emit_asm(status, `ldr x9, [x0, #${off}]\n`);
		emit_asm(status, `str x9, [x11, #${off + 8}]\n`);
	}
	emit_asm(status, `add x0, x11, #8\n`);
	return { slot, src_slot, bytes };
}
