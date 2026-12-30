import type BuildStatus from "../../build_c/BuildStatus.ts";
import type_from_value_node from "../../build_c/utils/type_from_value_node.ts";
import { is_nullable_scalar_type } from "../../build_common/nullable_scalar.ts";
import { has_flag_name } from "../../build_common/nullable_struct.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import type { RefNullableArg } from "../../build_common/wrap_ref_nullables.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import { emit_address_of } from "../build_access_node.ts";
import { load_nullable_has } from "../build_operation_node.ts";
import { emit_asm, ensure_newline } from "./code_buffer.ts";
import { allocate_stack_space, emit_var_store } from "./stack_var.ts";
import {
	emit_struct_copy,
	get_field_has_offset,
	get_field_offset,
	get_struct_size,
} from "./struct_layout.ts";
import { trait_field_flag_distance, trait_of_target } from "./trait_field_offset.ts";

/**
 * Build a call with `ref T?` arguments whose null flag is a word of its own
 * (see wrap_ref_nullables): each is copied into a wrapper struct on the frame,
 * whose address the callee takes, and back once the call returns.
 */
export function with_ref_nullable_args(
	args: BaseNode[],
	stamps: RefNullableArg[] | undefined,
	status: BuildStatus,
	build_call: () => void,
): void {
	if (!stamps?.length || !status.stack_offsets) {
		build_call();
		return;
	}
	const originals = [...args];
	const slots: { arg: BaseNode; wrapper: string; offset: number; scalar: boolean }[] = [];
	for (const { index, param } of stamps) {
		const arg = args[index];
		const wrapper = param.null_wrapper!;
		const size = get_struct_size(wrapper, status);
		const offset = allocate_stack_space(status, size);
		const scalar = is_nullable_scalar_type(
			structs_named(status.structs, wrapper).at(0)?.fields[0].type,
			status,
		);
		for (let at = 0; at < size; at += 8) emit_asm(status, `str xzr, [x29, #${offset + at}]\n`);
		load_nullable_has(arg, "x9", status);
		ensure_newline(status);
		const has_offset = offset + get_field_has_offset(wrapper, "value", status);
		emit_asm(
			status,
			scalar ? `strb w9, [x29, #${has_offset}]\n` : `str x9, [x29, #${has_offset}]\n`,
		);
		emit_address_of(arg, status);
		ensure_newline(status);
		copy_value(
			"x0",
			0,
			"x29",
			offset + get_field_offset(wrapper, "value", status),
			wrapper,
			status,
		);
		const temp = `_ref_opt_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		status.stack_offsets.set(temp, offset);
		slots.push({ arg, wrapper, offset, scalar });
		args[index] = new ValueNode(arg.start, temp, new Type(wrapper));
	}
	build_call();
	args.splice(0, args.length, ...originals);
	const heap_result = status.last_result_is_heap;
	ensure_newline(status);
	emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
	emit_asm(status, `str d0, [sp, #-16]!\n`);
	for (const { arg, wrapper, offset, scalar } of slots) {
		const has_offset = offset + get_field_has_offset(wrapper, "value", status);
		emit_address_of(arg, status);
		ensure_newline(status);
		copy_value(
			"x29",
			offset + get_field_offset(wrapper, "value", status),
			"x0",
			0,
			wrapper,
			status,
		);
		emit_asm(
			status,
			scalar ? `ldrb w9, [x29, #${has_offset}]\n` : `ldr x9, [x29, #${has_offset}]\n`,
		);
		if (arg.node_type === "value") {
			emit_var_store(status, "x9", has_flag_name((arg as ValueNode).value), 8);
			continue;
		}
		const at = flag_distance(arg as AccessNode, status);
		emit_asm(status, scalar ? `strb w9, [x0, #${at}]\n` : `str x9, [x0, #${at}]\n`);
	}
	emit_asm(status, `ldr d0, [sp], #16\n`);
	emit_asm(status, `ldp x0, x1, [sp], #16\n`);
	status.last_result_is_heap = heap_result;
}

/** Copy a wrapper's value (not its flag) between two addresses. */
function copy_value(
	from: string,
	from_offset: number,
	to: string,
	to_offset: number,
	wrapper: string,
	status: BuildStatus,
): void {
	const size =
		get_field_has_offset(wrapper, "value", status) - get_field_offset(wrapper, "value", status);
	if (size >= 8 && size % 8 === 0) {
		if (from_offset) emit_asm(status, `add x10, ${from}, #${from_offset}\n`);
		emit_struct_copy(from_offset ? "x10" : from, to, to_offset, size, status);
		return;
	}
	const [suffix, reg] = size === 1 ? ["b", "w9"] : size === 2 ? ["h", "w9"] : ["", "w9"];
	emit_asm(status, `ldr${suffix} ${reg}, [${from}, #${from_offset}]\n`);
	emit_asm(status, `str${suffix} ${reg}, [${to}, #${to_offset}]\n`);
}

/** How far past a nullable field's value its flag is. */
function flag_distance(access: AccessNode, status: BuildStatus): number {
	const target = type_from_value_node(access.target);
	const name = (access.access as AccessFieldNode).name;
	const trait = trait_of_target(target, status);
	if (trait) return trait_field_flag_distance(status, trait, name);
	return (
		get_field_has_offset(target.name, name, status) - get_field_offset(target.name, name, status)
	);
}
