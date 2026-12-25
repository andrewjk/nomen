import emit_field_overrides, { hoist_field_overrides } from "../build/emit_field_overrides.ts";
import type BuildStatus from "../build_c/BuildStatus.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import {
	box_ctor_direct_call_arg,
	box_ctor_direct_ctor_arg,
} from "../build_common/box_ctor_in_place.ts";
import { ctor_heap_displaced_string_fields } from "../build_common/ctor_return_owned.ts";
import { struct_needs_auto_destroy } from "../build_common/destroy_analysis.ts";
import emission_label from "../build_common/emission_label.ts";
import { direct_string_fields, owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import mark_tuple_literal_move_owners from "../build_common/mark_tuple_literal_move_owners.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { move_enum_payload_arg } from "../build_common/moved_enum.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import { ref_string_slot_plan } from "../build_common/ref_string_slot.ts";
import { scan_ref_string_param_writes } from "../build_common/scan_ref_string_writes.ts";
import string_literal_length from "../build_common/string_literal_length.ts";
import { param_is_string_transfer } from "../build_common/string_transfer.ts";
import { transfer_ref_param_field_records } from "../build_common/transfer_ref_param_records.ts";
import { get_built_in_type, is_float_type } from "../built_in_types.ts";
import { is_box_type } from "../check/utils/box.ts";
import { parse_interp_name } from "../check/utils/interp_arg_kinds.ts";
import { is_int_literal, to_decimal_string } from "../int_literal.ts";
import ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { emit_address_of, emit_enum_payload_arg_store } from "./build_access_node.ts";
import { build_constructor_params, builds_as_call } from "./build_declaration_node.ts";
import { build_inline_function } from "./build_inline_method.ts";
import build_node from "./build_node.ts";
import { build_operand, is_owned_heap_temp, tree_is_call_free } from "./build_operation_node.ts";
import aarch64_size from "./utils/aarch64_size.ts";
import { emit_free, emit_malloc, emit_strdup } from "./utils/audit.ts";
import {
	emit_string_field_strdups_at,
	all_scope_frames,
	mark_local_moved_flag,
	mark_moved_if_struct,
	mark_moved_arg,
	find_anchor_slot,
	mark_heap_string,
	resolve_struct_name,
	clear_heap_string_fields,
	trait_class_for,
	transfer_string_donor,
} from "./utils/auto_destroy.ts";
import { build_swap_params } from "./utils/build_swap.ts";
import { emit_dispose_lambda_args_a64, mark_frame_closure_a64 } from "./utils/closure_a64.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import { find_enum_for_case } from "./utils/enum_case.ts";
import emit_fixed_array_arg, { fixed_array_arg_kind } from "./utils/fixed_array_arg.ts";
import { with_ref_nullable_args } from "./utils/ref_nullable_args.ts";
import { with_ref_string_args } from "./utils/ref_string_args.ts";
import { NUM_REG_ARGS } from "./utils/stack_args.ts";
import {
	allocate_stack_space,
	emit_deref_var_address,
	emit_var_address,
	emit_var_load,
	is_local_ref_var,
} from "./utils/stack_var.ts";
import { register_static_literal } from "./utils/static_literal.ts";
import {
	get_enum_sret_size,
	get_enum_size,
	get_field_offset,
	get_struct_size,
	get_type_size,
} from "./utils/struct_layout.ts";
import { emit_view_string_arg } from "./utils/view_value.ts";

let temp_counter = 0;

export function reset_temp_counter() {
	temp_counter = 0;
	array_param_counter = 0;
}

function is_struct_type(type_name: string, status: BuildStatus): boolean {
	return !!status.structs.find((s) => s.name === type_name && !s.is_simple_type);
}

/** Whether an argument expression's type is a VALUE struct (non-class):
 *  arguments of that type ride as a POINTER to the value (the callee copies
 *  through it), so call sites must hand over the address, not the first
 *  word. */
function is_value_struct_arg(node: BaseNode, status: BuildStatus): boolean {
	const t = type_from_value_node(node);
	return (
		!!t?.name && !!status.structs.find((s) => s.name === t.name && !s.is_simple_type && !s.is_class)
	);
}

function is_enum_with_data_type(type_name: string, status: BuildStatus): boolean {
	const e = status.enums.find((e) => e.name === type_name);
	return !!e && !!e.has_associated_data;
}

// Forward a `ref` class PARAM to another `ref` param. The param's
// callee-saved register holds the instance, but the ADDRESS of the caller's
// pointer slot — what the callee dereferences at entry and writes back through
// on reassignment — lives in `ref_class_slots[name]`. Load that slot address
// into x0 and record the name so its register can be reloaded post-call.
function emit_ref_class_param_slot(
	status: BuildStatus,
	ref_param_slot: number,
	name: string,
	reload: string[],
) {
	emit_asm(status, `ldr x0, [x29, #${ref_param_slot}]\n`);
	reload.push(name);
}

function get_raw_value(node: ValueNode, status?: BuildStatus): string {
	let val = node.value;
	if (val === "true") return "1";
	if (val === "false") return "0";
	if (node.is_enum_shorthand && status) {
		const found = find_enum_for_case(val, status);
		if (found) {
			const idx = found.enum_node.cases.findIndex((c) => c.name === found.case_name);
			if (idx >= 0) return String(found.enum_node.cases[idx].tag_index ?? idx);
		}
	}
	if (is_int_literal(val)) return to_decimal_string(val);
	return val;
}

let array_param_counter = 0;

export function emit_struct_address(node: BaseNode, status: BuildStatus) {
	if (node.node_type === "value") {
		const name = (node as any).value;
		// A bare enum-shorthand case value (`.none`, rewritten to
		// `Enum_case`) is not a variable — build it, which leaves the address
		// of a tag+payload temp in x0 for enums with associated data.
		if ((node as ValueNode).is_enum_shorthand) {
			const found = find_enum_for_case(name, status);
			if (found?.enum_node.has_associated_data) {
				build_node(node, status);
				ensure_newline(status);
				return;
			}
		}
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
		ensure_newline(status);
	}
}

/**
 * Resolve a call/case argument to the concrete value struct it is a value of,
 * if any. A bare variable's `ValueNode.type` can be unset after
 * monomorphization, so the declaration is consulted first. Returns undefined
 * for class/trait handles, scalars, and unresolved types — i.e. when the
 * argument ALREADY is (or is not) a boxed handle.
 */
export function boxable_value_struct_arg(
	status: BuildStatus,
	arg: BaseNode,
): StructNode | undefined {
	let type: Type | undefined;
	if (arg.node_type === "value") {
		const donor_name = (arg as ValueNode).value;
		const donor_decl = all_scope_frames(status)
			.flat()
			.find((d) => d.name === donor_name);
		type = donor_decl?.type?.name ? donor_decl.type : (arg as ValueNode).type;
	} else {
		// A fresh constructor (`Dog()`) or other value-producing expression:
		// its static type names the concrete conformer to box.
		type = type_from_value_node(arg);
	}
	// A generic conformer (`Coroutine<int>`) is its specialized struct.
	const type_name = type?.name ? mono_type_name(type) : undefined;
	if (!type_name) return undefined;
	return status.structs.find(
		(s) => s.name === type_name && !s.is_simple_type && !s.is_class && !s.is_generic,
	);
}

/**
 * Box a concrete value-struct argument into a trait-typed slot: malloc a heap
 * instance, copy the donor's bytes, and strdup its unrecorded direct string
 * fields (the box's destroy frees them; the moved donor's own reclaim is
 * suppressed). The box pointer is parked at `[x29 + dest_offset]` (the caller's
 * slot storage: an arg spill slot or an enum payload slot) and left in x0.
 *
 * THIS is the single implementation of "concrete value struct → trait slot"
 * for call/case arguments — the `mv Trait` parameter and enum case payload
 * families. Every such site funnels through here so a change to a conformer's
 * representation (the R `class` → `mv struct` rewrite that made a payload
 * inline instead of a pointer) is handled once, never half-applied.
 */
export function emit_box_value_struct_arg(
	status: BuildStatus,
	arg: BaseNode,
	struct: StructNode,
	dest_offset: number,
): void {
	// An OWNING struct's direct string fields are uniformly heap (the ctor
	// strdup'd the seed, stores strdup a non-heap RHS); the MOVE transfers
	// them to the box as-is, so strdup'ing again would orphan the donor's
	// copy (LEAK). Only a non-mv struct's fields (transition-era
	// rodata/borrow sources) need the defensive strdup.
	const strdup_string_fields =
		!owns_strings_uniformly(struct) &&
		!struct.functions.some((f) => f.name === "#destroy") &&
		struct_needs_auto_destroy(struct, status);
	const box_size = get_struct_size(struct.name, status);
	// A fresh constructor runs DIRECTLY into the box (no intermediate stack
	// temp to copy) — mirrors the trait-return / trait-local ctor-into-box
	// paths. Without this, the payload would hold a pointer to the ctor's
	// stack temp and the enum's scope-exit free would reclaim stack memory.
	if (
		arg.node_type === "func_call" &&
		(arg as FunctionCallNode).name === struct.name &&
		!builds_as_call(arg)
	) {
		const fc = arg as FunctionCallNode;
		emit_asm(status, `mov x0, #${box_size}\n`);
		emit_malloc(status);
		emit_asm(status, `str x0, [x29, #${dest_offset}]\n`);
		const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
		const outgoing = build_constructor_params(fc, param_regs, status);
		emit_asm(status, `ldr x0, [x29, #${dest_offset}]\n`);
		emit_asm(status, `bl ${fc.mangled_name ?? `${fc.name}_init`}\n`);
		if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
		if (fc.move_param_indices?.length) {
			for (const idx of fc.move_param_indices) mark_moved_arg(fc, idx, status);
		}
		build_swap_params(fc, status);
		emit_asm(status, `ldr x0, [x29, #${dest_offset}]\n`);
		if (strdup_string_fields) {
			emit_string_field_strdups_at(status, struct.name, "x0");
		}
		return;
	}
	const donor_name = arg.node_type === "value" ? (arg as ValueNode).value : undefined;
	const recorded = new Set<string>();
	if (donor_name !== undefined) {
		for (const key of status.heap_string_fields ?? []) {
			if (key.startsWith(`${donor_name}.`)) recorded.add(key.slice(donor_name.length + 1));
		}
	}
	emit_asm(status, `mov x0, #${box_size}\n`);
	emit_malloc(status);
	// Park the box pointer in the slot while the donor is copied —
	// emit_struct_address / the strdups clobber x0/x1.
	emit_asm(status, `str x0, [x29, #${dest_offset}]\n`);
	emit_asm(status, `mov x1, x0\n`);
	emit_struct_address(arg, status);
	ensure_newline(status);
	emit_asm(status, `mov x2, x0\n`);
	emit_asm(status, `ldr x1, [x29, #${dest_offset}]\n`);
	const words = Math.ceil(box_size / 8);
	for (let w = 0; w < words; w++) {
		emit_asm(status, `ldr x3, [x2, #${w * 8}]\n`);
		emit_asm(status, `str x3, [x1, #${w * 8}]\n`);
	}
	if (strdup_string_fields) {
		emit_string_field_strdups_at(status, struct.name, "x1", 0, recorded);
	}
}

/**
 * Whether an argument expression is a fat string VALUE: either its static
 * type names `string`, or it is a string literal (whose ValueNode.type may
 * be unset). Literals ride the pair ABI like any string. A `view string`
 * counts too — it IS the same (ptr, len) pair at runtime, so a view
 * argument to a non-view `string` param (e.g. a `.slice` receiver) must
 * occupy two slots just like an owned string. (`view` DECLARED params are
 * unaffected: the view_arg_set check runs first.)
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
 * D3 transfer: whether argument `i`'s callee parameter is a declared
 * `mv string` — the parameter the callee owns and frees at its exit, so the
 * call site must hand over owned bytes (materializing a copy for any donor
 * that does not itself own heap).
 */
export function callee_param_is_mv_string(node: FunctionCallNode, i: number): boolean {
	const p = node.resolved_function?.params?.filter((p) => !p.is_self_param)[i];
	return param_is_string_transfer(node.resolved_function, p);
}

/**
 * Compiler-synthesized binding names (receiver-hoist `_recv_N`, discard
 * `_disc_N`, destructure `_tuple_dst_N`, call-temp `_param_N`). A "donor"
 * with one of these names is a fresh compiler temp — no user owner, no
 * records to transfer; ownership rows must not fire on it.
 */
const COMPILER_TEMP_PREFIXES = ["_recv_", "_disc_", "_tuple_dst_", "_param_"];
function is_compiler_temp_name(name: string | undefined): boolean {
	return !!name && COMPILER_TEMP_PREFIXES.some((p) => name.startsWith(p));
}

export default function build_function_call_node(node: FunctionCallNode, status: BuildStatus) {
	const frees_owned = !!node.is_func_param;
	with_ref_nullable_args(node.params, node.ref_nullable_args, status, () =>
		with_ref_string_args(node.params, node.ref_param_indices, frees_owned, status, () =>
			build_function_call(node, status),
		),
	);
}

export function build_function_call(node: FunctionCallNode, status: BuildStatus) {
	// Evaluate override values into temporaries before the base constructor
	// runs into the temp slot (see hoist_field_overrides).
	hoist_field_overrides(node, build_node, status);
	// Shorthand enum-with-args constructor `.case(args)` (rewritten by the
	// checker to `Enum_case` with is_enum_shorthand=true). Allocate a tag+payload
	// temp, store the case index at +0, then each arg at its payload offset.
	// Mirrors the AccessFunctionCallNode path in build_access_node.
	if (node.is_enum_shorthand && node.params.length > 0) {
		const found = find_enum_for_case(node.name, status);
		if (found && found.enum_node.has_associated_data) {
			const enum_node = found.enum_node;
			const case_name = found.case_name;
			const enum_case = enum_node.cases.find((c) => c.name === case_name);
			if (enum_case) {
				// Tag VALUE = declaration index (case monos carry the base tag).
				const case_index = enum_case.tag_index ?? enum_node.cases.indexOf(enum_case);
				const enum_size = get_enum_size(enum_node.name, status);
				const temp_offset = allocate_stack_space(status, enum_size);
				// An owned class/trait LOCAL passed to a mv case payload
				// transfers ownership (check records the arg in
				// move_param_indices): mark it moved so its own scope-exit
				// destroy doesn't free the instance the payload now owns.
				if (node.move_param_indices?.length) {
					for (const idx of node.move_param_indices) {
						// A `string` donor keeps caller ownership: the payload
						// store STRDUPS a string payload (an OWNED copy — see
						// emit_enum_payload_arg_store), so the original must
						// still be freed at scope exit. mark_moved_if_struct
						// happens not to mark plain strings today; skip them
						// explicitly so the donor-keeps-ownership contract for
						// case payloads doesn't depend on that accident.
						const m_arg = node.params[idx];
						if (m_arg?.node_type === "value") {
							const vname = (m_arg as { value?: string }).value;
							const decl = all_scope_frames(status)
								.flat()
								.find((d) => d.name === vname);
							const tname = decl?.type?.name ?? (m_arg as { type?: { name?: string } }).type?.name;
							if (tname === "string") continue;
							if (move_enum_payload_arg(m_arg, decl?.type, status)) continue;
						}
						mark_moved_if_struct(node.params[idx], status);
					}
				}
				emit_asm(status, `add x0, x29, #${temp_offset}\n`);
				emit_asm(status, `mov x1, #${case_index}\n`);
				emit_asm(status, `str x1, [x0]\n`);
				// Forward prefix-sum offsets (matching get_enum_payload_offset);
				// args are evaluated last-to-first, so precompute rather than
				// accumulate in loop order.
				const payload_offsets: number[] = [];
				let running = 8;
				for (const p of enum_case.params) {
					payload_offsets.push(running);
					running += get_type_size(p.type, status);
				}
				for (let i = node.params.length - 1; i >= 0; i--) {
					emit_enum_payload_arg_store(
						status,
						node.params[i],
						enum_case.params[i].type,
						temp_offset + payload_offsets[i],
						node.in_place_payload_indices?.includes(i) ?? false,
					);
				}
				emit_asm(status, `add x0, x29, #${temp_offset}\n`);
				build_swap_params(node, status);
				return;
			}
		}
	}

	const is_struct = status.structs.find((s) => s.name === node.name && !s.is_simple_type);
	mark_tuple_literal_move_owners(node, status, (name) => mark_local_moved_flag(status, name));
	// A nested-function callee emits under its uniquified label (the checker
	// stamps resolved_function on every resolved call); struct constructors
	// and top-level functions keep their names. An overloaded constructor
	// carries the checker-stamped mangled label for the resolved overload.
	const func_name = is_struct
		? (node.mangled_name ?? `${node.name}_init`)
		: emission_label(node.resolved_function ?? node);

	// STRUCT_PLAN_3 Box elision: `Box<T>(T(...))` constructs the wrapped
	// value DIRECTLY into the freshly malloc'd box slot — the box's auto-init
	// is inlined at the call site (malloc, vt-slot zero, inner `_init` against
	// `box + __value`) and the intermediate stack temp + `_init` memcpy
	// disappear. The elided temp never exists, so the destroyed-donor rules
	// are trivially met; the inner ctor's own string seeds stay uniformly
	// heap IN the slot (the box's destroy reclaims them).
	if (is_struct?.is_class) {
		const inner = box_ctor_direct_ctor_arg(node, status.structs);
		if (inner) {
			const box_size = get_struct_size(node.name, status);
			const value_offset = get_field_offset(node.name, "__value", status);
			emit_asm(status, `mov x0, #${box_size}\n`);
			emit_malloc(status);
			// The skipped `<Box>_init` zeroed the wrapper's vt slot first (a
			// headerless wrapper has none); x0 still holds the fresh pointer.
			if (value_offset > 0) emit_asm(status, `str xzr, [x0]\n`);
			emit_asm(status, `str x0, [sp, #-16]!\n`);
			const inner_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
			const outgoing = build_constructor_params(inner, inner_regs, status);
			emit_asm(status, `ldr x0, [sp]\n`);
			if (value_offset > 0) emit_asm(status, `add x0, x0, #${value_offset}\n`);
			emit_asm(status, `bl ${inner.mangled_name ?? `${inner.name}_init`}\n`);
			if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
			if (inner.move_param_indices?.length) {
				for (const idx of inner.move_param_indices) {
					mark_moved_arg(inner, idx, status);
				}
			}
			build_swap_params(inner, status);
			// The staged pointer is the call's result (the shared class tail).
			emit_asm(status, `ldr x0, [sp], #16\n`);
			if (
				status.heap_returning_functions?.has(node.name) ||
				(node.resolved_function?.label_name !== undefined &&
					status.heap_returning_functions?.has(node.resolved_function.label_name))
			) {
				status.last_result_is_heap = true;
			}
			return;
		}
	}
	if (is_struct?.is_class) {
		const call = box_ctor_direct_call_arg(node);
		if (call) {
			emit_asm(status, `mov x0, #${get_struct_size(node.name, status)}\n`);
			emit_malloc(status);
			// The skipped `<Box>_init` zeroed the wrapper's vt slot first (a
			// headerless wrapper has none).
			if (get_field_offset(node.name, "__value", status) > 0) {
				emit_asm(status, `str xzr, [x0]\n`);
			}
			emit_box_call_in_place(node.name, call, status);
			if (
				status.heap_returning_functions?.has(node.name) ||
				(node.resolved_function?.label_name !== undefined &&
					status.heap_returning_functions?.has(node.resolved_function.label_name))
			) {
				status.last_result_is_heap = true;
			}
			return;
		}
	}
	const param_regs = ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7"];

	let start_reg = 0;
	// The value-struct ctor's destination temp offset, captured here so the
	// post-arg destination setup (below) does not have to reconstruct it from
	// `temp_counter - 1` — a capturing-closure (or other) arg allocates its own
	// temp, so the ctor's temp is no longer the last one (it emitted
	// `add x0, x29, #undefined`).
	let value_struct_dest_offset: number | undefined;

	if (is_struct) {
		if (is_struct.is_class) {
			const struct_size = get_struct_size(node.name, status);
			emit_asm(status, `mov x0, #${struct_size}\n`);
			emit_malloc(status);
			emit_asm(status, `str x0, [sp, #-16]!\n`);
		} else if (status.call_x8_preset && status.call_x8_slot_offset !== undefined) {
			// In-place construction window (in-place push / NRVO donor): the
			// destination is the address spilled to the frame slot — x0 loads
			// it at the bl below (argument builds clobber x0). No temp home.
		} else if (status.struct_return_buffer) {
			// Reload the incoming sret pointer from its frame slot: x8 is
			// destructible (AAPCS64), so intervening calls in this body may
			// have clobbered the live register. The prologue spilled it.
			if (status.return_buffer_stack_offset !== undefined) {
				emit_asm(status, `ldr x8, [x29, #${status.return_buffer_stack_offset}]\n`);
			}
			emit_asm(status, `mov x0, ${status.struct_return_buffer}\n`);
		} else {
			const dest_addr = `_temp_${temp_counter++}`;
			const struct_size = get_struct_size(node.name, status);
			const offset = allocate_stack_space(status, struct_size);
			value_struct_dest_offset = offset;
			status.stack_offsets!.set(dest_addr, offset);
			// Register the temp's type so field overrides applied to it
			// (e.g. `f(T() + [ field = v ])`) resolve field offsets correctly.
			if (!status.variable_types) status.variable_types = new Map();
			status.variable_types.set(dest_addr, node.type);
		}
		start_reg = 1;
	}

	// A DIRECT call to a closure (a declaration-named lambda used under its
	// own name) prepends the env — a plain NULL in Phase 1 — shifting the
	// visible args one slot later.
	const is_closure_callee = !!(
		node.resolved_function as unknown as { is_closure?: boolean } | undefined
	)?.is_closure;
	if (is_closure_callee && !is_struct) {
		emit_asm(status, `mov x0, #0\n`);
		start_reg = 1;
	}

	if (node.is_func_param) {
		// The value holds a closure DESCRIPTOR (CLOSURE.md):
		// { code, env, owned }. The visible args marshal into x1.. (slot 1
		// on — the env occupies x0), then code + env reload from the
		// descriptor and the call goes through the code pointer. Reloading
		// AFTER the arg builds is required: build_node clobbers x8/x9
		// freely, so the descriptor's source (slot / param register / label)
		// is re-read at the last moment.
		// A struct (or other sret) result: the callee writes it through x8.
		// A preset destination (a `var s = make()` initializer, an in-place
		// window) arrives in x8 or its frame slot; park a bare preset now,
		// since the argument builds may clobber x8. Otherwise the result goes
		// to a fresh temp, as for a named call.
		let x8_park: number | undefined;
		if (status.call_x8_preset && status.call_x8_slot_offset === undefined) {
			x8_park = allocate_stack_space(status, 8);
			emit_asm(status, `str x8, [x29, #${x8_park}]\n`);
		}
		const func_offset = status.stack_offsets?.get(node.name);
		const env_off = status.closure_env_offsets?.get(node.name);
		const paramReg =
			func_offset === undefined ? status.function_param_regs?.get(node.name) : undefined;
		const desc_source =
			env_off !== undefined
				? `ldr x9, [x29, #${status.closure_env_slot}]\nldr x9, [x9, #${env_off}]\n`
				: func_offset !== undefined
					? `ldr x9, [x29, #${func_offset}]\n`
					: paramReg
						? `mov x9, ${paramReg}\n`
						: `adr x9, ${node.name}\n`;

		// The closure ABI puts the env in x(start_reg); the visible args take
		// slots (start_reg+1)..NUM_REG_ARGS-1. A call whose visible args exceed
		// that spills the surplus to the outgoing stack-arg area, which must sit
		// at [sp] at the bl (AAPCS64) — the named-function-with-many-args case
		// used to emit `mov undefined, x0` past x7. Slots are POSITIONAL: each
		// param's first slot is the sum of the preceding params' slot widths
		// (a fat string/view = 2). The loop below evaluates params right-to-left
		// for side-effect order but stores each at its positional slot.
		const param_slots: number[] = [];
		let total_visible_slots = 0;
		// The signature's parameters, from the enclosing function's own
		// parameter when it has one: in a generic body the synthesized callee
		// is cloned but never re-checked, so it can still carry `T`.
		const enclosing_param = status.current_function?.params.find((p) => p.name === node.name);
		const sig = (
			enclosing_param ? enclosing_param.func_params : node.resolved_function?.params
		)?.filter((p) => !p.is_self_param);
		const is_nullable_scalar_arg = (i: number) =>
			!!node.nullable_param_indices?.includes(i) && is_nullable_scalar_type(sig?.[i]?.type, status);
		// A fat string is a (ptr, len) pair, a nullable scalar a (value, flag)
		// one; a `ref string` is one address.
		const is_pair_arg = (i: number) => {
			if (node.ref_param_indices?.includes(i)) return false;
			const type = type_from_value_node(node.params[i]);
			return (type?.name === "string" && !type.is_array) || is_nullable_scalar_arg(i);
		};
		for (let i = 0; i < node.params.length; i++) {
			param_slots.push(total_visible_slots);
			total_visible_slots += is_pair_arg(i) ? 2 : 1;
		}
		const reg_capacity = NUM_REG_ARGS - (start_reg + 1);
		const overflow_count = Math.max(0, total_visible_slots - reg_capacity);
		let outgoing_size = 0;
		let spill_base = 0;
		// Handing a `mv` argument over may copy its strings, and that call
		// clobbers the argument registers: every slot waits in the frame. So
		// does evaluating one of several arguments that isn't a plain name or
		// literal, which can use x1..x7 as scratch.
		const spills_all =
			!!sig?.some((p) => p.is_moved) ||
			(node.params.length > 1 && node.params.some((p) => p.node_type !== "value"));
		if (spills_all) {
			spill_base = allocate_stack_space(status, Math.max(total_visible_slots, 1) * 8, 8);
		} else if (overflow_count > 0) {
			spill_base = allocate_stack_space(status, overflow_count * 8, 8);
		}
		const spill_offset = (slot: number) =>
			spill_base + (slot - (spills_all ? start_reg + 1 : NUM_REG_ARGS)) * 8;
		// Evaluate params right-to-left. A fat `string` (or `view T`) arg
		// rides as a (ptr, len) register PAIR — matches the method ABI's
		// argument-static-type pair detection (ASM gotchas) — so it consumes
		// two consecutive registers, not one. An INLINE capturing lambda arg
		// materializes a one-shot heap descriptor (CLOSURE.md); the callee
		// borrows it, so the descriptor is also parked in a frame slot and
		// reclaimed once the call returns.
		const lambda_arg_slots: number[] = [];
		// Marshal one half of an argument: into its register when `slot` is a
		// register slot, else into the frame spill area (copied to the outgoing
		// area after the loop, so sp is lowered only at the call).
		const store_arg_half = (value_reg: string, slot: number) => {
			if (slot < NUM_REG_ARGS && !spills_all) {
				const reg = param_regs[slot];
				if (reg === value_reg) {
					emit_asm(status, `\n`);
				} else {
					emit_asm(status, `\nmov ${reg}, ${value_reg}\n`);
				}
			} else {
				emit_asm(status, `\nstr ${value_reg}, [x29, #${spill_offset(slot)}]\n`);
			}
		};
		for (let i = node.params.length - 1; i >= 0; i--) {
			const param = node.params[i];
			const is_pair = is_pair_arg(i);
			const disposes_lambda =
				param.node_type === "func" && !!(param as FunctionNode).captures?.length;
			if (disposes_lambda) mark_frame_closure_a64(param);
			// A value struct, a trait object, a payload enum and a `ref` all
			// ride as an address, as they do for a named callee.
			const param_type = type_from_value_node(param);
			const param_type_name = param_type?.name ? mono_type_name(param_type) : "";
			const by_value =
				!!param_type && (param_type.is_array || param_type.is_view || param_type.is_pointer);
			const is_value_struct =
				!by_value &&
				status.structs.some((s) => s.name === param_type_name && !s.is_simple_type && !s.is_class);
			if (node.ref_param_indices?.includes(i)) {
				emit_address_of(param, status);
				ensure_newline(status);
			} else if (is_nullable_scalar_arg(i)) {
				emit_nullable_scalar_arg(param, sig![i].type.name, status);
			} else if (node.nullable_param_indices?.includes(i)) {
				emit_nullable_struct_arg(param, mono_type_name(sig![i].type), status);
			} else if (
				is_value_struct ||
				(!by_value && is_enum_with_data_type(param_type_name, status))
			) {
				if (sig?.[i]?.is_moved && is_value_struct) {
					own_transferred_strings(param, param_type_name, status);
				}
				emit_struct_address(param, status);
			} else if (is_pair && (param as ValueNode).value === "null") {
				emit_asm(status, `mov x0, #0\nmov x1, #0\n`);
			} else {
				build_node(param, status);
				ensure_newline(status);
				if (
					callee_param_is_mv_string(node, i) &&
					!status.heap_strings?.has((param as ValueNode).value)
				) {
					emit_strdup(status);
				}
			}
			if (disposes_lambda) {
				const dispose_slot = allocate_stack_space(status, 8);
				emit_asm(status, `str x0, [x29, #${dispose_slot}]\n`);
				lambda_arg_slots.push(dispose_slot);
			}
			// Positional slots (absolute): env at start_reg, param i starts at
			// (start_reg + 1) + param_slots[i] and consumes 1 or 2.
			const arg_slot = start_reg + 1 + param_slots[i];
			// Store the len half FIRST: the ptr mv targets x1 for the first
			// pair slot and would clobber it.
			if (is_pair) store_arg_half("x1", arg_slot + 1);
			store_arg_half("x0", arg_slot);
		}
		if (spills_all) {
			for (let k = 0; k < total_visible_slots; k++) {
				const slot = start_reg + 1 + k;
				if (slot >= NUM_REG_ARGS) break;
				emit_asm(status, `ldr ${param_regs[slot]}, [x29, #${spill_offset(slot)}]\n`);
			}
		}
		// Lower sp and copy the spill slots into the outgoing area; the callee
		// reads them relative to its own sp, which is this lowered sp.
		if (overflow_count > 0) {
			outgoing_size = Math.ceil((overflow_count * 8) / 16) * 16;
			emit_asm(status, `sub sp, sp, #${outgoing_size}\n`);
			for (let k = 0; k < overflow_count; k++) {
				emit_asm(status, `ldr x9, [x29, #${spill_offset(NUM_REG_ARGS + k)}]\n`);
				emit_asm(status, `str x9, [sp, #${k * 8}]\n`);
			}
		}

		emit_asm(status, desc_source);
		// x9 holds the descriptor address; load { code, env } from it
		// (descriptors live in __DATA — see closure_a64.ts). The code pointer
		// goes in x10: x8 is the result address for an sret return.
		emit_asm(status, `ldr x10, [x9]\n`);
		emit_asm(status, `ldr x0, [x9, #8]\n`);
		let sret_temp: number | undefined;
		if (status.call_x8_preset && status.call_x8_slot_offset !== undefined) {
			emit_asm(status, `ldr x8, [x29, #${status.call_x8_slot_offset}]\n`);
		} else if (x8_park !== undefined) {
			emit_asm(status, `ldr x8, [x29, #${x8_park}]\n`);
		} else {
			const sret_size = func_param_sret_size(node.type, status);
			if (sret_size !== undefined) {
				const temp_name = `_call_ret_${temp_counter++}`;
				const offset = allocate_stack_space(status, sret_size);
				status.stack_offsets!.set(temp_name, offset);
				if (
					is_nullable_struct_type(node.type, status) ||
					is_nullable_scalar_type(node.type, status)
				) {
					const value_size = sret_size - 8;
					status.stack_offsets!.set(has_flag_name(temp_name), offset + value_size);
				}
				emit_asm(status, `add x8, x29, #${offset}\n`);
				sret_temp = offset;
			}
		}
		emit_asm(status, `blr x10\n`);
		// Inline capturing lambda args were borrowed by the call — reclaim
		// their one-shot heap descriptors (x0 is preserved).
		emit_dispose_lambda_args_a64(status, lambda_arg_slots);
		if (outgoing_size > 0) {
			emit_asm(status, `add sp, sp, #${outgoing_size}\n`);
		}
		// The result is read from x0 as its address; a nullable one's callee
		// doesn't leave it there.
		if (sret_temp !== undefined) emit_asm(status, `add x0, x29, #${sret_temp}\n`);
		// A func-VALUE indirect call returning a non-view string yields an
		// OWNED heap string: closures normalize their string returns to heap
		// (build_return_node) and named-function thunks dup borrow returns
		// (materialize_func_value_a64), so the caller owns and frees the
		// result. Without this, `var string r = f()` leaked the callee's
		// fresh buffer.
		if (node.type?.name === "string" && !node.type.is_view) {
			status.last_result_is_heap = true;
		}
	} else {
		const variadic_idx = (node as FunctionCallNode).variadic_param_index;
		// Collect `ref` class args whose caller-side anchor must be re-synced to
		// the (possibly reassigned) slot value after the call returns.
		const ref_class_sync_names: string[] = [];
		// Frame offsets of captured `ref string` old pairs (see the ref-arg
		// marshalling below) — freed right after the call returns.
		const ref_string_reclaim_offsets: { offset: number; arg: BaseNode }[] = [];
		// Captured `ref string` old pairs whose ownership only the runtime
		// string owns-flag knows: a literal-initialized slot displaces RODATA
		// on the first pass through a loop (flag 0 — no free) and the callee's
		// stored heap pair from the second pass on (flag 1 — free). `set_on_call`
		// says the callee DEFINITELY stores wholesale through the param, so the
		// flag flips to 1 after the call.
		const ref_string_flag_reclaims: {
			offset: number;
			flag: number;
			set_on_call: boolean;
		}[] = [];
		// Collect `ref` class PARAMS forwarded to another `ref` param. The
		// callee may have reassigned the caller's slot, so the param's
		// callee-saved register (which still holds the pre-call instance) must
		// be reloaded from the slot once the call returns.
		const ref_class_param_reload: string[] = [];

		// An INLINE capturing lambda argument to a func-typed (borrow)
		// parameter materializes a one-shot HEAP descriptor + env (CLOSURE.md)
		// that the callee never disposes — the call site owns them. Those args
		// spill their descriptor to its normal arg slot; the slots are
		// collected here and reclaimed once the call returns. Constructors are
		// excluded — a class func-typed field OWNS the closure (its #destroy
		// reclaims it), and a value-struct func field cannot hold one
		// (rejected at check time).
		const callee_params = node.resolved_function?.params?.filter((p) => !p.is_self_param);
		const lambda_arg_indices = new Set<number>();
		if (!is_struct) {
			for (let i = 0; i < node.params.length; i++) {
				const p = node.params[i];
				if (p.node_type !== "func") continue;
				if (!(p as FunctionNode).captures?.length) continue;
				const cp = callee_params?.[i];
				if (!cp || !(cp.func_params || cp.func_return_type)) continue;
				lambda_arg_indices.add(i);
				mark_frame_closure_a64(p);
			}
		}
		const lambda_arg_slots: number[] = [];
		// STRUCT_PLAN_3 B1 cutover: HEAP string-result args (a method's
		// uniformly-heap string return spilled as an argument) are owned by
		// this call site — freed once the callee has returned.
		const heap_string_arg_slots: number[] = [];

		// Outgoing stack-arg area size (0 unless this call passes more args
		// than fit in x0..x7). Set below for both the non-variadic and the
		// variadic-tuple paths (the latter counts the hidden count/ptr pair).
		let outgoing_size = 0;
		let overflow_count = 0;

		if (variadic_idx !== undefined) {
			// Variadic call: pack variadic args into a stack array
			const arr = node.params[variadic_idx] as ArrayValuesNode;
			const elem_type_name = arr.type.name || "int";
			const elem_struct = status.structs.find(
				(s) => s.name === elem_type_name && !s.is_simple_type,
			);
			// A fat `string` element is a 16-byte { ptr, len } slot even
			// though `string` has no struct node (which would size it at 8).
			const elem_is_string = elem_type_name === "string";
			const elem_size = elem_struct
				? get_struct_size(elem_type_name, status)
				: elem_is_string
					? 16
					: 8;
			// Pack behind an 8-byte length prefix so the buffer carries the
			// standard aarch64 array layout (first-element pointer, length at
			// [-8]): array method bodies — raw #arch (at_end) and Nomen-level
			// (at_or) alike — read the length at [self - 8] when a variadic
			// param is the receiver. Always reserve at least one element so
			// the pointer passed is a valid, uniquely-owned stack address
			// even when there are zero variadic args.
			const arr_offset = allocate_stack_space(
				status,
				8 + Math.max(arr.values.length, 1) * elem_size,
				16,
			);
			const data_base = arr_offset + 8;
			emit_asm(status, `mov x0, #${arr.values.length}\n`);
			emit_asm(status, `str x0, [x29, #${arr_offset}]\n`);

			// A `mv ...Trait` pack owns its elements: every value-struct
			// conformer is heap-boxed into its slot (the callee destroys and
			// frees each at exit), like a single `mv Trait` argument.
			const pack_param = node.resolved_function?.params?.filter((p) => !p.is_self_param)[
				variadic_idx
			];
			const owned_trait_pack =
				!!pack_param?.is_moved && !!status.traits.find((t) => t.name === elem_type_name);

			// Evaluate all variadic args and store on stack
			for (let j = arr.values.length - 1; j >= 0; j--) {
				const arg = arr.values[j];
				const slot_offset = data_base + j * elem_size;
				const trait_elem_struct = status.traits.some((t) => t.name === elem_type_name)
					? boxable_value_struct_arg(status, arg)
					: undefined;
				if (trait_elem_struct && owned_trait_pack) {
					emit_box_value_struct_arg(status, arg, trait_elem_struct, slot_offset);
					if (arg.node_type === "value") mark_moved_if_struct(arg, status);
					continue;
				}
				if (trait_elem_struct && arg.node_type === "value") {
					// A borrowed value-struct conformer: its storage is the
					// trait object (vtable first), so the slot takes its address.
					emit_struct_address(arg, status);
					ensure_newline(status);
					emit_asm(status, `str x0, [x29, #${slot_offset}]\n`);
					continue;
				}
				if (elem_struct && arg.node_type === "func_call" && !builds_as_call(arg)) {
					// Tuple constructor: evaluate params into x1..x7 (right-to-left)
					// then set x0 to slot address and call _init. A by-value
					// string param consumes TWO consecutive registers (ptr, len) —
					// matching _init's pair prologue — so compute a slot map
					// left-to-right before packing.
					const fc = arg as FunctionCallNode;
					const fc_param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
					const fc_slots: number[] = [];
					let fc_total = 0;
					for (let k = 0; k < fc.params.length; k++) {
						fc_slots.push(fc_total);
						fc_total += arg_is_string(fc.params[k]) ? 2 : 1;
					}
					// Building a param can use any register (`["a\{n}", "b"]`
					// renders its first), so unless all are plain values each
					// waits on the stack.
					const fc_spill = fc.params.every((p) => p.node_type === "value")
						? undefined
						: allocate_stack_space(status, fc_total * 8, 16);
					for (let k = fc.params.length - 1; k >= 0; k--) {
						// A value-struct param must pass its ADDRESS: the tuple's
						// _init receives struct fields as pointers and copies
						// through them (see build_struct_node's field-init copy
						// path). build_node would hand back only the value's
						// first word — the variadic-pairs Map<string, Struct>
						// constructor then read through garbage and SIGSEGV'd.
						if (is_value_struct_arg(fc.params[k], status)) {
							emit_struct_address(fc.params[k], status);
						} else {
							build_node(fc.params[k], status);
						}
						ensure_newline(status);
						const reg_idx = fc_slots[k];
						if (fc_spill !== undefined) {
							const offset = fc_spill + reg_idx * 8;
							emit_asm(status, `str x0, [x29, #${offset}]\n`);
							if (arg_is_string(fc.params[k])) {
								emit_asm(status, `str x1, [x29, #${offset + 8}]\n`);
							}
							continue;
						}
						if (arg_is_string(fc.params[k]) && reg_idx + 1 < fc_param_regs.length) {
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
					emit_asm(status, `bl ${fc.mangled_name ?? `${fc.name}_init`}\n`);
				} else if (elem_struct) {
					// Struct value: copy from where it lives into the slot
					emit_struct_address(arg, status);
					ensure_newline(status);
					emit_asm(status, `mov x1, x0\n`);
					emit_asm(status, `add x0, x29, #${slot_offset}\n`);
					for (let b = 0; b < elem_size; b += 8) {
						emit_asm(status, `ldr x2, [x1, #${b}]\n`);
						emit_asm(status, `str x2, [x0, #${b}]\n`);
					}
					// A `mv` element's bytes now belong to the callee (the
					// packed slot): the donor's scope-exit teardown must skip
					// it. The call's own move list names the packed array, not
					// its elements.
					if ((arg as ValueNode).is_moved) mark_moved_if_struct(arg, status);
				} else if (elem_is_string) {
					// Fat string element: store both (ptr, len) halves.
					// STRUCT_PLAN_3 B1 cutover: a CONSTRUCTOR's packed buffer IS
					// the object's storage (the slots are heap-registered and
					// freed at scope exit), so each slot takes a strdup'd copy —
					// the arg temps are heap-owned and their owners free them; a
					// raw pair store would alias them and double-free. A plain
					// variadic FUNCTION's pack is transient call scratch (borrow
					// semantics — the callee copies what it keeps), so the raw
					// store stands there.
					const pack_is_ctor =
						!!status.structs.find((s) => s.name === node.name && !s.is_simple_type) ||
						(node.mangled_name ?? node.name).endsWith("_init");
					build_node(arr.values[j], status);
					ensure_newline(status);
					if (pack_is_ctor) {
						const skip = `.Lskip_var_str_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
						emit_asm(status, `cbz x0, ${skip}\n`);
						emit_strdup(status);
						emit_asm(status, `${skip}:\n`);
					}
					emit_asm(status, `str x0, [x29, #${slot_offset}]\n`);
					emit_asm(status, `str x1, [x29, #${slot_offset + 8}]\n`);
				} else {
					build_node(arr.values[j], status);
					ensure_newline(status);
					emit_asm(status, `str x0, [x29, #${slot_offset}]\n`);
				}
			}

			// Evaluate non-variadic params right-to-left (they come after variadic in the call)
			const non_variadic: {
				node: BaseNode;
				is_struct: boolean;
				is_ref: boolean;
				is_view: boolean;
				is_string: boolean;
			}[] = [];
			for (let i = 0; i < node.params.length; i++) {
				if (i === variadic_idx) continue;
				const param = node.params[i];
				const param_type = (param as any).type?.name || "";
				const is_ref_param = node.ref_param_indices?.includes(i);
				non_variadic.push({
					node: param,
					is_struct:
						is_struct_type(param_type, status) || is_enum_with_data_type(param_type, status),
					is_ref: !!is_ref_param,
					is_view: !!node.view_param_indices?.includes(i),
					is_string: !is_ref_param && arg_is_string(param),
				});
			}
			// The non-variadic params plus the hidden (count, pointer) pair
			// occupy consecutive AAPCS64 register/stack slots: the
			// non-variadic params first (a `view` or `string` param takes TWO
			// — the (ptr, len) pair), then the count and the array pointer. When
			// the total exceeds the 8 register slots the surplus overflows
			// into the caller's outgoing stack area, so mirror the
			// non-variadic path: spill every slot to a dedicated area first
			// (evaluating an arg can clobber any register), then load the
			// in-register slots and copy the overflow slots to the outgoing
			// area below `sp`.
			const nv = non_variadic.length;
			const nv_slot: number[] = [];
			let nv_total = 0;
			for (let i = 0; i < nv; i++) {
				nv_slot.push(nv_total);
				nv_total += non_variadic[i].is_view || non_variadic[i].is_string ? 2 : 1;
			}
			const total_slots = nv_total + 2;
			const slots_base = allocate_stack_space(status, total_slots * 8, 16);
			const count_slot = slots_base + nv_total * 8;
			const ptr_slot = count_slot + 8;

			// Evaluate non-variadic params right-to-left, spilling each to
			// its slot.
			for (let i = nv - 1; i >= 0; i--) {
				const ep = non_variadic[i];
				if (ep.is_view) {
					emit_view_string_arg(ep.node, status);
					emit_asm(status, `str x0, [x29, #${slots_base + nv_slot[i] * 8}]\n`);
					emit_asm(status, `str x1, [x29, #${slots_base + (nv_slot[i] + 1) * 8}]\n`);
					continue;
				}
				if (ep.is_struct) {
					emit_struct_address(ep.node, status);
				} else if (ep.is_ref) {
					const ep_name = ep.node.node_type === "value" ? (ep.node as ValueNode).value : undefined;
					const ref_param_slot =
						ep_name !== undefined ? status.ref_class_slots?.get(ep_name) : undefined;
					if (ref_param_slot !== undefined) {
						emit_ref_class_param_slot(status, ref_param_slot, ep_name!, ref_class_param_reload);
					} else {
						emit_address_of(ep.node, status);
					}
				} else {
					build_node(ep.node, status);
				}
				ensure_newline(status);
				emit_asm(status, `str x0, [x29, #${slots_base + nv_slot[i] * 8}]\n`);
				if (ep.is_string) {
					emit_asm(status, `str x1, [x29, #${slots_base + (nv_slot[i] + 1) * 8}]\n`);
				}
			}

			// Store the count and array pointer into their slots.
			emit_asm(status, `mov x0, #${arr.values.length}\n`);
			emit_asm(status, `str x0, [x29, #${count_slot}]\n`);
			emit_asm(status, `add x0, x29, #${data_base}\n`);
			emit_asm(status, `str x0, [x29, #${ptr_slot}]\n`);

			// Load each in-register slot into its argument register. Slot 0
			// maps to x0 unless this is a struct-constructor call (x0 is the
			// destination pointer, set up below); overflow slots are skipped
			// here and copied to the outgoing area below.
			for (let s = 0; s < total_slots; s++) {
				const slot = start_reg + s;
				if (slot >= NUM_REG_ARGS) continue;
				const reg = param_regs[slot];
				if (reg === "x0") continue;
				emit_asm(status, `ldr ${reg}, [x29, #${slots_base + s * 8}]\n`);
			}
			if (start_reg === 0) {
				emit_asm(status, `ldr x0, [x29, #${slots_base}]\n`);
			}

			// AAPCS64: slots past x0..x7 go in the caller's outgoing area at
			// [sp] at the moment of the bl. Lower sp, copy each overflow slot
			// down; sp is restored after the call (handled below).
			overflow_count = Math.max(0, total_slots - (NUM_REG_ARGS - start_reg));
			if (overflow_count > 0) {
				outgoing_size = Math.ceil((overflow_count * 8) / 16) * 16;
				emit_asm(status, `sub sp, sp, #${outgoing_size}\n`);
				const overflow_first = NUM_REG_ARGS - start_reg;
				for (let k = 0; k < overflow_count; k++) {
					emit_asm(status, `ldr x9, [x29, #${slots_base + (overflow_first + k) * 8}]\n`);
					emit_asm(status, `str x9, [sp, #${k * 8}]\n`);
				}
			}
		} else {
			// Non-variadic call.
			// A `view T` param (view_param_indices) consumes TWO consecutive
			// argument slots — (ptr, len) — matching the callee prologue's
			// pair spilling. So does a fat `string` param. Compute a slot
			// map first so spills, register loads, and the overflow area all
			// agree.
			const view_arg_set = new Set(node.view_param_indices ?? []);
			const string_arg_set = new Set<number>();
			// A fat `string` ARGUMENT consumes two slots — detection is by
			// the argument's static type, which stays correct even when the
			// callee signature is still generic. Interpolation helpers take
			// fat strings too (pattern + rendered args) — except the
			// writer-form mixes (PERF_PLAN items 10/8 remainder): a
			// kind-suffixed helper's numeric arguments (`i`/`u`/`f` after the
			// arity) consume ONE slot each — the raw value rides the
			// register, and the helper renders it into its own buffer (no
			// per-argument `to_string` malloc).
			const is_interp_call = node.name.startsWith("_string_interpolate_");
			const interp_kinds = is_interp_call ? parse_interp_name(node.name).kinds : null;
			for (let i = 0; i < node.params.length; i++) {
				if (!is_interp_call && (node.ref_param_indices ?? []).includes(i)) continue;
				if (is_interp_call) {
					// An unknown kind keeps the string pair (defensive — the
					// checker suffixes every mix it builds).
					if (
						!interp_kinds ||
						(interp_kinds[i - 1] !== "i" &&
							interp_kinds[i - 1] !== "u" &&
							interp_kinds[i - 1] !== "f")
					) {
						string_arg_set.add(i);
					}
				} else if (arg_is_string(node.params[i])) {
					string_arg_set.add(i);
				}
			}
			// A nullable SCALAR parameter (`int? p`) consumes two slots —
			// (value, flag) — matching the callee prologue's pair spilling.
			// Detection is by the checker-stamped callee param indices, then
			// the scalar shape distinguishes them from the nullable STRUCT
			// branch (which passes an address to combined storage).
			const nullable_scalar_arg_set = new Set<number>();
			for (let i = 0; i < node.params.length; i++) {
				if (!node.nullable_param_indices?.includes(i)) continue;
				const arg_type = (node.params[i] as any).type;
				const callee_param = node.resolved_function?.params?.[i];
				if (
					is_nullable_scalar_type(arg_type, status) ||
					(callee_param && is_nullable_scalar_type(callee_param.type, status))
				) {
					nullable_scalar_arg_set.add(i);
				}
			}
			const arg_slot: number[] = [];
			let total_slots = 0;
			for (let i = 0; i < node.params.length; i++) {
				arg_slot.push(total_slots);
				total_slots +=
					view_arg_set.has(i) || string_arg_set.has(i) || nullable_scalar_arg_set.has(i) ? 2 : 1;
			}
			// Evaluate each param into x0 (and x1 for a view pair) and spill
			// it to a dedicated stack slot, then load all slots into argument
			// registers right before the call. Evaluating an argument
			// expression can use x1..x7 as scratch (e.g. binary operators
			// hardcode x1/x2), so storing a result directly into its target
			// register would let a later argument clobber an earlier one
			// (e.g. `[a+1, a+2]` lost the second value).
			const has_args = total_slots > 0;
			let args_base = 0;
			if (has_args) {
				args_base = allocate_stack_space(status, total_slots * 8, 16);
			}
			// Evaluate params right-to-left, spilling each result to its slot.
			// Leaf scalar arguments (tranche H) skip the spill entirely: they
			// materialize directly into their argument register in the final
			// load stage below — a named leaf defers only when every sibling
			// argument is call-free (deferral moves its read past the
			// siblings' evaluation; a call could mutate an observable value).
			const arg_call_free = node.params.map((p) => tree_is_call_free(p, status, new Set()));
			// A struct constructor's parameters are its `#init`'s (the
			// implicit field-order init included).
			const fixed_callees = (
				node.resolved_function ??
				status.structs
					.find((s) => s.name === node.name && !s.is_simple_type)
					?.functions.find((f) => f.name === "#init")
			)?.params?.filter((p) => !p.is_self_param);
			const fixed_callee_param_type = (i: number) => fixed_callees?.[i]?.type;
			const arg_deferrable = (i: number): boolean => {
				if (start_reg + arg_slot[i] >= NUM_REG_ARGS) return false;
				// An array argument the fixed-array conversion rewrites (an
				// element pointer) takes the spill path.
				if (
					fixed_array_arg_kind(
						node.params[i],
						fixed_callee_param_type(i),
						!!node.ref_param_indices?.includes(i),
						status,
						true,
					)
				) {
					return false;
				}
				// A writer-form numeric interpolation argument takes its own
				// build path (the width re-narrowing above the spill) — never
				// the deferred materialization (a float leaf's build_operand
				// parks through d-registers, not the raw-bits x register).
				if (is_interp_call && interp_kinds && interp_kinds[i - 1] !== "s") return false;
				const param = node.params[i];
				if (param.node_type !== "value") return false;
				const raw = (param as ValueNode).value;
				if (typeof raw !== "string" || raw === "null") return false;
				const const_leaf = is_int_literal(raw) || raw === "true" || raw === "false";
				if (!const_leaf && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw)) return false;
				if (!const_leaf) {
					for (let j = 0; j < node.params.length; j++) {
						if (j !== i && !arg_call_free[j]) return false;
					}
				}
				return true;
			};
			const deferred_args: { param: BaseNode; slot: number }[] = [];
			for (let i = node.params.length - 1; i >= 0; i--) {
				const param = node.params[i];
				const param_type = (param as any).type?.name || "";
				const is_ref_param = node.ref_param_indices?.includes(i);
				// A `view string` argument passes as a (ptr, len) pair in
				// x0/x1 — a view VALUE passes through, an owned string is
				// wrapped with its strlen (the caller keeps ownership).
				if (view_arg_set.has(i)) {
					emit_view_string_arg(param, status);
					emit_asm(status, `str x0, [x29, #${args_base + arg_slot[i] * 8}]\n`);
					emit_asm(status, `str x1, [x29, #${args_base + (arg_slot[i] + 1) * 8}]\n`);
					continue;
				}
				// A fat `string` argument is already the (ptr, len) pair in
				// x0/x1 — spill both halves. A `null` literal (type rewritten
				// to the param's `string?` by the checker) zeroes BOTH halves:
				// its build leaves only x0 = 0, and x1 would carry garbage
				// into the callee.
				if (string_arg_set.has(i)) {
					// Reset-first: the flag reflects exactly THIS argument's
					// build (a literal/borrow arg leaves a stale true from an
					// earlier sibling's heap-result build, and recording it
					// would free rodata).
					status.last_result_is_heap = false;
					if (param.node_type === "value" && (param as ValueNode).value === "null") {
						emit_asm(status, `mov x0, #0\n`);
						emit_asm(status, `mov x1, #0\n`);
					} else {
						build_node(param, status);
						ensure_newline(status);
						// D3 transfer: a `mv string` parameter receives OWNED
						// bytes — the callee frees the pair at its exit. A donor
						// that does not itself own heap — a rodata literal (with
						// or without the `mv` keyword), a literal-alias local, a
						// borrow kept in a temp, a bare string param — is
						// materialized into an owned copy here. A heap-recorded
						// donor transfers as-is; its record drops in the
						// move_param walk below.
						if (
							callee_param_is_mv_string(node, i) &&
							!status.heap_strings?.has((param as ValueNode).value)
						) {
							emit_strdup(status);
							// The strdup is a bl — x8 is caller-saved, and this
							// call may be the sret destination preset (a
							// declaration's struct-return buffer or the in-place
							// push's spilled slot). Re-establish it before the
							// call goes out (mirrors the member-transfer branch).
							if (status.call_x8_preset) {
								if (status.struct_return_buffer_var) {
									emit_var_address(status, "x8", status.struct_return_buffer_var);
								} else if (status.call_x8_slot_offset !== undefined) {
									emit_asm(status, `ldr x8, [x29, #${status.call_x8_slot_offset}]\n`);
								}
							}
						}
					}
					emit_asm(status, `str x0, [x29, #${args_base + arg_slot[i] * 8}]\n`);
					emit_asm(status, `str x1, [x29, #${args_base + (arg_slot[i] + 1) * 8}]\n`);
					// STRUCT_PLAN_3 B1 cutover: a HEAP string result arg (a
					// method's uniformly-heap string return) is owned by this
					// call site — record the spill slot, free after the call.
					// EXCEPT a _Tuple_ ctor: its string params transfer RAW
					// into the tuple's fields (the element follows the arg's
					// ownership — the tuple-return normalization / the
					// destructured bindings' records take it over), so freeing
					// the arg after the ctor would orphan the element.
					if (status.last_result_is_heap && !String(node.name ?? "").startsWith("_Tuple_")) {
						heap_string_arg_slots.push(args_base + arg_slot[i] * 8);
					}
					status.last_result_is_heap = false;
					continue;
				}
				// An `Array<T>` argument that is itself a heap-array value (a
				// `heap_array_vars` local or an `Array<T>` param — both already
				// `struct Array_<T>*` pointers) must be forwarded directly
				// regardless of `ref`/non-`ref`: `.set` mutates in place
				// through the pointer, so neither `emit_address_of` (which
				// would pass `&slot`, a double pointer) nor a deref is wanted.
				const arr_arg_name = param.node_type === "value" ? (param as ValueNode).value : undefined;
				const arg_is_array_struct_val =
					!!arr_arg_name && !!status.heap_array_vars?.has(arr_arg_name);
				// A struct constructor's parameters are its `#init`'s (the
				// implicit field-order init included).
				const callee_fixed_param = fixed_callee_param_type(i);
				if (emit_fixed_array_arg(param, callee_fixed_param, !!is_ref_param, status, true)) {
					// The element pointer (see emit_fixed_array_arg).
				} else if (arg_is_array_struct_val) {
					build_node(param, status);
				} else if (param.node_type === "array" && param_type) {
					const arr = param as ArrayValuesNode;
					const label = `_arr_param_${array_param_counter++}`;
					const has_strings = arr.values.some(
						(v) => v.node_type === "value" && (v as ValueNode).value.startsWith('"'),
					);
					if (has_strings) {
						// Fat-string rows: each element is TWO quads (ptr label,
						// compile-time len) — 16 bytes, matching the callee's
						// string-element stride.
						const str_labels: (string | null)[] = [];
						arr.values.forEach((v, idx) => {
							if (v.node_type === "value" && (v as ValueNode).value.startsWith('"')) {
								const str_label = `_arr_str_${array_param_counter++}_${idx}`;
								register_static_literal(status, str_label, (v as ValueNode).value);
								str_labels.push(str_label);
							} else {
								str_labels.push(null);
							}
						});
						const row = arr.values
							.map((v, idx) => {
								const lbl = str_labels[idx];
								if (lbl) {
									return `.quad ${lbl}\n\t.quad ${string_literal_length((v as ValueNode).value)}`;
								}
								const raw = v.node_type === "value" ? get_raw_value(v as ValueNode, status) : "0";
								return `.quad ${raw}\n\t.quad 0`;
							})
							.join(", ");
						emit_asm(status, `${label}: ${row}\n.p2align 2\n`);
					} else {
						const values = arr.values
							.map((v) => (v.node_type === "value" ? get_raw_value(v as ValueNode, status) : "0"))
							.join(", ");
						emit_asm(status, `${label}: .quad ${values}\n.p2align 2\n`);
					}
					emit_asm(status, `adr x0, ${label}\n`);
				} else if (is_ref_param) {
					// A trait-typed REF param receives the ADDRESS of the
					// caller's boxed-handle slot: the callee boxes a new
					// conformer, reclaims the displaced handle through the
					// trait shim, and swaps the handle through the slot
					// (write-back). A trait local IS that slot — pass its
					// address and re-sync the cleanup anchor after the call.
					// (A class-backed conformer local is the same pointer-slot
					// shape and takes the generic class-local path below.)
					const callee_params = node.resolved_function?.params?.filter((p) => !p.is_self_param);
					const callee_param_type = callee_params?.[i]?.type;
					const callee_param_is_trait =
						!!callee_param_type && !!status.traits.find((t) => t.name === callee_param_type.name);
					const ref_arg_name = param.node_type === "value" ? (param as ValueNode).value : undefined;
					const arg_is_trait_typed =
						!!(param as any).type?.name &&
						!!status.traits.find((t) => t.name === (param as any).type?.name);
					if (
						callee_param_is_trait &&
						arg_is_trait_typed &&
						ref_arg_name !== undefined &&
						trait_class_for(status, ref_arg_name) !== undefined
					) {
						emit_var_address(status, "x0", ref_arg_name);
						ref_class_sync_names.push(ref_arg_name);
						ensure_newline(status);
						emit_asm(status, `str x0, [x29, #${args_base + arg_slot[i] * 8}]\n`);
						continue;
					}
					// A VALUE-struct conformer has no boxed-handle slot: its
					// storage is itself a trait object (vtable at offset 0), so
					// hand the callee a frame cell holding its address. Calls
					// through the param mutate the caller's struct in place.
					if (callee_param_is_trait && !arg_is_trait_typed) {
						const vt_name =
							(param as any).type?.name !== undefined
								? mono_type_name((param as any).type)
								: ref_arg_name !== undefined
									? status.variable_types?.get(ref_arg_name)?.name
									: undefined;
						const vs = vt_name
							? status.structs.find((st) => st.name === vt_name && !st.is_class)
							: undefined;
						if (vs) {
							const cell = allocate_stack_space(status, 8);
							emit_address_of(param, status);
							emit_asm(status, `str x0, [x29, #${cell}]\n`);
							emit_asm(status, `add x0, x29, #${cell}\n`);
							ensure_newline(status);
							emit_asm(status, `str x0, [x29, #${args_base + arg_slot[i] * 8}]\n`);
							continue;
						}
					}
					// A `ref` arg must pass the ADDRESS of the caller's slot so the
					// callee can reassign it. A CLASS local's slot holds the heap
					// pointer (it is an is_local_ref_var), so emit_address_of would
					// dereference it — pass the raw slot address instead so the
					// callee can store a new pointer back through it. A struct ref
					// local (e.g. `var ref Point p = a`) also is_local_ref_var, but
					// its slot holds a pointer to a struct that lives elsewhere; for
					// it the existing dereference (the struct's address) is correct,
					// so only divert class locals here. A `ref` class PARAM is
					// neither: its callee-saved register holds the instance while
					// the caller's slot address lives in ref_class_slots — pass that
					// slot address (otherwise the callee dereferences the instance
					// pointer and corrupts memory).
					const arg = node.params[i];
					const arg_name = arg.node_type === "value" ? (arg as ValueNode).value : undefined;
					let arg_is_class = false;
					if (arg_name) {
						const tn = (arg as any).type?.name ?? status.variable_types?.get(arg_name)?.name;
						// Trait-typed values are pointers like classes.
						arg_is_class =
							!!tn &&
							(!!status.structs.find((s) => s.name === tn && s.is_class) ||
								!!status.traits.find((t) => t.name === tn));
					}
					const ref_param_slot =
						arg_name !== undefined ? status.ref_class_slots?.get(arg_name) : undefined;
					if (ref_param_slot !== undefined) {
						emit_ref_class_param_slot(status, ref_param_slot, arg_name!, ref_class_param_reload);
					} else if (arg_name !== undefined && is_local_ref_var(arg_name, status) && arg_is_class) {
						emit_var_address(status, "x0", arg_name);
						ref_class_sync_names.push(arg_name);
					} else {
						// A `ref string` slot whose displaced pair the caller
						// owns: capture the pair into a frame temp BEFORE the
						// call (the callee may read the target first, and the
						// callee sees only the pointer — it cannot know the old
						// pair's ownership). Freed right after the bl.
						const callee_params = node.resolved_function?.params?.filter((p) => !p.is_self_param);
						const callee_param_type = callee_params?.[i]?.type;
						if (
							callee_param_type?.name === "string" &&
							!callee_param_type.is_view &&
							!callee_param_type.is_array
						) {
							// A literal/borrow-initialized local carries the
							// runtime string owns-flag: its displaced pair is
							// rodata on the first pass (flag 0 — must not free)
							// and heap after a store established ownership
							// (flag 1 — must free). The flag path governs EVERY
							// call over such a slot, even one the static record
							// now vouches heap (a mark from an earlier definite
							// call) — the record can't see iterations, the flag
							// can.
							const arg_value_name =
								arg.node_type === "value" ? (arg as ValueNode).value : undefined;
							const own_flag =
								arg_value_name !== undefined
									? status.string_owns_flags?.get(arg_value_name)
									: undefined;
							const callee_writes =
								arg_value_name !== undefined && node.resolved_function
									? scan_ref_string_param_writes(node.resolved_function)
									: undefined;
							const definitely_stored =
								callee_writes !== undefined &&
								callee_params?.[i] !== undefined &&
								callee_writes.has(callee_params[i].name);
							if (arg_value_name !== undefined && own_flag !== undefined) {
								const capture_offset = allocate_stack_space(status, 16);
								emit_address_of(arg, status);
								emit_asm(status, `ldr x9, [x0]\n`);
								emit_asm(status, `ldr x10, [x0, #8]\n`);
								emit_asm(status, `str x9, [x29, #${capture_offset}]\n`);
								emit_asm(status, `str x10, [x29, #${capture_offset + 8}]\n`);
								ref_string_flag_reclaims.push({
									offset: capture_offset,
									flag: own_flag,
									set_on_call: definitely_stored,
								});
								// Only a DEFINITE store vouches the slot ends up
								// heap-owned: a may-store callee may skip it and
								// leave the rodata/borrowed pair in place, and a
								// heap record behind it would make the scope-exit
								// free reclaim that pair (invalid free).
								if (definitely_stored) mark_heap_string(status, arg_value_name);
							} else {
								const slot_plan = ref_string_slot_plan(arg, status, false);
								if (slot_plan?.kind === "owned_local" || slot_plan?.kind === "owned_field") {
									const capture_offset = allocate_stack_space(status, 16);
									emit_address_of(arg, status);
									emit_asm(status, `ldr x9, [x0]\n`);
									emit_asm(status, `ldr x10, [x0, #8]\n`);
									emit_asm(status, `str x9, [x29, #${capture_offset}]\n`);
									emit_asm(status, `str x10, [x29, #${capture_offset + 8}]\n`);
									ref_string_reclaim_offsets.push({ offset: capture_offset, arg });
								} else if (slot_plan?.kind === "adopting_local" && slot_plan.mark_heap) {
									// The slot held rodata/borrowed bytes — nothing
									// to free. A DEFINITE store leaves an OWNED pair
									// in the slot: record the heap ownership so the
									// scope-exit free releases it. A may-store keeps
									// the record clear (a skipped store would leave
									// the rodata/borrowed pair for that free).
									if (definitely_stored) mark_heap_string(status, slot_plan.name);
								}
							}
						}
						emit_address_of(arg, status);
					}
				} else if (
					// STRUCT_PLAN_3 B4/T2 — a value-struct conformer argument to
					// a `mv Trait` parameter is boxed at the call site: the
					// callee owns (and frees) a heap instance whose first word
					// is the conformer's vtable. Unrecorded (rodata/borrow)
					// string fields are strdup'd in place — the box's destroy
					// frees every string field — and the checker stamped the
					// arg mv-owned (move_owned_param_indices), so the donor's
					// records drop and its teardown is suppressed post-call. A
					// BARE trait param skips this branch: the T3 stack-copy
					// convention passes the caller value's address directly.
					node.params[i].node_type === "value" &&
					!!status.traits.find(
						(t) =>
							t.name ===
							node.resolved_function?.params?.filter((p) => !p.is_self_param)[i]?.type.name,
					) &&
					node.resolved_function?.params?.filter((p) => !p.is_self_param)[i]?.is_moved &&
					(() => {
						// A bare variable's ValueNode.type can be unset after
						// monomorphization — resolve the donor's type from its
						// declaration (the same fallback the string/enum gates
						// in the post-call mv loop use).
						const donor = (node.params[i] as ValueNode).value;
						const decl = all_scope_frames(status)
							.flat()
							.find((d) => d.name === donor);
						const tname = decl?.type?.name ? mono_type_name(decl.type) : param_type;
						return !!status.structs.find(
							(st) => st.name === tname && !st.is_simple_type && !st.is_class && !st.is_generic,
						);
					})()
				) {
					const arg_struct = boxable_value_struct_arg(status, node.params[i])!;
					emit_box_value_struct_arg(
						status,
						node.params[i],
						arg_struct,
						args_base + arg_slot[i] * 8,
					);
					continue;
				} else if (nullable_scalar_arg_set.has(i)) {
					// A nullable SCALAR parameter arrives as a (value, flag) pair:
					//   - `null` literal → both halves zero.
					//   - bare nullable VARIABLE → its value and its `<v>_has`
					//     flag word (both slot-resident).
					//   - anything else → the value and flag = 1 (assumed
					//     non-null).
					emit_nullable_scalar_arg(node.params[i], param_type.name, status);
					emit_asm(status, `str x0, [x29, #${args_base + arg_slot[i] * 8}]\n`);
					emit_asm(status, `str x1, [x29, #${args_base + (arg_slot[i] + 1) * 8}]\n`);
					continue;
				} else if (node.nullable_param_indices?.includes(i)) {
					// A nullable struct value parameter (`T? p`) needs combined
					// `[struct | flag]` storage at the call site so the callee
					// can read the flag at `[param_ptr + struct_size]`. Handle
					// each arg shape:
					//   - bare nullable-struct VARIABLE: address of its combined
					//     storage (the local reserves `struct_size + 8`).
					//   - `null` literal: a zero'd region (flag = 0).
					//   - non-null rvalue (constructor, call, etc.): materialise
					//     into a combined region with value + flag = 1.
					emit_nullable_struct_arg(node.params[i], param_type, status);
				} else if (
					is_struct_type(param_type, status) ||
					is_enum_with_data_type(param_type, status)
				) {
					// TRANSFER arg (a `mv T` parameter of a pass-by-value
					// mv struct — move_owned_param_indices): the callee's
					// seeded records free EVERY direct string field at its
					// exit, so unrecorded (rodata/borrow) fields must be
					// strdup'd IN PLACE before the call — a freed static
					// literal is a crash. Recorded fields are already heap and
					// transfer raw. Must run before the bl: the callee's exit
					// frees run during the call.
					// B1 full cutover: a `mv T` PARAMETER of a declared-
					// mv struct takes the same row even when the check-side
					// stamp is absent (its pbv gate excludes mv types).
					const callee_param_moved = !!node.resolved_function?.params?.filter(
						(p) => !p.is_self_param,
					)[i]?.is_moved;
					// A NAMED donor only: a fresh construction temp (rewritten
					// to a `_recv_N`-style value) has no owner and no records —
					// the callee byte-copies it and the temp dies. Strdup'ing
					// its fields in place would hand the copy to a corpse.
					const transfer_var_name =
						node.params[i].node_type === "value" ? (node.params[i] as ValueNode).value : undefined;
					const donor_is_named =
						!!transfer_var_name &&
						!is_compiler_temp_name(transfer_var_name) &&
						all_scope_frames(status)
							.flat()
							.some((d) => d.name === transfer_var_name);
					// A hoisted tuple literal (`take([2, "b"])`) is the
					// exception: its literal string elements are rodata the
					// callee would free. Not for a constructor, which stores
					// the tuple as it is.
					const donor_is_tuple_temp =
						!!transfer_var_name &&
						!status.structs.some((s) => s.name === node.name) &&
						is_compiler_temp_name(transfer_var_name) &&
						all_scope_frames(status)
							.flat()
							.some((d) => d.name === transfer_var_name && !!d.type?.name?.startsWith("_Tuple_"));
					if (
						(node.move_owned_param_indices?.includes(i) ||
							(callee_param_moved && (donor_is_named || donor_is_tuple_temp))) &&
						node.params[i].node_type === "value"
					) {
						const strdups = own_transferred_strings(
							node.params[i],
							resolve_struct_name(
								param_type,
								(param as { type?: { type_args?: Type[] } }).type?.type_args,
								status,
							),
							status,
						);
						if (strdups && status.call_x8_preset) {
							if (status.struct_return_buffer_var) {
								emit_var_address(status, "x8", status.struct_return_buffer_var);
							} else if (status.call_x8_slot_offset !== undefined) {
								// The in-place push's spilled slot address (see
								// build_in_place_push.ts) — not a nameable local.
								emit_asm(status, `ldr x8, [x29, #${status.call_x8_slot_offset}]\n`);
							}
						}
					}
					// OWNED value-struct parameter (pass-by-value): materialize
					// a normalized stack copy — struct-copy the argument, then
					// strdup its string fields — and pass the copy's address.
					// The callee owns the copy (its seeded records free the
					// fields at scope exit), so the caller's variable is never
					// aliased or mutated. The registry gate mirrors the C
					// caller: in split builds the pre-pass only registered USER
					// functions, so a call into the precompiled system library
					// keeps by-address aliasing (its callee cannot seed). The
					// arg struct resolves through the type args — a generic
					// call site carries `Box` + [string], and only the mono
					// `Box_string` has the substituted (string) field layout.
					const arg_struct = status.structs.find(
						(st) =>
							st.name ===
								resolve_struct_name(
									param_type,
									(param as { type?: { type_args?: Type[] } }).type?.type_args,
									status,
								) &&
							!st.is_simple_type &&
							!st.is_class &&
							!st.is_generic,
					);
					if (
						node.owned_value_param_indices?.includes(i) &&
						arg_struct &&
						!(arg_struct.traits ?? []).length &&
						direct_string_fields(arg_struct).length > 0 &&
						status.normalized_struct_returners?.has(func_name) &&
						!status.func_address_taken?.has(func_name)
					) {
						const mono_name = arg_struct.name;
						const struct_size = get_struct_size(mono_name, status);
						const off = allocate_stack_space(status, struct_size);
						emit_struct_address(node.params[i], status);
						ensure_newline(status);
						emit_asm(status, `mov x1, x0\n`);
						emit_asm(status, `add x0, x29, #${off}\n`);
						for (let b = 0; b < struct_size; b += 8) {
							emit_asm(status, `ldr x2, [x1, #${b}]\n`);
							emit_asm(status, `str x2, [x0, #${b}]\n`);
						}
						emit_asm(status, `add x0, x29, #${off}\n`);
						// X8 may hold the pending sret destination for THIS call
						// (a `var p = callee(...)` initializer presets x8 before
						// the args are built). The strdup calls below are bls —
						// x8 is caller-saved — so re-establish the preset after
						// them instead of staging x8 through the optimizer.
						emit_string_field_strdups_at(status, mono_name, "x0");
						if (status.call_x8_preset) {
							if (status.struct_return_buffer_var) {
								emit_var_address(status, "x8", status.struct_return_buffer_var);
							} else if (status.call_x8_slot_offset !== undefined) {
								// The in-place push's spilled slot address (see
								// build_in_place_push.ts) — not a nameable local.
								emit_asm(status, `ldr x8, [x29, #${status.call_x8_slot_offset}]\n`);
							}
						}
					} else {
						emit_struct_address(node.params[i], status);
					}
				} else if (
					// Writer-form interpolation numeric argument: the raw value
					// (bits in x0 — floats ride integer registers) spills to its
					// ONE slot. A sub-64-bit int argument is re-narrowed here:
					// the value paths keep operands width-aware, but an op result
					// can leave un-narrowed upper bits (an `int8 + 1` sum's true
					// value wraps mod 2^8), and the helper's digit loop reads the
					// full register.
					is_interp_call &&
					interp_kinds &&
					(interp_kinds[i - 1] === "i" || interp_kinds[i - 1] === "u")
				) {
					build_node(node.params[i], status);
					ensure_newline(status);
					const arg_info = get_built_in_type(type_from_value_node(node.params[i])?.name);
					if (arg_info && arg_info.kind === "int" && (arg_info.bytes ?? 8) < 8) {
						// Same-WIDTH forms only: `sxtw x0, w0` reads the w-view
						// of the x register, which the liveness model treats as
						// a separate register — the load feeding it then looks
						// dead and the optimizer deletes it. The shift pairs and
						// masks below read and write the SAME x register, so the
						// value's liveness is visible end to end.
						// Storage width is `bytes` — `int`/`uint` keep their
						// 32-bit literal RANGE but live in a full word, and
						// their `to_string` renders the whole word.
						const width = (arg_info.bytes ?? 8) * 8;
						if (arg_info.signed) {
							const shift = 64 - width;
							emit_asm(status, `lsl x0, x0, #${shift}\n`);
							emit_asm(status, `asr x0, x0, #${shift}\n`);
						} else if (width === 8) {
							emit_asm(status, `and x0, x0, #255\n`);
						} else if (width === 16) {
							emit_asm(status, `and x0, x0, #65535\n`);
						} else {
							emit_asm(status, `and x0, x0, #0xFFFFFFFF\n`);
						}
						ensure_newline(status);
					}
					emit_asm(status, `str x0, [x29, #${args_base + arg_slot[i] * 8}]\n`);
					continue;
				} else if (arg_deferrable(i)) {
					deferred_args.push({ param: node.params[i], slot: arg_slot[i] });
					continue;
				} else {
					build_node(node.params[i], status);
					// The in-place push window: an argument build may `bl`
					// (string concat, nested scalar calls) — x8 is caller-saved,
					// so re-establish the spilled sret destination after each
					// argument (build_in_place_push.ts). The leaf emitters
					// (immediates, char literals, param/slot loads) terminate
					// their own lines, so no newline guard is needed here.
					if (status.call_x8_preset && status.call_x8_slot_offset !== undefined) {
						emit_asm(status, `ldr x8, [x29, #${status.call_x8_slot_offset}]\n`);
					}
				}
				ensure_newline(status);
				// A capturing lambda arg's descriptor sits in its spill slot
				// after the call — recorded for post-call reclamation.
				if (lambda_arg_indices.has(i)) {
					lambda_arg_slots.push(args_base + arg_slot[i] * 8);
				}
				emit_asm(status, `str x0, [x29, #${args_base + arg_slot[i] * 8}]\n`);
			}

			// Load each spilled argument into its target register. For struct
			// constructors x0 is the destination (set up below), so it's never a
			// param target; for ordinary calls param 0 goes in x0. Arguments
			// beyond the 8 register slots are spilled to the outgoing stack-arg
			// area below, not to a register. Slot indices (not param indices)
			// drive the mapping — a view arg occupies two consecutive slots.
			if (has_args) {
				for (let s = 0; s < total_slots; s++) {
					const slot = start_reg + s;
					if (slot >= NUM_REG_ARGS) continue;
					const reg = param_regs[slot];
					if (reg === "x0") continue;
					const deferred = deferred_args.find((d) => d.slot === s);
					if (deferred) continue;
					emit_asm(status, `ldr ${reg}, [x29, #${args_base + s * 8}]\n`);
				}
			}
			// Deferred leaf arguments (tranche H): materialize directly into
			// their argument registers — every evaluation is complete.
			// DESCENDING slot order: a leaf whose build_operand falls back to
			// build_node parks its value through x0 (func refs, globals, ref
			// scalars) — that may only clobber registers not yet parked, so x0
			// materializes last.
			deferred_args.sort((a, b) => b.slot - a.slot);
			for (const d of deferred_args) {
				const slot = start_reg + d.slot;
				if (slot >= NUM_REG_ARGS) continue;
				build_operand(d.param, param_regs[slot], status);
				ensure_newline(status);
			}
			// The arg-0 load waits until AFTER the deferred materializations:
			// a leaf that parks its value through x0 would otherwise clobber
			// the loaded arg-0 register (and the dead-mv pass would then
			// delete the load as redundant — the value never reached the call).
			// A deferred slot-0 leaf already materialized last in the loop
			// above, so only the non-deferred case needs the late load.
			if (has_args && !is_struct) {
				const deferred0 = deferred_args.find((d) => start_reg + d.slot === 0);
				if (!deferred0) {
					emit_asm(status, `ldr x0, [x29, #${args_base}]\n`);
				}
			}
			// A struct-returning CALLEE receives its destination in x8 — but a
			// struct-returning call ARGUMENT (e.g. `next(build(1, "one"))`)
			// overwrote x8 with its own sret buffer while the arguments were
			// AAPCS64: arguments past x0..x7 go in the caller's outgoing area,
			// which must be at [sp] at the moment of the bl. Lower sp by the
			// outgoing area size and copy each overflow arg from its spill slot
			// into the outgoing area; restore sp right after the call. Skip
			// when there's no overflow (the common case).
			overflow_count = Math.max(0, total_slots - (NUM_REG_ARGS - start_reg));
			if (overflow_count > 0) {
				outgoing_size = Math.ceil((overflow_count * 8) / 16) * 16;
				emit_asm(status, `sub sp, sp, #${outgoing_size}\n`);
				const overflow_first = NUM_REG_ARGS - start_reg;
				for (let k = 0; k < overflow_count; k++) {
					emit_asm(status, `ldr x9, [x29, #${args_base + (overflow_first + k) * 8}]\n`);
					emit_asm(status, `str x9, [sp, #${k * 8}]\n`);
				}
			}
		}

		// A class constructor's destination is its staged malloc pointer,
		// regardless of the enclosing function's sret status — the
		// return-buffer path below is for VALUE structs only (a class ctor
		// here would initialize the caller's out slot and orphan the staged
		// pointer: the -32-at-ret imbalance on allmark's parse).
		if (is_struct && is_struct.is_class) {
			emit_asm(status, `ldr x0, [sp]\n`);
		} else if (is_struct && status.call_x8_preset && status.call_x8_slot_offset !== undefined) {
			// In-place construction window: the ctor's destination is the
			// spilled slot address (the append slot, or the NRVO donor's sret
			// buffer) — load it into x0, the ctor's hidden destination param.
			emit_asm(status, `ldr x0, [x29, #${status.call_x8_slot_offset}]\n`);
		} else if (is_struct && status.struct_return_buffer) {
			// Reload the incoming sret pointer from its frame slot (see the
			// matching reload above): x8 may have been clobbered by any call
			// emitted between the prologue and here.
			if (status.return_buffer_stack_offset !== undefined) {
				emit_asm(status, `ldr x8, [x29, #${status.return_buffer_stack_offset}]\n`);
			}
			emit_asm(status, `mov x0, ${status.struct_return_buffer}\n`);
		} else if (is_struct && !is_struct.is_class) {
			emit_asm(status, `add x0, x29, #${value_struct_dest_offset}\n`);
		} else if (!is_struct && node.type?.name && !status.call_x8_preset) {
			// An ARRAY, view or pointer result is one word (x0/x1) even when
			// its element is a struct — never sret (build_function_node).
			const word_result = !!(node.type.is_array || node.type.is_view || node.type.is_pointer);
			const return_struct =
				!word_result &&
				status.structs.find((s) => s.name === node.type!.name && !s.is_simple_type && !s.is_class);
			// An enum-with-data return rides the same sret convention (see
			// build_function_node) — preset x8 with a caller-owned temp so the
			// result blob lands in THIS frame instead of the callee's dead one.
			const return_enum_size = word_result
				? undefined
				: get_enum_sret_size(node.type?.name, status);
			// A nullable SCALAR return (`out int?`) also rides sret: the
			// buffer holds the value (padded to a word) + the `_has` flag
			// word, so the callee can write the null/non-null bit.
			const nullable_scalar_ret = is_nullable_scalar_type(node.type, status);
			if (return_struct || return_enum_size !== undefined || nullable_scalar_ret) {
				// A nullable struct return's temp must hold both the struct value
				// AND its companion `_has` flag (struct_size + 8 bytes), so the
				// callee can write the null/non-null bit at [temp + struct_size].
				// (Nullable enums are always simple — `?` on enums with
				// associated data is a checker error — so they take the
				// nullable_scalar_ret arm, not this one.)
				const nullable_ret = is_nullable_struct_type(node.type, status);
				const struct_size = return_struct
					? get_struct_size(node.type!.name, status)
					: nullable_scalar_ret
						? 8
						: return_enum_size!;
				const total = nullable_ret || nullable_scalar_ret ? struct_size + 8 : struct_size;
				const temp_name = `_call_ret_${temp_counter++}`;
				const offset = allocate_stack_space(status, total);
				status.stack_offsets!.set(temp_name, offset);
				if (nullable_ret || nullable_scalar_ret) {
					status.stack_offsets!.set(has_flag_name(temp_name), offset + struct_size);
				}
				// The callee copies its result through the incoming sret pointer,
				// so x8 MUST hold a valid destination here — even when the
				// ENCLOSING function itself returns a struct (its own sret
				// pointer is spilled in the frame and reloaded at its returns;
				// x8 currently holds caller-saved garbage). Only a pre-set
				// destination (call_x8_preset, a struct declaration
				// initialiser) suppresses this.
				emit_asm(status, `add x8, x29, #${offset}\n`);
			}
		}

		// Candidates are keyed by SOURCE name, but a nested callee emits
		// under its uniquified label (`main_skip_ws`), so look it up by the
		// resolved function's own name — and only take the candidate that
		// IS that function (a same-named function elsewhere is a different
		// body). Top-level callees keep their name as their label.
		const nested_callee = node.resolved_function?.label_name ? node.resolved_function : undefined;
		const inline_candidate = nested_callee
			? status.inline_functions?.get(nested_callee.name) === nested_callee
				? nested_callee
				: undefined
			: status.inline_functions?.get(func_name);
		// Inline candidates are small functions and don't expect > 8 params;
		// the inline path also can't accept a pre-lowered outgoing-arg area,
		// so disable inlining when this call has overflow args — or inline
		// lambda args (the inline body bypasses the post-call descriptor
		// reclamation below). A CLOSURE callee (a declaration-lambda called
		// directly — is_closure_callee prepends a NULL env) is excluded too:
		// the spliced body would read the shifted argument registers as its
		// parameters.
		if (
			inline_candidate &&
			(inline_candidate as any).node_type === "func" &&
			!is_struct &&
			!is_closure_callee &&
			(node as any).variadic_param_index === undefined &&
			overflow_count === 0 &&
			lambda_arg_slots.length === 0 &&
			// The splice returns before the post-call cleanup below: a call
			// site that owes any (heap string-arg copies, displaced ref
			// pairs, ref class syncs) keeps the `bl`.
			heap_string_arg_slots.length === 0 &&
			ref_string_reclaim_offsets.length === 0 &&
			ref_string_flag_reclaims.length === 0 &&
			ref_class_sync_names.length === 0 &&
			ref_class_param_reload.length === 0
		) {
			const inlined = build_inline_function(inline_candidate as FunctionNode, status);
			if (inlined) {
				// A `ref` param writes through to the caller's storage: drop
				// the pinned-address caches a call would drop (see below).
				if ((inline_candidate as FunctionNode).params.some((p) => p.type?.is_ref)) {
					if (status.buffer_data_cache) {
						for (const k of Array.from(status.buffer_data_cache.keys())) {
							if (k.includes(".")) status.buffer_data_cache.delete(k);
						}
					}
					status.array_ptr_cache?.clear();
				}
				return;
			}
		}

		emit_asm(status, `bl ${func_name}\n`);

		// The captured `ref string` displaced pairs (see the ref-arg
		// marshalling): the callee may have assigned through the slot, so
		// the caller frees the pair it vouched for owning. x0/x1 hold the
		// call's return value — preserve both across the free (a string
		// return is the (ptr, len) pair).
		if (ref_string_reclaim_offsets.length > 0 || ref_string_flag_reclaims.length > 0) {
			emit_asm(status, `str x0, [sp, #-16]!\n`);
			emit_asm(status, `str x1, [sp, #-16]!\n`);
			for (const { offset, arg } of ref_string_reclaim_offsets) {
				// A callee that stored nothing left the pair in place: it is
				// still the variable's.
				const kept = `.Lkept_ref_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				emit_address_of(arg, status);
				ensure_newline(status);
				emit_asm(status, `ldr x9, [x0]\n`);
				emit_asm(status, `ldr x0, [x29, #${offset}]\n`);
				emit_asm(status, `cmp x0, x9\n`);
				emit_asm(status, `b.eq ${kept}\n`);
				emit_free(status);
				emit_asm(status, `${kept}:\n`);
			}
			for (const reclaim of ref_string_flag_reclaims) {
				// Free the displaced pair only when the runtime owns-flag says
				// the slot owned heap (iteration 1 of a loop displaces rodata).
				const skip = `.Lskip_refown_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				emit_asm(status, `ldr x9, [x29, #${reclaim.flag}]\n`);
				emit_asm(status, `cbz x9, ${skip}\n`);
				emit_asm(status, `ldr x0, [x29, #${reclaim.offset}]\n`);
				emit_free(status);
				emit_asm(status, `${skip}:\n`);
				if (reclaim.set_on_call) {
					// A definite wholesale store through the param leaves the
					// slot heap-owned (the store strdup's non-heap RHS) — the
					// NEXT capture over this slot must free its displaced pair.
					emit_asm(status, `mov x9, #1\n`);
					emit_asm(status, `str x9, [x29, #${reclaim.flag}]\n`);
				}
			}
			emit_asm(status, `ldr x1, [sp], #16\n`);
			emit_asm(status, `ldr x0, [sp], #16\n`);
		}

		// `ref` value-struct params: the callee's string-field stores write
		// through to the caller's argument — transfer the callee's
		// definitely-executed stores onto the caller's records so its scope
		// exit frees them (the callee's own records die at return).
		{
			const callee = (node as unknown as { resolved_function?: FunctionNode }).resolved_function;
			if (callee && !callee.params?.some((p) => p.is_self_param)) {
				transfer_ref_param_field_records(callee, node.params, status, (name) => {
					return (
						!!status.scoped_declarations?.some((d) => d.name === name) &&
						!is_local_ref_var(name, status)
					);
				});
			}
		}

		// A float-returning callee hands its result back in d0 (the d0
		// return convention). Bit-cast to x0 so every existing consumer
		// (build_float_operand's fallback, declarations, assignments) keeps
		// seeing the raw pattern in x0. A `ptr T` result over a float
		// pointee (the element-borrow `slot_ptr` primitive) returns the
		// ADDRESS in x0 — its type NAME is the pointee's, so the pointer
		// flag gates this marshal or the returned address is destroyed.
		if (is_float_type(node.type.name) && !node.type.is_pointer) {
			emit_asm(status, `fmov x0, d0\n`);
		}

		// Free the outgoing stack-arg area now that the call has read it.
		// Restoring sp here (before any post-call code that uses sp — e.g.
		// popping the class-constructor pointer below) keeps the rest of the
		// path unchanged.
		if (outgoing_size > 0) {
			emit_asm(status, `add sp, sp, #${outgoing_size}\n`);
		}

		// A non-inlined call may (transitively, via a `ref`/`var`/`mv` receiver
		// or argument) reallocate any Buffer reachable from its parameters,
		// including a cached field buffer such as `obj.field`. The emitter can't
		// see through the callee, so conservatively drop every field-buffer
		// cache entry here (local-variable entries, which have no ".", are left
		// alone — they are only reassigned by the explicit paths above). This
		// keeps field-aware Buffer.data hoisting sound without sacrificing the
		// local-buffer wins (nsieve, lru, …).
		if (status.buffer_data_cache) {
			for (const k of Array.from(status.buffer_data_cache.keys())) {
				if (k.includes(".")) status.buffer_data_cache.delete(k);
			}
		}
		// Fixed-array pointer cache: a ref arg may write the index (or the
		// callee may reassign anything reachable), so drop every entry —
		// the next access re-fills. Fixed-array storage itself cannot mv,
		// but the pinned address is only valid for the index it was built
		// with, and the callee may change it.
		if (status.array_ptr_cache && status.array_ptr_cache.size > 0) {
			status.array_ptr_cache.clear();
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
		// callee-saved register still holds the pre-call instance (possibly
		// already freed by the callee) — reload it from the slot so subsequent
		// field access / method calls target the live instance. x9 is
		// caller-saved scratch (free right after the call); x0 (return value) is
		// preserved across the reload.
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

		// Inline capturing lambda args were borrowed by the call — reclaim
		// their one-shot heap descriptors from the spill slots (x0 preserved).
		emit_dispose_lambda_args_a64(status, lambda_arg_slots);

		// STRUCT_PLAN_3 B1 cutover: free the HEAP string-result arg copies
		// this call site owns (their (ptr,len) pairs still sit in the spill
		// slots; x0 holds the call's result — park it across each free).
		if (heap_string_arg_slots.length > 0) {
			emit_asm(status, `str x0, [sp, #-16]!\n`);
			for (const slot of heap_string_arg_slots) {
				emit_asm(status, `ldr x0, [x29, #${slot}]\n`);
				emit_free(status);
			}
			emit_asm(status, `ldr x0, [sp], #16\n`);
		}

		if (
			!is_struct &&
			node.type?.name &&
			!status.call_x8_preset &&
			!node.type.is_array &&
			!node.type.is_view &&
			!node.type.is_pointer
		) {
			const return_struct = status.structs.find(
				(s) => s.name === node.type!.name && !s.is_simple_type && !s.is_class,
			);
			const return_enum_size = get_enum_sret_size(node.type?.name, status);
			// A nullable SCALAR return rides the same `_call_ret_` temp; leave
			// x0 = the temp address so consumers (load_nullable_has, `??`)
			// can read the value at +0 and the flag word at +8.
			const nullable_scalar_ret = is_nullable_scalar_type(node.type, status);
			if (return_struct || return_enum_size !== undefined || nullable_scalar_ret) {
				const temp_name = `_call_ret_${temp_counter - 1}`;
				const offset = status.stack_offsets!.get(temp_name)!;
				emit_asm(status, `add x0, x29, #${offset}\n`);
			}
		}
	}

	build_swap_params(node, status);

	// For struct constructors with a temp, load temp address into x0. The
	// class pop runs unconditionally — the staged malloc pointer is pushed
	// for every class ctor (line ~222) and must be popped even inside a
	// value-struct-returning function (where struct_return_buffer is set).
	if (is_struct && is_struct.is_class) {
		emit_asm(status, `ldr x0, [sp], #16\n`);
	} else if (is_struct && status.struct_return_buffer) {
		// A value-struct `_init` leaves x0 at its own internal temp, NOT at
		// the destination — and the return-buffer path above placed this
		// value straight at the ENCLOSING function's sret slot. Reload that
		// slot so a caller that reads x0 as "the fresh value's address"
		// (e.g. a swap's replacement) copies the real value instead of the
		// callee's dead frame (the corrupt `List<MarkdownNode>` header).
		if (status.return_buffer_stack_offset !== undefined) {
			emit_asm(status, `ldr x0, [x29, #${status.return_buffer_stack_offset}]\n`);
		} else {
			emit_asm(status, `mov x0, ${status.struct_return_buffer}\n`);
		}
	} else if (is_struct && !status.struct_return_buffer) {
		if (status.call_x8_preset && status.call_x8_slot_offset !== undefined) {
			// In-place construction window: the value's home is the spilled
			// slot, not a `_temp_N` — reload its address for consumers (same
			// invariant as the temp reload below).
			emit_asm(status, `ldr x0, [x29, #${status.call_x8_slot_offset}]\n`);
		} else {
			const temp_addr = `_temp_${temp_counter - 1}`;
			const offset = status.stack_offsets!.get(temp_addr)!;
			emit_asm(status, `add x0, x29, #${offset}\n`);
			// `T(...) + [ ... ]` in an expression position (e.g. a call arg or
			// return value) lands in the temp above; apply the named-field
			// overrides to that same temp, then restore x0 (building the
			// override values may have clobbered it).
			if (node.field_overrides?.length) {
				// The constructor seeded each overridden field with its DEFAULT;
				// a non-literal default was evaluated fresh into the temp and is
				// owned by the temp alone — reclaim it before the override store
				// (a compiler-temp destination keeps raw stores, so no
				// heap_string_fields record exists to key the reclaim on).
				// STRUCT_PLAN_3 B1 cutover: an OWNING struct's seed is ALWAYS
				// heap (every string seed is strdup'd), so every overridden
				// field's seed is displaced here — and the override store takes
				// the TYPED lowering (owning_temp_carrier): it strdup's the
				// override value (the first-write skips the displaced free the
				// pre-reclaim just handled), so the bytes that land in the
				// destination are heap-owned and its destroy never frees a raw
				// borrow.
				const ctor_struct = status.structs.find(
					(s) => s.name === node.name && !s.is_simple_type && !s.is_class,
				);
				const owning_carrier = !!ctor_struct && owns_strings_uniformly(ctor_struct);
				if (ctor_struct) {
					for (const fname of ctor_heap_displaced_string_fields(
						ctor_struct,
						node.field_overrides,
						(seed) => is_owned_heap_temp(seed, status),
					)) {
						const field_off = get_field_offset(ctor_struct.name, fname, status);
						emit_asm(status, `ldr x0, [x29, #${offset + field_off}]\n`);
						emit_free(status);
					}
				}
				emit_field_overrides(temp_addr, node, build_node, status, "", "", {
					owning_temp_carrier: owning_carrier,
				});
				emit_asm(status, `add x0, x29, #${offset}\n`);
			}
		}
	}

	if (node.name.startsWith("_string_interpolate_")) {
		status.interpolate_string_counts.add(node.params.length - 1);
		// A kind-suffixed name (writer-form numeric arguments) collects its
		// FULL name — the mix helper is emitted per-TU (see build.ts's
		// helper generator).
		if (parse_interp_name(node.name).kinds) status.interpolate_mixed.add(node.name);
		status.last_result_is_heap = true;
	}

	if (
		status.heap_returning_functions?.has(node.name) ||
		(node.resolved_function?.label_name !== undefined &&
			status.heap_returning_functions?.has(node.resolved_function.label_name))
	) {
		status.last_result_is_heap = true;
	}

	// A `mv out string` call transfers ownership by signature (the checker
	// stamps owned_return) — the caller owns and must free the result, even
	// when the callee isn't in heap_returning_functions.
	if (
		(node as unknown as { owned_return?: boolean }).owned_return &&
		node.type?.name === "string" &&
		!node.type.is_view
	) {
		status.last_result_is_heap = true;
	}

	if (node.move_param_indices?.length) {
		for (const idx of node.move_param_indices) {
			const param = node.params[idx];
			if (param?.node_type === "value") {
				// D3 transfer: a `mv string` argument hands the buffer to the
				// callee — it frees the pair at its exit, so the donor's
				// scope-exit free is suppressed (statically via `moved` and,
				// for a conditional call site, through the runtime owns-flag).
				// A donor that owns nothing took the materialized-copy strdup
				// at the arg build above and has no record to drop.
				const vname = (param as { value?: string }).value;
				const decl = all_scope_frames(status)
					.flat()
					.find((d) => d.name === vname);
				// (An `Array<string>` is named by its element: not a string.)
				const tname = decl?.type?.is_array
					? undefined
					: (decl?.type?.name ?? (param as { type?: { name?: string } }).type?.name);
				if (tname === "string") {
					// The convention's exceptions (`#init`, generic monos,
					// nullable params) keep the copy convention: their callee
					// strdups, so the caller's records stay live and free the
					// argument at scope exit.
					const callee_params = node.resolved_function?.params?.filter((p) => !p.is_self_param);
					if (param_is_string_transfer(node.resolved_function, callee_params?.[idx])) {
						transfer_string_donor(status, vname);
					}
					continue;
				}
				// An enum-with-data `mv` arg also keeps caller ownership: an
				// mv Buffer/List store_T deep-copies its string payloads,
				// so the caller's temp must still be reclaimed at scope exit.
				// (An `Array<E>` is named by its element: it is a buffer move.)
				const t_is_array = !!(
					decl?.type?.is_array || (param as { type?: { is_array?: boolean } }).type?.is_array
				);
				if (
					tname &&
					!t_is_array &&
					status.enums.find((e) => e.name === tname && e.has_associated_data)
				)
					continue;
				// A TRANSFER param (a `mv T` parameter of a pass-by-value
				// mv struct — see move_owned_param_indices): the callee's
				// seeded records own the strings now, so the donor's records
				// are DROPPED here — the scope-exit release-before-moved-check
				// must not free what the callee now owns.
				// STRUCT_PLAN_3 B2: a `Box<T>(mv x)` construction
				// SHALLOW-copies x — ownership of the pointee's state moves
				// with the bytes — so its donor's records are dropped the
				// same way (the callee-copies release would free the strings
				// the box owns).
				if (
					vname !== undefined &&
					((node.move_owned_param_indices?.includes(idx) ?? false) ||
						is_box_type(node.name, status.structs) ||
						// B1 full cutover: a `mv T` PARAMETER of a declared-
						// mv value struct makes the callee the field owner
						// (the moved-param teardown frees the fields at its exit
						// — build_function_node), so the donor's records drop
						// even when the check-side move_owned_param_indices
						// stamp is absent (its pbv gate excludes mv types).
						(!!node.resolved_function?.params?.filter((p) => !p.is_self_param)[idx]?.is_moved &&
							// A named donor only (a fresh construction temp owns
							// nothing — its records, if any, die with it).
							!is_compiler_temp_name(vname) &&
							all_scope_frames(status)
								.flat()
								.some((d) => d.name === vname)))
				) {
					clear_heap_string_fields(status, vname);
				}
			}
			if (param) {
				mark_moved_if_struct(param, status);
			}
		}
	}
}

/**
 * `Box<T>(make_t(...))` (box_ctor_direct_call_arg): with x0 holding the fresh
 * box (vt slot already zeroed), build the sret call with its destination
 * preset to `box + __value`, the in-place push's x8 window. The payload
 * address lives in a frame slot, so a `bl` inside the argument build cannot
 * lose it; the call emitter re-presets x8 from it after each nested call.
 * Leaves the box pointer in x0.
 */
export function emit_box_call_in_place(
	box_name: string,
	call: FunctionCallNode,
	status: BuildStatus,
): void {
	const value_offset = get_field_offset(box_name, "__value", status);
	const slot = allocate_stack_space(status, 8);
	// A headerless wrapper's payload is the box itself.
	if (value_offset > 0) {
		emit_asm(status, `add x9, x0, #${value_offset}\n`);
		emit_asm(status, `str x9, [x29, #${slot}]\n`);
	} else {
		emit_asm(status, `str x0, [x29, #${slot}]\n`);
	}
	emit_asm(status, `ldr x8, [x29, #${slot}]\n`);
	const old_preset = status.call_x8_preset;
	const old_var = status.struct_return_buffer_var;
	const old_slot = status.call_x8_slot_offset;
	status.call_x8_preset = true;
	status.call_x8_slot_offset = slot;
	// The box slot is the destination, never an enclosing declaration's.
	status.struct_return_buffer_var = undefined;
	build_node(call, status);
	status.call_x8_preset = old_preset;
	status.struct_return_buffer_var = old_var;
	status.call_x8_slot_offset = old_slot;
	ensure_newline(status);
	emit_asm(status, `ldr x0, [x29, #${slot}]\n`);
	if (value_offset > 0) emit_asm(status, `sub x0, x0, #${value_offset}\n`);
}

/**
 * A `mv` struct argument's callee frees every direct string field: a field
 * the donor doesn't own (rodata, a borrow) becomes a heap copy in place first.
 * Returns whether any did.
 */
function own_transferred_strings(arg: BaseNode, struct_name: string, status: BuildStatus): boolean {
	const struct = status.structs.find(
		(st) => st.name === struct_name && !st.is_simple_type && !st.is_class && !st.is_generic,
	);
	const donor = arg.node_type === "value" ? (arg as ValueNode).value : undefined;
	// An owning donor's string fields are uniformly heap: they transfer as
	// they are.
	if (!struct || !donor || owns_strings_uniformly(struct)) return false;
	const strings = direct_string_fields(struct);
	const recorded = new Set<string>();
	for (const key of status.heap_string_fields ?? []) {
		if (key.startsWith(`${donor}.`)) recorded.add(key.slice(donor.length + 1));
	}
	// A tuple local records its owned string fields by offset
	// (build_declaration_node).
	const tuple_offsets = status.heap_string_tuple_fields?.get(donor);
	for (const f of tuple_offsets ? strings : []) {
		if (tuple_offsets!.includes(get_field_offset(struct.name, f.name, status))) {
			recorded.add(f.name);
		}
	}
	if (strings.every((f) => recorded.has(f.name))) return false;
	emit_struct_address(arg, status);
	ensure_newline(status);
	emit_string_field_strdups_at(status, struct.name, "x0", 0, recorded);
	return true;
}

/** A nullable scalar argument: the value in x0, its `_has` flag in x1. */
function emit_nullable_scalar_arg(arg: BaseNode, type_name: string, status: BuildStatus): void {
	if (arg.node_type === "value" && (arg as ValueNode).value === "null") {
		emit_asm(status, `mov x0, #0\n`);
		emit_asm(status, `mov x1, #0\n`);
	} else if (
		arg.node_type === "value" &&
		is_nullable_scalar_type((arg as ValueNode).type, status)
	) {
		const vname = (arg as ValueNode).value;
		emit_var_load(status, "x0", vname, aarch64_size(type_name));
		emit_var_load(status, "x1", has_flag_name(vname), 8);
	} else {
		build_node(arg, status);
		ensure_newline(status);
		emit_asm(status, `mov x1, #1\n`);
	}
}

/** A nullable struct argument: x0 = the address of its `[struct | flag]` storage. */
function emit_nullable_struct_arg(arg: BaseNode, type_name: string, status: BuildStatus): void {
	const struct_size = get_struct_size(type_name, status);
	if (arg.node_type === "value" && (arg as ValueNode).value === "null") {
		// `null` arg: allocate combined storage and zero the
		// FLAG slot (at `[off + struct_size]`). The struct
		// value bytes are left uninitialised — the callee
		// won't read them when the flag is 0.
		const off = allocate_stack_space(status, struct_size + 8);
		emit_asm(status, `str xzr, [x29, #${off + struct_size}]\n`);
		emit_asm(status, `add x0, x29, #${off}\n`);
	} else if (
		arg.node_type === "value" &&
		is_nullable_struct_type((arg as ValueNode).type, status)
	) {
		// Bare nullable variable — its storage is already
		// combined; just take its address.
		emit_var_address(status, "x0", (arg as ValueNode).value);
	} else {
		// Non-null rvalue: build the value (lands as address in
		// x0 for a struct rvalue, since emit_struct_address /
		// build_node for a struct leaves the temp's address).
		emit_struct_address(arg, status);
		ensure_newline(status);
		const off = allocate_stack_space(status, struct_size + 8);
		// Copy the struct value word-by-word, set flag = 1.
		for (let b = 0; b < struct_size; b += 8) {
			emit_asm(status, `ldr x9, [x0, #${b}]\n`);
			emit_asm(status, `str x9, [x29, #${off + b}]\n`);
		}
		emit_asm(status, `mov x9, #1\n`);
		emit_asm(status, `str x9, [x29, #${off + struct_size}]\n`);
		emit_asm(status, `add x0, x29, #${off}\n`);
	}
}

/**
 * The size of the caller-owned result buffer a call through a func value
 * needs (x8, AAPCS64 indirect result), or undefined for a register result.
 * The same rule as a named call's: value structs, enums with data, and
 * nullable scalars and structs (value plus the `_has` word) ride sret;
 * arrays, views and pointers are one word.
 */
function func_param_sret_size(type: Type | undefined, status: BuildStatus): number | undefined {
	if (!type?.name || type.is_array || type.is_view || type.is_pointer) return undefined;
	const struct = status.structs.find(
		(s) => s.name === type.name && !s.is_simple_type && !s.is_class,
	);
	if (struct) {
		const size = get_struct_size(type.name, status);
		return is_nullable_struct_type(type, status) ? size + 8 : size;
	}
	if (is_nullable_scalar_type(type, status)) return 16;
	return get_enum_sret_size(type.name, status);
}
