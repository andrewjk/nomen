import type BuildStatus from "../build_c/BuildStatus.ts";
import array_struct_name from "../build_c/utils/array_struct.ts";
import decode_char_literal from "../build_common/decode_char_literal.ts";
import {
	has_destroy,
	is_trait_field_type,
	owned_fixed_string_array_length,
	struct_needs_auto_destroy,
	struct_needs_destroy,
} from "../build_common/destroy_analysis.ts";
import emission_label from "../build_common/emission_label.ts";
import { direct_string_fields, owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { resolve_struct_type } from "../build_common/mono_name.ts";
import {
	moved_variadic_elem_struct,
	moved_variadic_elem_trait,
} from "../build_common/moved_variadic.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import { box_clone_refs } from "../build_common/raw_refs.ts";
import scan_force_heap_strings from "../build_common/scan_force_heap_strings.ts";
import { moved_param_is_consumed } from "../build_common/scan_moved_param_consumed.ts";
import scan_reassigned_vars from "../build_common/scan_reassigned_vars.ts";
import string_literal_length from "../build_common/string_literal_length.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { trace_function } from "../build_common/trace.ts";
import { trait_slot_names } from "../build_common/trait_slots.ts";
import { get_built_in_type } from "../built_in_types.ts";
import { is_overloaded, mangled_label } from "../check/utils/function_overload.ts";
import { is_int_literal, to_decimal_string } from "../int_literal.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import RootNode from "../nodes/RootNode.ts";
import StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import build_foreign from "./build_foreign.ts";
import { boxable_value_struct_arg, emit_box_value_struct_arg } from "./build_function_call_node.ts";
import build_function_node, {
	emit_moved_variadic_teardown,
	type MovedVariadicSlot,
	peephole_function_body,
	rename_local_data_labels,
} from "./build_function_node.ts";
import build_node from "./build_node.ts";
import { check_c_fallback } from "./build_raw_node.ts";
import { emit_weak_invalidate_a64, ensure_runtime_for_method_a64 } from "./build_spawn_node.ts";
import { build_body_with_cursor } from "./emit_nir.ts";
import aarch64_size from "./utils/aarch64_size.ts";
import { emit_free, emit_malloc, emit_strdup } from "./utils/audit.ts";
import {
	emit_destroy_for_anchor_slot,
	emit_enum_payload_strdups_at,
	emit_field_destroys,
	release_heap_string_fields,
} from "./utils/auto_destroy.ts";
import { param_partial_moves } from "./utils/auto_destroy.ts";
import { ensure_box_clone_aarch64 } from "./utils/box_clone.ts";
import {
	emit_descriptor_address,
	materialize_func_value_a64,
	materialize_lambda_descriptor_a64,
} from "./utils/closure_a64.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import { find_enum_for_case } from "./utils/enum_case.ts";
import { emit_enum_payload_helpers_for } from "./utils/enum_payload_helpers.ts";
import { nir_regalloc_enabled, seed_function_allocations } from "./utils/nir_regalloc.ts";
import { owns_specialized_primitive_for } from "./utils/owning_buffer_specialize.ts";
import {
	emit_owning_buffer_destroy_aarch64,
	emit_owning_buffer_standalone_aarch64,
} from "./utils/owning_buffer_specialize.ts";
import {
	install_raw_reload_plan,
	raw_slot_reload_line,
	type RawParamReloadLine,
} from "./utils/raw_reload.ts";
import {
	NUM_REG_ARGS,
	overflow_placeholder,
	patch_overflow_placeholders,
} from "./utils/stack_args.ts";
import {
	frame_reservation,
	allocate_stack_space,
	emit_return_pair_restore,
	emit_return_pair_save,
} from "./utils/stack_var.ts";
import {
	emit_owning_array_string_specialize,
	emit_pair_store_to,
	emit_strdup_literal,
	emit_strdup_string,
} from "./utils/string_pair.ts";
import {
	get_enum_case_index,
	get_enum_sret_size,
	get_enum_size,
	get_field_has_offset,
	get_field_offset,
	get_field_offset_of_fields,
	get_struct_size,
	get_type_size,
	layout_fields,
	layout_header_size,
} from "./utils/struct_layout.ts";

export function emit_typed_store(
	status: BuildStatus,
	src_reg: string,
	dst_base: string,
	offset: number,
	size: number,
) {
	const wreg = src_reg.replace("x", "w");
	const addr = offset === 0 ? `[${dst_base}]` : `[${dst_base}, #${offset}]`;
	if (size === 1) {
		emit_asm(status, `strb ${wreg}, ${addr}\n`);
	} else if (size === 2) {
		emit_asm(status, `strh ${wreg}, ${addr}\n`);
	} else if (size === 4) {
		emit_asm(status, `str ${wreg}, ${addr}\n`);
	} else {
		emit_asm(status, `str ${src_reg}, ${addr}\n`);
	}
}

/**
 * Initialize a struct field whose default is an enum shorthand `.case`
 * (rewritten by the checker to `Enum_case` with is_enum_shorthand=true).
 * Returns true if handled. For a simple enum, emit the case index directly;
 * for an enum with associated data (a no-arg case), allocate a tag+payload
 * temp and struct-copy it into the field. Without this, the field-init
 * fallback would emit `adr xN, Enum_case`, which is an illegal text
 * relocation on macOS arm64.
 */
function init_enum_shorthand_field_default(
	node: StructNode,
	field: any,
	base_reg: string,
	status: BuildStatus,
): boolean {
	if (field.value?.node_type !== "value" || !field.value?.is_enum_shorthand) return false;
	const val = field.value.value;
	const found = find_enum_for_case(val, status);
	if (!found) return false;
	const enum_node = found.enum_node;
	const case_name = found.case_name;
	const case_index = get_enum_case_index(enum_node.name, case_name, status);
	if (case_index < 0) return false;
	const offset = get_field_offset(node.name, field.name, status);
	if (enum_node.has_associated_data) {
		// Build a tag+payload temp (tag at +0, zeroed payload) and copy it
		// word-by-word into the field slot.
		const enum_size = get_enum_size(enum_node.name, status);
		const temp_offset = (status.stack_size || 0) + 16;
		status.stack_size = (status.stack_size || 0) + 16 + enum_size;
		emit_asm(status, `mov x9, #${case_index}\n`);
		emit_asm(status, `str x9, [x29, #${temp_offset}]\n`);
		for (let off = 8; off < enum_size; off += 8) {
			emit_asm(status, `str xzr, [x29, #${temp_offset + off}]\n`);
		}
		const words = Math.ceil(enum_size / 8);
		for (let w = 0; w < words; w++) {
			emit_asm(status, `ldr x9, [x29, #${temp_offset + w * 8}]\n`);
			emit_asm(status, `str x9, [${base_reg}, #${offset + w * 8}]\n`);
		}
	} else {
		// Simple enum: case index is the whole value (8 bytes).
		emit_asm(status, `mov x1, #${case_index}\n`);
		emit_typed_store(status, "x1", base_reg, offset, 8);
	}
	return true;
}

/**
 * A default that is an empty value struct (`Buffer<T> keys = Buffer<T>()`) is built in the
 * field itself, not in a temp that is then copied. With no arguments there is nothing to
 * evaluate between setting the destination and the call. Returns false for anything else.
 */
function init_empty_value_default(
	field: DeclarationNode,
	offset: number,
	status: BuildStatus,
): boolean {
	const call = field.value as unknown as FunctionCallNode;
	const struct = status.structs.find((s) => s.name === field.type.name && !s.is_simple_type);
	if (!struct || struct.is_class || call.name !== struct.name) return false;
	if (call.params.length > 0 || call.field_overrides?.length) return false;
	const old_buffer = status.struct_return_buffer;
	const old_slot = status.return_buffer_stack_offset;
	emit_asm(status, `add x8, x19, #${offset}\n`);
	status.struct_return_buffer = "x8";
	status.return_buffer_stack_offset = undefined;
	build_node(field.value as BaseNode, status);
	ensure_newline(status);
	status.struct_return_buffer = old_buffer;
	status.return_buffer_stack_offset = old_slot;
	return true;
}

/**
 * A trait-typed field's default (B5): the field holds an owned boxed
 * handle, so a value-conformer default (`mv Speaker pet = Cat(1)`) is boxed
 * onto the heap and `null` stores a null handle. The instance is in x19.
 */
function init_trait_field_default(
	node: StructNode,
	field: DeclarationNode,
	status: BuildStatus,
): boolean {
	if (!field.value || !is_trait_field_type(field.type, status)) return false;
	const offset = get_field_offset(node.name, field.name, status);
	const value = field.value as BaseNode;
	if (value.node_type === "value" && (value as ValueNode).value === "null") {
		emit_asm(status, `str xzr, [x19, #${offset}]\n`);
		return true;
	}
	const conformer = boxable_value_struct_arg(status, value);
	if (conformer) {
		const slot = allocate_stack_space(status, 8, 8);
		emit_box_value_struct_arg(status, value, conformer, slot);
		emit_asm(status, `ldr x9, [x29, #${slot}]\n`);
		emit_asm(status, `str x9, [x19, #${offset}]\n`);
	} else {
		build_node(value, status);
		ensure_newline(status);
		emit_asm(status, `str x0, [x19, #${offset}]\n`);
	}
	return true;
}
/**
 * Initialize a nullable struct/scalar field's default value, returning true
 * if this field was handled (caller should `continue`). `base_reg` is the
 * struct base register (`x0` for auto-init, `x19` for custom-init).
 */
function init_nullable_field_default(
	node: StructNode,
	field: any,
	base_reg: string,
	status: BuildStatus,
): boolean {
	const scalar_nullable = is_nullable_scalar_type(field.type, status);
	if (!is_nullable_struct_type(field.type, status) && !scalar_nullable) return false;
	if (!field.value) return false;
	const offset = get_field_offset(node.name, field.name, status);
	const has_offset = get_field_has_offset(node.name, field.name, status);
	const is_null = field.value.node_type === "value" && (field.value as any).value === "null";
	if (is_null) {
		if (scalar_nullable) {
			// A 1-byte flag for scalar fields (matches C's unsigned char
			// member); nullable struct fields keep the 8-byte flag word.
			emit_asm(status, `strb wzr, [${base_reg}, #${has_offset}]\n`);
		} else {
			emit_asm(status, `str xzr, [${base_reg}, #${has_offset}]\n`);
		}
		return true;
	}
	if (scalar_nullable) {
		// Non-null scalar default: build the value (in x0) and store it at
		// its natural width, then set the 1-byte flag.
		build_node(field.value, status);
		ensure_newline(status);
		emit_scalar_store_from_x0(offset, field.type, base_reg, status);
		emit_asm(status, `mov w9, #1\n`);
		emit_asm(status, `strb w9, [${base_reg}, #${has_offset}]\n`);
		return true;
	}
	// Non-null default: build the value (a constructor) and copy it in.
	build_node(field.value, status);
	ensure_newline(status);
	// Result address in x0; copy word-by-word into the field.
	const field_size = get_struct_size(field.type.name, status);
	const words = Math.ceil(field_size / 8);
	for (let w = 0; w < words; w++) {
		emit_asm(status, `ldr x9, [x0, #${w * 8}]\n`);
		emit_asm(status, `str x9, [${base_reg}, #${offset + w * 8}]\n`);
	}
	emit_asm(status, `mov x9, #1\n`);
	emit_asm(status, `str x9, [${base_reg}, #${has_offset}]\n`);
	return true;
}

/**
 * Seed a defaulted fixed-size array field (`var int[4] h = [1, 2, 3, 4]`,
 * `= Array.with(0, 4)`) into its inline storage. An array literal stores
 * element by element; an array-returning call yields a heap `Array` buffer
 * (count at +0, elements from +8) whose element bytes are moved into the
 * field before the buffer is freed. Returns false for shapes it does not
 * handle (non-scalar elements), leaving them to the generic path.
 */
function init_fixed_array_field_default(
	node: StructNode,
	field: any,
	base_reg: string,
	status: BuildStatus,
): boolean {
	const t: Type = field.type;
	if (t.storage_kind !== "stack_array" || !t.length || t.elem) return false;
	const length = parseInt((t.length as ValueNode).value ?? "", 10);
	if (!(length > 0)) return false;
	const is_string = t.name === "string";
	if (!is_string && structs_named(status.structs, t.name).find((s) => !s.is_simple_type)) {
		return false;
	}
	const elem_size = is_string ? 16 : aarch64_size(t.name);
	const offset = get_field_offset(node.name, field.name, status);
	const value = field.value;
	const owns_elements = owned_fixed_string_array_length(node, t) > 0;
	if (value.node_type === "array") {
		const values = (value as { values: any[] }).values;
		values.forEach((v: any, i: number) => {
			status.last_result_is_heap = false;
			build_node(v, status);
			ensure_newline(status);
			const at = offset + i * elem_size;
			if (is_string) {
				// An owned `string[N]` field holds its own copy of each
				// element: a borrowed one (a literal) is copied in.
				if (owns_elements && !status.last_result_is_heap) emit_strdup(status);
				emit_pair_store_to(status, base_reg, at, "x0", "x1");
			} else {
				emit_typed_store(status, "x0", base_reg, at, elem_size);
			}
		});
		return true;
	}
	const is_call =
		value.node_type === "func_call" ||
		(value.node_type === "access" && value.access?.node_type === "access_func");
	if (!is_call) return false;
	build_node(value, status);
	ensure_newline(status);
	// Move the element bytes out of the heap buffer, then free it.
	let k = 0;
	const total = length * elem_size;
	for (; k + 8 <= total; k += 8) {
		emit_asm(status, `ldr x9, [x0, #${8 + k}]\n`);
		emit_asm(status, `str x9, [${base_reg}, #${offset + k}]\n`);
	}
	for (; k + 4 <= total; k += 4) {
		emit_asm(status, `ldr w9, [x0, #${8 + k}]\n`);
		emit_asm(status, `str w9, [${base_reg}, #${offset + k}]\n`);
	}
	for (; k < total; k += 1) {
		emit_asm(status, `ldrb w9, [x0, #${8 + k}]\n`);
		emit_asm(status, `strb w9, [${base_reg}, #${offset + k}]\n`);
	}
	emit_free(status);
	return true;
}

/**
 * A dynamic `Array<T>` field's literal default (`var string[] xs = ["a"]`):
 * a fresh heap buffer ([buf] = length, elements from [buf + 8]). A frame slot
 * holds the buffer while the elements are built, since an element
 * (`"a".copy()`) may call out. String literals
 * are copied in, so the field owns every slot and its destroy frees them all.
 * Returns false for an element type this doesn't lay out (enums with data).
 */
function init_heap_array_literal_default(
	field: any,
	offset: number,
	base_reg: string,
	status: BuildStatus,
): boolean {
	if (field.type.storage_kind !== "heap_array" || field.value?.node_type !== "array") return false;
	if (!can_build_array_literal(field.value, field.type, status)) return false;
	emit_heap_array_literal(field.value, field.type, status);
	emit_asm(status, `str x0, [${base_reg}, #${offset}]\n`);
	return true;
}

function can_build_array_literal(literal: any, type: Type, status: BuildStatus): boolean {
	// (An empty array holds no elements, so any type will do.)
	return literal.values.every((v: BaseNode) =>
		type.elem
			? v.node_type !== "array" || can_build_array_literal(v, type.elem, status)
			: !status.enums.some((e) => e.name === type.name && e.has_associated_data),
	);
}

/** Build an array literal as a heap buffer, leaving its address in x0. */
function emit_heap_array_literal(literal: any, t: Type, status: BuildStatus): void {
	const values = literal.values as BaseNode[];
	const is_string = t.name === "string" && !t.elem;
	const struct_name = t.type_args?.length ? mono_type_name(t.name, t.type_args) : t.name;
	const elem_struct = t.elem
		? undefined
		: structs_named(status.structs, struct_name).find((s) => !s.is_simple_type);
	const is_inline_struct = !!elem_struct && !elem_struct.is_class;
	let elem_size = aarch64_size(t.name);
	if (t.elem) elem_size = 8;
	else if (is_string) elem_size = 16;
	else if (is_inline_struct) elem_size = get_struct_size(struct_name, status);
	emit_asm(status, `mov x0, #${8 + values.length * elem_size}\n`);
	emit_malloc(status);
	emit_asm(status, `mov x9, #${values.length}\n`);
	emit_asm(status, `str x9, [x0]\n`);
	if (values.length === 0) return;
	const buffer = allocate_stack_space(status, 8, 8);
	emit_asm(status, `str x0, [x29, #${buffer}]\n`);
	values.forEach((v, i) => {
		const at = 8 + i * elem_size;
		if (t.elem && v.node_type === "array") {
			emit_heap_array_literal(v, t.elem, status);
		} else {
			status.last_result_is_heap = false;
			build_node(v, status);
			ensure_newline(status);
			// A borrowed string (a literal) is copied: the buffer owns it.
			if (is_string && !status.last_result_is_heap) emit_strdup(status);
		}
		emit_asm(status, `ldr x9, [x29, #${buffer}]\n`);
		if (is_string) {
			emit_pair_store_to(status, "x9", at, "x0", "x1");
		} else if (is_inline_struct) {
			// x0 is the address of the fresh struct, which moves into the slot.
			for (let w = 0; w < elem_size; w += 8) {
				emit_asm(status, `ldr x10, [x0, #${w}]\n`);
				emit_asm(status, `str x10, [x9, #${at + w}]\n`);
			}
		} else {
			emit_typed_store(status, "x0", "x9", at, elem_size);
		}
	});
	emit_asm(status, `ldr x0, [x29, #${buffer}]\n`);
}

/**
 * Initialize a field whose default is a non-literal EXPRESSION (a string op
 * like `"de" + "fault"`, a call returning a non-struct, a grouped expr, …):
 * evaluate it and store the result into the field slot. x0 carries the
 * result — a fat string as the (x0, x1) pair, a by-value struct as the sret
 * temp's address. A class's plain string field is strdup'd when the result
 * is not itself fresh heap (the field is freed unconditionally at destroy);
 * a value struct's heap-mv default is stored raw — the ctor-binding
 * sites record it (record_ctor_heap_default_fields) so scope exit frees it.
 */
function init_expr_field_default(
	node: StructNode,
	field: any,
	offset: number,
	base_reg: string,
	status: BuildStatus,
) {
	// Reset-first (the consumer contract for `last_result_is_heap`): the flag
	// must reflect exactly THIS default expression — a prior field's
	// heap-setting default (a call result) must not make a later
	// non-flag-setting default (a grouped literal) skip its strdup, or the
	// class field stores rodata its destroy frees (an invalid free).
	status.last_result_is_heap = false;
	build_node(field.value, status);
	ensure_newline(status);
	const t = field.type;
	const is_fat_string = t.name === "string" && !t.is_ref && !t.is_view && !t.is_array;
	if (is_fat_string) {
		// B1 cutover: an OWNING struct's plain string field is always
		// heap-owned — strdup a non-heap expression default so destroy can
		// free it unconditionally (the class-era rule).
		if ((node.is_class || owns_strings_uniformly(node)) && !status.last_result_is_heap) {
			// dup the (x0=ptr, x1=len) pair — the len half is preserved
			// across the call and the owned copy's pair lands in (x0, x1).
			emit_strdup_string(status);
		}
		emit_pair_store_to(status, base_reg, offset, "x0", "x1");
		return;
	}
	const field_struct = structs_named(status.structs, t.name).find((s) => !s.is_simple_type);
	if (field_struct?.is_class) {
		emit_typed_store(status, "x0", base_reg, offset, 8);
		return;
	}
	if (field_struct) {
		// A non-class struct default from a non-constructor expression is
		// not reachable today (the func_call branch above takes constructor
		// calls); a grouped/copy shape copies word-by-word defensively.
		const field_size = get_struct_size(t.name, status);
		const words = Math.ceil(field_size / 8);
		for (let w = 0; w < words; w++) {
			emit_asm(status, `ldr x9, [x0, #${w * 8}]\n`);
			emit_asm(status, `str x9, [${base_reg}, #${offset + w * 8}]\n`);
		}
		return;
	}
	emit_typed_store(status, "x0", base_reg, offset, get_type_size(t, status));
}

/** Store the scalar in x0 into `[base_reg + offset]` at its natural width. */
function emit_scalar_store_from_x0(
	offset: number,
	type: Type,
	base_reg: string,
	status: BuildStatus,
) {
	const name = type.name;
	if (name === "bool" || name === "char" || name === "int8" || name === "uint8") {
		emit_asm(status, `strb w0, [${base_reg}, #${offset}]\n`);
	} else if (name === "int16" || name === "uint16") {
		emit_asm(status, `strh w0, [${base_reg}, #${offset}]\n`);
	} else if (name === "int32" || name === "uint32") {
		emit_asm(status, `str w0, [${base_reg}, #${offset}]\n`);
	} else if (get_built_in_type(name)?.kind === "float") {
		emit_asm(status, `str d0, [${base_reg}, #${offset}]\n`);
	} else {
		emit_asm(status, `str x0, [${base_reg}, #${offset}]\n`);
	}
}

/**
 * Resolve a module-level `const` declaration's literal value (e.g.
 * `const int INF = 2147483647` → `"2147483647"`). Returns undefined when the
 * name isn't a top-level const or its initializer isn't a simple literal.
 *
 * Field-default initialization runs inline in `*_init` (`ldr xN, =SYM`), and
 * `=SYM` loads the symbol's ADDRESS while creating an illegal text-relocation
 * on macOS arm64 — resolving the value at compile time sidesteps both issues.
 */
function resolve_global_const_value(name: string, status: BuildStatus): string | undefined {
	const root = status.root as RootNode;
	for (const stmt of root?.statements ?? []) {
		if (stmt.node_type !== "declare") continue;
		const decl = stmt as DeclarationNode;
		if (decl.declaration !== "const" || decl.name !== name) continue;
		if (decl.value?.node_type === "value") {
			const val = (decl.value as ValueNode).value;
			if (/^(\+|-)?\d+$/.test(val) || val === "true" || val === "false") {
				return val;
			}
		}
		return undefined;
	}
	return undefined;
}

export default function build_struct_node(node: StructNode, status: BuildStatus) {
	if (node.is_generic) return;

	const is_nested = !!status.function_return_label;

	// The runtime is the library's dependency (ASYNC.md): if any
	// of this struct's raw bodies reference the concurrency runtime, pull it
	// in — keyed on body content, never on a type name (the old
	// `node.name === "Coroutine" || "Thread"` check is gone).
	for (const func of node.functions) {
		ensure_runtime_for_method_a64(func, status);
	}

	// A buffer of its own: each constructor, destructor and trait default is
	// searched and rewritten once it is built, which would otherwise go
	// through the whole program so far every time.
	const old_code = status.code;
	status.code = "";

	const custom_init = node.functions.find((f) => f.name === "#init" && f.has_body);

	if (node.is_simple_type) {
		// Simple types (string, int, …) have no ctor/fields to build, but
		// their METHOD bodies need current_struct so `self.length` resolves
		// through the fat-pair prologue (len in x20) instead of a stale
		// generic load.
		status.current_struct = node;
		build_struct_functions(node, status);
		status.current_struct = undefined;
	} else {
		status.current_struct = node;
		// The private field-wise `#init` a synthesized `copy()` builds with
		// when the written ones take other parameters (copy_synthesis): the
		// auto constructor under the overload's label.
		const copy_shell = node.functions.find((f) => f.is_copy_shell_init);
		if (!custom_init) {
			build_init_function(node, status);
		} else if (copy_shell) {
			build_init_function(node, status, mangled_label(copy_shell, node.name));
		}
		build_struct_functions(node, status);
		build_trait_functions(node, status);
		build_struct_traits(node, status);
		const destroy_func = node.functions.find((f) => f.name === "#destroy");
		if (destroy_func) {
			if (emit_owning_buffer_destroy_aarch64(node, status)) {
				// Specialized per-element destroy emitted for mv Buffer.
			} else if (!check_c_fallback(destroy_func, node.name, status)) {
				build_destroy_function(node, destroy_func, status);
			}
			// A finisher (`final func`) frees the fields without the user
			// `#destroy`: a fields-only twin for its teardown to call.
			if (!node.is_class && node.functions.some((f) => f.is_final)) {
				build_auto_destroy_function(node, status, `${node.name}_destroy_fields`);
			}
		} else if (node.is_class) {
			build_auto_destroy_function(node, status);
		} else if (struct_needs_auto_destroy(node, status)) {
			// A value struct that owns heap data through its fields (e.g.
			// `struct Person { var string name }`) needs an auto-generated
			// <Struct>_destroy: Buffer<T> calls T_destroy per element when T
			// is a mv value struct (per-element destroy on replace /
			// scope exit), and trait-conforming mv value structs dispatch
			// destroy through the vtable when boxed into HandleBuffer<Trait>.
			build_auto_destroy_function(node, status);
		}
		emit_enum_payload_helpers_for(node, status);
		for (const box of box_clone_refs(node, status.structs)) ensure_box_clone_aarch64(box, status);
		status.current_struct = undefined;
	}

	if (is_nested) {
		if (!status.nested_functions) status.nested_functions = "";
		status.nested_functions += status.code;
		status.code = old_code;
	} else {
		status.code = old_code + status.code;
	}
}

/**
 * Export a struct method for the precompiled System object. On macOS Mach-O,
 * bare L-prefixed names (`List_int_pop`) are treated as LOCAL and cannot be
 * `.globl`'d, so we export only the underscore form via an alias
 * (`_name = name`) — the user TU references `_name`. Only emitted for the
 * system TU; single-TU builds keep methods file-local (as before).
 */
function emit_method_export(label: string, status: BuildStatus) {
	if (status.emit_mode === "system" && status.platform !== "windows") {
		emit_asm(status, `.globl _${label}\n`);
		emit_asm(status, `_${label} = ${label}\n`);
	}
}

function build_destroy_function(node: StructNode, func: FunctionNode, status: BuildStatus) {
	const func_label = `${node.name}_destroy`;

	const old_scoped_declarations = status.scoped_declarations;

	const old_heap_strings = status.heap_strings;
	// trait_class_frames is scope-keyed; reset per body so a trait-typed local
	// in one body cannot leak into later bodies (see build_function_node).
	const old_trait_class_frames = status.trait_class_frames;
	status.trait_class_frames = undefined;
	// `moved` is name-keyed and per-body (see build_function_node): marks made
	// while the destroy body builds must not suppress a LATER body's cleanup
	// for an unrelated same-named local.
	const old_moved = status.moved;
	(status.moved as Set<string> | undefined) = undefined;
	const old_mv_owns_flag = status.mv_owns_flag;
	status.mv_owns_flag = undefined;
	const old_heap_string_arrays = status.heap_string_arrays;
	status.heap_string_arrays = undefined;
	const old_heap_class_arrays = status.heap_class_arrays;
	status.heap_class_arrays = undefined;
	const old_heap_array_vars = status.heap_array_vars;
	status.heap_array_vars = undefined;
	const old_stack_size = status.stack_size;
	const old_stack_offsets = status.stack_offsets;
	const old_param_regs = status.function_param_regs;
	const old_param_vars = status.function_param_vars;
	const old_return_label = status.function_return_label;
	// See build_struct_functions: clear the enclosing function's promotion
	// maps while the destroy body builds; restore afterwards.
	const old_register_allocations = status.register_allocations;
	const old_nir_site_allocs = status.nir_site_allocs;
	const old_callee_saved_regs = status.callee_saved_regs_used;
	status.register_allocations = undefined;
	status.nir_site_allocs = undefined;
	status.callee_saved_regs_used = undefined;

	status.scoped_declarations = [];
	status.heap_strings = new Set<string>();
	status.stack_size = 0;
	status.stack_offsets = new Map();

	const return_label = `.return_${func_label}`;
	status.function_return_label = return_label;

	const stack_placeholder = `STACK_SIZE_${func_label}`;

	emit_asm(status, `.p2align 2\n`);
	emit_asm(status, `${func_label}:\n`);
	emit_method_export(func_label, status);
	emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);
	emit_asm(status, `str x19, [sp, #-16]!\n`);
	emit_asm(status, `mov x19, x0\n`);
	// STRUCT_PLAN_3 N3: a class instance's destroy invalidates every
	// WeakHandle slot holding it (generation bump). x0 still holds self
	// here (`mov x19, x0` only copied it).
	if (node.is_class) {
		emit_weak_invalidate_a64(status, func_label);
	}

	status.function_param_regs = new Map();
	status.function_param_vars = new Set();
	status.function_param_regs.set("self", "x19");

	emit_asm(status, `sub sp, sp, #${stack_placeholder}\n`);
	emit_asm(status, `mov x29, sp\n`);

	status.buffer_data_cache = undefined;
	status.array_ptr_cache = undefined;
	// A destroy body's only param is self in callee-saved x19 (live across
	// the whole function), so there is nothing to reload — but the body must
	// not inherit the enclosing function's plan either.
	const old_destroy_raw_param_reloads = status.raw_param_reloads;
	install_raw_reload_plan(status, []);
	try {
		build_body_with_cursor(func, status);
	} finally {
		status.raw_param_reloads = old_destroy_raw_param_reloads;
	}

	// The body build may have claimed registers (loop promotion); the cast
	// defeats the assignment narrowing from the clear above.
	const destroy_claims = status.callee_saved_regs_used as Set<string> | undefined;
	const destroy_loop_regs = destroy_claims ? [...destroy_claims].sort() : [];
	status.callee_saved_regs_used = old_callee_saved_regs;
	status.register_allocations = old_register_allocations;
	status.nir_site_allocs = old_nir_site_allocs;

	if (destroy_loop_regs.length > 0) {
		const label = `${func_label}:`;
		const func_start = status.code.indexOf(label);
		const after_prologue =
			func_start !== -1 ? status.code.indexOf(`sub sp, sp, #${stack_placeholder}`, func_start) : -1;
		if (after_prologue !== -1) {
			let saves = "";
			for (const reg of destroy_loop_regs) {
				saves += `str ${reg}, [sp, #-16]!\n`;
			}
			status.code =
				status.code.slice(0, after_prologue) + saves + status.code.slice(after_prologue);
		}
	}

	// After the user body, recursively destroy all class-typed fields.
	// This ensures that grandchildren (and deeper) are freed, not just
	// direct children.
	// B1 cutover: OWNING structs join the class — their plain string fields
	// are uniformly heap (`_init` strdup's the seed, assignments strdup a
	// non-heap RHS), so the trailing walk in a user `#destroy` frees them.
	if (node.is_class || node.is_owning === true) {
		// A class's plain string fields are always heap-owned (`_init` strdup's
		// defaults, assignments strdup a non-heap RHS), so the trailing walk in
		// a user `#destroy` frees them.
		emit_field_destroys(status, node, "self", undefined, false, true);
	}

	emit_asm(status, `${return_label}:\n`);

	const total_stack = Math.ceil((status.stack_size || 0) / 16) * 16;
	status.code = status.code.replace(
		`sub sp, sp, #${stack_placeholder}`,
		frame_reservation(status, total_stack),
	);
	status.code = peephole_function_body(status.code, func_label);
	if (total_stack > 0) {
		emit_asm(status, `add sp, sp, #${total_stack}\n`);
	}

	for (let i = destroy_loop_regs.length - 1; i >= 0; i--) {
		emit_asm(status, `ldr ${destroy_loop_regs[i]}, [sp], #16\n`);
	}

	emit_asm(status, `ldr x19, [sp], #16\n`);
	emit_asm(status, `ldp x29, x30, [sp], #16\n`);
	emit_asm(status, `ret\n`);

	status.scoped_declarations = old_scoped_declarations;
	status.heap_strings = old_heap_strings;
	status.trait_class_frames = old_trait_class_frames;
	status.moved = old_moved;
	status.mv_owns_flag = old_mv_owns_flag;
	status.heap_string_arrays = old_heap_string_arrays;
	status.heap_class_arrays = old_heap_class_arrays;
	status.heap_array_vars = old_heap_array_vars;
	status.function_param_regs = old_param_regs;
	status.function_param_vars = old_param_vars;
	status.function_return_label = old_return_label;
	status.stack_size = old_stack_size;
	status.stack_offsets = old_stack_offsets;
}

/**
 * A class whose auto destroy only invalidates weak handles and destroys
 * one embedded value (`Box<T>`: `mov x0, x19; bl T_destroy`) needs no
 * frame on the common path. Rewrite it so the weak-handle guard runs first,
 * a frame exists only around the rare `__nomen_weak_invalidate` call, and
 * the payload destroy is a tail call: one call and one prologue fewer per
 * node in recursive teardowns (binarytrees, merkletrees).
 */
function frameless_wrapper_destroy(func_label: string, status: BuildStatus): void {
	const start = status.code.lastIndexOf(`\n${func_label}:\n`);
	if (start < 0) return;
	const text = status.code.slice(start + 1);
	const lines = text.split("\n");
	const at = (re: RegExp): number => lines.findIndex((l) => re.test(l.trim()));
	const frame_set = at(/^mov x29, sp$/);
	const ret_label = lines.indexOf(`.return_${func_label}:`);
	if (frame_set < 0 || ret_label < frame_set) return;
	const body = lines
		.slice(frame_set + 1, ret_label)
		.map((l) => l.trim())
		.filter((t) => t !== "" && !t.startsWith("//"));
	// `add x0, x19, #K` — or, before the peepholes fold it,
	// `mov x0, x19; add x0, x0, #K` — then the payload's destroy call.
	// A headerless wrapper (`__value` at offset 0) passes self as is:
	// `mov x0, x19` (or `add x0, x19, #0`) then the call.
	if (body.length === 3 && body[0] === "mov x0, x19")
		body.splice(0, 2, body[1].replace("x0, x0", "x0, x19"));
	if (body.length === 2 && body[0] === "mov x0, x19") body[0] = "add x0, x19, #0";
	if (body.length !== 2) return;
	const add = /^add x0, x19, #(\d+)$/.exec(body[0]);
	const call = /^bl ([A-Za-z_.$][\w.$]*)$/.exec(body[1]);
	if (!add || !call) return;
	// The epilogue must be exactly the standard one, and nothing else may
	// sit before the frame set besides the prologue, exports and the guard.
	const tail = lines.slice(ret_label + 1, ret_label + 4).map((l) => l.trim());
	if (tail.join("|") !== "ldr x19, [sp], #16|ldp x29, x30, [sp], #16|ret") return;
	const head = lines.slice(1, frame_set).map((l) => l.trim());
	const exports = head.filter((t) => t.startsWith(".globl ") || / = /.test(t));
	const guard = head.filter((t) => t.startsWith("adrp x9, ___nomen_weak_slots"));
	if (guard.length !== 1) return;
	// A headerless wrapper (`__value` at offset 0) hands self over
	// unchanged: no adjustment after the skip label. (The guard can't branch
	// straight to the payload destroy: a System type's destroy is an
	// external symbol in a user TU, which a conditional branch can't name.)
	const skip = `.Lnoweak_${func_label}`;
	const rewritten = [
		`${func_label}:`,
		...exports,
		`adrp x9, ___nomen_weak_slots@PAGE`,
		`add x9, x9, ___nomen_weak_slots@PAGEOFF`,
		`ldr x9, [x9]`,
		`cbz x9, ${skip}`,
		`stp x29, x30, [sp, #-16]!`,
		`str x0, [sp, #-16]!`,
		`bl ___nomen_weak_invalidate`,
		`ldr x0, [sp], #16`,
		`ldp x29, x30, [sp], #16`,
		`${skip}:`,
		...(add[1] === "0" ? [] : [`add x0, x0, #${add[1]}`]),
		`b ${call[1]}`,
		"",
	].join("\n");
	const end = ret_label + 4;
	status.code = status.code.slice(0, start + 1) + rewritten + lines.slice(end).join("\n");
}

function build_auto_destroy_function(
	node: StructNode,
	status: BuildStatus,
	func_label = `${node.name}_destroy`,
) {
	const old_scoped_declarations = status.scoped_declarations;

	const old_heap_strings = status.heap_strings;
	// trait_class_frames is scope-keyed; reset per body so a trait-typed local
	// in one body cannot leak into later bodies (see build_function_node).
	const old_trait_class_frames = status.trait_class_frames;
	status.trait_class_frames = undefined;
	const old_heap_string_arrays = status.heap_string_arrays;
	status.heap_string_arrays = undefined;
	const old_heap_class_arrays = status.heap_class_arrays;
	status.heap_class_arrays = undefined;
	const old_heap_array_vars = status.heap_array_vars;
	status.heap_array_vars = undefined;
	const old_stack_size = status.stack_size;
	const old_stack_offsets = status.stack_offsets;
	const old_param_regs = status.function_param_regs;
	const old_param_vars = status.function_param_vars;
	const old_return_label = status.function_return_label;

	status.scoped_declarations = [];
	status.heap_strings = new Set<string>();
	status.stack_size = 0;
	status.stack_offsets = new Map();

	const return_label = `.return_${func_label}`;
	status.function_return_label = return_label;

	const stack_placeholder = `STACK_SIZE_${func_label}`;

	emit_asm(status, `.p2align 2\n`);
	emit_asm(status, `${func_label}:\n`);
	emit_method_export(func_label, status);
	emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);
	emit_asm(status, `str x19, [sp, #-16]!\n`);
	emit_asm(status, `mov x19, x0\n`);
	// STRUCT_PLAN_3 N3: a class instance's destroy invalidates every
	// WeakHandle slot holding it (generation bump). x0 still holds self
	// here (`mov x19, x0` only copied it).
	if (node.is_class) {
		emit_weak_invalidate_a64(status, func_label);
	}

	status.function_param_regs = new Map();
	status.function_param_vars = new Set();
	status.function_param_regs.set("self", "x19");

	emit_asm(status, `sub sp, sp, #${stack_placeholder}\n`);
	emit_asm(status, `mov x29, sp\n`);

	// No user body — just reclaim the mv fields. `free_strings=true`, NOT
	// `node.is_class`: a `<T>_destroy` only ever runs on heap-owned storage, so
	// for BOTH shapes the plain string fields here are owned copies — a class's
	// are always heap-owned (`_init` strdup's defaults, assignments strdup a
	// non-heap RHS), and a VALUE struct's are the per-slot copies `store_T` /
	// `_copy` strdup'd (Buffer per-element teardown, the displaced-field
	// reclaim, the anchor-slot walk). This mirrors C's build_auto_destroy, which
	// frees string fields unconditionally. Plain parsed structs leave
	// `is_class` undefined, so gating on it would read as "don't free" and would
	// silently stop reclaiming those slots. Contrast struct-LOCAL scope exit
	// (emit_destroy_for_decl), which passes false because a local's string
	// field may still be a rodata literal.
	emit_field_destroys(status, node, "self", undefined, false, true);

	emit_asm(status, `${return_label}:\n`);

	const total_stack = Math.ceil((status.stack_size || 0) / 16) * 16;
	status.code = status.code.replace(
		`sub sp, sp, #${stack_placeholder}`,
		frame_reservation(status, total_stack),
	);
	status.code = peephole_function_body(status.code, func_label);
	if (total_stack > 0) {
		emit_asm(status, `add sp, sp, #${total_stack}\n`);
	}

	emit_asm(status, `ldr x19, [sp], #16\n`);
	emit_asm(status, `ldp x29, x30, [sp], #16\n`);
	emit_asm(status, `ret\n`);
	if (node.is_class) frameless_wrapper_destroy(func_label, status);

	status.scoped_declarations = old_scoped_declarations;
	status.heap_strings = old_heap_strings;
	status.trait_class_frames = old_trait_class_frames;
	status.heap_string_arrays = old_heap_string_arrays;
	status.heap_class_arrays = old_heap_class_arrays;
	status.heap_array_vars = old_heap_array_vars;
	status.function_param_regs = old_param_regs;
	status.function_param_vars = old_param_vars;
	status.function_return_label = old_return_label;
	status.stack_size = old_stack_size;
	status.stack_offsets = old_stack_offsets;
}

/**
 * Spill the still-live incoming ctor arg registers across a call, run
 * `emit_call`, then restore them (16-byte sp alignment preserved). The
 * auto-init loop consumes arg slots in field order — every register from
 * the current field's first slot onward still holds an argument a later
 * field store needs (e.g. `Named(name, hits)`: hits rides x3 and the
 * name-field's strdup call clobbers every caller-saved register).
 * Overflow args (slots ≥ 8) live in the caller's outgoing-args area,
 * which the callee cannot touch, so only x1–x7 ever need spilling.
 */
function with_live_arg_regs_spilled(
	status: BuildStatus,
	live_regs: string[],
	emit_call: () => void,
) {
	const odd = live_regs.length % 2 === 1;
	for (let r = 0; r + 1 < live_regs.length; r += 2) {
		emit_asm(status, `stp ${live_regs[r]}, ${live_regs[r + 1]}, [sp, #-16]!\n`);
	}
	if (odd) {
		emit_asm(status, `str ${live_regs[live_regs.length - 1]}, [sp, #-16]!\n`);
	}
	emit_call();
	if (odd) {
		emit_asm(status, `ldr ${live_regs[live_regs.length - 1]}, [sp], #16\n`);
	}
	for (let r = odd ? live_regs.length - 3 : live_regs.length - 2; r >= 0; r -= 2) {
		emit_asm(status, `ldp ${live_regs[r]}, ${live_regs[r + 1]}, [sp], #16\n`);
	}
}

function build_init_function(node: StructNode, status: BuildStatus, label?: string) {
	const func_name = label ?? `${node.name}_init`;
	const required_fields = node.fields.filter((f) => f.value == null);

	const old_stack_size = status.stack_size;
	const old_stack_offsets = status.stack_offsets;
	status.stack_size = 0;
	status.stack_offsets = new Map();

	const stack_placeholder = `STACK_SIZE_${func_name}`;

	emit_asm(status, `.p2align 2\n`);
	emit_asm(status, `${func_name}:\n`);
	emit_method_export(func_name, status);
	emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);
	// self lives in x19 across the whole init so a defaulted struct field
	// (e.g. `var Inner child = Inner()`) can run a constructor call without
	// losing the destination pointer — the call sequence clobbers x0 with
	// the return-temp address.
	emit_asm(status, `str x19, [sp, #-16]!\n`);
	emit_asm(status, `mov x19, x0\n`);
	emit_asm(status, `sub sp, sp, #${stack_placeholder}\n`);
	emit_asm(status, `mov x29, sp\n`);

	// Word 0 is written exactly once: the traits table, the constructed
	// stamp, or (a class, which carries neither) zero.

	// If the struct conforms to any trait, install its vtable pointer at
	// offset 0 (the reserved VT_SIZE slot) so trait-typed dispatch can resolve
	// the concrete methods/fields. Mirrors the C backend's `self._vt =
	// &_Struct_traits`.
	if (layout_header_size(node) > 0) {
		if (node.traits.length > 0) {
			// adrp+add (not adr): the vtable lives in the __DATA segment, so the
			// cross-section address needs page-relative addressing on Mach-O.
			emit_asm(status, `adrp x9, _${node.name}_traits@PAGE\n`);
			emit_asm(status, `add x9, x9, _${node.name}_traits@PAGEOFF\n`);
			emit_asm(status, `str x9, [x19]\n`);
		} else if (!node.is_class) {
			// Constructed stamp: a value struct's word 0 is non-zero for every
			// constructed instance (the traits table for conformers, the constant
			// 1 here), so a mv Buffer's per-slot destroy can distinguish a
			// live element from a zeroed (unconstructed / moved-out) cap slot —
			// the inline counterpart of HandleBuffer's NULL pointer-slot guard.
			emit_asm(status, `mov x9, #1\n`);
			emit_asm(status, `str x9, [x19]\n`);
		} else {
			emit_asm(status, `str xzr, [x19]\n`);
		}
	}
	const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
	// Fat-string fields consume TWO AAPCS slots (ptr, len pair) — track the
	// register-slot index separately from the field index.
	let ctor_slot = 1;
	for (let i = 0; i < required_fields.length; i++) {
		const field = required_fields[i];
		const offset = get_field_offset(node.name, field.name, status);
		// x19 is the destination (self pointer); field i arrives in slot i+1
		// (x1, x2, …). Slots past x7 arrive in the caller's outgoing stack
		// area; with one callee-saved push (x19) between `stp x29, x30` and
		// `sub sp, sp, #STACK_SIZE`, slot (8+k) lives at the per-arg
		// placeholder offset patched once the local frame size is known.
		const slot = ctor_slot;
		// A fat-string FIELD consumes two AAPCS slots (ptr, len) — but a
		// fixed-size string ARRAY field (`var string[2] args`) arrives as
		// ONE pointer to the caller's row data and is copied element-wise
		// by the array branch below. A `view T` field is likewise a
		// (ptr, len) pair: two slots, stored raw (never strdup'd).
		const field_is_view = !!field.type.is_view && !field.type.is_array;
		const field_is_fat_string =
			field.type.name === "string" &&
			!field.type.is_view &&
			!field.type.is_ref &&
			!field.type.is_array;
		const field_is_nullable_scalar = is_nullable_scalar_type(field.type, status);
		if (field_is_view || field_is_fat_string || field_is_nullable_scalar) ctor_slot += 2;
		else ctor_slot += 1;
		let src_reg: string;
		if (slot < NUM_REG_ARGS) {
			src_reg = param_regs[slot - 1];
		} else {
			const k = slot - NUM_REG_ARGS;
			emit_asm(status, `ldr x10, [x29, #${overflow_placeholder(func_name, k)}]\n`);
			src_reg = "x10";
		}
		// A view FIELD stores both halves of the incoming pair verbatim —
		// it is a non-mv borrow, so no duplication ever happens.
		if (field_is_view) {
			const len_src = slot + 1 < NUM_REG_ARGS ? param_regs[slot] : undefined;
			if (len_src) {
				emit_pair_store_to(status, "x19", offset, src_reg, len_src);
			} else {
				// Pair straddles the register/overflow boundary.
				const k2 = slot + 1 - NUM_REG_ARGS;
				emit_asm(status, `str ${src_reg}, [x19, #${offset}]\n`);
				emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_name, k2)}]\n`);
				emit_asm(status, `str x9, [x19, #${offset + 8}]\n`);
			}
			continue;
		}
		// A nullable SCALAR field (`T? f`, no default) arrives as a (value,
		// flag) pair: store the value at its natural width and the 1-byte
		// `_has` flag from the next slot.
		if (field_is_nullable_scalar) {
			emit_typed_store(status, src_reg, "x19", offset, aarch64_size(field.type.name));
			const has_off = get_field_has_offset(node.name, field.name, status);
			if (slot + 1 < NUM_REG_ARGS) {
				const flag_reg = param_regs[slot].replace("x", "w");
				emit_asm(status, `strb ${flag_reg}, [x19, #${has_off}]\n`);
			} else {
				const k2 = slot + 1 - NUM_REG_ARGS;
				emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_name, k2)}]\n`);
				emit_asm(status, `strb w9, [x19, #${has_off}]\n`);
			}
			continue;
		}
		// A fat-string field stores both halves: ptr from its slot, len from
		// the next slot. A CLASS's — or, B1 cutover, an OWNING struct's —
		// plain string field is always heap-owned — strdup the caller's
		// (possibly rodata) ptr half so destroy can free it unconditionally.
		if (field_is_fat_string) {
			const len_src = slot + 1 < NUM_REG_ARGS ? param_regs[slot] : undefined;
			if ((node.is_class || owns_strings_uniformly(node)) && !field.type.is_ref) {
				// Always-heap string fields strdup the ptr
				// half. A NULL ptr half (a `null` argument) must NOT be
				// strdup'd (the wrapper strlens it) — skip the copy and store
				// the raw pair; the destroy's free(NULL) is a no-op. The
				// strdup wrapper call clobbers every caller-saved register,
				// so EVERY still-live incoming arg register (this field's
				// pair plus all later fields' registers) must be spilled
				// across it.
				// Keyed on the per-build status counter — a module-level counter
				// would drift across builds in one process (the emit_nir
				// byte-identity harness compiles twice and diffing labels would
				// fail it).
				const skip_label = `.field_strdup_skip_${(status.label_counter =
					(status.label_counter ?? 0) + 1)}`;
				emit_asm(status, `cbz ${src_reg}, ${skip_label}\n`);
				with_live_arg_regs_spilled(status, param_regs.slice(slot - 1), () => {
					emit_asm(status, `mov x0, ${src_reg}\n`);
					// Length-based copy: the len half is the next slot.
					if (len_src) {
						emit_asm(status, `mov x1, ${len_src}\n`);
					} else {
						const k2 = slot + 1 - NUM_REG_ARGS;
						emit_asm(status, `ldr x1, [x29, #${overflow_placeholder(func_name, k2)}]\n`);
					}
					emit_strdup_string(status);
				});
				// Write the strdup'd pointer back AFTER the pops — the restored
				// live registers include src_reg's slot and would clobber it.
				emit_asm(status, `mov ${src_reg}, x0\n`);
				emit_asm(status, `${skip_label}:\n`);
			}
			if (len_src) {
				emit_pair_store_to(status, "x19", offset, src_reg, len_src);
			} else {
				// Pair straddles the register/overflow boundary.
				const k2 = slot + 1 - NUM_REG_ARGS;
				emit_asm(status, `str ${src_reg}, [x19, #${offset}]\n`);
				emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_name, k2)}]\n`);
				emit_asm(status, `str x9, [x19, #${offset + 8}]\n`);
			}
			continue;
		}
		// A NESTED-array field is a heap outer-buffer pointer — the inline
		// fixed-array staging below would write rows into the struct bytes.
		if (
			field.type.is_array &&
			!field.type.elem &&
			field.type.length &&
			(field.type.length.start ?? -1) >= 0
		) {
			// A fixed-size string array's elements are fat (ptr, len) pairs:
			// 16-byte stride, copied as a pair — an 8-byte word copy would
			// leave every len half holding garbage.
			const elem_is_fat_string = field.type.name === "string";
			const owns_string_elements = owned_fixed_string_array_length(node, field.type) > 0;
			// A STRUCT element's stride is its layout size (trait-declared
			// fields included) — `aarch64_size` would say 8 (a pointer
			// width), corrupting every element after the first and leaving
			// the field's tail unwritten.
			const elem_struct = elem_is_fat_string
				? undefined
				: structs_named(status.structs, field.type.name).find(
						(s) => !s.is_simple_type && !s.is_class && !s.is_generic,
					);
			const element_size = elem_is_fat_string
				? 16
				: elem_struct
					? get_struct_size(field.type.name, status)
					: aarch64_size(field.type.name);
			const length = parseInt((field.type.length as ValueNode).value || "0");
			// An OWNING element struct's string fields (trait-declared
			// included — layout_fields) arrive SHARING the caller's row
			// buffers: the row's per-element destroy frees its own copies at
			// its scope exit, so the field would hold dangling pointers.
			// strdup each in place after the byte copy — the same uniform-
			// heap normalization the single-string-field arm above applies.
			const detach_fields =
				elem_struct && owns_strings_uniformly(elem_struct)
					? layout_fields(elem_struct, status).filter(
							(f) =>
								!f.type.is_ref && !f.type.is_view && !f.type.is_array && f.type.name === "string",
						)
					: [];
			const elem_field_offsets = detach_fields.map((f) =>
				get_field_offset_of_fields(layout_fields(elem_struct!, status), f.name, status),
			);
			const copy_elements = () => {
				for (let e = 0; e < length; e++) {
					const byte_offset = e * element_size;
					if (elem_is_fat_string) {
						emit_asm(status, `ldp x9, x10, [${src_reg}, #${byte_offset}]\n`);
						emit_asm(status, `stp x9, x10, [x19, #${offset + byte_offset}]\n`);
						if (owns_string_elements) {
							// An owned `string[N]` field copies each element: the
							// caller's row frees its own at its scope exit. The
							// copy calls out, so src_reg is parked across it.
							emit_asm(status, `str ${src_reg}, [sp, #-16]!\n`);
							emit_asm(status, `ldp x0, x1, [x19, #${offset + byte_offset}]\n`);
							emit_strdup_string(status);
							emit_asm(status, `ldr ${src_reg}, [sp], #16\n`);
							emit_asm(status, `str x0, [x19, #${offset + byte_offset}]\n`);
						}
					} else if (elem_struct) {
						const words = Math.ceil(element_size / 8);
						for (let w = 0; w < words; w++) {
							emit_asm(status, `ldr x9, [${src_reg}, #${byte_offset + w * 8}]\n`);
							emit_asm(status, `str x9, [x19, #${offset + byte_offset + w * 8}]\n`);
						}
						for (const sfo of elem_field_offsets) {
							// Address every strdup through x19 (callee-saved, the
							// parked self) — a scratch register would not survive
							// the strdup wrapper's call.
							const slot_off = offset + byte_offset + sfo;
							emit_asm(status, `ldr x0, [x19, #${slot_off}]\n`);
							const skip = `.arr_elem_strdup_skip_${(status.label_counter =
								(status.label_counter ?? 0) + 1)}`;
							emit_asm(status, `cbz x0, ${skip}\n`);
							// The copy's calls clobber the caller-saved src_reg
							// (later elements still read through it) — park it.
							emit_asm(status, `str ${src_reg}, [sp, #-16]!\n`);
							emit_asm(status, `ldr x1, [x19, #${slot_off + 8}]\n`);
							emit_strdup_string(status);
							emit_asm(status, `ldr ${src_reg}, [sp], #16\n`);
							emit_asm(status, `str x0, [x19, #${slot_off}]\n`);
							emit_asm(status, `${skip}:\n`);
						}
					} else {
						emit_asm(status, load_element(src_reg, byte_offset, element_size));
						emit_asm(status, store_element("x19", offset + byte_offset, element_size));
					}
				}
			};
			// The in-place strdups call through the wrapper (clobbering every
			// caller-saved register, src_reg and the still-live later fields'
			// arg registers included) — spill them across the copy, the same
			// contract as the single-string-field arm above.
			if (detach_fields.length > 0 || owns_string_elements) {
				with_live_arg_regs_spilled(status, param_regs.slice(slot - 1), copy_elements);
			} else {
				copy_elements();
			}
		} else if (
			!field.type.is_ref &&
			(field.type.is_array
				? undefined
				: status.enums.find((e) => e.name === field.type.name && e.has_associated_data))
		) {
			// Enum-with-data field: the argument arrives BY ADDRESS (the
			// case-construction temp's blob — build_constructor_params passes
			// mv enums by address). Copy the whole blob (tag + payloads),
			// then strdup the ACTIVE case's string payloads in place — the
			// blob shares them with the source temp, which frees its own
			// copies at scope exit; the field must own independent copies.
			// Reference payloads transfer ownership with the blob.
			const enum_name = field.type.name;
			const enum_size = get_enum_size(enum_name, status);
			const words = Math.ceil(enum_size / 8);
			for (let w = 0; w < words; w++) {
				emit_asm(status, `ldr x9, [${src_reg}, #${w * 8}]\n`);
				emit_asm(status, `str x9, [x19, #${offset + w * 8}]\n`);
			}
			// (The copies are calls, which don't keep the later fields' arguments.)
			with_live_arg_regs_spilled(status, param_regs.slice(slot - 1), () =>
				emit_enum_payload_strdups_at(status, enum_name, "x19", offset),
			);
		} else if (
			!field.type.is_ref &&
			// A heap `Array<T>` field holds the buffer pointer; its type name
			// keys the ELEMENT struct, which it must not be copied as.
			field.type.storage_kind !== "heap_array" &&
			structs_named(status.structs, field.type.name).find((s) => !s.is_simple_type && !s.is_class)
		) {
			// Struct/tuple field: copy word-by-word from the param register
			// (which holds a pointer to the struct value). x9 is the copy
			// scratch so we don't clobber the source pointer in src_reg.
			// (Class fields hold a pointer and are handled by the plain store
			// path below.)
			const field_size = get_struct_size(field.type.name, status);
			const words = Math.ceil(field_size / 8);
			for (let w = 0; w < words; w++) {
				emit_asm(status, `ldr x9, [${src_reg}, #${w * 8}]\n`);
				emit_asm(status, `str x9, [x19, #${offset + w * 8}]\n`);
			}
			// A nullable struct value field (`T? f`) is passed at the call
			// site as combined `[struct | flag]` storage. After copying the
			// struct value words above, also copy the companion `_has` flag
			// (the 8-byte word immediately after the struct value in the
			// source) into the field's has-offset in self.
			if (is_nullable_struct_type(field.type, status)) {
				const has_off = get_field_has_offset(node.name, field.name, status);
				emit_asm(status, `ldr x9, [${src_reg}, #${field_size}]\n`);
				emit_asm(status, `str x9, [x19, #${has_off}]\n`);
			}
		} else {
			// Plain `string` fields never reach here: they take the
			// fat-string branch above (which strdups owned ones) and continue.
			const field_size = get_type_size(field.type, status);
			emit_typed_store(status, src_reg, "x19", offset, field_size);
		}
	}

	for (const field of node.fields) {
		if (field.value) {
			if (init_trait_field_default(node, field, status)) continue;
			if (init_nullable_field_default(node, field, "x19", status)) continue;
			if (init_enum_shorthand_field_default(node, field, "x19", status)) continue;
			if (init_fixed_array_field_default(node, field, "x19", status)) continue;
			const offset = get_field_offset(node.name, field.name, status);
			const val = field.value.node_type === "value" ? (field.value as any).value : undefined;
			// A defaulted `view T` field: a string literal borrows its static
			// storage via the pair store below; anything else zeroes the pair
			// (a scalar has no meaningful slice identity). Never strdup'd —
			// views are non-mv.
			if (
				field.type.is_view &&
				!field.type.is_array &&
				!(typeof val === "string" && val.startsWith('"'))
			) {
				emit_pair_store_to(status, "x19", offset, "xzr", "xzr");
				continue;
			}
			if (field.value.node_type === "value") {
				if (val === "true") {
					emit_asm(status, `mov x1, #1\n`);
				} else if (val === "false") {
					emit_asm(status, `mov x1, #0\n`);
				} else if (val === "null") {
					// A `null` default on a fat string field zeroes BOTH halves:
					// the generic single-word store below would leave the len
					// half holding garbage (every later == null / use reads the
					// pair). Non-string fields keep the single-word store.
					if (
						field.type.name === "string" &&
						!field.type.is_ref &&
						!field.type.is_view &&
						!field.type.is_array
					) {
						emit_asm(status, `mov x1, #0\n`);
						emit_asm(status, `mov x2, #0\n`);
						emit_pair_store_to(status, "x19", offset, "x1", "x2");
						continue;
					}
					emit_asm(status, `mov x1, #0\n`);
				} else if (/^(\+|-)*\d+$/.test(val) || is_int_literal(val)) {
					// Hex/binary/octal and `_`-grouped literals too: `ldr =` takes
					// only the decimal spelling.
					emit_asm(status, `ldr x1, =${to_decimal_string(val)}\n`);
				} else if (/^(\+|-)*\d+\.\d+$/.test(val)) {
					// A float literal default: a .double pool entry loaded as BITS
					// (floats ride x registers as bit patterns on this backend).
					const label = `_fdefault_${func_name}_${field.name}`;
					const data = `${label}: .double ${val}\n.p2align 3\n`;
					// Always pool via function_data — the ctor flushes it after its
					// ret (the auto ctor never sets function_return_label, so an
					// inline emit would land .double bytes IN the instruction
					// stream).
					status.function_data = (status.function_data ?? "") + data;
					emit_asm(status, `adr x1, ${label}\n`);
					emit_asm(status, `ldr x1, [x1]\n`);
				} else if (val.startsWith('"')) {
					const label = `_str_${func_name}_${field.name}`;
					status.strings!.set(label, val);
					emit_asm(status, `adr x1, ${label}\n`);
					// A class's — or, B1 cutover, an OWNING struct's — default
					// string literal must be heap-owned — the field is freed
					// unconditionally at destroy. (The literal `bl _strdup` is
					// rewritten to the audit wrapper by build.ts's final sweep.)
					if (
						(node.is_class || owns_strings_uniformly(node)) &&
						field.type.name === "string" &&
						!field.type.is_array &&
						!field.type.is_ref &&
						!field.type.is_view
					) {
						emit_asm(status, `mov x0, x1\n`);
						emit_strdup_literal(status, string_literal_length(val));
						emit_asm(status, `mov x1, x0\n`);
					}
					// Fat-string default: carry the compile-time length half,
					// then skip the generic single-word store below.
					emit_asm(status, `mov x2, #${string_literal_length(val)}\n`);
					if (offset + 8 > 504) {
						emit_pair_store_to(status, "x19", offset, "x1", "x2");
					} else {
						emit_pair_store_to(status, "x19", offset, "x1", "x2");
					}
					continue;
				} else if (field.type.name === "func") {
					// A func-typed default is a function VALUE: store its
					// closure DESCRIPTOR (CLOSURE.md) — the raw
					// code address can't be invoked through { code, env }.
					const fn = (field.value as any).resolved_function;
					const desc = fn
						? materialize_func_value_a64(fn, status)
						: emission_label((field.value as any) ?? { name: val });
					emit_descriptor_address(status, "x1", desc);
				} else {
					// Non-literal default: a module-level const reference
					// (e.g. `var int hi = INF` with `const int INF = …`).
					// `ldr xN, =SYM` loads the symbol's ADDRESS and creates an
					// illegal text-relocation on macOS arm64; resolve the
					// const's value at compile time, falling back to
					// PC-relative adr + typed load of the stored value.
					const resolved = decode_char_literal(val) ?? resolve_global_const_value(val, status);
					if (resolved !== undefined) {
						emit_asm(status, `ldr x1, =${resolved}\n`);
					} else {
						const vsize = get_type_size(field.type, status);
						emit_asm(status, `adr x1, ${val}\n`);
						if (vsize <= 1) {
							emit_asm(status, `ldrb w1, [x1]\n`);
						} else if (vsize <= 2) {
							emit_asm(status, `ldrh w1, [x1]\n`);
						} else if (vsize <= 4) {
							emit_asm(status, `ldr w1, [x1]\n`);
						} else {
							emit_asm(status, `ldr x1, [x1]\n`);
						}
					}
				}
				emit_typed_store(status, "x1", "x19", offset, get_type_size(field.type, status));
			} else if (
				field.value.node_type === "func_call" &&
				structs_named(status.structs, field.type.name).find((s) => !s.is_simple_type)
			) {
				// Run the constructor (e.g. `Inner()`); the call sequence
				// leaves x0 pointing at the return-value temp. Copy the
				// result word-by-word into the field slot. self lives in
				// x19, so it survives the call.
				if (init_empty_value_default(field, offset, status)) continue;
				build_node(field.value, status);
				ensure_newline(status);
				const field_struct = structs_named(status.structs, field.type.name).find(
					(s) => !s.is_simple_type,
				)!;
				if (field_struct.is_class) {
					// A CLASS-typed field stores the heap instance POINTER
					// the constructor returned — struct-copying the
					// instance's bytes would embed it inline (corrupting
					// every following field AND overflowing the malloc'd
					// self block, whose layout gives a class field 8
					// bytes).
					emit_typed_store(status, "x0", "x19", offset, 8);
				} else {
					const field_size = get_struct_size(field.type.name, status);
					const words = Math.ceil(field_size / 8);
					for (let w = 0; w < words; w++) {
						emit_asm(status, `ldr x9, [x0, #${w * 8}]\n`);
						emit_asm(status, `str x9, [x19, #${offset + w * 8}]\n`);
					}
				}
			} else if (field.value.node_type === "func" && field.type.name === "func") {
				// A lambda default: its definition emits as a function (buffered
				// after the current one via the nested-func path — forced here,
				// the auto-init builder runs without a return label) and the
				// symbol IS the code address, stored directly.
				const prev_return_label = status.function_return_label;
				status.function_return_label = `.return_${func_name}`;
				build_function_node(field.value as FunctionNode, status);
				status.function_return_label = prev_return_label;
				ensure_newline(status);
				// The field stores the lambda's closure DESCRIPTOR
				// (CLOSURE.md).
				const desc = materialize_lambda_descriptor_a64(field.value as FunctionNode, status);
				emit_descriptor_address(status, "x1", desc);
				emit_typed_store(status, "x1", "x19", offset, 8);
			} else {
				if (!init_heap_array_literal_default(field, offset, "x19", status)) {
					init_expr_field_default(node, field, offset, "x19", status);
				}
			}
		}
	}

	// Default fields from traits (mirrors the C backend's auto-init): a
	// trait-declared field not overridden by the struct gets its default
	// seeded here. Without this, trait default fields (e.g. a `string` tag)
	// were left holding garbage in the malloc'd instance.
	for (const trait_name of node.traits) {
		const trait = status.traits.find((t) => t.name === trait_name);
		if (!trait) continue;
		for (const field of trait.fields) {
			if (!field.value) continue;
			if (node.fields.find((nf) => nf.name === field.name)) continue;
			if (init_trait_field_default(node, field, status)) continue;
			const offset = get_field_offset(node.name, field.name, status);
			const val = field.value.node_type === "value" ? (field.value as any).value : undefined;
			// A `null` default on a nullable trait field clears the companion
			// flag (scalar: 1 byte; struct: 8-byte word); the value is unused.
			if (
				val === "null" &&
				(is_nullable_scalar_type(field.type, status) || is_nullable_struct_type(field.type, status))
			) {
				const has_off = get_field_has_offset(node.name, field.name, status);
				if (is_nullable_scalar_type(field.type, status)) {
					emit_asm(status, `strb wzr, [x19, #${has_off}]\n`);
				} else {
					emit_asm(status, `str xzr, [x19, #${has_off}]\n`);
				}
				continue;
			}
			const is_fat_string =
				field.type.name === "string" &&
				!field.type.is_ref &&
				!field.type.is_view &&
				!field.type.is_array;
			if (is_fat_string && val === "null") {
				emit_asm(status, `mov x1, #0\n`);
				emit_asm(status, `mov x2, #0\n`);
				emit_pair_store_to(status, "x19", offset, "x1", "x2");
				continue;
			}
			if (is_fat_string && typeof val === "string" && val.startsWith('"')) {
				const label = `_str_${func_name}_${field.name}`;
				status.strings!.set(label, val);
				emit_asm(status, `adr x1, ${label}\n`);
				// A class's — or, B1 cutover, an OWNING struct's — default
				// string literal must be heap-owned (the field is freed
				// unconditionally at destroy).
				if (node.is_class || owns_strings_uniformly(node)) {
					emit_asm(status, `mov x0, x1\n`);
					emit_strdup_literal(status, string_literal_length(val));
					emit_asm(status, `mov x1, x0\n`);
				}
				emit_asm(status, `mov x2, #${string_literal_length(val)}\n`);
				emit_pair_store_to(status, "x19", offset, "x1", "x2");
				continue;
			}
			build_node(field.value, status);
			ensure_newline(status);
			emit_typed_store(status, "x0", "x19", offset, get_type_size(field.type, status));
		}
	}

	emit_asm(status, `.return_${func_name}:\n`);

	const total_stack = Math.ceil((status.stack_size || 0) / 16) * 16;
	status.code = status.code.replace(
		`sub sp, sp, #${stack_placeholder}`,
		frame_reservation(status, total_stack),
	);
	// Resolve overflow-arg placeholders. The only `str xN, [sp, #-16]!`
	// between `stp x29, x30` and `sub sp, sp, #STACK_SIZE` is the x19 push, so
	// callee_saved_pushes = 1.
	status.code = patch_overflow_placeholders(status.code, func_name, 1, total_stack);
	status.code = peephole_function_body(status.code, func_name);
	if (total_stack > 0) {
		emit_asm(status, `add sp, sp, #${total_stack}\n`);
	}
	emit_asm(status, `ldr x19, [sp], #16\n`);
	emit_asm(status, `ldp x29, x30, [sp], #16\n`);
	emit_asm(status, `ret\n`);

	// Field defaults may have pooled .double literals — flush them into the
	// dead zone after the ret (build_function_node's own flush never runs
	// for constructors; these are built outside it).
	if (status.function_data) {
		emit_asm(status, status.function_data);
		status.function_data = undefined;
	}

	status.stack_size = old_stack_size;
	status.stack_offsets = old_stack_offsets;
}

function build_custom_init_function(node: StructNode, func: FunctionNode, status: BuildStatus) {
	const func_name = is_overloaded(node, "#init")
		? mangled_label(func, node.name)
		: `${node.name}_init`;
	trace_function(
		status,
		func_name,
		`${node.name}.${func.name}`,
		node.is_library && !func.is_extension,
	);

	const old_scoped_declarations = status.scoped_declarations;

	const old_heap_strings = status.heap_strings;
	// trait_class_frames is scope-keyed; reset per body so a trait-typed local
	// in one body cannot leak into later bodies (see build_function_node).
	const old_trait_class_frames = status.trait_class_frames;
	status.trait_class_frames = undefined;
	// `moved` is name-keyed and per-body (see build_function_node): marks made
	// while the init body builds must not suppress a LATER body's cleanup for
	// an unrelated same-named local.
	const old_moved = status.moved;
	(status.moved as Set<string> | undefined) = undefined;
	const old_mv_owns_flag = status.mv_owns_flag;
	status.mv_owns_flag = undefined;
	const old_heap_string_arrays = status.heap_string_arrays;
	status.heap_string_arrays = undefined;
	const old_heap_class_arrays = status.heap_class_arrays;
	status.heap_class_arrays = undefined;
	const old_heap_array_vars = status.heap_array_vars;
	status.heap_array_vars = undefined;
	const old_function_array_params = status.function_array_params;
	status.function_array_params = new Set();
	// A `ref` param arrives as an address, like in build_function_node:
	// without the registration it was read as the value at its spill slot.
	const old_function_ref_params = status.function_ref_params;
	status.function_ref_params = new Set(
		func.params
			.filter((p) => !p.is_self_param && p.type?.is_ref && !p.type.is_array)
			.map((p) => p.name),
	);
	const old_stack_size = status.stack_size;
	const old_stack_offsets = status.stack_offsets;
	const old_param_regs = status.function_param_regs;
	const old_param_vars = status.function_param_vars;
	const old_return_label = status.function_return_label;
	// See build_struct_functions: a struct declared inside a function body
	// builds its custom #init while the enclosing function's whole-function
	// promotions are live — clear both maps so same-named init locals can't
	// alias the enclosing's registers, restore afterwards.
	const old_register_allocations = status.register_allocations;
	const old_nir_site_allocs = status.nir_site_allocs;
	const old_callee_saved_regs = status.callee_saved_regs_used;
	status.register_allocations = undefined;
	status.nir_site_allocs = undefined;
	status.callee_saved_regs_used = undefined;
	// The param spill below registers by-address struct params (see the
	// function_struct_param_slots note in the spill loop) — a fresh set,
	// restored with the enclosing's, so the body's staged addresses deref
	// the right slots and the enclosing function's registrations don't leak.
	const old_struct_param_slots = status.function_struct_param_slots;
	status.function_struct_param_slots = new Set();

	status.scoped_declarations = [];
	status.heap_strings = new Set<string>();
	status.stack_size = 0;
	status.stack_offsets = new Map();

	const return_label = `.return_${func_name}`;
	status.function_return_label = return_label;

	const stack_placeholder = `STACK_SIZE_${func_name}`;

	emit_asm(status, `.p2align 2\n`);
	emit_asm(status, `${func_name}:\n`);
	emit_method_export(func_name, status);
	emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);

	emit_asm(status, `str x19, [sp, #-16]!\n`);
	emit_asm(status, `mov x19, x0\n`);

	status.function_param_regs = new Map();
	status.function_param_vars = new Set();
	const old_variadic_params = status.function_variadic_params;
	status.function_variadic_params = new Set();

	status.function_param_regs.set("self", "x19");

	for (let i = 0; i < func.params.length; i++) {
		const param = func.params[i];
		if (param.is_self_param) continue;
		if (param.is_variadic) continue;
		status.function_param_vars.add(param.name);
	}

	emit_asm(status, `sub sp, sp, #${stack_placeholder}\n`);
	emit_asm(status, `mov x29, sp\n`);

	// self occupies x0 (moved to x19 above); custom-init params arrive in
	// x1, x2, ... Variadic params consume two register slots — a hidden
	// `_name_len` count followed by the array pointer — mirroring the
	// regular function-call convention. Params beyond slot 7 (the 8th
	// register slot, since x0 is reserved for self) arrive in the caller's
	// outgoing stack area and are loaded here via per-arg placeholders
	// patched once the local frame size is known.
	const param_regs = ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7"];
	let param_idx = 1;
	// Raw `#arch: aarch64` reload plan (see utils/raw_reload.ts). self stays
	// in callee-saved x19 for the whole init; custom-init params start at
	// slot 1. Variadic params have no separate body-visible register past
	// the pair count beyond the len reload below.
	const raw_reloads: RawParamReloadLine[] = [];
	for (let i = 0; i < func.params.length; i++) {
		const param = func.params[i];
		if (param.is_self_param) continue;
		if (param.is_variadic) {
			status.function_variadic_params!.add(param.name);
			const len_offset = allocate_stack_space(status, 8, 8);
			status.stack_offsets!.set(`_${param.name}_len`, len_offset);
			if (param_idx < NUM_REG_ARGS) {
				emit_asm(status, `str ${param_regs[param_idx]}, [x29, #${len_offset}]\n`);
				raw_reloads.push({
					reg: param_regs[param_idx],
					asm: `ldr ${param_regs[param_idx]}, [x29, #${len_offset}]`,
				});
			} else {
				const k = param_idx - NUM_REG_ARGS;
				emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_name, k)}]\n`);
				emit_asm(status, `str x9, [x29, #${len_offset}]\n`);
			}
			param_idx++;
		}
		// A fat `string` (or `view T`) init param is a (ptr, len) pair: spill
		// BOTH halves from their two register slots (or the caller's outgoing
		// stack area) into a 16-byte local. Consumes two param register
		// slots — matching the call site's pair passing — so skip the
		// generic single-slot spill and the trailing param_idx++. (Mirrors
		// the regular prologue in build_function_node, which already handled
		// this; the missing pair handling here made every scalar param
		// AFTER a string param read the wrong register.)
		if (
			(param.type.name === "string" && !param.type.is_ref && !param.type.is_array) ||
			param.type.is_view
		) {
			const offset = allocate_stack_space(status, 16, 16);
			status.stack_offsets!.set(param.name, offset);
			for (const half of [0, 1] as const) {
				const p_slot = param_idx + half;
				if (p_slot < NUM_REG_ARGS) {
					emit_asm(status, `str ${param_regs[p_slot]}, [x29, #${offset + half * 8}]\n`);
					raw_reloads.push({
						reg: param_regs[p_slot],
						asm: `ldr ${param_regs[p_slot]}, [x29, #${offset + half * 8}]`,
					});
				} else {
					const k = p_slot - NUM_REG_ARGS;
					emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_name, k)}]\n`);
					emit_asm(status, `str x9, [x29, #${offset + half * 8}]\n`);
				}
			}
			param_idx += 2;
			continue;
		}
		// A nullable SCALAR param (`int? x`) is a (value, flag) pair: spill
		// the value at its natural width and the flag as a word into a sibling
		// `<name>_has` slot. Consumes two param register slots.
		if (is_nullable_scalar_type(param.type, status) && !param.type.is_ref && !param.type.is_array) {
			const size = aarch64_size(param.type.name);
			const offset = allocate_stack_space(status, size, size);
			status.stack_offsets!.set(param.name, offset);
			const flag_offset = allocate_stack_space(status, 8, 8);
			status.stack_offsets!.set(has_flag_name(param.name), flag_offset);
			for (const half of [0, 1] as const) {
				const p_slot = param_idx + half;
				if (p_slot < NUM_REG_ARGS) {
					const reg = param_regs[p_slot];
					if (half === 0) {
						if (size === 1) {
							emit_asm(status, `strb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
						} else if (size === 2) {
							emit_asm(status, `strh ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
						} else if (size === 4) {
							emit_asm(status, `str ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
						} else {
							emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
						}
						raw_reloads.push({ reg, asm: raw_slot_reload_line(reg, offset, size) });
					} else {
						emit_asm(status, `str ${reg}, [x29, #${flag_offset}]\n`);
						raw_reloads.push({ reg, asm: `ldr ${reg}, [x29, #${flag_offset}]` });
					}
				} else {
					const k = p_slot - NUM_REG_ARGS;
					emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_name, k)}]\n`);
					if (half === 0) {
						if (size === 1) {
							emit_asm(status, `strb w9, [x29, #${offset}]\n`);
						} else if (size === 2) {
							emit_asm(status, `strh w9, [x29, #${offset}]\n`);
						} else if (size === 4) {
							emit_asm(status, `str w9, [x29, #${offset}]\n`);
						} else {
							emit_asm(status, `str x9, [x29, #${offset}]\n`);
						}
					} else {
						emit_asm(status, `str x9, [x29, #${flag_offset}]\n`);
					}
				}
			}
			param_idx += 2;
			continue;
		}
		const size = param.type.is_ref ? 8 : aarch64_size(param.type.name);
		const offset = allocate_stack_space(status, size, size);
		status.stack_offsets!.set(param.name, offset);
		// An `Array<T>` init param is a heap `struct Array_<T>*` pointer, as in
		// build_function_node: register it so `.length`/`.at`/`for … of` read
		// the struct layout (length at [ptr+0]) instead of a stack array's
		// [base - 8] prefix.
		if (param.type.is_array && !param.type.is_ref) {
			const arr_struct = param.type.elem
				? `Array_${param.type.name}`
				: array_struct_name(param.type, status);
			if (arr_struct) {
				if (!status.heap_array_vars) status.heap_array_vars = new Set();
				status.heap_array_vars.add(param.name);
			} else if (!param.is_variadic) {
				// A raw `T[]` param is a data pointer with the length prefix
				// at [base - 8], as in build_function_node.
				status.function_array_params!.add(param.name);
			}
		}
		// Mirror build_function_node's registration: a spilled struct/trait/
		// enum-with-data param follows the by-address convention — its slot
		// holds the POINTER to the caller's struct, so emit_var_address must
		// load the slot's value (the pointer), not hand out the slot's
		// address. Without this, a custom `#init` passing its `Window window`
		// (or any struct param) onward staged the slot's address as the
		// struct — every consumer read garbage (the composite controls
		// crashed in their constructors).
		if (!param.type.is_ref && !param.type.is_array && !param.is_variadic) {
			const spilled_is_structish =
				!!structs_named(status.structs, param.type.name).find((s) => !s.is_simple_type) ||
				!!status.traits.find((t) => t.name === param.type.name) ||
				!!(param.type.is_array
					? undefined
					: status.enums.find((e) => e.name === param.type.name && e.has_associated_data));
			if (spilled_is_structish) {
				status.function_struct_param_slots!.add(param.name);
			}
		}
		// Spill with the param's declared width — a full-width `str` into a
		// sub-word slot (bool/char/int8/int16/int32) clobbers the adjacent
		// stack bytes.
		if (param_idx < NUM_REG_ARGS) {
			const reg = param_regs[param_idx];
			if (size === 1) {
				emit_asm(status, `strb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
			} else if (size === 2) {
				emit_asm(status, `strh ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
			} else if (size === 4) {
				emit_asm(status, `str ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
			} else {
				emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
			}
			raw_reloads.push({ reg, asm: raw_slot_reload_line(reg, offset, size) });
		} else {
			const k = param_idx - NUM_REG_ARGS;
			emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_name, k)}]\n`);
			if (size === 1) {
				emit_asm(status, `strb w9, [x29, #${offset}]\n`);
			} else if (size === 2) {
				emit_asm(status, `strh w9, [x29, #${offset}]\n`);
			} else if (size === 4) {
				emit_asm(status, `str w9, [x29, #${offset}]\n`);
			} else {
				emit_asm(status, `str x9, [x29, #${offset}]\n`);
			}
		}
		param_idx++;
	}

	// The entry registers are NOT valid at the init body's first statement:
	// the field-default initialization below reuses x1/x2 as scratch. Capture
	// the entry marker HERE (before any of that emission) so every raw block
	// in the body reloads its params.
	const old_raw_param_reloads = status.raw_param_reloads;
	install_raw_reload_plan(status, raw_reloads);

	// Track which `self.<field>`s hold a real value while the init body runs.
	// Only the first 8 bytes are zeroed above — the remaining fields hold
	// garbage until first written, so the FIRST body write to a field must
	// skip the displaced-value reclaim. Defaulted fields (seeded below) hold
	// a real value before the body, so their first write reclaims normally.
	const old_current_function = status.current_function;
	status.current_function = func;
	const old_init_assigned_fields = status.init_assigned_fields;
	status.init_assigned_fields = new Set();
	const old_init_default_reclaimed = status.init_default_reclaimed_fields;
	status.init_default_reclaimed_fields = new Set();
	// The init body builds outside build_function_node — isolate its
	// name-keyed field records the same way (a store to a body local must
	// not leak into a later function's build).
	const old_init_heap_string_fields = status.heap_string_fields;
	status.heap_string_fields = undefined;

	// Zero the struct memory and install the vtable pointer at offset 0 for
	// trait-conforming structs (a headerless struct has no word 0 to write).
	if (layout_header_size(node) > 0) {
		emit_asm(status, `str xzr, [x19]\n`);
		if (node.traits.length > 0) {
			emit_asm(status, `adrp x9, _${node.name}_traits@PAGE\n`);
			emit_asm(status, `add x9, x9, _${node.name}_traits@PAGEOFF\n`);
			emit_asm(status, `str x9, [x19]\n`);
		} else if (!node.is_class) {
			// Constructed stamp (see build_init_function): word 0 non-zero marks a
			// constructed instance, so a mv Buffer's per-slot destroy skips
			// zeroed empty slots.
			emit_asm(status, `mov x9, #1\n`);
			emit_asm(status, `str x9, [x19]\n`);
		}
	}

	// Initialize default field values
	for (const field of node.fields) {
		if (field.value) {
			// A defaulted field holds a REAL value before the body — record it
			// as already-assigned so the body's first write reclaims the
			// default instead of skipping (see init_assigned_fields).
			status.init_assigned_fields?.add(`self.${field.name}`);
			if (init_trait_field_default(node, field, status)) continue;
			if (init_nullable_field_default(node, field, "x19", status)) continue;
			if (init_enum_shorthand_field_default(node, field, "x19", status)) continue;
			if (init_fixed_array_field_default(node, field, "x19", status)) continue;
			const offset = get_field_offset(node.name, field.name, status);
			const val = field.value.node_type === "value" ? (field.value as any).value : undefined;
			// A defaulted `view T` field: a string literal borrows its static
			// storage via the pair store below; anything else zeroes the pair
			// (a scalar has no meaningful slice identity). Never strdup'd —
			// views are non-mv.
			if (
				field.type.is_view &&
				!field.type.is_array &&
				!(typeof val === "string" && val.startsWith('"'))
			) {
				emit_pair_store_to(status, "x19", offset, "xzr", "xzr");
				continue;
			}
			if (field.value.node_type === "value") {
				if (val === "true") {
					emit_asm(status, `mov x1, #1\n`);
				} else if (val === "false") {
					emit_asm(status, `mov x1, #0\n`);
				} else if (val === "null") {
					// A `null` default on a fat string field zeroes BOTH halves:
					// the generic single-word store below would leave the len
					// half holding garbage (every later == null / use reads the
					// pair). Non-string fields keep the single-word store.
					if (
						field.type.name === "string" &&
						!field.type.is_ref &&
						!field.type.is_view &&
						!field.type.is_array
					) {
						emit_asm(status, `mov x1, #0\n`);
						emit_asm(status, `mov x2, #0\n`);
						emit_pair_store_to(status, "x19", offset, "x1", "x2");
						continue;
					}
					emit_asm(status, `mov x1, #0\n`);
				} else if (/^(\+|-)*\d+$/.test(val) || is_int_literal(val)) {
					// Hex/binary/octal and `_`-grouped literals too: `ldr =` takes
					// only the decimal spelling.
					emit_asm(status, `ldr x1, =${to_decimal_string(val)}\n`);
				} else if (/^(\+|-)*\d+\.\d+$/.test(val)) {
					// A float literal default: a .double pool entry loaded as BITS
					// (floats ride x registers as bit patterns on this backend).
					const label = `_fdefault_${func_name}_${field.name}`;
					const data = `${label}: .double ${val}\n.p2align 3\n`;
					// Always pool via function_data — the ctor flushes it after its
					// ret (the auto ctor never sets function_return_label, so an
					// inline emit would land .double bytes IN the instruction
					// stream).
					status.function_data = (status.function_data ?? "") + data;
					emit_asm(status, `adr x1, ${label}\n`);
					emit_asm(status, `ldr x1, [x1]\n`);
				} else if (val.startsWith('"')) {
					const label = `_str_${func_name}_${field.name}`;
					status.strings!.set(label, val);
					emit_asm(status, `adr x1, ${label}\n`);
					// A class's — or, B1 cutover, an OWNING struct's — default
					// string literal must be heap-owned — the field is freed
					// unconditionally at destroy. (The literal `bl _strdup` is
					// rewritten to the audit wrapper by build.ts's final sweep.)
					if (
						(node.is_class || owns_strings_uniformly(node)) &&
						field.type.name === "string" &&
						!field.type.is_array &&
						!field.type.is_ref &&
						!field.type.is_view
					) {
						emit_asm(status, `mov x0, x1\n`);
						emit_strdup_literal(status, string_literal_length(val));
						emit_asm(status, `mov x1, x0\n`);
					}
					// Fat-string default: carry the compile-time length half,
					// then skip the generic single-word store below.
					emit_asm(status, `mov x2, #${string_literal_length(val)}\n`);
					if (offset + 8 > 504) {
						emit_pair_store_to(status, "x19", offset, "x1", "x2");
					} else {
						emit_pair_store_to(status, "x19", offset, "x1", "x2");
					}
					continue;
				} else if (field.type.name === "func") {
					// A func-typed default is a function VALUE: store its
					// closure DESCRIPTOR (CLOSURE.md) — the raw
					// code address can't be invoked through { code, env }.
					const fn = (field.value as any).resolved_function;
					const desc = fn
						? materialize_func_value_a64(fn, status)
						: emission_label((field.value as any) ?? { name: val });
					emit_descriptor_address(status, "x1", desc);
				} else {
					// Non-literal default: a module-level const reference
					// (e.g. `var int hi = INF` with `const int INF = …`).
					// `ldr xN, =SYM` loads the symbol's ADDRESS and creates an
					// illegal text-relocation on macOS arm64; resolve the
					// const's value at compile time, falling back to
					// PC-relative adr + typed load of the stored value.
					const resolved = decode_char_literal(val) ?? resolve_global_const_value(val, status);
					if (resolved !== undefined) {
						emit_asm(status, `ldr x1, =${resolved}\n`);
					} else {
						const vsize = get_type_size(field.type, status);
						emit_asm(status, `adr x1, ${val}\n`);
						if (vsize <= 1) {
							emit_asm(status, `ldrb w1, [x1]\n`);
						} else if (vsize <= 2) {
							emit_asm(status, `ldrh w1, [x1]\n`);
						} else if (vsize <= 4) {
							emit_asm(status, `ldr w1, [x1]\n`);
						} else {
							emit_asm(status, `ldr x1, [x1]\n`);
						}
					}
				}
				emit_typed_store(status, "x1", "x19", offset, get_type_size(field.type, status));
			} else if (
				field.value.node_type === "func_call" &&
				structs_named(status.structs, field.type.name).find((s) => !s.is_simple_type)
			) {
				// Run the constructor and copy the return-value temp into
				// the field slot. self lives in x19, so it survives the
				// call (which clobbers x0 with the temp address).
				if (init_empty_value_default(field, offset, status)) continue;
				build_node(field.value, status);
				ensure_newline(status);
				const field_struct = structs_named(status.structs, field.type.name).find(
					(s) => !s.is_simple_type,
				)!;
				if (field_struct.is_class) {
					// A CLASS-typed field stores the heap instance POINTER
					// the constructor returned — struct-copying the
					// instance's bytes would embed it inline (corrupting
					// every following field AND overflowing the malloc'd
					// self block, whose layout gives a class field 8
					// bytes).
					emit_typed_store(status, "x0", "x19", offset, 8);
				} else {
					const field_size = get_struct_size(field.type.name, status);
					const words = Math.ceil(field_size / 8);
					for (let w = 0; w < words; w++) {
						emit_asm(status, `ldr x9, [x0, #${w * 8}]\n`);
						emit_asm(status, `str x9, [x19, #${offset + w * 8}]\n`);
					}
				}
			} else {
				if (!init_heap_array_literal_default(field, offset, "x19", status)) {
					init_expr_field_default(node, field, offset, "x19", status);
				}
			}
		}
	}

	// Default fields from traits (mirrors build_init_function's block): a
	// custom `#init` left trait-declared defaults UNINITIALIZED — the field
	// held frame garbage, and the first body write "reclaimed" it (an
	// invalid free) while reads saw garbage.
	for (const trait_name of node.traits) {
		const trait = status.traits.find((t) => t.name === trait_name);
		if (!trait) continue;
		for (const field of trait.fields) {
			if (!field.value) continue;
			if (node.fields.find((nf) => nf.name === field.name)) continue;
			// A defaulted field holds a REAL value before the body — record it
			// so the body's first write reclaims the default (see
			// init_assigned_fields).
			status.init_assigned_fields?.add(`self.${field.name}`);
			if (init_trait_field_default(node, field, status)) continue;
			const offset = get_field_offset(node.name, field.name, status);
			const val = field.value.node_type === "value" ? (field.value as any).value : undefined;
			if (
				val === "null" &&
				(is_nullable_scalar_type(field.type, status) || is_nullable_struct_type(field.type, status))
			) {
				const has_off = get_field_has_offset(node.name, field.name, status);
				if (is_nullable_scalar_type(field.type, status)) {
					emit_asm(status, `strb wzr, [x19, #${has_off}]\n`);
				} else {
					emit_asm(status, `str xzr, [x19, #${has_off}]\n`);
				}
				continue;
			}
			const is_fat_string =
				field.type.name === "string" &&
				!field.type.is_ref &&
				!field.type.is_view &&
				!field.type.is_array;
			if (is_fat_string && val === "null") {
				emit_asm(status, `mov x1, #0\n`);
				emit_asm(status, `mov x2, #0\n`);
				emit_pair_store_to(status, "x19", offset, "x1", "x2");
				continue;
			}
			if (is_fat_string && typeof val === "string" && val.startsWith('"')) {
				const label = `_str_${func_name}_${field.name}`;
				status.strings!.set(label, val);
				emit_asm(status, `adr x1, ${label}\n`);
				// A class's — or, B1 cutover, an OWNING struct's — default
				// string literal must be heap-owned (the field is freed
				// unconditionally at destroy).
				if (node.is_class || owns_strings_uniformly(node)) {
					emit_asm(status, `mov x0, x1\n`);
					emit_strdup_literal(status, string_literal_length(val));
					emit_asm(status, `mov x1, x0\n`);
				}
				emit_asm(status, `mov x2, #${string_literal_length(val)}\n`);
				emit_pair_store_to(status, "x19", offset, "x1", "x2");
				continue;
			}
			build_node(field.value, status);
			ensure_newline(status);
			emit_typed_store(status, "x0", "x19", offset, get_type_size(field.type, status));
		}
	}

	status.buffer_data_cache = undefined;
	status.array_ptr_cache = undefined;
	try {
		build_body_with_cursor(func, status);
	} finally {
		status.raw_param_reloads = old_raw_param_reloads;
		status.current_function = old_current_function;
		status.init_assigned_fields = old_init_assigned_fields;
		status.init_default_reclaimed_fields = old_init_default_reclaimed;
		status.heap_string_fields = old_init_heap_string_fields;
		status.function_struct_param_slots = old_struct_param_slots;
	}

	// The init body's own loop-promotion claims (the enclosing's set was
	// cleared above); restored after capture. These MUST be saved/restored
	// around the init body — the promoted registers are callee-saved, and a
	// caller holding a value in one across its `bl <Struct>_init` would
	// otherwise lose it (the loop brackets only cache, they don't preserve).
	const init_claims = status.callee_saved_regs_used as Set<string> | undefined;
	const init_loop_regs = init_claims ? [...init_claims].sort() : [];
	status.callee_saved_regs_used = old_callee_saved_regs;
	status.register_allocations = old_register_allocations;
	status.nir_site_allocs = old_nir_site_allocs;

	if (init_loop_regs.length > 0) {
		const func_label = `${func_name}:`;
		const func_start = status.code.indexOf(func_label);
		const after_prologue =
			func_start !== -1 ? status.code.indexOf(`sub sp, sp, #${stack_placeholder}`, func_start) : -1;
		if (after_prologue !== -1) {
			let saves = "";
			for (const reg of init_loop_regs) {
				saves += `str ${reg}, [sp, #-16]!\n`;
			}
			status.code =
				status.code.slice(0, after_prologue) + saves + status.code.slice(after_prologue);
		}
	}

	emit_asm(status, `${return_label}:\n`);

	const total_stack = Math.ceil((status.stack_size || 0) / 16) * 16;
	status.code = status.code.replace(
		`sub sp, sp, #${stack_placeholder}`,
		frame_reservation(status, total_stack),
	);
	// Patch per-overflow-arg placeholders emitted in the param-loading loop
	// above. self's x19 save plus any loop-reg saves are the
	// `str xN, [sp, #-16]!` pushes between `stp x29, x30` and
	// `sub sp, sp, #STACK_SIZE`, so N = 1 + init_loop_regs.length.
	status.code = patch_overflow_placeholders(
		status.code,
		func_name,
		1 + init_loop_regs.length,
		total_stack,
	);
	status.code = peephole_function_body(status.code, func_name);
	if (total_stack > 0) {
		emit_asm(status, `add sp, sp, #${total_stack}\n`);
	}

	for (let i = init_loop_regs.length - 1; i >= 0; i--) {
		emit_asm(status, `ldr ${init_loop_regs[i]}, [sp], #16\n`);
	}

	emit_asm(status, `ldr x19, [sp], #16\n`);
	emit_asm(status, `ldp x29, x30, [sp], #16\n`);
	emit_asm(status, `ret\n`);

	// Field defaults may have pooled .double literals — flush them into the
	// dead zone after the ret (build_function_node's own flush never runs
	// for constructors; these are built outside it).
	if (status.function_data) {
		emit_asm(status, status.function_data);
		status.function_data = undefined;
	}

	status.scoped_declarations = old_scoped_declarations;
	status.heap_strings = old_heap_strings;
	status.trait_class_frames = old_trait_class_frames;
	status.moved = old_moved;
	status.mv_owns_flag = old_mv_owns_flag;
	status.heap_string_arrays = old_heap_string_arrays;
	status.heap_class_arrays = old_heap_class_arrays;
	status.heap_array_vars = old_heap_array_vars;
	status.function_array_params = old_function_array_params;
	status.function_ref_params = old_function_ref_params;
	status.function_param_regs = old_param_regs;
	status.function_param_vars = old_param_vars;
	status.function_variadic_params = old_variadic_params;
	status.function_return_label = old_return_label;
	status.stack_size = old_stack_size;
	status.stack_offsets = old_stack_offsets;
}

/**
 * A System struct's generic-method specializations only the program calls
 * (`set.add(ch)` → `ChannelSet_add_int`): the struct and its other methods
 * live in the precompiled system object, which can't hold a per-program
 * specialization, so the user TU emits just these.
 */
export function build_struct_user_specializations(node: StructNode, status: BuildStatus) {
	const funcs = node.functions.filter((f) => f.is_extension || f.method_specialization === "user");
	if (!funcs.length) return;
	for (const func of funcs) ensure_runtime_for_method_a64(func, status);
	status.current_struct = node;
	build_struct_functions(node, status, funcs);
	status.current_struct = undefined;
}

function build_struct_functions(node: StructNode, status: BuildStatus, only?: FunctionNode[]) {
	for (const func of only ?? node.functions) {
		// Each method builds into a fresh buffer, rejoined with one append (as
		// build_function_node does for free functions): the exit passes —
		// placeholder patching, peephole, prologue splices — then scan only this
		// method instead of the whole file so far, which made a struct with
		// many methods (a generated API client) quadratic to build. `finally`
		// also runs on the `continue`s below.
		const outer_code = status.code;
		const outer_local_data_labels = status.local_data_labels;
		status.local_data_labels = undefined;
		let method_label = `${node.name}_${func.name.replace(/#/g, "")}`;
		status.code = "";
		try {
			if (func.body_skipped) {
				(status.skipped_labels ??= []).push(
					is_overloaded(node, func.name) ? mangled_label(func, node.name) : method_label,
				);
				continue;
			}
			if (func.name === "#init" && !func.has_body) continue;
			if (func.name === "#init" && func.has_body) {
				if (!check_c_fallback(func, node.name, status)) {
					build_custom_init_function(node, func, status);
				}
				continue;
			}
			if (func.name === "#destroy") continue;
			// User-marked inline methods skip standalone emission — every call
			// site splices. EXCEPTIONS (STRUCT_PLAN_3 B1 cutover): an OWNING-
			// element Buffer primitive whose call sites now take the bl (the
			// splice barrier in build_access_node) needs the specialized
			// standalone body to exist — and so does an inline method that a
			// conforming trait DECLARES: the struct's vtable entry for that
			// trait function IS the method label (the per-trait table is emitted
			// unconditionally), so skipping the body leaves a dangling symbol
			// and the program fails to link. A MARKER trait declares no
			// functions (e.g. `Viewable`), so its conformers' inline methods
			// reference nothing and stay splice-only — emitting them would grow
			// every container mono for no linkage need.
			const referenced_by_vtable =
				func.name !== "#init" &&
				node.traits.some((trait_name) =>
					(status.traits.find((t) => t.name === trait_name)?.functions ?? []).some(
						(f) => f.name === func.name,
					),
				);
			if (
				func.is_inline &&
				!referenced_by_vtable &&
				!owns_specialized_primitive_for(node, func.name, status)
			)
				continue;
			if (check_c_fallback(func, node.name, status)) continue;
			if (func.is_foreign) {
				build_foreign(func, status, node);
				continue;
			}

			const old_scoped_declarations = status.scoped_declarations;
			const old_heap_strings = status.heap_strings;
			// variable_types is a per-body NAME→Type map (see build_function_node):
			// it must be FRESH for every body, or a name reused across bodies
			// inherits the earlier body's type — a float param named `v` picked up
			// a view-string local `v` from an earlier build and the view-only
			// `to_string`/`.length` arms mis-lowered it (garbage / crash).
			const old_variable_types = status.variable_types;
			status.variable_types = new Map();
			// trait_class_frames is scope-keyed; reset per body so a trait-typed
			// local in one monomorphized body cannot leak into later bodies.
			const old_trait_class_frames = status.trait_class_frames;
			status.trait_class_frames = undefined;
			// `moved` is name-keyed; reset per body (mirrors build_function_node's
			// save/clear). Without this, a bare `return x` of a heap-string local
			// (or a `mv x` arg) in one method body marks the name for every
			// LATER body in the struct — an unrelated same-named local in a later
			// method then has its return-path free / destroy suppressed (leak).
			const old_moved = status.moved;
			(status.moved as Set<string> | undefined) = undefined;
			// heap_string_fields ("var.field" records) is name-keyed like `moved`:
			// reset per body so one method's seeded param records (or a leftover
			// record from an earlier body / the enclosing build) cannot suppress or
			// double-free another body's field releases. Mirrors
			// build_function_node's save/reset/restore.
			const old_heap_string_fields = status.heap_string_fields;
			const old_partial_param_moves = status.partial_param_moves;
			status.partial_param_moves = undefined;
			status.heap_string_fields = undefined;
			const old_mv_owns_flag = status.mv_owns_flag;
			status.mv_owns_flag = undefined;
			const old_heap_string_arrays = status.heap_string_arrays;
			status.heap_string_arrays = undefined;
			const old_heap_class_arrays = status.heap_class_arrays;
			status.heap_class_arrays = undefined;
			const old_heap_array_vars = status.heap_array_vars;
			status.heap_array_vars = undefined;
			const old_owned_array_params = status.owned_array_params;
			status.owned_array_params = undefined;
			const old_stack_size = status.stack_size;
			const old_stack_offsets = status.stack_offsets;
			const old_param_regs = status.function_param_regs;
			const old_param_vars = status.function_param_vars;
			const old_return_label = status.function_return_label;
			const old_force_heap = status.force_heap_strings;
			const old_reassigned_vars = status.reassigned_vars;
			const old_function_name = status.current_function_name;
			const old_current_function = status.current_function;
			// A struct declared INSIDE a function body builds its methods while
			// the enclosing function's whole-function promotions are live. Clear
			// both maps for the method build: a same-named method local must not
			// read the enclosing function's register (emit_var_load checks
			// register_allocations first), and the method's own loop promotions
			// must not mutate the enclosing's claimed-reg set (its prologue saves
			// are computed from it after the body). Restored below — previously
			// this builder left callee_saved_regs_used CLEARED, dropping the
			// enclosing function's prologue saves for its promoted registers.
			const old_register_allocations = status.register_allocations;
			const old_nir_site_allocs = status.nir_site_allocs;
			const old_callee_saved_regs = status.callee_saved_regs_used;
			const old_nir_caller_claimed = status.nir_caller_saved_claimed;
			status.register_allocations = undefined;
			status.nir_site_allocs = undefined;
			status.callee_saved_regs_used = undefined;
			status.nir_caller_saved_claimed = undefined;

			status.scoped_declarations = [];
			status.heap_strings = new Set<string>();
			status.stack_size = 0;
			status.stack_offsets = new Map();
			// Reset the transient heap-string flag so it doesn't leak from the
			// previous function's last statement (e.g. a move_T strdup in `pop`
			// setting it true) into this function's return classification.
			status.last_result_is_heap = false;

			const func_label = is_overloaded(node, func.name)
				? mangled_label(func, node.name)
				: `${node.name}_${func.name.replace(/#/g, "")}`;
			method_label = func_label;
			const return_label = `.return_${func_label}`;
			status.function_return_label = return_label;

			const stack_placeholder = `STACK_SIZE_${func_label}`;

			emit_asm(status, `.p2align 2\n`);
			trace_function(
				status,
				func_label,
				`${node.name}.${func.name}`,
				node.is_library && !func.is_extension,
			);
			emit_asm(status, `${func_label}:\n`);
			emit_method_export(func_label, status);
			emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);

			const is_self_param = func.params[0]?.is_self_param;
			const self_is_var = is_self_param && func.params[0]?.declaration === "var";
			const self_is_ref = is_self_param && !!(func.params[0].is_ref || func.params[0].type?.is_ref);
			// A `string` struct's by-value self arrives as the (x0=ptr, x1=len)
			// pair. Raw bodies read the pointer from x19 (the long-standing
			// convention); the len half lives in x20 — `.length` on self is
			// `mov x0, x20`, and fat rewrites of String.nm's raw bodies read it
			// from there too.
			const self_is_string =
				is_self_param && node.name === "string" && !self_is_var && !self_is_ref;
			// `ref self` on a SIMPLE type (e.g. string.set) follows the by-ref
			// convention: x0 arrives holding &receiver, while raw #arch: aarch64
			// bodies expect x19 = the self VALUE (the same convention read-only
			// self uses, e.g. string.at's `ldrb w0, [x19, x1]`). Load through the
			// pointer so both agree. (For non-simple structs, ref self keeps the
			// historical by-address x19 = x0 — the value/struct convention.)
			const needs_x19 = is_self_param && (!self_is_var || (self_is_ref && node.is_simple_type));
			const x19_through_ref = needs_x19 && self_is_var;
			if (needs_x19) {
				if (self_is_string) {
					emit_asm(status, `stp x19, x20, [sp, #-16]!\n`);
					emit_asm(status, x19_through_ref ? `ldr x19, [x0]\n` : `mov x19, x0\n`);
					if (!x19_through_ref) emit_asm(status, `mov x20, x1\n`);
				} else {
					emit_asm(status, `str x19, [sp, #-16]!\n`);
					emit_asm(status, x19_through_ref ? `ldr x19, [x0]\n` : `mov x19, x0\n`);
				}
			}

			const param_regs = ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7"];
			const callee_saved = ["x19", "x20", "x21", "x22"];
			let callee_idx = 0;
			if (needs_x19) {
				callee_idx = 1;
			}

			const old_ref_params = status.function_ref_params;
			const old_ref_slot_vars = status.ref_slot_vars;
			const old_ref_class_slots = status.ref_class_slots;
			const old_view_params = status.function_view_params;
			const old_method_variadic_params = status.function_variadic_params;
			const old_function_param_types = status.function_param_types;
			const old_function_array_params = status.function_array_params;
			// By-address struct params that miss the callee-saved pool spill
			// their POINTER to a slot (second pass) — a fresh set per method.
			const old_struct_param_slots = status.function_struct_param_slots;
			status.function_struct_param_slots = new Set();
			// Per body, like the C backend's: these are bare names, and a class
			// param `value` left behind here made every later `ref string value`
			// (a map loop's) read as a class pointer.
			const old_class_vars = status.class_vars;
			status.class_vars = new Set();

			status.function_param_regs = new Map();
			status.function_array_params = new Set();
			status.function_param_vars = new Set();
			status.function_ref_params = new Set();
			status.ref_slot_vars = new Set();
			status.ref_class_slots = new Map();
			status.function_view_params = new Set();
			status.function_variadic_params = new Set();
			status.function_param_types = new Map();
			const old_struct_return_buffer = status.struct_return_buffer;
			status.struct_return_buffer = undefined;

			// An ARRAY-typed return (`out Array<T>`) is a heap buffer POINTER in
			// x0 — never sret, even when the element type is a struct (the
			// element name would otherwise match below). An enum-with-data return
			// uses sret like a struct (a plain x0 return would hand the caller a
			// pointer into this method's dead frame). A `ptr T` return is a bare
			// machine word in x0 — the element-borrow primitive's shape
			// (docs/HANDLERS.md Stage 4) — never sret either.
			const return_struct =
				!func.return_type?.is_array &&
				!func.return_type?.is_pointer &&
				(!!structs_named(status.structs, func.return_type?.name).find(
					(s) => !s.is_simple_type && !s.is_class,
				) ||
					get_enum_sret_size(func.return_type?.name, status) !== undefined);
			// A nullable SCALAR return (`out int?`) also rides the x8 sret buffer
			// (value + flag word) — a single x0 return cannot carry the flag.
			const nullable_scalar_ret =
				!!func.return_type &&
				is_nullable_scalar_type(func.return_type, status) &&
				!func.return_type.is_ref;
			const uses_sret = return_struct || nullable_scalar_ret;
			let return_buffer_stack_offset: number | undefined;
			// Record the function name so build_return_node can register the
			// function in heap_returning_functions and look up its return type
			// (e.g. to strdup a move_T result in List<string>.pop).
			// function_return_type is set only for struct (sret) returns below —
			// setting it unconditionally changes the string-ownership analysis
			// (literal-return strdup) for methods that were previously fine.
			// STRUCT_PLAN_3 B1 cutover: CLEAR it for non-sret bodies (save around
			// it). A nested struct's methods previously inherited the enclosing
			// function's type (the synthetic wrapper main's void), so
			// current_return_is_string's `if (rt)` short-circuited FALSE and the
			// method string-return normalization silently missed them; the
			// current_struct fallback below resolves the real type instead.
			status.current_function_name = func.name;
			status.current_function = func;
			const old_function_return_type = status.function_return_type;
			if (uses_sret) {
				status.function_return_type = func.return_type;
				status.struct_return_buffer = "x8";
			} else {
				status.function_return_type = undefined;
			}

			// Register self→x19 only for the by-address convention (read-only
			// self). A `ref self` on a simple type must stay OUT of the param-reg
			// map: uses then route through the ref slot (function_ref_params), so
			// `self = ...` writes back through to the caller's storage instead of
			// silently reassigning the x19 copy. x19 still carries the loaded
			// value for raw #arch bodies to read.
			if (needs_x19 && !self_is_var) {
				status.function_param_regs.set("self", "x19");
			}

			// Track the AAPCS64 register slot index. self takes slot 0 (whether
			// moved to x19 or, for `var self`, treated as a regular struct param);
			// variadics take 2 slots (count + ptr); every other param takes 1.
			let slot_idx = 0;
			// Entry AAPCS slot of each callee-saved-parked param (raw reload plan).
			const callee_param_slots = new Map<string, number>();
			for (let i = 0; i < func.params.length; i++) {
				const param = func.params[i];
				// Record every param's type up front (mirrors build_function_node):
				// the assignment path resolves a `ref` param's referent type from
				// this map — params are not in scoped_declarations.
				status.function_param_types!.set(param.name, param.type);
				if (param.is_self_param && !self_is_var) {
					// A fat-string BY-VALUE self is a (ptr, len) pair — two AAPCS
					// slots. (`ref self` on a simple type passes &slot — one.)
					slot_idx += self_is_string ? 2 : 1;
					continue;
				}
				if (param.is_variadic) {
					slot_idx += 2;
					if (param.declaration === "var") {
						status.function_param_vars.add(param.name);
					}
					if (param.type.is_ref) {
						status.function_ref_params!.add(param.name);
					}
					continue;
				}
				// A fat `string` or `view T` param arrives as a (ptr, len)
				// register pair — two AAPCS64 slots, not a by-address struct
				// param. (`ref self` on the string struct is excluded: the
				// caller passes &receiver as ONE slot — parse stamps is_ref on
				// the param, not the type. An ordinary `ref string` param is
				// excluded too — type.is_ref — it also arrives as one &slot;
				// counting it as a pair shifts every trailing param's ABI
				// slot, mirroring the second pass's ref handling.)
				if (
					param.type.is_view ||
					(param.type.name === "string" &&
						!param.type.is_ref &&
						!param.type.is_array &&
						!(param.is_self_param && param.is_ref))
				) {
					slot_idx += 2;
					continue;
				}
				// A nullable SCALAR param (`int? x`) is a (value, flag) pair — two
				// AAPCS64 slots (spilled in the second pass).
				if (is_nullable_scalar_type(param.type, status) && !param.type.is_ref) {
					if (param.declaration === "var") {
						status.function_param_vars.add(param.name);
					}
					slot_idx += 2;
					continue;
				}
				// Enum-with-data params arrive as a pointer to the 16-byte
				// tag+payload blob (same convention as struct params) — mirrors
				// the is_enum_with_data handling in build_function_node. A trait
				// param is a pointer to the concrete struct (vtable at offset 0)
				// and parks in the callee-saved register path like a struct param,
				// so trait-typed dispatch reads the receiver from the register.
				// A class param is a heap pointer the body reads as a value, so it
				// stays in the callee-saved register path too (see
				// build_function_node).
				const is_struct_type =
					!param.type.is_array_heap &&
					(!!structs_named(status.structs, param.type.name).find((s) => !s.is_simple_type) ||
						!!(param.type.is_array
							? undefined
							: status.enums.find((e) => e.name === param.type.name && e.has_associated_data)) ||
						!!status.traits.find((t) => t.name === param.type.name));
				if (is_struct_type && callee_idx < callee_saved.length) {
					const saved_reg = callee_saved[callee_idx++];
					if (saved_reg !== "x19" || !needs_x19) {
						emit_asm(status, `str ${saved_reg}, [sp, #-16]!\n`);
					}
					if (slot_idx < NUM_REG_ARGS) {
						emit_asm(status, `mov ${saved_reg}, ${param_regs[slot_idx]}\n`);
					} else {
						// Overflow: arg arrived in the caller's outgoing stack
						// area. After the push above, sp = caller_sp - 16 -
						// 16*callee_idx (callee_idx already counts the self/x19
						// push when needs_x19), so the k-th stack arg (slot 8+k)
						// lives at [sp, #(16 + 16*callee_idx + k*8)].
						const k = slot_idx - NUM_REG_ARGS;
						emit_asm(status, `ldr ${saved_reg}, [sp, #${16 + 16 * callee_idx + k * 8}]\n`);
					}
					status.function_param_regs.set(param.name, saved_reg);
					callee_param_slots.set(param.name, slot_idx);
				} else {
					// Non-struct params will be saved after stack allocation
				}
				if (param.declaration === "var") {
					status.function_param_vars.add(param.name);
				}
				if (param.type.is_ref) {
					status.function_ref_params!.add(param.name);
				}
				// A heap-array param (a nested array's row `T` in a row-keyed
				// Array mono) holds the row's buffer pointer: a value use loads it
				// (mirrors build_function_node's `heap_array_vars` registration).
				if (param.type.is_array_heap && !param.is_self_param && !param.is_variadic) {
					if (!status.heap_array_vars) status.heap_array_vars = new Set();
					status.heap_array_vars.add(param.name);
				}
				// A by-value fixed-size array param (`int[3] xs`) arrives as its
				// element pointer, which the slot holds: register it like
				// build_function_node does, or `.at`/`.set` read the slot itself
				// as the elements.
				if (
					param.type.is_array &&
					param.type.storage_kind === "stack_array" &&
					!param.type.is_array_heap &&
					!param.type.is_ref &&
					!param.type.is_view &&
					!param.type.elem &&
					!param.is_self_param &&
					!param.is_variadic
				) {
					status.function_array_params!.add(param.name);
				}
				const param_struct = structs_named(status.structs, param.type.name).find((s) => s.is_class);
				if (param_struct) {
					status.function_ref_params!.add(param.name);
					// Register class params in class_vars so value-access recognises
					// them as classes and does NOT dereference the pointer (the
					// pointer IS the value). Mirrors the C backend's prologue.
					if (!status.class_vars) status.class_vars = new Set();
					status.class_vars.add(param.name);
				}
				slot_idx++;
			}
			// A `mv Array<T>` param: the callee owns the buffer like a local
			// (see build_function_node) — freed at exit unless moved out.
			for (const param of func.params) {
				if (
					param.is_self_param ||
					!param.is_moved ||
					param.type.storage_kind !== "heap_array" ||
					param.type.is_ref ||
					param.type.is_view
				) {
					continue;
				}
				if (!status.heap_array_vars) status.heap_array_vars = new Set();
				status.heap_array_vars.add(param.name);
				if (!status.owned_array_params) status.owned_array_params = new Map();
				status.owned_array_params.set(param.name, param.type);
				status.scoped_declarations.push(
					new DeclarationNode(param.start, "private", "var", param.name, param.type),
				);
			}

			emit_asm(status, `sub sp, sp, #${stack_placeholder}\n`);
			emit_asm(status, `mov x29, sp\n`);

			if (uses_sret) {
				return_buffer_stack_offset = allocate_stack_space(status, 8, 8);
				emit_asm(status, `str x8, [x29, #${return_buffer_stack_offset}]\n`);
				status.return_buffer_stack_offset = return_buffer_stack_offset;
			}

			// Save non-struct params and ref self to stack now that x29 is set.
			// Re-walk the param list with the same slot accounting as the first
			// pass so overflow args (slot >= 8) are pulled from the caller's
			// outgoing stack area via per-arg placeholders.
			let second_slot_idx = 0;
			// Raw `#arch: aarch64` reload plan (see utils/raw_reload.ts). self
			// needs no entry: the needs_x19 convention parks it in callee-saved
			// x19/x20 for the whole method. Variadic method params get no slot
			// spill and no entry register past the pair count — no reload.
			const raw_reloads: RawParamReloadLine[] = [];
			for (let i = 0; i < func.params.length; i++) {
				const param = func.params[i];
				// Record every param's type up front (mirrors build_function_node):
				// the assignment path resolves a `ref` param's referent type from
				// this map — params are not in scoped_declarations.
				status.function_param_types!.set(param.name, param.type);
				if (param.is_self_param && !self_is_var) {
					second_slot_idx += self_is_string ? 2 : 1;
					continue;
				}
				if (param.is_variadic) {
					// The pack arrives as (len, element pointer): spill both so
					// the body reads `_name_len` and `name[i]` (mirrors
					// build_function_node's prologue).
					status.function_variadic_params!.add(param.name);
					status.function_array_params?.add(param.name);
					const len_offset = allocate_stack_space(status, 8, 8);
					status.stack_offsets!.set(`_${param.name}_len`, len_offset);
					const ptr_offset = allocate_stack_space(status, 8, 8);
					status.stack_offsets!.set(param.name, ptr_offset);
					for (const [half, offset] of [
						[0, len_offset],
						[1, ptr_offset],
					] as const) {
						const p_slot = second_slot_idx + half;
						if (p_slot < NUM_REG_ARGS) {
							emit_asm(status, `str ${param_regs[p_slot]}, [x29, #${offset}]\n`);
						} else {
							const k = p_slot - NUM_REG_ARGS;
							emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_label, k)}]\n`);
							emit_asm(status, `str x9, [x29, #${offset}]\n`);
						}
					}
					second_slot_idx += 2;
					continue;
				}
				// A `view T` param is a (ptr, len) pair: spill both halves into a
				// 16-byte local (two register slots — matching the call site's
				// pair passing), then skip the generic single-slot spill.
				if (param.type.is_view) {
					const offset = allocate_stack_space(status, 16, 16);
					status.stack_offsets!.set(param.name, offset);
					status.function_view_params!.add(param.name);
					// Each half comes from its own register slot, or from the
					// caller's outgoing stack area when its slot is past x7.
					for (const half of [0, 1] as const) {
						const p_slot = second_slot_idx + half;
						if (p_slot < NUM_REG_ARGS) {
							emit_asm(status, `str ${param_regs[p_slot]}, [x29, #${offset + half * 8}]\n`);
							raw_reloads.push({
								reg: param_regs[p_slot],
								asm: `ldr ${param_regs[p_slot]}, [x29, #${offset + half * 8}]`,
							});
						} else {
							const k = p_slot - NUM_REG_ARGS;
							emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_label, k)}]\n`);
							emit_asm(status, `str x9, [x29, #${offset + half * 8}]\n`);
						}
					}
					second_slot_idx += 2;
					continue;
				}
				// A fat `string` param is a (ptr, len) pair: spill both halves
				// into a 16-byte local (two register slots — matching the call
				// site's pair passing), then skip the generic single-slot spill.
				// (`ref self` on the string struct is excluded — it arrives as
				// ONE &receiver slot and is spilled by the ref path below; an
				// ordinary `ref string` param likewise arrives as one &slot —
				// the type.is_ref exclusion — and takes the generic ref path.)
				if (
					param.type.name === "string" &&
					!param.type.is_ref &&
					!param.type.is_array &&
					!(param.is_self_param && param.is_ref)
				) {
					const offset = allocate_stack_space(status, 16, 16);
					status.stack_offsets!.set(param.name, offset);
					// Each half comes from its own register slot, or from the
					// caller's outgoing stack area when its slot is past x7.
					for (const half of [0, 1] as const) {
						const p_slot = second_slot_idx + half;
						if (p_slot < NUM_REG_ARGS) {
							emit_asm(status, `str ${param_regs[p_slot]}, [x29, #${offset + half * 8}]\n`);
							raw_reloads.push({
								reg: param_regs[p_slot],
								asm: `ldr ${param_regs[p_slot]}, [x29, #${offset + half * 8}]`,
							});
						} else {
							const k = p_slot - NUM_REG_ARGS;
							emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_label, k)}]\n`);
							emit_asm(status, `str x9, [x29, #${offset + half * 8}]\n`);
						}
					}
					second_slot_idx += 2;
					continue;
				}
				// A nullable SCALAR param (`int? x`) is a (value, flag) pair:
				// spill the value at its natural width and the flag as a word into
				// a sibling `<name>_has` slot. Consumes two register slots.
				if (is_nullable_scalar_type(param.type, status) && !param.type.is_ref) {
					const size = aarch64_size(param.type.name);
					const offset = allocate_stack_space(status, size, size);
					status.stack_offsets!.set(param.name, offset);
					const flag_offset = allocate_stack_space(status, 8, 8);
					status.stack_offsets!.set(has_flag_name(param.name), flag_offset);
					for (const half of [0, 1] as const) {
						const p_slot = second_slot_idx + half;
						if (p_slot < NUM_REG_ARGS) {
							const reg = param_regs[p_slot];
							if (half === 0) {
								if (size === 1) {
									emit_asm(status, `strb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
								} else if (size === 2) {
									emit_asm(status, `strh ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
								} else if (size === 4) {
									emit_asm(status, `str ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
								} else {
									emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
								}
								raw_reloads.push({ reg, asm: raw_slot_reload_line(reg, offset, size) });
							} else {
								emit_asm(status, `str ${reg}, [x29, #${flag_offset}]\n`);
								raw_reloads.push({ reg, asm: `ldr ${reg}, [x29, #${flag_offset}]` });
							}
						} else {
							const k = p_slot - NUM_REG_ARGS;
							emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_label, k)}]\n`);
							if (half === 0) {
								if (size === 1) {
									emit_asm(status, `strb w9, [x29, #${offset}]\n`);
								} else if (size === 2) {
									emit_asm(status, `strh w9, [x29, #${offset}]\n`);
								} else if (size === 4) {
									emit_asm(status, `str w9, [x29, #${offset}]\n`);
								} else {
									emit_asm(status, `str x9, [x29, #${offset}]\n`);
								}
							} else {
								emit_asm(status, `str x9, [x29, #${flag_offset}]\n`);
							}
						}
					}
					second_slot_idx += 2;
					continue;
				}
				const is_struct_type =
					!param.type.is_array_heap &&
					(!!structs_named(status.structs, param.type.name).find((s) => !s.is_simple_type) ||
						!!(param.type.is_array
							? undefined
							: status.enums.find((e) => e.name === param.type.name && e.has_associated_data)) ||
						!!status.traits.find((t) => t.name === param.type.name));
				if (!is_struct_type) {
					// A `ref T` param receives an 8-byte pointer to the caller's
					// storage regardless of T's size, so the local slot must
					// always be 8 bytes (spilling `ref bool` as `strb` truncates
					// the address). Mirrors build_function_node's prologue.
					const is_ref = param.type.is_ref;
					const size = is_ref ? 8 : aarch64_size(param.type.name);
					const offset = allocate_stack_space(status, size, is_ref ? 8 : size);
					status.stack_offsets!.set(param.name, offset);
					if (param.is_self_param) {
						// `var self` (= `ref self` here): self takes slot 0 (in
						// x0) — not a stack arg. For `ref self` on a simple type
						// the slot must hold the RAW incoming &receiver (x0); x19
						// carries the dereferenced value for raw bodies only.
						const save_reg = x19_through_ref
							? "x0"
							: needs_x19
								? "x19"
								: param_regs[second_slot_idx];
						emit_asm(status, `str ${save_reg}, [x29, #${offset}]\n`);
						// needs_x19 parks self in callee-saved x19 (live for the
						// whole method); the raw entry register is x0 either way.
						if (second_slot_idx < NUM_REG_ARGS) {
							raw_reloads.push({
								reg: param_regs[second_slot_idx],
								asm: raw_slot_reload_line(param_regs[second_slot_idx], offset, size),
							});
						}
					} else if (second_slot_idx < NUM_REG_ARGS) {
						const reg = param_regs[second_slot_idx];
						if (size === 1) {
							emit_asm(status, `strb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
						} else if (size === 4) {
							emit_asm(status, `str ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
						} else {
							emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
						}
						raw_reloads.push({
							reg,
							asm: raw_slot_reload_line(reg, offset, size),
						});
					} else {
						const k = second_slot_idx - NUM_REG_ARGS;
						emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_label, k)}]\n`);
						if (size === 1) {
							emit_asm(status, `strb w9, [x29, #${offset}]\n`);
						} else if (size === 4) {
							emit_asm(status, `str w9, [x29, #${offset}]\n`);
						} else {
							emit_asm(status, `str x9, [x29, #${offset}]\n`);
						}
					}
				} else if (!status.function_param_regs.has(param.name)) {
					// A struct/trait/enum param that missed the callee-saved pool
					// (more than four in one method) still follows the by-address
					// convention: spill the entry POINTER and register the slot so
					// emit_var_address loads it (mirrors build_function_node).
					// Without the spill the name had no home at all and resolved
					// as a global symbol.
					const offset = allocate_stack_space(status, 8, 8);
					status.stack_offsets!.set(param.name, offset);
					if (!param.type.is_ref) status.function_struct_param_slots!.add(param.name);
					if (second_slot_idx < NUM_REG_ARGS) {
						const reg = param_regs[second_slot_idx];
						emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
						raw_reloads.push({ reg, asm: raw_slot_reload_line(reg, offset, 8) });
					} else {
						const k = second_slot_idx - NUM_REG_ARGS;
						emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(func_label, k)}]\n`);
						emit_asm(status, `str x9, [x29, #${offset}]\n`);
					}
				} else {
					// A `ref` class param's callee-saved register (assigned in the
					// first pass) currently holds the ADDRESS of the caller's
					// pointer slot. Field access expects the register to hold the
					// instance, so dereference once — and save &slot separately (in
					// a dedicated slot) for the reassignment write-back path.
					// Mirrors build_function_node's top-level prologue.
					if (param.type.is_ref) {
						const is_class = !!structs_named(status.structs, param.type.name).find(
							(s) => s.is_class,
						);
						if (is_class) {
							const reg = status.function_param_regs.get(param.name);
							if (reg) {
								const ref_slot = allocate_stack_space(status, 8, 8);
								emit_asm(status, `str ${reg}, [x29, #${ref_slot}]\n`);
								emit_asm(status, `ldr ${reg}, [${reg}]\n`);
								status.ref_class_slots!.set(param.name, ref_slot);
							}
						}
					}
					// Callee-saved-parked struct/trait/enum param (first pass):
					// the parked register still holds the entry value, except a
					// `ref` class param's register was dereferenced to the
					// instance — reload &caller-storage from its dedicated slot.
					const abi_slot = callee_param_slots.get(param.name);
					if (abi_slot !== undefined && abi_slot < NUM_REG_ARGS) {
						const abi_reg = param_regs[abi_slot];
						const saved_reg = status.function_param_regs.get(param.name);
						const ref_class =
							param.type.is_ref && saved_reg
								? !!structs_named(status.structs, param.type.name).find((s) => s.is_class)
								: false;
						const ref_slot = ref_class ? status.ref_class_slots?.get(param.name) : undefined;
						if (ref_class && ref_slot !== undefined) {
							raw_reloads.push({
								reg: abi_reg,
								asm: `ldr ${abi_reg}, [x29, #${ref_slot}]`,
							});
						} else if (saved_reg) {
							raw_reloads.push({
								reg: abi_reg,
								asm: `mov ${abi_reg}, ${saved_reg}`,
							});
						}
					}
				}
				second_slot_idx++;
			}

			// An sret return parks the caller's result buffer (x8) in its own slot
			// so the return path can reload it — a mid-body raw block that stores
			// through x8 needs the same reload.
			if (return_struct && return_buffer_stack_offset !== undefined) {
				raw_reloads.push({
					reg: "x8",
					asm: `ldr x8, [x29, #${return_buffer_stack_offset}]`,
				});
			}

			// Save moved class param values for cleanup at return — mirrors
			// build_function_node's top-level prologue (a method's `mv Box b` param
			// is owned by the callee and must be reclaimed at its return label).
			// A param with a callee-saved register needs a dedicated spill slot; one
			// that missed the callee-saved pool already lives in its own param slot.
			const moved_param_save_slots = new Map<
				string,
				{
					offset: number;
					type_name: string;
					type_args?: Type[];
					is_nullable?: boolean;
					/** Set for a `mv` param of a mv VALUE-struct type: the
					 *  slot holds the ADDRESS of the caller's storage, so the return
					 *  path runs `<T>_destroy` on it (the fields' owned resources)
					 *  and never frees the storage itself. */
					value_struct_destroy_name?: string;
					/** A finisher's `self` (`final func`): free the fields
					 *  (`<T>_destroy_fields`), not the user `#destroy`. */
					skip_user_destroy?: boolean;
					/** A `mv ...T` pack: reclaimed per element. */
					variadic?: MovedVariadicSlot;
				}
			>();
			for (const param of func.params) {
				if (!param.is_moved || param.is_self_param) continue;
				// A `mv ...T` pack of owning values: the method owns each
				// element (mirrors build_function_node).
				if (param.is_variadic) {
					const elem_struct = moved_variadic_elem_struct(func, param, status);
					const elem_trait = elem_struct
						? undefined
						: moved_variadic_elem_trait(func, param, status);
					const ptr_offset = status.stack_offsets!.get(param.name);
					const len_offset = status.stack_offsets!.get(`_${param.name}_len`);
					if ((elem_struct || elem_trait) && ptr_offset !== undefined && len_offset !== undefined) {
						moved_param_save_slots.set(param.name, {
							offset: ptr_offset,
							type_name: (elem_struct ?? elem_trait)!.name,
							variadic: {
								offset: ptr_offset,
								len_offset,
								variadic_elem: elem_struct,
								variadic_trait: elem_trait?.name,
							},
						});
					}
					continue;
				}
				const is_class = !!structs_named(status.structs, param.type.name).find((s) => s.is_class);
				// A mv VALUE-struct param rides by address (the caller's
				// storage): the callee owns the CONTENTS, so the return path runs
				// the field destroys on the saved address and never frees it.
				// `struct_needs_destroy` (NOT the auto form): string-only structs
				// have their own record machinery. Mirrors build_function_node's
				// moved-param registration.
				const vstruct = !is_class ? resolve_struct_type(param.type, status) : undefined;
				const is_owning_value_struct =
					!!vstruct &&
					!vstruct.is_class &&
					!param.type.is_nullable &&
					(struct_needs_destroy(vstruct, status) ||
						// B1 full cutover (mirrors build_function_node's gate): a
						// string-only DECLARED-mv struct has no
						// `struct_needs_destroy` footprint (that gate excludes
						// strings) — but the transfer row makes the callee the
						// field owner, so the teardown fires for it too (the seeded
						// records release the string fields through the saved
						// address at exit).
						(vstruct.is_owning && direct_string_fields(vstruct).length > 0));
				if (!is_class && !is_owning_value_struct) continue;
				const finisher_self = !!func.is_final && param === func.params[0];
				const reg = status.function_param_regs.get(param.name);
				if (reg) {
					const save_offset = allocate_stack_space(status, 8);
					emit_asm(status, `str ${reg}, [x29, #${save_offset}]\n`);
					moved_param_save_slots.set(param.name, {
						offset: save_offset,
						type_name: param.type.name,
						type_args: param.type.type_args,
						is_nullable: param.type.is_nullable,
						value_struct_destroy_name: is_owning_value_struct ? vstruct!.name : undefined,
						skip_user_destroy: finisher_self,
					});
				} else {
					const offset = status.stack_offsets!.get(param.name);
					if (offset !== undefined) {
						moved_param_save_slots.set(param.name, {
							offset,
							type_name: param.type.name,
							type_args: param.type.type_args,
							is_nullable: param.type.is_nullable,
							value_struct_destroy_name: is_owning_value_struct ? vstruct!.name : undefined,
							skip_user_destroy: finisher_self,
						});
					}
				}
				// Seed the transferred string fields' records so the return
				// label's release_heap_string_fields sees them. THE MISSING HALF
				// of the method-side registration: the free-function path seeds
				// these, the method path never did, so an owning struct param's
				// string fields were reclaimed by nothing — every `u.eat(mv src)`
				// leaked the param's heap strings on this backend. Safe even when
				// the destroy walk fires: emit_field_destroys SKIPS string fields
				// (they may be rodata literals), so the records are the only
				// reclaimer — a user `#destroy` owns the whole sequence and
				// records stay unseeded there. Mirrors build_function_node's
				// seeding.
				if (vstruct && !has_destroy(vstruct)) {
					if (!status.heap_string_fields) status.heap_string_fields = new Set();
					for (const field of direct_string_fields(vstruct)) {
						status.heap_string_fields.add(`${param.name}.${field.name}`);
					}
				}
			}

			status.force_heap_strings = scan_force_heap_strings(
				func.statements,
				status.structs,
				func.params,
			);
			status.reassigned_vars = scan_reassigned_vars(func.statements);
			status.buffer_data_cache = undefined;
			status.array_ptr_cache = undefined;
			// Snapshot the moved set so the reclaim below can tell a param moved
			// out WITHIN this body from a same-named variable already moved in an
			// enclosing context.
			const moved_before = new Set(status.moved ?? []);
			// Specialize Buffer_<T> store_T / replace_T for mv value struct
			// elements (deep-copy string fields, per-element destroy on replace).
			// In the standalone context: x19 = self, x1 = i, x2 = val (the raw
			// block's register convention — prologue copies but doesn't clobber).
			// Array<string>'s raw T-generic `with`/`set` copy shared pointers;
			// string slots must own deep copies (the C side guards this with
			// T_NEEDS_STRDUP). Specialize before the raw body would emit.
			if (
				node.name === "Array_string" &&
				(func.name === "with" ||
					func.name === "set" ||
					func.name === "at" ||
					func.name === "first" ||
					func.name === "at_end") &&
				emit_owning_array_string_specialize(func.name, status)
			) {
				// specialized — skip the raw body
			} else if (!emit_owning_buffer_standalone_aarch64(node, func.name, status)) {
				// Tranche G stage 1 (ASM_PLAN_2): NIR-level function allocation
				// for standalone method bodies — the maps were cleared above, so
				// seed the plan (and the promoted-param prologue loads) right
				// before the body builds. `self` stays excluded: the method ABI
				// parks it in x19/x20 with its own conventions.
				if (nir_regalloc_enabled()) {
					seed_function_allocations(func, status, {
						exclude_params: new Set(["self"]),
					});
				}
				// Raw `#arch: aarch64` blocks spliced by this body reload their
				// params from the plan (an inline expansion swaps in its own and
				// the restore below brings back the enclosing function's).
				const old_raw_param_reloads = status.raw_param_reloads;
				install_raw_reload_plan(status, raw_reloads);
				try {
					build_body_with_cursor(func, status);
				} finally {
					status.raw_param_reloads = old_raw_param_reloads;
				}
			}

			// The method's own loop-promotion claims (the enclosing function's set
			// was cleared above); restore the enclosing state afterwards.
			const method_claims = status.callee_saved_regs_used as Set<string> | undefined;
			const loop_regs_used = method_claims ? [...method_claims].sort() : [];
			status.callee_saved_regs_used = old_callee_saved_regs;
			status.register_allocations = old_register_allocations;
			status.nir_site_allocs = old_nir_site_allocs;
			status.nir_caller_saved_claimed = old_nir_caller_claimed;
			status.nir_alloc_shared = undefined;

			if (loop_regs_used.length > 0) {
				const label = `${func_label}:`;
				const func_start = status.code.indexOf(label);
				const after_prologue =
					func_start !== -1
						? status.code.indexOf(`sub sp, sp, #${stack_placeholder}`, func_start)
						: -1;
				if (after_prologue !== -1) {
					let saves = "";
					for (const reg of loop_regs_used) {
						saves += `str ${reg}, [sp, #-16]!\n`;
					}
					status.code =
						status.code.slice(0, after_prologue) + saves + status.code.slice(after_prologue);
				}
			}

			emit_asm(status, `${return_label}:\n`);

			// Reclaim moved class params at the return label (every return jumps
			// here): #destroy + field destroys, then free — skipping params moved
			// out within the body, and params whose ownership escapes into an
			// outliving value (stored into a container, forwarded, returned —
			// the shared consumed-scan mirrors the C backend's registration gate).
			// Mirrors build_function_node's epilogue, including spilling a
			// non-void return value across the frees (they clobber x0) and the
			// equality guard for class returns (the returned instance may be the
			// param itself).
			if (moved_param_save_slots.size > 0) {
				const ret_is_class =
					!!func.return_type?.name &&
					!!structs_named(status.structs, func.return_type!.name).find((s) => s.is_class);
				const need_save = !!func.return_type?.name;
				// A string return rides the (x0, x1) fat pair — save BOTH halves
				// around the reclaim calls (any `bl` may clobber x1; mirrors
				// build_function_node's epilogue spill).
				const returns_fat_pair = func.return_type?.name === "string" && !func.return_type.is_array;
				const keep_prefix = `.Lkeep_mparam_${func_label.replace(/[^\w]/g, "_")}`;
				let return_save: number | undefined;
				if (ret_is_class || need_save) {
					return_save = allocate_stack_space(status, returns_fat_pair ? 16 : 8);
					if (returns_fat_pair) {
						emit_return_pair_save(status, return_save);
					} else {
						emit_asm(status, `str x0, [x29, #${return_save}]\n`);
					}
				}
				for (const [name, info] of moved_param_save_slots) {
					if (status.moved?.has(name) && !moved_before.has(name)) continue;
					if (moved_param_is_consumed(func, name, info.type_name, status.structs, status.traits))
						continue;
					if (ret_is_class) {
						emit_asm(status, `ldr x0, [x29, #${info.offset}]\n`);
						emit_asm(status, `ldr x1, [x29, #${return_save!}]\n`);
						emit_asm(status, `cmp x0, x1\n`);
						emit_asm(status, `beq ${keep_prefix}_${name}\n`);
					}
					if (info.variadic) {
						emit_moved_variadic_teardown(status, info.variadic);
						continue;
					}
					if (info.value_struct_destroy_name) {
						// Owning value-struct param: the storage is the caller's
						// (never freed). Mirror emit_destroy_for_decl's LOCAL
						// semantics: release the recorded heap string fields first,
						// then the field destroys (strings skipped — they may be
						// rodata literals); a user `#destroy` owns the whole
						// sequence (`<T>_destroy` frees fields+strings).
						const vstruct = structs_named(status.structs, info.value_struct_destroy_name).at(0);
						release_heap_string_fields(status, name, info.value_struct_destroy_name);
						// A partial move (`mv self.field`, in a finisher or a
						// consuming method) took some fields: free the rest.
						const moved_fields = param_partial_moves(status, name);
						if (vstruct && moved_fields) {
							emit_field_destroys(
								status,
								vstruct,
								name,
								undefined,
								undefined,
								// As `<T>_destroy_fields` (a finisher) or the plain field walk.
								has_destroy(vstruct) && owns_strings_uniformly(vstruct),
								moved_fields,
							);
						} else if (vstruct && has_destroy(vstruct)) {
							// A finisher's `self` frees the fields only.
							const suffix = info.skip_user_destroy ? "_destroy_fields" : "_destroy";
							emit_asm(status, `ldr x0, [x29, #${info.offset}]\n`);
							emit_asm(status, `bl ${info.value_struct_destroy_name}${suffix}\n`);
						} else if (vstruct) {
							emit_field_destroys(status, vstruct, name, undefined, undefined, false);
						}
						if (ret_is_class) {
							emit_asm(status, `${keep_prefix}_${name}:\n`);
						}
						continue;
					}
					emit_destroy_for_anchor_slot(
						status,
						info.offset,
						info.type_name,
						info.type_args,
						info.is_nullable,
					);
					emit_asm(status, `ldr x0, [x29, #${info.offset}]\n`);
					emit_free(status);
					if (ret_is_class) {
						emit_asm(status, `${keep_prefix}_${name}:\n`);
					}
				}
				if (ret_is_class || need_save) {
					if (returns_fat_pair) {
						emit_return_pair_restore(status, return_save!);
					} else {
						emit_asm(status, `ldr x0, [x29, #${return_save!}]\n`);
					}
				}
			}

			const total_stack = Math.ceil((status.stack_size || 0) / 16) * 16;
			status.code = status.code.replace(
				`sub sp, sp, #${stack_placeholder}`,
				frame_reservation(status, total_stack),
			);
			// Resolve overflow-arg placeholders emitted in the second pass. The
			// count of `str xN, [sp, #-16]!` pushes between `stp x29, x30` and
			// `sub sp, sp, #STACK_SIZE` is `callee_idx + loop_regs_used.length`
			// (callee_idx already includes the self/x19 push when needs_x19).
			status.code = patch_overflow_placeholders(
				status.code,
				func_label,
				callee_idx + loop_regs_used.length,
				total_stack,
			);
			status.code = peephole_function_body(status.code, func_label);
			if (total_stack > 0) {
				emit_asm(status, `add sp, sp, #${total_stack}\n`);
			}

			for (let i = loop_regs_used.length - 1; i >= 0; i--) {
				emit_asm(status, `ldr ${loop_regs_used[i]}, [sp], #16\n`);
			}

			for (let ci = callee_idx - 1; ci >= 0; ci--) {
				if (callee_saved[ci] === "x19" && needs_x19) continue;
				emit_asm(status, `ldr ${callee_saved[ci]}, [sp], #16\n`);
			}
			if (needs_x19) {
				if (self_is_string) {
					emit_asm(status, `ldp x19, x20, [sp], #16\n`);
				} else {
					emit_asm(status, `ldr x19, [sp], #16\n`);
				}
			}
			emit_asm(status, `ldp x29, x30, [sp], #16\n`);
			emit_asm(status, `ret\n`);

			status.scoped_declarations = old_scoped_declarations;
			status.heap_strings = old_heap_strings;
			status.heap_string_fields = old_heap_string_fields;
			status.partial_param_moves = old_partial_param_moves;
			status.variable_types = old_variable_types;
			status.trait_class_frames = old_trait_class_frames;
			status.moved = old_moved;
			status.mv_owns_flag = old_mv_owns_flag;
			status.function_return_type = old_function_return_type;
			status.heap_string_arrays = old_heap_string_arrays;
			status.heap_class_arrays = old_heap_class_arrays;
			status.owned_array_params = old_owned_array_params;
			status.heap_array_vars = old_heap_array_vars;
			status.function_param_regs = old_param_regs;
			status.function_param_vars = old_param_vars;
			status.class_vars = old_class_vars;
			status.function_ref_params = old_ref_params;
			status.ref_slot_vars = old_ref_slot_vars;
			status.ref_class_slots = old_ref_class_slots;
			status.function_view_params = old_view_params;
			status.function_variadic_params = old_method_variadic_params;
			status.function_param_types = old_function_param_types;
			status.function_array_params = old_function_array_params;
			status.function_struct_param_slots = old_struct_param_slots;
			status.function_return_label = old_return_label;
			status.force_heap_strings = old_force_heap;
			status.reassigned_vars = old_reassigned_vars;
			// Restore the ENCLOSING function's return state (a nested struct's
			// methods are built inside that function's body): clearing it made
			// the rest of the body treat a string return as one register (the
			// length in x1 clobbered by the exit cleanup) and lose its sret
			// buffer.
			status.struct_return_buffer = old_struct_return_buffer;
			status.function_return_type = old_function_return_type;
			status.current_function_name = old_function_name;
			status.current_function = old_current_function;
			status.return_buffer_stack_offset = undefined;
			status.stack_size = old_stack_size;
			status.stack_offsets = old_stack_offsets;
		} finally {
			rename_local_data_labels(status, method_label);
			status.local_data_labels = outer_local_data_labels;
			status.code = outer_code + status.code;
		}
	}
}

function build_trait_functions(node: StructNode, status: BuildStatus) {
	for (const trait_name of node.traits) {
		const trait = status.traits.find((t) => t.name === trait_name);
		if (!trait) continue;

		for (const func of trait.functions) {
			if (func.name === "#init") continue;
			if (node.functions.find((f) => f.name === func.name)) continue;

			const func_label = `${node.name}_${func.name.replace(/#/g, "")}`;
			const trait_func_label = `${trait_name}_${func.name.replace(/#/g, "")}`;

			emit_asm(status, `.p2align 2\n`);
			emit_asm(status, `${func_label}:\n`);
			emit_method_export(func_label, status);
			emit_asm(status, `b ${trait_func_label}\n`);
		}
	}

	for (const trait_name of node.traits) {
		const trait = status.traits.find((t) => t.name === trait_name);
		if (!trait) continue;

		for (const func of trait.functions) {
			if (!func.has_body) continue;
			// A generic trait's default bodies reference its type params (e.g.
			// `T`), unresolved at the trait level; a `Self`-bearing reflection
			// default (the derive traits' `#for` bodies) resolves only per
			// conformer. Both are cloned + substituted per conformer into
			// struct methods (synthesize_generic_trait_defaults /
			// utils/trait_defaults.ts) — skip the trait-level body here.
			// Other non-generic defaults (Enumerable.length) keep the shared
			// emission.
			if (trait.type_params.length > 0 || func.is_generic) continue;

			const trait_func_label = `${trait_name}_${func.name}`;
			// The trait-level default body is shared across every conforming
			// struct; emit it once (the first conformer), not once per struct.
			if (!status.emitted_trait_funcs) status.emitted_trait_funcs = new Set();
			if (status.emitted_trait_funcs.has(trait_func_label)) continue;
			status.emitted_trait_funcs.add(trait_func_label);

			const old_scoped_declarations = status.scoped_declarations;
			const old_heap_strings = status.heap_strings;
			// Per-body NAME→Type isolation (see build_function_node): a trait
			// accessor body must not inherit a same-named variable's type from
			// an earlier build.
			const old_variable_types = status.variable_types;
			status.variable_types = new Map();
			const old_heap_string_arrays = status.heap_string_arrays;
			status.heap_string_arrays = undefined;
			const old_heap_class_arrays = status.heap_class_arrays;
			status.heap_class_arrays = undefined;
			const old_heap_array_vars = status.heap_array_vars;
			status.heap_array_vars = undefined;
			const old_stack_size = status.stack_size;
			const old_stack_offsets = status.stack_offsets;
			const old_param_regs = status.function_param_regs;
			const old_param_vars = status.function_param_vars;
			const old_return_label = status.function_return_label;
			const old_ref_params = status.function_ref_params;
			const old_ref_slot_vars = status.ref_slot_vars;
			const old_ref_class_slots = status.ref_class_slots;
			const old_view_params = status.function_view_params;
			const old_function_param_types = status.function_param_types;
			const old_struct_param_slots = status.function_struct_param_slots;
			const old_class_vars = status.class_vars;
			const old_function_array_params = status.function_array_params;
			status.function_array_params = new Set();

			status.scoped_declarations = [];
			status.heap_strings = new Set<string>();
			status.stack_size = 0;
			status.stack_offsets = new Map();
			status.function_param_types = new Map();
			status.function_struct_param_slots = new Set();
			status.class_vars = new Set(status.class_vars ?? []);

			const return_label = `.return_${trait_name}_${func.name}`;
			status.function_return_label = return_label;
			// STRUCT_PLAN_3 B1 cutover: key the body's string-ownership
			// analysis to THIS default method — the enclosing context's
			// function name/return type (the conformer struct's build) would
			// otherwise resolve current_return_is_string against an unrelated
			// method and skip the method string-return normalization, handing
			// the call site a rodata literal it frees.
			const old_function_name = status.current_function_name;
			const old_function_return_type = status.function_return_type;
			status.current_function_name = func.name;
			status.function_return_type = func.return_type;
			// Bind the body's function NODE too: `current_function` gates
			// per-function state (the `#init` field-write marker, among others)
			// by NAME — a stale node from the conformer's constructor made every
			// write in the default body look like a first init write, so a
			// displaced heap field value was never reclaimed (LEAK).
			const old_current_function = status.current_function;
			status.current_function = func;

			const stack_placeholder = `STACK_SIZE_${trait_func_label}`;

			emit_asm(status, `.p2align 2\n`);
			trace_function(status, trait_func_label, `${trait.name}.${func.name}`, trait.is_library);
			emit_asm(status, `${trait_func_label}:\n`);
			emit_method_export(trait_func_label, status);
			emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);

			const self_param = func.params[0]?.is_self_param ? func.params[0] : undefined;
			const self_is_var = self_param?.declaration === "var";
			const self_is_ref = !!self_param?.is_ref || !!self_param?.type?.is_ref;
			const needs_x19 = !!self_param && !self_is_var && !self_is_ref;
			if (needs_x19) {
				emit_asm(status, `str x19, [sp, #-16]!\n`);
				emit_asm(status, `mov x19, x0\n`);
			}

			status.function_param_regs = new Map();
			status.function_param_vars = new Set();
			status.function_ref_params = new Set();
			status.ref_slot_vars = new Set();
			status.ref_class_slots = new Map();
			status.function_view_params = new Set();

			if (needs_x19) {
				status.function_param_regs.set("self", "x19");
			}

			emit_asm(status, `sub sp, sp, #${stack_placeholder}\n`);
			emit_asm(status, `mov x29, sp\n`);

			// Bind the default body's parameters to their ABI homes (FOLLOWUP
			// "a trait-DEFAULT method that accesses a trait field emits adrp x0,
			// self@PAGE"): without this, every non-x19 param — and a `ref`/`var`
			// self — resolved to a GLOBAL SYMBOL (`adr x0, n`) and the emitted
			// assembly failed to link. Slot accounting mirrors the struct-method
			// prologue (a trait-dispatch receiver is ONE pointer slot; fat
			// string/view/nullable-scalar params take two); every param spills
			// to a stack home (struct-ish slots hold the POINTER — the
			// by-address convention emit_var_address resolves), so no
			// callee-saved parking is needed here.
			{
				const param_regs = ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7"];
				let slot_idx = 0;
				for (const param of func.params) {
					status.function_param_types!.set(param.name, param.type);
					if (param.is_self_param) {
						if (needs_x19) {
							slot_idx += 1;
							continue;
						}
						// A `ref`/`var` self parks the instance pointer in a
						// slot; field reads AND writes resolve through it
						// (struct_param_slots → `ldr` the pointer, then the
						// field offset).
						const offset = allocate_stack_space(status, 8, 8);
						status.stack_offsets!.set(param.name, offset);
						emit_asm(status, `str x0, [x29, #${offset}]\n`);
						status.function_struct_param_slots!.add(param.name);
						slot_idx += 1;
						continue;
					}
					if (param.is_variadic) {
						slot_idx += 2;
						if (param.declaration === "var") {
							status.function_param_vars.add(param.name);
						}
						if (param.type.is_ref) {
							status.function_ref_params!.add(param.name);
						}
						continue;
					}
					if (
						param.type.is_view ||
						(param.type.name === "string" && !param.type.is_ref && !param.type.is_array)
					) {
						// Fat (ptr, len) pair: spill both halves into a 16-byte
						// local (two register slots).
						const offset = allocate_stack_space(status, 16, 16);
						status.stack_offsets!.set(param.name, offset);
						for (const half of [0, 1] as const) {
							const p_slot = slot_idx + half;
							if (p_slot < param_regs.length) {
								emit_asm(status, `str ${param_regs[p_slot]}, [x29, #${offset + half * 8}]\n`);
							} else {
								const k = p_slot - param_regs.length;
								emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(trait_func_label, k)}]\n`);
								emit_asm(status, `str x9, [x29, #${offset + half * 8}]\n`);
							}
						}
						if (param.type.is_view) {
							status.function_view_params!.add(param.name);
						}
						slot_idx += 2;
						continue;
					}
					if (is_nullable_scalar_type(param.type, status) && !param.type.is_ref) {
						const size = aarch64_size(param.type.name);
						const offset = allocate_stack_space(status, size, size);
						status.stack_offsets!.set(param.name, offset);
						const flag_offset = allocate_stack_space(status, 8, 8);
						status.stack_offsets!.set(has_flag_name(param.name), flag_offset);
						for (const half of [0, 1] as const) {
							const p_slot = slot_idx + half;
							if (p_slot < param_regs.length) {
								const reg = param_regs[p_slot];
								if (half === 0) {
									if (size === 1) {
										emit_asm(status, `strb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
									} else if (size === 2) {
										emit_asm(status, `strh ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
									} else if (size === 4) {
										emit_asm(status, `str ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
									} else {
										emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
									}
								} else {
									emit_asm(status, `str ${reg}, [x29, #${flag_offset}]\n`);
								}
							} else {
								const k = p_slot - param_regs.length;
								emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(trait_func_label, k)}]\n`);
								if (half === 0) {
									if (size === 1) {
										emit_asm(status, `strb w9, [x29, #${offset}]\n`);
									} else if (size === 2) {
										emit_asm(status, `strh w9, [x29, #${offset}]\n`);
									} else if (size === 4) {
										emit_asm(status, `str w9, [x29, #${offset}]\n`);
									} else {
										emit_asm(status, `str x9, [x29, #${offset}]\n`);
									}
								} else {
									emit_asm(status, `str x9, [x29, #${flag_offset}]\n`);
								}
							}
						}
						if (param.declaration === "var") {
							status.function_param_vars.add(param.name);
						}
						slot_idx += 2;
						continue;
					}
					// Every remaining param is ONE slot. A `ref T` param arrives
					// as an 8-byte pointer regardless of T's width; a
					// struct/trait/enum/class param arrives as the instance
					// POINTER (by-address convention — the slot holds it and
					// emit_var_address loads it via struct_param_slots).
					const is_ref = param.type.is_ref;
					const offset = allocate_stack_space(status, 8, 8);
					status.stack_offsets!.set(param.name, offset);
					if (slot_idx < param_regs.length) {
						emit_asm(status, `str ${param_regs[slot_idx]}, [x29, #${offset}]\n`);
					} else {
						const k = slot_idx - param_regs.length;
						emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(trait_func_label, k)}]\n`);
						emit_asm(status, `str x9, [x29, #${offset}]\n`);
					}
					const is_structish =
						!!structs_named(status.structs, param.type.name).find((s) => !s.is_simple_type) ||
						!!(param.type.is_array
							? undefined
							: status.enums.find((e) => e.name === param.type.name && e.has_associated_data)) ||
						!!status.traits.find((t) => t.name === param.type.name);
					// A fixed-size array param (by value or `ref`) arrives as its
					// element pointer: `ref` resolves through function_ref_params
					// alone (a struct-param slot would dereference it twice).
					const is_fixed_array_param =
						param.type.is_array &&
						param.type.storage_kind === "stack_array" &&
						!param.type.is_array_heap &&
						!param.type.is_view &&
						!param.type.elem;
					if ((is_structish || is_ref) && !is_fixed_array_param) {
						status.function_struct_param_slots!.add(param.name);
					}
					if (is_ref) {
						status.function_ref_params!.add(param.name);
					}
					// A by-value fixed-size array param arrives as its element
					// pointer (see the per-struct method builder).
					if (is_fixed_array_param && !is_ref) {
						status.function_array_params!.add(param.name);
					}
					if (structs_named(status.structs, param.type.name).find((s) => s.is_class)) {
						status.function_ref_params!.add(param.name);
						status.class_vars!.add(param.name);
					}
					if (param.declaration === "var") {
						status.function_param_vars.add(param.name);
					}
					slot_idx += 1;
				}
			}

			// See build_struct_functions: clear the enclosing function's
			// promotion maps while the shared default body builds.
			const old_register_allocations = status.register_allocations;
			const old_nir_site_allocs = status.nir_site_allocs;
			const old_callee_saved_regs = status.callee_saved_regs_used;
			status.register_allocations = undefined;
			status.nir_site_allocs = undefined;
			status.callee_saved_regs_used = undefined;

			status.buffer_data_cache = undefined;
			status.array_ptr_cache = undefined;
			// No param spill in this builder (self rides callee-saved x19), so a raw
			// block here has no restorable homes — install an empty plan so the
			// enclosing function's reloads can't leak into the trait body.
			const old_trait_raw_param_reloads = status.raw_param_reloads;
			install_raw_reload_plan(status, []);
			try {
				build_body_with_cursor(func, status);
			} finally {
				status.raw_param_reloads = old_trait_raw_param_reloads;
			}

			const trait_claims = status.callee_saved_regs_used as Set<string> | undefined;
			const trait_loop_regs = trait_claims ? [...trait_claims].sort() : [];
			status.callee_saved_regs_used = old_callee_saved_regs;
			status.register_allocations = old_register_allocations;
			status.nir_site_allocs = old_nir_site_allocs;

			if (trait_loop_regs.length > 0) {
				const label = `${trait_func_label}:`;
				const func_start = status.code.indexOf(label);
				const after_prologue =
					func_start !== -1
						? status.code.indexOf(`sub sp, sp, #${stack_placeholder}`, func_start)
						: -1;
				if (after_prologue !== -1) {
					let saves = "";
					for (const reg of trait_loop_regs) {
						saves += `str ${reg}, [sp, #-16]!\n`;
					}
					status.code =
						status.code.slice(0, after_prologue) + saves + status.code.slice(after_prologue);
				}
			}

			emit_asm(status, `${return_label}:\n`);

			const total_stack = Math.ceil((status.stack_size || 0) / 16) * 16;
			status.code = status.code.replace(
				`sub sp, sp, #${stack_placeholder}`,
				frame_reservation(status, total_stack),
			);
			// Resolve this body's overflow-arg placeholders. The pushes between
			// `stp x29, x30` and `sub sp, sp` are the x19 park + the loop-claim
			// saves the post-pass inserted above.
			status.code = patch_overflow_placeholders(
				status.code,
				trait_func_label,
				(needs_x19 ? 1 : 0) + trait_loop_regs.length,
				total_stack,
			);
			status.code = peephole_function_body(status.code, trait_func_label);
			if (total_stack > 0) {
				emit_asm(status, `add sp, sp, #${total_stack}\n`);
			}

			for (let i = trait_loop_regs.length - 1; i >= 0; i--) {
				emit_asm(status, `ldr ${trait_loop_regs[i]}, [sp], #16\n`);
			}

			if (needs_x19) {
				emit_asm(status, `ldr x19, [sp], #16\n`);
			}
			emit_asm(status, `ldp x29, x30, [sp], #16\n`);
			emit_asm(status, `ret\n`);

			status.scoped_declarations = old_scoped_declarations;
			status.heap_strings = old_heap_strings;
			status.variable_types = old_variable_types;
			status.heap_string_arrays = old_heap_string_arrays;
			status.heap_class_arrays = old_heap_class_arrays;
			status.heap_array_vars = old_heap_array_vars;
			status.function_param_regs = old_param_regs;
			status.function_param_vars = old_param_vars;
			status.function_return_label = old_return_label;
			status.function_ref_params = old_ref_params;
			status.ref_slot_vars = old_ref_slot_vars;
			status.ref_class_slots = old_ref_class_slots;
			status.function_view_params = old_view_params;
			status.function_param_types = old_function_param_types;
			status.function_struct_param_slots = old_struct_param_slots;
			status.class_vars = old_class_vars;
			status.function_array_params = old_function_array_params;
			status.current_function = old_current_function;
			status.current_function_name = old_function_name;
			status.function_return_type = old_function_return_type;
			status.stack_size = old_stack_size;
			status.stack_offsets = old_stack_offsets;
		}
	}
}

/**
 * Emit read-only vtable data for a trait-conforming struct, mirroring the C
 * backend's `_Struct_traits` / `_get_trait_func`. For each trait the struct
 * conforms to we emit a function-pointer table (trait methods — the struct's
 * override if present, else the trait's default body — followed by get/set
 * pairs for each trait field), then a per-struct `_<Struct>_traits` array with
 * one slot per trait in global order (the table address for conformed traits,
 * 0 otherwise). The struct's init stores `&_<Struct>_traits` at offset 0, so a
 * trait-typed dispatch reads `[obj]` → vtable → `[vtable, #trait_index*8]` →
 * trait table → `[trait, #func_index*8]` → the concrete function.
 *
 * Trait field get/set accessors are also emitted here (the C backend emits them
 * in build_struct_functions), keeping the table shape the same on both
 * backends. aarch64 code doesn't call them: a field reached through a
 * trait-typed value is addressed directly, at the offset word each trait
 * table ends with (one per trait field — see utils/trait_field_offset.ts).
 */
function build_struct_traits(node: StructNode, status: BuildStatus) {
	if (node.traits.length === 0) return;

	for (const trait_name of node.traits) {
		const trait = status.traits.find((t) => t.name === trait_name);
		if (!trait) continue;

		status.vtable_data += `.p2align 3\n`;
		status.vtable_data += `_${node.name}_${trait_name}_funcs:\n`;
		for (const f of trait.functions) {
			if (f.name === "#init") continue;
			const label = node.functions.find((nf) => nf.name === f.name)
				? `${node.name}_${f.name.replace(/#/g, "")}`
				: `${trait_name}_${f.name.replace(/#/g, "")}`;
			status.vtable_data += `.quad ${label}\n`;
		}
		for (const field of trait.fields) {
			status.vtable_data += `.quad get_${node.name}_${field.name}\n`;
			status.vtable_data += `.quad set_${node.name}_${field.name}\n`;
		}
		// Each field's offset in THIS conformer (see trait_field_offset.ts).
		for (const field of trait.fields) {
			status.vtable_data += `.quad ${get_field_offset(node.name, field.name, status)}\n`;
		}
	}

	// 1-element destroy-funcs table, or NULL if the struct has no destroy
	// function. Slot [0] of _<Struct>_traits (below) holds the address of
	// this table (or 0); the synthesized `<Trait>_destroy` shim loads
	// [obj] → [vtable, #0] → [destroy_funcs, #0] → the concrete destroy fn,
	// so a HandleBuffer<Trait> reclaims heterogeneous boxed elements
	// polymorphically. The destroy fn exists when the struct has a user
	// #destroy, is a class (auto-destroy), or is a trait-conforming value
	// struct with mv fields (auto-destroy). For structs without any of
	// these, slot [0] is 0 and the shim's NULL check short-circuits.
	const has_destroy_fn =
		!!node.functions.find((f) => f.name === "#destroy") ||
		!!node.is_class ||
		(node.traits.length > 0 && struct_needs_auto_destroy(node, status));
	if (has_destroy_fn) {
		status.vtable_data += `.p2align 3\n`;
		status.vtable_data += `_${node.name}_destroy_funcs:\n`;
		status.vtable_data += `.quad ${node.name}_destroy\n`;
	}
	const destroy_slot = has_destroy_fn ? `_${node.name}_destroy_funcs` : `0`;

	status.vtable_data += `.p2align 3\n`;
	status.vtable_data += `_${node.name}_traits:\n`;
	// Exported (even in single-TU builds) so the companion C — which cannot
	// see asm symbols otherwise (separate objects) — can install the vtable
	// pointer for instances it constructs (e.g. spawn-built Task handles).
	status.vtable_data += `.globl _${node.name}_traits\n`;
	// Slot [0] = destroy funcs (or 0); slots [1..traits.length] = per-trait
	// funcs. The trait dispatch site in build_access_node.ts shifts
	// trait_index by +1 to skip the destroy slot.
	status.vtable_data += `.quad ${destroy_slot}\n`;
	for (const t of trait_slot_names(status)) {
		if (node.traits.includes(t)) {
			status.vtable_data += `.quad _${node.name}_${t}_funcs\n`;
		} else {
			status.vtable_data += `.quad 0\n`;
		}
	}

	for (const trait_name of node.traits) {
		const trait = status.traits.find((t) => t.name === trait_name);
		if (!trait) continue;
		for (const field of trait.fields) {
			const offset = get_field_offset(node.name, field.name, status);
			status.vtable_data += `.p2align 2\n`;
			status.vtable_data += `get_${node.name}_${field.name}:\n`;
			status.vtable_data += `ldr x0, [x0, #${offset}]\n`;
			status.vtable_data += `ret\n`;
			status.vtable_data += `.p2align 2\n`;
			status.vtable_data += `set_${node.name}_${field.name}:\n`;
			status.vtable_data += `str x1, [x0, #${offset}]\n`;
			status.vtable_data += `ret\n`;
		}
	}
}

function load_element(src_reg: string, offset: number, element_size: number): string {
	if (element_size === 1) {
		return `ldrb w9, [${src_reg}, #${offset}]\n`;
	} else if (element_size === 2) {
		return `ldrh w9, [${src_reg}, #${offset}]\n`;
	} else if (element_size === 4) {
		return `ldr w9, [${src_reg}, #${offset}]\n`;
	}
	return `ldr x9, [${src_reg}, #${offset}]\n`;
}

function store_element(dst_base: string, offset: number, element_size: number): string {
	let op: string;
	let reg: string;
	if (element_size === 1) {
		op = "strb";
		reg = "w9";
	} else if (element_size === 2) {
		op = "strh";
		reg = "w9";
	} else if (element_size === 4) {
		op = "str";
		reg = "w9";
	} else {
		op = "str";
		reg = "x9";
	}
	if (offset === 0) {
		return `${op} ${reg}, [${dst_base}]\n`;
	}
	return `${op} ${reg}, [${dst_base}, #${offset}]\n`;
}
