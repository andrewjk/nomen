import emit_field_overrides, {
	has_field_overrides,
	hoist_field_overrides,
} from "../build/emit_field_overrides.ts";
import type BuildStatus from "../build_c/BuildStatus.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import {
	box_ctor_direct_call_arg,
	box_ctor_direct_ctor_arg,
} from "../build_common/box_ctor_in_place.ts";
import { is_branch_expression, uniform_branch_conformer } from "../build_common/branching_join.ts";
import { record_call_init_string_fields } from "../build_common/call_init_string_fields.ts";
import record_ctor_heap_default_fields from "../build_common/ctor_heap_default_fields.ts";
import decode_char_literal from "../build_common/decode_char_literal.ts";
import {
	is_pure_borrow_element_load,
	struct_needs_destroy,
	struct_needs_auto_destroy,
} from "../build_common/destroy_analysis.ts";
import { returns_owned_array } from "../build_common/element_copy.ts";
import fold_string_const from "../build_common/fold_string_const.ts";
import { owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import is_compiler_temp_name from "../build_common/is_compiler_temp_name.ts";
import mark_tuple_literal_move_owners from "../build_common/mark_tuple_literal_move_owners.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { moved_enum_swap } from "../build_common/moved_enum.ts";
import { nullable_branch_join, split_nullable_join } from "../build_common/nullable_join.ts";
import { call_result_type, is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import string_literal_length from "../build_common/string_literal_length.ts";
import {
	collect_expression_branch_values,
	call_returns_borrow,
	is_owned_string_branch_value,
	is_producer_call,
	is_string_borrow,
	takes_temp,
	match_arms_alias_payload_yields,
} from "../build_common/string_return_analysis.ts";
import {
	tuple_local_owned_fields,
	tuple_store_copies,
	tuple_string_paths,
} from "../build_common/tuple_join_copies.ts";
import tuple_return_owned_element from "../build_common/tuple_return_owned_element.ts";
import { is_float_type } from "../built_in_types.ts";
import { is_box_type } from "../check/utils/box.ts";
import { move_on_last_use_enabled } from "../check/utils/last_use.ts";
import { is_int_literal, parse_int_literal_bigint, to_decimal_string } from "../int_literal.ts";
import type { NirExpr } from "../nir/nir.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import AnonStructNode from "../nodes/AnonStructNode.ts";
import ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import CastNode from "../nodes/CastNode.ts";
import DeclarationNode, {
	closure_needs_flag,
	owns_its_closures,
} from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import NullAccessNode from "../nodes/NullAccessNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import RangeNode from "../nodes/RangeNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { emit_address_of } from "./build_access_node.ts";
import build_array_values_node, { resolve_static_value } from "./build_array_values_node.ts";
import {
	emit_swap_value,
	get_source_address,
	record_owned_tuple,
	recorded_tuple_fields,
	release_moved_heap_array,
	release_tuple_donor,
} from "./build_assignment_node.ts";
import {
	boxable_value_struct_arg,
	emit_box_call_in_place,
	emit_box_value_struct_arg,
} from "./build_function_call_node.ts";
import { build_in_place_donor_declaration } from "./build_in_place_push.ts";
import build_node from "./build_node.ts";
import { has_null_chain_a64, emit_null_chain_value_a64 } from "./build_null_chain_value.ts";
import { load_nullable_has } from "./build_operation_node.ts";
import {
	build_float_tree,
	float_tree_ok,
	is_owned_heap_temp,
	tree_has_call,
	tree_is_call_free,
} from "./build_operation_node.ts";
import build_range_node from "./build_range_node.ts";
import { emit_expr_from_nir } from "./emit_nir.ts";
import aarch64_size from "./utils/aarch64_size.ts";
import aarch64_type from "./utils/aarch64_type.ts";
import { emit_strdup, emit_malloc } from "./utils/audit.ts";
import {
	all_scope_frames,
	anchor_heap_pointer,
	anchor_trait_array_slot,
	alloc_string_owns_flag,
	clear_heap_string_fields,
	consolidate_temp_anchors,
	emit_owning_field_strdups_at,
	emit_string_field_strdups_at,
	forget_shadowed_ownership,
	mark_anchor_destroy,
	mark_heap_string,
	mark_local_moved_flag,
	mark_moved_if_struct,
	mark_moved_arg,
	is_field_struct_borrow,
	set_trait_class_local,
	track_struct_decl,
	transfer_string_donor,
	closure_owned_slot,
} from "./utils/auto_destroy.ts";
import { build_swap_params } from "./utils/build_swap.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import { find_enum_for_case } from "./utils/enum_case.ts";
import emit_fixed_array_arg from "./utils/fixed_array_arg.ts";
import { NUM_REG_ARGS } from "./utils/stack_args.ts";
import {
	allocate_stack_space,
	emit_deref_var_address,
	emit_var_address,
	emit_var_load,
	emit_var_store,
	is_local_ref_var,
} from "./utils/stack_var.ts";
import { register_static_literal } from "./utils/static_literal.ts";
import { emit_string_global_store, string_global_storage } from "./utils/string_global.ts";
import {
	emit_pair_load_x29,
	emit_pair_store_x29,
	emit_strdup_literal,
	emit_strdup_string,
} from "./utils/string_pair.ts";
import {
	emit_struct_copy,
	get_enum_size,
	get_field_offset,
	get_struct_size,
} from "./utils/struct_layout.ts";
import {
	emit_view_materialize_owned,
	emit_view_string_arg,
	is_view_value,
} from "./utils/view_value.ts";

/**
 * A `mv` element transfers ownership into the array literal: the donor's
 * scope-exit reclaim must skip it. Mark the runtime owns-flag (the move may
 * sit in a branch, so the static-only skip is not enough); a heap string
 * donor uses its dedicated transfer path, a struct/enum/trait/class value
 * the generic moved-struct helper.
 */
/** Returns true when a heap-owned string donor was transferred (its buffer
 *  now belongs to the slot). */
export function mark_moved_array_element(value: BaseNode, status: BuildStatus): boolean {
	if (value.node_type !== "value" || !(value as ValueNode).is_moved) return false;
	const name = (value as ValueNode).value;
	if (transfer_string_donor(status, name)) return true;
	mark_moved_if_struct(value, status);
	return false;
}

/**
 * Pass a struct-typed param by address. For ValueNode (variable references)
 * we emit the variable's address; for inline struct constructors we build
 * them and rely on the constructor leaving the address in x0.
 */
/** The 64-bit pattern of a decimal float literal (`1.5`, `-2.0`, `3e8`), as
 *  an unsigned decimal string; null for anything else (an int literal, hex). */
function float_literal_bits(raw: string): string | null {
	const text = raw.replace(/_/g, "");
	if (!/^[+-]?(\d+\.\d*|\.\d+|\d+(\.\d*)?[eE][+-]?\d+)$/.test(text)) return null;
	const view = new DataView(new ArrayBuffer(8));
	view.setFloat64(0, Number(text));
	return view.getBigUint64(0).toString();
}

// Load an integer literal into x0. aarch64 `mov` (movz) only encodes unsigned
// 16-bit immediates (and movn for small negatives), so larger magnitudes must
// use a `ldr =imm` literal pool load. Accepts any base (hex/oct/bin/decimal)
// via `to_decimal_string`, since the assembler rejects `#0x..`/`#0o..`/`#0b..`.
function emit_int_immediate(status: BuildStatus, raw: string) {
	// A float literal (an element of a float array literal) loads its IEEE
	// bit pattern: every float family is a 64-bit double in a slot. Its text
	// (`1.5`) is not an immediate the assembler accepts.
	const bits = float_literal_bits(raw);
	if (bits !== null) raw = bits;
	const dec = to_decimal_string(raw);
	const n = parse_int_literal_bigint(raw);
	if (n !== null && n >= 0n && n <= 65535n) {
		emit_asm(status, `mov x0, #${dec}\n`);
	} else if (n !== null && n < 0n && n >= -65536n) {
		emit_asm(status, `movn x0, #${(-n - 1n).toString()}\n`);
	} else {
		emit_asm(status, `ldr x0, =${dec}\n`);
	}
}

export function emit_struct_address_param(node: BaseNode, status: BuildStatus) {
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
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
		build_node(node, status);
	}
}

/** Whether a node's type is a (non-simple) struct/class value type. */
function is_struct_type_node(node: BaseNode, status: BuildStatus): boolean {
	const t = type_from_value_node(node);
	return !!t?.name && !!status.structs.find((s) => s.name === t.name && !s.is_simple_type);
}

/** Whether a node's type is a VALUE struct (non-class): arguments of that
 *  type ride as a POINTER to the value (the callee copies through it), so
 *  call sites must hand over the address, not the first word. */
function is_value_struct_type_node(node: BaseNode, status: BuildStatus): boolean {
	const t = type_from_value_node(node);
	return (
		!!t?.name && !!status.structs.find((s) => s.name === t.name && !s.is_simple_type && !s.is_class)
	);
}

/** Allocate an array on the stack with an 8-byte length prefix.
 *  Writes the length at the start and returns the offset of the first element. */
/**
 * Zero `bytes` of the frame starting at `[x29, #offset]`: word stores (64
 * bytes at a time in a countdown loop for a large array), then byte stores for any tail. Uses
 * only x9/x10 scratch, so no live caller-saved value is disturbed.
 */
function emit_zero_frame_bytes(status: BuildStatus, offset: number, bytes: number): void {
	const words = Math.floor(bytes / 8);
	if (words > 16) {
		const id = (status.label_counter = (status.label_counter ?? 0) + 1);
		emit_asm(status, `add x9, x29, #${offset}\n`);
		emit_asm(status, `mov x10, #${words >> 3}\n`);
		emit_asm(status, `.Lzero_array_${id}:\n`);
		for (let i = 0; i < 4; i++) emit_asm(status, `stp xzr, xzr, [x9], #16\n`);
		emit_asm(status, `subs x10, x10, #1\n`);
		emit_asm(status, `b.ne .Lzero_array_${id}\n`);
		for (let i = words & ~7; i < words; i++) emit_asm(status, `str xzr, [x9], #8\n`);
	} else {
		for (let i = 0; i < words; i++) {
			emit_asm(status, `str xzr, [x29, #${offset + i * 8}]\n`);
		}
	}
	for (let b = words * 8; b < bytes; b++) {
		emit_asm(status, `strb wzr, [x29, #${offset + b}]\n`);
	}
}

function alloc_array_with_prefix(
	status: BuildStatus,
	length: number,
	element_size: number,
): number {
	const total_size = 8 + length * element_size;
	const start = allocate_stack_space(status, total_size, element_size);
	emit_asm(status, `mov x0, #${length}\n`);
	emit_asm(status, `str x0, [x29, #${start}]\n`);
	return start + 8;
}

/**
 * Slot offset for a scalar declaration inside a function frame. When loop
 * promotion PRE-allocated a slot for this name (ASM_PLAN_2 tranche D
 * addendum — the body's declares are walked before the body builds so they
 * can be register-promoted), that exact slot MUST be reused: the promotion's
 * loop-entry load and exit store-back target it, and allocating a second
 * slot would leave them reading/writing memory no other access touches (the
 * reverted naive attempt's uninitialized-memory bug). Falls back to a fresh
 * allocation for everything else. The recorded size must match the declare's
 * so a same-named non-scalar declare can never alias a scalar's slot.
 */
function declare_slot_offset(status: BuildStatus, name: string, size: number): number {
	if (status.preallocated_decl_slots?.get(name) === size) {
		const pre = status.stack_offsets?.get(name);
		if (pre !== undefined) return pre;
	}
	return allocate_stack_space(status, size, size);
}

/**
 * Storage for a trait-handle binding — an 8-byte pointer to the boxed
 * concrete instance. A root-scope global (`is_module_init`) gets
 * module-scope writable `.data` storage: its initializer runs as main's
 * prologue, but every other function resolves the symbol via
 * `emit_var_load`'s `adr` fallback, and a main frame slot left those
 * references undefined at link time (BUGS.md #5). Mirrors the class and
 * mv-struct global arms.
 */
function declare_trait_handle_storage(status: BuildStatus, node: DeclarationNode): void {
	// Record the declaration frame so a later reassignment anchors the
	// replacement here (not in whatever innermost scope the assignment runs
	// in — a loop body would free the new instance every iteration while the
	// variable still owns it). Mirrors the class-typed path's registration.
	if (status.function_return_label) {
		status.class_decl_frame?.set(node.name, (status.heap_cleanup_stack?.length ?? 1) - 1);
	}
	if (status.function_return_label && !node.is_module_init) {
		const offset = allocate_stack_space(status, 8);
		status.stack_offsets!.set(node.name, offset);
	} else if (node.is_module_init) {
		emit_data(status, ".data\n");
		emit_data(status, `${node.name}: .space 8\n.p2align 3\n`);
		emit_data(status, ".text\n");
		// A global's trait binding is visible from every function — record it
		// in the body-global map (trait_class_frames is per-body).
		if (!status.trait_class_globals) status.trait_class_globals = new Map();
		status.trait_class_globals.set(node.name, node.type.name);
	} else {
		emit_data(status, `${node.name}: .space 8\n`);
	}
}

let string_array_counter = 0;
let decl_const_counter = 0;
let decl_join_counter = 0;
/** Function-local folded-string declaration → its data label: an unrolled
 *  loop builds the same declaration once per copy, and they share one label. */
let folded_string_labels = new WeakMap<object, string>();

/** Reset module-level label counters so repeated builds of the same AST emit
 *  identical labels (the AST is shared across backends / repeated builds). */
export function reset_decl_const_counters() {
	string_array_counter = 0;
	decl_const_counter = 0;
	decl_join_counter = 0;
	folded_string_labels = new WeakMap();
}

function emit_string_array_labels(values: BaseNode[], status: BuildStatus): Map<string, string> {
	const labels = new Map<string, string>();
	values.forEach((value) => {
		const resolved = resolve_static_value(value, status);
		if (resolved !== null && resolved.startsWith('"')) {
			const label = `_str_arr_${string_array_counter++}`;
			register_static_literal(status, label, resolved);
			labels.set(resolved, label);
		}
	});
	return labels;
}

/**
 * Store one fat-string ARRAY ELEMENT — the (rodata label ptr, compile-time
 * len) pair — into the 16-byte slot at [base_reg, #slot]. Every string-array
 * builder must go through this so rows stay 16 bytes wide, matching the
 * T_SIZE=16 stride the index codegen and Buffer accessors read with.
 */
function emit_string_array_element(
	status: BuildStatus,
	resolved: string,
	labels: Map<string, string>,
	base_reg: string,
	slot: number,
) {
	const label = resolve_array_element(resolved, labels);
	emit_asm(status, `adr x0, ${label}\n`);
	emit_asm(status, `mov x1, #${string_literal_length(resolved)}\n`);
	if (slot < 0 || slot + 8 > 504 || !base_reg.startsWith("x")) {
		emit_asm(status, `str x0, [${base_reg}, #${slot}]\n`);
		emit_asm(status, `str x1, [${base_reg}, #${slot + 8}]\n`);
	} else {
		emit_asm(status, `stp x0, x1, [${base_reg}, #${slot}]\n`);
	}
}

/** One `.quad ptr / .quad len` fat-string row for a static data-directive
 *  array (16 bytes per element). */
function emit_string_data_row(
	emit: (text: string) => void,
	resolved: string,
	labels: Map<string, string>,
	first: boolean,
) {
	const label = resolve_array_element(resolved, labels);
	if (!first) emit(", ");
	emit(`.quad ${label}\n\t.quad ${string_literal_length(resolved)}`);
}

export { emit_string_array_labels };

function needs_runtime_array_init(values: BaseNode[], status: BuildStatus): boolean {
	return values.some((value) => {
		const resolved = resolve_static_value(value, status);
		return resolved !== null && resolved.startsWith('"');
	});
}

function resolve_array_element(raw: string, labels: Map<string, string>): string {
	if (raw.startsWith('"') && labels.has(raw)) {
		return labels.get(raw)!;
	}
	return raw;
}

export { resolve_array_element };

function get_raw_value(node: ValueNode, status?: BuildStatus): string {
	let val = node.value;
	if (val === "true") return "1";
	if (val === "false") return "0";
	const char_code = decode_char_literal(val);
	if (char_code !== undefined) return String(char_code);
	if (node.is_enum_shorthand && status) {
		const found = find_enum_for_case(val, status);
		if (found) {
			const enum_node = found.enum_node;
			const case_name = found.case_name;
			const idx = enum_node.cases.findIndex((c) => c.name === case_name);
			if (idx >= 0) return String(enum_node.cases[idx].tag_index ?? idx);
		}
	}
	if (is_int_literal(val)) return to_decimal_string(val);
	return val;
}

/**
 * A file-scope scalar with a constant initializer. The aarch64 output is one
 * __TEXT stream, where stores fault, so a root `var` (which functions may
 * assign) goes to __DATA and back; a `const` stays in the read-only stream.
 */
function emit_root_scalar(
	status: BuildStatus,
	node: DeclarationNode,
	directive: string,
	value: string,
	size: number,
) {
	const writable = node.declaration !== "const";
	if (writable) emit_data(status, ".data\n.p2align 3\n");
	emit_data(status, `${node.name}: ${directive} ${value}\n`);
	if (size % 4 !== 0) emit_data(status, `.p2align 2\n`);
	if (writable) emit_data(status, ".text\n");
}

function emit_data(status: BuildStatus, data: string) {
	if (status.function_return_label) {
		if (!status.function_data) status.function_data = "";
		status.function_data += data;
	} else {
		emit_asm(status, data);
	}
}

/** Whether a construction is built like any other call, not as an init into its
 *  destination.
 *
 *  A `ref string` argument is one: the call frees the string it replaces.
 *
 *  So is the spawn-sugar construction (Thread/Coroutine(fn(args)), or the
 *  generalized user-Awaitable-class flavor): never a struct-init call —
 *  build_node's func_call intercept packs the task eagerly and yields the
 *  instance (CLOSURE.md Phase 3b, ASYNC.md "User-defined async
 *  primitives"). */
export function builds_as_call(node: BaseNode): boolean {
	if (node.node_type !== "func_call") return false;
	const fc = node as FunctionCallNode;
	// The WeakHandle construction is a magic ctor too: it yields the
	// 16-byte handle VALUE through the struct-return machinery (x8 sret),
	// never as a struct-init call.
	if (fc.ref_param_indices?.some((i) => type_from_value_node(fc.params[i])?.name === "string")) {
		return true;
	}
	return !!(fc.is_thread_ctor || fc.is_fiber_ctor || fc.is_awaitable_ctor || fc.is_weak_ctor);
}

function is_struct_constructor(node: BaseNode, status: BuildStatus): boolean {
	if (node.node_type !== "func_call") return false;
	if (builds_as_call(node)) return false;
	const fc = node as FunctionCallNode;
	return !!status.structs.find((s) => s.name === fc.name && !s.is_simple_type);
}

/**
 * Whether an argument expression is a fat string VALUE: either its static
 * type names `string`, or it is a string literal (whose ValueNode.type may
 * be unset). Literals ride the pair ABI like any string.
 */
function arg_is_string(node: BaseNode): boolean {
	const v = node as { value?: string };
	if (node.node_type === "value" && typeof v.value === "string" && v.value.startsWith('"')) {
		return true;
	}
	const t = type_from_value_node(node);
	return t?.name === "string" && !t.is_view && !t.is_array;
}

function is_class_constructor(node: BaseNode, status: BuildStatus): boolean {
	if (node.node_type !== "func_call") return false;
	if (builds_as_call(node)) return false;
	const fc = node as FunctionCallNode;
	const s = status.structs.find((s) => s.name === fc.name && !s.is_simple_type);
	return !!s && !!s.is_class;
}

function emit_class_constructor_to_slot(
	fc: FunctionCallNode,
	slot_offset: number,
	status: BuildStatus,
	arr_name: string,
	trait_name?: string,
) {
	const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
	const struct_size = get_struct_size(fc.name, status);
	emit_asm(status, `mov x0, #${struct_size}\n`);
	emit_malloc(status);
	emit_asm(status, `str x0, [x29, #${slot_offset}]\n`);
	if (trait_name) {
		anchor_trait_array_slot(status, slot_offset, `${arr_name}_elem_${slot_offset}`, trait_name);
	} else {
		anchor_heap_pointer(status, `${arr_name}_elem_${slot_offset}`);
	}
	const outgoing = build_constructor_params(fc, param_regs, status);
	emit_asm(status, `ldr x0, [x29, #${slot_offset}]\n`);
	emit_asm(status, `bl ${fc.mangled_name ?? `${fc.name}_init`}\n`);
	if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
	mark_moved_ctor_args(fc, status);
}

function emit_struct_constructor_to_slot(
	fc: FunctionCallNode,
	slot_addr: string,
	status: BuildStatus,
) {
	const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
	const outgoing = build_constructor_params(fc, param_regs, status);
	emit_asm(status, slot_addr);
	emit_asm(status, `bl ${fc.mangled_name ?? `${fc.name}_init`}\n`);
	if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
	mark_moved_ctor_args(fc, status);
}

/** A literal element's constructor takes its `mv` args (a hoisted
 *  `m.copy()` temp): their scope-exit destroy must skip what the element
 *  now owns. */
function mark_moved_ctor_args(fc: FunctionCallNode, status: BuildStatus) {
	for (const idx of fc.move_param_indices ?? []) mark_moved_arg(fc, idx, status);
}

/**
 * Evaluate a constructor's params right-to-left into argument registers,
 * spilling each to a stack slot first so a later arg's evaluation can't
 * clobber an earlier arg's register. Struct/enum args are passed by address.
 *
 * Variadic-tuple constructors (e.g. Map<K,V>'s `#init(self, ...[K,V] pairs)`)
 * are packed: the variadic args go into a stack array, and the callee receives
 * a (count, pointer) pair in the two register slots the variadic param
 * occupies — mirroring the regular call convention in build_function_call_node.
 *
 * Returns the outgoing stack-arg area size (0 if no overflow). When > 0, the
 * caller has had sp lowered by that amount and must `add sp, sp, #outgoing`
 * after the `bl`. Constructor calls reserve x0 for the destination pointer,
 * so register slots start at x1 — overflow begins at the 8th arg (slot 8).
 */
export function build_constructor_params(
	fc: FunctionCallNode,
	param_regs: string[],
	status: BuildStatus,
): number {
	// A tuple-literal constructor (`[mv t, mv c]`): register every bare
	// `mv <local>` argument so the source's scope-exit cleanup is
	// suppressed (the tuple's fields own the transferred buffers now).
	mark_tuple_literal_move_owners(fc, status, (name) => mark_local_moved_flag(status, name));
	const variadic_idx = fc.variadic_param_index;
	// A DEFERRED generic-body zero-arg constructor against a VARIADIC custom
	// #init (`Map<TK, TV>()` inside Map.copy): the clone is never re-checked,
	// so `variadic_param_index` was never stamped and the call would run with
	// a garbage pairs count in x1 (the callee loops `i < count` over the
	// pairs pointer — SIGSEGV, or silent corruption). Mirror the C backend's
	// empty-bundle emission (build_c/build_function_call_node): marshal the
	// hidden (count, pointer) pair with count = 0 and a valid (never
	// dereferenced) stack address. Zero non-variadic params means the pair
	// lands in x1/x2 with no overflow, so nothing else is needed.
	if (variadic_idx === undefined && fc.params.length === 0) {
		const resolved =
			(fc as unknown as { resolved_function?: FunctionNode }).resolved_function ??
			status.structs.find((s) => s.name === fc.name)?.functions.find((f) => f.name === "#init");
		const variadic_param = resolved?.params?.find((p) => p.is_variadic);
		if (
			resolved &&
			variadic_param &&
			resolved.params.filter((p) => !p.is_self_param && !p.is_variadic).length === 0
		) {
			const elem_type_name = variadic_param.type.tuple_types?.length
				? variadic_param.type.tuple_types[0].name
				: variadic_param.type.name || "int";
			const elem_struct = status.structs.find(
				(s) => s.name === elem_type_name && !s.is_simple_type,
			);
			// One reserved element keeps the pointer a valid, uniquely-owned
			// stack address even though count = 0 (never read at 0).
			const elem_size = elem_struct
				? get_struct_size(elem_type_name, status)
				: elem_type_name === "string"
					? 16
					: 8;
			const arr_offset = allocate_stack_space(status, 8 + elem_size, 16);
			emit_asm(status, `str xzr, [x29, #${arr_offset}]\n`);
			emit_asm(status, `mov x1, #0\n`);
			emit_asm(status, `add x2, x29, #${arr_offset + 8}\n`);
		}
	}
	if (
		variadic_idx !== undefined &&
		fc.params[variadic_idx] &&
		fc.params[variadic_idx].node_type === "array"
	) {
		const arr = fc.params[variadic_idx] as ArrayValuesNode;
		const elem_type_name = arr.type.name || "int";
		const elem_struct = status.structs.find((s) => s.name === elem_type_name && !s.is_simple_type);
		// A fat `string` element is a 16-byte { ptr, len } slot even though
		// `string` has no struct node (which would size it at 8).
		const elem_is_string = elem_type_name === "string";
		const elem_size = elem_struct
			? get_struct_size(elem_type_name, status)
			: elem_is_string
				? 16
				: 8;
		const count = arr.values.length;
		// Pack behind an 8-byte length prefix so the buffer carries the
		// standard aarch64 array layout (first-element pointer, length at
		// [-8]) — matching the plain variadic call path in
		// build_function_call_node. Always reserve at least one element so
		// the pointer we pass is a valid, uniquely-owned stack address even
		// when there are zero variadic args.
		const arr_offset = allocate_stack_space(status, 8 + Math.max(count, 1) * elem_size, 16);
		const data_base = arr_offset + 8;
		emit_asm(status, `mov x0, #${count}\n`);
		emit_asm(status, `str x0, [x29, #${arr_offset}]\n`);

		// Evaluate each variadic arg into its slot (right-to-left).
		for (let j = count - 1; j >= 0; j--) {
			const arg = arr.values[j];
			const slot_offset = data_base + j * elem_size;
			if (elem_struct && arg.node_type === "func_call") {
				// Tuple/struct constructor: eval params into x1..x7, then call _init
				// with x0 pointing at this slot. A by-value string OR view param
				// consumes TWO consecutive registers (ptr, len) — matching
				// _init's pair prologue — so compute a slot map left-to-right
				// before packing.
				const tfc = arg as FunctionCallNode;
				const fc_param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
				const fc_slots: number[] = [];
				let fc_total = 0;
				for (let k = 0; k < tfc.params.length; k++) {
					fc_slots.push(fc_total);
					fc_total +=
						arg_is_string(tfc.params[k]) || !!(tfc.params[k] as any).type?.is_view ? 2 : 1;
				}
				// Building a param can use any register (`["a\{n}", "b"]` renders
				// its first), so unless all are plain values each waits on the
				// stack.
				const fc_spill = tfc.params.every((p) => p.node_type === "value")
					? undefined
					: allocate_stack_space(status, fc_total * 8, 16);
				for (let k = tfc.params.length - 1; k >= 0; k--) {
					const arg_is_view_arg = !!(tfc.params[k] as any).type?.is_view;
					// A value-struct param must pass its ADDRESS: the tuple's
					// _init receives struct fields as pointers and copies
					// through them (see build_struct_node's field-init copy
					// path). build_node would hand back only the value's
					// first word — the variadic-pairs Map<string, Struct>
					// constructor then read through garbage and SIGSEGV'd.
					const param_by_address =
						!arg_is_string(tfc.params[k]) &&
						!arg_is_view_arg &&
						is_value_struct_type_node(tfc.params[k], status);
					if (arg_is_view_arg) {
						emit_view_string_arg(tfc.params[k], status);
					} else if (param_by_address) {
						emit_struct_address_param(tfc.params[k], status);
					} else {
						build_node(tfc.params[k], status);
					}
					ensure_newline(status);
					const reg_idx = fc_slots[k];
					if (fc_spill !== undefined) {
						const offset = fc_spill + reg_idx * 8;
						emit_asm(status, `str x0, [x29, #${offset}]\n`);
						if (arg_is_string(tfc.params[k]) || arg_is_view_arg) {
							emit_asm(status, `str x1, [x29, #${offset + 8}]\n`);
						}
						continue;
					}
					if (
						(arg_is_string(tfc.params[k]) || arg_is_view_arg) &&
						reg_idx + 1 < fc_param_regs.length
					) {
						// Move the LEN half FIRST: the pair rides in x0/x1,
						// and for slot 0 the ptr destination IS x1 — moving
						// it first would destroy the length.
						emit_asm(status, `mov ${fc_param_regs[reg_idx + 1]}, x1\n`);
						emit_asm(status, `mov ${fc_param_regs[reg_idx]}, x0\n`);
					} else {
						emit_asm(status, `mov ${fc_param_regs[reg_idx]}, x0\n`);
					}
				}
				if (fc_spill !== undefined) {
					for (let r = 0; r < Math.min(fc_total, fc_param_regs.length); r++) {
						emit_asm(status, `ldr ${fc_param_regs[r]}, [x29, #${fc_spill + r * 8}]\n`);
					}
				}
				emit_asm(status, `add x0, x29, #${slot_offset}\n`);
				emit_asm(status, `bl ${tfc.mangled_name ?? `${tfc.name}_init`}\n`);
			} else if (elem_struct) {
				emit_struct_address_param(arg, status);
				ensure_newline(status);
				emit_asm(status, `mov x1, x0\n`);
				emit_asm(status, `add x0, x29, #${slot_offset}\n`);
				for (let b = 0; b < elem_size; b += 8) {
					emit_asm(status, `ldr x2, [x1, #${b}]\n`);
					emit_asm(status, `str x2, [x0, #${b}]\n`);
				}
			} else if (elem_is_string) {
				// Fat string element: store both (ptr, len) halves.
				build_node(arg, status);
				ensure_newline(status);
				emit_asm(status, `str x0, [x29, #${slot_offset}]\n`);
				emit_asm(status, `str x1, [x29, #${slot_offset + 8}]\n`);
			} else {
				build_node(arg, status);
				ensure_newline(status);
				emit_asm(status, `str x0, [x29, #${slot_offset}]\n`);
			}
		}

		// Non-variadic params (everything except the packed array). They occupy
		// the register slots before the variadic count/pointer.
		const non_variadic: { node: BaseNode; by_address: boolean }[] = [];
		for (let i = 0; i < fc.params.length; i++) {
			if (i === variadic_idx) continue;
			const param = fc.params[i];
			const param_type = (param as any).type?.name || "";
			const by_address =
				!!status.structs.find((s) => s.name === param_type && !s.is_simple_type) ||
				!!status.enums.find((e) => e.name === param_type && e.has_associated_data);
			non_variadic.push({ node: param, by_address });
		}
		const nv = non_variadic.length;
		// The non-variadic params plus the hidden (count, pointer) pair occupy
		// `nv + 2` slots: non-variadic first (param_regs indices 0..nv-1, i.e.
		// x1..), then the count (index nv) and array pointer (index nv+1).
		// x0 is reserved for the destination pointer, so register slots run
		// x1..x7 (7 slots); anything past slot 7 (slot 8+) overflows into the
		// caller's outgoing stack area. Spill every slot first, then load the
		// in-register slots and copy the overflow slots to the outgoing area.
		const total_slots = nv + 2;
		const slots_base = allocate_stack_space(status, total_slots * 8, 16);
		const count_slot = slots_base + nv * 8;
		const ptr_slot = count_slot + 8;

		// Spill non-variadic params right-to-left (their evaluation may
		// clobber any register).
		for (let i = nv - 1; i >= 0; i--) {
			const ep = non_variadic[i];
			if (ep.by_address) {
				emit_struct_address_param(ep.node, status);
			} else {
				build_node(ep.node, status);
			}
			ensure_newline(status);
			emit_asm(status, `str x0, [x29, #${slots_base + i * 8}]\n`);
		}

		// Store the count and array pointer into their slots.
		emit_int_immediate(status, String(count));
		ensure_newline(status);
		emit_asm(status, `str x0, [x29, #${count_slot}]\n`);
		emit_asm(status, `add x0, x29, #${data_base}\n`);
		emit_asm(status, `str x0, [x29, #${ptr_slot}]\n`);

		// Load in-register slots (x1..x7). param_regs index i maps to slot
		// i+1; indices past slot 7 are overflow.
		const reg_slots = Math.min(total_slots, NUM_REG_ARGS - 1);
		for (let i = 0; i < reg_slots; i++) {
			emit_asm(status, `ldr ${param_regs[i]}, [x29, #${slots_base + i * 8}]\n`);
		}

		// AAPCS64: slots past x7 go in the caller's outgoing area at [sp] at
		// the moment of the bl. The caller restores sp after the bl.
		const overflow_count = Math.max(0, total_slots - (NUM_REG_ARGS - 1));
		if (overflow_count > 0) {
			const outgoing_size = Math.ceil((overflow_count * 8) / 16) * 16;
			emit_asm(status, `sub sp, sp, #${outgoing_size}\n`);
			const overflow_first = NUM_REG_ARGS - 1;
			for (let k = 0; k < overflow_count; k++) {
				emit_asm(status, `ldr x9, [x29, #${slots_base + (overflow_first + k) * 8}]\n`);
				emit_asm(status, `str x9, [sp, #${k * 8}]\n`);
			}
			return outgoing_size;
		}
		return 0;
	}

	const has_args = fc.params.length > 0;
	// Fat-string args consume TWO AAPCS slots (ptr, len pair); so does every
	// `view T` argument (the universal pair ABI), matching the init
	// prologue's two-slot consumption per view field. A nullable SCALAR
	// field argument (`int? f`) is a (value, flag) pair — also two slots.
	const by_ref = fc.params.map(
		(p, i) => !!fc.ref_param_indices?.includes(i) && !(p as ValueNode).type?.is_array,
	);
	const arg_pair: boolean[] = [];
	const arg_is_view: boolean[] = [];
	const arg_is_nullable_scalar: boolean[] = [];
	let base_slot_count = 0;
	const ctor_callee_params = fc.resolved_function?.params?.filter((p) => !p.is_self_param);
	for (let i = 0; i < fc.params.length; i++) {
		const p = fc.params[i];
		const pt = (p as any).type?.name || "";
		const lit =
			p.node_type === "value" && typeof (p as ValueNode).value === "string"
				? ((p as ValueNode).value as string).startsWith('"')
				: false;
		const is_view = !!(p as any).type?.is_view;
		// Nullable scalar detection: the checker stamped the callee param
		// index; prefer the callee param type, then the argument's static
		// type (a bare `int?` arg). A non-null scalar lifted into an `int?`
		// field is not advertised as a pair by the argument type alone — for
		// that case consult the constructor's required field types.
		let nullable_scalar = false;
		if (fc.nullable_param_indices?.includes(i)) {
			const cp = ctor_callee_params?.[i];
			if (cp && is_nullable_scalar_type(cp.type, status)) {
				nullable_scalar = true;
			} else if (is_nullable_scalar_type((p as any).type, status)) {
				nullable_scalar = true;
			} else if (!cp) {
				// Auto-ctor: the i-th arg maps to the i-th required (no-default)
				// field of the constructed struct.
				const ctor_struct = status.structs.find((s) => s.name === fc.name && !s.is_simple_type);
				const required = ctor_struct?.fields.filter((f) => f.value == null);
				const field = required?.[i];
				if (field && is_nullable_scalar_type(field.type, status)) nullable_scalar = true;
			}
		}
		// A string ARRAY (`Array<string>` / `string[]`, also typed
		// name="string") is one buffer-pointer slot, as in the callee prologue.
		const is_string_pair = pt === "string" && !(p as any).type?.is_array;
		const is_pair = !by_ref[i] && (is_string_pair || lit || is_view || nullable_scalar);
		arg_pair.push(is_pair);
		arg_is_view.push(is_view);
		arg_is_nullable_scalar.push(nullable_scalar);
		base_slot_count += is_pair ? 2 : 1;
	}
	let base = 0;
	if (has_args) {
		base = allocate_stack_space(status, base_slot_count * 8, 16);
	}
	const arg_slot_base: number[] = [];
	{
		let acc = 0;
		for (let i = 0; i < fc.params.length; i++) {
			arg_slot_base.push(acc);
			acc += arg_pair[i] ? 2 : 1;
		}
	}
	for (let i = fc.params.length - 1; i >= 0; i--) {
		const param = fc.params[i];
		const param_type = (param as any).type?.name || "";
		if (by_ref[i]) {
			emit_address_of(param, status);
			ensure_newline(status);
			emit_asm(status, `str x0, [x29, #${base + arg_slot_base[i] * 8}]\n`);
			continue;
		}
		if (arg_is_nullable_scalar[i]) {
			// A nullable scalar field argument is a (value, flag) pair:
			// `null` → both zero; a bare nullable variable → its value + flag;
			// anything else → the value with flag = 1.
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
			emit_asm(status, `str x0, [x29, #${base + arg_slot_base[i] * 8}]\n`);
			emit_asm(status, `str x1, [x29, #${base + (arg_slot_base[i] + 1) * 8}]\n`);
			continue;
		}
		if (arg_pair[i]) {
			// A view argument rides the (ptr, len) pair ABI whatever its
			// element type — a non-string view value's bare build loads only
			// the ptr half, so route through emit_view_string_arg. Fat
			// strings already build as the full pair. A `null` literal (type
			// rewritten to the param's `string?` by the checker) zeroes BOTH
			// halves — its bare build leaves x1 (the len) holding garbage.
			if (arg_is_view[i]) {
				emit_view_string_arg(param, status);
			} else if (param.node_type === "value" && (param as ValueNode).value === "null") {
				emit_asm(status, `mov x0, #0\n`);
				emit_asm(status, `mov x1, #0\n`);
			} else {
				build_node(param, status);
			}
			ensure_newline(status);
			emit_asm(status, `str x0, [x29, #${base + arg_slot_base[i] * 8}]\n`);
			emit_asm(status, `str x1, [x29, #${base + (arg_slot_base[i] + 1) * 8}]\n`);
			continue;
		}
		if (param.node_type === "array" && param_type === "string") {
			// Static string-array arg: emit a .quad data label and pass its address.
			// Elements are fat (ptr, len) pairs — each row carries the label
			// plus its byte length, matching the 16-byte stride pair readers
			// (.at, element copies) load from the receiver side.
			const arr = param as ArrayValuesNode;
			const rows: string[] = [];
			arr.values.forEach((v, _idx) => {
				const resolved = resolve_static_value(v, status);
				if (resolved !== null && resolved.startsWith('"')) {
					const label = `_arr_str_${string_array_counter++}`;
					register_static_literal(status, label, resolved);
					rows.push(`.quad ${label}\n\t.quad ${string_literal_length(resolved)}`);
				} else {
					rows.push(`.quad ${resolved !== null ? resolved : "0"}\n\t.quad 0`);
				}
			});
			const label = `_arr_param_${string_array_counter++}`;
			emit_asm(status, `${label}: ${rows.join("\n\t")}\n.p2align 2\n`);
			emit_asm(status, `adr x0, ${label}\n`);
		} else if (fc.nullable_param_indices?.includes(i)) {
			// A nullable struct value field (`T? field`, T a non-class
			// struct) needs combined `[struct | flag]` storage at the call
			// site so the constructor (which writes the field through the
			// destination pointer) reads the flag at `[field_addr +
			// struct_size]`. Same shapes as the free-function path in
			// build_function_call_node.
			const arg = param;
			const struct_size = get_struct_size(param_type, status);
			if (arg.node_type === "value" && (arg as ValueNode).value === "null") {
				// `null` arg: zero the flag slot, leave value bytes
				// uninitialised (the constructor won't read them).
				const off = allocate_stack_space(status, struct_size + 8);
				emit_asm(status, `str xzr, [x29, #${off + struct_size}]\n`);
				emit_asm(status, `add x0, x29, #${off}\n`);
			} else if (
				arg.node_type === "value" &&
				is_nullable_struct_type((arg as ValueNode).type, status)
			) {
				// Bare nullable variable — its storage is already combined.
				emit_var_address(status, "x0", (arg as ValueNode).value);
			} else {
				// Non-null rvalue: build it (lands its address in x0),
				// materialise into a combined region with value + flag = 1.
				emit_struct_address_param(arg, status);
				ensure_newline(status);
				const off = allocate_stack_space(status, struct_size + 8);
				for (let b = 0; b < struct_size; b += 8) {
					emit_asm(status, `ldr x9, [x0, #${b}]\n`);
					emit_asm(status, `str x9, [x29, #${off + b}]\n`);
				}
				emit_asm(status, `mov x9, #1\n`);
				emit_asm(status, `str x9, [x29, #${off + struct_size}]\n`);
				emit_asm(status, `add x0, x29, #${off}\n`);
			}
		} else if (
			// A heap `Array<T>` argument is the buffer pointer itself (its
			// type name keys the ELEMENT struct, not a by-address struct).
			(param as any).type?.storage_kind !== "heap_array" &&
			(!!status.structs.find((s) => s.name === param_type && !s.is_simple_type) ||
				!!status.enums.find((e) => e.name === param_type && e.has_associated_data))
		) {
			emit_struct_address_param(param, status);
		} else if (
			// A heap `Array<T>` filling an inline `T[N]` field
			// (`Big(Array.with(7, 100))`): pass its elements, past the header.
			emit_fixed_array_arg(
				param,
				status.structs
					.find((s) => s.name === fc.name && !s.is_simple_type)
					?.functions.find((f) => f.name === "#init")
					?.params?.filter((p) => !p.is_self_param)?.[i]?.type,
				false,
				status,
			)
		) {
			// The element pointer (see emit_fixed_array_arg).
		} else {
			build_node(param, status);
		}
		ensure_newline(status);
		emit_asm(status, `str x0, [x29, #${base + arg_slot_base[i] * 8}]\n`);
	}
	// `param_regs` is ["x1".."x7"] — slot index for arg i is i+1 (x0 is the
	// destination pointer). Fat-string args occupy TWO consecutive slots.
	// Load each in-register arg, skipping args whose slot falls past x7
	// (those are spilled to the outgoing area below).
	{
		let load_slot = 1;
		for (let i = 0; i < fc.params.length; i++) {
			if (load_slot >= NUM_REG_ARGS) break;
			emit_asm(
				status,
				`ldr ${param_regs[load_slot - 1]}, [x29, #${base + arg_slot_base[i] * 8}]\n`,
			);
			if (arg_pair[i]) {
				if (load_slot + 1 < NUM_REG_ARGS) {
					emit_asm(
						status,
						`ldr ${param_regs[load_slot]}, [x29, #${base + (arg_slot_base[i] + 1) * 8}]\n`,
					);
				}
				load_slot += 2;
			} else {
				load_slot += 1;
			}
		}
	}
	// AAPCS64: args past slot 7 go in the caller's outgoing area at [sp] at
	// the moment of the bl. Lower sp by the outgoing area size and copy each
	// overflow arg from its spill slot; the caller restores sp after the bl.
	// SLOT count, not param count — a fat-string/view arg occupies two slots,
	// so counting params would drop every overflow arg after the first (e.g.
	// `Big(name, a..g)`: 8 params = 9 slots → 2 overflow args, not 1).
	const overflow_count = Math.max(0, base_slot_count - (NUM_REG_ARGS - 1));
	if (overflow_count > 0) {
		const outgoing_size = Math.ceil((overflow_count * 8) / 16) * 16;
		emit_asm(status, `sub sp, sp, #${outgoing_size}\n`);
		const overflow_first = NUM_REG_ARGS - 1;
		for (let k = 0; k < overflow_count; k++) {
			emit_asm(status, `ldr x9, [x29, #${base + (overflow_first + k) * 8}]\n`);
			emit_asm(status, `str x9, [sp, #${k * 8}]\n`);
		}
		return outgoing_size;
	}
	return 0;
}

function emit_global_slot_addr(status: BuildStatus, name: string, offset: number) {
	if (offset === 0) {
		emit_asm(status, `adr x0, ${name}\n`);
	} else {
		emit_asm(status, `adr x0, ${name}\n`);
		emit_asm(status, `add x0, x0, #${offset}\n`);
	}
}

function emit_stack_slot_addr(offset: number): string {
	if (offset === 0) {
		return `add x0, x29, #0\n`;
	}
	return `add x0, x29, #${offset}\n`;
}

function has_complex_elements(values: BaseNode[], status: BuildStatus): boolean {
	return values.some((v) => resolve_static_value(v, status) === null);
}

function resolve_array_values(node: any, status: BuildStatus): string[] | null {
	if (node.node_type === "array") {
		return (node as ArrayValuesNode).values
			.map((v) => resolve_static_value(v, status))
			.filter((v): v is string => v !== null);
	}
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
		const decl = status.scoped_declarations.find((d) => d.name === name);
		if (decl && decl.value) return resolve_array_values(decl.value, status);
	}
	if (node.node_type === "op") {
		const op = node as OperationNode;
		if (op.operator_func && op.type.is_array) {
			const left_vals = resolve_array_values(op.left_value, status);
			const right_vals = resolve_array_values(op.right_value, status);
			if (left_vals && op.op === "+") {
				const right_all = right_vals || [];
				return [...left_vals, ...right_all];
			}
			if (left_vals && op.op === "*" && op.right_value.node_type === "value") {
				const multiplier = parseInt((op.right_value as ValueNode).value);
				const result: string[] = [];
				for (let i = 0; i < multiplier; i++) result.push(...left_vals);
				return result;
			}
		}
	}
	return null;
}

function resolve_string_value(node: any, status: BuildStatus): string | null {
	if (node.node_type === "value") {
		const val = (node as ValueNode).value;
		if (val.startsWith('"') && val.endsWith('"')) return val;
		// Only resolve a variable to its declaration initializer while it still
		// holds it: a reassigned name (`tag = …`) must fold at RUNTIME, not to
		// the stale initializer.
		if (status.reassigned_vars?.has(val)) return null;
		const decl = status.scoped_declarations.find((d) => d.name === val);
		if (decl && decl.value) return resolve_string_value(decl.value, status);
	}
	if (node.node_type === "op" && node.type?.name === "string") {
		return resolve_string_op(node, status);
	}
	return null;
}

function strip_quotes(s: string): string {
	return s.slice(1, -1);
}

function resolve_string_op(op: OperationNode, status: BuildStatus): string | null {
	const left = resolve_string_value(op.left_value, status);
	if (!left) return null;
	const left_content = strip_quotes(left);

	if (op.op === "+") {
		const right = resolve_string_value(op.right_value, status);
		if (!right) return null;
		const right_content = strip_quotes(right);
		// Byte-hazard guard: folding concatenates RAW source text, so an
		// escape at the end of the left literal would be re-parsed against
		// the start of the right one (`"a\x80" + "b"` folds to `"a\x80b"`,
		// which the assembler reads greedily as 0x0B, not 0x80,"b"). Any
		// backslash in either side vetoes the fold; the runtime concat path
		// parses each literal independently and is always correct.
		if (left_content.includes("\\") || right_content.includes("\\")) return null;
		return `"${left_content}${right_content}"`;
	}

	if (op.op === "*") {
		if (op.right_value.node_type === "value") {
			const multiplier = parseInt((op.right_value as ValueNode).value);
			if (isNaN(multiplier)) return null;
			// Same hazard at every copy boundary (`"\x41" * 2` is fine, but
			// a trailing hex escape meeting a leading hex digit re-parses).
			if (left_content.includes("\\")) return null;
			return `"${left_content.repeat(multiplier)}"`;
		}
	}

	return null;
}

const FLOAT_LITERAL_RE = /^(\+|-)?\d+\.\d+([eE](\+|-)?\d+)?$/;

/**
 * Fold a module-level primitive `const`/`var` initializer to a literal string
 * when it is a compile-time constant: literal operands, references to other
 * foldable module-level consts, and arithmetic/bitwise operators over them.
 * Returns null when the value can only be computed at runtime (a call, a
 * field read, …), which a file-scope `.quad` initializer cannot express.
 *
 * Without this, `pub const N = 3 + 4` at module scope reserved
 * `N: .space 8` and emitted its store as dead code between functions, so
 * every read observed 0 (FOLLOWUP.md). Integer math is exact via BigInt so
 * 64-bit constants are not rounded through JS doubles; float arithmetic
 * falls back to JS doubles (which match Nomen's `float`).
 */
function fold_const_scalar(
	node: BaseNode | undefined,
	status: BuildStatus,
	seen: Set<string>,
): string | null {
	if (!node) return null;
	if (node.node_type === "grouped") {
		return fold_const_scalar((node as unknown as { value: BaseNode }).value, status, seen);
	}
	if (node.node_type === "value") {
		const value_node = node as ValueNode;
		const raw = get_raw_value(value_node, status);
		if (is_int_literal(raw)) return to_decimal_string(raw);
		if (FLOAT_LITERAL_RE.test(raw)) return raw;
		// A reference to another module-level const: fold it through,
		// cycle-guarded so `const A = B; const B = A` can't recurse forever.
		if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw) && !seen.has(raw)) {
			const decl = find_global_const(raw, status);
			if (decl?.value) {
				seen.add(raw);
				const folded = fold_const_scalar(decl.value, status, seen);
				seen.delete(raw);
				return folded;
			}
		}
		return null;
	}
	if (node.node_type === "op") {
		const op = node as OperationNode;
		// A resolved operator overload is a user function, never a constant.
		if (op.operator_func) return null;
		const left = fold_const_scalar(op.left_value, status, seen);
		if (left === null) return null;
		const right = fold_const_scalar(op.right_value, status, seen);
		if (right === null) return null;
		return apply_const_op(op.op, left, right);
	}
	return null;
}

/** Apply one arithmetic/bitwise operator to two folded literal strings.
 *  Float operands use JS doubles; integral operands stay exact via BigInt. */
function apply_const_op(op: string, left: string, right: string): string | null {
	if (FLOAT_LITERAL_RE.test(left) || FLOAT_LITERAL_RE.test(right)) {
		const a = Number(left);
		const b = Number(right);
		if (!isFinite(a) || !isFinite(b)) return null;
		switch (op) {
			case "+":
				return String(a + b);
			case "-":
				return String(a - b);
			case "*":
				return String(a * b);
			case "/":
				return b === 0 ? null : String(a / b);
			default:
				return null;
		}
	}
	let a: bigint;
	let b: bigint;
	try {
		a = BigInt(left);
		b = BigInt(right);
	} catch {
		return null;
	}
	switch (op) {
		case "+":
			return (a + b).toString();
		case "-":
			return (a - b).toString();
		case "*":
			return (a * b).toString();
		case "/":
			return b === 0n ? null : (a / b).toString();
		case "%":
			return b === 0n ? null : (a % b).toString();
		// The count is taken modulo 64, as `lsl`/`asr` take it at run time;
		// a left shift wraps to 64 bits.
		case "<<":
			return BigInt.asIntN(64, a << (b & 63n)).toString();
		case ">>":
			return (a >> (b & 63n)).toString();
		case "&":
			return (a & b).toString();
		case "|":
			return (a | b).toString();
		case "^":
			return (a ^ b).toString();
		default:
			return null;
	}
}

/** The root-scope `const` declaration named `name` (used to fold a const
 *  reference through to its initializer). Mutable `var`s are deliberately
 *  excluded: their value is established by module init, so baking in the
 *  declaration's initializer could differ from the runtime value. */
function find_global_const(name: string, status: BuildStatus): DeclarationNode | undefined {
	const statements = (status.root as unknown as { statements?: BaseNode[] }).statements ?? [];
	return statements.find(
		(s): s is DeclarationNode =>
			s.node_type === "declare" &&
			(s as DeclarationNode).declaration === "const" &&
			(s as DeclarationNode).name === name,
	);
}

/**
 * Emit a declaration INITIALIZER expression. Under NIR-driven emission the
 * lowered `NirExpr` rides in and descends through `emit_expr_from_nir` (the
 * expression seam); without one — or if the lowered expr doesn't carry this
 * exact AST node (from_ast is 1:1, so that can't happen) — it is exactly the
 * historical `build_node(value)`. Every semantic decision (type routing,
 * ownership marks, view materialization) stays on the AST node in the builder.
 */
function emit_init_value(
	value: BaseNode,
	nir: NirExpr | null | undefined,
	status: BuildStatus,
): void {
	if (nir && nir.node === value) {
		emit_expr_from_nir(nir, status);
		return;
	}
	build_node(value, status);
}

/** The lowered NIR element expr for element `i` of an array-literal init:
 *  array literals lower to a `call` whose args are the index-aligned
 *  elements (same shape the return path consumes). */
function nir_array_element(
	nir: NirExpr | null | undefined,
	arr: BaseNode | null | undefined,
	i: number,
): NirExpr | undefined {
	return nir?.kind === "call" && nir.node === arr ? nir.facts.args[i] : undefined;
}

export default function build_declaration_node(
	node: DeclarationNode,
	status: BuildStatus,
	nir_init?: NirExpr | null,
	nir_swap?: NirExpr | null,
) {
	// The ref sets are per function and keyed by name: a `ref def` bound in
	// a loop body stayed in them, so a later plain `const def` was emitted as
	// a pointer (`def->tag` on a struct value in C, a garbage deref on
	// aarch64). A non-ref declaration takes the name back; a ref one re-adds
	// it while it's built.
	if (!node.is_ref_binding && !node.type?.is_ref) {
		for (const name of [node.name]) {
			status.function_ref_params?.delete(name);
			status.ref_local_vars?.delete(name);
		}
	}
	const join = node.swap ? undefined : nullable_branch_join(node.type, node.value, status);
	if (join) {
		const [declaration, store] = split_nullable_join(node, join);
		build_declaration_node(declaration, status);
		build_node(store, status);
		return;
	}
	// While the initializer builds, an exit from inside it (a `return` in a
	// match/if arm) must not reclaim this binding: it holds nothing yet.
	if (!status.in_flight_declarations) status.in_flight_declarations = new Set();
	status.in_flight_declarations.add(node);
	try {
		build_declaration(node, status, nir_init, nir_swap);
	} finally {
		status.in_flight_declarations.delete(node);
	}
	const swap_store = moved_enum_swap(node, status);
	if (swap_store) build_node(swap_store, status);
	// An owning binding of an element read (`const s = a.at(0)` over `mv`
	// structs, checker-stamped): the slot holds a bitwise image of the
	// element, which the binding must not own — deep-copy it in place
	// (`<T>_copy` reads each field before writing its result).
	const offset = node.copy_on_bind && !node.is_ref_binding && status.stack_offsets?.get(node.name);
	if (offset !== undefined && offset !== false) {
		emit_asm(status, `add x0, x29, #${offset}\n`);
		emit_asm(status, `mov x8, x0\n`);
		emit_asm(status, `bl ${mono_type_name(node.type)}_copy\n`);
	}
}

function build_declaration(
	node: DeclarationNode,
	status: BuildStatus,
	nir_init?: NirExpr | null,
	nir_swap?: NirExpr | null,
) {
	if (node.name) forget_shadowed_ownership(status, node.name);
	// Any `Array<T>?` local may hold null: its scope-exit walk is guarded.
	if (node.type?.is_nullable_array) {
		if (!status.nullable_heap_array_vars) status.nullable_heap_array_vars = new Set();
		status.nullable_heap_array_vars.add(node.name);
	}
	// A `var _ = <expr>` discard of a VOID expression (a value-less result
	// propagation such as `close()!`) has nothing to bind — emit the
	// expression as a statement.
	if (node.type?.name === "void" && node.value) {
		build_node(node.value, status);
		status.code += "\n";
		return;
	}

	// A root `var string` global: module storage for the fat pair plus an
	// owns flag; main's prologue stores the initial value (string_global.ts).
	if (node.is_module_init && node.value && status.string_globals?.has(node.name)) {
		emit_data(status, string_global_storage(node.name));
		emit_string_global_store(node.name, node.value, status, () =>
			emit_init_value(node.value!, nir_init, status),
		);
		return;
	}

	// A declaration with no name, type, or value is an internal-invariant
	// violation: the checker stamps every declaration it passes through. The
	// historic Init-main desugar residue routed a block/func-shaped node
	// (one carrying `statements`) into this builder and TypeError'd the build
	// driver at the `node.type.is_view` read below with no diagnosis. This is
	// the ground-truth backstop — the build fails with the offending node
	// instead of crashing.
	if (!node.name && !node.type && !node.value) {
		if (!status.build_errors) status.build_errors = [];
		status.build_errors.push({
			message: `aarch64 cannot build a declaration with no name, type, or value — a malformed node reached the emitter (internal-invariant violation)`,
			start: node.start,
		});
		return;
	}
	// In-place push, donor form: the checker stamped this binding because the
	// immediately following statement is `items.push(mv <name>)` and the
	// binding has no other use — construct the initializer's result directly
	// into the container's fresh slot and materialize nothing for the
	// binding (the push supplies the length bump). Falls through when the
	// shape changed under us.
	if (build_in_place_donor_declaration(node, status)) {
		return;
	}
	// Return-side NRVO: the checker stamped this binding as the
	// sole escape of a value-struct-returning function — construct the
	// initializer directly in the caller's sret buffer (the incoming x8,
	// spilled to the frame so the init call's own `bl`s — and the call
	// emitter's per-argument re-preset, keyed on the same slot — can reload
	// it) and materialize nothing for the binding. The returns copy nothing.
	// Falls through when the shape changed under us.
	if (node.nrvo_sret && node.value) {
		const rbo = status.return_buffer_stack_offset;
		if (rbo !== undefined) {
			emit_asm(status, `ldr x9, [x29, #${rbo}]\n`);
			const slot = allocate_stack_space(status, 8);
			emit_asm(status, `str x9, [x29, #${slot}]\n`);
			emit_asm(status, `ldr x8, [x29, #${slot}]\n`);
			const old_preset = status.call_x8_preset;
			const old_slot = status.call_x8_slot_offset;
			status.call_x8_preset = true;
			status.call_x8_slot_offset = slot;
			build_node(node.value, status);
			status.call_x8_preset = old_preset;
			status.call_x8_slot_offset = old_slot;
			// Field uses (check/utils/nrvo_fields.ts) address the binding
			// through this slot: it holds the sret pointer, the by-address
			// struct-param convention emit_var_address already reads.
			if (node.name) {
				if (!status.stack_offsets) status.stack_offsets = new Map();
				status.stack_offsets.set(node.name, slot);
				status.function_struct_param_slots?.add(node.name);
			}
			return;
		}
	}
	// Record the declared type for the whole-function registry (see
	// BuildStatus.function_local_types): loop promotion resolves candidates
	// invisible to the scoped_declarations frames (outer locals under an
	// `async { }` block's hard swap) through it, so a `string` never
	// promotes as an 8-byte scalar (its 16-byte pair loses the len half).
	if (node.name && node.type?.name) {
		if (!status.function_local_types) status.function_local_types = new Map();
		status.function_local_types.set(node.name, node.type);
	}
	// Evaluate override values into temporaries before the base lands in the
	// destination (see hoist_field_overrides).
	// A destructured STRING binding off a tuple temp owns the transferred
	// field's buffer and frees it at scope exit. Two temp shapes:
	//   - a tuple-returning CALL (`var [a, n] = make()`): the callee's
	//     return-boundary normalization makes every string field heap-owned,
	//     so the binding takes ownership uniformly (no per-element info
	//     crosses the call);
	//   - a tuple LITERAL (`var [a] = [mv s, 42]`): only an element that
	//     was actually transferred AND is heap (`mv`/last-use inference on
	//     a heap local) hands the field a buffer the binding owns — a rodata
	//     source (`var s = "lit"`) binds as a static alias and must not be
	//     freed.
	// Without the ownership mark the raw pair read strands the buffer.
	// A TUPLE variable (`var pair = make()` / `var pair = [mv s, 42]`)
	// owns the heap string fields of the returned/built tuple: record each
	// field's offset so scope exit frees `pair._N`. The destructuring temp
	// (`_tuple_dst_N`) is excluded — its bindings take the fields over and
	// free them instead. A tuple-returning CALL is normalized at its return
	// (every string field heap-owned); a tuple LITERAL records only the
	// fields whose elements already own heap (a transferred heap local, a
	// fresh non-borrow expression) — the rest alias rodata/borrows.
	// `const` owns exactly like `var` here (the binding is immutable, not
	// borrowed): skipping it stranded the returned fields' buffers.
	// A tuple local that owns every string field (one assigned later, or a
	// branch's join target): copy what the initializer doesn't hand over
	// once it's stored (a branch's arms copy for themselves).
	const owned_tuple_fields = tuple_local_owned_fields(node, status);
	if (owned_tuple_fields) {
		const copies = tuple_store_copies(
			node.value!,
			owned_tuple_fields,
			status.heap_strings,
			(name) => recorded_tuple_fields(status, name),
		);
		if (copies.length) {
			if (!status.tuple_pending_field_strdups) status.tuple_pending_field_strdups = new Map();
			status.tuple_pending_field_strdups.set(node.name, {
				struct: node.type.name,
				skip: new Set(owned_tuple_fields.filter((f) => !copies.includes(f))),
			});
		}
		release_tuple_donor(node.value!, status);
		record_owned_tuple(status, node.name, node.type.name, owned_tuple_fields);
	} else if (
		(node.declaration === "var" || node.declaration === "const") &&
		node.type.name?.startsWith("_Tuple_") &&
		!node.name.startsWith("_tuple_dst_") &&
		(node.value?.node_type === "func_call" ||
			(node.value?.node_type === "access" && is_producer_call(node.value)) ||
			(node.value?.node_type === "op" && (node.value as OperationNode).op === "!!"))
	) {
		const tuple_call = node.value as FunctionCallNode;
		const tuple_struct = status.structs.find(
			(st) => st.name === node.type.name && !st.is_simple_type,
		);
		// A `!!` join (`t.result() !! [0, ""]`) owns its tuple like a call
		// result: each arm copies the string fields it doesn't hand over
		// (build_operation_node.ts, tuple_join_copies.ts).
		// A method's tuple result is owned like a free call's (a hoisted
		// `_param_N = t.take()` included).
		const init_is_tuple_call =
			node.value?.node_type === "op" ||
			node.value?.node_type === "access" ||
			(!String(tuple_call.name ?? "").startsWith("_Tuple_") &&
				!!tuple_call.type?.name?.startsWith("_Tuple_"));
		const init_is_tuple_literal =
			!init_is_tuple_call && String(tuple_call.name ?? "").startsWith("_Tuple_");
		if (tuple_struct && (init_is_tuple_call || init_is_tuple_literal)) {
			const offsets: number[] = [];
			// Nested tuples own their strings path by path (`pair._0._1`).
			const all_paths = tuple_string_paths(tuple_struct.name, status);
			const copy_fields = new Set<string>();
			if (init_is_tuple_call) {
				// A tuple-returning CALL is normalized to uniformly-heap fields
				// at its return (see build_return_node) — every field owns.
				for (const path of all_paths) {
					offsets.push(get_field_offset(tuple_struct.name, path, status));
				}
			} else {
				// A tuple LITERAL transfers each arg raw. A field whose element
				// is NOT already heap-owned but is a real expression (a
				// borrow-classified call result, a container borrow accessor)
				// is copied in place AFTER construction (see
				// tuple_pending_field_strdups) — the field then owns a heap
				// copy and the record below frees it. Literal seeds /
				// non-transferred literals stay rodata (no copy, no record).
				// A nested literal is walked to its own elements; a nested
				// tuple that is a call's result owns its strings.
				for (const path of all_paths) {
					let element: BaseNode | undefined = tuple_call;
					let rest = path.split(".");
					while (
						rest.length &&
						element?.node_type === "func_call" &&
						String((element as FunctionCallNode).name ?? "").startsWith("_Tuple_")
					) {
						element = (element as FunctionCallNode).params[parseInt(rest[0].replace(/^_/, ""), 10)];
						rest = rest.slice(1);
					}
					if (!element) continue;
					const owned = rest.length
						? element.node_type === "func_call"
						: tuple_return_owned_element(element, status);
					const needs_copy = !rest.length && !owned && element.node_type !== "value";
					if (owned || needs_copy) {
						offsets.push(get_field_offset(tuple_struct.name, path, status));
					}
					if (needs_copy) copy_fields.add(path);
				}
				if (copy_fields.size) {
					const skip = new Set(all_paths.filter((n) => !copy_fields.has(n)));
					if (!status.tuple_pending_field_strdups) status.tuple_pending_field_strdups = new Map();
					status.tuple_pending_field_strdups.set(node.name, {
						struct: tuple_struct.name,
						skip,
					});
				}
			}
			if (offsets.length) {
				if (!status.heap_string_tuple_fields) status.heap_string_tuple_fields = new Map();
				status.heap_string_tuple_fields.set(node.name, offsets);
			}
		}
	}

	if (
		(node.declaration === "var" || node.declaration === "const") &&
		node.type.name === "string" &&
		!node.type.is_array
	) {
		const binding_value = (node as unknown as { value?: AccessNode }).value;
		if (
			binding_value?.node_type === "access" &&
			binding_value.access.node_type === "access_field" &&
			binding_value.target.node_type === "value" &&
			String((binding_value.target as ValueNode).value ?? "").startsWith("_tuple_dst_")
		) {
			const temp_name = String((binding_value.target as ValueNode).value);
			const temp_decl = status.scoped_declarations.findLast((d) => d.name === temp_name);
			const temp_init = temp_decl?.value as FunctionCallNode | undefined;
			const m = /^_(\d+)$/.exec(String((binding_value.access as AccessFieldNode).name ?? ""));
			// A `!!` join (`t.result() !! [0, ""]`) owns its tuple like a
			// call result: each arm copies the string fields it doesn't hand
			// over (tuple_join_copies.ts).
			const temp_is_join =
				(temp_init?.node_type === "op" || temp_init?.node_type === "match") &&
				!!temp_decl?.type?.name?.startsWith("_Tuple_");
			const temp_is_tuple_call =
				temp_is_join ||
				(temp_init?.node_type === "func_call" &&
					!String((temp_init as FunctionCallNode).name ?? "").startsWith("_Tuple_") &&
					!!(temp_init as FunctionCallNode).type?.name?.startsWith("_Tuple_"));
			if (temp_is_tuple_call) {
				mark_heap_string(status, node.name);
				binding_value.is_moved = true;
			} else if (temp_init?.type?.name?.startsWith("_Tuple_") && m) {
				// A joined temp (`!!` / match yielding a tuple) has no
				// literal elements to read.
				const param = temp_init.params?.[parseInt(m[1], 10)] as ValueNode | undefined;
				const src_name = param?.node_type === "value" ? String(param.value) : "";
				if (
					param?.node_type === "value" &&
					param.is_moved &&
					!!src_name &&
					!!status.heap_strings?.has(src_name)
				) {
					mark_heap_string(status, node.name);
				} else if (
					param &&
					param.node_type !== "value" &&
					tuple_return_owned_element(param, status)
				) {
					// A fresh heap element (`[1, make_str()]`): the destructure
					// temp never frees its fields (its bindings take them over),
					// so the binding owns this buffer — without the mark it
					// leaked.
					mark_heap_string(status, node.name);
				}
			}
		}
	}

	// A destructured TUPLE binding (`const [p, w] = f()`, `p` a nested
	// tuple) owns its strings when its element handed them over: every path
	// off a call's or a join's result, or off a literal's call element. The
	// temp never frees its fields.
	if (
		(node.declaration === "var" || node.declaration === "const") &&
		node.type.name?.startsWith("_Tuple_") &&
		!node.type.is_array &&
		node.value?.node_type === "access" &&
		(node.value as AccessNode).access.node_type === "access_field" &&
		(node.value as AccessNode).target.node_type === "value" &&
		String(((node.value as AccessNode).target as ValueNode).value ?? "").startsWith("_tuple_dst_")
	) {
		const access = node.value as AccessNode;
		const temp_name = String((access.target as ValueNode).value);
		const temp_init = status.scoped_declarations.findLast((d) => d.name === temp_name)?.value;
		const m = /^_(\d+)$/.exec(String((access.access as AccessFieldNode).name ?? ""));
		const literal =
			temp_init?.node_type === "func_call" &&
			String((temp_init as FunctionCallNode).name ?? "").startsWith("_Tuple_");
		const element =
			literal && m ? (temp_init as FunctionCallNode).params[parseInt(m[1], 10)] : undefined;
		const owns_all = literal
			? !!element && is_producer_call(element)
			: temp_init?.node_type === "op" ||
				temp_init?.node_type === "match" ||
				(!!temp_init && is_producer_call(temp_init));
		if (owns_all) {
			record_owned_tuple(
				status,
				node.name,
				node.type.name,
				tuple_string_paths(node.type.name, status),
			);
		}
	}

	hoist_field_overrides(node.value, build_node, status, "", node.name);
	// Reset-first (the `last_result_is_heap` consumer contract): the flag must
	// reflect exactly THIS declaration's initializer — whatever the previous
	// statement emitted must not mark this binding heap-owned.
	status.last_result_is_heap = false;

	// Substitute a top-level non-primitive `const` reference (e.g.
	// `var LayoutParams p = DEFAULT_PARAMS`) with the const's initializer.
	// The const is inlined at every use site (see build_block_node +
	// build_value_node); without this, the struct-copy fast path below would
	// emit `adr x1, DEFAULT_PARAMS` against a global that no longer exists.
	if (node.value?.node_type === "value") {
		const inlined = status.top_level_consts?.get((node.value as ValueNode).value);
		if (inlined?.value) {
			// A string `+` chain of literals/other consts folds to one literal
			// (see fold_string_const) — otherwise every use rebuilds the chain.
			node.value = fold_string_const(inlined, status.top_level_consts!) ?? inlined.value;
		}
	}

	function check_heap() {
		if (status.last_result_is_heap) {
			if (node.type.name === "string" && !node.type.is_array) {
				mark_heap_string(status, node.name);
			} else if (node.type.name === "string" && node.type.is_array) {
				const len = node.type.length ? parseInt((node.type.length as ValueNode).value || "0") : 0;
				if (len > 0) {
					if (!status.heap_string_arrays) status.heap_string_arrays = new Map();
					status.heap_string_arrays.set(node.name, len);
					if (status.heap_cleanup_stack?.length) {
						status.heap_cleanup_stack[status.heap_cleanup_stack.length - 1].heap_strings.add(
							node.name,
						);
					}
				}
			} else {
				// An ARRAY-typed decl (`var Box[] result = make_arr()`) has
				// `node.type.name` = the ELEMENT name — for a class element
				// that would misfire the class-instance anchor below and
				// anchor the ARRAY BUFFER pointer as if it were a Box. The
				// buffer's owner is the array cleanup machinery
				// (heap_class_arrays / heap_array_vars on the decl), so
				// arrays never take the class anchor path.
				const struct_type =
					!node.type.is_array &&
					status.structs.find((s) => s.name === node.type.name && s.is_class);
				if (struct_type) {
					if (process.env.NOMEN_DEBUG_ANCHOR)
						console.error(
							"ANCHOR check_heap:",
							node.name,
							"value:",
							node.value?.node_type,
							(node.value as any)?.name ?? "",
						);
					emit_var_load(status, "x0", node.name, 8);
					anchor_heap_pointer(status, node.name);
					consolidate_temp_anchors(status, node.value, node.type.name);
				}
			}
		}
	}

	// Function type declaration
	if (node.func_params) {
		if (status.function_return_label) {
			const offset = allocate_stack_space(status, 8);
			status.stack_offsets!.set(node.name, offset);
		} else if (!(node.value && node.value.node_type === "func")) {
			// At file scope the value lives in a data slot — but a lambda
			// initializer emits a FUNCTION of the same name (its label is the
			// storage; uses `adr` it directly). Emitting the slot too would
			// define the label twice.
			emit_data(status, `${node.name}: .space 8`);
		}
		if (node.value && node.value.node_type === "func") {
			// A lambda initializer: build_node leaves the closure descriptor
			// in x0 (the definition itself is buffered after this function).
			// Store it so calls through the local resolve through it — without
			// the store the slot held garbage. File scope has no x0 context;
			// the definition alone is the emission there.
			emit_init_value(node.value, nir_init, status);
			if (status.function_return_label) {
				ensure_newline(status);
				emit_var_store(status, "x0", node.name, 8);
			}
			// A CAPTURING declaration-lambda owns a heap env + descriptor:
			// register it so scope exit frees them (see emit_destroy_for_decl's
			// func arm). A capture-free lambda points at a static descriptor
			// and owns nothing.
			if ((node.value as FunctionNode).captures?.length) {
				register_closure_local(node, status);
			}
		} else if (node.value) {
			emit_init_value(node.value, nir_init, status);
			ensure_newline(status);
			emit_var_store(status, "x0", node.name, 8);
			// A func local initialized from a capturing lambda, from another
			// mv closure, or from a CALL/access expression (`var func
			// (out int) f = make()` — a closure factory, direct or
			// method/trait-dispatched) holds a heap descriptor it frees at
			// scope exit; a mv-transfer marks the source moved (CLOSURE.md
			// Phase 2c). An expression result is conservatively owned: the
			// free-if-owned arm passes static descriptors through untouched.
			const val_is_capturing =
				node.value.node_type === "func" && !!(node.value as FunctionNode).captures?.length;
			const val_is_moved = node.value.node_type === "value" && !!(node.value as ValueNode).is_moved;
			const val_is_owned_expr = node.value.node_type !== "value";
			if (val_is_moved) {
				if (!status.moved) status.moved = new Set();
				status.moved.add((node.value as ValueNode).value);
				mark_local_moved_flag(status, (node.value as ValueNode).value);
			}
			// A local that starts on a static descriptor and is later given
			// a closure it owns (`g = make_adder(2)`) frees that one too.
			if (
				val_is_capturing ||
				val_is_moved ||
				val_is_owned_expr ||
				owns_its_closures(node) ||
				closure_needs_flag(node)
			) {
				register_closure_local(node, status);
			}
		}
		return;
	}

	if (node.type?.name) {
		if (!status.variable_types) status.variable_types = new Map();
		status.variable_types.set(node.name, node.type);
	}

	// `view T` local: a non-mv (ptr, len) value occupying two stack slots.
	// It is produced by a slice() call in the x0/x1 register pair and is never
	// auto-freed (it owns no heap). Handle it up front, before the
	// struct/primitive routing below.
	if (node.type.is_view) {
		const base = allocate_stack_space(status, 16, 16);
		status.stack_offsets!.set(node.name, base);
		if (node.value) {
			emit_init_value(node.value, nir_init, status);
			ensure_newline(status);
			// slice returns (ptr, len) in x0/x1 — spill both into the local.
			emit_asm(status, `str x0, [x29, #${base}]\n`);
			emit_asm(status, `str x1, [x29, #${base + 8}]\n`);
		}
		return;
	}

	// A `ref T` local (a mutable ALIAS): one 8-byte pointer slot holding the
	// pointee's address — no storage of its own, never auto-freed. The
	// sanctioned VALUE-STRUCT alias is the ELEMENT BORROW (docs/HANDLERS.md
	// Stage 4 — `ref T x = list.at(i)`, rewritten to `slot_ptr(i)` by the
	// checker): the call RETURNS the slot pointer, so it is emitted bare and
	// stored as the alias value — a struct-typed init would deref-copy *x0,
	// and the borrow must name the slot, not a snapshot of it. Uses go
	// through function_ref_params (deref-on-value, bare-on-receiver). The
	// value-struct alias rides `is_ref_binding` (the checker normalizes the
	// declaration keyword). SCALAR element borrows (`ref int v =
	// map.get_or_panic(k)` — the `get_ptr` rewrite) take the same path: the
	// pointee is the slot, so the local is the 8-byte pointer, not the
	// pointer's load.
	const init_is_slot_load =
		!!node.value &&
		node.value.node_type === "access" &&
		((node.value as AccessNode).access as AccessFunctionCallNode).is_element_slot_load === true;
	const value_struct_ref_alias =
		node.is_ref_binding === true &&
		!node.type.is_ref &&
		(init_is_slot_load ||
			!!status.structs.find(
				(s) => s.name === node.type.name && !s.is_class && !s.is_simple_type && !s.is_generic,
			));
	if (node.type.is_ref || value_struct_ref_alias) {
		const offset = allocate_stack_space(status, 8);
		status.stack_offsets!.set(node.name, offset);
		if (node.value) {
			if (node.value.node_type === "value") {
				emit_var_address(status, "x0", (node.value as ValueNode).value);
			} else if (init_is_slot_load) {
				build_node(node.value, status);
				ensure_newline(status);
			} else {
				emit_init_value(node.value, nir_init, status);
				ensure_newline(status);
			}
			emit_var_store(status, "x0", node.name, 8);
		}
		if (!status.function_ref_params) status.function_ref_params = new Set();
		status.function_ref_params.add(node.name);
		// An ELEMENT BORROW local (`ref T x = list.at(i)` — the slot-load
		// rewrite): the pointee is a container-OWNED slot, so a `string`
		// store through the alias must reclaim the displaced pair before
		// overwriting (build_assignment_node's owned-slot arm). Reset
		// per-body alongside function_ref_params.
		if (init_is_slot_load) {
			if (!status.ref_slot_vars) status.ref_slot_vars = new Set();
			status.ref_slot_vars.add(node.name);
		}
		return;
	}

	if (node.type.is_pointer) {
		// A `ptr T` local is a single 8-byte word (the address). No auto-free
		// anchor: unsafe code owns the pointee explicitly.
		const offset = allocate_stack_space(status, 8);
		status.stack_offsets!.set(node.name, offset);
		if (node.value) {
			emit_init_value(node.value, nir_init, status);
			ensure_newline(status);
		} else {
			emit_asm(status, `mov x0, #0\n`);
		}
		emit_var_store(status, "x0", node.name, 8);
		return;
	}

	// A nullable SCALAR local (`int? x`): the value occupies a full word and
	// a companion `<name>_has` flag word tracks nullness (0 = null). Handle
	// its slot allocation and initialization here, before the generic scalar
	// routing. Inside a function the sret call-initializer shape (`var int? x
	// = f()`) presets x8 to the local's storage so the callee writes BOTH the
	// value and the flag. FILE SCOPE: `.space` zero-fills, so the slot is
	// null; a non-null initializer is not applied (mirrors the C backend's
	// top-level posture — record_call_init-style static flag init would need
	// data-section support).
	if (is_nullable_scalar_type(node.type, status)) {
		if (status.function_return_label) {
			const offset = allocate_stack_space(status, 16, 16);
			status.stack_offsets!.set(node.name, offset);
			status.stack_offsets!.set(has_flag_name(node.name), offset + 8);
			const is_null_init =
				!node.value ||
				(node.value.node_type === "value" && (node.value as ValueNode).value === "null");
			if (is_null_init) {
				emit_asm(status, `str xzr, [x29, #${offset + 8}]\n`);
				return;
			}
			const init_value = node.value!;
			const init_type = call_result_type(init_value) ?? type_from_value_node(init_value);
			// A nullable CHAIN initializer (`var int? s = p?.score`): the chain
			// lowerer writes the value and the companion flag straight into
			// the local's combined slot from its own hop tests.
			if (has_null_chain_a64(init_value)) {
				emit_null_chain_value_a64(init_value as NullAccessNode, status, {
					kind: "local",
					name: node.name,
				});
				return;
			}
			const value_is_nullable_call =
				init_value.node_type === "func_call" && is_nullable_scalar_type(init_type, status);
			// A nullable-scalar-returning METHOD call (`obj.find()`) leaves the
			// value + flag in the access node's temp (x0 = temp address): copy
			// both into the local's combined storage. A nullable-scalar FIELD
			// read (`var also = cell.ink`) instead leaves the VALUE in x0 — the
			// flag is re-loaded from the field's `_has` slot separately.
			const value_is_nullable_method =
				init_value.node_type === "access" &&
				(init_value as AccessNode).access.node_type === "access_func" &&
				is_nullable_scalar_type(init_type, status);
			const value_is_nullable_field =
				(init_value.node_type === "value"
					? (init_value as ValueNode).value !== "null"
					: init_value.node_type === "access" &&
						(init_value as AccessNode).access.node_type === "access_field") &&
				is_nullable_scalar_type(init_type, status);
			if (value_is_nullable_method) {
				emit_init_value(init_value, nir_init, status);
				ensure_newline(status);
				emit_asm(status, `ldr x9, [x0]\n`);
				emit_asm(status, `str x9, [x29, #${offset}]\n`);
				emit_asm(status, `ldr x9, [x0, #8]\n`);
				emit_asm(status, `str x9, [x29, #${offset + 8}]\n`);
			} else if (value_is_nullable_field) {
				emit_init_value(init_value, nir_init, status);
				ensure_newline(status);
				emit_var_store(status, "x0", node.name, 8);
				load_nullable_has(init_value, "x9", status);
				ensure_newline(status);
				emit_asm(status, `str x9, [x29, #${offset + 8}]\n`);
			} else if (value_is_nullable_call) {
				// Preset x8 to the local's combined storage; the callee writes
				// value + flag through it.
				const old_buffer = status.struct_return_buffer;
				const old_buffer_var = status.struct_return_buffer_var;
				const old_preset = status.call_x8_preset;
				emit_asm(status, `add x8, x29, #${offset}\n`);
				status.struct_return_buffer_var = node.name;
				status.struct_return_buffer = "x8";
				status.call_x8_preset = true;
				emit_init_value(init_value, nir_init, status);
				status.struct_return_buffer = old_buffer;
				status.struct_return_buffer_var = old_buffer_var;
				status.call_x8_preset = old_preset;
			} else {
				emit_init_value(init_value, nir_init, status);
				ensure_newline(status);
				emit_var_store(status, "x0", node.name, 8);
				emit_asm(status, `mov x9, #1\n`);
				emit_asm(status, `str x9, [x29, #${offset + 8}]\n`);
			}
			return;
		}
		// FILE SCOPE: the global's data label holds the value word, and a
		// sibling `<name>_has:` data label right after it holds the flag word
		// — the same (value @0, flag @+8) layout the in-function combined
		// slot uses, with the flag independently addressable by label
		// (emit_var_load/store fall back to the global `adr` path for names
		// absent from stack_offsets). `.space` zero-fills, so `= 0` / no
		// initializer is already null; a non-null literal initializer (the
		// root pre-pass keeps only literal-initialized declarations at file
		// scope) lands in the data section with the flag statically 1.
		const global_is_null =
			!node.value ||
			(node.value.node_type === "value" && (node.value as ValueNode).value === "null");
		// (Stores to the read-only stream fault: see emit_root_scalar.)
		const writable = node.declaration !== "const";
		if (writable) emit_data(status, ".data\n.p2align 3\n");
		if (global_is_null) {
			emit_data(status, `${node.name}: .space 8\n`);
		} else {
			emit_data(
				status,
				`${node.name}: ${aarch64_type(node.type.name)} ${get_raw_value(node.value as ValueNode, status)}\n`,
			);
			// Pad the value to the 8-byte flag-word boundary.
			if (aarch64_size(node.type.name) < 8) emit_data(status, `.p2align 3\n`);
		}
		emit_data(status, `${has_flag_name(node.name)}: .quad ${global_is_null ? 0 : 1}\n`);
		if (writable) emit_data(status, ".text\n");
		return;
	}

	const directive = aarch64_type(node.type.name);
	// A nested array's slots hold inner heap-array pointers (`Array_<T>*`):
	// element size and stores are 8 bytes.
	const size = node.type.elem ? 8 : aarch64_size(node.type.name);

	// Resolve a generic-typed declaration (e.g. `var Box<Point> b`) to its
	// monomorphized struct name (Box_Point) so the struct lookup, size
	// computation, and field layout all key against the concrete struct.
	// Mirrors the C backend's mono_name resolution. The Nomen type is left
	// unchanged (the AST is shared across backends).
	const resolved_struct_name = mono_type_name(node.type);

	// Check if type is a struct
	const struct_type = status.structs.find(
		(s) => s.name === resolved_struct_name && !s.is_simple_type,
	);

	// STRUCT_PLAN_3 B4 — a trait handle MOVED from another trait local
	// transfers the pointer: the donor's anchor slot stays the instance's
	// single owner (the same shape a moved class local takes) and this
	// binding is a non-mv alias for dispatch purposes.
	if (
		!struct_type &&
		!!status.traits.find((t) => t.name === node.type.name) &&
		node.value?.node_type === "value" &&
		!!status.traits.find((t) => t.name === (node.value as ValueNode).type?.name)
	) {
		set_trait_class_local(status, node.name, node.type.name);
		declare_trait_handle_storage(status, node);
		emit_init_value(node.value, nir_init, status);
		ensure_newline(status);
		emit_var_store(status, "x0", node.name, 8);
		return;
	}
	// STRUCT_PLAN_3 B4 — a trait-typed local initialized from a branching
	// expression (`var Speaker s = match … { case .a -> Dog() }`): the
	// arms are uniformly fresh temporaries of ONE concrete conformer (the
	// checker's gate), so join them into a frame temp (struct-valued arms
	// leave the value's ADDRESS in x0 and build_let_node struct-copies it
	// — the return_assign_struct_size protocol) and box the winner at the
	// join point (same malloc + strdup contract as the direct initializer
	// above). Uniformly trait-typed arms join the handle word instead.
	if (
		!struct_type &&
		!!status.traits.find((t) => t.name === node.type.name) &&
		node.value &&
		is_branch_expression(node.value)
	) {
		const uniform = uniform_branch_conformer(
			node.value,
			node.type.name,
			status,
			type_from_value_node,
		);
		const uniform_struct = uniform?.struct;
		if (uniform_struct || uniform?.is_trait_handle) {
			set_trait_class_local(status, node.name, node.type.name);
			declare_trait_handle_storage(status, node);
			if (uniform!.is_trait_handle) {
				const old_return_assign = status.return_assign;
				const old_return_assign_size = status.return_assign_size;
				status.return_assign = node.name;
				status.return_assign_size = 8;
				emit_init_value(node.value, nir_init, status);
				status.return_assign_size = old_return_assign_size;
				status.return_assign = old_return_assign;
				anchor_heap_pointer(status, node.name, undefined, node.type.is_nullable);
				mark_anchor_destroy(status, node.name, node.type.name);
				return;
			}
			const strdup_string_fields =
				!owns_strings_uniformly(uniform_struct!) &&
				!uniform_struct!.functions.some((f) => f.name === "#destroy") &&
				struct_needs_auto_destroy(uniform_struct!, status);
			const box_size = get_struct_size(uniform_struct!.name, status);
			const join_temp = `_trait_decl_join_${decl_join_counter++}`;
			const join_size = get_struct_size(uniform_struct!.name, status);
			const join_slot = allocate_stack_space(status, join_size, 8);
			status.stack_offsets!.set(join_temp, join_slot);
			const old_return_assign = status.return_assign;
			const old_return_assign_size = status.return_assign_size;
			const old_return_assign_struct_size = status.return_assign_struct_size;
			status.return_assign = join_temp;
			status.return_assign_size = join_size;
			status.return_assign_struct_size = join_size;
			emit_init_value(node.value, nir_init, status);
			status.return_assign_struct_size = old_return_assign_struct_size;
			status.return_assign_size = old_return_assign_size;
			status.return_assign = old_return_assign;
			// Box the joined winner: malloc, byte copy, strdup unowned
			// string fields (the box's destroy frees every field it holds).
			emit_asm(status, `mov x0, #${box_size}\n`);
			emit_malloc(status);
			emit_var_store(status, "x0", node.name, 8);
			anchor_heap_pointer(status, node.name, undefined, node.type.is_nullable);
			mark_anchor_destroy(status, node.name, node.type.name);
			emit_asm(status, `mov x1, x0\n`);
			emit_asm(status, `add x2, x29, #${join_slot}\n`);
			const words = Math.ceil(box_size / 8);
			for (let w = 0; w < words; w++) {
				emit_asm(status, `ldr x3, [x2, #${w * 8}]\n`);
				emit_asm(status, `str x3, [x1, #${w * 8}]\n`);
			}
			emit_var_load(status, "x0", node.name, 8);
			if (strdup_string_fields) {
				emit_string_field_strdups_at(status, uniform_struct!.name, "x0");
			}
			return;
		}
	}
	// A trait-typed local stores the concrete struct value (the initializer's
	// actual type) so its vtable (offset 0) and field layout are correct for
	// trait-typed dispatch and the generated field accessors. Allocate the
	// concrete struct's size and run its constructor into that storage. The
	// Nomen type stays the trait (set above) so method/field accesses dispatch
	// through the vtable rather than lowering to a direct call.

	if (
		!struct_type &&
		!!status.traits.find((t) => t.name === node.type.name) &&
		node.value &&
		(node.value.node_type === "func_call" || node.value.node_type === "value")
	) {
		const val_type = type_from_value_node(node.value);
		// A generic conformer (`Thread<int>`) is its specialized struct.
		const val_name = val_type?.name ? mono_type_name(val_type) : undefined;
		const concrete = status.structs.find(
			(s) => s.name === val_name && !s.is_simple_type && !s.is_generic,
		);
		if (concrete) {
			// A trait-typed local whose concrete storage is a `class` holds a
			// pointer to the heap instance (not the inline struct), so it can
			// be reassigned to a different conforming class. Malloc the
			// instance, store the pointer, and run the constructor into it.
			// Track in trait_class_frames so method dispatch dereferences the
			// stored pointer to reach the vtable. The instance is anchored
			// with destroy_type = trait name, so every cleanup path
			// (scope-exit / return / break) reclaims it via the trait's
			// `<Trait>_destroy` shim + free — the concrete type at runtime may
			// differ from the initializer's after reassignment, so destroy
			// must dispatch polymorphically.
			if (concrete.is_class) {
				// Scope-keyed trait record: class-backed pointer storage (see
				// set_trait_class_local / trait_class_frames).
				set_trait_class_local(status, node.name, node.type.name);
				const struct_size = get_struct_size(concrete.name, status);
				declare_trait_handle_storage(status, node);
				const func_call = node.value as FunctionCallNode;
				if (func_call.name === concrete.name && !builds_as_call(func_call)) {
					emit_asm(status, `mov x0, #${struct_size}\n`);
					emit_malloc(status);
					emit_var_store(status, "x0", node.name, 8);
					anchor_heap_pointer(status, node.name, undefined, node.type.is_nullable);
					mark_anchor_destroy(status, node.name, node.type.name);
					const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
					const outgoing = build_constructor_params(func_call, param_regs, status);
					emit_var_load(status, "x0", node.name, 8);
					emit_asm(status, `bl ${func_call.mangled_name ?? `${func_call.name}_init`}\n`);
					if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
					if (func_call.move_param_indices?.length) {
						for (const idx of func_call.move_param_indices) {
							mark_moved_arg(func_call, idx, status);
							// STRUCT_PLAN_3 B2: a `Box<T>(mv x)` construction
							// SHALLOW-copies x — ownership of the pointee's
							// state moves with the bytes. The donor's string
							// records must drop here: the scope-exit
							// release-before-moved-check would free what the
							// box now owns.
							if (is_box_type(func_call.name, status.structs)) {
								const donor = func_call.params[idx];
								if (donor.node_type === "value") {
									clear_heap_string_fields(status, (donor as ValueNode).value);
								}
							}
						}
					}
					build_swap_params(func_call, status);
				} else {
					emit_init_value(node.value, nir_init, status);
					ensure_newline(status);
					emit_var_store(status, "x0", node.name, 8);
					anchor_heap_pointer(status, node.name, undefined, node.type.is_nullable);
					mark_anchor_destroy(status, node.name, node.type.name);
				}
				return;
			}
			// STRUCT_PLAN_3 B4 — a value-struct conformer boxes (T1: the
			// annotation is the marker; the inline tier-1 representation is
			// retired). The handle is pointer storage — a heap instance whose
			// first word is the conformer's vtable, exactly the class-backed
			// shape — so dispatch, trait-field access, and `<Trait>_destroy`
			// teardown work verbatim, and the slot can be reassigned across
			// conformers. Boxing takes ownership (T2): a fresh temporary's
			// constructor runs INTO the box; a bare value-struct local is
			// MOVED (its unrecorded string fields strdup in place; its
			// teardown is suppressed — the box owns the transferred state).
			set_trait_class_local(status, node.name, node.type.name);
			declare_trait_handle_storage(status, node);
			const struct_size = get_struct_size(concrete.name, status);
			// The box's destroy dispatches through the vtable's destroy slot —
			// populated when the struct has a user `#destroy` or owns fields
			// the auto destroy reclaims. Only then does strdup'ing the fields
			// pay off; otherwise the box keeps the raw (rodata/borrow) bytes
			// and a strdup would leak (the shim's NULL slot frees nothing).
			const strdup_string_fields =
				!concrete.functions.some((f) => f.name === "#destroy") &&
				struct_needs_auto_destroy(concrete, status) &&
				// B1 cutover: an OWNING struct's string fields are uniformly
				// heap at the temp — the bytes transfer to the box as-is; a
				// strdup here would orphan the temp's copy.
				!owns_strings_uniformly(concrete);
			if (node.value.node_type === "func_call") {
				const func_call = node.value as FunctionCallNode;
				if (func_call.name === concrete.name && !builds_as_call(func_call)) {
					// Fresh temporary: malloc the box, run the constructor into
					// it, then strdup the box's direct string fields (the
					// box's destroy frees every string field it holds).
					emit_asm(status, `mov x0, #${struct_size}\n`);
					emit_malloc(status);
					emit_var_store(status, "x0", node.name, 8);
					anchor_heap_pointer(status, node.name, undefined, node.type.is_nullable);
					mark_anchor_destroy(status, node.name, node.type.name);
					const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
					const outgoing = build_constructor_params(func_call, param_regs, status);
					emit_var_load(status, "x0", node.name, 8);
					emit_asm(status, `bl ${func_call.mangled_name ?? `${func_call.name}_init`}\n`);
					if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
					if (func_call.move_param_indices?.length) {
						for (const idx of func_call.move_param_indices) {
							mark_moved_arg(func_call, idx, status);
							// STRUCT_PLAN_3 B2: a `Box<T>(mv x)` construction
							// SHALLOW-copies x — ownership of the pointee's
							// state moves with the bytes. The donor's string
							// records must drop here: the scope-exit
							// release-before-moved-check would free what the
							// box now owns.
							if (is_box_type(func_call.name, status.structs)) {
								const donor = func_call.params[idx];
								if (donor.node_type === "value") {
									clear_heap_string_fields(status, (donor as ValueNode).value);
								}
							}
						}
					}
					build_swap_params(func_call, status);
					emit_var_load(status, "x0", node.name, 8);
					if (strdup_string_fields) {
						emit_string_field_strdups_at(status, concrete.name, "x0");
					}
				} else {
					// Struct-returning call: sret into a stack scratch buffer,
					// mv the bytes into a malloc'd box, strdup its fields.
					const scratch = allocate_stack_space(status, struct_size, 8);
					const old_buffer = status.struct_return_buffer;
					const old_buffer_var = status.struct_return_buffer_var;
					const old_preset = status.call_x8_preset;
					// A spawn construction (`Coroutine(work(1))`) writes into
					// the context's named destination, not x8 — with none it
					// builds into its own temp and leaves the address in x0.
					// Point the box copy at that temp.
					const spawn = builds_as_call(func_call);
					const src_slot = spawn ? allocate_stack_space(status, 8, 8) : -1;
					if (spawn) {
						status.struct_return_buffer_var = undefined;
						status.struct_return_buffer = undefined;
						status.call_x8_preset = false;
					} else {
						emit_asm(status, `add x8, x29, #${scratch}\n`);
						status.struct_return_buffer_var = node.name;
						status.struct_return_buffer = "x8";
						status.call_x8_preset = true;
					}
					emit_init_value(node.value, nir_init, status);
					if (spawn) emit_asm(status, `str x0, [x29, #${src_slot}]\n`);
					status.struct_return_buffer = old_buffer;
					status.struct_return_buffer_var = old_buffer_var;
					status.call_x8_preset = old_preset;
					emit_asm(status, `mov x0, #${struct_size}\n`);
					emit_malloc(status);
					emit_var_store(status, "x0", node.name, 8);
					anchor_heap_pointer(status, node.name, undefined, node.type.is_nullable);
					mark_anchor_destroy(status, node.name, node.type.name);
					emit_asm(status, `mov x1, x0\n`);
					if (spawn) emit_asm(status, `ldr x2, [x29, #${src_slot}]\n`);
					else emit_asm(status, `add x2, x29, #${scratch}\n`);
					const words = Math.ceil(struct_size / 8);
					for (let w = 0; w < words; w++) {
						emit_asm(status, `ldr x3, [x2, #${w * 8}]\n`);
						emit_asm(status, `str x3, [x1, #${w * 8}]\n`);
					}
					emit_var_load(status, "x0", node.name, 8);
					if (strdup_string_fields) {
						emit_string_field_strdups_at(status, concrete.name, "x0");
					}
				}
			} else {
				// Boxing mv from a bare value-struct local: malloc the box,
				// copy the donor's bytes, strdup its UNRECORDED string fields
				// in place (the box's destroy frees every string field), and
				// suppress the donor's teardown + drop its records (the box
				// owns the transferred state now).
				const donor_name = (node.value as ValueNode).value;
				const recorded = new Set<string>();
				for (const key of status.heap_string_fields ?? []) {
					if (key.startsWith(`${donor_name}.`)) {
						recorded.add(key.slice(donor_name.length + 1));
					}
				}
				emit_asm(status, `mov x0, #${struct_size}\n`);
				emit_malloc(status);
				emit_var_store(status, "x0", node.name, 8);
				anchor_heap_pointer(status, node.name, undefined, node.type.is_nullable);
				mark_anchor_destroy(status, node.name, node.type.name);
				emit_asm(status, `mov x1, x0\n`);
				get_source_address(node.value, status, nir_init);
				ensure_newline(status);
				emit_asm(status, `mov x2, x0\n`);
				emit_var_load(status, "x1", node.name, 8);
				const words = Math.ceil(struct_size / 8);
				for (let w = 0; w < words; w++) {
					emit_asm(status, `ldr x3, [x2, #${w * 8}]\n`);
					emit_asm(status, `str x3, [x1, #${w * 8}]\n`);
				}
				emit_var_load(status, "x0", node.name, 8);
				if (strdup_string_fields) {
					emit_string_field_strdups_at(status, concrete.name, "x0", 0, recorded);
				}
				mark_moved_if_struct(node.value, status);
				clear_heap_string_fields(status, donor_name);
			}
			return;
		}
	}
	// A trait-typed local initialized from a method-call return (e.g.
	// `var Speaker p = pets.at(i)` or `var Speaker p = pets.pop()`)
	// holds a vtable-bearing class pointer the callee already allocated
	// — the concrete struct isn't statically known (the method's
	// declared return type is the trait), so storage must be an 8-byte
	// pointer dispatched through the trait vtable. The
	// HandleBuffer<Trait> slot already stores a correct vtable-bearing
	// class pointer, so dispatch works once the local is tracked in
	// trait_class_frames (build_access_node dereferences [&local] to
	// reach the instance whose vtable lives at offset 0). Ownership
	// follows the callee's return convention: a `mv out T` method
	// (`owned_return`, e.g. `list.pop()`) transfers ownership (anchor
	// for destroy + free at scope exit via the trait's `<Trait>_destroy`
	// shim); a plain borrow (e.g. `.at(i)`) does not (the container
	// still owns the element), so the local is not anchored for destroy.
	if (
		!struct_type &&
		!!status.traits.find((t) => t.name === node.type.name) &&
		((node.value?.node_type === "access" &&
			(node.value as AccessNode).access.node_type === "access_func") ||
			// STRUCT_PLAN_3 B4: a free function returning the trait
			// (`var Rule r = pick()`) yields the same owned-or-borrowed
			// handle — owned unless the function is a registered
			// borrow-returner (bounded leak posture, as for classes).
			(node.value?.node_type === "func_call" &&
				!!status.traits.find((t) => t.name === type_from_value_node(node.value!)?.name)) ||
			// B5: a trait-typed FIELD read (`var Speaker p = h.pet`) is the
			// field's handle, borrowed — the owning struct still frees it.
			(node.value?.node_type === "access" &&
				(node.value as AccessNode).access.node_type === "access_field" &&
				!!status.traits.find((t) => t.name === type_from_value_node(node.value!)?.name)))
	) {
		const inner =
			node.value.node_type === "access"
				? ((node.value as AccessNode).access as AccessFunctionCallNode)
				: undefined;
		// Scope-keyed trait record: the callee's vtable-bearing class pointer
		// is pointer storage, so dispatch must dereference (see
		// set_trait_class_local).
		set_trait_class_local(status, node.name, node.type.name);
		declare_trait_handle_storage(status, node);
		emit_init_value(node.value, nir_init, status);
		ensure_newline(status);
		emit_var_store(status, "x0", node.name, 8);
		// `var Speaker old = mv h.pet swap Cat(4)` (B5): the binding takes
		// the field's handle (owned), and the replacement — boxed when it is
		// a value conformer — is stored back into the field.
		const swap_field = !!node.swap && inner?.node_type === "access_field" ? node.swap : undefined;
		if (swap_field) {
			const slot = allocate_stack_space(status, 8, 8);
			const conformer = boxable_value_struct_arg(status, swap_field);
			if (conformer) {
				emit_box_value_struct_arg(status, swap_field, conformer, slot);
			} else {
				emit_swap_value(swap_field, nir_swap, status);
				ensure_newline(status);
				emit_asm(status, `str x0, [x29, #${slot}]\n`);
			}
			mark_moved_if_struct(swap_field, status);
			emit_address_of(node.value, status);
			ensure_newline(status);
			emit_asm(status, `ldr x2, [x29, #${slot}]\n`);
			emit_asm(status, `str x2, [x0]\n`);
			// The anchor below records x0: the binding's handle, not the field.
			emit_var_load(status, "x0", node.name, 8);
		}
		const owned =
			swap_field !== undefined ||
			(inner !== undefined || node.value.node_type !== "func_call"
				? !!inner?.owned_return
				: !call_returns_borrow(node.value));
		if (owned) {
			anchor_heap_pointer(status, node.name, undefined, node.type.is_nullable);
			mark_anchor_destroy(status, node.name, node.type.name);
		}
		return;
	}

	// Don't track class variables that hold a borrowed reference (not an owned
	// instance) as owned — they must not be destroyed/freed at scope exit.
	// Borrows arise from a field access (`var Box b = h.c`), a plain
	// class-variable copy (`var Box q = p`, spelled `ref` in Phase A), or a
	// NON-mv method call (`const Diff d = diffs.at(di)` — the container
	// owns the element); borrowed decls would otherwise be destroyed alongside
	// their owner, double-freeing / corrupting shared state. A `mv`d bare
	// class source (`var Box b = mv a`) is classified the same way ON
	// PURPOSE: the source's anchor slot stays the instance's single owner, so
	// scope exit destroys/frees it exactly once through that slot. Treating
	// the new binding as an OWNER here made BOTH slots destroy the shared
	// instance (destructor side effects ran twice; `DD` instead of `D`) — the
	// anchor cannot follow the new binding, so ownership must stay with the
	// source's slot. `null` and an `owned_return` method (`mv out T`, e.g.
	// `list.pop()`) stay owned. Mirrors the C backend's val_is_class_alias,
	// which likewise ignores `is_moved` for bare class sources.
	const value_is_field_borrow =
		node.value?.node_type === "access" &&
		(node.value as AccessNode).access.node_type === "access_field";
	const value_is_var_borrow =
		node.value?.node_type === "value" && (node.value as ValueNode).value !== "null";
	const value_is_method_borrow =
		node.value?.node_type === "access" &&
		(node.value as AccessNode).access.node_type === "access_func" &&
		!((node.value as AccessNode).access as AccessFunctionCallNode).owned_return;
	// A plain FUNCTION call declared `ref out` hands back a borrowed
	// reference (the callee's owner frees it): such decls are not
	// destroy-tracked. The signature decides, as for strings.
	const value_is_borrowing_call =
		node.value?.node_type === "func_call" && !!call_returns_borrow(node.value);
	const is_borrowed_class_ref = !!(
		node.type?.name &&
		// (An `Array<Box<T>>` is named by its element: it is not a class ref.)
		!node.type.is_array &&
		struct_type &&
		struct_type.is_class &&
		(value_is_field_borrow ||
			value_is_var_borrow ||
			value_is_method_borrow ||
			value_is_borrowing_call)
	);

	if (!is_borrowed_class_ref) {
		status.scoped_declarations.push(node);
	}
	// Record the declaration frame for every class-typed variable so that a
	// later reassignment of an object-level alias can anchor its new instance
	// in the right frame (the alias itself has no anchor to derive this from).
	if (struct_type?.is_class) {
		const top = (status.heap_cleanup_stack?.length ?? 1) - 1;
		status.class_decl_frame?.set(node.name, top);
	}
	// Track class vars declared as aliases (not freed via scoped_declarations)
	// so reassignment knows to flag their anchor for #destroy at scope exit.
	if (is_borrowed_class_ref) {
		status.class_alias_vars?.add(node.name);
		// Allocate a runtime ownership flag for the alias. An alias only owns
		// its value after its first reassignment to a fresh instance, so a loop
		// that reassigns the alias must decide at runtime (via this flag)
		// whether to free the old instance — the build-time `owns_current`
		// check is evaluated once and can't track per-iteration ownership.
		// The flag is a fixed stack offset in the alias's frame, so it
		// persists across loop iterations; init to 0 (does not own yet).
		if (status.function_return_label) {
			const flag_offset = allocate_stack_space(status, 8, 8);
			emit_asm(status, `str xzr, [x29, #${flag_offset}]\n`);
			status.alias_owns_flag?.set(node.name, flag_offset);
		}
	}
	// A value-struct declaration initialized from a non-`mv` FIELD ACCESS
	// (`diff.changes`, `obj.span` — including the checker-hoisted `_param_N`
	// temp for a struct call argument) is a shallow borrow: the struct bytes
	// are copied but the embedded buffer's data belongs to the owner. It must
	// NOT be destroy-tracked — destroying it would free the owner's buffer
	// (double-free once the owner is destroyed). Mirrors the C backend's
	// is_destructured_field_access rule in build_auto_free. A `mv` field
	// access transfers ownership and stays tracked. The same holds for the
	// `List<Own>.at()` pure borrow (FOLLOWUP.md): a container borrow-accessor
	// binding whose element aliases destroy-worthy state — the slot keeps
	// sole ownership, so the binding is destroy-tracked by nothing.
	const pure_borrow_element_load =
		!is_borrowed_class_ref && is_pure_borrow_element_load(node, status);
	if (
		!is_borrowed_class_ref &&
		!is_field_struct_borrow(node) &&
		!pure_borrow_element_load &&
		// An ARRAY of structs is not a struct: its element type may resolve
		// to a struct name, but the declaration is a buffer (the array arms
		// own the cleanup) — tracking it here would free element-0's fields
		// through the array's slot bytes.
		!node.type.is_array &&
		struct_type &&
		struct_needs_destroy(struct_type, status)
	) {
		track_struct_decl(
			status,
			node.name,
			node.type.name,
			node.type.type_args,
			node.type.is_nullable,
		);
	}

	// Check if type is an enum with associated data (an `Array<E>` is named
	// by its element — it is the array, not an enum value)
	const enum_type = node.type.is_array
		? undefined
		: node.type.is_array
			? undefined
			: status.enums.find((e) => e.name === node.type.name && e.has_associated_data);

	if (enum_type) {
		const enum_size = get_enum_size(node.type.name, status);
		if (status.function_return_label) {
			const offset = allocate_stack_space(status, enum_size);
			status.stack_offsets!.set(node.name, offset);
			// A break/continue out of an enclosing loop reclaims the locals
			// registered here (emit_cleanup_to_loop_depth); an enum local owns
			// its active case's payloads, which the jump would otherwise leak.
			// The reclaim goes through emit_destroy_for_decl's enum arm (tag-
			// guarded, skipping element-read borrows and moved locals).
			if (!node.type.is_nullable) track_struct_decl(status, node.name, node.type.name);
		} else {
			emit_data(status, `${node.name}: .space ${enum_size}\n`);
		}
		// A branching initializer (`var e = match/switch/if …`) joins through
		// the return_assign slot: struct-valued arms leave the tag+payload
		// blob's ADDRESS in x0, and build_let_node struct-copies it into the
		// slot (the return_assign_struct_size protocol) — the post-join x0
		// the copy fallback reads is the match epilogue's clobbered scratch.
		if (
			node.value &&
			(node.value.node_type === "match" ||
				node.value.node_type === "switch" ||
				node.value.node_type === "if")
		) {
			const old_return_assign = status.return_assign;
			const old_return_assign_size = status.return_assign_size;
			const old_return_assign_struct_size = status.return_assign_struct_size;
			status.return_assign = node.name;
			status.return_assign_size = enum_size;
			status.return_assign_struct_size = enum_size;
			emit_init_value(node.value, nir_init, status);
			status.return_assign = old_return_assign;
			status.return_assign_size = old_return_assign_size;
			status.return_assign_struct_size = old_return_assign_struct_size;
			return;
		}
		if (node.value) {
			emit_init_value(node.value, nir_init, status);
			ensure_newline(status);
			// `Enum.case(args)` accesses, shorthand `.case` values, and calls
			// whose return type is the enum (functions return a pointer to a
			// tag+payload temp in their frame) all leave the struct ADDRESS in
			// x0 — copy the full enum bytes into the declaration's slot. A
			// bare var store would save only the dangling 8-byte pointer.
			if (
				node.value.node_type === "access" ||
				node.value.node_type === "func_call" ||
				// A stamped base↔case cast (`r as Res.ok`) leaves its result
				// blob's ADDRESS in x0 (the struct-rvalue convention — the
				// result lives in a frame scratch) — copy the enum bytes, a
				// bare var store would save the scratch pointer.
				(node.value.node_type === "cast" && !!(node.value as CastNode).enum_case_conversion) ||
				(node.value.node_type === "value" &&
					((node.value as ValueNode).is_enum_shorthand ||
						node.value.is_moved ||
						takes_temp(node.value)) &&
					(node.type.is_array
						? undefined
						: status.enums.find((e) => e.name === node.type.name && e.has_associated_data))) ||
				// A `??` over a nullable enum-with-data call, a `!!` over a
				// Result whose payload is one (`ch.receive() !! Shape.dot`), or
				// a `!` unwrapping one (`const r = outer!`, the nested Result a
				// task with an anonymous error set returns) yields the chosen
				// blob's ADDRESS in x0 (the struct-rvalue convention) — same
				// blob copy.
				(node.value.node_type === "op" &&
					((node.value as OperationNode).op === "??" ||
						(node.value as OperationNode).op === "!!" ||
						(node.value as OperationNode).op === "p!"))
			) {
				emit_var_address(status, "x1", node.name);
				emit_struct_copy("x0", "x1", 0, enum_size, status);
				// `const z = mv r`: z's scope exit frees the payload, not r's.
				// (A named donor gave its payload up as it was read: moved_enum.)
				if (takes_temp(node.value)) {
					(status.moved ??= new Set()).add((node.value as ValueNode).value);
				}
			} else {
				emit_var_store(status, "x0", node.name, 8);
			}
		}
		return;
	}

	if (
		node.value?.node_type === "value" &&
		node.value.is_moved &&
		node.type.storage_kind === "heap_array" &&
		status.function_return_label
	) {
		// `const w = mv q`: the donor's buffer transfers to the binding. A
		// local donor is cleared rather than dropped from scope-exit cleanup,
		// so a later `q = mv other` displaces nothing it no longer owns and
		// the null-guarded free covers the new buffer.
		const donor = (node.value as ValueNode).value;
		let cleared: string | undefined;
		if ((node.value as ValueNode).donor_reinit) {
			cleared = release_moved_heap_array(node.value, status);
		} else {
			const donor_decl = all_scope_frames(status)
				.flat()
				.find((d) => d.name === donor);
			if (donor_decl) donor_decl.moved_to_owner = true;
		}
		emit_var_load(status, "x0", donor, 8);
		ensure_newline(status);
		const offset = allocate_stack_space(status, 8);
		status.stack_offsets!.set(node.name, offset);
		emit_asm(status, `str x0, [x29, #${offset}]\n`);
		if (cleared) emit_var_store(status, "xzr", cleared, 8);
		if (!status.heap_array_vars) status.heap_array_vars = new Set();
		status.heap_array_vars.add(node.name);
		if (node.type.elem) {
			if (!status.heap_nested_array_types) status.heap_nested_array_types = new Map();
			status.heap_nested_array_types.set(node.name, node.type);
		} else {
			register_owned_array_elements(node.name, node.type, status);
		}
		return;
	}
	if (
		node.value?.node_type === "null_access" &&
		node.type.is_nullable_array &&
		status.function_return_label
	) {
		// An array-valued chain (`xs?.copy()`, `p?.xs`): the pointer or null.
		// An owned result (not transferred) is freed null-guarded at scope
		// exit; a borrowed one is transferred and never freed here.
		build_node(node.value, status);
		ensure_newline(status);
		const offset = allocate_stack_space(status, 8);
		status.stack_offsets!.set(node.name, offset);
		emit_asm(status, `str x0, [x29, #${offset}]\n`);
		if (!status.heap_array_vars) status.heap_array_vars = new Set();
		status.heap_array_vars.add(node.name);
		if (node.type.elem) {
			if (!status.heap_nested_array_types) status.heap_nested_array_types = new Map();
			status.heap_nested_array_types.set(node.name, node.type);
		} else if (!node.transferred_to_outer) {
			register_owned_array_elements(node.name, node.type, status);
		}
		return;
	}
	if (
		node.value?.node_type === "op" &&
		(node.value as OperationNode).null_array_coalesce &&
		status.function_return_label
	) {
		// A borrowed `xs ?? fallback` temp: the live buffer's pointer, never
		// freed here (its owners free it). The owned fallback's own temp is
		// freed null-guarded at scope exit.
		build_node(node.value, status);
		ensure_newline(status);
		const offset = allocate_stack_space(status, 8);
		status.stack_offsets!.set(node.name, offset);
		emit_asm(status, `str x0, [x29, #${offset}]\n`);
		if (!status.heap_array_vars) status.heap_array_vars = new Set();
		status.heap_array_vars.add(node.name);
		if (node.type.elem) {
			if (!status.heap_nested_array_types) status.heap_nested_array_types = new Map();
			status.heap_nested_array_types.set(node.name, node.type);
		} else if (!node.transferred_to_outer) {
			register_owned_array_elements(node.name, node.type, status);
		}
		return;
	}
	if (
		node.type.is_nullable_array &&
		status.function_return_label &&
		(!node.value ||
			(node.value.node_type === "value" && (node.value as ValueNode).value === "null"))
	) {
		// `var Array<int>? x = null`: an owned heap-array slot that starts as
		// the null pointer (stores free the displaced buffer; the scope-exit
		// free is null-guarded).
		const offset = allocate_stack_space(status, 8);
		status.stack_offsets!.set(node.name, offset);
		emit_asm(status, `str xzr, [x29, #${offset}]\n`);
		if (!status.heap_array_vars) status.heap_array_vars = new Set();
		status.heap_array_vars.add(node.name);
		if (node.type.elem) {
			if (!status.heap_nested_array_types) status.heap_nested_array_types = new Map();
			status.heap_nested_array_types.set(node.name, node.type);
		} else {
			// The slot owns whatever buffer it is given (a fresh array or an
			// `mv` transfer), elements included.
			register_owned_array_elements(node.name, node.type, status);
		}
		return;
	}
	if (node.type.is_array) {
		// A hoisted array-literal/range temp bound to a heap `Array<T>` param,
		// or a heap `Array<T>` declared directly with a literal/range
		// initializer (`var Array<int> x = [2,4,6]`): materialise a malloc'd
		// buffer ([ptr]=length, data at [ptr+8]) so the promoted `Array_<T>`
		// param's `.length`/`.at`/`.set`/iteration see the heap-array layout.
		// Register it in `heap_array_vars` so auto-destroy frees the buffer.
		// String elements store `.asciz` addresses without strdup (matching the
		// aarch64 `Array.with`/`set` convention — they are rodata, not owned),
		// so they are NOT registered in heap_string_arrays; class elements are
		// fresh constructor results owned by the buffer, so they go to
		// heap_class_arrays for per-element free.
		const heap_literal_init =
			node.is_heap_array_literal ||
			(node.type.storage_kind === "heap_array" &&
				(node.value?.node_type === "array" || node.value?.node_type === "range"));
		const array_literal_node =
			heap_literal_init && node.value?.node_type === "array"
				? (node.value as ArrayValuesNode)
				: undefined;
		const array_literal_values = array_literal_node?.values;
		const range_literal_values =
			heap_literal_init && node.value?.node_type === "range"
				? range_to_values(node.value as RangeNode)
				: undefined;
		if (array_literal_values || range_literal_values) {
			const values = array_literal_values ?? (range_literal_values as string[]);
			const is_range = !!range_literal_values;
			// A NESTED array's slots are row POINTERS — never string pairs or
			// class handles — so the per-element ownership registries stay out
			// and the slot stride is 8 bytes regardless of the innermost type.
			const nested_slots = !!node.type.elem;
			const struct_element = nested_slots
				? undefined
				: status.structs.find((s) => s.name === node.type.name && !s.is_simple_type);
			// An enum carrying payloads is stored by value, tag then payload
			// words, like the heap arrays `Array<T>.with` builds.
			const payload_enum_element =
				!nested_slots &&
				status.enums.some((e) => e.name === node.type.name && e.has_associated_data);
			const element_size = struct_element
				? struct_element.is_class
					? 8
					: get_struct_size(node.type.name, status)
				: payload_enum_element
					? get_enum_size(node.type.name, status)
					: size;
			if (
				node.is_static_array_literal &&
				array_literal_values &&
				status.function_return_label &&
				emit_static_array_literal(node, array_literal_values, element_size, status)
			) {
				return;
			}
			if (!status.heap_array_vars) status.heap_array_vars = new Set();
			// A hoisted nested-array inner temp is OWNED BY THE OUTER ARRAY
			// (which frees each inner buffer at scope exit), so it is not
			// registered for its own cleanup.
			if (!node.transferred_to_outer) {
				status.heap_array_vars.add(node.name);
				if (nested_slots) {
					if (!status.heap_nested_array_types) status.heap_nested_array_types = new Map();
					status.heap_nested_array_types.set(node.name, node.type);
				}
			}
			// The literal rows are strdup'd (owned) for string elements —
			// scope-exit destroy must free each slot before the buffer.
			if (node.type.name === "string" && !nested_slots && !node.transferred_to_outer) {
				if (!status.heap_owned_string_arrays) status.heap_owned_string_arrays = new Set();
				status.heap_owned_string_arrays.add(node.name);
			}
			const class_element = status.structs.find((s) => s.name === node.type.name && s.is_class);
			if (class_element && !nested_slots && !node.transferred_to_outer) {
				if (!status.heap_class_arrays) status.heap_class_arrays = new Map();
				status.heap_class_arrays.set(node.name, 0);
			}
			// An OWNING value-struct element (mv string fields etc.): the
			// literal staging constructs each element fresh (the ctor
			// strdup'd its owned fields), so the scope-exit walk must destroy
			// each element before freeing the buffer.
			const owned_struct_element = nested_slots
				? undefined
				: status.structs.find(
						(s) => s.name === node.type.name && !s.is_simple_type && !s.is_class && !s.is_generic,
					);
			if (
				owned_struct_element &&
				struct_needs_destroy(owned_struct_element, status) &&
				!node.transferred_to_outer
			) {
				if (!status.heap_struct_arrays) status.heap_struct_arrays = new Map();
				status.heap_struct_arrays.set(node.name, owned_struct_element.name);
			}
			const str_labels = emit_string_array_labels(
				values.filter((v): v is BaseNode => typeof v !== "string"),
				status,
			);
			if (status.function_return_label) {
				const offset = allocate_stack_space(status, 8);
				status.stack_offsets!.set(node.name, offset);
				// x0 = malloc(8 + count * element_size), or a frame block
				emit_array_buffer(status, node, values.length, element_size);
				emit_asm(status, `str x0, [x29, #${offset}]\n`);
				emit_asm(status, `ldr x9, [x29, #${offset}]\n`);
				emit_asm(status, `mov x0, #${values.length}\n`);
				emit_asm(status, `str x0, [x9]\n`);
				values.forEach((value, i) => {
					const slot = 8 + i * element_size;
					const heap_donor = mark_moved_array_element(value as BaseNode, status);
					const raw = is_range ? value : resolve_static_value(value as BaseNode, status);
					if (typeof raw === "string" && raw.startsWith('"')) {
						// strdup the label ptr: the buffer OWNS its rows (the
						// scope-exit walk frees each slot's ptr half).
						emit_asm(status, `adr x0, ${resolve_array_element(raw, str_labels)}\n`);
						emit_asm(status, `mov x1, #${string_literal_length(raw)}\n`);
						emit_strdup(status);
						emit_asm(status, `ldr x9, [x29, #${offset}]\n`);
						emit_asm(status, `str x0, [x9, #${slot}]\n`);
						emit_asm(status, `mov x1, #${string_literal_length(raw)}\n`);
						emit_asm(status, `str x1, [x9, #${slot + 8}]\n`);
					} else if (typeof raw === "string") {
						emit_int_immediate(status, raw);
						emit_asm(status, `ldr x9, [x29, #${offset}]\n`);
						if (element_size === 1) {
							emit_asm(status, `strb w0, [x9, #${slot}]\n`);
						} else if (element_size === 4) {
							emit_asm(status, `str w0, [x9, #${slot}]\n`);
						} else {
							emit_asm(status, `str x0, [x9, #${slot}]\n`);
						}
					} else if (nested_slots && !is_range) {
						// A nested-array element: the slot holds the inner
						// heap-array POINTER. A bare reference loads the hoisted
						// row temp's pointer VALUE (never its address — the
						// struct convention); anything else (a call) yields the
						// row pointer in x0 directly.
						if ((value as BaseNode).node_type === "value") {
							emit_var_load(status, "x0", (value as ValueNode).value, 8);
							ensure_newline(status);
						} else {
							emit_init_value(
								value as BaseNode,
								nir_array_element(nir_init, array_literal_node, i),
								status,
							);
						}
						emit_asm(status, `ldr x9, [x29, #${offset}]\n`);
						emit_asm(status, `str x0, [x9, #${slot}]\n`);
					} else if (node.type.name === "string" && element_size === 16 && !struct_element) {
						// A computed string element (`["a" + b, s]`): the value is
						// the (ptr, len) pair in x0/x1. The buffer OWNS its
						// rows (the scope-exit walk frees each ptr half), so a
						// borrowed read (or an `mv` of a non-heap string) is
						// dup'd; a fresh result or a heap donor's `mv` transfers.
						const v = value as BaseNode;
						emit_init_value(v, nir_array_element(nir_init, array_literal_node, i), status);
						ensure_newline(status);
						const producer =
							heap_donor ||
							v.node_type === "op" ||
							v.node_type === "func_call" ||
							(v.node_type === "access" && (v as AccessNode).access.node_type === "access_func");
						if (!producer) {
							emit_strdup(status);
							ensure_newline(status);
						}
						emit_asm(status, `ldr x9, [x29, #${offset}]\n`);
						emit_asm(status, `stp x0, x1, [x9, #${slot}]\n`);
					} else if (element_size > 8 && struct_element && !struct_element.is_class) {
						// Value-struct element: a bare local's value load yields
						// only the struct's FIRST word (the vtable pointer), so
						// evaluate the value's ADDRESS and memcpy the full slot
						// bytes (structs are VT-prefixed, ≥16 bytes — a
						// width-matched store would truncate and store the
						// wrong word).
						emit_struct_address_param(value as BaseNode, status);
						ensure_newline(status);
						emit_asm(status, `ldr x9, [x29, #${offset}]\n`);
						emit_asm(status, `mov x1, x0\n`);
						emit_asm(status, `add x0, x9, #${slot}\n`);
						emit_asm(status, `mov x2, #${element_size}\n`);
						emit_asm(status, `bl _memcpy\n`);
					} else {
						emit_init_value(
							value as BaseNode,
							nir_array_element(nir_init, array_literal_node, i),
							status,
						);
						ensure_newline(status);
						emit_asm(status, `ldr x9, [x29, #${offset}]\n`);
						if (element_size > 8) {
							// Struct element: x0 holds the ADDRESS of the
							// value bytes (struct values travel by reference
							// on this backend) — memcpy them into the slot.
							emit_asm(status, `mov x1, x0\n`);
							emit_asm(status, `add x0, x9, #${slot}\n`);
							emit_asm(status, `mov x2, #${element_size}\n`);
							emit_asm(status, `bl _memcpy\n`);
						} else if (element_size === 1) {
							emit_asm(status, `strb w0, [x9, #${slot}]\n`);
						} else if (element_size === 4) {
							emit_asm(status, `str w0, [x9, #${slot}]\n`);
						} else {
							emit_asm(status, `str x0, [x9, #${slot}]\n`);
						}
					}
				});
			} else {
				emit_data(status, `${node.name}: .space 8\n.p2align 2\n`);
				emit_asm(status, `mov x0, #${values.length}\n`);
				emit_asm(status, `mov x1, #${element_size}\n`);
				emit_asm(status, `mul x0, x0, x1\n`);
				emit_asm(status, `add x0, x0, #8\n`);
				emit_malloc(status);
				emit_asm(status, `adr x1, ${node.name}\n`);
				emit_asm(status, `str x0, [x1]\n`);
				emit_asm(status, `ldr x9, [x1]\n`);
				emit_asm(status, `mov x0, #${values.length}\n`);
				emit_asm(status, `str x0, [x9]\n`);
				values.forEach((value, i) => {
					const slot = 8 + i * element_size;
					mark_moved_array_element(value as BaseNode, status);
					const raw = is_range ? value : resolve_static_value(value as BaseNode, status);
					if (typeof raw === "string" && raw.startsWith('"')) {
						const label = resolve_array_element(raw, str_labels);
						emit_asm(status, `adr x0, ${label}\n`);
						emit_asm(status, `ldr x9, [${node.name}]\n`);
						emit_asm(status, `str x0, [x9, #${slot}]\n`);
					} else if (typeof raw === "string") {
						emit_int_immediate(status, raw);
						emit_asm(status, `ldr x9, [${node.name}]\n`);
						if (element_size === 1) {
							emit_asm(status, `strb w0, [x9, #${slot}]\n`);
						} else if (element_size === 4) {
							emit_asm(status, `str w0, [x9, #${slot}]\n`);
						} else {
							emit_asm(status, `str x0, [x9, #${slot}]\n`);
						}
					} else if (nested_slots && !is_range) {
						// A nested-array element: the slot holds the inner
						// heap-array POINTER — a bare reference loads the hoisted
						// row temp's pointer value; anything else (a call)
						// yields the row pointer in x0 directly.
						if ((value as BaseNode).node_type === "value") {
							emit_var_load(status, "x0", (value as ValueNode).value, 8);
						} else {
							emit_init_value(
								value as BaseNode,
								nir_array_element(nir_init, array_literal_node, i),
								status,
							);
							ensure_newline(status);
						}
						emit_asm(status, `ldr x9, [${node.name}]\n`);
						emit_asm(status, `str x0, [x9, #${slot}]\n`);
					} else if (element_size > 8 && struct_element && !struct_element.is_class) {
						// Value-struct element: evaluate the value's ADDRESS
						// (a bare local's value load yields only the first
						// word) and memcpy the full slot bytes.
						emit_struct_address_param(value as BaseNode, status);
						ensure_newline(status);
						emit_asm(status, `ldr x9, [${node.name}]\n`);
						emit_asm(status, `mov x1, x0\n`);
						emit_asm(status, `add x0, x9, #${slot}\n`);
						emit_asm(status, `mov x2, #${element_size}\n`);
						emit_asm(status, `bl _memcpy\n`);
					} else {
						emit_init_value(
							value as BaseNode,
							nir_array_element(nir_init, array_literal_node, i),
							status,
						);
						ensure_newline(status);
						emit_asm(status, `ldr x9, [${node.name}]\n`);
						if (element_size > 8) {
							// Struct element: x0 = address of the value bytes.
							emit_asm(status, `mov x1, x0\n`);
							emit_asm(status, `add x0, x9, #${slot}\n`);
							emit_asm(status, `mov x2, #${element_size}\n`);
							emit_asm(status, `bl _memcpy\n`);
						} else if (element_size === 1) {
							emit_asm(status, `strb w0, [x9, #${slot}]\n`);
						} else if (element_size === 4) {
							emit_asm(status, `str w0, [x9, #${slot}]\n`);
						} else {
							emit_asm(status, `str x0, [x9, #${slot}]\n`);
						}
					}
				});
			}
			return;
		}
		// A hoisted COPY temp for a stack-array variable arg bound to a heap
		// `Array<T>` param: materialise a malloc'd buffer and copy the source
		// stack array's inline elements in. String elements copy the stored
		// pointer as-is (aarch64 stack string arrays hold `.asciz` addresses,
		// not owned copies — neither side frees them).
		if (node.is_heap_array_copy && node.value?.node_type === "value") {
			const src_name = (node.value as ValueNode).value;
			const src_type = type_from_value_node(node.value);
			// A NESTED copy's slots are row pointers — 8-byte stride.
			const struct_element = node.type.elem
				? undefined
				: status.structs.find((s) => s.name === node.type.name && !s.is_simple_type);
			const element_size = struct_element
				? struct_element.is_class
					? 8
					: get_struct_size(node.type.name, status)
				: size;
			const count = src_type.length ? parseInt((src_type.length as ValueNode).value || "0") : 0;
			if (!status.heap_array_vars) status.heap_array_vars = new Set();
			status.heap_array_vars.add(node.name);
			if (status.function_return_label) {
				const offset = allocate_stack_space(status, 8);
				status.stack_offsets!.set(node.name, offset);
				emit_array_buffer(status, node, count, element_size);
				emit_asm(status, `str x0, [x29, #${offset}]\n`);
				emit_asm(status, `ldr x9, [x29, #${offset}]\n`);
				emit_asm(status, `mov x0, #${count}\n`);
				emit_asm(status, `str x0, [x9]\n`);
				for (let i = 0; i < count; i++) {
					const slot = 8 + i * element_size;
					// Source stack array: `emit_var_address(src)` is the DATA
					// area (length prefix at [src-8]), so elements are at
					// [&src + i*size].
					emit_var_address(status, "x0", src_name);
					emit_asm(status, `ldr x9, [x29, #${offset}]\n`);
					if (element_size > 8) {
						// Struct element: copy the full slot bytes (an 8-byte
						// ldr/str pair would truncate the struct).
						emit_asm(status, `add x1, x0, #${i * element_size}\n`);
						emit_asm(status, `add x0, x9, #${slot}\n`);
						emit_asm(status, `mov x2, #${element_size}\n`);
						emit_asm(status, `bl _memcpy\n`);
					} else {
						if (element_size === 1) {
							emit_asm(status, `ldrb w0, [x0, #${i * element_size}]\n`);
						} else if (element_size === 4) {
							emit_asm(status, `ldr w0, [x0, #${i * element_size}]\n`);
						} else {
							emit_asm(status, `ldr x0, [x0, #${i * element_size}]\n`);
						}
						emit_asm(status, `str x0, [x9, #${slot}]\n`);
					}
				}
			} else {
				emit_data(status, `${node.name}: .space 8\n.p2align 2\n`);
				emit_asm(status, `mov x0, #${count}\n`);
				emit_asm(status, `mov x1, #${element_size}\n`);
				emit_asm(status, `mul x0, x0, x1\n`);
				emit_asm(status, `add x0, x0, #8\n`);
				emit_malloc(status);
				emit_asm(status, `adr x1, ${node.name}\n`);
				emit_asm(status, `str x0, [x1]\n`);
				emit_asm(status, `ldr x9, [x1]\n`);
				emit_asm(status, `mov x0, #${count}\n`);
				emit_asm(status, `str x0, [x9]\n`);
				for (let i = 0; i < count; i++) {
					const slot = 8 + i * element_size;
					emit_var_address(status, "x0", src_name);
					emit_asm(status, `ldr x9, [${node.name}]\n`);
					if (element_size > 8) {
						emit_asm(status, `add x1, x0, #${i * element_size}\n`);
						emit_asm(status, `add x0, x9, #${slot}\n`);
						emit_asm(status, `mov x2, #${element_size}\n`);
						emit_asm(status, `bl _memcpy\n`);
					} else {
						if (element_size === 1) {
							emit_asm(status, `ldrb w0, [x0, #${i * element_size}]\n`);
						} else if (element_size === 4) {
							emit_asm(status, `ldr w0, [x0, #${i * element_size}]\n`);
						} else {
							emit_asm(status, `ldr x0, [x0, #${i * element_size}]\n`);
						}
						emit_asm(status, `str x0, [x9, #${slot}]\n`);
					}
				}
			}
			return;
		}
		// A NESTED array declared from a non-literal, non-call initializer
		// (`var g2 = mv g`): the value is the heap outer-buffer POINTER —
		// store it in an 8-byte slot and register the owner so auto-destroy
		// runs the recursive row walk.
		if (node.type.elem && node.value) {
			const is_call_init =
				node.value.node_type === "func_call" ||
				(node.value.node_type === "access" &&
					(node.value as AccessNode).access.node_type === "access_func");
			if (!is_call_init) {
				if (!status.heap_array_vars) status.heap_array_vars = new Set();
				// A plain field read (`const r = g.rows`, a generic's unwrapped
				// `T`) borrows the field's buffer: its owner frees it.
				if (is_field_struct_borrow(node)) node.moved_to_owner = true;
				if (!node.transferred_to_outer) {
					status.heap_array_vars.add(node.name);
					if (!status.heap_nested_array_types) status.heap_nested_array_types = new Map();
					status.heap_nested_array_types.set(node.name, node.type);
				}
				if (status.function_return_label) {
					const offset = allocate_stack_space(status, 8);
					status.stack_offsets!.set(node.name, offset);
					emit_init_value(node.value, nir_init, status);
					ensure_newline(status);
					emit_asm(status, `str x0, [x29, #${offset}]\n`);
				} else {
					emit_data(status, `${node.name}: .space 8\n.p2align 2\n`);
					emit_init_value(node.value, nir_init, status);
					ensure_newline(status);
					emit_asm(status, `adr x1, ${node.name}\n`);
					emit_asm(status, `str x0, [x1]\n`);
				}
				check_heap();
				return;
			}
		}
		if (node.value && node.value.node_type === "array") {
			const array_values = node.value as ArrayValuesNode;
			const complex = has_complex_elements(array_values.values, status);
			const struct_element = status.structs.find(
				(s) => s.name === node.type.name && !s.is_simple_type,
			);
			const element_size = struct_element
				? struct_element.is_class
					? 8
					: get_struct_size(node.type.name, status)
				: size;

			if (complex) {
				const total_size = array_values.values.length * element_size;
				// A string array's elements are fat (ptr, len) pairs: the
				// staging stores must write BOTH halves, or the len slots
				// hold stale stack bytes that a length-aware reader (at(),
				// to_string copies) consumes as a garbage length.
				const fat_string_elems = node.type.name === "string" && node.type.is_array;
				if (status.function_return_label) {
					const offset = alloc_array_with_prefix(status, array_values.values.length, element_size);
					status.stack_offsets!.set(node.name, offset);
					array_values.values.forEach((value, i) => {
						const slot_offset = offset + i * element_size;
						mark_moved_array_element(value as BaseNode, status);
						// STRUCT_PLAN_3 B4: a value-struct conformer element in a
						// TRAIT-typed array boxes — the slot holds the heap
						// handle (vtable at offset 0), not inline bytes.
						const element_trait_boxed =
							!!status.traits.find((t) => t.name === node.type.name) &&
							is_struct_constructor(value, status);
						// A trait array's handles are reclaimed through the SLOT
						// (not a copy of the pointer): `.set` replaces a slot's
						// handle, and scope exit must free whatever it holds then.
						const slot_trait = status.traits.find((t) => t.name === node.type.name)?.name;
						if (is_class_constructor(value, status)) {
							emit_class_constructor_to_slot(
								value as FunctionCallNode,
								slot_offset,
								status,
								node.name,
								slot_trait,
							);
						} else if (element_trait_boxed) {
							emit_class_constructor_to_slot(
								value as FunctionCallNode,
								slot_offset,
								status,
								node.name,
								slot_trait,
							);
						} else if (is_struct_constructor(value, status)) {
							emit_struct_constructor_to_slot(
								value as FunctionCallNode,
								emit_stack_slot_addr(slot_offset),
								status,
							);
						} else {
							const raw = resolve_static_value(value, status);
							if (raw !== null && fat_string_elems && raw.startsWith('"')) {
								// A string literal beside computed elements: the
								// array owns (and frees) its elements, so the
								// slot takes a heap copy of the rodata bytes.
								const label = emit_string_array_labels([value], status).get(raw) ?? raw;
								emit_asm(status, `adr x0, ${label}\n`);
								emit_asm(status, `mov x1, #${string_literal_length(raw)}\n`);
								emit_asm(status, `bl string_copy\n`);
								emit_asm(status, `stp x0, x1, [x29, #${slot_offset}]\n`);
							} else if (raw !== null) {
								emit_int_immediate(status, raw);
								if (element_size === 1) {
									emit_asm(status, `strb w0, [x29, #${slot_offset}]\n`);
								} else if (element_size === 4) {
									emit_asm(status, `str w0, [x29, #${slot_offset}]\n`);
								} else {
									emit_asm(status, `str x0, [x29, #${slot_offset}]\n`);
								}
							} else if (element_size > 8 && struct_element && !struct_element.is_class) {
								// Value-struct element: a bare local's value
								// load yields only the struct's FIRST word
								// (the vtable pointer) — evaluate the value's
								// ADDRESS and memcpy the full slot bytes (a
								// width-matched store would truncate).
								emit_struct_address_param(value, status);
								ensure_newline(status);
								emit_asm(status, `mov x1, x0\n`);
								emit_asm(status, `add x0, x29, #${slot_offset}\n`);
								emit_asm(status, `mov x2, #${element_size}\n`);
								emit_asm(status, `bl _memcpy\n`);
							} else {
								// A nested-array element: the slot holds the inner
								// heap-array POINTER — load the value, not the
								// temp local's address (the struct convention).
								const elem_value_type = type_from_value_node(value);
								if (elem_value_type?.is_array_heap && value.node_type === "value") {
									emit_var_load(status, "x0", (value as ValueNode).value, 8);
								} else {
									emit_init_value(value, nir_array_element(nir_init, array_values, i), status);
								}
								ensure_newline(status);
								if (element_size === 1) {
									emit_asm(status, `strb w0, [x29, #${slot_offset}]\n`);
								} else if (element_size === 4) {
									emit_asm(status, `str w0, [x29, #${slot_offset}]\n`);
								} else if (fat_string_elems) {
									// Fat string element: the value rides the
									// (x0 ptr, x1 len) pair — store both halves.
									emit_asm(status, `stp x0, x1, [x29, #${slot_offset}]\n`);
								} else {
									emit_asm(status, `str x0, [x29, #${slot_offset}]\n`);
								}
								if (struct_element?.is_class) {
									mark_moved_if_struct(value, status);
								}
							}
						}
					});
				} else {
					emit_data(status, `.quad ${array_values.values.length}\n`);
					emit_data(status, `${node.name}: .space ${total_size}\n.p2align 2\n`);
					array_values.values.forEach((value, i) => {
						mark_moved_array_element(value as BaseNode, status);
						const element_trait_boxed =
							!!status.traits.find((t) => t.name === node.type.name) &&
							is_struct_constructor(value, status);
						if (element_trait_boxed) {
							// B4: box the conformer element — malloc, run the
							// constructor into the box, store the handle at the
							// global slot.
							const fc = value as FunctionCallNode;
							const box_size = get_struct_size(fc.name, status);
							const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
							emit_asm(status, `mov x0, #${box_size}\n`);
							emit_malloc(status);
							emit_asm(status, `ldr x1, =${node.name}\n`);
							emit_asm(status, `str x0, [x1, #${i * element_size}]\n`);
							const outgoing = build_constructor_params(fc, param_regs, status);
							emit_asm(status, `ldr x1, =${node.name}\n`);
							emit_asm(status, `ldr x0, [x1, #${i * element_size}]\n`);
							emit_asm(status, `bl ${fc.mangled_name ?? `${fc.name}_init`}\n`);
							if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
						} else if (is_struct_constructor(value, status)) {
							emit_global_slot_addr(status, node.name, i * element_size);
							emit_struct_constructor_to_slot(value as FunctionCallNode, "", status);
						} else {
							const raw = resolve_static_value(value, status);
							if (raw !== null) {
								emit_asm(status, `ldr x0, =${raw}\n`);
								if (element_size === 1) {
									emit_asm(status, `strb w0, [${node.name} + ${i * element_size}]\n`);
								} else if (element_size === 4) {
									emit_asm(status, `str w0, [${node.name} + ${i * element_size}]\n`);
								} else {
									emit_asm(status, `str x0, [${node.name} + ${i * element_size}]\n`);
								}
							} else if (element_size > 8 && struct_element && !struct_element.is_class) {
								// Value-struct element: evaluate the value's
								// ADDRESS (a bare local's value load yields
								// only the first word) and memcpy the full
								// slot bytes.
								emit_struct_address_param(value, status);
								ensure_newline(status);
								emit_asm(status, `mov x1, x0\n`);
								emit_global_slot_addr(status, node.name, i * element_size);
								emit_asm(status, `mov x2, #${element_size}\n`);
								emit_asm(status, `bl _memcpy\n`);
							} else {
								emit_init_value(value, nir_array_element(nir_init, array_values, i), status);
								ensure_newline(status);
								if (element_size === 1) {
									emit_asm(status, `strb w0, [${node.name} + ${i * element_size}]\n`);
								} else if (element_size === 4) {
									emit_asm(status, `str w0, [${node.name} + ${i * element_size}]\n`);
								} else if (fat_string_elems) {
									// Fat string element: store both halves.
									emit_asm(status, `stp x0, x1, [${node.name} + ${i * element_size}]\n`);
								} else {
									emit_asm(status, `str x0, [${node.name} + ${i * element_size}]\n`);
								}
								if (struct_element?.is_class) {
									mark_moved_if_struct(value, status);
								}
							}
						}
					});
				}
				if (node.type.name === "string" && node.type.is_array) {
					if (!status.heap_string_arrays) status.heap_string_arrays = new Map();
					// Negative len = INLINE storage (the elements sit at the
					// var's frame offset); the destroy walk keys the shape on
					// the sign. Heap base-pointer arrays register positive.
					status.heap_string_arrays.set(node.name, -array_values.values.length);
					if (status.heap_cleanup_stack?.length) {
						status.heap_cleanup_stack[status.heap_cleanup_stack.length - 1].heap_strings.add(
							node.name,
						);
					}
				}
			} else if (
				status.function_return_label &&
				node.declaration === "var" &&
				node.type.name !== "string"
			) {
				const offset = alloc_array_with_prefix(status, array_values.values.length, element_size);
				status.stack_offsets!.set(node.name, offset);
				const raws = array_values.values.map((v) => resolve_static_value(v, status));
				const is_zero = (raw: string): boolean => {
					const bits = float_literal_bits(raw);
					return parse_int_literal_bigint(bits ?? raw) === 0n;
				};
				for (let i = 0; i < raws.length; i++) {
					const raw = raws[i];
					if (raw === null) continue;
					const slot = offset + i * element_size;
					if (is_zero(raw)) {
						// Zero stores read the zero register directly (no mov
						// scratch fill) and adjacent 8-byte zeros pair.
						if (element_size === 1) {
							emit_asm(status, `strb wzr, [x29, #${slot}]\n`);
						} else if (element_size === 4) {
							emit_asm(status, `str wzr, [x29, #${slot}]\n`);
						} else if (
							element_size === 8 &&
							i + 1 < raws.length &&
							raws[i + 1] !== null &&
							is_zero(raws[i + 1]!) &&
							slot >= -512 &&
							slot <= 504 &&
							slot % 8 === 0
						) {
							emit_asm(status, `stp xzr, xzr, [x29, #${slot}]\n`);
							i++;
						} else if (element_size === 8) {
							emit_asm(status, `str xzr, [x29, #${slot}]\n`);
						} else {
							emit_int_immediate(status, raw);
							emit_asm(status, `str x0, [x29, #${slot}]\n`);
						}
						continue;
					}
					emit_int_immediate(status, raw);
					if (element_size === 1) {
						emit_asm(status, `strb w0, [x29, #${slot}]\n`);
					} else if (element_size === 4) {
						emit_asm(status, `str w0, [x29, #${slot}]\n`);
					} else {
						emit_asm(status, `str x0, [x29, #${slot}]\n`);
					}
				}
			} else if (status.function_return_label) {
				const labels = emit_string_array_labels(array_values.values, status);
				if (needs_runtime_array_init(array_values.values, status)) {
					if (node.global_runtime_init) {
						// A global string array initializing from main's
						// prologue: the storage is WRITABLE `.data` (the
						// prologue stores rodata label addresses into it, and
						// __TEXT is read-only), laid out as the length word +
						// zeroed fat elements. emit_data routes it to file
						// scope via function_data; the stores below run in
						// main before any reader.
						emit_data(status, `.data\n`);
						emit_data(status, `.quad ${array_values.values.length}\n`);
						emit_data(status, `${node.name}:\n`);
						emit_data(status, `.space ${array_values.values.length * 16}\n`);
						emit_data(status, `.p2align 2\n`);
						emit_data(status, `.text\n`);
						emit_asm(status, `adrp x0, ${node.name}@PAGE\n`);
						emit_asm(status, `add x0, x0, ${node.name}@PAGEOFF\n`);
						array_values.values.forEach((value, i) => {
							const resolved = resolve_static_value(value, status);
							if (resolved !== null && resolved.startsWith('"')) {
								const label = resolve_array_element(resolved, labels);
								emit_asm(status, `adr x1, ${label}\n`);
								emit_asm(status, `str x1, [x0, #${i * 16}]\n`);
								emit_asm(status, `mov x1, #${string_literal_length(resolved)}\n`);
								emit_asm(status, `str x1, [x0, #${i * 16 + 8}]\n`);
							}
						});
					} else {
						const offset = alloc_array_with_prefix(
							status,
							array_values.values.length,
							element_size,
						);
						status.stack_offsets!.set(node.name, offset);
						const elem_is_string = node.type.name === "string";
						array_values.values.forEach((value, i) => {
							const slot_offset = offset + i * element_size;
							const resolved = resolve_static_value(value, status);
							if (resolved !== null) {
								if (elem_is_string && resolved.startsWith('"')) {
									// The slot OWNS its row: strdup the rodata
									// label the way Array.with seeds each slot,
									// so the inline .set's displaced free (and
									// the scope-exit walk below) see heap-owned
									// slots — never the literal's rodata.
									const label = resolve_array_element(resolved, labels);
									emit_asm(status, `adr x0, ${label}\n`);
									emit_strdup_literal(status, string_literal_length(resolved));
									if (slot_offset < 0 || slot_offset + 8 > 504) {
										emit_asm(status, `str x0, [x29, #${slot_offset}]\n`);
										emit_asm(status, `str x1, [x29, #${slot_offset + 8}]\n`);
									} else {
										emit_asm(status, `stp x0, x1, [x29, #${slot_offset}]\n`);
									}
								} else {
									emit_string_array_element(status, resolved, labels, "x29", slot_offset);
								}
							}
						});
						if (elem_is_string) {
							// The slots are heap-owned (strdup'd above): register
							// the INLINE-storage shape so the scope-exit walk
							// frees each slot's ptr half (negative len = inline).
							if (!status.heap_string_arrays) status.heap_string_arrays = new Map();
							status.heap_string_arrays.set(node.name, -array_values.values.length);
							if (status.heap_cleanup_stack?.length) {
								status.heap_cleanup_stack[status.heap_cleanup_stack.length - 1].heap_strings.add(
									node.name,
								);
							}
						}
					}
				} else {
					// The accessors (and `Array.copy`) read the length from
					// [symbol - 8], as for a global array below.
					(status.local_data_labels ??= new Set()).add(node.name);
					emit_data(status, `.quad ${array_values.values.length}\n`);
					emit_data(status, `${node.name}: ${directive} `);
					let first = true;
					array_values.values.forEach((value) => {
						const resolved = resolve_static_value(value, status);
						if (node.type.name === "string" && resolved !== null && resolved.startsWith('"')) {
							emit_string_data_row((text) => emit_data(status, text), resolved, labels, first);
						} else {
							if (!first) emit_data(status, ", ");
							emit_data(status, resolved !== null ? resolved : "0");
						}
						first = false;
					});
					emit_data(status, `\n.p2align 2\n`);
				}
			} else if (node.type.name === "string" && node.type.is_array) {
				// A global `string[N] = [...]`: the Array_* accessors read the
				// length from the word BEFORE the symbol and elements at a
				// 16-byte fat (ptr, len) stride. Mach-O arm64 forbids pointer
				// relocations in data sections, so the pointer rows cannot be
				// static — lay out the length word + zeroed space here, and
				// store the rodata label addresses from main's prologue (the
				// declaration is collected into module_init_statements with
				// global_runtime_init set).
				emit_data(status, `.quad ${array_values.values.length}\n`);
				emit_data(
					status,
					`${node.name}: .space ${array_values.values.length * 16}\n\t.p2align 2\n`,
				);
			} else {
				// A global `int[N]`-style array: the accessors read the length
				// from [symbol - 8], so the same length-prefix word is
				// required before the elements.
				emit_data(status, `.quad ${array_values.values.length}\n`);
				emit_data(status, `${node.name}:\n`);
				array_values.values.forEach((value) => {
					const resolved = resolve_static_value(value, status);
					emit_data(status, `\t${directive} ${resolved !== null ? resolved : "0"}\n`);
				});
				emit_data(status, `\t.p2align 2\n`);
			}
		} else if (node.value && node.value.node_type === "range") {
			// The length word ahead of the elements ([symbol - 8]), as below.
			const range_len = compute_range_length(node.value as RangeNode);
			const range_values = range_to_values(node.value as RangeNode);
			if (status.function_return_label && node.declaration === "var" && range_values) {
				// A `var` is written (`b.set(…)`), so it lives in the frame like
				// a `var` literal — function data sits in read-only __TEXT.
				const offset = alloc_array_with_prefix(status, range_values.length, size);
				status.stack_offsets!.set(node.name, offset);
				range_values.forEach((value, i) => {
					emit_int_immediate(status, value);
					if (size === 1) {
						emit_asm(status, `strb w0, [x29, #${offset + i}]\n`);
					} else if (size === 2) {
						emit_asm(status, `strh w0, [x29, #${offset + i * 2}]\n`);
					} else if (size === 4) {
						emit_asm(status, `str w0, [x29, #${offset + i * 4}]\n`);
					} else {
						emit_asm(status, `str x0, [x29, #${offset + i * size}]\n`);
					}
				});
			} else if (status.function_return_label) {
				// Function-local: renamed per function (rename_local_data_labels).
				(status.local_data_labels ??= new Set()).add(node.name);
				const range_str = evaluate_range_static(node.value as RangeNode);
				if (range_str !== null) {
					emit_data(status, `.quad ${range_len}\n`);
					emit_data(status, `${node.name}: ${directive} ${range_str}\n.p2align 2\n`);
				} else {
					emit_data(status, `.quad ${range_len}\n`);
					emit_data(status, `${node.name}: ${directive} `);
					build_range_node(node.value as RangeNode, status);
					emit_data(status, `\n.p2align 2\n`);
				}
			} else {
				emit_asm(status, `.quad ${range_len}\n`);
				emit_asm(status, `${node.name}: ${directive} `);
				build_range_node(node.value as RangeNode, status);
				emit_asm(status, `\n.p2align 2\n`);
			}
		} else if (node.value && node.value.node_type === "op") {
			const op = node.value as OperationNode;
			if (op.operator_func && op.type.is_array) {
				const values = resolve_array_values(op, status);
				if (values) {
					if (status.function_return_label && node.declaration === "var") {
						const offset = alloc_array_with_prefix(status, values.length, size);
						status.stack_offsets!.set(node.name, offset);
						values.forEach((val, i) => {
							emit_asm(status, `mov x0, #${val}\n`);
							if (size === 1) {
								emit_asm(status, `strb w0, [x29, #${offset + i * size}]\n`);
							} else if (size === 4) {
								emit_asm(status, `str w0, [x29, #${offset + i * size}]\n`);
							} else {
								emit_asm(status, `str x0, [x29, #${offset + i * size}]\n`);
							}
						});
					} else if (status.function_return_label) {
						(status.local_data_labels ??= new Set()).add(node.name);
						emit_data(status, `${node.name}: ${directive} ${values.join(", ")}\n.p2align 2\n`);
					} else {
						emit_asm(status, `${node.name}: ${directive} ${values.join(", ")}\n.p2align 2\n`);
					}
				} else {
					emit_init_value(node.value, nir_init, status);
				}
			} else {
				emit_init_value(node.value, nir_init, status);
			}
		} else if (
			node.value &&
			(node.value.node_type === "func_call" ||
				(node.value.node_type === "access" &&
					(node.value as AccessNode).access.node_type === "access_func"))
		) {
			// A `ref out` call lends the owner's buffer: like a borrowed field
			// read (below), the binding joins `heap_array_vars` (method
			// dispatch loads the pointer from its slot) but skips the scope-
			// exit free (moved_to_owner), and none of the element frees
			// below are registered.
			const owns = !call_returns_borrow(node.value);
			if (!status.heap_array_vars) status.heap_array_vars = new Set();
			status.heap_array_vars.add(node.name);
			if (!owns) node.moved_to_owner = true;
			if (owns && node.type.elem) {
				if (!status.heap_nested_array_types) status.heap_nested_array_types = new Map();
				status.heap_nested_array_types.set(node.name, node.type);
			}
			// An `Array<string>`-returning call (Array.with / a helper) hands
			// back a buffer of OWNED heap copies — record it so scope-exit
			// destroy frees each slot before the buffer itself. A NESTED
			// array's slots are row pointers, not owned strings — excluded.
			if (owns && node.type.name === "string" && !node.type.elem) {
				if (!status.heap_owned_string_arrays) status.heap_owned_string_arrays = new Set();
				status.heap_owned_string_arrays.add(node.name);
			}
			const class_element = status.structs.find((s) => s.name === node.type.name && s.is_class);
			if (owns && class_element) {
				if (!status.heap_class_arrays) status.heap_class_arrays = new Map();
				status.heap_class_arrays.set(node.name, 0);
			}
			// A call's fresh array of owning value-struct elements (`xs.copy()`,
			// `Array.with(v, n)`, any plain `out Array<T>`): each slot is the
			// element's own copy, so scope exit destroys every element (like a
			// literal-built array).
			if (owns && !node.type.elem && returns_owned_array(node.value)) {
				const copied_struct = status.structs.find(
					(s) => s.name === node.type.name && !s.is_simple_type && !s.is_class && !s.is_generic,
				);
				if (copied_struct && struct_needs_destroy(copied_struct, status)) {
					if (!status.heap_struct_arrays) status.heap_struct_arrays = new Map();
					status.heap_struct_arrays.set(node.name, copied_struct.name);
				}
			}
			if (status.function_return_label) {
				const offset = allocate_stack_space(status, 8);
				status.stack_offsets!.set(node.name, offset);
				emit_init_value(node.value, nir_init, status);
				ensure_newline(status);
				emit_asm(status, `str x0, [x29, #${offset}]\n`);
			} else {
				emit_data(status, `${node.name}: .space 8\n.p2align 2\n`);
				emit_init_value(node.value, nir_init, status);
				ensure_newline(status);
				emit_asm(status, `adr x1, ${node.name}\n`);
				emit_asm(status, `str x0, [x1]\n`);
			}
			check_heap();
		} else if (
			node.type.storage_kind === "heap_array" &&
			!node.type.elem &&
			status.function_return_label &&
			(node.value?.node_type === "match" ||
				node.value?.node_type === "switch" ||
				node.value?.node_type === "if")
		) {
			// A heap `T[]` joined from branch arms (the checker types an arm
			// yielding a call's array or a literal as an owned heap array):
			// an 8-byte pointer slot each arm stores its buffer into, zeroed
			// first (a `return` inside an arm frees it), freed at scope exit.
			if (!status.heap_array_vars) status.heap_array_vars = new Set();
			status.heap_array_vars.add(node.name);
			// Each arm hands over an owned buffer, its elements included.
			register_owned_array_elements(node.name, node.type, status);
			const offset = allocate_stack_space(status, 8);
			status.stack_offsets!.set(node.name, offset);
			emit_asm(status, `str xzr, [x29, #${offset}]\n`);
			const old_return_assign = status.return_assign;
			const old_return_assign_size = status.return_assign_size;
			status.return_assign = node.name;
			status.return_assign_size = 8;
			emit_init_value(node.value, nir_init, status);
			status.return_assign = old_return_assign;
			status.return_assign_size = old_return_assign_size;
			check_heap();
		} else if (
			node.type.storage_kind === "heap_array" &&
			!node.type.elem &&
			node.value?.node_type === "access" &&
			(node.value as AccessNode).access.node_type === "access_field"
		) {
			// A borrowed `Array<T>` field read (`const a = w.value`, a
			// generic's unwrapped `T` of an array type argument): an 8-byte
			// slot holding the field's heap buffer pointer. It joins
			// `heap_array_vars` (Array<T> method dispatch loads the pointer
			// from the slot), but the owner frees the buffer, so the scope-
			// exit free is skipped (moved_to_owner).
			if (!status.heap_array_vars) status.heap_array_vars = new Set();
			status.heap_array_vars.add(node.name);
			node.moved_to_owner = true;
			if (status.function_return_label) {
				const offset = allocate_stack_space(status, 8);
				status.stack_offsets!.set(node.name, offset);
				emit_init_value(node.value, nir_init, status);
				ensure_newline(status);
				emit_asm(status, `str x0, [x29, #${offset}]\n`);
			} else {
				emit_data(status, `${node.name}: .space 8\n.p2align 2\n`);
				emit_init_value(node.value, nir_init, status);
				ensure_newline(status);
				emit_asm(status, `adr x1, ${node.name}\n`);
				emit_asm(status, `str x0, [x1]\n`);
			}
		} else {
			// A NESTED array with no (or a non-call) initializer: an 8-byte
			// pointer slot holding the heap outer-buffer pointer (null when
			// there is no initializer at all). Registered so auto-destroy
			// runs the recursive row walk.
			if (node.type.elem) {
				if (!status.heap_array_vars) status.heap_array_vars = new Set();
				if (!node.transferred_to_outer) {
					status.heap_array_vars.add(node.name);
					if (!status.heap_nested_array_types) status.heap_nested_array_types = new Map();
					status.heap_nested_array_types.set(node.name, node.type);
				}
				if (status.function_return_label) {
					const offset = allocate_stack_space(status, 8);
					status.stack_offsets!.set(node.name, offset);
					if (node.value) {
						emit_init_value(node.value, nir_init, status);
					} else {
						emit_asm(status, `mov x0, #0\n`);
					}
					ensure_newline(status);
					emit_asm(status, `str x0, [x29, #${offset}]\n`);
				} else {
					emit_data(status, `${node.name}: .space 8\n.p2align 2\n`);
					if (node.value) {
						emit_init_value(node.value, nir_init, status);
						ensure_newline(status);
						emit_asm(status, `adr x1, ${node.name}\n`);
						emit_asm(status, `str x0, [x1]\n`);
					}
				}
				check_heap();
				return;
			}
			const array_length = node.type.length ? parseInt((node.type.length as ValueNode).value) : 0;
			// A value-struct element (a nullable-element wrapper slot, say)
			// is the struct's full width, not one word.
			const value_struct_elem = status.structs.find(
				(s) => s.name === node.type.name && !s.is_simple_type && !s.is_class && !s.is_generic,
			);
			const elem_size = value_struct_elem ? get_struct_size(node.type.name, status) : size;
			const array_size = elem_size * array_length;
			// A binding initialized from another array is filled at run time
			// (below), so it needs writable frame storage even when `const`.
			const filled_from_array = node.value?.node_type === "value";
			if (status.function_return_label && (node.declaration === "var" || filled_from_array)) {
				const offset = alloc_array_with_prefix(status, array_length, elem_size);
				status.stack_offsets!.set(node.name, offset);
				// No initializer (`var int[3] a`): the elements start zeroed,
				// as in C and JS (the frame slot otherwise holds stale stack).
				if (!node.value) {
					emit_zero_frame_bytes(status, offset, array_size);
					// String slots own what `set` stores: free them at scope
					// exit like a literal-initialized array's (negative = inline;
					// a still-empty slot is null and skipped).
					if (node.type.name === "string" && !node.type.is_view) {
						if (!status.heap_string_arrays) status.heap_string_arrays = new Map();
						status.heap_string_arrays.set(node.name, -array_length);
					}
				}
			} else if (status.function_return_label) {
				emit_data(status, `.quad ${array_length}\n`);
				emit_data(status, `${node.name}: .space ${array_size}\n.p2align 2\n`);
			} else {
				emit_asm(status, `.quad ${array_length}\n`);
				emit_asm(status, `${node.name}: .space ${array_size}\n.p2align 2\n`);
			}
			// Initialized from another fixed array (`const m = mv a`): the
			// new binding has its own storage, so carry the elements over.
			if (
				status.function_return_label &&
				node.value?.node_type === "value" &&
				array_size > 0 &&
				!status.heap_array_vars?.has((node.value as ValueNode).value) &&
				type_from_value_node(node.value)?.is_array &&
				!!type_from_value_node(node.value)?.length
			) {
				const source = (node.value as ValueNode).value;
				// An array parameter holds the caller's element pointer, in
				// its register or spilled to its slot.
				const source_reg = status.function_param_regs?.get(source);
				const source_is_param = !!status.function_array_params?.has(source);
				if (source_reg) {
					emit_asm(status, `mov x1, ${source_reg}\n`);
				} else if (source_is_param) {
					emit_var_load(status, "x1", source, 8);
				} else {
					emit_var_address(status, "x1", source);
				}
				emit_var_address(status, "x0", node.name);
				emit_asm(status, `mov x2, #${array_size}\n`);
				emit_asm(status, `bl _memcpy\n`);
			}
		}
	} else if (struct_type) {
		if (node.type.is_ref) {
			if (status.function_return_label) {
				const offset = allocate_stack_space(status, 8);
				status.stack_offsets!.set(node.name, offset);
			} else {
				emit_data(status, `${node.name}: .space 8\n`);
			}
			if (node.value) {
				// An ELEMENT SLOT LOAD (docs/HANDLERS.md Stage 4 — `ref T x =
				// list.at(i)`, rewritten to `slot_ptr(i)` by the checker)
				// RETURNS the slot pointer: it IS the alias value. Emit the
				// call bare — a struct-typed init would deref-copy *x0, and
				// the borrow must name the slot, not a snapshot of it.
				const init_is_slot_load =
					node.value.node_type === "access" &&
					((node.value as AccessNode).access as AccessFunctionCallNode).is_element_slot_load ===
						true;
				if (node.value.node_type === "value" && !init_is_slot_load) {
					const src_name = (node.value as ValueNode).value;
					emit_var_address(status, "x0", src_name);
				} else if (init_is_slot_load) {
					build_node(node.value, status);
					ensure_newline(status);
				} else {
					emit_init_value(node.value, nir_init, status);
					ensure_newline(status);
				}
				emit_var_store(status, "x0", node.name, 8);
			}
			if (!status.function_ref_params) status.function_ref_params = new Set();
			status.function_ref_params.add(node.name);
		} else if (struct_type.is_class) {
			// A root-scope class global's initializer runs as main's prologue
			// (module_init_statements), but its STORAGE is a module-scope data
			// symbol: every other function loads it via emit_var_load's `adr`
			// symbol fallback, and a main frame slot left those references
			// undefined at link time (BUGS.md #5). Storage follows the
			// declaration's scope, not the prologue's build context.
			if (status.function_return_label && !node.is_module_init) {
				const offset = allocate_stack_space(status, 8);
				status.stack_offsets!.set(node.name, offset);
			} else if (node.is_module_init) {
				// Writable storage: the prologue STORES the fresh instance's
				// pointer into the symbol (and reassignments may too), and the
				// aarch64 output is one __TEXT stream where stores fault. Switch
				// to __DATA for the symbol and back — the same pattern the
				// vtable emission in build.ts uses.
				emit_data(status, ".data\n");
				emit_data(status, `${node.name}: .space 8\n.p2align 3\n`);
				emit_data(status, ".text\n");
			} else {
				emit_data(status, `${node.name}: .space 8\n`);
			}
			if (!status.function_ref_params) status.function_ref_params = new Set();
			status.function_ref_params.add(node.name);
			if (node.value && node.value.node_type === "func_call") {
				const func_call = node.value as FunctionCallNode;
				const is_constructor =
					!builds_as_call(func_call) &&
					status.structs.find((s) => s.name === func_call.name && !s.is_simple_type);
				if (is_constructor) {
					// BUGS.md #10: resolve the MONO name (`Box<Node>` →
					// `Box_Node`) before sizing — the bare generic's layout
					// sizes a `T` field as one word, under-allocating the
					// wrapper and corrupting the heap on the field destroy.
					const mono_ctor_name = mono_type_name(node.type);
					const struct_size = get_struct_size(mono_ctor_name, status);
					emit_asm(status, `mov x0, #${struct_size}\n`);
					emit_malloc(status);
					// STRUCT_PLAN_3 Box elision: `Box<T>(T(...))` constructs the
					// wrapped value DIRECTLY into the box slot (vt-slot zero,
					// inner `_init` against `box + __value`) — no stack temp, no
					// `_init` memcpy of the intermediate.
					const box_inner = box_ctor_direct_ctor_arg(func_call, status.structs);
					const box_call = box_inner ? undefined : box_ctor_direct_call_arg(func_call);
					if ((box_inner || box_call) && get_field_offset(func_call.name, "__value", status) > 0) {
						// x0 still holds the fresh pointer. (A headerless
						// wrapper has no vt slot to zero.)
						emit_asm(status, `str xzr, [x0]\n`);
					}
					// Anchor the instance so it's freed at scope exit. For
					// argument temporaries (_param_N) passed via `mv`, the
					// callee takes ownership and mark_moved_if_struct adds
					// them to status.moved — the cleanup paths (both decl
					// and heap_slots) skip moved vars, so no double-free.
					anchor_heap_pointer(status, node.name, undefined, node.type.is_nullable);
					if (node.is_module_init) {
						emit_var_store(status, "x0", node.name, 8);
					} else {
						emit_asm(status, `str x0, [x29, #${status.stack_offsets!.get(node.name)}]\n`);
					}
					const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
					if (box_inner) {
						const outgoing = build_constructor_params(box_inner, param_regs, status);
						emit_var_load(status, "x0", node.name, 8);
						const value_offset = get_field_offset(func_call.name, "__value", status);
						if (value_offset > 0) emit_asm(status, `add x0, x0, #${value_offset}\n`);
						emit_asm(status, `bl ${box_inner.mangled_name ?? `${box_inner.name}_init`}\n`);
						if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
						if (box_inner.move_param_indices?.length) {
							for (const idx of box_inner.move_param_indices) {
								mark_moved_arg(box_inner, idx, status);
							}
						}
						build_swap_params(box_inner, status);
					} else if (box_call) {
						// `Box<T>(make_t(...))`: the call's result builds in the slot.
						emit_var_load(status, "x0", node.name, 8);
						emit_box_call_in_place(func_call.name, box_call, status);
					} else {
						const outgoing = build_constructor_params(func_call, param_regs, status);
						emit_var_load(status, "x0", node.name, 8);
						emit_asm(status, `bl ${func_call.mangled_name ?? `${func_call.name}_init`}\n`);
						if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
						if (func_call.move_param_indices?.length) {
							for (const idx of func_call.move_param_indices) {
								mark_moved_arg(func_call, idx, status);
								// STRUCT_PLAN_3 B2: a `Box<T>(mv x)` construction
								// SHALLOW-copies x — ownership of the pointee's
								// state moves with the bytes. The donor's string
								// records must drop here: the scope-exit
								// release-before-moved-check would free what the
								// box now owns.
								if (is_box_type(func_call.name, status.structs)) {
									const donor = func_call.params[idx];
									if (donor.node_type === "value") {
										clear_heap_string_fields(status, (donor as ValueNode).value);
									}
								}
							}
						}
						build_swap_params(func_call, status);
					}
				} else {
					emit_init_value(func_call, nir_init, status);
					ensure_newline(status);
					emit_var_store(status, "x0", node.name, 8);
					// A free function (non-constructor) returning a class hands the
					// caller a fresh owned instance (e.g. VStack/HStack/Grid/ZStack
					// → Container). Force the heap flag so `check_heap` anchors the
					// result for scope-exit cleanup. Without this, a forward-
					// referenced library factory leaks: main is built before the
					// library, so the callee isn't in `heap_returning_functions` at
					// the call site and `last_result_is_heap` stays false. A free-
					// function call returning a class is always an owned result, so
					// anchoring unconditionally here is sound (user-space factories
					// already set the flag, so this only changes the forward-ref
					// case — no double-anchor).
					// EXCEPT a scan-detected borrow-returning function
					// (`box_at` handing back a container element): its result is
					// owned by the callee's receiver and must NOT be anchored —
					// the owner's destroy reclaims it.
					if (!call_returns_borrow(func_call)) {
						status.last_result_is_heap = true;
						check_heap();
					}
				}
			} else if (node.value) {
				const branching =
					node.value.node_type === "match" ||
					node.value.node_type === "if" ||
					node.value.node_type === "switch";
				if (node.value.node_type === "value") {
					const src_name = (node.value as ValueNode).value;
					emit_var_load(status, "x0", src_name, 8);
				} else if (branching && status.stack_offsets?.has(node.name)) {
					// A branching initializer joins through the return_assign
					// slot: each arm stores its pointer there. The x0 left
					// after the join is the match epilogue's scratch (a
					// payload-free walk), not the arm's value.
					emit_var_store(status, "xzr", node.name, 8);
					const old_return_assign = status.return_assign;
					const old_return_assign_size = status.return_assign_size;
					const old_return_assign_struct_size = status.return_assign_struct_size;
					status.return_assign = node.name;
					status.return_assign_size = 8;
					status.return_assign_struct_size = undefined;
					emit_init_value(node.value, nir_init, status);
					ensure_newline(status);
					status.return_assign = old_return_assign;
					status.return_assign_size = old_return_assign_size;
					status.return_assign_struct_size = old_return_assign_struct_size;
					emit_var_load(status, "x0", node.name, 8);
					// Every arm a fresh instance (a call, a `mv out` method, a
					// payload moved out of the scrutinee): this binding owns it.
					const arms = collect_expression_branch_values(node.value);
					const fresh = (arm: any): boolean =>
						(arm?.node_type === "func_call" && !call_returns_borrow(arm)) ||
						(arm?.node_type === "access" &&
							arm.access?.node_type === "access_func" &&
							!!arm.access.owned_return) ||
						arm?.is_case_move === true ||
						// A nested join (try/catch's flat error arms lower to an
						// inner match over the error): fresh when all its arms are.
						(["match", "if", "switch"].includes(arm?.node_type) &&
							collect_expression_branch_values(arm).length > 0 &&
							collect_expression_branch_values(arm).every(fresh));
					if (arms.length > 0 && arms.every(fresh)) anchor_heap_pointer(status, node.name);
				} else {
					emit_init_value(node.value, nir_init, status);
					ensure_newline(status);
				}
				// A `mv out` method (e.g. List.pop) transfers ownership of its
				// result to this variable — anchor it so it's freed at scope
				// exit, otherwise the relinquished instance leaks.
				if (
					node.value.node_type === "access" &&
					(node.value as AccessNode).access.node_type === "access_func" &&
					((node.value as AccessNode).access as AccessFunctionCallNode).owned_return
				) {
					anchor_heap_pointer(status, node.name);
				}
				// `f() !! fallback` with a PRODUCER on both arms (a call or a
				// `mv out` method — the ok payload moves out) yields a fresh instance
				// either way: this binding owns it. A variable on either arm
				// would alias its owner, so those stay unanchored.
				if (node.value.node_type === "op" && (node.value as OperationNode).op === "!!") {
					const op = node.value as OperationNode;
					const is_producer = (arm: BaseNode | undefined): boolean =>
						arm?.node_type === "func_call" ||
						(arm?.node_type === "access" &&
							(arm as AccessNode).access.node_type === "access_func" &&
							!!((arm as AccessNode).access as AccessFunctionCallNode).owned_return);
					// The lowered unchecked unwrap (`!! break` / `!! return`, a
					// channel for-of) reads a hidden temp initialized from a call.
					const unchecked_fresh = !!op.unchecked_ok && !!op.unchecked_from_call;
					if (unchecked_fresh || (is_producer(op.left_value) && is_producer(op.right_value))) {
						anchor_heap_pointer(status, node.name);
					}
				}
				// A captured `spawn` expression allocates a Task on the heap;
				// anchor it so it's freed at scope exit. (Statement-form
				// spawns never reach a declaration.)
				if (node.value.node_type === "spawn") {
					anchor_heap_pointer(status, node.name);
				}
				emit_var_store(status, "x0", node.name, 8);
			}
		} else {
			// Struct declaration
			const nullable_struct = is_nullable_struct_type(node.type, status);
			const struct_size = get_struct_size(resolved_struct_name, status);
			const total_size = nullable_struct ? struct_size + 8 : struct_size;
			if (status.function_return_label && !node.is_module_init) {
				const offset = allocate_stack_space(status, total_size);
				status.stack_offsets!.set(node.name, offset);
				if (nullable_struct) {
					status.stack_offsets!.set(has_flag_name(node.name), offset + struct_size);
				}
				// An owning `mv` value-struct local carries a runtime "moved"
				// flag (0 = owns, 1 = moved out). A CONDITIONAL move (one
				// inside a branch/loop) leaves the local owning its value on
				// the not-taken path, so the scope-exit / return destroy is
				// guarded on this flag (see mv_owns_flag) — otherwise that
				// path leaked the struct's string fields (the
				// `#init`-strdup'd default). Only frame locals get one.
				if (
					struct_type?.is_owning === true &&
					!nullable_struct &&
					!struct_type.name.startsWith("_Tuple_") &&
					!struct_type.name.startsWith("_Anon_") &&
					struct_needs_destroy(struct_type, status)
				) {
					const owns_flag_offset = allocate_stack_space(status, 8, 8);
					emit_asm(status, `str xzr, [x29, #${owns_flag_offset}]\n`);
					if (!status.mv_owns_flag) status.mv_owns_flag = new Map();
					status.mv_owns_flag.set(node.name, owns_flag_offset);
				}
			} else if (node.is_module_init) {
				// STRUCT_PLAN_3 Phase R tranche 3: a mv-struct GLOBAL's
				// prologue runs in main, but its storage is a module-scope
				// data symbol — the same shape as the class arm above
				// (BUGS.md #5): every other function loads it via the `adr`
				// symbol fallback, and a main frame slot left those
				// references undefined at link time. Storage follows the
				// declaration's scope, not the prologue's build context.
				emit_data(status, ".data\n");
				emit_data(status, `.p2align 3\n${node.name}: .space ${struct_size}\n`);
				// The flag has a label of its own: any function can name it.
				if (nullable_struct) emit_data(status, `${has_flag_name(node.name)}: .quad 0\n`);
				emit_data(status, ".text\n");
			} else {
				const writable = nullable_struct && node.declaration !== "const";
				if (writable) emit_data(status, ".data\n.p2align 3\n");
				emit_data(status, `${node.name}: .space ${struct_size}\n`);
				if (nullable_struct) emit_data(status, `${has_flag_name(node.name)}: .quad 0\n`);
				if (writable) emit_data(status, ".text\n");
			}
			// Initialize the companion flag for a nullable struct local:
			// 0 for null/unset, 1 when a real value is assigned below — EXCEPT
			// when the value comes from a function call returning a nullable
			// struct: the callee writes both the struct value AND the flag through
			// the sret buffer (x8 = &local), so hardcoding `1` here would clobber
			// the real null/non-null bit the callee wrote.
			if (nullable_struct) {
				const is_null_init =
					!node.value ||
					(node.value.node_type === "value" && (node.value as ValueNode).value === "null");
				const value_is_nullable_call =
					!!node.value &&
					node.value.node_type === "func_call" &&
					is_nullable_struct_type((node.value as FunctionCallNode).type, status);
				// A nullable-struct METHOD call (`xs.at_or_null(i)`) returns
				// through a scratch sret buffer whose trailing word is the
				// flag: the copy below carries it over.
				const value_is_nullable_method_call =
					!!node.value &&
					node.value.node_type === "access" &&
					is_nullable_struct_type(call_result_type(node.value), status);
				const flag_name = has_flag_name(node.name);
				if (status.function_return_label) {
					emit_var_store(status, "xzr", flag_name, 8);
					// Skip the hardcoded `1` for nullable-call initializers — the
					// callee writes the real flag through the sret buffer.
					const value_has_flag =
						!!node.value &&
						!is_null_init &&
						(node.value.node_type === "value" ||
							(node.value.node_type === "access" &&
								(node.value as AccessNode).access.node_type === "access_field")) &&
						is_nullable_struct_type(type_from_value_node(node.value), status);
					if (value_has_flag) {
						// A nullable struct FIELD or variable read (`const b =
						// h.value`, `const b = mv a`): the flag is its own
						// `_has` word, not `1`.
						load_nullable_has(node.value!, "x9", status);
						ensure_newline(status);
						emit_var_store(status, "x9", flag_name, 8);
					} else if (!is_null_init && !value_is_nullable_call && !value_is_nullable_method_call) {
						emit_asm(status, `mov x9, #1\n`);
						emit_var_store(status, "x9", flag_name, 8);
					}
				}
				// For a null initializer, the flag is 0 and there's no value to
				// copy — skip the generic struct-value copy path below (it would
				// try to copy bytes from the `null` literal).
				if (is_null_init) {
					return;
				}
				// A nullable CHAIN initializer (`var h? = mk()?.field`): the
				// chain lowerer writes the guarded value (or the null flag)
				// straight into the local's combined slot.
				if (node.value && has_null_chain_a64(node.value)) {
					emit_null_chain_value_a64(node.value as NullAccessNode, status, {
						kind: "local",
						name: node.name,
					});
					return;
				}
			}
			if (node.value && node.value.node_type === "func_call") {
				const func_call = node.value as FunctionCallNode;
				const is_constructor =
					!builds_as_call(func_call) &&
					status.structs.find((s) => s.name === func_call.name && !s.is_simple_type);
				if (is_constructor) {
					// Evaluate params into x1-x7 first (before setting x0)
					const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
					const outgoing = build_constructor_params(func_call, param_regs, status);
					// Pass declaration address in x0
					emit_var_address(status, "x0", node.name);
					emit_asm(status, `bl ${func_call.mangled_name ?? `${func_call.name}_init`}\n`);
					if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
					if (func_call.move_param_indices?.length) {
						for (const idx of func_call.move_param_indices) {
							mark_moved_arg(func_call, idx, status);
							// STRUCT_PLAN_3 B2: a `Box<T>(mv x)` construction
							// SHALLOW-copies x — ownership of the pointee's
							// state moves with the bytes. The donor's string
							// records must drop here: the scope-exit
							// release-before-moved-check would free what the
							// box now owns.
							if (is_box_type(func_call.name, status.structs)) {
								const donor = func_call.params[idx];
								if (donor.node_type === "value") {
									clear_heap_string_fields(status, (donor as ValueNode).value);
								}
							}
						}
					}
					build_swap_params(func_call, status);
					// Record the string fields whose DEFAULT the constructor
					// evaluated fresh as a heap-mv expression: the struct
					// alone owns the buffer, so scope exit frees it and a
					// displaced store (the field overrides below, a later
					// reassignment) reclaims it via the record's old_was_heap.
					// MUST precede the overrides — their displaced-free keys on
					// the record.
					const ctor_struct = status.structs.find(
						(s) => s.name === func_call.name && !s.is_simple_type && !s.is_class,
					);
					if (ctor_struct) {
						record_ctor_heap_default_fields(node.name, ctor_struct, status, (seed) =>
							is_owned_heap_temp(seed, status),
						);
					}
				} else {
					const func_return_struct = status.structs.find(
						(s) =>
							s.name === (func_call.type?.name ?? func_call.name) &&
							!s.is_simple_type &&
							!s.is_class,
					);
					if (func_return_struct && status.function_return_label) {
						const old_buffer = status.struct_return_buffer;
						const old_buffer_var = status.struct_return_buffer_var;
						const old_preset = status.call_x8_preset;
						emit_var_address(status, "x8", node.name);
						status.struct_return_buffer_var = node.name;
						status.struct_return_buffer = "x8";
						status.call_x8_preset = true;
						emit_init_value(node.value, nir_init, status);
						status.struct_return_buffer = old_buffer;
						status.struct_return_buffer_var = old_buffer_var;
						status.call_x8_preset = old_preset;
						emit_var_address(status, "x0", node.name);
						// The callee's return-boundary normalization made the
						// returned struct uniformly heap-owned — record its
						// string fields so scope exit frees them (mirrors the
						// sret branch above).
						record_call_init_string_fields(node, status);
					} else {
						emit_init_value(node.value, nir_init, status);
						emit_var_store(status, "x0", node.name, struct_size);
					}
				}
			} else if (node.value) {
				// A branching initializer (`var q = match … -> Point(3,4)`)
				// joins through the return_assign slot: struct-valued arms
				// leave the value's ADDRESS in x0 and build_let_node
				// struct-copies it into the slot (the
				// return_assign_struct_size protocol). The copy fallback
				// below reads the POST-JOIN x0 — the match epilogue's
				// clobbered scratch — landing partial garbage.
				if (
					node.value.node_type === "match" ||
					node.value.node_type === "switch" ||
					node.value.node_type === "if"
				) {
					const old_return_assign = status.return_assign;
					const old_return_assign_size = status.return_assign_size;
					const old_return_assign_struct_size = status.return_assign_struct_size;
					const old_tuple_join = status.tuple_join_owned;
					if (owned_tuple_fields) {
						status.tuple_join_owned = {
							target: node.name,
							fields: owned_tuple_fields,
							struct: node.type.name,
						};
					}
					status.return_assign = node.name;
					status.return_assign_size = struct_size;
					status.return_assign_struct_size = struct_size;
					emit_init_value(node.value, nir_init, status);
					status.tuple_join_owned = old_tuple_join;
					status.return_assign = old_return_assign;
					status.return_assign_size = old_return_assign_size;
					status.return_assign_struct_size = old_return_assign_struct_size;
					return;
				}
				// The method that makes the value wrote it straight to the local.
				let in_place = false;
				if (node.value.node_type === "value") {
					const src_name = (node.value as ValueNode).value;
					emit_var_address(status, "x1", src_name);
				} else {
					// For a struct-typed source (e.g. a field access `self.funds`),
					// copy from the source's ADDRESS, not its value — build_node
					// would load the first word. emit_address_of yields the lvalue
					// address for accesses; other struct expressions build to an
					// address in x0 already.
					const src_is_struct = is_struct_type_node(node.value, status);
					if (src_is_struct && node.value.node_type === "access") {
						const old_slot = status.method_result_slot;
						const slot = method_result_slot(node, nullable_struct, status);
						status.method_result_slot = slot;
						emit_address_of(node.value, status);
						status.method_result_slot = old_slot;
						in_place = !!slot?.used;
					} else if (src_is_struct) {
						get_source_address(node.value, status, nir_init);
					} else {
						emit_init_value(node.value, nir_init, status);
					}
					ensure_newline(status);
					if (!in_place) emit_asm(status, `mov x1, x0\n`);
				}
				if (!in_place) emit_var_address(status, "x2", node.name);
				// A nullable-struct method call's sret scratch ends with the
				// flag word: copy it into the local's `_has` slot too.
				const copies_flag =
					nullable_struct &&
					node.value.node_type === "access" &&
					is_nullable_struct_type(call_result_type(node.value), status);
				const words = Math.ceil((struct_size + (copies_flag ? 8 : 0)) / 8);
				for (let i = 0; i < words && !in_place; i++) {
					emit_asm(status, `ldr x3, [x1, #${i * 8}]\n`);
					emit_asm(status, `str x3, [x2, #${i * 8}]\n`);
				}
				// STRUCT_PLAN_3 B1 cutover: an OWNING-struct binding whose
				// initializer is a container BORROW accessor (`var p =
				// people.at(i)` — at/first/slice/load) aliases the slot's
				// bytes; the binding's scope-exit destroy frees its string
				// fields UNCONDITIONALLY now, so strdup them here — the
				// binding owns independent copies and the slot keeps its own.
				// (Expression-temp consumers — `people.at(i).name` — are not
				// bindings: they keep the alias and reclaim nothing, the
				// pre-B1 convention.) Mirrors the C backend's declaration
				// path.
				{
					const binding_struct = status.structs.find(
						(s) => s.name === resolved_struct_name && !s.is_simple_type && !s.is_class,
					);
					const init_access =
						node.value?.node_type === "access"
							? ((node.value as AccessNode).access as { node_type?: string; name?: string })
							: undefined;
					const is_borrow_accessor_init =
						init_access?.node_type === "access_func" && call_returns_borrow(node.value);
					// A compiler-hoisted `_recv_N` carrier (the checker's
					// receiver hoist for `xs.at(i).text`) is an EXPRESSION-TEMP
					// consumer, not a binding: it keeps the alias and reclaims
					// nothing (the pre-B1 convention) — strdup'ing here would
					// hand the carrier copies whose scope-exit destroy frees
					// them while a view-return of the field is still in flight.
					// Stamp the carrier so the destroy walks skip it (see
					// is_field_struct_borrow).
					const is_compiler_carrier = is_compiler_temp_name(node.name);
					// The `List<Own>.at()` pure borrow skips the strdup repair:
					// its scope-exit destroy is suppressed, so privatized string
					// copies would have nothing to free them (a per-binding
					// leak) — the fields alias the slot, which owns them.
					const pure_borrow_init =
						is_borrow_accessor_init && is_pure_borrow_element_load(node, status);
					if (
						binding_struct &&
						owns_strings_uniformly(binding_struct) &&
						is_borrow_accessor_init &&
						!pure_borrow_init
					) {
						if (is_compiler_carrier) {
							(node as unknown as { borrow_accessor_carrier?: boolean }).borrow_accessor_carrier =
								true;
						} else {
							// A nullable binding (`at_or_null`) holds stale bytes
							// when null: detach only when its flag is set.
							const flag_slot = nullable_struct
								? status.stack_offsets!.get(has_flag_name(node.name))
								: undefined;
							const skip =
								flag_slot !== undefined && flag_slot >= 0
									? `.Lskip_borrow_strdup_${(status.label_counter = (status.label_counter ?? 0) + 1)}`
									: undefined;
							if (skip) {
								emit_asm(status, `ldr x9, [x29, #${flag_slot}]\n`);
								emit_asm(status, `cbz x9, ${skip}\n`);
							}
							emit_var_address(status, "x2", node.name);
							emit_owning_field_strdups_at(status, binding_struct.name, "x2");
							if (skip) emit_asm(status, `${skip}:\n`);
						}
					}
					// A func-typed field of a BORROW-accessor binding shares the
					// descriptor with the stored original (only the string
					// fields detach above) — mark the local so its scope-exit
					// func-field dispose is skipped (the free would dangle the
					// container's binding; see emit_field_destroys' func arm).
					if (binding_struct && is_borrow_accessor_init && !is_compiler_carrier) {
						if (!status.func_field_borrow_decls) status.func_field_borrow_decls = new Set();
						status.func_field_borrow_decls.add(node.name);
					}
				}
				// `var X b = mv a`: the bytes are copied into b, then the source is
				// marked moved so it is not destroyed at scope exit (b is now the sole
				// owner). Without this, both a and b would free the same backing data.
				// A base-bearing ANON literal with a `mv` base (`[ .. mv y, f = v
				// ]`) transfers the same way: the base's bytes landed in the
				// destination, so the donor's scope-exit destroy must not free them.
				if (node.value.is_moved) {
					mark_moved_if_struct(node.value, status);
				} else if (node.value.node_type === "anon_struct") {
					const lit_base = (node.value as AnonStructNode).base;
					if (lit_base && (lit_base as ValueNode).is_moved) {
						mark_moved_if_struct(lit_base, status);
						const lit_donor = (lit_base as ValueNode).value;
						if (lit_donor) clear_heap_string_fields(status, lit_donor);
					}
				}
				// `var X b = mv obj.field swap <rep>`: the field's bytes were copied
				// into b above; now struct-copy the replacement back into the moved-out
				// field to revalidate it (so the owner never destroys a moved field).
				if (node.swap && node.value.node_type === "access") {
					const access = node.value as AccessNode;
					emit_swap_value(node.swap, nir_swap, status);
					emit_asm(status, `str x0, [sp, #-16]!\n`);
					emit_address_of(access.target, status);
					ensure_newline(status);
					emit_asm(status, `ldr x1, [sp], #16\n`);
					const field_name = (access.access as AccessFieldNode).name;
					const target_type = type_from_value_node(access.target);
					// Resolve through the receiver struct's field list: inside a
					// monomorphized generic method the AccessFieldNode's cached
					// `type` can still name the generic template, whose size
					// lookup is wrong (a 24-byte Buffer copied as one 8-byte
					// word). The mono struct's fields carry `Buffer_int`.
					const target_struct = target_type.name
						? status.structs.find((s) => s.name === target_type.name)
						: undefined;
					const field_type =
						target_struct?.fields.find((f) => f.name === field_name)?.type ??
						type_from_value_node(access.access);
					const offset = get_field_offset(target_type.name, field_name, status);
					const field_size = get_struct_size(field_type.name, status);
					emit_struct_copy("x1", "x0", offset, field_size, status);
				}
				// A value struct with string fields, initialized from a CALL: the
				// callee's return-boundary normalization made the struct
				// UNIFORMLY heap-owned, so record every string field —
				// release_heap_string_fields frees them at scope exit, and a
				// later `b.field = …` write sees old_was_heap and reclaims the
				// displaced buffer. (Constructor and mv inits are NOT
				// recorded.)
				record_call_init_string_fields(node, status);
			}
		}
	} else if (node.value) {
		if (node.value.node_type === "op" && (node.value as OperationNode).type?.name === "string") {
			const op = node.value as OperationNode;
			const str_result = resolve_string_op(op, status);
			if (str_result !== null && status.force_heap_strings?.has(node.name)) {
				// Heap-forced (e.g. a `ref self` method like string.set writes
				// through this var): the folded literal would land in
				// read-only data — strdup it into an owned stack slot instead.
				const offset = allocate_stack_space(status, 16);
				status.stack_offsets!.set(node.name, offset);
				const label = `_str_fold_${decl_const_counter++}`;
				register_static_literal(status, label, str_result);
				emit_asm(status, `adr x0, ${label}\n`);
				emit_strdup_literal(status, string_literal_length(str_result));
				emit_pair_store_x29(status, offset);
				mark_heap_string(status, node.name);
			} else if (str_result !== null) {
				if (!status.string_literal_lengths) status.string_literal_lengths = new Map();
				status.string_literal_lengths.set(node.name, string_literal_length(str_result));
				if (status.function_return_label) {
					// A label of its own per declaration: the variable's name
					// would collide with another function's (or scope's) fold of
					// the same name, and the later one would read the earlier
					// one's bytes.
					let label = folded_string_labels.get(node);
					if (!label) {
						label = `_str_fold_${decl_const_counter++}`;
						folded_string_labels.set(node, label);
						register_static_literal(status, label, str_result);
					}
					if (!status.string_literal_labels) status.string_literal_labels = new Map();
					status.string_literal_labels.set(node.name, label);
				} else if (status.string_literal_names?.has(node.name)) {
					// Already emitted: an unrolled loop builds the same
					// declaration once per copy, and the label is the same.
				} else {
					register_static_literal(status, node.name, str_result);
				}
				status.string_literal_names!.add(node.name);
			} else {
				emit_init_value(node.value, nir_init, status);
				ensure_newline(status);
				if (status.function_return_label) {
					const offset = allocate_stack_space(status, 16);
					status.stack_offsets!.set(node.name, offset);
					emit_pair_store_x29(status, offset);
				} else {
					emit_data(status, `${node.name}: .space 16\n`);
					emit_asm(status, `adr x1, ${node.name}\n`);
					emit_asm(status, `stp x0, x1, [x1]\n`);
				}
				check_heap();
			}
		} else if (node.value.node_type === "value") {
			const value_node = node.value as ValueNode;
			const raw = get_raw_value(value_node);
			const is_literal =
				/^(\+|-)?\d+(\.\d+)?$/.test(raw) ||
				raw.startsWith('"') ||
				raw === "true" ||
				raw === "false";
			// Inside a function body (incl. inlined bodies, which carry their
			// own return label) EVERY declaration gets a stack slot — a
			// literal-initialized `const` local lowered as a file-scope data
			// label named after the variable collides at assembly with
			// same-named locals in other functions (and with globals). Only
			// top-level declarations keep the file-scope label form.
			const use_stack = !!status.function_return_label;
			const is_heap_alias =
				node.type.name === "string" && !is_literal && status.heap_strings?.has(raw);
			if (use_stack) {
				const offset = declare_slot_offset(status, node.name, size);
				status.stack_offsets!.set(node.name, offset);
				// A `string` declaration initialized from a VIEW value
				// (`const string s = v`) materializes an OWNED heap copy
				// bounded by the view's len — never an alias of the source
				// buffer. The value build leaves the (ptr, len) pair in x0/x1;
				// copy it, store the owned result, and mark it for scope-exit
				// cleanup.
				if (
					node.type.name === "string" &&
					!node.type.is_view &&
					is_view_value(node.value, status)
				) {
					emit_view_string_arg(node.value, status);
					emit_view_materialize_owned(status);
					emit_pair_store_x29(status, offset);
					mark_heap_string(status, node.name);
					status.last_result_is_heap = false;
				} else if (is_heap_alias) {
					// The source string is heap-owned by another variable —
					// strdup an independent copy of the ptr half, then carry
					// the source's len word.
					const src_off0 = status.stack_offsets?.get(raw);
					// An EXPLICIT `var string b = mv a swap <repl>` is a
					// transfer with revalidation: the pair moves to `b` (no
					// strdup) and `a` is overwritten with the replacement.
					// Ownership follows: `b` owns the moved pair; `a` owns the
					// replacement only when it is itself a heap value.
					const explicit_move_swap =
						!!node.swap && (node.value as ValueNode).is_moved === true && src_off0 !== undefined;
					if (explicit_move_swap) {
						emit_pair_load_x29(status, src_off0!);
						emit_pair_store_x29(status, offset);
						status.heap_strings?.delete(raw);
						mark_heap_string(status, node.name);
						status.last_result_is_heap = false;
						emit_swap_value(node.swap!, nir_swap, status);
						emit_pair_store_x29(status, src_off0!);
						if (status.last_result_is_heap) mark_heap_string(status, raw);
					} else if (node.last_use_move && move_on_last_use_enabled() && src_off0 !== undefined) {
						emit_pair_load_x29(status, src_off0);
						emit_pair_store_x29(status, offset);
						status.heap_strings?.delete(raw);
						mark_heap_string(status, node.name);
					} else {
						emit_asm(status, `ldr x0, [x29, #${src_off0 ?? 0}]\n`);
						emit_asm(
							status,
							src_off0 !== undefined ? `ldr x1, [x29, #${src_off0 + 8}]\n` : `mov x1, #0\n`,
						);
						emit_strdup(status);
						if (src_off0 !== undefined) {
							emit_asm(status, `ldr x1, [x29, #${src_off0 + 8}]\n`);
						} else {
							emit_asm(status, `mov x1, #0\n`);
						}
						emit_pair_store_x29(status, offset);
						mark_heap_string(status, node.name);
					}
				} else if (!is_literal) {
					// Declaration destination hint (ASM_PLAN_2 tranche F): a
					// promoted scalar's initializer root op emits straight
					// into the target register. Callee-saved x23-x28 always;
					// the caller-saved ext pool (x12-x15) only when the
					// initializer itself is call-free. Unconsumed hints fall
					// back to the x0 writeback via emit_var_store.
					const decl_alloc = status.register_allocations?.get(node.name);
					if (decl_alloc && (/^x2[3-8]$/.test(decl_alloc) || /^x1[2-5]$/.test(decl_alloc))) {
						if (/^x2[3-8]$/.test(decl_alloc) || tree_is_call_free(node.value, status, new Set())) {
							status.int_dest_hint = decl_alloc;
						}
					}
					emit_init_value(node.value, nir_init, status);
					ensure_newline(status);
					status.int_dest_hint = undefined;
					if (size === 16 && node.type.name === "string") {
						// Fat string: the value build leaves the (ptr, len)
						// pair in x0/x1 — store both words. A FORCE-HEAP
						// receptacle must own heap on EVERY path (its
						// reassign/scope-exit frees are emitted
						// unconditionally — the force-heap scan saw a heap
						// assignment on some branch), so an init from a
						// source that is NOT itself recorded heap (a borrow:
						// a field read kept in a local, a param, a
						// view-derived pair) takes an owned copy here — the
						// same contract the literal branch below enforces.
						// Storing the raw alias left the scope-exit free
						// reclaiming the source's bytes (the allmark sanitize
						// `var stored = value` double free).
						// `null` is the one non-heap pair a force-heap slot may
						// legitimately hold (the scope-exit free(NULL) is a
						// no-op) — never strdup it.
						// So must a `var` read from a `ref string`: a store to the
						// `ref` frees the bytes it held.
						const copies_ref =
							node.declaration === "var" &&
							!node.type.is_ref &&
							!node.type.is_view &&
							(status.function_ref_params?.has(raw) ?? false);
						const force_heap_init =
							copies_ref ||
							((status.force_heap_strings?.has(node.name) ?? false) && raw !== "null");
						if (force_heap_init) {
							emit_strdup_string(status);
						}
						emit_pair_store_x29(status, offset);
						if (force_heap_init) {
							mark_heap_string(status, node.name);
						} else {
							// The raw alias store: the slot holds bytes nobody
							// owns (a borrow) — same runtime owns-flag as the
							// literal arm above.
							alloc_string_owns_flag(status, node.name);
						}
					} else {
						// Whole-function-promoted scalars live in a
						// callee-saved register — the declaration must
						// initialize the register, not the (dead) slot.
						emit_var_store(status, "x0", node.name, size);
					}
				} else if (is_float_type(node.type.name)) {
					const label = `_float_const_${decl_const_counter++}`;
					emit_data(status, `${label}: .double ${raw}\n.p2align 2\n`);
					emit_asm(status, `adr x0, ${label}\n`);
					emit_asm(status, `ldr d0, [x0]\n`);
					// Reg-aware: a whole-function-promoted float lives in a
					// callee-saved d-register, not the slot.
					emit_var_store(status, "d0", node.name, size);
				} else if (node.type.name === "string" && raw.startsWith('"')) {
					const lit_len = string_literal_length(raw);
					if (status.force_heap_strings?.has(node.name)) {
						const label = `_str_init_${decl_const_counter++}`;
						register_static_literal(status, label, raw);
						emit_asm(status, `adr x0, ${label}\n`);
						emit_strdup_literal(status, lit_len);
						emit_pair_store_x29(status, offset);
						mark_heap_string(status, node.name);
					} else {
						const label = `_str_init_${decl_const_counter++}`;
						register_static_literal(status, label, raw);
						emit_asm(status, `adr x0, ${label}\n`);
						emit_asm(status, `mov x1, #${lit_len}\n`);
						emit_pair_store_x29(status, offset);
						// The slot holds the RODATA pair (nothing owns it) until
						// a store re-owns it — give the runtime owns-flag its
						// zero so a ref-call capture can tell the first
						// iteration's displaced pair (rodata — don't free) from
						// later iterations' heap pairs (the loop-displaced
						// rodata leak).
						alloc_string_owns_flag(status, node.name);
					}
				} else {
					emit_int_immediate(status, raw);
					// Reg-aware: a whole-function-promoted scalar (int/bool/
					// char) is initialized in its callee-saved register; for
					// slot-resident vars this emits the same width-correct
					// strb/str/str store as before.
					emit_var_store(status, "x0", node.name, size);
				}
			} else {
				if (node.type.name === "string" && raw.startsWith('"')) {
					// (An unrolled copy rebuilds the same declaration: one label.)
					if (!status.string_literal_names?.has(node.name)) {
						register_static_literal(status, node.name, raw);
					}
					status.string_literal_names!.add(node.name);
					if (!status.string_literal_lengths) status.string_literal_lengths = new Map();
					status.string_literal_lengths.set(node.name, string_literal_length(raw));
				} else {
					emit_root_scalar(status, node, directive, raw, size);
				}
			}
		} else if (node.value.node_type === "array") {
			const array_values = node.value as ArrayValuesNode;
			const complex = has_complex_elements(array_values.values, status);
			if (complex) {
				const total_size = array_values.values.length * size;
				if (status.function_return_label) {
					const offset = alloc_array_with_prefix(status, array_values.values.length, size);
					status.stack_offsets!.set(node.name, offset);
					array_values.values.forEach((value, i) => {
						const slot_offset = offset + i * size;
						if (is_struct_constructor(value, status)) {
							emit_struct_constructor_to_slot(
								value as FunctionCallNode,
								emit_stack_slot_addr(slot_offset),
								status,
							);
						} else {
							const raw = resolve_static_value(value, status);
							if (raw !== null) {
								emit_int_immediate(status, raw);
								emit_asm(status, `str x0, [x29, #${slot_offset}]\n`);
							}
						}
					});
				} else {
					emit_data(status, `.quad ${array_values.values.length}\n`);
					emit_data(status, `${node.name}: .space ${total_size}\n.p2align 2\n`);
					array_values.values.forEach((value, i) => {
						if (is_struct_constructor(value, status)) {
							emit_global_slot_addr(status, node.name, i * size);
							emit_struct_constructor_to_slot(value as FunctionCallNode, "", status);
						} else {
							const raw = resolve_static_value(value, status);
							if (raw !== null) {
								emit_asm(status, `ldr x0, =${raw}\n`);
								emit_asm(status, `str x0, [${node.name} + ${i * size}]\n`);
							}
						}
					});
				}
			} else if (status.function_return_label) {
				const labels = emit_string_array_labels(array_values.values, status);
				if (needs_runtime_array_init(array_values.values, status)) {
					const offset = alloc_array_with_prefix(status, array_values.values.length, size);
					status.stack_offsets!.set(node.name, offset);
					array_values.values.forEach((value, i) => {
						const slot_offset = offset + i * size;
						const resolved = resolve_static_value(value, status);
						if (resolved !== null) {
							emit_string_array_element(status, resolved, labels, "x29", slot_offset);
						}
					});
				} else {
					emit_data(status, `${node.name}: ${directive} `);
					let first = true;
					array_values.values.forEach((value) => {
						const resolved = resolve_static_value(value, status);
						if (node.type.name === "string" && resolved !== null && resolved.startsWith('"')) {
							emit_string_data_row((text) => emit_data(status, text), resolved, labels, first);
						} else {
							if (!first) emit_data(status, ", ");
							emit_data(status, resolved !== null ? resolved : "0");
						}
						first = false;
					});
					emit_data(status, `\n.p2align 2\n`);
				}
				if (node.type.name === "string" && node.type.is_array) {
					if (!status.heap_string_arrays) status.heap_string_arrays = new Map();
					// Negative len = INLINE storage (the elements sit at the
					// var's frame offset); the destroy walk keys the shape on
					// the sign. Heap base-pointer arrays register positive.
					status.heap_string_arrays.set(node.name, -array_values.values.length);
					if (status.heap_cleanup_stack?.length) {
						status.heap_cleanup_stack[status.heap_cleanup_stack.length - 1].heap_strings.add(
							node.name,
						);
					}
				}
			} else {
				emit_asm(status, `.quad ${array_values.values.length}\n`);
				emit_asm(status, `${node.name}: ${directive} `);
				build_array_values_node(array_values, status);
				emit_asm(status, `\n.p2align 2\n`);
			}
		} else if (node.value.node_type === "range") {
			const range_len = compute_range_length(node.value as RangeNode);
			if (status.function_return_label) {
				// A function-local static array: its data label is renamed to
				// `<function>__<name>` (rename_local_data_labels), or two
				// functions with a local `const x = 1..4` would both define `x`.
				(status.local_data_labels ??= new Set()).add(node.name);
				const range_str = evaluate_range_static(node.value as RangeNode);
				if (range_str !== null) {
					emit_data(status, `.quad ${range_len}\n`);
					emit_data(status, `${node.name}: ${directive} ${range_str}\n.p2align 2\n`);
				} else {
					emit_data(status, `.quad ${range_len}\n`);
					emit_data(status, `${node.name}: ${directive} `);
					build_range_node(node.value as RangeNode, status);
					emit_data(status, `\n.p2align 2\n`);
				}
			} else {
				emit_asm(status, `.quad ${range_len}\n`);
				emit_asm(status, `${node.name}: ${directive} `);
				build_range_node(node.value as RangeNode, status);
				emit_asm(status, `\n.p2align 2\n`);
			}
		} else if (
			node.value.node_type === "if" ||
			node.value.node_type === "match" ||
			node.value.node_type === "switch"
		) {
			if (status.function_return_label) {
				const offset = declare_slot_offset(status, node.name, size);
				status.stack_offsets!.set(node.name, offset);
				// Zero the slot before the branches run: a `return` inside a
				// branch exits before the join is stored, and its cleanup
				// frees this variable (free(NULL) is the no-op it needs).
				for (let off = 0; off < size; off += 8) {
					emit_asm(status, `str xzr, [x29, #${offset + off}]\n`);
				}
			} else {
				emit_data(status, `${node.name}: .space ${size}\n`);
			}
			const old_return_assign = status.return_assign;
			const old_return_assign_size = status.return_assign_size;
			status.return_assign = node.name;
			status.return_assign_size = size;
			// Mixed string-join ownership normalization: when any branch
			// produces a fresh owned heap string (interpolation/concat/call),
			// mark the variable as a mv heap string so scope-exit
			// reclamation frees it, and flag the branch builds so every
			// non-owned branch value (a literal's rodata pointer, a borrow) is
			// strdup'd into an owned copy (build_let_node) — freeing a raw
			// rodata/borrow pointer at exit aborts. All-literal joins (no owned
			// branch) stay non-mv and are not freed, as before.
			const join_is_string =
				node.type.name === "string" && !node.type.is_view && !node.type.is_array;
			const any_branch_owned =
				join_is_string &&
				(collect_expression_branch_values(node.value).some((v) =>
					is_owned_string_branch_value(v, status),
				) ||
					// A match whose arms alias its scrutinee temp's payload
					// normalizes them at the arm (before the match-end frees)
					// — the join result is owned as-is.
					match_arms_alias_payload_yields(node.value));
			const old_join_owned = status.join_needs_owned_string;
			if (any_branch_owned) {
				status.join_needs_owned_string = true;
				mark_heap_string(status, node.name);
			}
			emit_init_value(node.value, nir_init, status);
			status.join_needs_owned_string = old_join_owned;
			status.return_assign = old_return_assign;
			status.return_assign_size = old_return_assign_size;
			check_heap();
		} else {
			if (status.function_return_label) {
				const offset = declare_slot_offset(status, node.name, size);
				status.stack_offsets!.set(node.name, offset);
			} else {
				// File scope: a compile-time-constant initializer folds straight
				// into the data directive. Without this, `pub const N = 3 + 4`
				// reserved zeroed storage and emitted its store as dead code
				// between functions (FOLLOWUP.md), so every read observed 0.
				const folded = fold_const_scalar(node.value, status, new Set());
				if (folded !== null) {
					emit_root_scalar(status, node, directive, String(folded), size);
					return;
				}
				emit_data(status, `${node.name}: .space ${size}\n`);
			}
			// A `string` declaration initialized from a VIEW value
			// (`const string s = v`, incl. a hoisted interpolation
			// `_param_N = v`) materializes an OWNED heap copy bounded by
			// the view's len — never an alias of the source buffer. The
			// value build leaves the (ptr, len) pair in x0/x1; copy it,
			// store the owned result, and mark it for scope-exit cleanup.
			if (node.type.name === "string" && !node.type.is_view && is_view_value(node.value, status)) {
				emit_view_string_arg(node.value, status);
				emit_view_materialize_owned(status);
				emit_var_store(status, "x0", node.name, size);
				mark_heap_string(status, node.name);
				status.last_result_is_heap = false;
				return;
			}
			// Borrow-INITIALIZED assignee that the force-heap scan proved will
			// later receive a heap value (`b = <borrow>` now, `b = t` somewhere
			// later): the reassign free and the scope-exit free are emitted
			// unconditionally, so `b` must own heap on EVERY path — strdup the
			// borrow into an owned copy at birth and register the cleanup.
			if (
				node.type.name === "string" &&
				!node.type.is_view &&
				!node.type.is_array &&
				size === 16 &&
				(is_string_borrow(node.value) || node.force_owned_string === true) &&
				!!status.force_heap_strings?.has(node.name)
			) {
				emit_init_value(node.value, nir_init, status);
				ensure_newline(status);
				emit_strdup_string(status);
				emit_var_store(status, "x0", node.name, size);
				mark_heap_string(status, node.name);
				status.last_result_is_heap = false;
				return;
			}
			// Float declaration fast path (ASM_PLAN_3): a promoted float
			// target initializes via the float expression tree / dest hint —
			// the declare-side analog of the assignment path's fast path.
			// Previously every promoted-float declaration round-tripped
			// d0 → x0 → dN (nbody's dx/dy/dz per inner iteration).
			const decl_float_alloc = status.register_allocations?.get(node.name);
			if (
				is_float_type(node.type.name) &&
				decl_float_alloc?.startsWith("d") &&
				decl_float_alloc !== "d0" &&
				decl_float_alloc !== "d1" &&
				decl_float_alloc !== "d2"
			) {
				status.last_result_is_heap = false;
				status.float_result_in_d0 = true;
				if (!tree_has_call(node.value, new Set(), status)) {
					const budget = { n: 14 - (status.slp_pair_vregs?.size ?? 0) };
					if (float_tree_ok(node.value, budget)) {
						status.float_result_in_d0 = false;
						build_float_tree(node.value, decl_float_alloc, { v: 0 }, status);
						ensure_newline(status);
						check_heap();
						return;
					}
				}
				// Destination hint: the initializer's root float op emits
				// straight into the target register. Unconsumed (leaf/call/
				// field-read inits) fall back — the value rides d0 (flag
				// cleared) or x0, mirrored from the assignment path.
				status.float_dest_hint = decl_float_alloc;
				emit_init_value(node.value, nir_init, status);
				ensure_newline(status);
				const hint_consumed = status.float_dest_hint === undefined;
				status.float_dest_hint = undefined;
				if (hint_consumed) {
					// The root op already wrote the target register.
				} else if (!status.float_result_in_d0) {
					emit_asm(status, `fmov ${decl_float_alloc}, d0\n`);
				} else {
					status.float_result_in_d0 = false;
					emit_asm(status, `fmov ${decl_float_alloc}, x0\n`);
				}
				check_heap();
				return;
			}
			// A `string` declaration initialized from a FIELD read
			// (`var value = attr.value`): the raw pair aliases the field's
			// storage. Whether the binding ends up heap-owned here depends on
			// the STALE `last_result_is_heap` flag — whatever the PREVIOUS
			// statement left behind (a call, a concat). A stale-true mark
			// frees the field's pointer at this scope's exit while the
			// field's owner also reclaims it (the displaced container-field
			// destroy, `replace_T`, arena teardown) — a double free (the
			// allmark sanitize crash). A field read is a BORROW, never
			// heap-owned: clear the stale flag so check_heap marks nothing
			// (the contract the C backend encodes — its field-read locals are
			// never recorded — and field_borrow_local.test.ts pins:
			// borrow-only, string returns of it are dup'd at the return
			// boundary).
			const decl_string_field_read =
				node.type.name === "string" &&
				!node.type.is_view &&
				!node.type.is_array &&
				size === 16 &&
				node.value.node_type === "access" &&
				(node.value as AccessNode).access.node_type === "access_field";
			// An EXPLICIT `var s = mv p.name swap <repl>` (D3 mv-out):
			// the binding takes the field's pair and OWNS it (scope exit
			// frees it), and the field is revalidated by writing a heap-owned
			// replacement — the mv struct's destroy frees its string
			// fields unconditionally, so a raw rodata replacement would be a
			// stale free while the moved pair leaks. Mirrors the C backend's
			// declaration swap.
			// Only a `mv` struct's string fields are uniformly heap and
			// freed by its destroy. A tuple/anon temp's fields stay
			// record/binding-based (the dedicated paths above own them), so
			// the swap handling must not fire for them.
			const decl_string_move_swap_owner =
				node.value.node_type === "access"
					? type_from_value_node((node.value as AccessNode).target)
					: undefined;
			const decl_string_move_swap_owner_struct = decl_string_move_swap_owner?.name
				? status.structs.find(
						(s) => s.name === decl_string_move_swap_owner.name && !s.is_simple_type,
					)
				: undefined;
			const decl_string_move_swap =
				decl_string_field_read &&
				!!node.swap &&
				(node.value as ValueNode).is_moved === true &&
				!!decl_string_move_swap_owner_struct &&
				owns_strings_uniformly(decl_string_move_swap_owner_struct);
			if (decl_string_move_swap) {
				emit_init_value(node.value, nir_init, status);
				emit_var_store(status, "x0", node.name, size);
				mark_heap_string(status, node.name);
				const swap_access = node.value as AccessNode;
				const swap_target = swap_access.target;
				const swap_field = (swap_access.access as AccessFieldNode).name;
				const swap_target_type = type_from_value_node(swap_target);
				const swap_offset = get_field_offset(swap_target_type.name, swap_field, status);
				status.last_result_is_heap = false;
				emit_swap_value(node.swap!, nir_swap, status);
				ensure_newline(status);
				if (!status.last_result_is_heap) {
					emit_strdup_string(status);
				}
				emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
				emit_address_of(swap_target, status);
				ensure_newline(status);
				emit_asm(status, `ldp x2, x3, [sp], #16\n`);
				emit_asm(status, `str x2, [x0, #${swap_offset}]\n`);
				emit_asm(status, `str x3, [x0, #${swap_offset + 8}]\n`);
				status.last_result_is_heap = false;
				return;
			}
			if (decl_string_field_read && !!status.force_heap_strings?.has(node.name)) {
				// A force-heap receptacle must own heap on EVERY path (its
				// reassign/scope-exit frees are emitted unconditionally) — take
				// an owned copy of the field's pair instead of the borrow.
				emit_init_value(node.value, nir_init, status);
				ensure_newline(status);
				emit_strdup_string(status);
				emit_var_store(status, "x0", node.name, size);
				mark_heap_string(status, node.name);
				status.last_result_is_heap = false;
				return;
			}
			if (decl_string_field_read) {
				status.last_result_is_heap = false;
			}
			emit_init_value(node.value, nir_init, status);
			emit_var_store(status, "x0", node.name, size);
			check_heap();
		}
	} else {
		const array_length =
			node.type.is_array && node.type.length ? parseInt((node.type.length as ValueNode).value) : 0;
		const total_size = node.type.is_array ? size * array_length : size;
		const use_stack = status.function_return_label;
		if (use_stack) {
			if (node.type.is_array) {
				const offset = alloc_array_with_prefix(status, array_length, size);
				status.stack_offsets!.set(node.name, offset);
			} else {
				// Non-array no-init declare: total_size === size, so the
				// pre-allocation reuse check applies like the init paths.
				const offset = declare_slot_offset(status, node.name, total_size);
				status.stack_offsets!.set(node.name, offset);
			}
		} else {
			if (node.type.is_array) {
				emit_data(status, `.quad ${array_length}\n`);
			}
			emit_data(status, `${node.name}: .space ${total_size}\n`);
			if (total_size % 4 !== 0) {
				emit_data(status, `.p2align 2\n`);
			}
		}
	}
	// Named-field struct literal overrides (e.g. `[ grow = 2 ]` on a struct
	// whose `grow` field has a declared default) are applied as post-
	// construction field assignments after the constructor returned. The
	// synthetic AssignmentNodes reuse the existing assignment build path.
	if (node.value && has_field_overrides(node.value)) {
		emit_field_overrides(node.name, node.value, build_node, status);
	}
	// A tuple LITERAL's non-owned EXPRESSION string elements get their heap
	// copy in place now that the constructor has run (the record above frees
	// them at scope exit).
	const pending_copies = status.tuple_pending_field_strdups?.get(node.name);
	if (pending_copies && status.function_return_label) {
		status.tuple_pending_field_strdups!.delete(node.name);
		emit_var_address(status, "x0", node.name);
		emit_string_field_strdups_at(status, pending_copies.struct, "x0", 0, pending_copies.skip);
	}
}

function evaluate_range_static(node: RangeNode): string | null {
	const start = evaluate_range_const(node.left_value);
	const end = evaluate_range_const(node.right_value);
	if (start !== undefined && end !== undefined) {
		const actual_end = end;
		return [...Array(actual_end - start).keys()].map((v) => start + v).join(", ");
	}
	return null;
}

/** The decimal element values of a static range (`1..4` → ["1","2","3"]), or
 *  `undefined` for a dynamic (runtime-bound) range. */
function range_to_values(node: RangeNode): string[] | undefined {
	const s = evaluate_range_static(node);
	if (s === null) return undefined;
	return s === "" ? [] : s.split(", ");
}

function compute_range_length(node: RangeNode): number {
	const start = evaluate_range_const(node.left_value);
	const end = evaluate_range_const(node.right_value);
	if (start !== undefined && end !== undefined) {
		return end - start;
	}
	return 0;
}

function evaluate_range_const(node: any): number | undefined {
	if (node.node_type === "value") {
		const n = parseInt(node.value);
		if (!isNaN(n)) return n;
	}
	if (node.node_type === "grouped") {
		return evaluate_range_const(node.value);
	}
	if (node.node_type === "op") {
		const left = evaluate_range_const(node.left_value);
		const right = evaluate_range_const(node.right_value);
		if (left !== undefined && right !== undefined) {
			switch (node.op) {
				case "+":
					return left + right;
				case "-":
					return left - right;
				case "*":
					return left * right;
				case "/":
					// Integer division truncates toward zero, like C (-7 / 2 is -3).
					return right === 0 ? undefined : Math.trunc(left / right);
			}
		}
	}
	return undefined;
}

/** Register a heap-array local's ELEMENT ownership for the scope-exit walk:
 *  string slots, class handles, or owning value structs. */
function register_owned_array_elements(name: string, type: Type, status: BuildStatus): void {
	if (type.name === "string") {
		if (!status.heap_owned_string_arrays) status.heap_owned_string_arrays = new Set();
		status.heap_owned_string_arrays.add(name);
		return;
	}
	const element = status.structs.find((st) => st.name === type.name && !st.is_simple_type);
	if (!element) return;
	if (element.is_class) {
		if (!status.heap_class_arrays) status.heap_class_arrays = new Map();
		status.heap_class_arrays.set(name, 0);
	} else if (!element.is_generic && struct_needs_destroy(element, status)) {
		if (!status.heap_struct_arrays) status.heap_struct_arrays = new Map();
		status.heap_struct_arrays.set(name, element.name);
	}
}

/**
 * Register a func local for its scope-exit free. One that holds owned and
 * borrowed closures at different points also gets a frame-slot flag saying
 * which it holds now; the free is guarded on it.
 */
function register_closure_local(node: DeclarationNode, status: BuildStatus): void {
	status.scoped_declarations.push(
		new DeclarationNode(node.start, node.visibility, node.declaration, node.name, new Type("func")),
	);
	if (closure_needs_flag(node) && status.function_return_label) {
		const slot = allocate_stack_space(status, 8);
		status.stack_offsets!.set(closure_owned_slot(node.name), slot);
		emit_asm(status, `mov x9, #${node.closure_init_owned ? 1 : 0}\n`);
		emit_asm(status, `str x9, [x29, #${slot}]\n`);
	}
}

/**
 * A static local array literal (DeclarationNode.is_static_array_literal):
 * the length word and the elements, laid out once in the function's data in
 * the heap-array layout; the binding's slot holds their address and nothing
 * frees it. False (emitting nothing) when an element isn't a constant this
 * can write as data — the caller builds the heap array instead.
 */
function emit_static_array_literal(
	node: DeclarationNode,
	values: BaseNode[],
	element_size: number,
	status: BuildStatus,
): boolean {
	const directive =
		element_size === 1
			? ".byte"
			: element_size === 2
				? ".short"
				: element_size === 4
					? ".long"
					: element_size === 8
						? ".quad"
						: undefined;
	if (!directive) return false;
	const words: string[] = [];
	for (const value of values) {
		const raw = resolve_static_value(value, status);
		if (raw === null) return false;
		const word = raw === "true" ? "1" : raw === "false" ? "0" : raw;
		if (!/^(-?[0-9]+|0x[0-9a-fA-F]+)$/.test(word)) return false;
		words.push(word);
	}
	// A label of its own on every emission: an inlined method lays out its
	// literal again in each caller.
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const label = `${node.name}__static_${id}`;
	emit_data(
		status,
		`.p2align 3\n${label}: .quad ${values.length}\n\t${directive} ${words.join(", ")}\n.p2align 2\n`,
	);
	// Read as a heap array (its slot holds the block's address); the scope
	// exits skip it (is_static_array_literal).
	(status.heap_array_vars ??= new Set()).add(node.name);
	const offset = allocate_stack_space(status, 8);
	status.stack_offsets!.set(node.name, offset);
	emit_asm(status, `adrp x0, ${label}@PAGE\n`);
	emit_asm(status, `add x0, x0, ${label}@PAGEOFF\n`);
	emit_asm(status, `str x0, [x29, #${offset}]\n`);
	return true;
}

/**
 * x0 = a new heap-array buffer for `count` elements of `element_size` bytes
 * (the 8-byte length word first): a `malloc`, or, for a borrowed
 * call-argument temp (DeclarationNode.stack_buffer) inside a function, a block
 * of this frame that scope-exit cleanup never frees (stack_buffer_arrays).
 */
function emit_array_buffer(
	status: BuildStatus,
	node: DeclarationNode,
	count: number,
	element_size: number,
): void {
	if (node.stack_buffer && status.function_return_label) {
		const block = allocate_stack_space(status, 8 + count * element_size, 16);
		if (!status.stack_buffer_arrays) status.stack_buffer_arrays = new Set();
		status.stack_buffer_arrays.add(node.name);
		if (block <= 4095) {
			emit_asm(status, `add x0, x29, #${block}\n`);
		} else {
			emit_asm(status, `ldr x0, =${block}\n`);
			emit_asm(status, `add x0, x29, x0\n`);
		}
		return;
	}
	emit_asm(status, `mov x0, #${count}\n`);
	emit_asm(status, `mov x1, #${element_size}\n`);
	emit_asm(status, `mul x0, x0, x1\n`);
	emit_asm(status, `add x0, x0, #8\n`);
	emit_malloc(status);
}

/**
 * Where a method call that initializes a struct local can write its result:
 * the local's own frame slot. Nothing can reach the local before its
 * declaration, so the call's receiver and arguments can't be in it.
 */
function method_result_slot(
	node: DeclarationNode,
	nullable_struct: boolean,
	status: BuildStatus,
): BuildStatus["method_result_slot"] {
	const access = node.value as AccessNode;
	if (access.access.node_type !== "access_func" || nullable_struct) return undefined;
	if (node.is_module_init || node.swap || access.is_moved) return undefined;
	if (call_returns_borrow(access) || status.register_allocations?.has(node.name)) return undefined;
	const result = call_result_type(access);
	if (!result || is_nullable_struct_type(result, status)) return undefined;
	if (mono_type_name(result) !== mono_type_name(node.type)) return undefined;
	const offset = status.stack_offsets?.get(node.name);
	if (offset === undefined || offset < 0) return undefined;
	return { call: access.access, offset };
}
