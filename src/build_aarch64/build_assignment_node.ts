import emit_field_overrides, {
	has_field_overrides,
	hoist_field_overrides,
} from "../build/emit_field_overrides.ts";
import type BuildStatus from "../build_c/BuildStatus.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import branching_join, {
	branch_values_all_non_null,
	is_branch_expression,
	referenced_type,
	uniform_branch_conformer,
} from "../build_common/branching_join.ts";
import {
	call_may_read_old_value,
	is_normalized_struct_call,
} from "../build_common/call_init_string_fields.ts";
import record_ctor_heap_default_fields from "../build_common/ctor_heap_default_fields.ts";
import {
	enum_payload_destroy_struct,
	has_destroy,
	struct_needs_auto_destroy,
	struct_needs_destroy,
} from "../build_common/destroy_analysis.ts";
import { direct_string_fields, owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import { claim_init_default_seed_reclaim } from "../build_common/init_computed_seeds.ts";
import is_fresh_copy_call from "../build_common/is_fresh_copy_call.ts";
import {
	mono_type_name,
	resolve_mono_type,
	resolve_struct_type,
} from "../build_common/mono_name.ts";
import { moved_enum, moved_enum_swap } from "../build_common/moved_enum.ts";
import { call_result_type, is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import { drop_taken_temp, is_string_borrow } from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import {
	tuple_local_owned_fields,
	tuple_store_copies,
	tuple_string_paths,
} from "../build_common/tuple_join_copies.ts";
import variable_type from "../build_common/variable_type.ts";
import { get_built_in_type, is_float_type } from "../built_in_types.ts";
import type { KnownNullStamp } from "../check/utils/known_null_fields.ts";
import { move_on_last_use_enabled } from "../check/utils/last_use.ts";
import { is_int_literal, parse_int_literal_bigint } from "../int_literal.ts";
import type { NirExpr } from "../nir/nir.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import AnonStructNode from "../nodes/AnonStructNode.ts";
import type ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import { owns_its_closures } from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import IndexNode from "../nodes/IndexNode.ts";
import NullAccessNode from "../nodes/NullAccessNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import {
	access_chain_crosses_class,
	emit_address_of,
	resolve_at_element_addr,
} from "./build_access_node.ts";
import { build_constructor_params, builds_as_call } from "./build_declaration_node.ts";
import { boxable_value_struct_arg, emit_box_value_struct_arg } from "./build_function_call_node.ts";
import build_node from "./build_node.ts";
import { emit_null_chain_value_a64, has_null_chain_a64 } from "./build_null_chain_value.ts";
import { emit_sized_wrap, is_owned_heap_temp, load_nullable_has } from "./build_operation_node.ts";
import {
	alloc_float_tree_temp,
	build_float_tree,
	build_int_tree,
	count_int_tree_allocs,
	float_tree_ok,
	INT_TREE_POOL,
	tree_has_call,
	tree_is_call_free,
} from "./build_operation_node.ts";
import { emit_typed_store } from "./build_struct_node.ts";
import { emit_expr_from_nir } from "./emit_nir.ts";
import aarch64_size from "./utils/aarch64_size.ts";
import { emit_malloc } from "./utils/audit.ts";
import { emit_free, emit_strdup } from "./utils/audit.ts";
import {
	all_scope_frames,
	anchor_heap_pointer,
	closure_owned_slot,
	clear_heap_string_fields,
	consume_anchor_slot,
	defer_anchor_destroy,
	drop_heap_string_field_records,
	emit_destroy_for_anchor_slot,
	emit_destroy_for_decl,
	emit_moved_local_cleanup,
	emit_enum_payload_frees,
	emit_enum_payload_frees_at,
	emit_enum_payload_strdups_at,
	emit_heap_array_buffer_free,
	emit_recorded_field_reclaim_for_slot,
	emit_string_field_strdups_at,
	emit_trait_handle_free,
	find_anchor_slot,
	mark_anchor_destroy,
	mark_local_moved_flag,
	mark_string_owns_flag,
	mark_moved_if_struct,
	mark_moved_arg,
	nullable_struct_flag,
	record_heap_string_field,
	resolve_struct_name,
	trait_class_for,
	transfer_string_donor,
} from "./utils/auto_destroy.ts";
import { build_swap_params } from "./utils/build_swap.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import emit_fixed_array_arg from "./utils/fixed_array_arg.ts";
import { array_length_key, array_pin_key } from "./utils/nir_regalloc.ts";
import {
	constant_index_offset,
	emit_index_address,
	emit_index_store,
	pointer_element_size,
} from "./utils/ptr_access.ts";
import {
	allocate_stack_space,
	emit_deref_var_address,
	emit_var_address,
	emit_var_load,
	emit_var_store,
	is_local_ref_var,
} from "./utils/stack_var.ts";
import { emit_string_global_store } from "./utils/string_global.ts";
import { emit_strdup_string } from "./utils/string_pair.ts";
import {
	emit_struct_copy,
	get_enum_size,
	get_field_has_offset,
	get_field_offset,
	get_struct_size,
} from "./utils/struct_layout.ts";
import {
	emit_trait_field_offset_add,
	trait_field_flag_distance,
	trait_of_target,
} from "./utils/trait_field_offset.ts";
import { emit_view_materialize_owned, is_view_value } from "./utils/view_value.ts";

function is_mutable_param(name: string, status: BuildStatus): boolean {
	return !!(status.function_param_vars?.has(name) || status.function_ref_params?.has(name));
}

/**
 * Whether `obj.field = rhs` writes a plain `string` field of a struct or
 * class instance. CLASS string fields — and, B1 cutover, OWNING-struct
 * string fields — follow an always-heap-owned convention (see the
 * assignment branch that uses this): `_init` strdup's defaults and
 * assignments strdup non-heap RHS, so destroys can free them unconditionally.
 * Non-mv value-struct string fields keep per-assignment ownership
 * tracking instead (construction may leave rodata in them): non-heap RHS is
 * strdup'd and the field is recorded in heap_string_fields for release at
 * scope exit. `ref` string fields (borrows) are excluded either way.
 */
function field_is_struct_string(
	target_type: Type | undefined,
	field_type: Type | undefined,
	status: BuildStatus,
):
	| { name: string; target_is_class: boolean; target_is_owning: boolean; all_owning?: boolean }
	| undefined {
	if (!target_type?.name || !field_type) return undefined;
	// A `view T` field is a non-mv pair — never heap-owned, so it must
	// not enter the strdup/free ownership machinery below.
	if (field_type.is_view) return undefined;
	if (field_type.name !== "string" || field_type.is_ref || field_type.is_array) return undefined;
	// Resolve the MONO for a generic target (`Box<string>` → `Box_string`):
	// the bare template's `is_owning` flag is unset (ownership is derived per
	// mono at check time — `Box<string>`'s `T value` is mv, `Box<int>`'s
	// is not), so classifying through the template would route a mv
	// mono's field store down the raw/record path and leak its displaced
	// heap value.
	const target_name = target_type.type_args?.length
		? mono_type_name(target_type)
		: target_type.name;
	const target_struct = structs_named(status.structs, target_name).find((s) => !s.is_simple_type);
	if (!target_struct) {
		// A TRAIT-typed receiver (`t.tag = …`): the field is trait-declared and
		// its ownership is a per-conformer property. When any conformer is a
		// class/mv struct, its destroy frees the field unconditionally, so
		// the write must go through the uniform-heap store (dup + reclaim) —
		// a raw (rodata) store would be freed by the destroy later
		// (AUDIT-STALE-FREE). A non-mv-only conformer set keeps the
		// raw/borrow store (its destroy excludes trait string fields).
		// `all_owning` records whether EVERY conformer owns: only then is the
		// displaced value guaranteed heap and safe to free. A MIXED set (a
		// non-mv conformer seeds the field with rodata) must NOT free it —
		// the runtime conformer is unknown statically and free(rodata) is an
		// invalid free (bounded leak instead).
		if (status.traits.find((t) => t.name === target_name)) {
			const conformers = status.structs.filter((s) => s.traits.includes(target_name));
			const any_owning = conformers.some((s) => s.is_class || s.is_owning);
			const all_owning =
				conformers.length > 0 && conformers.every((s) => s.is_class || s.is_owning);
			if (any_owning) {
				return {
					name: field_type.name,
					target_is_class: false,
					target_is_owning: true,
					all_owning,
				};
			}
		}
		return undefined;
	}
	if (target_struct.is_class)
		return { name: field_type.name, target_is_class: true, target_is_owning: true };
	return {
		name: field_type.name,
		target_is_class: false,
		target_is_owning: !!target_struct.is_owning,
	};
}

/**
 * Load a `ref T` parameter's caller-side pointer into `reg`. The pointer is the
 * 8-byte value held in the parameter's stack slot (or, rarely, a register
 * allocation). Only writes `reg` — safe to run after a RHS has been built into
 * another register, since no caller-saved scratch is touched.
 */
export function load_ref_param_pointer(reg: string, name: string, status: BuildStatus) {
	const alloc_reg = status.register_allocations?.get(name);
	if (alloc_reg) {
		emit_asm(status, `${alloc_reg.startsWith("d") ? "fmov" : "mov"} ${reg}, ${alloc_reg}\n`);
		return;
	}
	const offset = status.stack_offsets?.get(name);
	if (offset !== undefined) {
		emit_asm(status, `ldr ${reg}, [x29, #${offset}]\n`);
		return;
	}
	emit_var_address(status, reg, name);
	emit_asm(status, `ldr ${reg}, [${reg}]\n`);
}

function get_store_instruction(size: number): string {
	if (size === 1) return "strb";
	if (size === 2) return "strh";
	if (size === 4) return "str";
	return "str";
}

function get_store_reg(reg: string, size: number): string {
	if (size === 1 || size === 2 || size === 4) return reg.replace("x", "w");
	return reg;
}

function find_var_size(name: string, status: BuildStatus): number {
	const decl = status.scoped_declarations.find((d) => d.name === name);
	if (decl) return aarch64_size(decl.type.name);
	// Inside a loop body the scoped-declaration table is swapped out — fall
	// back to the checker's persistent variable types (e.g. a string concat
	// reassignment `s = s + …` in a while loop must resolve to the 16-byte
	// fat slot, or only the ptr half would be stored).
	const vt = variable_type(name, status);
	if (vt && !vt.is_array && get_built_in_type(vt.name)) return aarch64_size(vt.name);
	// A root `var string` global (its declaration is in main's table).
	if (status.string_globals?.has(name)) return 16;
	return vt && status.variable_types?.has(name) ? aarch64_size(vt.name) : 8;
}

function get_load_instruction(size: number): string {
	if (size === 1) return "ldrb";
	if (size === 2) return "ldrh";
	if (size === 4) return "ldr";
	return "ldr";
}

function get_load_reg(reg: string, size: number): string {
	if (size === 1 || size === 2 || size === 4) return reg.replace("x", "w");
	return reg;
}

/** Emit the combine step of a compound assignment (`n += 1`). Operands
 *  arrive as raw bit patterns (old value in x1, RHS in x0). For float
 *  targets the bit patterns must be combined with FP instructions — an
 *  integer `add`/`sub`/`mul` on double bits produces garbage (e.g.
 *  `x += 1.0` yielding nan). Result returns in x0, preserving the
 *  integer-convention interface used by every call site. */
/** Whether building this RHS provably leaves x1 (and x2) untouched, so a
 *  compound assignment can keep the old value in x1 across it without the
 *  stack spill/reload. A plain non-string value node (numeric/bool literal
 *  or a plain variable) builds to x0 only; strings use the x0/x1 fat pair
 *  and ref-param reads may route through scratch, so both stay on the slow
 *  path. This is the hot idiom `i += 1` / `total += 0.5`. */
function rhs_preserves_x1(node: AssignmentNode, status: BuildStatus): boolean {
	if (node.right_value.node_type !== "value") return false;
	const v = node.right_value as ValueNode;
	if (v.type?.name === "string" || v.value.startsWith('"')) return false;
	if (status.heap_strings?.has(v.value)) return false;
	if (status.function_ref_params?.has(v.value)) return false;
	return true;
}

function get_base_address(access: AccessNode, status: BuildStatus, reg: string) {
	// A trait-declared field sits at a per-conformer offset, while every
	// store site addresses `[base, #get_field_offset(<Trait>, f)]` (the trait's
	// own layout). Return the base shifted so that static offset lands on the
	// conformer's field (trait_field_offset.ts).
	const target_trait =
		access.access.node_type === "access_field"
			? trait_of_target(type_from_value_node(access.target), status)
			: undefined;
	if (target_trait) {
		if (access.target.node_type === "value") {
			get_base_address_inner(access, status, reg);
		} else {
			// A trait-typed hop holds a handle: build it to the instance.
			build_node(access.target, status);
			ensure_newline(status);
			if (reg !== "x0") emit_asm(status, `mov ${reg}, x0\n`);
		}
		const field_name = (access.access as AccessFieldNode).name;
		emit_trait_field_offset_add(status, target_trait, field_name, reg);
		const static_offset = get_field_offset(target_trait.name, field_name, status);
		if (static_offset) emit_asm(status, `sub ${reg}, ${reg}, #${static_offset}\n`);
		return;
	}
	get_base_address_inner(access, status, reg);
}

function get_base_address_inner(access: AccessNode, status: BuildStatus, reg: string) {
	if (access.target.node_type === "value") {
		const name = (access.target as ValueNode).value;
		const paramReg = status.function_param_regs?.get(name);
		if (paramReg) {
			if (paramReg !== reg) {
				emit_asm(status, `mov ${reg}, ${paramReg}\n`);
			}
		} else if (is_local_ref_var(name, status)) {
			emit_deref_var_address(status, reg, name);
		} else {
			emit_var_address(status, reg, name);
			// STRUCT_PLAN_3 B4: a trait-typed local holds a boxed handle (a
			// pointer slot) — deref once so the field store lands inside the
			// heap instance at the conformer's layout offset.
			const target_type = type_from_value_node(access.target);
			if (target_type?.name && trait_class_for(status, name) !== undefined) {
				emit_asm(status, `ldr ${reg}, [${reg}]\n`);
			}
		}
	} else if (access_chain_crosses_class(access, status)) {
		// A chain crossing a class-typed hop (`a.x.s = …` where `x` is a
		// class) stores through the POINTER, not the pointer slot: build the
		// target recursively (loading each hop) so x0 is the instance address.
		// `emit_address_of` would hand back `&a->x` (the slot), so the store
		// would land past the field (mirrors the read path).
		build_node(access.target, status);
		ensure_newline(status);
		if (reg !== "x0") {
			emit_asm(status, `mov ${reg}, x0\n`);
		}
	} else {
		emit_address_of(access.target, status);
		ensure_newline(status);
		if (reg !== "x0") {
			emit_asm(status, `mov ${reg}, x0\n`);
		}
	}
}

/**
 * Deferred field-write base (ASM_PLAN_2 tranche H follow-up): when the
 * receiver of `obj.field = rhs` lives in a callee-saved param register, the
 * base address needs no push/pop round-trip around the RHS — the register
 * provably survives it (the ABI preserves x19–x28 across calls; inline
 * expansions save/restore what they borrow), so the store re-reads it after
 * the RHS build. The value read is bit-identical to the pre-RHS one.
 * Returns the register, or undefined to keep the emit + push flow.
 */
function deferred_field_base_reg(access: AccessNode, status: BuildStatus): string | undefined {
	// A trait-declared field's address needs the vtable offset (get_base_address).
	if (
		access.access.node_type === "access_field" &&
		trait_of_target(type_from_value_node(access.target), status)
	) {
		return undefined;
	}
	if (access.target.node_type === "value") {
		const name = (access.target as ValueNode).value;
		if (typeof name !== "string") return undefined;
		const paramReg = status.function_param_regs?.get(name);
		if (!paramReg || !/^x(?:19|2[0-8])$/.test(paramReg)) return undefined;
		return paramReg;
	}
	// Fixed-array pipeline (ASM_PLAN_3 tranche A): `arr.at(i).field = rhs`
	// resolves the element address through the pointer cache into a pinned
	// callee-saved register. Computed at the same point the historical flow
	// built get_base_address (pre-RHS) — the storage of a fixed array cannot
	// mv, and the register survives the RHS like any callee-saved base.
	const reg = resolve_at_element_addr(access.target, status);
	if (reg !== undefined) return reg;
	return undefined;
}

function is_struct_type(type: Type | undefined, status: BuildStatus): boolean {
	if (!type?.name) return false;
	return !!structs_named(status.structs, type.name).find((s) => !s.is_simple_type);
}

function is_enum_with_data_type(type: Type | undefined, status: BuildStatus): boolean {
	if (!type?.name) return false;
	const e = status.enums.find((e) => e.name === type.name);
	return !!e && !!e.has_associated_data;
}

function get_self_param(node: BaseNode, status: BuildStatus): BaseNode | null {
	if (node.node_type === "access" && (node as AccessNode).access.node_type === "access_func") {
		return (node as AccessNode).target;
	}
	if (node.node_type === "func_call") {
		const fc = node as FunctionCallNode;
		const is_init = fc.name.includes("_init") || fc.name.includes("_new");
		// A constructor call (`c = Cmd(args, 7)`) has no receiver: its first
		// argument is borrowed, not consumed.
		const is_ctor = structs_named(status.structs, fc.name).length > 0;
		if (fc.params.length > 0 && !is_init && !is_ctor) {
			return fc.params[0];
		}
	}
	return null;
}

/** The struct a variable of this type holds, if values of it own their memory. */
function owning_struct(type: Type | undefined, status: BuildStatus): StructNode | undefined {
	if (!type) return undefined;
	const name = type.type_args?.length ? mono_type_name(type) : type.name;
	return status.structs.find((s) => s.name === name && s.is_owning && !s.is_class);
}

/** Whether the RHS expression names the variable anywhere — such a RHS
 *  reads the displaced value, so the displaced reclaim must run AFTER the
 *  RHS is built. */
function rhs_references_var(rhs: BaseNode, name: string): boolean {
	if (rhs.node_type === "value" && (rhs as ValueNode).value === name) return true;
	return child_nodes(rhs).some((child) => rhs_references_var(child, name));
}

/**
 * A custom `#init`'s first write to a `self.<field>` overwrites garbage
 * (fresh malloc — only the first 8 bytes are zeroed), so the displaced-value
 * reclaim must be skipped. Later writes in the same init DO displace a real
 * value. Defaulted fields are pre-seeded in init_assigned_fields, so their
 * first write reclaims the default normally.
 */
function is_first_init_field_write(
	target_var: string,
	field_name: string,
	status: BuildStatus,
): boolean {
	return (
		target_var === "self" &&
		status.current_function?.name === "#init" &&
		!status.init_assigned_fields?.has(`self.${field_name}`)
	);
}

/** Record that `self.<field>` now holds a real value inside a custom `#init`. */
function mark_init_field_write(target_var: string, field_name: string, status: BuildStatus): void {
	if (target_var === "self" && status.current_function?.name === "#init") {
		if (!status.init_assigned_fields) status.init_assigned_fields = new Set();
		status.init_assigned_fields.add(`self.${field_name}`);
	}
}

/**
 * `s = null` for a `ref Box<T>?` or `ref Trait?` parameter: free the caller's
 * box and clear the caller's handle, which the parameter's own register is a
 * copy of. Returns false for any other assignment.
 */
function null_ref_handle(node: AssignmentNode, status: BuildStatus): boolean {
	if (node.left_value.node_type !== "value" || node.operator || node.swap) return false;
	if (node.right_value.node_type !== "value") return false;
	if ((node.right_value as ValueNode).value !== "null") return false;
	const name = (node.left_value as ValueNode).value;
	const slot = status.ref_class_slots?.get(name) ?? status.ref_trait_slots?.get(name);
	if (slot === undefined) return false;
	const type = status.variable_types?.get(name) ?? type_from_value_node(node.left_value);
	const trait = status.ref_trait_param_traits?.get(name);
	const skip = `.Lnull_handle_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `ldr x9, [x29, #${slot}]\n`);
	emit_asm(status, `ldr x0, [x9]\n`);
	emit_asm(status, `cbz x0, ${skip}\n`);
	if (trait) {
		emit_asm(status, `bl ${trait}_destroy\n`);
	} else {
		const box = allocate_stack_space(status, 8, 8);
		emit_asm(status, `str x0, [x29, #${box}]\n`);
		emit_destroy_for_anchor_slot(status, box, type.name, type.type_args, true);
	}
	emit_asm(status, `ldr x9, [x29, #${slot}]\n`);
	emit_asm(status, `ldr x0, [x9]\n`);
	emit_free(status);
	emit_asm(status, `${skip}:\n`);
	emit_asm(status, `ldr x9, [x29, #${slot}]\n`);
	emit_asm(status, `str xzr, [x9]\n`);
	const reg = status.function_param_regs?.get(name);
	if (reg) emit_asm(status, `mov ${reg}, #0\n`);
	return true;
}

/** Copy the struct at `x0` into the variable `name`, a file-scope one included. */
function store_struct(name: string, size: number, status: BuildStatus): void {
	const offset = status.stack_offsets?.get(name);
	if (offset === undefined) {
		emit_var_address(status, "x10", name);
		ensure_newline(status);
		emit_struct_copy("x0", "x10", 0, size, status);
	} else {
		emit_struct_copy("x0", "x29", offset, size, status);
	}
}

/** Whether an assignment target is a nullable struct slot or nullable scalar slot. */
function is_nullable_struct_assignment(node: AssignmentNode, status: BuildStatus): boolean {
	if (node.left_value.node_type === "value") {
		const name = (node.left_value as ValueNode).value;
		const t = variable_type(name, status);
		return is_nullable_struct_type(t, status) || is_nullable_scalar_type(t, status);
	}
	if (
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).access.node_type === "access_field"
	) {
		const field_type = (node.left_value as AccessNode).access.type;
		return (
			is_nullable_struct_type(field_type, status) || is_nullable_scalar_type(field_type, status)
		);
	}
	return false;
}

/**
 * Build assignment to a nullable struct slot: for `= null`, clear the flag;
 * otherwise copy the value in and set the flag to 1.
 */
/**
 * Emit an assignment RHS. Under NIR-driven emission the lowered `NirExpr`
 * rides in and descends through `emit_expr_from_nir` (the expression seam);
 * without one — or if the lowered expr doesn't carry this exact AST node
 * (from_ast is 1:1, so that can't happen) — it is exactly the historical
 * `build_node(rhs)`. Every semantic decision (reclamation, aliasing, mv
 * marks, swap marshalling) stays on the AST node in the builder.
 */
function emit_compound_op(op: string, status: BuildStatus, target_is_float = false) {
	if (target_is_float) {
		emit_asm(status, `fmov d1, x1\n`);
		emit_asm(status, `fmov d0, x0\n`);
		if (op === "+=") emit_asm(status, `fadd d0, d1, d0\n`);
		else if (op === "-=") emit_asm(status, `fsub d0, d1, d0\n`);
		else if (op === "*=") emit_asm(status, `fmul d0, d1, d0\n`);
		emit_asm(status, `fmov x0, d0\n`);
		return;
	}
	if (op === "+=") emit_asm(status, `add x0, x1, x0\n`);
	else if (op === "-=") emit_asm(status, `sub x0, x1, x0\n`);
	else if (op === "*=") emit_asm(status, `mul x0, x1, x0\n`);
}

function emit_rhs_value(rhs: BaseNode, nir: NirExpr | null | undefined, status: BuildStatus): void {
	if (nir && nir.node === rhs) {
		emit_expr_from_nir(nir, status);
		return;
	}
	build_node(rhs, status);
}

/**
 * Emit an assignment/declaration SWAP expression (the replacement value
 * `a = b swap <rep>` / `var X b = mv f swap <rep>`): the expression-seam
 * version of the historical `build_node(swap)`. Both callers normalize the
 * trailing newline immediately after, so the helper does it.
 *
 * The replacement is an ordinary expression COMPOSED INTO the enclosing
 * statement — never the enclosing function's return value — so a
 * value-struct-returning call in it (most commonly the fresh `T()` a swap
 * constructs) must build into a fresh stack temp, not the sret buffer.
 * `status.struct_return_buffer` is left set for the WHOLE body of an
 * sret-returning function, so without this it pointed the replacement's
 * destination at the caller's saved sret pointer and built the value through
 * it — corrupting the caller's frame (and, in the allmark parser's
 * `result.arena = mv inline_state.arena swap Arena<...>()`, the returned
 * structure's node arena, which later crashed in `#destroy`).
 */
export function emit_swap_value(
	swap: BaseNode,
	nir: NirExpr | null | undefined,
	status: BuildStatus,
): void {
	const old_buffer = status.struct_return_buffer;
	const old_offset = status.return_buffer_stack_offset;
	status.struct_return_buffer = undefined;
	status.return_buffer_stack_offset = undefined;
	if (nir && nir.node === swap) {
		emit_expr_from_nir(nir, status);
	} else {
		build_node(swap, status);
	}
	status.struct_return_buffer = old_buffer;
	status.return_buffer_stack_offset = old_offset;
	ensure_newline(status);
}

function build_nullable_struct_assignment(
	node: AssignmentNode,
	status: BuildStatus,
	nir_rhs?: NirExpr | null,
) {
	const rhs_is_null =
		node.right_value.node_type === "value" && (node.right_value as ValueNode).value === "null";

	if (node.left_value.node_type === "value") {
		const name = (node.left_value as ValueNode).value;
		const flag_name = has_flag_name(name);
		const decl_type = variable_type(name, status);
		// The flag says whether there is a value to destroy again.
		status.moved?.delete(name);
		const type_name = decl_type?.name || "";
		// A nullable SCALAR slot stores a width-sized value + a word flag;
		// its null/call shapes are identical to the struct's.
		const is_scalar = is_nullable_scalar_type(decl_type, status);
		const scalar_size = is_scalar ? aarch64_size(type_name) : 0;
		const rhs_is_same_var =
			node.right_value.node_type === "value" && (node.right_value as ValueNode).value === name;

		// The slot may currently hold a value whose recorded heap string
		// fields are owned by it. Free them before the new value lands (the
		// copy would overwrite the only pointer to them), guarded on the
		// flag — a null slot's value bytes are stale garbage. A same-variable
		// RHS (`p = p`) aliases the old value, so it must not be reclaimed.
		// The records are then retargeted for the new value: only a
		// normalized nullable-returning call re-establishes uniform heap
		// ownership; null, constructors (rodata borrows on this backend) and
		// variable copies own nothing — the same rule the declaration path
		// uses to decide whether to record.
		const has_field_records =
			!rhs_is_same_var &&
			!!status.heap_string_fields?.size &&
			Array.from(status.heap_string_fields).some((k) => k.startsWith(`${name}.`));
		// A displaced OWNING value (the slot's struct has a destroy) must be
		// destroyed before the new value overwrites it — the flag-guarded
		// scope-exit destroy only ever sees the LAST value, so an
		// assignment in a loop (`a = Box(i)`) leaked every displaced one.
		// Scalar slots have nothing to destroy.
		const displaced_needs_destroy =
			!rhs_is_same_var &&
			!is_scalar &&
			!node.displaced_is_alias &&
			(() => {
				const st = structs_named(status.structs, type_name).find((s) => !s.is_simple_type);
				return !!st && struct_needs_destroy(st, status);
			})();
		// An OWNING struct's destroy frees its string fields itself, so the
		// recorded-field reclaim would free them a second time.
		const destroy_frees_fields =
			displaced_needs_destroy &&
			!!structs_named(status.structs, type_name).find((s) => !s.is_simple_type)?.is_owning;
		const reclaimable = has_field_records && !destroy_frees_fields;
		const emit_displaced_destroy = () => {
			if (!displaced_needs_destroy) return;
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			const skip = `.Lskip_displaced_${id}`;
			emit_var_load(status, "x9", flag_name, 8);
			ensure_newline(status);
			emit_asm(status, `cbz x9, ${skip}\n`);
			emit_var_address(status, "x0", name);
			ensure_newline(status);
			emit_asm(
				status,
				`bl ${resolve_struct_name(type_name, decl_type?.type_args, status)}_destroy\n`,
			);
			emit_asm(status, `${skip}:\n`);
		};
		if (rhs_is_null) {
			if (reclaimable) {
				emit_recorded_field_reclaim_for_slot(status, name, type_name);
			}
			// `n = null` ends the displaced value's life too.
			emit_displaced_destroy();
			emit_var_store(status, "xzr", flag_name, 8);
			drop_heap_string_field_records(status, name);
			return;
		}
		// Retarget the records for the new value regardless of whether the
		// old one was reclaimed: a normalized nullable-returning call
		// re-establishes uniform heap ownership (the only case the
		// declaration path records too); any other RHS owns nothing.
		const retarget_records = () => {
			drop_heap_string_field_records(status, name);
			if (is_normalized_struct_call(node.right_value, status)) {
				const struct = structs_named(status.structs, type_name).find(
					(s) => !s.is_simple_type && !s.is_class,
				);
				if (struct) {
					if (!status.heap_string_fields) status.heap_string_fields = new Set();
					for (const field of direct_string_fields(struct)) {
						status.heap_string_fields.add(`${name}.${field.name}`);
					}
				}
			}
		};

		// A nullable-returning CALL callee writes BOTH the value and the
		// `_has` flag through the sret buffer (x8) — a null result must land
		// as null, so the call aims directly at the slot instead of the
		// copy+hardcoded-flag shape below (which would mark a null result
		// non-null over garbage bytes).
		const value_is_nullable_call =
			node.right_value.node_type === "func_call" &&
			(is_nullable_struct_type((node.right_value as FunctionCallNode).type, status) ||
				is_nullable_scalar_type((node.right_value as FunctionCallNode).type, status));
		// A nullable-returning METHOD call (`x = obj.find()`) leaves the value
		// + flag in the access node's temp (x0 = temp address): copy both into
		// the slot instead of the preset-sret shape. A nullable-scalar FIELD
		// read (`x = cell.ink`) instead leaves the VALUE in x0 — the flag is
		// re-loaded from the field's `_has` slot separately.
		const rhs_value_type =
			call_result_type(node.right_value) ?? type_from_value_node(node.right_value);
		const value_is_nullable_access =
			node.right_value.node_type === "access" &&
			rhs_value_type?.is_nullable &&
			(is_nullable_struct_type(rhs_value_type, status) ||
				is_nullable_scalar_type(rhs_value_type, status));
		const rhs_is_field_read =
			value_is_nullable_access &&
			is_nullable_scalar_type(rhs_value_type, status) &&
			(node.right_value as AccessNode).access.node_type === "access_field";
		if (value_is_nullable_access && !rhs_is_field_read) {
			if (reclaimable) {
				emit_recorded_field_reclaim_for_slot(status, name, type_name);
			}
			emit_displaced_destroy();
			retarget_records();
			emit_rhs_value(node.right_value, nir_rhs, status);
			ensure_newline(status);
			if (is_scalar) {
				emit_asm(status, `ldr x9, [x0]\n`);
				emit_var_store(status, "x9", name, scalar_size);
			} else {
				const struct_size = get_struct_size(type_name, status);
				store_struct(name, struct_size, status);
			}
			emit_asm(status, `ldr x9, [x0, #${is_scalar ? 8 : get_struct_size(type_name, status)}]\n`);
			emit_var_store(status, "x9", flag_name, 8);
			return;
		}
		// A nullable CHAIN RHS (`s = p?.score`): the chain lowerer writes the
		// guarded value (or the null flag) straight into the slot from its
		// own hop tests.
		if (has_null_chain_a64(node.right_value)) {
			if (reclaimable) {
				emit_recorded_field_reclaim_for_slot(status, name, type_name);
			}
			emit_displaced_destroy();
			retarget_records();
			emit_null_chain_value_a64(node.right_value as NullAccessNode, status, {
				kind: "local",
				name,
			});
			return;
		}
		if (rhs_is_field_read) {
			// A nullable-scalar FIELD read: the RHS build leaves the VALUE in
			// x0 (not a temp address) — store it, then re-load the flag from
			// the field's `_has` slot.
			if (reclaimable) {
				emit_recorded_field_reclaim_for_slot(status, name, type_name);
			}
			retarget_records();
			emit_rhs_value(node.right_value, nir_rhs, status);
			ensure_newline(status);
			emit_var_store(status, "x0", name, scalar_size);
			load_nullable_has(node.right_value, "x9", status);
			ensure_newline(status);
			emit_var_store(status, "x9", flag_name, 8);
			return;
		}
		if (value_is_nullable_call) {
			if (reclaimable) {
				// The call writes the slot's bytes directly — reclaim the old
				// value BEFORE it lands.
				emit_recorded_field_reclaim_for_slot(status, name, type_name);
			}
			emit_displaced_destroy();
			retarget_records();
			const old_buffer = status.struct_return_buffer;
			const old_buffer_var = status.struct_return_buffer_var;
			const old_preset = status.call_x8_preset;
			emit_var_address(status, "x8", name);
			status.struct_return_buffer_var = name;
			status.struct_return_buffer = "x8";
			status.call_x8_preset = true;
			emit_rhs_value(node.right_value, nir_rhs, status);
			status.struct_return_buffer = old_buffer;
			status.struct_return_buffer_var = old_buffer_var;
			status.call_x8_preset = old_preset;
			return;
		}
		// Build the value (a constructor, another struct value, or a scalar
		// expression) → address in x0 for structs, value in x0 for scalars.
		// A nullable RHS local/param/field forwards its own flag.
		const rhs_is_nullable_value =
			!is_branch_expression(node.right_value) &&
			!!rhs_value_type?.is_nullable &&
			(is_nullable_struct_type(rhs_value_type, status) ||
				is_nullable_scalar_type(rhs_value_type, status));
		let rhs_flag_slot: number | undefined;
		if (rhs_is_nullable_value) {
			load_nullable_has(node.right_value, "x9", status);
			ensure_newline(status);
			rhs_flag_slot = allocate_stack_space(status, 8);
			emit_asm(status, `str x9, [x29, #${rhs_flag_slot}]\n`);
		}
		// A uniformly non-null branching RHS joins into a frame temp (the
		// epilogue's clobbered x0 never survives); the flag lands as 1. A
		// nullable-typed arm set joins PER-ARM: each arm stores the value
		// into a join temp AND its own null-ness into a flag temp
		// (build_let_node's return_assign_flag_offset path); the tail then
		// lands both from the temps.
		let branch_flag_slot: number | undefined;
		const nullable_branch_arms =
			is_branch_expression(node.right_value) &&
			!branch_values_all_non_null(node.right_value, type_from_value_node);
		if (nullable_branch_arms) {
			const join_size = is_scalar ? scalar_size : get_struct_size(type_name, status);
			const join_temp = `_nullable_join_${assign_join_counter++}`;
			const join_slot = allocate_stack_space(status, join_size);
			status.stack_offsets!.set(join_temp, join_slot);
			branch_flag_slot = allocate_stack_space(status, 8, 8);
			status.stack_offsets!.set(has_flag_name(join_temp), branch_flag_slot);
			const old_return_assign = status.return_assign;
			const old_return_assign_size = status.return_assign_size;
			const old_return_assign_struct_size = status.return_assign_struct_size;
			const old_flag_offset = status.return_assign_flag_offset;
			status.return_assign = join_temp;
			status.return_assign_size = join_size;
			if (!is_scalar) status.return_assign_struct_size = join_size;
			status.return_assign_flag_offset = branch_flag_slot;
			build_node(node.right_value, status);
			status.return_assign_flag_offset = old_flag_offset;
			status.return_assign_struct_size = old_return_assign_struct_size;
			status.return_assign_size = old_return_assign_size;
			status.return_assign = old_return_assign;
			// Load the joined value into the tail's conventions: x0 = the
			// value (scalar) or the value's ADDRESS (struct copy).
			if (is_scalar) emit_var_load(status, "x0", join_temp, scalar_size);
			else emit_var_address(status, "x0", join_temp);
		} else if (is_scalar) {
			const scalar_branch_join =
				is_branch_expression(node.right_value) &&
				branch_values_all_non_null(node.right_value, type_from_value_node)
					? branching_join(type_from_value_node(node.right_value), status)
					: undefined;
			if (scalar_branch_join && scalar_branch_join.kind === "word") {
				const join_temp = `_field_join_${assign_join_counter++}`;
				const join_slot = allocate_stack_space(status, 8);
				status.stack_offsets!.set(join_temp, join_slot);
				const old_return_assign = status.return_assign;
				const old_return_assign_size = status.return_assign_size;
				status.return_assign = join_temp;
				status.return_assign_size = 8;
				build_node(node.right_value, status);
				status.return_assign = old_return_assign;
				status.return_assign_size = old_return_assign_size;
				emit_var_load(status, "x0", join_temp, 8);
			} else {
				emit_rhs_value(node.right_value, nir_rhs, status);
			}
		} else {
			// A struct RHS must yield its ADDRESS in x0 (a bare value local's
			// build would load only its first word).
			get_source_address(node.right_value, status, nir_rhs);
		}
		ensure_newline(status);
		if (reclaimable || displaced_needs_destroy) {
			// The RHS build left the new value's address in x0 — park it
			// around the frees.
			emit_asm(status, `str x0, [sp, #-16]!\n`);
			if (reclaimable) {
				emit_recorded_field_reclaim_for_slot(status, name, type_name);
			}
			emit_displaced_destroy();
			emit_asm(status, `ldr x0, [sp], #16\n`);
		}
		retarget_records();
		// A `mv`/last-use struct RHS transfers ownership to the field: mark
		// the source moved so its scope exit doesn't ALSO destroy it.
		mark_moved_if_struct(node.right_value, status);
		// Copy the value into the variable's slot, then set the flag.
		if (is_scalar) {
			emit_var_store(status, "x0", name, scalar_size);
		} else {
			const struct_size = get_struct_size(type_name, status);
			store_struct(name, struct_size, status);
		}
		if (rhs_flag_slot !== undefined || branch_flag_slot !== undefined) {
			const flag_slot = rhs_flag_slot ?? branch_flag_slot!;
			emit_asm(status, `ldr x9, [x29, #${flag_slot}]\n`);
		} else {
			emit_asm(status, `mov x9, #1\n`);
		}
		emit_var_store(status, "x9", flag_name, 8);
		return;
	}

	// Field assignment: `obj.field = rhs`
	const access = node.left_value as AccessNode;
	const field_access = access.access as AccessFieldNode;
	const target_type = resolve_mono_type(type_from_value_node(access.target), status);
	const field_name = field_access.name;
	const type_name = field_access.type?.name || "";
	let field_offset = get_field_offset(target_type.name, field_name, status);
	let has_offset = get_field_has_offset(target_type.name, field_name, status);
	const struct_size = get_struct_size(type_name, status);
	// A nullable SCALAR field stores the value at its natural width and a
	// 1-BYTE flag (matching C's `unsigned char <f>_has;` member layout);
	// nullable struct fields keep the 8-byte flag word.
	const field_is_scalar = is_nullable_scalar_type(field_access.type, status);

	// Resolve the target object's address into x9 (preserved across RHS build).
	// A trait-declared field's address comes from the conformer's vtable, so
	// the "object" is the field itself.
	const target_trait = trait_of_target(type_from_value_node(access.target), status);
	if (target_trait) {
		emit_address_of(access, status);
		has_offset = trait_field_flag_distance(status, target_trait, field_name);
		field_offset = 0;
	} else {
		get_source_address(access.target, status);
	}
	ensure_newline(status);
	emit_asm(status, `str x0, [sp, #-16]!\n`);

	if (rhs_is_null) {
		if (!field_is_scalar) {
			// A null store ends the displaced instance's life: destroy it
			// (flag-guarded — a null field's bytes are stale) before the flag
			// drops. The scope-exit destroy only sees the field's FINAL
			// state, so without this the old value leaks.
			const fst = structs_named(status.structs, type_name).find((s) => !s.is_simple_type);
			if (fst && !node.displaced_is_alias && struct_needs_destroy(fst, status)) {
				const destroy_name = resolve_struct_name(type_name, field_access.type?.type_args, status);
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const skip = `.Lskip_null_displaced_${id}`;
				emit_asm(status, `ldr x9, [sp]\n`);
				emit_asm(status, `ldr x9, [x9, #${has_offset}]\n`);
				emit_asm(status, `cbz x9, ${skip}\n`);
				emit_asm(status, `ldr x9, [sp]\n`);
				emit_asm(status, `add x0, x9, #${field_offset}\n`);
				emit_asm(status, `bl ${destroy_name}_destroy\n`);
				emit_asm(status, `${skip}:\n`);
			}
		}
		emit_asm(status, `ldr x9, [sp], #16\n`);
		if (field_is_scalar) {
			emit_asm(status, `strb wzr, [x9, #${has_offset}]\n`);
		} else {
			emit_asm(status, `str xzr, [x9, #${has_offset}]\n`);
		}
		return;
	}

	// A nullable RHS local/param/field forwards its own flag. Load it BEFORE
	// building the RHS (which clobbers x0) and park it in a frame slot.
	const rhs_t = call_result_type(node.right_value) ?? type_from_value_node(node.right_value);
	const rhs_is_nullable_value =
		!is_branch_expression(node.right_value) &&
		!!rhs_t?.is_nullable &&
		(is_nullable_struct_type(rhs_t, status) || is_nullable_scalar_type(rhs_t, status));
	let rhs_flag_slot: number | undefined;
	if (rhs_is_nullable_value) {
		load_nullable_has(node.right_value, "x10", status);
		ensure_newline(status);
		rhs_flag_slot = allocate_stack_space(status, 8);
		emit_asm(status, `str x10, [x29, #${rhs_flag_slot}]\n`);
	}

	// A nullable-typed branching arm set joins PER-ARM (each arm stores the
	// value into a join temp and its own null-ness into a flag temp —
	// build_let_node's return_assign_flag_offset path); the tail lands both.
	// Uniformly non-null arm sets keep the word join + flag-1.
	let branch_flag_slot: number | undefined;
	if (
		is_branch_expression(node.right_value) &&
		!branch_values_all_non_null(node.right_value, type_from_value_node)
	) {
		const join_size = field_is_scalar
			? aarch64_size(field_access.type?.name || "int")
			: get_struct_size(field_access.type?.name || "", status);
		const join_temp = `_nullable_join_${assign_join_counter++}`;
		const join_slot = allocate_stack_space(status, join_size);
		status.stack_offsets!.set(join_temp, join_slot);
		branch_flag_slot = allocate_stack_space(status, 8, 8);
		status.stack_offsets!.set(has_flag_name(join_temp), branch_flag_slot);
		const old_return_assign = status.return_assign;
		const old_return_assign_size = status.return_assign_size;
		const old_return_assign_struct_size = status.return_assign_struct_size;
		const old_flag_offset = status.return_assign_flag_offset;
		status.return_assign = join_temp;
		status.return_assign_size = join_size;
		if (!field_is_scalar) status.return_assign_struct_size = join_size;
		status.return_assign_flag_offset = branch_flag_slot;
		build_node(node.right_value, status);
		status.return_assign_flag_offset = old_flag_offset;
		status.return_assign_struct_size = old_return_assign_struct_size;
		status.return_assign_size = old_return_assign_size;
		status.return_assign = old_return_assign;
		if (field_is_scalar) emit_var_load(status, "x0", join_temp, join_size);
		else emit_var_address(status, "x0", join_temp);
	} else if (field_is_scalar) {
		// A uniformly non-null branching RHS joins into a frame temp (the
		// epilogue's clobbered x0 never survives); the flag lands as 1.
		const scalar_branch_join =
			is_branch_expression(node.right_value) &&
			branch_values_all_non_null(node.right_value, type_from_value_node)
				? branching_join(field_access.type, status)
				: undefined;
		if (scalar_branch_join && scalar_branch_join.kind === "word") {
			const join_temp = `_field_join_${assign_join_counter++}`;
			const join_slot = allocate_stack_space(status, 8);
			status.stack_offsets!.set(join_temp, join_slot);
			const old_return_assign = status.return_assign;
			const old_return_assign_size = status.return_assign_size;
			status.return_assign = join_temp;
			status.return_assign_size = 8;
			build_node(node.right_value, status);
			status.return_assign = old_return_assign;
			status.return_assign_size = old_return_assign_size;
			emit_var_load(status, "x0", join_temp, 8);
		} else {
			emit_rhs_value(node.right_value, nir_rhs, status);
		}
	} else {
		// A struct RHS must yield its ADDRESS in x0.
		get_source_address(node.right_value, status, nir_rhs);
	}
	ensure_newline(status);
	emit_asm(status, `ldr x9, [sp], #16\n`);
	// A displaced OWNING value ends its life at this store: destroy it
	// (flag-guarded — a null field's bytes are stale; a custom `#init`'s
	// FIRST write skips — the pre-write bytes are garbage) before the copy
	// overwrites it. B1 cutover: the displaced value's string fields are
	// uniformly heap, so without this every overwrite leaked the old
	// instance's strings. Mirrors the C backend's nullable-slot displaced
	// destroy and the null-RHS arm above.
	if (!field_is_scalar) {
		const fst = structs_named(status.structs, type_name).find((s) => !s.is_simple_type);
		const first_init_write = is_first_init_field_write(
			access.target.node_type === "value" ? (access.target as ValueNode).value : "",
			field_name,
			status,
		);
		mark_init_field_write(
			access.target.node_type === "value" ? (access.target as ValueNode).value : "",
			field_name,
			status,
		);
		if (fst && !node.displaced_is_alias && struct_needs_destroy(fst, status) && !first_init_write) {
			const destroy_name = resolve_struct_name(type_name, field_access.type?.type_args, status);
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			const skip = `.Lskip_field_displaced_${id}`;
			emit_asm(status, `ldrb w10, [x9, #${has_offset}]\n`);
			emit_asm(status, `cbz w10, ${skip}\n`);
			// The destroy call clobbers every caller-saved register — park the
			// RHS address (x0) and the object base (x9) as a pair.
			emit_asm(status, `stp x0, x9, [sp, #-16]!\n`);
			emit_asm(status, `add x0, x9, #${field_offset}\n`);
			emit_asm(status, `bl ${destroy_name}_destroy\n`);
			emit_asm(status, `ldp x0, x9, [sp], #16\n`);
			emit_asm(status, `${skip}:\n`);
		}
	}
	// A `mv`/last-use struct RHS transfers ownership to the field.
	mark_moved_if_struct(node.right_value, status);
	// x0 = source address/value, x9 = object base. Copy value in, set flag.
	if (field_is_scalar) {
		emit_typed_store(status, "x0", "x9", field_offset, aarch64_size(type_name));
		if (rhs_flag_slot !== undefined || branch_flag_slot !== undefined) {
			const flag_slot = rhs_flag_slot ?? branch_flag_slot!;
			emit_asm(status, `ldr w10, [x29, #${flag_slot}]\n`);
		} else {
			emit_asm(status, `mov w10, #1\n`);
		}
		emit_asm(status, `strb w10, [x9, #${has_offset}]\n`);
	} else {
		emit_struct_copy("x0", "x9", field_offset, struct_size, status);
		if (rhs_flag_slot !== undefined || branch_flag_slot !== undefined) {
			const flag_slot = rhs_flag_slot ?? branch_flag_slot!;
			emit_asm(status, `ldr x0, [x29, #${flag_slot}]\n`);
		} else {
			emit_asm(status, `mov x0, #1\n`);
		}
		emit_asm(status, `str x0, [x9, #${has_offset}]\n`);
	}
}

/**
 * Scalar float field RMW fast path (ASM_PLAN_4 SLP follow-on): the
 * non-paired member of a field-RMW group (`P.fz = P.fz + dz * m * mag`)
 * paid the both-complex spill protocol — old value spilled around the
 * RHS, result round-tripped x0 → x2 (10-11 instructions). With the base
 * pinned and the RHS side call-free, the whole statement is:
 * rhs → d0 (float tree), `ldr d1, [base, #off]`, one `fadd/fsub`,
 * `str d0, [base, #off]` — 5-6 instructions, no spills, no x0 stage.
 *
 * Bit-exactness: the RHS is evaluated before the old load (both pure
 * reads — no intervening writes); addition's commutation is bitwise
 * exact; subtraction keeps the scalar operand order
 * (`fsub d0, d1, d0` for old − rhs). Returns true when emitted.
 */
function try_float_field_rmw(
	access: AccessNode,
	field_name: string,
	field_type: Type | undefined,
	offset: number,
	rhs: BaseNode,
	status: BuildStatus,
): boolean {
	if ((field_type?.name ?? "") === "" || !is_float_type(field_type!.name)) return false;
	if (aarch64_size(field_type!.name) !== 8) return false;
	let n = rhs;
	while (n.node_type === "grouped") {
		const inner = (n as unknown as { value?: BaseNode }).value;
		if (!inner) return false;
		n = inner;
	}
	if (n.node_type !== "op") return false;
	const op = n as OperationNode;
	if (op.op !== "+" && op.op !== "-") return false;
	if (!op.left_value || !op.right_value) return false;

	// Exactly one side must re-read the assigned field; the other side is
	// the computed rest.
	const is_target_read = (side: BaseNode): boolean => {
		let s = side;
		while (s.node_type === "grouped") {
			s = (s as unknown as { value?: BaseNode }).value as BaseNode;
		}
		if (s.node_type !== "access") return false;
		const acc = s as AccessNode;
		if (acc.access.node_type !== "access_field") return false;
		if ((acc.access as AccessFieldNode).name !== field_name) return false;
		return same_receiver_shape(acc.target, access.target);
	};
	let rest: BaseNode | undefined;
	let old_is_left = false;
	if (is_target_read(op.left_value)) {
		old_is_left = true;
		rest = op.right_value;
	} else if (is_target_read(op.right_value)) {
		rest = op.left_value;
	} else {
		return false;
	}
	// The rest must be a pure expression (calls could write the field).
	if (!tree_is_call_free(rest, status, new Set())) return false;
	if (tree_has_call(rest, new Set())) return false; // tree path only
	const budget = { n: 14 - (status.slp_pair_vregs?.size ?? 0) };
	if (!float_tree_ok(rest, budget)) return false;

	const base_reg = deferred_field_base_reg(access, status);
	if (base_reg === undefined) return false;
	// Commit point — everything below only emits.
	status.last_result_is_heap = false;
	status.float_result_in_d0 = false;
	build_float_tree(rest, "d0", { v: 0 }, status);
	emit_asm(status, `ldr d1, [${base_reg}, #${offset}]\n`);
	if (op.op === "+") {
		// old + rhs ≡ rhs + old (bitwise).
		emit_asm(status, `fadd d0, d0, d1\n`);
	} else if (old_is_left) {
		emit_asm(status, `fsub d0, d1, d0\n`);
	} else {
		emit_asm(status, `fsub d0, d0, d1\n`);
	}
	emit_asm(status, `str d0, [${base_reg}, #${offset}]\n`);
	return true;
}

/** Structural receiver equality for `arr.at(idx)` targets: same array
 * shape, same index expression (names/literals by value, ops
 * recursively, depth-capped). */
function same_receiver_shape(a: BaseNode | undefined, b: BaseNode | undefined, depth = 0): boolean {
	if (!a || !b) return a === b;
	if (depth > 4) return false;
	if (a.node_type !== b.node_type) return false;
	if (a.node_type === "value") {
		return (a as ValueNode).value === (b as ValueNode).value;
	}
	if (a.node_type === "op") {
		const oa = a as OperationNode;
		const ob = b as OperationNode;
		if (oa.op !== ob.op) return false;
		return (
			same_receiver_shape(oa.left_value, ob.left_value, depth + 1) &&
			same_receiver_shape(oa.right_value, ob.right_value, depth + 1)
		);
	}
	if (a.node_type === "access") {
		const aa = a as AccessNode;
		const ab = b as AccessNode;
		if (aa.access.node_type !== ab.access.node_type) return false;
		if (!same_receiver_shape(aa.target, ab.target, depth + 1)) return false;
		if (aa.access.node_type === "access_func") {
			const fa = aa.access as unknown as { name?: string; params?: BaseNode[] };
			const fb = ab.access as unknown as { name?: string; params?: BaseNode[] };
			if (fa.name !== fb.name) return false;
			if ((fa.params?.length ?? 0) !== (fb.params?.length ?? 0)) return false;
			for (let i = 0; i < (fa.params?.length ?? 0); i++) {
				if (!same_receiver_shape(fa.params![i], fb.params![i], depth + 1)) return false;
			}
		}
		if (aa.access.node_type === "access_field") {
			if ((aa.access as AccessFieldNode).name !== (ab.access as AccessFieldNode).name) return false;
		}
		return true;
	}
	return false;
}

function build_swap(node: AssignmentNode, status: BuildStatus, nir_swap?: NirExpr | null) {
	if (!node.swap) return;
	const rhs = node.right_value;
	if (rhs.node_type === "access" && (rhs as AccessNode).access.node_type === "access_field") {
		const rhs_access = rhs as AccessNode;
		const rhs_field = (rhs_access.access as AccessFieldNode).name;
		const rhs_target_type = resolve_mono_type(type_from_value_node(rhs_access.target), status);
		const rhs_offset = get_field_offset(rhs_target_type.name, rhs_field, status);
		// Resolve the field's type through the RECEIVER struct's own field list
		// first: inside a monomorphized generic method the AccessFieldNode's
		// cached `type` can still name the generic template (`Buffer<TK>`),
		// which isn't in `status.structs` at build time — the name lookup below
		// would then classify a struct field as a scalar and emit a single-word
		// store instead of a full struct copy (corrupting the receiver). The
		// mono struct's fields carry the substituted type (`Buffer_int`).
		const rhs_target_struct = rhs_target_type.name
			? structs_named(status.structs, rhs_target_type.name).at(0)
			: undefined;
		const field_type =
			rhs_target_struct?.fields.find((f) => f.name === rhs_field)?.type ??
			type_from_value_node(rhs_access.access);
		const field_struct = field_type.name
			? structs_named(status.structs, field_type.name).find((s) => !s.is_simple_type)
			: undefined;
		const field_is_struct = !!field_struct && !field_struct.is_class;

		emit_swap_value(node.swap, nir_swap, status);
		emit_asm(status, `// swap: store replacement to rhs source field\n`);
		emit_asm(status, `str x0, [sp, #-16]!\n`);

		get_source_address(rhs_access.target, status);
		ensure_newline(status);
		emit_asm(status, `ldr x1, [sp], #16\n`);
		if (field_is_struct) {
			const field_size = get_struct_size(field_type!.name, status);
			emit_struct_copy("x1", "x0", rhs_offset, field_size, status);
		} else {
			emit_asm(status, `str x1, [x0, #${rhs_offset}]\n`);
		}
	} else if (rhs.node_type === "value") {
		const rhs_value = rhs as ValueNode;
		emit_swap_value(node.swap, nir_swap, status);
		emit_asm(status, `// swap: store replacement to rhs variable\n`);
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		const rhs_name = rhs_value.value;
		const paramReg = status.function_param_regs?.get(rhs_name);
		if (paramReg) {
			emit_asm(status, `mov x0, ${paramReg}\n`);
		} else {
			emit_var_address(status, "x0", rhs_name);
		}
		ensure_newline(status);
		emit_asm(status, `ldr x1, [sp], #16\n`);
		// A struct variable needs its bytes struct-copied back in; a class
		// variable is a single pointer store (plus an anchor-slot update).
		const rhs_type = type_from_value_node(rhs);
		const rhs_struct = rhs_type.name
			? structs_named(status.structs, rhs_type.name).find((s) => !s.is_simple_type)
			: undefined;
		if (rhs_struct && !rhs_struct.is_class) {
			const rhs_size = get_struct_size(rhs_type.name, status);
			emit_struct_copy("x1", "x0", 0, rhs_size, status);
		} else {
			emit_asm(status, `str x1, [x0]\n`);
			const rhs_anchor = find_anchor_slot(status, rhs_name);
			if (rhs_anchor !== undefined) {
				emit_asm(status, `str x1, [x29, #${rhs_anchor}]\n`);
			}
		}
		status.moved?.delete(rhs_name);
	}
}

/**
 * Resolve the ADDRESS of `value` into x0. A plain name resolves from its
 * slot/param register directly; any other expression is a VALUE emission in
 * address position — under NIR-driven emission the lowered `NirExpr` rides
 * in and descends through the expression seam, exactly the historical
 * `build_node(value)` + newline tail otherwise.
 */
export function get_source_address(value: BaseNode, status: BuildStatus, nir?: NirExpr | null) {
	if (value.node_type === "anon_struct" && (value as any).base) {
		// A base-bearing struct literal addresses like its base: the copy
		// below lands the base's bytes in the destination; overrides apply
		// after the copy.
		get_source_address((value as any).base, status);
		return;
	}
	if (value.node_type === "value" && !moved_enum(value as ValueNode, status)) {
		const name = (value as ValueNode).value;
		const paramReg = status.function_param_regs?.get(name);
		if (paramReg) {
			emit_asm(status, `mov x0, ${paramReg}\n`);
		} else if (is_local_ref_var(name, status)) {
			emit_deref_var_address(status, "x0", name);
		} else {
			emit_var_address(status, "x0", name);
		}
	} else if (nir && nir.node === value) {
		emit_expr_from_nir(nir, status);
		ensure_newline(status);
	} else {
		build_node(value, status);
		ensure_newline(status);
	}
}

/** The innermost visible declaration of the local `name`. */
function find_local_decl(status: BuildStatus, name: string): DeclarationNode | undefined {
	return all_scope_frames(status)
		.flat()
		.findLast((d) => d.name === name);
}

/**
 * The string fields of a tuple local that owns all of them
 * (tuple_local_owned_fields), or undefined.
 */
export function owned_tuple_local(name: string, status: BuildStatus): string[] | undefined {
	const decl = find_local_decl(status, name);
	return decl && status.stack_offsets?.has(name)
		? tuple_local_owned_fields(decl, status)
		: undefined;
}

/** The string fields recorded as owned by the tuple local `name`. */
export function recorded_tuple_fields(status: BuildStatus, name: string): Set<string> {
	const owned = new Set<string>();
	const offsets = status.heap_string_tuple_fields?.get(name);
	const type = find_local_decl(status, name)?.type;
	const st = type?.name
		? structs_named(status.structs, type.name).find((s) => !s.is_simple_type)
		: undefined;
	if (!offsets?.length || !st) return owned;
	for (const path of tuple_string_paths(st.name, status)) {
		if (offsets.includes(get_field_offset(st.name, path, status))) owned.add(path);
	}
	return owned;
}

/**
 * Hand a moved tuple local's owned strings to their new owner: drop its
 * records. A payload binding the match handed out (`moves_payload`) has
 * none.
 */
export function release_tuple_donor(value: BaseNode, status: BuildStatus): void {
	if (value.node_type !== "value") return;
	const donor = value as ValueNode;
	if (!donor.is_moved || donor.moves_payload) return;
	status.heap_string_tuple_fields?.delete(String(donor.value));
}

/** Record every string field of the tuple local `name` as owned. */
export function record_owned_tuple(
	status: BuildStatus,
	name: string,
	struct_name: string,
	fields: string[],
): void {
	if (!status.heap_string_tuple_fields) status.heap_string_tuple_fields = new Map();
	status.heap_string_tuple_fields.set(
		name,
		fields.map((f) => get_field_offset(struct_name, f, status)),
	);
}

/**
 * A whole store into a tuple local that owns every string field
 * (tuple_local_owned_fields): copy the value into a temp (it may read the
 * local), copy the fields it doesn't hand over, free the displaced strings,
 * then store. Branches are joined first and arrive here as a moved temp.
 */
function emit_owned_tuple_store(
	node: AssignmentNode,
	status: BuildStatus,
	nir_rhs: NirExpr | null | undefined,
): boolean {
	if (node.operator || node.swap || node.left_value.node_type !== "value") return false;
	if (!status.function_return_label) return false;
	const rhs = node.right_value;
	if (is_branch_expression(rhs)) return false;
	const lhs = (node.left_value as ValueNode).value;
	if (rhs.node_type === "value" && (rhs as ValueNode).value === lhs) return false;
	const fields = owned_tuple_local(lhs, status);
	if (!fields) return false;
	const struct_name = find_local_decl(status, lhs)!.type.name;
	const copies = tuple_store_copies(rhs, fields, status.heap_strings, (name) =>
		recorded_tuple_fields(status, name),
	);
	const size = get_struct_size(struct_name, status);
	const temp = `_tuple_store_${assign_join_counter++}`;
	status.stack_offsets!.set(temp, allocate_stack_space(status, size));
	get_source_address(rhs, status, nir_rhs);
	ensure_newline(status);
	emit_var_address(status, "x1", temp);
	emit_struct_copy("x0", "x1", 0, size, status);
	if (copies.length) {
		emit_var_address(status, "x0", temp);
		const skip = new Set(fields.filter((f) => !copies.includes(f)));
		emit_string_field_strdups_at(status, struct_name, "x0", 0, skip);
	}
	for (const f of fields) {
		emit_var_address(status, "x0", lhs);
		emit_asm(status, `ldr x0, [x0, #${get_field_offset(struct_name, f, status)}]\n`);
		emit_free(status);
	}
	emit_var_address(status, "x0", temp);
	emit_var_address(status, "x1", lhs);
	emit_struct_copy("x0", "x1", 0, size, status);
	release_tuple_donor(rhs, status);
	record_owned_tuple(status, lhs, struct_name, fields);
	return true;
}

let assign_join_counter = 0;

export function reset_assign_join_counter() {
	assign_join_counter = 0;
}

let displaced_closure_counter = 0;

/**
 * Reassigning a func-typed local (`g = make_adder(2)`, `g = (x) => ...`)
 * displaces the closure it held: park the old descriptor, run the store,
 * then free it if it was an owned (capturing) one — after the store, since
 * the new value may call through the old.
 */
export default function build_assignment_node(
	node: AssignmentNode,
	status: BuildStatus,
	nir_rhs?: NirExpr | null,
	nir_swap?: NirExpr | null,
) {
	const swap_store = moved_enum_swap({ value: node.right_value, swap: node.swap }, status);
	if (swap_store) {
		build_assignment_node(
			new AssignmentNode(node.start, node.left_value, node.right_value),
			status,
		);
		build_assignment_node(swap_store, status);
		return;
	}
	// In a function returning a struct, a call's result isn't the return value
	// (see emit_swap_value).
	const is_call = ["func_call", "access"].includes(node.right_value.node_type);
	if (is_call && status.struct_return_buffer && !status.struct_return_buffer_var) {
		const old_buffer = status.struct_return_buffer;
		const old_offset = status.return_buffer_stack_offset;
		status.struct_return_buffer = undefined;
		status.return_buffer_stack_offset = undefined;
		build_assignment_node(node, status, nir_rhs, nir_swap);
		status.struct_return_buffer = old_buffer;
		status.return_buffer_stack_offset = old_offset;
		return;
	}
	drop_taken_temp(node.right_value, status);
	const target = node.left_value.node_type === "value" ? (node.left_value as ValueNode) : undefined;
	const name = target?.value;
	const same_source =
		node.right_value.node_type === "value" && (node.right_value as ValueNode).value === name;
	const decl_node = node.closure_decl;
	if (
		!name ||
		node.operator ||
		node.swap ||
		same_source ||
		!status.function_return_label ||
		!decl_node?.closure_owner ||
		!status.stack_offsets?.has(name)
	) {
		build_assignment_inner(node, status, nir_rhs, nir_swap);
		return;
	}
	const flag_slot = status.stack_offsets.get(closure_owned_slot(name));
	const store_flag = (): void => {
		if (flag_slot === undefined) return;
		emit_asm(status, `mov x9, #${node.closure_rhs_owned ? 1 : 0}\n`);
		emit_asm(status, `str x9, [x29, #${flag_slot}]\n`);
	};
	// (A flagged local's move cleared its flag: the flagged path below
	// frees nothing that was moved out.)
	if (status.moved?.has(name) && flag_slot === undefined) {
		// Its closure was moved out: the old value is someone else's. The
		// new one is the local's to free at scope exit — unless this store is
		// in a nested block, whose run can't be known there.
		build_assignment_inner(node, status, nir_rhs, nir_swap);
		ensure_newline(status);
		if (status.scoped_declarations.some((d) => d.name === name && d.type?.name === "func")) {
			status.moved.delete(name);
			store_flag();
		}
		return;
	}
	if (flag_slot === undefined && !owns_its_closures(decl_node)) {
		build_assignment_inner(node, status, nir_rhs, nir_swap);
		return;
	}
	const parked = `_displaced_closure_${displaced_closure_counter++}`;
	const slot = allocate_stack_space(status, 8);
	status.stack_offsets.set(parked, slot);
	emit_var_load(status, "x0", name, 8);
	emit_asm(status, `str x0, [x29, #${slot}]\n`);
	let parked_flag: number | undefined;
	if (flag_slot !== undefined) {
		parked_flag = allocate_stack_space(status, 8);
		emit_asm(status, `ldr x9, [x29, #${flag_slot}]\n`);
		emit_asm(status, `str x9, [x29, #${parked_flag}]\n`);
	}
	build_assignment_inner(node, status, nir_rhs, nir_swap);
	ensure_newline(status);
	store_flag();
	if (parked_flag !== undefined) {
		const skip = `.Ldisplaced_borrowed_${displaced_closure_counter++}`;
		emit_asm(status, `ldr x9, [x29, #${parked_flag}]\n`);
		emit_asm(status, `cbz x9, ${skip}\n`);
		emit_destroy_for_decl(status, parked, "func");
		emit_asm(status, `${skip}:\n`);
	} else {
		emit_destroy_for_decl(status, parked, "func");
	}
}

function build_assignment_inner(
	node: AssignmentNode,
	status: BuildStatus,
	nir_rhs?: NirExpr | null,
	nir_swap?: NirExpr | null,
) {
	// A root `var string` global: the owns-flag store (string_global.ts).
	if (
		node.left_value.node_type === "value" &&
		!node.operator &&
		!node.swap &&
		status.string_globals?.has((node.left_value as ValueNode).value)
	) {
		emit_string_global_store((node.left_value as ValueNode).value, node.right_value, status, () =>
			emit_rhs_value(node.right_value, nir_rhs, status),
		);
		return;
	}
	if (emit_owned_tuple_store(node, status, nir_rhs)) return;
	// A whole-array store into a `ref T[N]` parameter (`o = gf()`, `o = [..]`,
	// `o = src`): the slot holds the caller's element pointer, so copy the
	// new elements through it rather than overwriting the slot.
	if (emit_ref_fixed_array_store(node, status)) return;
	// An owned heap `Array<T>` local store (`x = ys.copy()`, `x = mv ys`,
	// `x = null`): build the new buffer first (it may read `x`), free the
	// displaced one (null-guarded), then store.
	if (node.heap_array_local_store) {
		const name = (node.left_value as ValueNode).value;
		const lhs_type = type_from_value_node(node.left_value);
		const cleared = release_moved_heap_array(node.right_value, status);
		if (is_branch_expression(node.right_value)) {
			// Each arm stores its buffer into a join temp: an arm's own
			// cleanup (a literal's strings) clobbers x0 after the value.
			const temp = `_array_join_${assign_join_counter++}`;
			status.stack_offsets!.set(temp, allocate_stack_space(status, 8));
			emit_var_store(status, "xzr", temp, 8);
			const old_return_assign = status.return_assign;
			const old_return_assign_size = status.return_assign_size;
			status.return_assign = temp;
			status.return_assign_size = 8;
			build_node(node.right_value, status);
			status.return_assign = old_return_assign;
			status.return_assign_size = old_return_assign_size;
			ensure_newline(status);
			emit_var_load(status, "x0", temp, 8);
		} else {
			emit_rhs_value(node.right_value, nir_rhs, status);
		}
		ensure_newline(status);
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		emit_var_load(status, "x0", name, 8);
		if (lhs_type) emit_heap_array_buffer_free(status, lhs_type);
		emit_asm(status, `ldr x0, [sp], #16\n`);
		emit_var_store(status, "x0", name, 8);
		if (cleared) emit_var_store(status, "xzr", cleared, 8);
		return;
	}
	// Evaluate override values into temporaries before the base lands in the
	// destination (see hoist_field_overrides).
	hoist_field_overrides(
		node.right_value,
		build_node,
		status,
		"",
		node.left_value.node_type === "value" ? (node.left_value as ValueNode).value : undefined,
	);
	if (build_branch_into_ref(node, status)) return;
	// Assignment-position branching RHS (`x = match/switch/if …` — try/catch
	// desugars to a match). A branch expression assigns each arm's value
	// through the return_assign join (build_let_node) instead of leaving it
	// in x0 at the join point: the match epilogue's scrutinee cleanup
	// clobbers x0 for call-shaped scrutinees, so a pre-join value never
	// survives (the stray "\u0001" — the taken case's tag read as the
	// string's first byte).
	//
	// String and word destinations join into a frame temp and move in
	// directly (the displaced string is reclaimed AFTER the join — the
	// scrutinee and switch conditions may still read it). Struct-kind
	// destinations (value struct, mv struct handle, enum-with-data) join
	// into a frame temp too, then the assignment RE-RUNS as `x = mv <temp>`:
	// the existing mv-donor reassignment paths own the displaced reclaim
	// and the store, and the temp has no scope-exit cleanup to suppress.
	// (String fields join inside the field-store arm below.)
	if (
		!node.operator &&
		!node.swap &&
		is_branch_expression(node.right_value) &&
		node.left_value.node_type === "value"
	) {
		const name = (node.left_value as ValueNode).value;
		const join_type = variable_type(name, status);
		const join = branching_join(join_type, status);
		// A word join whose struct is a Box<T>-wrapper (the stamped is_class
		// heap-handle storage) re-runs like a struct join — a plain word store
		// would leak the displaced instance (see the re-run comment below).
		const word_join_is_class =
			join?.kind === "word"
				? !!structs_named(status.structs, join.mono_name).find((s) => !s.is_simple_type)?.is_class
				: false;
		if (join_type && join) {
			const join_size =
				join.kind === "string"
					? 16
					: join.kind === "struct"
						? join.is_enum_data
							? get_enum_size(join.mono_name, status)
							: get_struct_size(join.mono_name, status)
						: 8;
			const temp = `_assign_join_${assign_join_counter++}`;
			const slot = allocate_stack_space(status, join_size);
			status.stack_offsets!.set(temp, slot);
			const old_return_assign = status.return_assign;
			const old_return_assign_size = status.return_assign_size;
			const old_return_assign_struct_size = status.return_assign_struct_size;
			const old_join_owned = status.join_needs_owned_string;
			const old_tuple_join = status.tuple_join_owned;
			// A tuple local that owns its strings: each arm copies what its
			// value doesn't hand over, so the temp owns every field.
			const tuple_fields = owned_tuple_local(name, status);
			if (tuple_fields) {
				status.tuple_join_owned = { target: temp, fields: tuple_fields, struct: join.mono_name };
			}
			status.return_assign = temp;
			status.return_assign_size = join_size;
			if (join.kind === "struct") status.return_assign_struct_size = join_size;
			if (join.kind === "string") status.join_needs_owned_string = true;
			build_node(node.right_value, status);
			status.tuple_join_owned = old_tuple_join;
			status.join_needs_owned_string = old_join_owned;
			status.return_assign = old_return_assign;
			status.return_assign_size = old_return_assign_size;
			status.return_assign_struct_size = old_return_assign_struct_size;
			if (join.kind === "struct") {
				const donor = new ValueNode(node.right_value.start, temp, new Type(join.mono_name));
				donor.is_moved = true;
				if (tuple_fields) donor.moves_payload = true;
				build_assignment_node(new AssignmentNode(node.start, node.left_value, donor), status);
				return;
			}
			if (word_join_is_class) {
				// A Box<T>-wrapper local (the stamped `is_class` heap-handle
				// storage): a plain word store would leave the handle past the
				// anchor machinery, so the displaced instance leaks. Run the
				// class reassignment protocol directly: reclaim the displaced
				// instance through its anchor slot (updated IN PLACE — a loop
				// body's emitted code re-runs, so allocating a fresh anchor
				// would staleness-free the first iteration's handle), then
				// land the joined handle.
				const is_alias = !!status.class_alias_vars?.has(name);
				const anchor = find_anchor_slot(status, name);
				const alias_flag =
					is_alias && anchor === undefined ? status.alias_owns_flag?.get(name) : undefined;
				if (anchor !== undefined) {
					if (!status.moved?.has(name)) {
						emit_destroy_for_anchor_slot(
							status,
							anchor,
							join.mono_name,
							join_type?.type_args,
							join_type?.is_nullable,
						);
						emit_asm(status, `ldr x0, [x29, #${anchor}]\n`);
						emit_free(status);
					}
					emit_var_load(status, "x0", temp, 8);
					emit_asm(status, `str x0, [x29, #${anchor}]\n`);
				} else if (alias_flag !== undefined) {
					// An alias without an anchor: it owns its current value only
					// after a prior reassignment, so the reclaim is
					// runtime-guarded and the handle lives in the variable only.
					const label_id = (status.label_counter = (status.label_counter ?? 0) + 1);
					const no_free_label = `.Lalias_no_free_${label_id}`;
					emit_asm(status, `ldr x9, [x29, #${alias_flag}]\n`);
					emit_asm(status, `cbz x9, ${no_free_label}\n`);
					emit_destroy_for_decl(
						status,
						name,
						join.mono_name,
						undefined,
						join_type?.type_args,
						join_type?.is_nullable,
					);
					emit_var_load(status, "x0", name, 8);
					emit_free(status);
					emit_asm(status, `${no_free_label}:\n`);
					emit_var_load(status, "x0", temp, 8);
					emit_asm(status, `mov x9, #1\n`);
					emit_asm(status, `str x9, [x29, #${alias_flag}]\n`);
				} else {
					emit_var_load(status, "x0", temp, 8);
				}
				status.moved?.delete(name);
				const offset = status.stack_offsets?.get(name);
				if (offset !== undefined) {
					emit_asm(status, `str x0, [x29, #${offset}]\n`);
				} else {
					emit_var_store(status, "x0", name, 8);
				}
				return;
			}
			// The displaced value: the join arms wrote the temp, so the
			// destination slot still holds the old (owned) pair here.
			if (join.kind === "string" && status.heap_strings?.has(name)) {
				emit_var_load(status, "x0", name, 8);
				emit_free(status);
				status.heap_strings!.delete(name);
			}
			emit_var_load(status, "x0", temp, join_size);
			// (The slot may be narrower than the temp: an `int8`.)
			const slot_size = join.kind === "word" ? find_var_size(name, status) : join_size;
			emit_var_store(status, "x0", name, slot_size);
			if (join.kind === "string") {
				if (!status.heap_strings) status.heap_strings = new Set();
				status.heap_strings.add(name);
				// A join normalizes its arms to owned values (the owner free
				// below/reclaim would abort on rodata), so the destination now
				// owns heap — mirror it into the local's runtime string
				// owns-flag for a later ref-call capture's displaced free.
				mark_string_owns_flag(status, name);
			}
			return;
		}
	}
	// `unsafe` stores through a raw pointer: `p[i] = v` and `p[i].field = v`.
	// The element address is computed first and pushed; the RHS builds with
	// the standard rvalue conventions; then a width-matched store lands it.
	if (node.left_value.node_type === "index" || is_index_member_store(node)) {
		build_index_store(node, status, nir_rhs);
		return;
	}
	const rhs_type = type_from_value_node(node.right_value);
	const rhs_is_struct = is_struct_type(rhs_type, status);
	// An enum with associated data is multi-word (tag + payload) and lives on
	// the stack like a struct: assignment must struct-copy the whole value,
	// not just store a pointer. Treat it as a struct for assignment purposes.
	const rhs_is_enum_with_data = is_enum_with_data_type(rhs_type, status);

	// Invalidate any cached Buffer.data pointer for the assigned target. A
	// whole-buffer (or buffer-field) reassignment gives the name a new backing
	// store, so a previously cached data pointer would be stale. The cache key
	// mirrors buf_cache_key() in build_access_node (simple name or "obj.field").
	//
	// This also covers `mv self.fld swap X` swaps: the swapped-OUT field is the
	// assignment's RHS (e.g. `self.keys` in `var old = mv self.keys swap ...`),
	// and the swap stores the replacement into it — so that field's buffer (and
	// its cached data pointer) is reassigned. Invalidating the RHS field key is
	// what keeps field-buffer caching sound across Map.rehash and friends.
	if (status.buffer_data_cache) {
		const keys_to_invalidate: string[] = [];
		for (const side of [node.left_value, node.right_value]) {
			if (side.node_type === "value") {
				keys_to_invalidate.push((side as ValueNode).value);
				keys_to_invalidate.push(array_pin_key((side as ValueNode).value));
				keys_to_invalidate.push(array_length_key((side as ValueNode).value));
			} else if (
				side.node_type === "access" &&
				(side as AccessNode).access.node_type === "access_field" &&
				(side as AccessNode).target.node_type === "value"
			) {
				const inner = side as AccessNode;
				keys_to_invalidate.push(
					`${(inner.target as ValueNode).value}.${(inner.access as AccessFieldNode).name}`,
				);
			}
		}
		for (const k of keys_to_invalidate) {
			status.buffer_data_cache.delete(k);
		}
	}

	// Invalidate fixed-array pointer-cache entries for the assigned names. Keys
	// are "<array>@<index>"; a write to the index name (e.g. the loop's `j += 1`
	// update) drops every entry pinned for that index, a write to the array name
	// drops its entries. "@" cannot appear in an identifier, so the split at the
	// first "@" is total.
	if (status.array_ptr_cache && status.array_ptr_cache.size > 0) {
		for (const side of [node.left_value, node.right_value]) {
			if (side.node_type !== "value") continue;
			const name = (side as ValueNode).value;
			if (typeof name !== "string") continue;
			for (const k of Array.from(status.array_ptr_cache.keys())) {
				const at = k.indexOf("@");
				if (at === -1) continue;
				if (k.slice(at + 1) === name || k.slice(0, at) === name) {
					status.array_ptr_cache.delete(k);
				}
			}
		}
	}

	// Assignment to a nullable struct slot (local var or struct field): copy
	// the value in (if non-null) and set the companion `_has` flag.
	if (null_ref_handle(node, status)) return;
	if (!node.operator && is_nullable_struct_assignment(node, status)) {
		build_nullable_struct_assignment(node, status, nir_rhs);
		build_swap(node, status, nir_swap);
		return;
	}

	if (node.left_value.node_type === "value") {
		const name = (node.left_value as ValueNode).value;
		const paramReg = status.function_param_regs?.get(name);
		// `self = …` in a string method (`ref self` — a plain `self` is
		// const): the slot holds the CALLER's string address, so the new
		// (ptr, len) pair is stored through it, as a `ref string` param's is.
		const self_slot = name === "self" ? status.stack_offsets?.get(name) : undefined;
		if (
			self_slot !== undefined &&
			!paramReg &&
			!node.operator &&
			status.function_param_types?.get(name)?.name === "string"
		) {
			emit_rhs_value(node.right_value, nir_rhs, status);
			ensure_newline(status);
			emit_asm(status, `ldr x2, [x29, #${self_slot}]\n`);
			emit_asm(status, `str x0, [x2]\nstr x1, [x2, #8]\n`);
			return;
		}

		// STRUCT_PLAN_3 B4 — a trait-typed local's reassignment runs through
		// the trait branch for every RHS shape (a class/conformer constructor,
		// a trait-returning call, a boxed conformer) so the displaced box is
		// reclaimed via the `<Trait>_destroy` shim before the new handle
		// lands. (`rhs_is_struct` alone misses a trait-typed RHS — `r = pick()`.)
		const rhs_trait_rated_early = !!status.traits.find((t) => t.name === rhs_type.name);
		// A branching RHS also enters: a trait-typed destination's join runs
		// on the BRANCH VALUES (the match expression's own type is unstamped
		// for trait joins — the checker leaves it to the destination).
		if (
			(rhs_is_struct || rhs_trait_rated_early || is_branch_expression(node.right_value)) &&
			!node.operator
		) {
			// A `ref` TRAIT param's reassignment writes THROUGH to the caller's
			// boxed-handle slot (`ref_trait_slots` holds its address): reclaim
			// the displaced handle via the trait's destroy shim, box the new
			// conformer (or transfer an incoming handle), swap it through the
			// slot, and reload the param's callee-saved register so later uses
			// see the new instance. The instance's ownership stays with the
			// caller — its cleanup reclaims whatever is current — so this is
			// the trait-shaped sibling of the class write-back below.
			const ref_trait_slot = status.ref_trait_slots?.get(name);
			const ref_trait_name = status.ref_trait_param_traits?.get(name);
			if (ref_trait_slot !== undefined && ref_trait_name !== undefined) {
				const rhs_struct = structs_named(status.structs, rhs_type.name).find(
					(s) => !s.is_simple_type && !s.is_generic && !s.is_class,
				);
				const label_id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const no_free_label = `.Ltrait_ref_no_free_${label_id}`;
				// Displaced reclaim through the caller's slot (guarded: a
				// nullable handle may hold 0).
				emit_asm(status, `ldr x9, [x29, #${ref_trait_slot}]\n`);
				emit_asm(status, `ldr x0, [x9]\n`);
				emit_asm(status, `cbz x0, ${no_free_label}\n`);
				emit_asm(status, `bl ${ref_trait_name}_destroy\n`);
				emit_asm(status, `ldr x9, [x29, #${ref_trait_slot}]\n`);
				emit_asm(status, `ldr x0, [x9]\n`);
				emit_free(status);
				emit_asm(status, `${no_free_label}:\n`);
				if (rhs_struct) {
					// BOX the conformer (the trait-local branch's three shapes,
					// with the caller's slot as the binding storage).
					const strdup_string_fields =
						!owns_strings_uniformly(rhs_struct) &&
						!rhs_struct.functions.some((f) => f.name === "#destroy") &&
						struct_needs_auto_destroy(rhs_struct, status);
					const box_size = get_struct_size(rhs_struct.name, status);
					const direct_ctor =
						node.right_value.node_type === "func_call" &&
						(node.right_value as FunctionCallNode).name === rhs_struct.name &&
						!builds_as_call(node.right_value as FunctionCallNode);
					const store_handle = () => {
						emit_asm(status, `ldr x9, [x29, #${ref_trait_slot}]\n`);
						emit_asm(status, `str x0, [x9]\n`);
					};
					const load_handle = (dst: string) => {
						emit_asm(status, `ldr x9, [x29, #${ref_trait_slot}]\n`);
						emit_asm(status, `ldr ${dst}, [x9]\n`);
					};
					if (direct_ctor) {
						const func_call = node.right_value as FunctionCallNode;
						emit_asm(status, `mov x0, #${box_size}\n`);
						emit_malloc(status);
						store_handle();
						const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
						const outgoing = build_constructor_params(func_call, param_regs, status);
						load_handle("x0");
						emit_asm(status, `bl ${func_call.mangled_name ?? `${func_call.name}_init`}\n`);
						if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
						if (func_call.move_param_indices?.length) {
							for (const idx of func_call.move_param_indices) {
								mark_moved_arg(func_call, idx, status);
							}
						}
						build_swap_params(func_call, status);
						load_handle("x0");
						if (strdup_string_fields) {
							emit_string_field_strdups_at(status, rhs_struct.name, "x0");
						}
					} else if (node.right_value.node_type === "value") {
						const donor_name = (node.right_value as ValueNode).value;
						const recorded = new Set<string>();
						for (const key of status.heap_string_fields ?? []) {
							if (key.startsWith(`${donor_name}.`)) {
								recorded.add(key.slice(donor_name.length + 1));
							}
						}
						emit_asm(status, `mov x0, #${box_size}\n`);
						emit_malloc(status);
						store_handle();
						load_handle("x1");
						get_source_address(node.right_value, status, nir_rhs);
						ensure_newline(status);
						emit_asm(status, `mov x2, x0\n`);
						load_handle("x1");
						const words = Math.ceil(box_size / 8);
						for (let w = 0; w < words; w++) {
							emit_asm(status, `ldr x3, [x2, #${w * 8}]\n`);
							emit_asm(status, `str x3, [x1, #${w * 8}]\n`);
						}
						load_handle("x0");
						if (strdup_string_fields) {
							emit_string_field_strdups_at(status, rhs_struct.name, "x0", 0, recorded);
						}
						mark_moved_if_struct(node.right_value, status);
						clear_heap_string_fields(status, donor_name);
					} else {
						const scratch = allocate_stack_space(status, box_size, 8);
						const old_buffer = status.struct_return_buffer;
						const old_buffer_var = status.struct_return_buffer_var;
						const old_preset = status.call_x8_preset;
						emit_asm(status, `add x8, x29, #${scratch}\n`);
						status.struct_return_buffer_var = name;
						status.struct_return_buffer = "x8";
						status.call_x8_preset = true;
						emit_rhs_value(node.right_value, nir_rhs, status);
						status.struct_return_buffer = old_buffer;
						status.struct_return_buffer_var = old_buffer_var;
						status.call_x8_preset = old_preset;
						emit_asm(status, `mov x0, #${box_size}\n`);
						emit_malloc(status);
						store_handle();
						load_handle("x1");
						emit_asm(status, `add x2, x29, #${scratch}\n`);
						const words = Math.ceil(box_size / 8);
						for (let w = 0; w < words; w++) {
							emit_asm(status, `ldr x3, [x2, #${w * 8}]\n`);
							emit_asm(status, `str x3, [x1, #${w * 8}]\n`);
						}
						load_handle("x0");
						if (strdup_string_fields) {
							emit_string_field_strdups_at(status, rhs_struct.name, "x0");
						}
					}
				} else {
					// A trait-typed handle RHS: transfer the handle as-is.
					mark_moved_if_struct(node.right_value, status);
					emit_rhs_value(node.right_value, nir_rhs, status);
					ensure_newline(status);
					emit_asm(status, `ldr x9, [x29, #${ref_trait_slot}]\n`);
					emit_asm(status, `str x0, [x9]\n`);
				}
				// Reload the param's callee-saved register to the new binding so
				// later uses (dispatch receivers, field access) see it.
				const param_reg = status.function_param_regs?.get(name);
				if (param_reg) {
					emit_asm(status, `ldr x9, [x29, #${ref_trait_slot}]\n`);
					emit_asm(status, `ldr ${param_reg}, [x9]\n`);
				}
				build_swap(node, status, nir_swap);
				return;
			}
			const struct_size = get_struct_size(rhs_type.name, status);
			const rhs_struct = structs_named(status.structs, rhs_type.name).find((s) => s.is_class);
			// STRUCT_PLAN_3 B4 — a value-struct conformer RHS boxes into the
			// trait slot (T1/T2); the box is a heap instance with the
			// conformer's vtable at offset 0, so the displaced value's
			// trait-shim destroy + free and the anchored replacement work
			// exactly like the class-backed shape.
			const rhs_trait_rated = rhs_trait_rated_early;
			const rhs_value_struct =
				!rhs_struct && !rhs_trait_rated
					? structs_named(status.structs, rhs_type.name).find(
							(s) => !s.is_simple_type && !s.is_generic && !s.is_class,
						)
					: undefined;
			if (
				node.right_value.node_type === "func_call" ||
				rhs_value_struct ||
				rhs_trait_rated ||
				is_branch_expression(node.right_value)
			) {
				const func_call = node.right_value as import("../nodes/FunctionCallNode.ts").default;
				const is_constructor = structs_named(status.structs, func_call.name).find(
					(s) => !s.is_simple_type,
				);
				// Only enter the pointer-slot machinery when the LHS is a
				// trait/class SLOT (a binding) or the RHS is a class
				// constructor — a plain value-struct reassignment (`m = [ ..
				// Mixed(2) ]`, no trait binding) must stay on the byte-copy
				// path below (anchoring its stack temp would free a stack
				// address at scope exit).
				const lhs_is_trait_slot = trait_class_for(status, name) !== undefined;
				if (
					lhs_is_trait_slot ||
					(is_constructor && rhs_struct) ||
					(rhs_trait_rated && !rhs_value_struct)
				) {
					const is_alias = !!status.class_alias_vars?.has(name);
					// A trait-typed class local (`var Speaker s = Dog(); s = Cat()`)
					// reclaims its old instance via the trait's `<Trait>_destroy`
					// shim — the concrete type at runtime may differ from the
					// initializer's after a prior reassignment — then builds the
					// replacement and re-anchors it tagged with the trait name so
					// every later cleanup path dispatches destroy polymorphically.
					// The trait comes from the name's scope-keyed binding
					// (trait_class_frames), never a body-global map, so a
					// same-named variable in another scope cannot inherit it.
					const trait_class_trait = trait_class_for(status, name);
					if (trait_class_trait !== undefined) {
						const decl_frame = status.class_decl_frame?.get(name);
						// A branching RHS joins FIRST (the arms may still read
						// the destination): concrete conformer arms join into a
						// frame temp and box the winner at the join point (the
						// return path's concrete-branch boxing, lifted here);
						// trait-handle arms join the handle word. The displaced
						// reclaim below then runs unchanged, and the joined
						// winner is boxed/anchored instead of the raw RHS.
						let trait_join_temp: string | undefined;
						let trait_join_struct: StructNode | undefined;
						let trait_join_trait_handle = false;
						if (is_branch_expression(node.right_value)) {
							const uniform = uniform_branch_conformer(
								node.right_value,
								trait_class_trait,
								status,
								type_from_value_node,
							);
							if (uniform?.struct || uniform?.is_trait_handle) {
								trait_join_struct = uniform.struct;
								trait_join_trait_handle = !!uniform.is_trait_handle;
								trait_join_temp = `_trait_join_${assign_join_counter++}`;
								const join_size = trait_join_struct
									? get_struct_size(trait_join_struct.name, status)
									: 8;
								const join_slot = allocate_stack_space(status, join_size, 8);
								status.stack_offsets!.set(trait_join_temp, join_slot);
								const old_return_assign = status.return_assign;
								const old_return_assign_size = status.return_assign_size;
								const old_return_assign_struct_size = status.return_assign_struct_size;
								status.return_assign = trait_join_temp;
								status.return_assign_size = join_size;
								if (trait_join_struct) status.return_assign_struct_size = join_size;
								build_node(node.right_value, status);
								status.return_assign_struct_size = old_return_assign_struct_size;
								status.return_assign_size = old_return_assign_size;
								status.return_assign = old_return_assign;
							}
						}
						// Only reclaim the displaced value when the slot actually
						// OWNS it (it has an anchor). A borrowed slot
						// (`var Rule p = rules.at(0)` — not `owned_return`) has
						// no anchor: the container owns the element, so the
						// trait-shim destroy + free would dangle it (the next
						// `.at(0)` is then use-after-free). Mirrors the C
						// backend's class_alias_vars guard.
						const owns_current = find_anchor_slot(status, name) !== undefined;
						consume_anchor_slot(status, name);
						if (owns_current && !status.moved?.has(name)) {
							const label_id = (status.label_counter = (status.label_counter ?? 0) + 1);
							const no_free_label = `.Ltrait_no_free_${label_id}`;
							emit_var_load(status, "x0", name, 8);
							emit_asm(status, `cbz x0, ${no_free_label}\n`);
							emit_asm(status, `bl ${trait_class_trait}_destroy\n`);
							emit_var_load(status, "x0", name, 8);
							emit_free(status);
							emit_asm(status, `${no_free_label}:\n`);
						}
						status.moved?.delete(name);
						if (trait_join_temp && trait_join_struct) {
							// Box the joined winner (the checker's gate keeps the
							// arms fresh temporaries, so the bytes are freely
							// owned): malloc + byte copy + strdup unowned string
							// fields, then anchor the box tagged with the trait.
							const strdup_string_fields =
								!owns_strings_uniformly(trait_join_struct) &&
								!trait_join_struct.functions.some((f) => f.name === "#destroy") &&
								struct_needs_auto_destroy(trait_join_struct, status);
							const box_size = get_struct_size(trait_join_struct.name, status);
							const join_slot = status.stack_offsets!.get(trait_join_temp)!;
							emit_asm(status, `mov x0, #${box_size}\n`);
							emit_malloc(status);
							emit_var_store(status, "x0", name, 8);
							anchor_heap_pointer(status, name, decl_frame);
							mark_anchor_destroy(status, name, trait_class_trait);
							emit_asm(status, `mov x1, x0\n`);
							emit_asm(status, `add x2, x29, #${join_slot}\n`);
							const words = Math.ceil(box_size / 8);
							for (let w = 0; w < words; w++) {
								emit_asm(status, `ldr x3, [x2, #${w * 8}]\n`);
								emit_asm(status, `str x3, [x1, #${w * 8}]\n`);
							}
							emit_var_load(status, "x0", name, 8);
							if (strdup_string_fields) {
								emit_string_field_strdups_at(status, trait_join_struct.name, "x0");
							}
							build_swap(node, status, nir_swap);
							return;
						}
						if (trait_join_temp && trait_join_trait_handle) {
							// Trait-handle arms joined a word: anchor + store it.
							emit_var_load(status, "x0", trait_join_temp, 8);
							anchor_heap_pointer(status, name, decl_frame);
							mark_anchor_destroy(status, name, trait_class_trait);
							emit_var_store(status, "x0", name, 8);
							build_swap(node, status, nir_swap);
							return;
						}
						if (rhs_value_struct) {
							// BOX the conformer. Fresh constructor → run the ctor
							// into the malloc'd box; bare local donor → mv the
							// bytes (unrecorded string fields strdup in place, the
							// donor's teardown suppressed); any other concrete
							// expression → sret scratch + copy. A user `#destroy`
							// governs the fields itself — skip the strdup
							// normalization (the auto destroy is what frees).
							// A mv struct's direct string fields are
							// uniformly heap; the mv transfers them to the box
							// (strdup'ing would orphan the donor's copy — LEAK).
							const strdup_string_fields =
								!owns_strings_uniformly(rhs_value_struct) &&
								!rhs_value_struct.functions.some((f) => f.name === "#destroy") &&
								struct_needs_auto_destroy(rhs_value_struct, status);
							const box_size = get_struct_size(rhs_value_struct.name, status);
							const direct_ctor =
								node.right_value.node_type === "func_call" &&
								func_call.name === rhs_value_struct.name &&
								!builds_as_call(func_call);
							if (direct_ctor) {
								emit_asm(status, `mov x0, #${box_size}\n`);
								emit_malloc(status);
								emit_var_store(status, "x0", name, 8);
								anchor_heap_pointer(status, name, decl_frame);
								mark_anchor_destroy(status, name, trait_class_trait);
								const param_regs = ["x1", "x2", "x3", "x4", "x5", "x6", "x7"];
								const outgoing = build_constructor_params(func_call, param_regs, status);
								emit_var_load(status, "x0", name, 8);
								emit_asm(status, `bl ${func_call.mangled_name ?? `${func_call.name}_init`}\n`);
								if (outgoing > 0) emit_asm(status, `add sp, sp, #${outgoing}\n`);
								if (func_call.move_param_indices?.length) {
									for (const idx of func_call.move_param_indices) {
										mark_moved_arg(func_call, idx, status);
									}
								}
								build_swap_params(func_call, status);
								emit_var_load(status, "x0", name, 8);
								if (strdup_string_fields) {
									emit_string_field_strdups_at(status, rhs_value_struct.name, "x0");
								}
							} else if (node.right_value.node_type === "value") {
								const donor_name = (node.right_value as ValueNode).value;
								const recorded = new Set<string>();
								for (const key of status.heap_string_fields ?? []) {
									if (key.startsWith(`${donor_name}.`)) {
										recorded.add(key.slice(donor_name.length + 1));
									}
								}
								emit_asm(status, `mov x0, #${box_size}\n`);
								emit_malloc(status);
								emit_var_store(status, "x0", name, 8);
								anchor_heap_pointer(status, name, decl_frame);
								mark_anchor_destroy(status, name, trait_class_trait);
								emit_asm(status, `mov x1, x0\n`);
								get_source_address(node.right_value, status, nir_rhs);
								ensure_newline(status);
								emit_asm(status, `mov x2, x0\n`);
								emit_var_load(status, "x1", name, 8);
								const words = Math.ceil(box_size / 8);
								for (let w = 0; w < words; w++) {
									emit_asm(status, `ldr x3, [x2, #${w * 8}]\n`);
									emit_asm(status, `str x3, [x1, #${w * 8}]\n`);
								}
								emit_var_load(status, "x0", name, 8);
								if (strdup_string_fields) {
									emit_string_field_strdups_at(status, rhs_value_struct.name, "x0", 0, recorded);
								}
								mark_moved_if_struct(node.right_value, status);
								clear_heap_string_fields(status, donor_name);
							} else {
								const scratch = allocate_stack_space(status, box_size, 8);
								const old_buffer = status.struct_return_buffer;
								const old_buffer_var = status.struct_return_buffer_var;
								const old_preset = status.call_x8_preset;
								emit_asm(status, `add x8, x29, #${scratch}\n`);
								status.struct_return_buffer_var = name;
								status.struct_return_buffer = "x8";
								status.call_x8_preset = true;
								emit_rhs_value(node.right_value, nir_rhs, status);
								status.struct_return_buffer = old_buffer;
								status.struct_return_buffer_var = old_buffer_var;
								status.call_x8_preset = old_preset;
								emit_asm(status, `mov x0, #${box_size}\n`);
								emit_malloc(status);
								emit_var_store(status, "x0", name, 8);
								anchor_heap_pointer(status, name, decl_frame);
								mark_anchor_destroy(status, name, trait_class_trait);
								emit_asm(status, `mov x1, x0\n`);
								emit_asm(status, `add x2, x29, #${scratch}\n`);
								const words = Math.ceil(box_size / 8);
								for (let w = 0; w < words; w++) {
									emit_asm(status, `ldr x3, [x2, #${w * 8}]\n`);
									emit_asm(status, `str x3, [x1, #${w * 8}]\n`);
								}
								emit_var_load(status, "x0", name, 8);
								if (strdup_string_fields) {
									emit_string_field_strdups_at(status, rhs_value_struct.name, "x0");
								}
							}
							build_swap(node, status, nir_swap);
							return;
						}
						mark_moved_if_struct(node.right_value, status);
						emit_rhs_value(node.right_value, nir_rhs, status);
						ensure_newline(status);
						anchor_heap_pointer(status, name, decl_frame);
						mark_anchor_destroy(status, name, trait_class_trait);
						const offset = status.stack_offsets?.get(name);
						if (offset !== undefined) {
							emit_asm(status, `str x0, [x29, #${offset}]\n`);
						}
						build_swap(node, status, nir_swap);
						return;
					}
					// Does this variable own its current instance (have an anchor
					// slot)? Owners always do; an object-level alias only does so
					// after a previous reassignment gave it one (its initial value
					// is shared with the original owner and must NOT be freed).
					const owns_current = find_anchor_slot(status, name) !== undefined;
					const decl_frame = status.class_decl_frame?.get(name);
					// A `ref` class param's callee-saved register holds the
					// instance (loaded at function entry); the ADDRESS of the
					// caller's pointer slot is kept in ref_class_slots. Reassignment
					// transfers the caller's ownership: destroy+free the caller's
					// current instance, build the replacement, and store its pointer
					// back through that slot. The replacement belongs to the caller
					// — its anchor is synced at the call site — so it must NOT be
					// anchored or freed in this frame.
					const ref_slot = status.ref_class_slots?.get(name);
					if (ref_slot !== undefined) {
						const tmp = allocate_stack_space(status, 8, 8);
						emit_asm(status, `ldr x1, [x29, #${ref_slot}]\n`);
						emit_asm(status, `ldr x0, [x1]\n`);
						emit_asm(status, `str x0, [x29, #${tmp}]\n`);
						emit_destroy_for_anchor_slot(
							status,
							tmp,
							rhs_type.name,
							rhs_type.type_args,
							rhs_type.is_nullable ||
								!!status.current_function?.params.find((p) => p.name === name)?.type.is_nullable,
						);
						emit_asm(status, `ldr x0, [x29, #${tmp}]\n`);
						emit_free(status);
						mark_moved_if_struct(node.right_value, status);
						emit_rhs_value(node.right_value, nir_rhs, status);
						ensure_newline(status);
						emit_asm(status, `ldr x1, [x29, #${ref_slot}]\n`);
						emit_asm(status, `str x0, [x1]\n`);
						if (paramReg) {
							emit_asm(status, `mov ${paramReg}, x0\n`);
						}
						build_swap(node, status, nir_swap);
						return;
					}
					if (node.has_live_borrow) {
						// A live field/method borrow references the current
						// instance, so keep it alive (deferred reclamation) until
						// the borrow's scope ends. Disown the anchor (freed at
						// exit) and anchor the replacement in the declaration
						// frame so it survives nested scopes.
						if (owns_current) {
							defer_anchor_destroy(status, name, rhs_type.name, rhs_type.type_args);
						}
						mark_moved_if_struct(node.right_value, status);
						emit_rhs_value(node.right_value, nir_rhs, status);
						ensure_newline(status);
						anchor_heap_pointer(status, name, decl_frame);
						if (is_alias) {
							mark_anchor_destroy(status, name, rhs_type.name, rhs_type.type_args);
						}
						const offset = status.stack_offsets?.get(name);
						if (offset !== undefined) {
							emit_asm(status, `str x0, [x29, #${offset}]\n`);
						}
						build_swap(node, status, nir_swap);
						return;
					}
					// No live borrow: reclaim the current instance eagerly. This
					// is what makes reassignment sound inside a loop — the
					// emitted code frees the current instance every iteration
					// instead of deferring to a single scope-exit slot that gets
					// overwritten. Owners always own their current value. An
					// object-level alias only owns its value after its first
					// reassignment; the build can't see that statically inside a
					// loop (owns_current is evaluated once, before the alias has
					// an anchor), so it decides at runtime via the alias ownership
					// flag — freeing the current instance only once the alias has
					// taken ownership (the first reassignment leaves the shared
					// original value for its owner).
					const alias_flag =
						is_alias && !owns_current ? status.alias_owns_flag?.get(name) : undefined;
					// For a nullable class var reassigned in a loop, owns_current is
					// false at build time (no anchor from the null declaration), but
					// at runtime the var may own an instance from a prior iteration.
					// Emit a runtime-guarded reclaim so old instances don't leak.
					// (variable_types persists across the loop body's scope swap.)
					const decl_is_nullable = !!status.variable_types?.get(name)?.is_nullable;
					if (owns_current) {
						consume_anchor_slot(status, name);
						// Skip the reclaim when the var was moved (e.g. `take(mv a)`
						// then `a = Box(...)`) — the callee already freed the old
						// instance, so freeing again here would double-free.
						if (!status.moved?.has(name)) {
							emit_destroy_for_decl(
								status,
								name,
								rhs_type.name,
								undefined,
								rhs_type.type_args,
								rhs_type.is_nullable,
							);
							emit_var_load(status, "x0", name, 8);
							emit_free(status);
						}
					} else if (alias_flag !== undefined) {
						const label_id = (status.label_counter = (status.label_counter ?? 0) + 1);
						const no_free_label = `.Lalias_no_free_${label_id}`;
						emit_asm(status, `ldr x9, [x29, #${alias_flag}]\n`);
						emit_asm(status, `cbz x9, ${no_free_label}\n`);
						emit_destroy_for_decl(
							status,
							name,
							rhs_type.name,
							undefined,
							rhs_type.type_args,
							rhs_type.is_nullable,
						);
						emit_var_load(status, "x0", name, 8);
						emit_free(status);
						emit_asm(status, `${no_free_label}:\n`);
					} else if (decl_is_nullable && !status.moved?.has(name)) {
						const label_id = (status.label_counter = (status.label_counter ?? 0) + 1);
						const no_free_label = `.Lnullable_no_free_${label_id}`;
						emit_var_load(status, "x0", name, 8);
						emit_asm(status, `cbz x0, ${no_free_label}\n`);
						emit_destroy_for_decl(status, name, rhs_type.name, undefined, rhs_type.type_args, true);
						emit_var_load(status, "x0", name, 8);
						emit_free(status);
						emit_asm(status, `${no_free_label}:\n`);
					}
					mark_moved_if_struct(node.right_value, status);
					// Reassignment gives the variable a new valid value — clear any
					// stale moved flag so scope-exit cleanup frees this instance.
					status.moved?.delete(name);
					emit_rhs_value(node.right_value, nir_rhs, status);
					ensure_newline(status);
					anchor_heap_pointer(status, name, decl_frame);
					if (is_alias) {
						mark_anchor_destroy(status, name, rhs_type.name, rhs_type.type_args);
					}
					const offset = status.stack_offsets?.get(name);
					if (offset !== undefined) {
						emit_asm(status, `str x0, [x29, #${offset}]\n`);
					}
					if (alias_flag !== undefined) {
						emit_asm(status, `mov x9, #1\n`);
						emit_asm(status, `str x9, [x29, #${alias_flag}]\n`);
					}
					build_swap(node, status, nir_swap);
					return;
				}
			}
			mark_moved_if_struct(node.right_value, status);
			// A base-bearing ANON literal with a `mv` base (`m = [ .. mv x,
			// f = v ]`) transfers the base's bytes to the destination — mark the
			// DONOR moved (the literal node itself has no name, so the call
			// above is a no-op for it) or its scope-exit destroy frees the
			// bytes the destination now owns.
			if (node.right_value.node_type === "anon_struct") {
				const lit_base = (node.right_value as AnonStructNode).base;
				if (lit_base && (lit_base as ValueNode).is_moved) {
					mark_moved_if_struct(lit_base, status);
					const lit_donor = (lit_base as ValueNode).value;
					if (lit_donor) clear_heap_string_fields(status, lit_donor);
				}
			}
			if (rhs_is_struct && !rhs_struct) {
				// A deep-copy call (the synthesized struct copy or the
				// List/Map/Set library copy) borrows its receiver and returns a
				// fresh value — the donor keeps its state, so its scope-exit
				// destroy must stay live. Marking it moved set the runtime
				// owns-flag and the flag-guarded cleanup skipped the free:
				// one leaked buffer per `dst = src.copy()`. A `mv out` method
				// (`r = a.mul(b)`) returns a value of its own too, as does a
				// function returning an owning struct (`r = join(a, b)`).
				const { node_type, access } = node.right_value as AccessNode;
				const returns_owned =
					node_type === "access"
						? access.node_type === "access_func" &&
							!!(access as AccessFunctionCallNode).owned_return
						: node_type === "func_call" && !!owning_struct(variable_type(name, status), status);
				if (!returns_owned && !is_fresh_copy_call(node.right_value)) {
					const self_param = get_self_param(node.right_value, status);
					if (self_param && self_param.node_type === "value") {
						const self_name = (self_param as ValueNode).value;
						if (self_name !== name) {
							mark_moved_if_struct(self_param, status);
						}
					}
				}
			}
			// Inside a loop body the scoped-declaration table is swapped out (see
			// find_var_size) — fall back to the checker's persistent variable
			// types so the displaced value is still destroyed (otherwise a value
			// struct with mv fields leaks its buffer on every reassignment).
			// `scoped_declarations` is swapped per scope frame: an assignment
			// inside a nested scope (`if` in `while`) doesn't see the var's
			// top-level declaration, so fall back to `variable_types` — which
			// keeps the FULL Type (type_args included). Without the args the
			// displaced destroy of a generic-typed var emits the bare
			// `<Struct>_destroy` (e.g. `Task_destroy`) that nothing defines.
			const lhs_decl_type = variable_type(name, status);
			const lhs_type_name = lhs_decl_type?.name ?? "";
			const needs_pre_destroy =
				!node.displaced_is_alias &&
				rhs_is_struct &&
				!rhs_struct &&
				!paramReg &&
				!is_local_ref_var(name, status) &&
				lhs_type_name;
			// A RHS that READS the displaced value (`p = p.copy()`, `p = f(p)`)
			// must not see it reclaimed first — the copy would strdup freed
			// fields (the self-assignment use-after-free). Build the RHS first
			// and reclaim after it, mirroring the C backend's temp-first
			// treatment (expressed here through the sret temp the call already
			// produced).
			const rhs_reads_lhs =
				rhs_references_var(node.right_value, name) || call_may_read_old_value(node.right_value);
			// A local that was moved out on some path (`take(mv x)`, then
			// `x = mk(3)`) carries a runtime moved flag: the displaced value
			// is destroyed only when the local still owns it, and the store
			// makes the local an owner again — clear the flag so later
			// reassignments and the scope exit destroy the new value.
			const displaced_flag =
				status.moved?.has(name) && lhs_decl_type ? status.mv_owns_flag?.get(name) : undefined;
			const emit_displaced_local_destroy = () => {
				if (status.moved?.has(name) && nullable_struct_flag(status, name) !== undefined) {
					emit_moved_local_cleanup(status, { name, type: lhs_decl_type! });
					return;
				}
				if (displaced_flag !== undefined) {
					emit_moved_local_cleanup(status, { name, type: lhs_decl_type! });
					emit_asm(status, `str xzr, [x29, #${displaced_flag}]\n`);
					return;
				}
				emit_destroy_for_decl(
					status,
					name,
					lhs_type_name,
					undefined,
					lhs_decl_type?.type_args,
					lhs_decl_type?.is_nullable,
				);
			};
			if (needs_pre_destroy && !rhs_reads_lhs) {
				emit_displaced_local_destroy();
			}
			get_source_address(node.right_value, status, nir_rhs);
			ensure_newline(status);
			if (needs_pre_destroy && rhs_reads_lhs) {
				// x0 holds the fresh result's address — park it across the
				// displaced reclaim (the frees' `bl` clobbers x0–x18), then let
				// the store below copy the result from x0.
				emit_asm(status, `str x0, [sp, #-16]!\n`);
				emit_displaced_local_destroy();
				emit_asm(status, `ldr x0, [sp], #16\n`);
			}
			if (paramReg && is_mutable_param(name, status)) {
				if (status.function_ref_params?.has(name)) {
					// A `ref` param's register holds the CALLER's storage address.
					// For a class referent the storage is a pointer slot — the
					// reassignment swaps the pointer (`mov paramReg, x0`). For an
					// OWNING-STRUCT referent the storage is the instance itself:
					// copy the new value in through the register (destroying the
					// displaced instance's owned resources first — a loop would
					// otherwise leak one instance per iteration; the audit
					// counts them).
					// The ref param's referent type: params are not in
					// scoped_declarations — read the body's param-type map.
					const ref_param_type = status.function_param_types?.get(name) ?? new Type(lhs_type_name);
					const referent_struct = structs_named(status.structs, ref_param_type.name).find(
						(s) => !s.is_simple_type && !s.is_class,
					);
					if (referent_struct) {
						if (
							!node.displaced_is_alias &&
							(has_destroy(referent_struct) || struct_needs_auto_destroy(referent_struct, status))
						) {
							emit_asm(status, `str x0, [sp, #-16]!\n`);
							emit_asm(status, `mov x0, ${paramReg}\n`);
							emit_asm(status, `bl ${referent_struct.name}_destroy\n`);
							emit_asm(status, `ldr x0, [sp], #16\n`);
						}
						emit_asm(status, `mov x1, ${paramReg}\n`);
						emit_struct_copy("x0", "x1", 0, struct_size, status);
					} else {
						emit_asm(status, `mov ${paramReg}, x0\n`);
					}
				} else {
					emit_asm(status, `mov x1, ${paramReg}\n`);
					emit_struct_copy("x0", "x1", 0, struct_size, status);
				}
			} else if (paramReg) {
				emit_asm(status, `// cannot assign to const param\n`);
			} else if (is_local_ref_var(name, status) && !rhs_struct && status.ref_slot_vars?.has(name)) {
				// A slot borrow (`ref v = xs.at(i)`, a `with` binding): the
				// alias addresses a value the container owns, so the new value
				// replaces it IN the slot — destroy the displaced value through
				// the alias, then copy the new bytes in. (The RHS is already
				// built into its temp, so a RHS that reads the alias saw the
				// old value.) Repointing would strand the slot and leak the
				// new value.
				const slot_struct_name = resolve_struct_name(
					lhs_type_name,
					lhs_decl_type?.type_args,
					status,
				);
				const slot_struct = structs_named(status.structs, slot_struct_name).at(0);
				if (
					slot_struct &&
					(has_destroy(slot_struct) || struct_needs_auto_destroy(slot_struct, status))
				) {
					emit_asm(status, `str x0, [sp, #-16]!\n`);
					emit_var_load(status, "x0", name, 8);
					emit_asm(status, `bl ${slot_struct.name}_destroy\n`);
					emit_asm(status, `ldr x0, [sp], #16\n`);
				}
				emit_var_load(status, "x1", name, 8);
				emit_struct_copy("x0", "x1", 0, struct_size, status);
			} else if (is_local_ref_var(name, status)) {
				if (rhs_struct) {
					const anchor = find_anchor_slot(status, name);
					if (anchor !== undefined) {
						const var_offset = status.stack_offsets?.get(name);
						emit_asm(status, `str x0, [sp, #-16]!\n`);
						// Destroy the old instance (#destroy + free owned fields)
						// before freeing its memory, so a class with class fields
						// doesn't leak them each reassignment (compounds in a loop).
						emit_destroy_for_anchor_slot(
							status,
							anchor,
							rhs_type.name,
							rhs_type.type_args,
							rhs_type.is_nullable,
						);
						emit_asm(status, `ldr x0, [x29, #${anchor}]\n`);
						emit_free(status);
						emit_asm(status, `ldr x3, [sp], #16\n`);
						emit_asm(status, `str x3, [x29, #${anchor}]\n`);
						if (var_offset !== undefined) {
							emit_asm(status, `str x3, [x29, #${var_offset}]\n`);
						} else {
							emit_var_address(status, "x1", name);
							emit_asm(status, `str x3, [x1]\n`);
						}
					} else {
						emit_var_address(status, "x1", name);
						emit_asm(status, `str x0, [x1]\n`);
					}
				} else {
					emit_var_address(status, "x1", name);
					emit_asm(status, `str x0, [x1]\n`);
				}
			} else {
				if (rhs_struct) {
					const anchor = find_anchor_slot(status, name);
					if (anchor !== undefined) {
						const var_offset = status.stack_offsets?.get(name);
						emit_asm(status, `str x0, [sp, #-16]!\n`);
						// Run the old instance's #destroy (and free its owned class
						// fields) before freeing its memory — a bare free here would
						// leak the fields every reassignment, which compounds in a
						// loop. emit_destroy_for_anchor_slot loads [anchor] itself.
						emit_destroy_for_anchor_slot(
							status,
							anchor,
							rhs_type.name,
							rhs_type.type_args,
							rhs_type.is_nullable,
						);
						emit_asm(status, `ldr x0, [x29, #${anchor}]\n`);
						emit_free(status);
						emit_asm(status, `ldr x3, [sp], #16\n`);
						emit_asm(status, `str x3, [x29, #${anchor}]\n`);
						if (var_offset !== undefined) {
							emit_asm(status, `str x3, [x29, #${var_offset}]\n`);
						} else {
							emit_var_address(status, "x1", name);
							emit_asm(status, `str x3, [x1]\n`);
						}
					} else {
						emit_var_address(status, "x1", name);
						emit_struct_copy("x0", "x1", 0, struct_size, status);
					}
				} else {
					emit_var_address(status, "x1", name);
					emit_struct_copy("x0", "x1", 0, struct_size, status);
				}
			}
			// A fresh CONSTRUCTOR reassignment (`p = Pair("y")`) seeds the
			// string fields whose defaults are non-literal heap expressions
			// — record them so scope exit frees the evaluated default and a
			// displaced store reclaims it. MUST precede the overrides below
			// — their displaced-free keys on the record. Plain locals only:
			// a `ref` param writes through to the caller's storage, which
			// the caller's own records track (a record here would free the
			// caller's field at this scope's exit). OVERRIDDEN fields are
			// skipped: the RHS ctor built into an expression temp whose
			// raw override stores already replaced the seed (reclaimed at
			// that boundary), so the field holds the OVERRIDE value — its
			// ownership is not the default's.
			if (
				node.right_value.node_type === "func_call" &&
				!paramReg &&
				!is_local_ref_var(name, status)
			) {
				const rhs_call = node.right_value as FunctionCallNode;
				const rhs_ctor_struct = structs_named(status.structs, rhs_call.name).find(
					(s) => !s.is_simple_type && !s.is_class,
				);
				if (rhs_ctor_struct) {
					const overridden = new Set(rhs_call.field_overrides?.map((o) => o.name) ?? []);
					record_ctor_heap_default_fields(
						name,
						rhs_ctor_struct,
						status,
						(seed) => is_owned_heap_temp(seed, status),
						overridden,
					);
				}
			}
			// `x = [ .. <base>, f = v ]`: the copy above landed the base's
			// bytes; apply the override field stores to the destination now.
			// A CTOR-call base is the exception: the construction path already
			// applied the overrides to the expression temp (the pre-reclaim +
			// raw stores above the copy — see the overridden-fields note on
			// record_ctor_heap_default_fields), so re-applying here would run
			// the ownership-normalized store's displaced free over the RAW
			// override pair the temp-level store left (B1 cutover stale-free).
			if (has_field_overrides(node.right_value)) {
				const rhs_call =
					node.right_value.node_type === "func_call"
						? (node.right_value as FunctionCallNode)
						: undefined;
				const ctor_base_applied_at_temp =
					!!rhs_call?.field_overrides?.length && rhs_call.name === rhs_call.type?.name;
				if (!ctor_base_applied_at_temp) {
					emit_field_overrides(name, node.right_value, build_node, status);
				}
			}
			build_swap(node, status, nir_swap);
			return;
		}

		// BASE↔CASE enum conversion assignment (PERF_PLAN item 13(3), stamped
		// by check_assignment_node): reclaim the displaced payloads of the
		// base-typed slot (tag-guarded on the PARENT layout), build the case
		// value, and copy the PARENT-size prefix (the case mono's layout is
		// a byte-prefix of the parent's; the copied tail bytes are padding
		// the tag-driven reads never touch). The donor moves: mark_moved
		// suppresses its scope-exit teardown so exactly one owner remains.
		if (node.enum_case_conversion?.direction === "case_to_base" && !node.operator) {
			const case_mono = status.enums.find((e) => e.name === rhs_type.name && e.is_case_mono);
			const parent = case_mono?.parent_enum;
			const lhs_enum = parent ? status.enums.find((e) => e.name === parent) : undefined;
			if (parent && lhs_enum) {
				const parent_size = get_enum_size(parent, status);
				const lhs_enum = status.enums.find((e) => e.name === parent);
				if (
					lhs_enum?.cases.some((c) =>
						c.params.some(
							(p) => p.type.name === "string" || !!enum_payload_destroy_struct(p, status),
						),
					)
				) {
					emit_enum_payload_frees(status, parent, name);
				}
				mark_moved_if_struct(node.right_value, status);
				emit_rhs_value(node.right_value, nir_rhs, status);
				ensure_newline(status);
				emit_var_address(status, "x1", name);
				emit_struct_copy("x0", "x1", 0, parent_size, status);
				build_swap(node, status, nir_swap);
				return;
			}
		}

		// Enum with associated data is multi-word (tag + payload). The RHS
		// builds to a temp address in x0; copy the full enum bytes into the
		// variable's stack slot (a plain `str` would only store the address).
		// Reassignment displaces the old value: free its owned payloads (a
		// string payload is a strdup'd copy, a mv-struct payload owns its
		// fields — tag-guarded) BEFORE the copy — scope-exit only reclaims
		// the final value, so the displaced payload would otherwise leak.
		if (rhs_is_enum_with_data && !node.operator) {
			// A stamped case→base conversion copies the base layout: the
			// displaced-payload frees and the copy width key on the PARENT
			// enum (the slot's declared layout), not the case mono.
			const conversion_base =
				node.enum_case_conversion?.direction === "case_to_base"
					? status.enums.find((e) => e.name === rhs_type.name && e.is_case_mono)?.parent_enum
					: undefined;
			const layout_enum = conversion_base ?? rhs_type.name;
			const enum_size = get_enum_size(layout_enum, status);
			const enum_address = (reg: string) =>
				is_local_ref_var(name, status)
					? emit_deref_var_address(status, reg, name)
					: emit_var_address(status, reg, name);
			const lhs_enum = status.enums.find((e) => e.name === layout_enum);
			if (
				!node.displaced_is_alias &&
				lhs_enum?.cases.some((c) =>
					c.params.some(
						(p) => p.type.name === "string" || !!enum_payload_destroy_struct(p, status),
					),
				)
			) {
				enum_address("x0");
				emit_enum_payload_frees_at(status, rhs_type.name, "x0");
			}
			emit_rhs_value(node.right_value, nir_rhs, status);
			ensure_newline(status);
			enum_address("x1");
			emit_struct_copy("x0", "x1", 0, enum_size, status);
			build_swap(node, status, nir_swap);
			return;
		}

		const size = find_var_size(name, status);
		const lhs_decl = status.scoped_declarations.find((d) => d.name === name);
		// Inside a loop body the scoped-declaration table is swapped out (see
		// find_var_size) — fall back to the checker's persistent variable
		// types so a float `x += f` in a loop still lowers to fadd.
		const lhs_type_name = lhs_decl?.type?.name ?? variable_type(name, status)?.name ?? "";
		const store_op = get_store_instruction(size);
		const store_reg = get_store_reg("x0", size);
		if (paramReg) {
			if (is_mutable_param(name, status)) {
				emit_asm(status, `mov x2, ${paramReg}\n`);
				emit_rhs_value(node.right_value, nir_rhs, status);
				if (node.operator) {
					// x0 holds the RHS; the old value lands in x1. (The
					// historical `mov x1, x0` here clobbered the old value
					// with the RHS, making `p += r` compute r + r.)
					emit_asm(status, `\nstr x0, [sp, #-16]!\n`);
					const load_op = get_load_instruction(size);
					const load_reg = get_load_reg("x1", size);
					emit_asm(status, `${load_op} ${load_reg}, [x2]\n`);
					emit_asm(status, `str x1, [sp, #-16]!\n`);
					emit_asm(status, `ldr x0, [sp], #16\n`);
					emit_asm(status, `ldr x1, [sp], #16\n`);
					emit_compound_op(node.operator, status, is_float_type(lhs_type_name));
				}
				emit_asm(status, `\n${store_op} ${store_reg}, [x2]\n`);
			} else {
				emit_rhs_value(node.right_value, nir_rhs, status);
				emit_asm(status, `\n// cannot assign to const param\n`);
			}
		} else if (status.function_ref_params?.has(name)) {
			const struct_type = structs_named(status.structs, lhs_type_name).find((s) => s.is_class);
			if (struct_type && !node.operator && node.right_value.node_type === "func_call") {
				const func_call = node.right_value as import("../nodes/FunctionCallNode.ts").default;
				const is_constructor = structs_named(status.structs, func_call.name).find(
					(s) => !s.is_simple_type,
				);
				if (is_constructor) {
					emit_rhs_value(node.right_value, nir_rhs, status);
					ensure_newline(status);
					anchor_heap_pointer(status, name);
					const offset = status.stack_offsets?.get(name);
					if (offset !== undefined) {
						emit_asm(status, `str x0, [x29, #${offset}]\n`);
					}
					build_swap(node, status, nir_swap);
					return;
				}
			}
			if (struct_type && !node.operator) {
				status.last_result_is_heap = false;
				emit_rhs_value(node.right_value, nir_rhs, status);
				ensure_newline(status);
				// Reclaim a nullable class instance being overwritten by a non-
				// constructor RHS (e.g. `a = null` or `a = other_nullable`).
				// The constructor path above handles its own reclamation; this
				// catches the value-typed RHS path that would otherwise just
				// overwrite the slot and leak the old heap instance. Skip the
				// free when the var was moved — the callee already freed it.
				const was_moved = !!status.moved?.has(name);
				if (find_anchor_slot(status, name) !== undefined) {
					emit_asm(status, `str x0, [sp, #-16]!\n`);
					if (!was_moved) {
						emit_destroy_for_decl(
							status,
							name,
							lhs_type_name,
							undefined,
							lhs_decl?.type?.type_args,
							lhs_decl?.type?.is_nullable,
						);
						emit_var_load(status, "x0", name, 8);
						emit_free(status);
					}
					consume_anchor_slot(status, name);
					emit_asm(status, `ldr x0, [sp], #16\n`);
				}
				// Only anchor when the RHS produced a fresh heap allocation
				// (e.g. a factory function). Borrowed references returned by
				// accessor methods must not be anchored — they are owned
				// elsewhere and anchoring them would cause a double-free.
				if (status.last_result_is_heap) {
					anchor_heap_pointer(status, name);
				}
				const offset = status.stack_offsets?.get(name);
				if (offset !== undefined) {
					emit_asm(status, `str x0, [x29, #${offset}]\n`);
				}
				build_swap(node, status, nir_swap);
				return;
			}
			// The caller's pointer is kept in a stack slot (or register) and the
			// pointee may be smaller than 8 bytes (`ref bool` / `ref uint8` / …),
			// so resolve the load/store width from the left value's pointee type
			// rather than `find_var_size` (which only sees scoped_declarations
			// and so returns 8 for every param — writing `str x0` where `strb w0`
			// is needed and clobbering adjacent memory).
			const ref_type_name = (node.left_value as ValueNode).type?.name;
			const ref_size = ref_type_name ? aarch64_size(ref_type_name) : size;
			const ref_store_op = get_store_instruction(ref_size);
			const ref_store_reg = get_store_reg("x0", ref_size);
			if (node.operator) {
				// Compound assignment (`n += 1`): read the current value through
				// the caller's pointer, build the RHS, combine, and store back.
				// The pointer and the old value must survive a complex RHS
				// build, so they are spilled to the stack — build_node freely
				// reuses x1/x2 as scratch. A simple RHS (literal/plain var)
				// touches neither, skipping both spills.
				load_ref_param_pointer("x2", name, status);
				const load_op = get_load_instruction(ref_size);
				const load_reg = get_load_reg("x1", ref_size);
				emit_asm(status, `${load_op} ${load_reg}, [x2]\n`);
				const keep = rhs_preserves_x1(node, status);
				if (!keep) {
					emit_asm(status, `str x2, [sp, #-16]!\n`);
					emit_asm(status, `str x1, [sp, #-16]!\n`);
				}
				emit_rhs_value(node.right_value, nir_rhs, status);
				emit_asm(status, `\n`);
				if (!keep) {
					emit_asm(status, `ldr x1, [sp], #16\n`);
					emit_asm(status, `ldr x2, [sp], #16\n`);
				}
				emit_compound_op(node.operator, status, is_float_type(ref_type_name));
				emit_asm(status, `${ref_store_op} ${ref_store_reg}, [x2]\n`);
			} else {
				// Plain assignment. Build the RHS FIRST: its reads of the ref
				// param re-derive the caller's pointer from the stack slot, so
				// no register needs to survive build_node. Parking the pointer
				// in x2 across build_node(rhs) is unsound — the RHS freely
				// reuses x2 as scratch (e.g. the right operand of `+`), so the
				// final store would hit a garbage address.
				status.last_result_is_heap = false;
				emit_rhs_value(node.right_value, nir_rhs, status);
				ensure_newline(status);
				// A `ref string` pointee: the write goes through to the
				// CALLER's storage, whose scope-exit ownership tracking
				// (heap_strings) may free it. Storing a non-mv value (a
				// rodata literal, another variable's string) would make that
				// free invalid — strdup it so the caller's slot keeps mv a
				// heap copy. The displaced old value leaks (the callee can't
				// know whether the caller's slot was owned); a fresh-heap RHS
				// (last_result_is_heap) is stored directly. Mirrors the C
				// backend's ref-string-param lowering.
				if (ref_type_name === "string" && !status.last_result_is_heap) {
					emit_strdup(status);
				}
				load_ref_param_pointer("x2", name, status);
				if (ref_size === 16) {
					// Fat string: write BOTH halves through the caller's
					// pointer (ptr at +0, len at +8).
					// An OWNED slot pointee — a `for ref` item's array row or a
					// List/Map element slot (`ref_slot_vars`, the `ref string s =
					// list.at(i)` element borrow) — must reclaim the displaced
					// pair before the overwrite; the new pair is parked across
					// the free (emit_free's `bl` clobbers x0/x1, and x2 is
					// caller-saved), so it parks in x19 with them (the
					// writeback's parking convention); x2 is RELOADED from x19
					// after the call, before the final stores. An ordinary
					// `ref string` param can't free: the caller's ownership is
					// unknown, so its store leaks instead.
					const loop_borrowed = !!status.loop_ref_borrow_items?.has(name);
					const owned_slot_borrow = loop_borrowed || status.ref_slot_vars?.has(name) === true;
					// A parameter stored to more than once: what this function put
					// there before is freed, the caller's own string isn't.
					const entry = status.ref_string_entries?.get(name);
					if (owned_slot_borrow || entry !== undefined) {
						emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
						emit_asm(status, `stp x19, x20, [sp, #-16]!\n`);
						emit_asm(status, `mov x19, x2\n`);
						emit_asm(status, `ldr x0, [x19]\n`);
						const kept = `.Lkept_entry_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
						if (entry !== undefined) {
							emit_asm(status, `ldr x9, [x29, #${entry}]\n`);
							emit_asm(status, `cmp x0, x9\n`);
							emit_asm(status, `b.eq ${kept}\n`);
						}
						emit_free(status);
						if (entry !== undefined) emit_asm(status, `${kept}:\n`);
						emit_asm(status, `mov x2, x19\n`);
						emit_asm(status, `ldp x19, x20, [sp], #16\n`);
						emit_asm(status, `ldp x0, x1, [sp], #16\n`);
						emit_asm(status, `str x0, [x2]\n`);
						emit_asm(status, `str x1, [x2, #8]\n`);
					} else {
						emit_asm(status, `str x0, [x2]\n`);
						emit_asm(status, `str x1, [x2, #8]\n`);
					}
				} else {
					emit_asm(status, `${ref_store_op} ${ref_store_reg}, [x2]\n`);
				}
			}
		} else if (node.operator) {
			const alloc_reg_op = status.register_allocations?.get(name);
			// Literal-compound fast path (ASM_PLAN_2 tranche F): `x += 1` /
			// `i -= 2` on a promoted x-target folds to one `add/sub xN, xN,
			// #imm` — no x1 round-trip, no spill. Only +/- with immediates
			// the `add imm12` form takes (0..4095); everything else keeps
			// the generic compound sequence below. (Compound operators ride
			// the two-char token form `+=`/`-=` — the first character is the
			// arithmetic op.)
			const arith_op = node.operator === "+=" ? "+" : node.operator === "-=" ? "-" : null;
			if (alloc_reg_op?.startsWith("x") && arith_op) {
				const lit =
					node.right_value.node_type === "value"
						? (node.right_value as ValueNode).value
						: undefined;
				if (lit !== undefined && is_int_literal(lit)) {
					const mag = parse_int_literal_bigint(lit);
					if (mag !== null && mag >= 0n && mag <= 4095n) {
						const mn = arith_op === "+" ? "add" : "sub";
						emit_asm(status, `${mn} ${alloc_reg_op}, ${alloc_reg_op}, #${mag.toString()}\n`);
						// A register holds 64 bits: wrap a sized target here, as
						// a store to its slot would.
						emit_sized_wrap(alloc_reg_op, lhs_type_name, status);
						build_swap(node, status, nir_swap);
						return;
					}
				}
			}
			if (alloc_reg_op) {
				// Float compound assignment on a promoted d-register: build
				// a call-free RHS through the float expression tree into a
				// fresh d temp and combine in place. The generic path below
				// spills the old value and stages the RHS through x0/d0, and
				// a RHS tree like `a.at(i) * b.at(i)` would spill each
				// operand through the stack.
				if (
					alloc_reg_op.startsWith("d") &&
					(node.operator === "+=" || node.operator === "-=" || node.operator === "*=") &&
					!tree_has_call(node.right_value, new Set(), status)
				) {
					const budget = { n: 14 - (status.slp_pair_vregs?.size ?? 0) };
					if (float_tree_ok(node.right_value, budget)) {
						const next = { v: 0 };
						const rhs_reg = alloc_float_tree_temp(next, status);
						build_float_tree(node.right_value, rhs_reg, next, status);
						const fop = node.operator === "+=" ? "fadd" : node.operator === "-=" ? "fsub" : "fmul";
						emit_asm(status, `${fop} ${alloc_reg_op}, ${alloc_reg_op}, ${rhs_reg}\n`);
						ensure_newline(status);
						build_swap(node, status, nir_swap);
						return;
					}
				}
				if (alloc_reg_op.startsWith("d")) {
					emit_asm(status, `fmov x1, ${alloc_reg_op}\n`);
				} else {
					emit_asm(status, `mov x1, ${alloc_reg_op}\n`);
				}
				const keep = rhs_preserves_x1(node, status);
				if (!keep) emit_asm(status, `str x1, [sp, #-16]!\n`);
				emit_rhs_value(node.right_value, nir_rhs, status);
				emit_asm(status, `\n`);
				if (!keep) emit_asm(status, `ldr x1, [sp], #16\n`);
				emit_compound_op(
					node.operator,
					status,
					alloc_reg_op.startsWith("d") || is_float_type(lhs_type_name),
				);
				if (alloc_reg_op.startsWith("d")) {
					emit_asm(status, `fmov ${alloc_reg_op}, x0\n`);
				} else {
					emit_asm(status, `mov ${alloc_reg_op}, x0\n`);
					emit_sized_wrap(alloc_reg_op, lhs_type_name, status);
				}
			} else {
				emit_var_address(status, "x1", name);
				const load_op = get_load_instruction(size);
				const load_reg = get_load_reg("x1", size);
				emit_asm(status, `${load_op} ${load_reg}, [x1]\n`);
				const keep = rhs_preserves_x1(node, status);
				if (!keep) emit_asm(status, `str x1, [sp, #-16]!\n`);
				emit_rhs_value(node.right_value, nir_rhs, status);
				emit_asm(status, `\n`);
				if (!keep) emit_asm(status, `ldr x1, [sp], #16\n`);
				emit_compound_op(node.operator, status, is_float_type(lhs_type_name));
				emit_var_address(status, "x1", name);
				emit_asm(status, `${store_op} ${store_reg}, [x1]\n`);
			}
		} else {
			const lhs_is_heap = status.heap_strings?.has(name);
			// A `for ref x of strings` item (registered while its loop body
			// builds; a declared local of the same name resolves through its
			// declaration and never maps to the flag): its displaced-value
			// free below is guarded on the runtime owns-flag instead of this
			// static mark. The reassignment may sit in a branch the iteration
			// skips — a flag-0 item still aliases the array row, and an
			// unconditional free would reclaim the row under the slot's feet
			// (the writeback's displaced-row free would then release a stale
			// pointer).
			const ref_item_shadowed = all_scope_frames(status).some((frame) =>
				frame.some((d) => d.name === name),
			);
			const ref_item_flag_offset = ref_item_shadowed
				? undefined
				: status.ref_item_flag_offsets?.get(name);
			// Fast path: assignment to a register-allocated float var from a
			// float expression. The default assignment codegen builds the RHS
			// into x0 (the float op emitting `fmov x0, d0`) then stores it
			// back into the d-register (`fmov dN, x0`) — a d0→x0→dN round-trip
			// that costs two `fmov` per assignment. By requesting the d0 fast
			// path (`float_result_in_d0`), nested float operations in the RHS
			// leave their result in d0 and we mv directly d0→dN (one `fmov`).
			// Non-float-op RHS (variables, literals, function calls, casts)
			// don't consume the flag, so we fall back to the x0 path for them.
			// This is the dominant remaining codegen cost in mandelbrot's
			// mbrot inner loop (4 float assignments per iteration).
			const alloc_reg_fast = status.register_allocations?.get(name);
			if (alloc_reg_fast?.startsWith("d") && !node.operator && !lhs_is_heap) {
				status.last_result_is_heap = false;
				status.float_result_in_d0 = true;
				// Float expression-tree allocation (ASM_PLAN_2 tranche C):
				// call-free trees allocate into the untouched v16-v31 pool
				// with the root landing directly in the target register —
				// no d0/d1 scratch, no spills, no writeback fmov.
				if (alloc_reg_fast !== "d0" && alloc_reg_fast !== "d1" && alloc_reg_fast !== "d2") {
					if (!tree_has_call(node.right_value, new Set(), status)) {
						const budget = { n: 14 - (status.slp_pair_vregs?.size ?? 0) };
						if (float_tree_ok(node.right_value, budget)) {
							status.float_result_in_d0 = false;
							build_float_tree(node.right_value, alloc_reg_fast, { v: 0 }, status);
							ensure_newline(status);
							build_swap(node, status, nir_swap);
							return;
						}
					}
				}
				// Destination hint (ASM_PLAN_2 tranche C): a float-op RHS
				// root emits directly into the target's register — no d0 +
				// writeback fmov. Scratch-safety guard: the hint is never
				// d0-d2 (the expression scratch registers).
				const hint_ok =
					alloc_reg_fast !== "d0" && alloc_reg_fast !== "d1" && alloc_reg_fast !== "d2";
				if (hint_ok) status.float_dest_hint = alloc_reg_fast;
				emit_rhs_value(node.right_value, nir_rhs, status);
				const hint_consumed = hint_ok && status.float_dest_hint === undefined;
				status.float_dest_hint = undefined;
				ensure_newline(status);
				if (hint_consumed) {
					// The root op already wrote the target register.
				} else if (!status.float_result_in_d0) {
					if (alloc_reg_fast !== "d0") {
						emit_asm(status, `fmov ${alloc_reg_fast}, d0\n`);
					}
				} else {
					status.float_result_in_d0 = false;
					emit_asm(status, `fmov ${alloc_reg_fast}, x0\n`);
				}
				build_swap(node, status, nir_swap);
				return;
			}
			// Int fast path (ASM_PLAN_2 tranche F): assignment to a promoted
			// x-register target from an integer expression. Two tiers, the
			// analogs of the float tree + hint above:
			// (a) call-free int trees allocate interior results into the
			//     untouched x12-x15 pool with the root landing directly in
			//     the target register;
			// (b) otherwise the root int op emits into the target via
			//     int_dest_hint (callee-saved x23-x28 only — a call inside
			//     the RHS would clobber x12-x15 before the root reads its
			//     sources). Unconsumed hints (leaf/call/cast RHS) fall back
			//     to the x0 writeback mov.
			const alloc_reg_int = status.register_allocations?.get(name);
			if (alloc_reg_int?.startsWith("x") && !node.operator && !lhs_is_heap) {
				status.last_result_is_heap = false;
				const rhs_call_free = tree_is_call_free(node.right_value, status, new Set());
				if (alloc_reg_int !== "x0" && alloc_reg_int !== "x1" && alloc_reg_int !== "x2") {
					if (rhs_call_free) {
						const allocs = count_int_tree_allocs(node.right_value, status);
						if (allocs <= INT_TREE_POOL) {
							build_int_tree(node.right_value, alloc_reg_int, { v: 0 }, status);
							ensure_newline(status);
							build_swap(node, status, nir_swap);
							return;
						}
					}
				}
				// Hint-safe targets: callee-saved always; the caller-saved
				// ext pool only when the RHS itself contains no call (in a
				// call-free loop nothing else can clobber x12-x15 either).
				const hint_set =
					/^x2[3-8]$/.test(alloc_reg_int) || (rhs_call_free && /^x1[2-5]$/.test(alloc_reg_int));
				if (hint_set) {
					status.int_dest_hint = alloc_reg_int;
				}
				emit_rhs_value(node.right_value, nir_rhs, status);
				ensure_newline(status);
				// Consumed only if it was set: a target outside the hint-safe
				// pools (`x8`) never gets a hint, and reading the unset hint as
				// "consumed" dropped the writeback mov — the loop's new value
				// stayed in x0 and the promoted register kept its old one.
				const hint_consumed = hint_set && status.int_dest_hint === undefined;
				status.int_dest_hint = undefined;
				if (!hint_consumed && alloc_reg_int !== "x0") {
					emit_asm(status, `mov ${alloc_reg_int}, x0\n`);
				}
				build_swap(node, status, nir_swap);
				return;
			}
			status.last_result_is_heap = false;
			// Build the RHS first: it may read the current (old) value of `name`
			// (e.g. `s = s + "x"`), so the old value must still be alive here.
			emit_rhs_value(node.right_value, nir_rhs, status);
			ensure_newline(status);
			// A `view string` RHS into an owned string slot (`s = v`)
			// materializes an OWNED heap copy bounded by the view's len —
			// never an alias of the source buffer (mirrors the declaration
			// path). The value build leaves the (ptr, len) pair in x0/x1;
			// copy it, and mark the target for scope-exit cleanup below.
			// View-typed targets re-point instead and are excluded.
			const assign_lhs_type =
				status.scoped_declarations.find((d) => d.name === name)?.type ??
				status.variable_types?.get(name);
			const rhs_is_view_into_owned =
				!node.swap &&
				!node.operator &&
				size === 16 &&
				assign_lhs_type?.name === "string" &&
				!assign_lhs_type.is_view &&
				is_view_value(node.right_value, status);
			if (rhs_is_view_into_owned) {
				emit_view_materialize_owned(status);
				ensure_newline(status);
			}
			// Preserve the freshly computed value across freeing the old value.
			// A fat string rides the (x0, x1) pair — save BOTH halves.
			const saves_fat_pair = size === 16;
			if (saves_fat_pair) {
				emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
			} else {
				emit_asm(status, `str x0, [sp, #-16]!\n`);
			}
			if (lhs_is_heap) {
				if (ref_item_flag_offset !== undefined) {
					// Runtime owns-flag guard: free the displaced pair only
					// when the item actually owns it this iteration.
					const skip_disp = `.Lskip_ref_disp_${(status.label_counter =
						(status.label_counter ?? 0) + 1)}`;
					emit_asm(status, `ldr x0, [x29, #${ref_item_flag_offset}]\n`);
					emit_asm(status, `cbz x0, ${skip_disp}\n`);
					emit_var_load(status, "x0", name, 8);
					emit_free(status);
					status.heap_strings!.delete(name);
					emit_asm(status, `${skip_disp}:\n`);
				} else if (status.mv_owns_flag?.has(name)) {
					// A local whose pair was moved out (`a = mv b` set b's
					// flag) no longer owns it: free only while the flag says
					// it owns, and the store below makes it an owner again.
					const moved_flag = status.mv_owns_flag.get(name)!;
					const skip_moved = `.Lskip_moved_disp_${(status.label_counter =
						(status.label_counter ?? 0) + 1)}`;
					emit_asm(status, `ldr x0, [x29, #${moved_flag}]\n`);
					emit_asm(status, `cbnz x0, ${skip_moved}\n`);
					emit_var_load(status, "x0", name, 8);
					emit_free(status);
					emit_asm(status, `${skip_moved}:\n`);
					emit_asm(status, `str xzr, [x29, #${moved_flag}]\n`);
					status.heap_strings!.delete(name);
				} else {
					emit_var_load(status, "x0", name, 8);
					emit_free(status);
					status.heap_strings!.delete(name);
				}
			}
			if (saves_fat_pair) {
				emit_asm(status, `ldp x0, x1, [sp], #16\n`);
			} else {
				emit_asm(status, `ldr x0, [sp], #16\n`);
			}
			// Ownership of the new value. last_result_is_heap means the RHS
			// produced a fresh heap string, so the target now owns a heap
			// value. (Don't key off lhs_type_name: inside a loop body the
			// scoped-declaration table is swapped out, so the type can't
			// always be resolved here.)
			// A bare owned-string VARIABLE RHS (`s = t`) is value semantics:
			// strdup the source so the target owns its own bytes — the plain
			// pair-copy left the two variables aliasing one heap block (the
			// source's scope-exit free dangled the target, and writes through
			// either name showed up in the other). Move-on-last-use: when the
			// checker proved the source is never read or written again,
			// transfer the pair and the ownership mark instead — the source's
			// scope-exit free is suppressed by dropping it from heap_strings
			// (the frame entries are gated on the global set), leaving exactly
			// one owner.
			const rhs_value =
				node.right_value.node_type === "value" ? (node.right_value as ValueNode) : undefined;
			const rhs_is_string_var =
				!node.swap &&
				!!rhs_value &&
				typeof rhs_value.value === "string" &&
				/^[A-Za-z_][A-Za-z0-9_]*$/.test(rhs_value.value) &&
				rhs_value.value !== "true" &&
				rhs_value.value !== "false" &&
				rhs_value.value !== "null" &&
				!rhs_value.is_moved &&
				size === 16 &&
				rhs_value.type?.name === "string" &&
				!rhs_value.type?.is_view;
			const move_source =
				rhs_is_string_var && (node as AssignmentNode).last_use_move && move_on_last_use_enabled()
					? (rhs_value as ValueNode).value
					: undefined;
			// EXPLICIT `s = mv t`: ownership transfer by contract. When the
			// source owns heap, mv the ownership mark from source to target
			// — exactly one owner frees the bytes. A source that owns nothing
			// (literal-held/borrow-held var) transfers nothing trackable: the
			// raw pair store below keeps the historical behavior.
			const explicit_move_source =
				!node.swap &&
				!!rhs_value &&
				rhs_value.is_moved &&
				size === 16 &&
				rhs_value.type?.name === "string" &&
				!rhs_value.type?.is_view
					? rhs_value.value
					: undefined;
			// A borrow-RECEPTACLE target (force-heap scan: it receives a heap
			// value somewhere later, so its reassign/scope-exit frees are
			// emitted unconditionally) must own heap on EVERY path — strdup the
			// borrow into an owned copy and register the cleanup, instead of
			// storing the raw borrow (which a not-taken restart branch would
			// leave in the slot for the exit free to reclaim).
			const rhs_is_borrow_reception =
				!node.swap && size === 16 && is_string_borrow(node.right_value);
			// A FIELD-read RHS (`s = obj.field`) is a BORROW — the pair
			// aliases the field's storage. Whether the target ends up
			// heap-owned must not depend on the STALE `last_result_is_heap`
			// flag (whatever the PREVIOUS statement built): a stale-true mark
			// frees the field's pointer at this scope's exit while the
			// field's owner reclaims it too (the displaced container-field
			// destroy, `replace_T`, teardown) — the assignment-path twin of
			// the declaration path's stale-flag fix (the allmark sanitize
			// crash). A force-heap receptacle takes an owned copy instead.
			const rhs_is_field_read =
				!node.swap &&
				size === 16 &&
				node.right_value.node_type === "access" &&
				(node.right_value as AccessNode).access.node_type === "access_field";
			// A BARE-VARIABLE RHS (`s = value`) whose source is NOT recorded
			// heap-owned is a borrow reception too: the pair aliases whatever
			// the source borrows (a field read kept in a local, a param, a
			// view-derived pair). The stale `last_result_is_heap` flag must
			// not mark the target here for the same reason as the field-read
			// case above — a stale-true mark frees the borrowed bytes at this
			// scope's exit while the owner frees them too (the allmark
			// sanitize double free: `attr.value = value` after
			// `var value = it.value`). Ownership travels from the SOURCE's
			// record, never from the stale flag.
			const rhs_var_name =
				!node.swap &&
				size === 16 &&
				node.right_value.node_type === "value" &&
				!(node.right_value as ValueNode).type?.is_view
					? (node.right_value as ValueNode).value
					: undefined;
			const rhs_is_unrecorded_var_read =
				rhs_var_name !== undefined && !status.heap_strings?.has(rhs_var_name);
			const borrow_needs_dup =
				(rhs_is_borrow_reception || rhs_is_field_read || rhs_is_unrecorded_var_read) &&
				!!status.force_heap_strings?.has(name);
			// The mv transfer is sound only when the source ACTUALLY owns
			// heap: a source holding non-heap data (a folded string-literal
			// concat lands in rodata; a borrow holds container memory) owns
			// nothing, so the raw pair transfer would leave the heap-marked
			// target freeing rodata/container bytes at scope exit (a nullable
			// `owns = own` target auto-frees — SIGABRT). strdup an owned copy
			// instead, mirroring the C backend's `string_var_owns_heap` mv
			// gate and the declaration path's `is_heap_alias` test.
			const move_source_owns_heap =
				move_source !== undefined && !!status.heap_strings?.has(move_source);
			if (rhs_is_view_into_owned) {
				if (!status.heap_strings) status.heap_strings = new Set();
				status.heap_strings.add(name);
			} else if (
				(rhs_is_string_var && (move_source === undefined || !move_source_owns_heap)) ||
				borrow_needs_dup
			) {
				emit_strdup_string(status);
			}
			if (rhs_is_string_var || borrow_needs_dup) {
				if (move_source !== undefined && move_source_owns_heap) {
					status.heap_strings?.delete(move_source);
				}
				if (!status.heap_strings) status.heap_strings = new Set();
				status.heap_strings.add(name);
			} else if (rhs_is_field_read || rhs_is_unrecorded_var_read) {
				// A field-read borrow is never heap-owned (see above), and a
				// variable read of an UNRECORDED source is the same borrow —
				// the stale flag must not mark the target here.
				status.last_result_is_heap = false;
			} else if (status.last_result_is_heap && size === 16) {
				// (Only a string-sized target: a call returning an `int` leaves
				// the flag its string arguments set, and marking the `int` would
				// free it at scope exit.)
				if (!status.heap_strings) status.heap_strings = new Set();
				status.heap_strings.add(name);
			} else if (
				explicit_move_source !== undefined &&
				status.heap_strings?.has(explicit_move_source)
			) {
				// The source owned heap: ownership transfers to the target. A
				// CONDITIONAL move (this assignment sits in a branch some exit
				// path skips) must keep the not-taken path's free live: KEEP
				// the source's heap_strings mark, record it in the moved set,
				// and set its runtime flag (0 = owns, 1 = moved out) — every
				// cleanup (scope exit, return, break/continue) frees a moved
				// entry under the flag guard (emit_moved_local_cleanup / the
				// loop-depth walk) instead of skipping it statically. The
				// static heap_strings delete leaked one string per skipped
				// iteration when the branch wasn't taken. Mirrors the C
				// backend's c_mv_owns_flags transfer.
				if (!status.moved) status.moved = new Set<string>();
				status.moved.add(explicit_move_source);
				mark_local_moved_flag(status, explicit_move_source);
				// The target owns the transferred bytes now.
				status.heap_strings.add(name);
			}
			// A target that OWNED heap before this assignment must still own
			// heap after it: the assignment may be CONDITIONAL (a branch/loop),
			// so the old heap value survives on the path that skips it and the
			// uniform scope-exit free must stay valid there. The new value is a
			// non-heap one (a literal, a container/field borrow, an unrecorded
			// variable read, or a non-owning mv source) — every earlier branch
			// that would own it has already added `name`, so reaching here with
			// it still absent means the variable would lose its heap mark.
			// Take an owned copy so both paths are uniformly heap-owned. (The
			// pre-assignment `lhs_is_heap` is the value read before the old
			// value's free above deleted the mark.)
			if (lhs_is_heap && size === 16 && !status.heap_strings?.has(name)) {
				emit_strdup_string(status);
				if (!status.heap_strings) status.heap_strings = new Set();
				status.heap_strings.add(name);
			}
			emit_asm(status, `\n`);
			emit_var_store(status, "x0", name, size);
			if (size === 16 && status.heap_strings?.has(name)) {
				// Mirror the ownership this store established into the local's
				// runtime string owns-flag (the ref-call capture's displaced
				// free reads it). After the classification chain,
				// `heap_strings.has(name)` is exactly "the slot now owns its
				// pair" — and a heap-marked target STAYS heap-marked through
				// every store (the catch-all strdups), so the flag never
				// travels 1 → 0 here.
				mark_string_owns_flag(status, name);
			}
			if (ref_item_flag_offset !== undefined) {
				// Mirror the ownership this store established into the runtime
				// owns-flag the writeback reads. After the classification
				// chain above, `heap_strings.has(name)` is exactly "the item
				// now owns its pair" — the owned-store arms re-added the mark,
				// and the "a target that OWNED heap before this assignment
				// must still own heap after it" catch-all re-established it
				// for a non-heap store into a may-own target (that catch-all
				// strdups an owned copy, so the mirror below is true for it
				// too). A raw non-owned store (a rodata literal into a
				// never-owned item) clears the flag: the writeback keeps its
				// strdup copy.
				if (status.heap_strings?.has(name)) {
					emit_asm(status, `mov x0, #1\n`);
				} else {
					emit_asm(status, `mov x0, xzr\n`);
				}
				emit_asm(status, `str x0, [x29, #${ref_item_flag_offset}]\n`);
			}
		}
	} else if (node.left_value.node_type === "access") {
		const access = node.left_value as AccessNode;
		if (access.access.node_type === "access_field") {
			const field_name = (access.access as AccessFieldNode).name;
			let target_type = type_from_value_node(access.target);
			if (!target_type?.name && access.target.node_type === "value") {
				const name = (access.target as ValueNode).value;
				if (name === "self" && status.current_struct) {
					target_type = new Type(status.current_struct.name);
				} else if (status.variable_types?.has(name)) {
					target_type = status.variable_types.get(name)!;
				}
			}
			// A generic-with-args target (`Pair<string>`) lays out as its
			// MONO: the bare generic sizes a `T` field as one word.
			if (target_type) target_type = resolve_mono_type(target_type, status);

			// A field assignment inside a GENERIC body (e.g. `dst.keys = …`
			// in Map<TK,TV>.copy) reaches the monomorphized build with an
			// unsubstituted (or missing) access-node `.type`, so the struct
			// test below fails and the store degrades to a single word
			// (storing the sret buffer's ADDRESS instead of copying the
			// struct bytes). Fall back to the field's declared type resolved
			// through the target struct — the same structural lookup the
			// offset/`get_source_address` paths already use.
			let field_type = (access.access as AccessFieldNode).type;
			if (!field_type?.name && target_type?.name) {
				const tstruct = structs_named(status.structs, target_type.name).at(0);
				const tf = tstruct?.fields.find((f) => f.name === field_name);
				if (tf) field_type = tf.type;
			}
			const field_is_struct = is_struct_type(field_type, status);

			if (
				!node.operator &&
				!node.swap &&
				target_type?.name &&
				field_type?.name &&
				!field_type.is_ref &&
				!field_type.is_array &&
				status.traits.some((t) => t.name === field_type!.name)
			) {
				build_trait_field_store(node, access, target_type.name, field_type.name, status, nir_rhs);
				return;
			}

			if (access.target.node_type === "value") {
				const name = (access.target as ValueNode).value;
				const paramReg = status.function_param_regs?.get(name);
				if (paramReg && name !== "self" && !is_mutable_param(name, status)) {
					emit_asm(status, `// cannot assign to field of value param\n`);
					build_swap(node, status, nir_swap);
					return;
				}
			}

			if (field_type?.is_ref) {
				const offset = get_field_offset(target_type.name, field_name, status);

				const base_reg = deferred_field_base_reg(access, status);
				if (base_reg === undefined) {
					get_base_address(access, status, "x0");
					emit_asm(status, `str x0, [sp, #-16]!\n`);
				}

				get_source_address(node.right_value, status, nir_rhs);
				ensure_newline(status);
				if (base_reg !== undefined) {
					emit_asm(status, `str x0, [${base_reg}, #${offset}]\n`);
				} else {
					emit_asm(status, `mov x2, x0\n`);
					emit_asm(status, `ldr x0, [sp], #16\n`);

					emit_asm(status, `str x2, [x0, #${offset}]\n`);
				}
			} else if (
				field_type?.storage_kind === "heap_array" &&
				!node.operator &&
				!node.swap &&
				target_type?.name
			) {
				// An owned `Array<T>` field store (`self.xs = Array.with(…)`):
				// the owning struct's destroy frees the field's buffer, so the
				// displaced buffer is freed here. The RHS is built first — it may
				// read the field it replaces. A custom `#init`'s first write
				// overwrites garbage.
				const offset = get_field_offset(target_type.name, field_name, status);
				const target_var =
					access.target.node_type === "value" ? (access.target as ValueNode).value : "";
				const first_init_write = is_first_init_field_write(target_var, field_name, status);
				mark_init_field_write(target_var, field_name, status);
				const cleared = release_moved_heap_array(node.right_value, status);
				emit_rhs_value(node.right_value, nir_rhs, status);
				ensure_newline(status);
				emit_asm(status, `str x0, [sp, #-16]!\n`);
				get_base_address(access, status, "x0");
				emit_asm(status, `str x0, [sp, #-16]!\n`);
				if (!first_init_write) {
					emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
					emit_heap_array_buffer_free(status, field_type);
				}
				emit_asm(status, `ldr x9, [sp], #16\n`);
				emit_asm(status, `ldr x0, [sp], #16\n`);
				emit_asm(status, `str x0, [x9, #${offset}]\n`);
				if (cleared) emit_var_store(status, "xzr", cleared, 8);
			} else if (field_type?.is_view && !node.operator) {
				// A `view T` field store (`line.text = doc.slice(0, 5)`): the
				// field is a non-mv (ptr, len) pair — store both halves
				// verbatim. Nothing is duplicated and the displaced pair owns
				// nothing, so there is no strdup / free / ownership record.
				const offset = get_field_offset(target_type.name, field_name, status);
				const base_reg = deferred_field_base_reg(access, status);
				if (base_reg === undefined) {
					get_base_address(access, status, "x0");
					emit_asm(status, `str x0, [sp, #-16]!\n`);
				}

				emit_rhs_value(node.right_value, nir_rhs, status);
				ensure_newline(status);
				mark_moved_if_struct(node.right_value, status);
				if (field_type.name === "string" || is_view_value(node.right_value, status)) {
					// A fat string / view value builds as the full pair.
					emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
					emit_asm(status, `ldp x2, x3, [sp], #16\n`);
					if (base_reg !== undefined) {
						emit_asm(status, `str x2, [${base_reg}, #${offset}]\n`);
						emit_asm(status, `str x3, [${base_reg}, #${offset + 8}]\n`);
					} else {
						emit_asm(status, `ldr x0, [sp], #16\n`);
						emit_asm(status, `str x2, [x0, #${offset}]\n`);
						emit_asm(status, `str x3, [x0, #${offset + 8}]\n`);
					}
				} else {
					// A scalar RHS has no pair identity: store the value half,
					// zero the length half (an empty slice over that value).
					emit_asm(status, `str x0, [sp, #-16]!\n`);
					emit_asm(status, `ldr x2, [sp], #16\n`);
					if (base_reg !== undefined) {
						emit_asm(status, `str x2, [${base_reg}, #${offset}]\n`);
						emit_asm(status, `str xzr, [${base_reg}, #${offset + 8}]\n`);
					} else {
						emit_asm(status, `ldr x0, [sp], #16\n`);
						emit_asm(status, `str x2, [x0, #${offset}]\n`);
						emit_asm(status, `str xzr, [x0, #${offset + 8}]\n`);
					}
				}
			} else if (
				field_is_struct_string(target_type, field_type, status) &&
				!node.operator &&
				// A compiler-temp destination override (sret/expression
				// boundary — emit_field_overrides stamps `raw_field_store`)
				// must stay a RAW pair store: the strdup+record lowering would
				// orphan the heap-field record at the struct-return boundary.
				!(node as unknown as { raw_field_store?: boolean }).raw_field_store &&
				// Only for CLASS/OWNING targets (always-heap fields — the
				// caller's scope-exit destroy frees them unconditionally, so
				// a raw rodata store would be freed) or a named local/param
				// target whose ownership can be tracked in heap_string_fields.
				// The OWNING arm also covers nested hops (`a.x.s = …`): the
				// field lives inside a mv struct.
				// A `self.field = …` write inside a non-mv VALUE-struct
				// method (custom #init, trait default) writes through to the
				// caller's storage — strdup'ing here would leave an untracked
				// heap copy (the caller can't know), so it falls through to
				// the plain raw store. Mirrors the C backend (which gates the
				// whole branch on `target_var !== "self"`).
				(() => {
					const st = field_is_struct_string(target_type, field_type, status)!;
					const tv = access.target.node_type === "value" ? (access.target as ValueNode).value : "";
					return st.target_is_class || st.target_is_owning || (tv !== "" && tv !== "self");
				})()
			) {
				// A struct instance's plain `string` field assignment. For
				// CLASSES the field is always heap (`_init` strdup's the
				// default, `<Class>_destroy` frees the final value). For
				// VALUE structs the field is heap-owned from the first store
				// on: every non-heap RHS (rodata literal, borrowed param,
				// heap-owned variable) is strdup'd into an owned copy —
				// mirroring the C backend, which dup's every non-fresh field
				// RHS — and recorded in `heap_string_fields` for the
				// scope-exit release. A raw store of a borrow/literal would
				// make the field's ownership PATH-DEPENDENT (heap on a
				// branch that stored a fresh value, borrow on a sibling), so
				// the join-point record would free the sibling's borrow
				// (the "pointer being freed was not allocated" class). Only
				// a fresh-heap RHS (last_result_is_heap) transfers the owned
				// value into the field without a copy. Overwriting a recorded
				// heap value frees it; a null RHS zeroes the pair and drops
				// the record (free(NULL) is a no-op at the scope exit).
				const string_target = field_is_struct_string(target_type, field_type, status)!;
				const target_var =
					access.target.node_type === "value" ? (access.target as ValueNode).value : "";
				const tracked_key = `${target_var}.${field_name}`;
				const is_class_target = string_target.target_is_class;
				// B1 cutover: an OWNING struct's string fields are uniformly
				// heap (the ctor strdup'd the seed, every store strdups), so
				// any displaced value is heap and is freed unconditionally —
				// unless the caller already reclaimed the displaced seed (the
				// construction-temp override path's explicit pre-reclaim).
				const is_owning_target = string_target.target_is_owning;
				const displace_reclaimed =
					(node as unknown as { displace_reclaimed?: boolean }).displace_reclaimed === true;
				const first_init_write = is_first_init_field_write(target_var, field_name, status);
				mark_init_field_write(target_var, field_name, status);
				// A trait-typed target on a MIXED conformer set: the runtime
				// conformer is unknown, and a non-mv one seeds the field with
				// rodata — the displaced value must NOT be freed (invalid
				// free). Bounded leak instead. (A per-conformer target has a
				// statically-known seed: the owning flags below are exact.)
				const displaced_may_be_rodata = string_target.all_owning === false;
				const old_was_heap =
					((is_class_target || is_owning_target) &&
						!first_init_write &&
						!displace_reclaimed &&
						!node.displaced_is_alias &&
						!displaced_may_be_rodata) ||
					!!status.heap_string_fields?.has(tracked_key);
				const offset = get_field_offset(target_type.name, field_name, status);

				const base_reg = deferred_field_base_reg(access, status);
				if (base_reg === undefined) {
					get_base_address(access, status, "x0");
					emit_asm(status, `str x0, [sp, #-16]!\n`);
				}

				status.last_result_is_heap = false;
				// A literal `null` RHS zeroes BOTH pair halves — its bare
				// build leaves x0 = 0 with x1 (the len half) holding garbage,
				// and the class-target strdup below would strlen(NULL).
				const rhs_is_null_literal =
					node.right_value.node_type === "value" &&
					(node.right_value as ValueNode).value === "null";
				// D3 transfer: a `field = mv p` store where `p` is a named
				// string that owns its bytes takes the buffer RAW (no dup) —
				// the field becomes the sole owner and the donor's scope-exit
				// free is suppressed (via transfer_string_donor below: the
				// moved set plus the runtime owns-flag, so a CONDITIONAL
				// store keeps the not-taken path's cleanup live). A donor the
				// heap records cannot vouch for keeps the dup below.
				const rhs_donor_name =
					!rhs_is_null_literal &&
					node.right_value.node_type === "value" &&
					(node.right_value as ValueNode).is_moved === true &&
					typeof (node.right_value as ValueNode).value === "string"
						? (node.right_value as ValueNode).value
						: undefined;
				const moved_string_donor_owns =
					rhs_donor_name !== undefined &&
					field_type?.name === "string" &&
					!!status.heap_strings?.has(rhs_donor_name);
				if (rhs_is_null_literal) {
					emit_asm(status, `mov x0, #0\n`);
					emit_asm(status, `mov x1, #0\n`);
				} else if (is_branch_expression(node.right_value)) {
					// A branching RHS (`h.label = match/try …`): the match
					// epilogue's scrutinee cleanup clobbers x0/x1 before the
					// field store reads them. Join the branches into a frame
					// temp (every branch forced to produce an owned copy —
					// the field must own heap once stored and recorded), then
					// load the pair from the temp; the flow below treats it
					// exactly like a fresh heap RHS (no dup, displaced free,
					// store, record).
					const join_temp = `_field_join_${assign_join_counter++}`;
					const join_slot = allocate_stack_space(status, 16);
					status.stack_offsets!.set(join_temp, join_slot);
					const old_return_assign = status.return_assign;
					const old_return_assign_size = status.return_assign_size;
					const old_join_owned = status.join_needs_owned_string;
					status.return_assign = join_temp;
					status.return_assign_size = 16;
					status.join_needs_owned_string = true;
					build_node(node.right_value, status);
					status.join_needs_owned_string = old_join_owned;
					status.return_assign = old_return_assign;
					status.return_assign_size = old_return_assign_size;
					emit_var_load(status, "x0", join_temp, 16);
					ensure_newline(status);
					status.last_result_is_heap = true;
				} else {
					emit_rhs_value(node.right_value, nir_rhs, status);
					ensure_newline(status);
				}
				let rhs_is_heap = status.last_result_is_heap;
				// Every non-heap RHS is dup'd into an owned copy — for CLASS
				// targets (always-heap fields) and for tracked VALUE-struct
				// fields alike, so a field is never a borrow once stored and
				// the scope-exit record is valid on every path.
				if (rhs_is_null_literal) {
					// A null pair stores raw — no dup, nothing owned (and the
					// destroy-side free(NULL) is a no-op).
				} else if (moved_string_donor_owns) {
					// The transferred buffer IS the field's value — no dup.
					rhs_is_heap = true;
				} else if (!rhs_is_heap) {
					// A nullable RHS (a `string?` field, or a nullable-typed
					// variable/call) may carry a NULL pointer — libc strdup
					// dereferences it. Guard the dup: a null pair stores raw
					// (the scope-exit free(NULL) is a no-op).
					const rhs_type_nullable = !!(node.right_value as ValueNode).type?.is_nullable;
					if (field_type?.is_nullable || rhs_type_nullable) {
						const skip_dup = `.Lskip_field_dup_${(status.label_counter =
							(status.label_counter ?? 0) + 1)}`;
						emit_asm(status, `cbz x0, ${skip_dup}\n`);
						emit_strdup(status);
						emit_asm(status, `${skip_dup}:\n`);
					} else {
						emit_strdup(status);
					}
					rhs_is_heap = true;
				}
				mark_moved_if_struct(node.right_value, status);
				// Spill the new value (x2/x3 are caller-saved — the free call
				// may clobber them), free the old field value, then store.
				// A fat string field is a 16-byte slot — spill and store BOTH
				// halves as one 16-byte push/pop frame. With a deferred base
				// register the old value loads from and the halves store
				// through the register — no base push/pop, no [sp,#16] reload.
				if (field_type?.name === "string") {
					emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
					if (old_was_heap) {
						if (base_reg !== undefined) {
							emit_asm(status, `ldr x0, [${base_reg}, #${offset}]\n`);
						} else {
							emit_asm(status, `ldr x0, [sp, #16]\n`);
							emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
						}
						emit_free(status);
					}
					emit_asm(status, `ldp x2, x3, [sp], #16\n`);
					if (base_reg !== undefined) {
						emit_asm(status, `str x2, [${base_reg}, #${offset}]\n`);
						emit_asm(status, `str x3, [${base_reg}, #${offset + 8}]\n`);
					} else {
						emit_asm(status, `ldr x0, [sp], #16\n`);
						emit_asm(status, `str x2, [x0, #${offset}]\n`);
						emit_asm(status, `str x3, [x0, #${offset + 8}]\n`);
					}
				} else {
					emit_asm(status, `str x0, [sp, #-16]!\n`);
					if (old_was_heap) {
						if (base_reg !== undefined) {
							emit_asm(status, `ldr x0, [${base_reg}, #${offset}]\n`);
						} else {
							emit_asm(status, `ldr x0, [sp, #16]\n`);
							emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
						}
						emit_free(status);
					}
					emit_asm(status, `ldr x2, [sp], #16\n`);
					if (base_reg !== undefined) {
						emit_asm(status, `str x2, [${base_reg}, #${offset}]\n`);
					} else {
						emit_asm(status, `ldr x0, [sp], #16\n`);
						emit_asm(status, `str x2, [x0, #${offset}]\n`);
					}
				}
				// `self.field = …` inside a non-mv value-struct method
				// writes through to the caller's storage (the caller tracks
				// ownership); recording it here would double-free at this
				// scope's exit. B1 cutover: OWNING/class targets never record
				// — their string fields are uniformly heap and the
				// scope-exit destroy frees them unconditionally.
				if (!is_class_target && !is_owning_target && target_var && target_var !== "self") {
					if (rhs_is_heap) {
						record_heap_string_field(status, target_var, field_name);
					} else {
						status.heap_string_fields?.delete(tracked_key);
					}
				}
				// The transfer's donor bookkeeping runs after the store: the
				// moved-mark / owns-flag set must not precede the RHS build or
				// the displaced free (neither reads the donor, but the flag
				// set parks x9 and the free clobbers x0 — both are done).
				if (moved_string_donor_owns && rhs_donor_name !== undefined) {
					transfer_string_donor(status, rhs_donor_name);
				}
			} else if (field_is_struct && !node.operator) {
				const field_struct = structs_named(status.structs, field_type!.name).at(0);
				if (field_struct?.is_class) {
					// STRUCT_PLAN_3 B5: mono-resolve the destroy name (`Box<Node>`
					// → `Box_Node_destroy`) — the bare generic's `<Box>_destroy`
					// does not exist.
					const field_destroy_name = resolve_struct_name(
						field_type!.name,
						field_type!.type_args,
						status,
					);
					const offset = get_field_offset(target_type.name, field_name, status);
					// A branching RHS joins into a frame temp FIRST (the arms
					// may still read the displaced field) — the match statement
					// cannot ride in expression position, and the epilogue's
					// scrutinee cleanup would clobber the x0 the store reads.
					let field_branch_temp: string | undefined;
					if (!node.operator && is_branch_expression(node.right_value)) {
						const join = branching_join(field_type, status);
						if (join && join.kind === "word") {
							field_branch_temp = `_field_join_${assign_join_counter++}`;
							const join_slot = allocate_stack_space(status, 8, 8);
							status.stack_offsets!.set(field_branch_temp, join_slot);
							const old_return_assign = status.return_assign;
							const old_return_assign_size = status.return_assign_size;
							status.return_assign = field_branch_temp;
							status.return_assign_size = 8;
							build_node(node.right_value, status);
							status.return_assign = old_return_assign;
							status.return_assign_size = old_return_assign_size;
						}
					} else if (!node.operator && !node.swap && call_may_read_old_value(node.right_value)) {
						field_branch_temp = `_field_join_${assign_join_counter++}`;
						const slot = allocate_stack_space(status, 8, 8);
						status.stack_offsets!.set(field_branch_temp, slot);
						emit_rhs_value(node.right_value, nir_rhs, status);
						ensure_newline(status);
						emit_asm(status, `str x0, [x29, #${slot}]\n`);
					}
					mark_moved_if_struct(node.right_value, status);

					const field_target_var =
						access.target.node_type === "value" ? (access.target as ValueNode).value : "";
					const first_init_write = is_first_init_field_write(field_target_var, field_name, status);
					mark_init_field_write(field_target_var, field_name, status);

					const base_reg = deferred_field_base_reg(access, status);
					if (base_reg !== undefined) {
						emit_asm(status, `ldr x0, [${base_reg}, #${offset}]\n`);
					} else {
						get_base_address(access, status, "x0");
						emit_asm(status, `str x0, [sp, #-16]!\n`);
						emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
					}
					// Run #destroy + free on the old field value, not just a raw
					// free — otherwise resources the instance owns (nested heap,
					// handles) silently leak. For nullable fields, guard with cbz
					// so a null (0) slot skips BOTH the #destroy call and the
					// free — the audited free wrapper traps on an unknown/null
					// pointer, and #destroy on null would dereference it.
					// A custom `#init`'s FIRST write to a `self.<field>` skips the
					// reclaim entirely — the pre-write bytes are garbage.
					// STRUCT_PLAN_3 B5: a class-typed field ALWAYS has a destroy
					// (user `#destroy` or the auto-generated one) — skipping the
					// call for auto-generated cases leaked the displaced
					// instance's owned fields (e.g. its strings).
					// A write right after `var x = T()` displaces the default
					// `null` (stamp_known_null_field_writes): nothing to reclaim.
					const displaced_is_null =
						field_type?.is_nullable === true &&
						(node as unknown as KnownNullStamp).displaced_is_null === true;
					if (!first_init_write && !displaced_is_null) {
						if (field_type?.is_nullable) {
							const label_id = (status.label_counter = (status.label_counter ?? 0) + 1);
							const skip = `.Lskip_fd_${label_id}`;
							emit_asm(status, `cbz x0, ${skip}\n`);
							emit_asm(status, `str x0, [sp, #-16]!\n`);
							emit_asm(status, `bl ${field_destroy_name}_destroy\n`);
							emit_asm(status, `ldr x0, [sp], #16\n`);
							emit_free(status);
							emit_asm(status, `${skip}:\n`);
						} else {
							emit_asm(status, `str x0, [sp, #-16]!\n`);
							emit_asm(status, `bl ${field_destroy_name}_destroy\n`);
							emit_asm(status, `ldr x0, [sp], #16\n`);
							emit_free(status);
						}
					}

					if (field_branch_temp) {
						emit_var_load(status, "x0", field_branch_temp, 8);
					} else {
						emit_rhs_value(node.right_value, nir_rhs, status);
					}
					ensure_newline(status);
					emit_asm(status, `mov x2, x0\n`);

					const field_size = aarch64_size(field_type?.name ?? "int");
					if (base_reg !== undefined) {
						if (field_size === 1) {
							emit_asm(status, `strb w2, [${base_reg}, #${offset}]\n`);
						} else if (field_size === 2) {
							emit_asm(status, `strh w2, [${base_reg}, #${offset}]\n`);
						} else if (field_size === 4) {
							emit_asm(status, `str w2, [${base_reg}, #${offset}]\n`);
						} else {
							emit_asm(status, `str x2, [${base_reg}, #${offset}]\n`);
						}
					} else {
						emit_asm(status, `ldr x0, [sp], #16\n`);
						if (field_size === 1) {
							emit_asm(status, `strb w2, [x0, #${offset}]\n`);
						} else if (field_size === 2) {
							emit_asm(status, `strh w2, [x0, #${offset}]\n`);
						} else if (field_size === 4) {
							emit_asm(status, `str w2, [x0, #${offset}]\n`);
						} else {
							emit_asm(status, `str x2, [x0, #${offset}]\n`);
						}
					}
				} else {
					const offset = get_field_offset(target_type.name, field_name, status);
					const struct_size = get_struct_size(field_type!.name, status);
					mark_moved_if_struct(node.right_value, status);

					// A call gives the field a fresh value to own, but it may READ
					// the displaced one, through its receiver (`h.r = h.r.copy()`)
					// or an argument (`h.r = f(h.r.name)`). So the result is
					// materialized FIRST and the displaced reclaim runs after it.
					if (!node.operator && !node.swap && call_may_read_old_value(node.right_value)) {
						const field_resolved = resolve_struct_type(field_type!, status);
						if (field_resolved && !field_resolved.is_class) {
							const method_target_var =
								access.target.node_type === "value" ? (access.target as ValueNode).value : "";
							const method_first_init = is_first_init_field_write(
								method_target_var,
								field_name,
								status,
							);
							mark_init_field_write(method_target_var, field_name, status);
							// 1. Materialize the copy, then park its address —
							// the base computation and the destroy call both
							// clobber x0.
							get_source_address(node.right_value, status, nir_rhs);
							ensure_newline(status);
							emit_asm(status, `str x0, [sp, #-16]!\n`);
							// 2. Base address of the store target.
							get_base_address(access, status, "x9");
							ensure_newline(status);
							// 3. Reclaim the displaced field value (x9 parked —
							// the destroy call clobbers every caller-saved
							// register). A custom `#init`'s FIRST write to a
							// `self.<field>` overwrites garbage — skip. A
							// synthesized-copy store displaces a BORROW seed
							// (`displaced_is_alias`) — drop the alias, reclaim
							// nothing.
							if (
								!method_first_init &&
								!(node as unknown as { displaced_is_alias?: boolean }).displaced_is_alias &&
								struct_needs_auto_destroy(field_resolved, status)
							) {
								emit_asm(status, `str x9, [sp, #-16]!\n`);
								if (offset !== 0) {
									emit_asm(status, `add x0, x9, #${offset}\n`);
								} else {
									emit_asm(status, `mov x0, x9\n`);
								}
								emit_asm(status, `bl ${field_resolved.name}_destroy\n`);
								emit_asm(status, `ldr x9, [sp], #16\n`);
							}
							// 4. Copy the fresh value into the field.
							emit_asm(status, `ldr x1, [sp], #16\n`);
							emit_asm(status, `mov x0, x9\n`);
							emit_struct_copy("x1", "x0", offset, struct_size, status);
							return;
						}
					}

					const base_reg = deferred_field_base_reg(access, status);
					if (base_reg === undefined) {
						get_base_address(access, status, "x0");
						emit_asm(status, `str x0, [sp, #-16]!\n`);
					}

					// A branching RHS (`h.pt = match … -> Point(3,4)`) joins
					// into a frame temp FIRST (the match's scrutinee may still
					// read the displaced field), and the displaced reclaim
					// below then treats it like a fresh value: the struct copy
					// at the bottom overwrites the field bytes, orphaning the
					// displaced resources.
					const struct_branch_join =
						!node.operator && is_branch_expression(node.right_value)
							? branching_join(field_type, status)
							: undefined;
					let struct_branch_slot: number | undefined;
					if (struct_branch_join && struct_branch_join.kind === "struct") {
						const join_size = get_struct_size(struct_branch_join.mono_name, status);
						const join_temp = `_field_join_${assign_join_counter++}`;
						struct_branch_slot = allocate_stack_space(status, join_size);
						status.stack_offsets!.set(join_temp, struct_branch_slot);
						const old_return_assign = status.return_assign;
						const old_return_assign_size = status.return_assign_size;
						const old_return_assign_struct_size = status.return_assign_struct_size;
						status.return_assign = join_temp;
						status.return_assign_size = join_size;
						status.return_assign_struct_size = join_size;
						build_node(node.right_value, status);
						status.return_assign = old_return_assign;
						status.return_assign_size = old_return_assign_size;
						status.return_assign_struct_size = old_return_assign_struct_size;
					}

					// A `field = mv local` store into a VALUE-struct field
					// (List/Buffer/mv struct): the plain struct copy below
					// overwrites the field's bytes, so the displaced value's
					// owned resources (a container's slab, nested mv fields,
					// slot strings) must be reclaimed first — the store orphans
					// them (2 leaked allocations for a displaced 1-element
					// List<string>). Mirrors the C backend's field mv-assign
					// reclaim. A custom `#init`'s FIRST write to a `self.<field>`
					// overwrites garbage — nothing valid to destroy. The
					// mono-resolved shape is required: a generic body's access
					// node can still carry the template type (`List<TK>`), which
					// is not in the struct table, so a raw-name find would
					// silently skip the reclaim for every container field.
					// A FRESH-CALL RHS (`field = mv List<Attr>()`, or an
					// un-annotated constructor/function return — the checker
					// treats fresh allocations as moves) gets the same reclaim:
					// the store overwrites the field's bytes, so the displaced
					// value's resources must be destroyed first (no source
					// splice — nothing is transferred out of a variable).
					const field_rhs_is_moved_value =
						node.right_value.node_type === "value" && (node.right_value as ValueNode).is_moved;
					const field_rhs_is_fresh_call = !node.swap && node.right_value.node_type === "func_call";
					if (
						!node.operator &&
						(field_rhs_is_moved_value ||
							field_rhs_is_fresh_call ||
							(struct_branch_join && struct_branch_join.kind === "struct"))
					) {
						const field_resolved = resolve_struct_type(field_type!, status);
						const field_target_var =
							access.target.node_type === "value" ? (access.target as ValueNode).value : "";
						const first_init_write = is_first_init_field_write(
							field_target_var,
							field_name,
							status,
						);
						mark_init_field_write(field_target_var, field_name, status);
						if (
							field_resolved &&
							!field_resolved.is_class &&
							!first_init_write &&
							// A synthesized-copy store displaces a BORROW seed
							// (`displaced_is_alias`) — drop the alias, reclaim
							// nothing.
							!(node as unknown as { displaced_is_alias?: boolean }).displaced_is_alias &&
							struct_needs_auto_destroy(field_resolved, status)
						) {
							// The `<T>_destroy` function exists whenever
							// struct_needs_auto_destroy holds (build_struct_node
							// auto-generates it; `has_destroy` implies it). Call it
							// with x0 = the field's address — it reclaims the
							// container slab / nested mv fields / slot strings.
							if (base_reg !== undefined) {
								if (offset !== 0) {
									emit_asm(status, `add x0, ${base_reg}, #${offset}\n`);
								} else {
									emit_asm(status, `mov x0, ${base_reg}\n`);
								}
							} else {
								emit_asm(status, `ldr x0, [sp]\n`);
								if (offset !== 0) {
									emit_asm(status, `add x0, x0, #${offset}\n`);
								}
							}
							emit_asm(status, `bl ${field_resolved.name}_destroy\n`);
						}
					}

					if (struct_branch_slot !== undefined) {
						emit_asm(status, `add x0, x29, #${struct_branch_slot}\n`);
						ensure_newline(status);
					} else {
						get_source_address(node.right_value, status, nir_rhs);
						ensure_newline(status);
					}
					emit_asm(status, `mov x1, x0\n`);
					if (base_reg !== undefined) {
						emit_asm(status, `mov x0, ${base_reg}\n`);
					} else {
						emit_asm(status, `ldr x0, [sp], #16\n`);
					}

					emit_struct_copy("x1", "x0", offset, struct_size, status);
				}
			} else if (rhs_is_enum_with_data && !node.operator) {
				// Enum with associated data is multi-word (tag + payload) and
				// lives on the stack like a struct; assignment to a field must
				// struct-copy the whole value (the RHS builds to a temp address
				// in x0), not just store that address. Mirrors the variable
				// assignment path above and the struct-field branch beside it.
				// Ownership: free the DISPLACED payloads (tag-guarded) before
				// the copy, then take mv copies of the incoming string
				// payloads — the RHS temp frees its own at scope exit, so the
				// field's copies must be independent.
				const offset = get_field_offset(target_type.name, field_name, status);
				const enum_size = get_enum_size(rhs_type.name, status);
				mark_moved_if_struct(node.right_value, status);

				const base_reg = deferred_field_base_reg(access, status);
				if (base_reg === undefined) {
					get_base_address(access, status, "x0");
					emit_asm(status, `str x0, [sp, #-16]!\n`);
				}

				emit_rhs_value(node.right_value, nir_rhs, status);
				ensure_newline(status);
				emit_asm(status, `mov x1, x0\n`);
				if (base_reg !== undefined) {
					emit_asm(status, `mov x0, ${base_reg}\n`);
				} else {
					emit_asm(status, `ldr x0, [sp], #16\n`);
				}
				// x0 = the field's base, x1 = the RHS temp's base. Free the
				// displaced payloads, copy the blob in, then take mv
				// copies of the incoming string payloads and free the RHS
				// temp's own copies (it is an expression temp with no
				// scope-exit reclaim of its own). Both registers must be
				// parked across the helper bodies — they emit `bl free`/
				// `bl strdup`, which clobber the caller-saved x1.
				// A custom `#init`'s FIRST write to a `self.<field>` skips the
				// displaced-payload free — the pre-write bytes are garbage.
				const enum_target_var =
					access.target.node_type === "value" ? (access.target as ValueNode).value : "";
				const enum_first_init_write = is_first_init_field_write(
					enum_target_var,
					field_name,
					status,
				);
				mark_init_field_write(enum_target_var, field_name, status);
				emit_asm(status, `str x1, [sp, #-16]!\n`);
				emit_asm(status, `str x0, [sp, #-16]!\n`);
				if (!enum_first_init_write) {
					emit_enum_payload_frees_at(status, rhs_type.name, "x0", offset);
				}
				emit_asm(status, `ldr x0, [sp], #16\n`);
				emit_asm(status, `ldr x1, [sp], #16\n`);
				emit_struct_copy("x1", "x0", offset, enum_size, status);
				emit_asm(status, `str x1, [sp, #-16]!\n`);
				emit_enum_payload_strdups_at(status, rhs_type.name, "x0", offset);
				emit_asm(status, `ldr x1, [sp], #16\n`);
				emit_enum_payload_frees_at(status, rhs_type.name, "x1");
			} else {
				const offset = get_field_offset(target_type.name, field_name, status);
				const field_size = aarch64_size(field_type?.name ?? "int");

				if (node.operator) {
					// Compound assignment to a scalar struct field (e.g.
					// `self.count += 1`): load the current value, build the RHS,
					// apply the operator, and store the result back. For a
					// complex RHS the base address and current value are
					// spilled to survive the build; a simple RHS (literal /
					// plain var) touches neither x1 nor x2, so the base parks
					// in x2 with no spills. With a callee-saved base register
					// the base is never pushed — the store re-reads it after
					// the RHS (deferred_field_base_reg).
					const base_reg = deferred_field_base_reg(access, status);
					get_base_address(access, status, "x0");
					if (field_size === 1) {
						emit_asm(status, `ldrb w1, [x0, #${offset}]\n`);
					} else if (field_size === 2) {
						emit_asm(status, `ldrh w1, [x0, #${offset}]\n`);
					} else if (field_size === 4) {
						emit_asm(status, `ldr w1, [x0, #${offset}]\n`);
					} else {
						emit_asm(status, `ldr x1, [x0, #${offset}]\n`);
					}
					if (rhs_preserves_x1(node, status)) {
						emit_asm(status, `mov x2, x0\n`);
						emit_rhs_value(node.right_value, nir_rhs, status);
						ensure_newline(status);
						emit_compound_op(node.operator, status, is_float_type(field_type?.name ?? ""));
						if (field_size === 1) {
							emit_asm(status, `strb w0, [x2, #${offset}]\n`);
						} else if (field_size === 2) {
							emit_asm(status, `strh w0, [x2, #${offset}]\n`);
						} else if (field_size === 4) {
							emit_asm(status, `str w0, [x2, #${offset}]\n`);
						} else {
							emit_asm(status, `str x0, [x2, #${offset}]\n`);
						}
						build_swap(node, status, nir_swap);
						return;
					}
					if (base_reg === undefined) {
						emit_asm(status, `str x0, [sp, #-16]!\n`);
					}
					emit_asm(status, `str x1, [sp, #-16]!\n`);
					emit_rhs_value(node.right_value, nir_rhs, status);
					ensure_newline(status);
					emit_asm(status, `ldr x1, [sp], #16\n`);
					emit_compound_op(node.operator, status, is_float_type(field_type?.name ?? ""));
					if (base_reg !== undefined) {
						if (field_size === 1) {
							emit_asm(status, `strb w0, [${base_reg}, #${offset}]\n`);
						} else if (field_size === 2) {
							emit_asm(status, `strh w0, [${base_reg}, #${offset}]\n`);
						} else if (field_size === 4) {
							emit_asm(status, `str w0, [${base_reg}, #${offset}]\n`);
						} else {
							emit_asm(status, `str x0, [${base_reg}, #${offset}]\n`);
						}
					} else {
						emit_asm(status, `ldr x1, [sp], #16\n`);
						if (field_size === 1) {
							emit_asm(status, `strb w0, [x1, #${offset}]\n`);
						} else if (field_size === 2) {
							emit_asm(status, `strh w0, [x1, #${offset}]\n`);
						} else if (field_size === 4) {
							emit_asm(status, `str w0, [x1, #${offset}]\n`);
						} else {
							emit_asm(status, `str x0, [x1, #${offset}]\n`);
						}
					}
				} else {
					// Scalar float field RMW fast path (ASM_PLAN_4): rhs →
					// d0, old → d1, one fadd/fsub, direct d-store — skips
					// the both-complex spill and the x0 → x2 round trip.
					if (
						field_size === 8 &&
						try_float_field_rmw(access, field_name, field_type, offset, node.right_value, status)
					) {
						ensure_newline(status);
						build_swap(node, status, nir_swap);
						return;
					}

					const base_reg = deferred_field_base_reg(access, status);
					if (base_reg === undefined) {
						get_base_address(access, status, "x0");
						emit_asm(status, `str x0, [sp, #-16]!\n`);
					}

					// A custom `#init`'s write to a DEFAULTED `self.<field>`
					// displaces the seeded default; a heap-mv default must
					// be reclaimed ahead of the raw pair store (value-struct
					// self writes skip the ownership-normalized lowering, so
					// nothing else frees it). The first write only — later
					// writes displace values whose ownership the init cannot
					// know. The base (pushed or pinned) is stable here.
					if (
						!node.operator &&
						access.target.node_type === "value" &&
						(access.target as ValueNode).value === "self" &&
						status.current_function?.name === "#init" &&
						claim_init_default_seed_reclaim(status, field_name, (expr) =>
							is_owned_heap_temp(expr, status),
						)
					) {
						if (base_reg !== undefined) {
							emit_asm(status, `ldr x0, [${base_reg}, #${offset}]\n`);
						} else {
							emit_asm(status, `ldr x0, [sp]\n`);
							emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
						}
						emit_free(status);
					}

					// A branching RHS (`h.count = match/try …`) joins into a
					// frame temp: the match epilogue's scrutinee cleanup would
					// clobber the x0 the width store below reads. The temp's
					// word reloads into x0 and the store proceeds unchanged.
					const scalar_branch_join =
						!node.operator && is_branch_expression(node.right_value)
							? branching_join(field_type, status)
							: undefined;
					if (scalar_branch_join && scalar_branch_join.kind === "word") {
						const join_temp = `_field_join_${assign_join_counter++}`;
						const join_slot = allocate_stack_space(status, 8);
						status.stack_offsets!.set(join_temp, join_slot);
						const old_return_assign = status.return_assign;
						const old_return_assign_size = status.return_assign_size;
						status.return_assign = join_temp;
						status.return_assign_size = 8;
						build_node(node.right_value, status);
						status.return_assign = old_return_assign;
						status.return_assign_size = old_return_assign_size;
						emit_var_load(status, "x0", join_temp, 8);
					} else {
						emit_rhs_value(node.right_value, nir_rhs, status);
					}
					ensure_newline(status);
					mark_moved_if_struct(node.right_value, status);
					// A plain `string` field is a fat (ptr, len) pair: the RHS
					// rides x0/x1 and BOTH halves must land in the field, or
					// the len half holds stale bytes that pair-reading loads
					// (.at, copies) consume as a garbage length.
					const field_is_fat_string =
						field_type?.name === "string" &&
						!field_type.is_ref &&
						!field_type.is_array &&
						!field_type.is_view &&
						!field_type.is_nullable;
					emit_asm(status, `mov x2, x0\n`);
					if (field_is_fat_string) {
						emit_asm(status, `mov x3, x1\n`);
					}
					if (base_reg !== undefined) {
						if (field_size === 1) {
							emit_asm(status, `strb w2, [${base_reg}, #${offset}]\n`);
						} else if (field_size === 2) {
							emit_asm(status, `strh w2, [${base_reg}, #${offset}]\n`);
						} else if (field_size === 4) {
							emit_asm(status, `str w2, [${base_reg}, #${offset}]\n`);
						} else {
							emit_asm(status, `str x2, [${base_reg}, #${offset}]\n`);
						}
						if (field_is_fat_string) {
							emit_asm(status, `str x3, [${base_reg}, #${offset + 8}]\n`);
						}
					} else {
						emit_asm(status, `ldr x0, [sp], #16\n`);

						if (field_size === 1) {
							emit_asm(status, `strb w2, [x0, #${offset}]\n`);
						} else if (field_size === 2) {
							emit_asm(status, `strh w2, [x0, #${offset}]\n`);
						} else if (field_size === 4) {
							emit_asm(status, `str w2, [x0, #${offset}]\n`);
						} else {
							emit_asm(status, `str x2, [x0, #${offset}]\n`);
						}
						if (field_is_fat_string) {
							emit_asm(status, `str x3, [x0, #${offset + 8}]\n`);
						}
					}
				}
			}
		} else {
			emit_rhs_value(node.right_value, nir_rhs, status);
			emit_asm(status, `\n// complex assignment\n`);
		}
	} else {
		emit_rhs_value(node.right_value, nir_rhs, status);
		emit_asm(status, `\n// complex assignment\n`);
	}

	build_swap(node, status, nir_swap);
}

/**
 * Whether the assignment target is a member of a pointer-indexed element
 * (`p[i].field = v`): an access whose receiver is an index node.
 */
/**
 * Store into a trait-typed field (`h.pet = Cat(9)`, B5). The field holds a
 * boxed handle: the new handle is built first (the RHS may read the field),
 * a value-struct conformer is boxed, then the displaced instance is
 * reclaimed through `<Trait>_destroy` (its concrete type is only known at
 * run time) and the new handle stored. Mirrors the C backend's trait-field
 * store.
 */
function build_trait_field_store(
	node: AssignmentNode,
	access: AccessNode,
	target_name: string,
	trait_name: string,
	status: BuildStatus,
	nir_rhs?: NirExpr | null,
) {
	const field_name = (access.access as AccessFieldNode).name;
	const offset = get_field_offset(target_name, field_name, status);
	const rhs = node.right_value;
	const slot = allocate_stack_space(status, 8, 8);
	const is_null = rhs.node_type === "value" && (rhs as ValueNode).value === "null";
	const conformer = is_null ? undefined : boxable_value_struct_arg(status, rhs);
	if (is_null) {
		emit_asm(status, `str xzr, [x29, #${slot}]\n`);
	} else if (conformer) {
		emit_box_value_struct_arg(status, rhs, conformer, slot);
	} else {
		emit_rhs_value(rhs, nir_rhs, status);
		ensure_newline(status);
		emit_asm(status, `str x0, [x29, #${slot}]\n`);
	}
	// A moved-in donor (a trait-handle local, or a concrete local boxed
	// above) no longer owns what the field now holds.
	mark_moved_if_struct(rhs, status);
	const target_var = access.target.node_type === "value" ? (access.target as ValueNode).value : "";
	const first_init_write = is_first_init_field_write(target_var, field_name, status);
	mark_init_field_write(target_var, field_name, status);
	if (!first_init_write) {
		get_base_address(access, status, "x0");
		emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
		emit_trait_handle_free(status, trait_name);
	}
	get_base_address(access, status, "x0");
	emit_asm(status, `ldr x2, [x29, #${slot}]\n`);
	emit_asm(status, `str x2, [x0, #${offset}]\n`);
}

function is_index_member_store(node: AssignmentNode): boolean {
	return (
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).target.node_type === "index" &&
		(node.left_value as AccessNode).access.node_type === "access_field"
	);
}

/**
 * Element type of an index (or index-member) assignment target, stamped by
 * the checker on the index node; falls back to resolving through the
 * pointer expression's type.
 */
function index_elem_type(index: IndexNode, _status: BuildStatus): Type {
	if (index.type?.name) return index.type;
	const target_type = type_from_value_node(index.target);
	return new Type(target_type.name);
}

/**
 * Compute the element address for `p[i]` into x9. The pointer builds into
 * x0 (spilled), then the index into x0; scaling uses madd per ptr_access.
 */
function build_index_element_address(index: IndexNode, status: BuildStatus) {
	build_node(index.target, status);
	ensure_newline(status);
	const size = pointer_element_size(index_elem_type(index, status), status);
	const constant_offset = constant_index_offset(index.index, size);
	if (constant_offset !== undefined) {
		emit_asm(status, `add x9, x0, #${constant_offset}\n`);
		return;
	}
	emit_asm(status, `str x0, [sp, #-16]!\n`);
	build_node(index.index, status);
	ensure_newline(status);
	emit_asm(status, `mov x1, x0\n`);
	emit_asm(status, `ldr x0, [sp], #16\n`);
	emit_index_address(size, status);
}

/**
 * Emit `p[i] = v` / `p[i].field = v`: element address → x9 (pushed), RHS
 * built with standard conventions, then a width-matched (or member-offset)
 * store through the popped address.
 */
function build_index_store(node: AssignmentNode, status: BuildStatus, nir_rhs?: NirExpr | null) {
	const index =
		node.left_value.node_type === "index"
			? (node.left_value as IndexNode)
			: ((node.left_value as AccessNode).target as IndexNode);
	const member =
		node.left_value.node_type === "access"
			? ((node.left_value as AccessNode).access as AccessFieldNode)
			: undefined;
	const elem = index_elem_type(index, status);
	const elem_is_string = elem.name === "string";

	build_index_element_address(index, status);
	ensure_newline(status);

	let offset = 0;
	if (member) {
		// Member offset within the element: `.ptr`/`.len` on a string
		// element (0/8), or the struct field layout for value structs.
		if (elem_is_string) {
			offset = member.name === "len" ? 8 : 0;
		} else {
			offset = get_field_offset(elem.name, member.name, status);
		}
	}

	if (offset) emit_asm(status, `add x9, x9, #${offset}\n`);
	emit_asm(status, `str x9, [sp, #-16]!\n`);
	// A branching RHS (`xs[i] = match …`) joins into a frame temp: the match
	// epilogue's scrutinee cleanup would clobber the x0(/x1) the store below
	// reads. (Index stores are System-library-only — `unsafe` — so the shape
	// has no user-facing test; the lowering stays correct for core code.)
	{
		const elem_branch_join =
			!node.operator && is_branch_expression(node.right_value)
				? branching_join(member?.type ?? elem, status)
				: undefined;
		if (
			elem_branch_join &&
			(elem_branch_join.kind === "word" || elem_branch_join.kind === "string")
		) {
			const join_size = elem_branch_join.kind === "string" ? 16 : 8;
			const join_temp = `_field_join_${assign_join_counter++}`;
			const join_slot = allocate_stack_space(status, join_size);
			status.stack_offsets!.set(join_temp, join_slot);
			const old_return_assign = status.return_assign;
			const old_return_assign_size = status.return_assign_size;
			status.return_assign = join_temp;
			status.return_assign_size = join_size;
			if (elem_branch_join.kind === "string") status.join_needs_owned_string = true;
			build_node(node.right_value, status);
			status.join_needs_owned_string = false;
			status.return_assign = old_return_assign;
			status.return_assign_size = old_return_assign_size;
			emit_var_load(status, "x0", join_temp, join_size);
		} else {
			emit_rhs_value(node.right_value, nir_rhs, status);
		}
	}
	ensure_newline(status);
	emit_asm(status, `ldr x9, [sp], #16\n`);

	if (member) {
		// A string member (.ptr / .len) is one 8-byte word; struct members
		// follow their field width; a string-typed struct member stores the
		// (ptr, len) pair.
		const field_type = member.type;
		if (field_type?.name === "string") {
			emit_asm(status, `stp x0, x1, [x9]\n`);
			return;
		}
		const fsize = aarch64_size(field_type?.name || elem.name);
		if (fsize === 1) emit_asm(status, `strb w0, [x9]\n`);
		else if (fsize === 2) emit_asm(status, `strh w0, [x9]\n`);
		else if (fsize === 4) emit_asm(status, `str w0, [x9]\n`);
		else emit_asm(status, `str x0, [x9]\n`);
		return;
	}
	emit_index_store(elem, status);
}

/**
 * The donor of a `= mv xs` heap-array store. A named owned buffer (a local,
 * or a `mv Array<T>` param) is cleared after the store rather than losing
 * its scope-exit free: the move may sit on one branch only, and the
 * null-guarded free still reclaims the buffer on the paths that kept it.
 * Anything else keeps the static `moved_to_owner` skip. Returns the name to
 * clear.
 */
export function release_moved_heap_array(rhs: BaseNode, status: BuildStatus): string | undefined {
	if (rhs.node_type !== "value" || !(rhs as ValueNode).is_moved) return undefined;
	const donor = (rhs as ValueNode).value;
	const decl = all_scope_frames(status)
		.flat()
		.find((d) => d.name === donor);
	if (!decl) return undefined;
	if (
		decl.type?.storage_kind === "heap_array" &&
		!decl.type.is_ref &&
		!decl.transferred_to_outer &&
		status.heap_array_vars?.has(donor)
	) {
		if (!status.nullable_heap_array_vars) status.nullable_heap_array_vars = new Set();
		status.nullable_heap_array_vars.add(donor);
		return donor;
	}
	decl.moved_to_owner = true;
	return undefined;
}

/**
 * `o = rhs` where `o` is a `ref T[N]` parameter of plain (non-owning) elements:
 * copy the N elements into the caller's array through the slot's element
 * pointer. Returns false (emitting nothing) for every other assignment.
 */
function emit_ref_fixed_array_store(node: AssignmentNode, status: BuildStatus): boolean {
	if (node.left_value.node_type !== "value" || node.operator || node.swap) return false;
	const name = (node.left_value as ValueNode).value;
	if (!status.function_array_params?.has(name) || !status.function_ref_params?.has(name)) {
		return false;
	}
	const lhs_type = type_from_value_node(node.left_value);
	const length = lhs_type?.length
		? parseInt((lhs_type.length as unknown as ValueNode).value || "0")
		: 0;
	const elem = lhs_type?.name;
	if (
		!lhs_type?.is_array ||
		lhs_type.elem ||
		lhs_type.storage_kind === "heap_array" ||
		!(length > 0) ||
		!elem ||
		elem === "string" ||
		structs_named(status.structs, elem).some((s) => !s.is_simple_type)
	) {
		return false;
	}
	const bytes = length * aarch64_size(elem);
	const rhs = node.right_value;
	if (rhs.node_type === "array") {
		// Evaluate every element first (they may read `o`), then store them.
		const values = (rhs as ArrayValuesNode).values;
		if (values.length !== length) return false;
		for (const v of values) {
			build_node(v, status);
			ensure_newline(status);
			emit_asm(status, `str x0, [sp, #-16]!\n`);
		}
		emit_var_load(status, "x1", name, 8);
		const size = aarch64_size(elem);
		const store_op = get_store_instruction(size);
		const store_reg = get_store_reg("x0", size);
		for (let i = length - 1; i >= 0; i--) {
			emit_asm(status, `ldr x0, [sp], #16\n`);
			emit_asm(status, `${store_op} ${store_reg}, [x1, #${i * size}]\n`);
		}
		return true;
	}
	// The source's element pointer in x0; `owned` when it is a call's fresh
	// heap buffer (freed after the copy).
	let owned = false;
	if (rhs.node_type === "value") {
		if (!emit_fixed_array_arg(rhs, lhs_type, false, status)) {
			build_node(rhs, status);
			ensure_newline(status);
		}
	} else if (rhs.node_type === "func_call") {
		build_node(rhs, status);
		ensure_newline(status);
		owned = true;
	} else {
		return false;
	}
	if (owned) {
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		emit_asm(status, `add x1, x0, #8\n`);
	} else {
		emit_asm(status, `mov x1, x0\n`);
	}
	emit_var_load(status, "x0", name, 8);
	emit_asm(status, `mov x2, #${bytes}\n`);
	emit_asm(status, `bl _memcpy\n`);
	if (owned) {
		emit_asm(status, `ldr x0, [sp], #16\n`);
		emit_free(status);
	}
	return true;
}

/** `at = if …` through a reference: the branch fills a temp, which is then stored. */
function build_branch_into_ref(node: AssignmentNode, status: BuildStatus): boolean {
	if (node.operator || node.swap || node.left_value.node_type !== "value") return false;
	if (!is_branch_expression(node.right_value)) return false;
	const name = (node.left_value as ValueNode).value;
	const type = referenced_type(name, type_from_value_node(node.left_value), status);
	const join = branching_join(type, status);
	if (!type || !join) return false;
	let size = 8;
	if (join.kind === "string") size = 16;
	if (join.kind === "struct") {
		size = join.is_enum_data
			? get_enum_size(join.mono_name, status)
			: get_struct_size(join.mono_name, status);
	}
	const temp = `_through_${assign_join_counter++}`;
	status.stack_offsets!.set(temp, allocate_stack_space(status, size));
	const old_return_assign = status.return_assign;
	const old_return_assign_size = status.return_assign_size;
	const old_return_assign_struct_size = status.return_assign_struct_size;
	const old_join_owned = status.join_needs_owned_string;
	status.return_assign = temp;
	status.return_assign_size = size;
	if (join.kind === "struct") status.return_assign_struct_size = size;
	if (join.kind === "string") status.join_needs_owned_string = true;
	build_node(node.right_value, status);
	status.join_needs_owned_string = old_join_owned;
	status.return_assign = old_return_assign;
	status.return_assign_size = old_return_assign_size;
	status.return_assign_struct_size = old_return_assign_struct_size;
	ensure_newline(status);
	const value = new ValueNode(node.right_value.start, temp, type);
	value.is_moved = join.kind === "struct" || !!is_struct_type(type, status);
	(status.variable_types ??= new Map()).set(temp, type);
	build_assignment_node(new AssignmentNode(node.start, node.left_value, value), status);
	if (join.kind === "string") {
		// The store copied it.
		ensure_newline(status);
		emit_var_load(status, "x0", temp, 8);
		emit_free(status);
	}
	return true;
}
