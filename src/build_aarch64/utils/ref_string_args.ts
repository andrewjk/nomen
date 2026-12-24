import type BuildStatus from "../../build_c/BuildStatus.ts";
import type_from_value_node from "../../build_c/utils/type_from_value_node.ts";
import ref_string_restores from "../../build_common/ref_string_restores.ts";
import { ref_string_slot_plan } from "../../build_common/ref_string_slot.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import { emit_address_of } from "../build_access_node.ts";
import { load_ref_param_pointer } from "../build_assignment_node.ts";
import { emit_free } from "./audit.ts";
import { emit_asm, ensure_newline } from "./code_buffer.ts";
import { allocate_stack_space } from "./stack_var.ts";

/**
 * Build a call whose `ref string` arguments the callee may give new strings,
 * then free the ones it replaced: the callee sees only an address, and leaves
 * the string it was passed to the caller. A forwarded `ref` parameter's string
 * is freed unless it is the one this function was passed. `frees_owned` is
 * false where the call itself frees the strings of the caller's own variables.
 */
export function with_ref_string_args(
	args: BaseNode[],
	ref_indices: number[] | undefined,
	frees_owned: boolean,
	status: BuildStatus,
	build_call: () => void,
): void {
	const slots: { arg: BaseNode; offset: number; entry?: number; flag?: number }[] = [];
	for (const i of ref_indices ?? []) {
		const arg = args[i];
		const type = arg && type_from_value_node(arg);
		if (type?.name !== "string" || type.is_view || type.is_array) continue;
		const name = arg.node_type === "value" ? (arg as ValueNode).value : undefined;
		const entry = name ? status.ref_string_entries?.get(name) : undefined;
		// A `for ref` item or an element borrow: the container owns the string.
		const in_container =
			!!name && !!(status.loop_ref_borrow_items?.has(name) || status.ref_slot_vars?.has(name));
		if (entry === undefined && !in_container) {
			const kind = frees_owned ? ref_string_slot_plan(arg, status, false)?.kind : undefined;
			if (kind !== "owned_local" && kind !== "owned_field") continue;
		}
		const flag = name && frees_owned ? status.string_owns_flags?.get(name) : undefined;
		const offset = allocate_stack_space(status, 8);
		emit_address_of(arg, status);
		ensure_newline(status);
		emit_asm(status, `ldr x9, [x0]\n`);
		emit_asm(status, `str x9, [x29, #${offset}]\n`);
		slots.push({ arg, offset, entry: entry as number | undefined, flag });
	}
	build_call();
	if (!slots.length) return;
	const heap_result = status.last_result_is_heap;
	ensure_newline(status);
	emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
	emit_asm(status, `str d0, [sp, #-16]!\n`);
	for (const { arg, offset, entry, flag } of slots) {
		const kept = `.Lkept_ref_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		emit_address_of(arg, status);
		ensure_newline(status);
		emit_asm(status, `ldr x9, [x0]\n`);
		emit_asm(status, `ldr x0, [x29, #${offset}]\n`);
		emit_asm(status, `cmp x0, x9\n`);
		emit_asm(status, `b.eq ${kept}\n`);
		if (entry !== undefined) {
			emit_asm(status, `ldr x9, [x29, #${entry}]\n`);
			emit_asm(status, `cmp x0, x9\n`);
			emit_asm(status, `b.eq ${kept}\n`);
		}
		if (flag !== undefined) {
			// The variable owns the new string; it may have borrowed the old one.
			emit_asm(status, `ldr x9, [x29, #${flag}]\n`);
			emit_asm(status, `mov x10, #1\n`);
			emit_asm(status, `str x10, [x29, #${flag}]\n`);
			emit_asm(status, `cbz x9, ${kept}\n`);
		}
		emit_free(status);
		emit_asm(status, `${kept}:\n`);
	}
	emit_asm(status, `ldr d0, [sp], #16\n`);
	emit_asm(status, `ldp x0, x1, [sp], #16\n`);
	status.last_result_is_heap = heap_result;
}

/**
 * At the start of a body: keep the pointer each `ref string` parameter was
 * passed with, where the body may store to it more than once. Returns what
 * puts the enclosing body's back.
 */
export function begin_ref_string_entries(func: FunctionNode, status: BuildStatus): () => void {
	const enclosing = status.ref_string_entries;
	status.ref_string_entries = new Map();
	for (const name of ref_string_restores(func)) {
		if (!status.function_ref_params?.has(name)) continue;
		const offset = allocate_stack_space(status, 8);
		load_ref_param_pointer("x9", name, status);
		emit_asm(status, `ldr x9, [x9]\n`);
		emit_asm(status, `str x9, [x29, #${offset}]\n`);
		status.ref_string_entries.set(name, offset);
	}
	return () => {
		status.ref_string_entries = enclosing;
	};
}
